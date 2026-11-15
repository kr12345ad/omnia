import type { PromptInputV2Prompt } from "@opencode-ai/session-ui/v2/prompt-input/types"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { IconButtonV2 } from "@opencode-ai/ui/v2/icon-button-v2"
import { TooltipV2 } from "@opencode-ai/ui/v2/tooltip-v2"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { showToast } from "@/utils/toast"
import {
  appendTranscript,
  initialVoiceState,
  transitionVoice,
  type VoiceError,
  type VoiceEvent,
  type VoiceState,
} from "./voice"
import { createSilenceTracker, hasSignal, mixToMono, resampleLinear } from "./voice-audio"
import { transcribeWhistle, WhistleError } from "./whistle-client"

const VOICE_ERROR_KEYS = {
  "microphone-denied": "prompt.voice.error.microphoneDenied",
  "microphone-unavailable": "prompt.voice.error.microphoneUnavailable",
  "model-load": "prompt.voice.error.modelLoad",
  transcribe: "prompt.voice.error.transcribe",
  worker: "prompt.voice.error.worker",
  unknown: "prompt.voice.error.unknown",
} as const

export type PromptVoiceInput = {
  state: VoiceState
  supported: () => boolean
  toggle: () => void
  cancel: () => void
  /** Current microphone level, normalized to 0..1. */
  level: () => number
  /** Recent levels, oldest first, for the square waveform. */
  history: () => number[]
}

export function createPromptVoiceInput(input: {
  parts: () => PromptInputV2Prompt
  setPrompt: (prompt: PromptInputV2Prompt, cursor: number) => void
  restoreFocus: () => void
  /** Send the finished transcript as soon as an auto-finished sentence lands. */
  submit?: () => void
  enabled?: () => boolean
}): PromptVoiceInput {
  const language = useLanguage()
  const supported =
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== "undefined" &&
    typeof AudioContext !== "undefined" &&
    typeof Worker !== "undefined" &&
    typeof WebAssembly !== "undefined"
  const [state, setState] = createStore<VoiceState>(supported ? { ...initialVoiceState } : { status: "unsupported" })
  const [level, setLevel] = createSignal(0)
  const [history, setHistory] = createSignal<number[]>([])
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let stopRecording: (() => Promise<Blob>) | undefined
  let audioContext: AudioContext | undefined
  let silenceTimer: ReturnType<typeof setInterval> | undefined
  let analyserSource: MediaStreamAudioSourceNode | undefined
  let analyserGain: GainNode | undefined
  let progressAudio: HTMLAudioElement | undefined
  let submitTimer: ReturnType<typeof setTimeout> | undefined
  let session = 0
  let disposed = false

  const clearSubmit = () => {
    if (submitTimer === undefined) return
    clearTimeout(submitTimer)
    submitTimer = undefined
  }

  const dispatch = (event: VoiceEvent) => {
    const next = transitionVoice(state, event)
    if (next !== state) setState(reconcile(next))
  }

  const stopTracks = () => {
    stream?.getTracks().forEach((track) => track.stop())
    stream = undefined
  }

  const resetLevel = () => {
    setLevel(0)
    setHistory([])
  }

  const stopSilenceMonitor = (clear = false) => {
    if (silenceTimer !== undefined) clearInterval(silenceTimer)
    silenceTimer = undefined
    if (clear) resetLevel()
    try {
      analyserSource?.disconnect()
    } catch {
      // Already disconnected by a stream teardown.
    }
    try {
      analyserGain?.disconnect()
    } catch {
      // Already disconnected by a stream teardown.
    }
    analyserSource = undefined
    analyserGain = undefined
  }

  const progress = () => {
    if (progressAudio) return progressAudio
    // Vite copies `public/sounds/progress_loop.wav` into the renderer for every
    // platform, so this resolves under oc:// on macOS/Linux/Windows without a
    // machine-specific path.
    progressAudio = new Audio(
      new URL(`${import.meta.env.BASE_URL}sounds/progress_loop.wav`, window.location.href).href,
    )
    progressAudio.loop = true
    progressAudio.volume = 0.45
    progressAudio.preload = "auto"
    return progressAudio
  }

  const stopProgress = () => {
    if (!progressAudio) return
    progressAudio.pause()
    progressAudio.currentTime = 0
  }

  const startProgress = () => {
    const audio = progress()
    audio.currentTime = 0
    void audio.play().catch(() => undefined)
  }

  // The loop is the "still working" signal while the local model decodes. It
  // starts on the transcribing state and stops on every exit path.
  createEffect(() => {
    if (state.status === "transcribing") startProgress()
    else stopProgress()
  })

  const teardown = () => {
    session++
    clearSubmit()
    stopSilenceMonitor(true)
    stopProgress()
    const active = recorder
    recorder = undefined
    stopRecording = undefined
    if (active && active.state !== "inactive") {
      try {
        active.stop()
      } catch {
        // The recorder may have ended between the check and the call.
      }
    }
    stopTracks()
  }

  const fail = (error: VoiceError) => {
    if (state.status !== "requesting" && state.status !== "listening" && state.status !== "transcribing") return
    teardown()
    dispatch({ type: "error", error })
    showToast({ variant: "error", title: language.t(VOICE_ERROR_KEYS[error]) })
    dispatch({ type: "reset" })
  }

  const notifyEmpty = () => showToast({ title: language.t("prompt.voice.error.empty") })

  const cancel = () => {
    teardown()
    dispatch({ type: "cancel" })
  }

  const startSilenceMonitor = (nextStream: MediaStream, context: AudioContext, id: number) => {
    stopSilenceMonitor(true)
    try {
      const source = context.createMediaStreamSource(nextStream)
      const analyser = context.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0.2
      // A zero-gain sink keeps the analyser pulling frames without echoing the
      // microphone back to the speakers.
      const sink = context.createGain()
      sink.gain.value = 0
      source.connect(analyser)
      analyser.connect(sink)
      sink.connect(context.destination)
      analyserSource = source
      analyserGain = sink
      const samples = new Float32Array(analyser.fftSize)
      const tracker = createSilenceTracker()
      silenceTimer = setInterval(() => {
        if (id !== session || disposed || state.status !== "listening") return
        analyser.getFloatTimeDomainData(samples)
        let sum = 0
        for (const sample of samples) sum += sample * sample
        const rms = Math.sqrt(sum / samples.length)
        const next = Math.min(1, rms * 8)
        setLevel(next)
        setHistory((previous) => [...previous.slice(-95), next])
        if (!tracker.push(rms)) return
        stopSilenceMonitor()
        void stop(true)
      }, 100)
    } catch {
      stopSilenceMonitor()
    }
  }

  const start = async () => {
    if (!supported) {
      dispatch({ type: "unsupported" })
      showToast({ title: language.t("prompt.voice.unsupported") })
      return
    }
    if (state.status === "requesting" || state.status === "listening") {
      void stop()
      return
    }
    if (state.status === "transcribing") return

    clearSubmit()
    const id = ++session
    dispatch({ type: "start" })
    try {
      if (!audioContext || audioContext.state === "closed") audioContext = new AudioContext()
      if (audioContext.state === "suspended") void audioContext.resume().catch(() => {})
      const nextStream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (id !== session || disposed) {
        nextStream.getTracks().forEach((track) => track.stop())
        return
      }
      stream = nextStream

      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : undefined
      const nextRecorder = new MediaRecorder(nextStream, mimeType ? { mimeType } : undefined)
      recorder = nextRecorder
      const collected: Blob[] = []
      const stopped = new Promise<Blob>((resolve, reject) => {
        nextRecorder.ondataavailable = (event) => {
          if (event.data.size > 0) collected.push(event.data)
        }
        nextRecorder.onstop = () => {
          resolve(new Blob(collected, { type: nextRecorder.mimeType || collected[0]?.type || "audio/webm" }))
        }
        nextRecorder.onerror = () => {
          reject(new Error("MediaRecorder failed"))
          fail("unknown")
        }
      })
      void stopped.catch(() => {})
      stopRecording = () => {
        if (nextRecorder.state === "inactive") return stopped
        nextRecorder.stop()
        return stopped
      }
      nextRecorder.start()
      dispatch({ type: "recording" })
      if (!audioContext) throw new Error("Audio context is not ready")
      startSilenceMonitor(nextStream, audioContext, id)
    } catch (error) {
      if (id !== session || disposed) return
      fail(microphoneError(error))
    }
  }

  const stop = async (auto = false) => {
    if (state.status === "requesting") {
      cancel()
      return
    }
    if (state.status !== "listening") return

    const id = session
    const finish = stopRecording
    stopRecording = undefined
    recorder = undefined
    // Keep the last waveform on screen while the local model decodes.
    stopSilenceMonitor()
    dispatch({ type: "stop" })

    try {
      const blob = finish ? await finish() : new Blob()
      stopTracks()
      if (id !== session || disposed) return
      if (!blob.size) {
        notifyEmpty()
        dispatch({ type: "result" })
        return
      }

      const context = audioContext
      if (!context) throw new Error("Audio context is not ready")
      const pcm = await decodeRecording(context, blob)
      if (id !== session || disposed) return
      if (pcm.length < 1600 || !hasSignal(pcm)) {
        notifyEmpty()
        dispatch({ type: "result" })
        return
      }

      const result = await transcribeWhistle(pcm)
      if (id !== session || disposed) return
      const text = result.text.trim()
      if (!text) {
        notifyEmpty()
        dispatch({ type: "result" })
        return
      }

      const prompt = appendTranscript(input.parts(), text)
      const cursor = prompt.reduce((length, part) => length + ("content" in part ? part.content.length : 0), 0)
      input.setPrompt(prompt, cursor)
      dispatch({ type: "result" })
      input.restoreFocus()
      // A sentence ended by the silence detector is meant to be sent, not left
      // in the composer for another edit. Wait for the voice surface to morph
      // back before submitting, or the send would remount the composer and cut
      // the animation off. Manual stop still lands as text.
      if (auto) {
        clearSubmit()
        submitTimer = setTimeout(() => {
          submitTimer = undefined
          input.submit?.()
        }, 220)
      }
    } catch (error) {
      if (id !== session || disposed) return
      fail(transcriptionError(error))
    }
  }

  const toggle = () => {
    if (state.status === "requesting" || state.status === "listening") {
      void stop()
      return
    }
    if (state.status === "transcribing") return
    void start()
  }

  createEffect(() => {
    if (input.enabled?.() ?? true) return
    if (state.status !== "requesting" && state.status !== "listening" && state.status !== "transcribing") return
    cancel()
  })

  // Submitting or clearing the draft while dictating must not let a late result
  // land in the next draft.
  let previous = ""
  createEffect(() => {
    const value = input
      .parts()
      .map((part) => ("content" in part ? part.content : ""))
      .join("")
    if (!value && previous && state.status !== "idle" && state.status !== "error") cancel()
    previous = value
  })

  createEffect(() => {
    if (state.status !== "requesting" && state.status !== "listening") return
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      void stop()
    }
    window.addEventListener("keydown", keydown, true)
    onCleanup(() => window.removeEventListener("keydown", keydown, true))
  })

  onCleanup(() => {
    disposed = true
    clearSubmit()
    teardown()
    void audioContext?.close().catch(() => {})
    audioContext = undefined
  })

  return { state, supported: () => supported, toggle, cancel, level, history }
}

export function PromptInputVoiceButton(props: { voice: PromptVoiceInput }) {
  const language = useLanguage()
  const listening = () => props.voice.state.status === "listening"
  const requesting = () => props.voice.state.status === "requesting"
  const transcribing = () => props.voice.state.status === "transcribing"
  const label = () => {
    if (listening()) return language.t("prompt.voice.stop")
    if (requesting()) return language.t("prompt.voice.requesting")
    if (transcribing()) return language.t("prompt.voice.transcribing")
    return language.t("prompt.voice.start")
  }

  return (
    <TooltipV2 placement="top" gutter={4} value={label()}>
      <IconButtonV2
        data-action="prompt-voice"
        type="button"
        icon={<IconV2 name="microphone" />}
        variant="ghost-muted"
        size="large"
        state={listening() ? "pressed" : undefined}
        disabled={transcribing()}
        aria-label={label()}
        aria-pressed={listening()}
        aria-busy={requesting() || transcribing()}
        class="transition-[color,background-color,opacity] duration-150 ease-out motion-reduce:transition-none"
        classList={{ "opacity-60": requesting() }}
        style={{ color: listening() ? "var(--v2-icon-icon-accent)" : undefined }}
        onClick={() => props.voice.toggle()}
      />
    </TooltipV2>
  )
}

export function PromptVoiceCancelButton(props: { voice: PromptVoiceInput }) {
  const language = useLanguage()
  return (
    <TooltipV2 placement="top" gutter={4} value={language.t("prompt.voice.cancel")}>
      <IconButtonV2
        data-action="prompt-voice-cancel"
        type="button"
        icon={<IconV2 name="xmark-small" />}
        variant="ghost-muted"
        size="large"
        aria-label={language.t("prompt.voice.cancel")}
        onClick={() => props.voice.cancel()}
      />
    </TooltipV2>
  )
}

function microphoneError(error: unknown): VoiceError {
  const name = error instanceof Error ? error.name : ""
  if (name === "NotAllowedError" || name === "SecurityError") return "microphone-denied"
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError") {
    return "microphone-unavailable"
  }
  return "unknown"
}

function transcriptionError(error: unknown): VoiceError {
  if (!(error instanceof WhistleError)) return "transcribe"
  if (error.code === "model-load") return "model-load"
  if (error.code === "transcribe") return "transcribe"
  return "worker"
}

async function decodeRecording(context: AudioContext, blob: Blob): Promise<Float32Array> {
  const audio = await context.decodeAudioData(await blob.arrayBuffer())
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index))
  return resampleLinear(mixToMono(channels), audio.sampleRate)
}
