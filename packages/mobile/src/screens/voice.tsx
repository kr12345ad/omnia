import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { Icon } from "../components/icons"
import { Waveform } from "../components/waveform"
import { hasSignal } from "../voice/audio"
import { startCapture, type VoiceCapture } from "../voice/capture"
import { preloadWhistle, transcribeWhistle, WhistleError } from "../voice/transcriber"
import type { VoiceScreenProps } from "./types"

const PROGRESS_SOUND = "sounds/progress_loop.wav"

type VoicePhase = "idle" | "requesting" | "listening" | "transcribing" | "denied" | "error" | "unavailable"

export function VoiceScreen(props: VoiceScreenProps) {
  return (
    <Show when={props.open}>
      <VoiceSurface onClose={props.onClose} onTranscript={props.onTranscript} />
    </Show>
  )
}

function VoiceSurface(props: { onClose: () => void; onTranscript?: (text: string) => void }) {
  const [phase, setPhase] = createSignal<VoicePhase>("idle")
  const [muted, setMuted] = createSignal(false)
  const [level, setLevel] = createSignal(0)
  const [message, setMessage] = createSignal<string | undefined>()
  const [reduced, setReduced] = createSignal(false)

  let surface: HTMLDivElement | undefined
  let capture: VoiceCapture | undefined
  let run = 0
  let disposed = false
  let progressAudio: HTMLAudioElement | undefined
  let smoothed = 0

  const supported = () =>
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof AudioContext !== "undefined" &&
    typeof Worker !== "undefined" &&
    typeof WebAssembly !== "undefined"

  const stopCapture = () => {
    const active = capture
    capture = undefined
    if (!active) return Promise.resolve(new Float32Array(0))
    return active.stop().catch(() => new Float32Array(0))
  }

  const stopProgress = () => {
    const audio = progressAudio
    progressAudio = undefined
    if (!audio) return
    audio.pause()
    audio.removeAttribute("src")
    try {
      audio.load()
    } catch {
      // The element may already be torn down.
    }
  }

  const progressURL = () => {
    try {
      return new URL(PROGRESS_SOUND, document.baseURI).href
    } catch {
      return undefined
    }
  }

  const startProgress = () => {
    const url = progressURL()
    if (!url) return
    if (!progressAudio) {
      const audio = new Audio(url)
      audio.loop = true
      audio.volume = 0.35
      audio.preload = "auto"
      // If the cue was not shipped with this build, stay quiet. There is no
      // user-facing error for an optional sound.
      audio.addEventListener(
        "error",
        () => {
          if (progressAudio === audio) progressAudio = undefined
        },
        { once: true },
      )
      progressAudio = audio
    }
    void progressAudio.play().catch(() => undefined)
  }

  const handleLevel = (target: number) => {
    const next = Math.min(1, Math.max(0, target))
    if (reduced()) {
      smoothed = next
      setLevel(next)
      return
    }
    smoothed += (next - smoothed) * 0.18
    setLevel(smoothed)
  }

  const handleTrackEnded = () => {
    if (disposed || phase() === "transcribing") return
    void stopCapture()
    setMuted(false)
    setLevel(0)
    setPhase("denied")
    setMessage("Microphone access is off. Allow it in system settings.")
  }

  const finish = async () => {
    if (phase() === "transcribing") {
      props.onClose()
      return
    }
    if (phase() !== "listening") {
      run++
      void stopCapture()
      props.onClose()
      return
    }

    const id = ++run
    setMuted(false)
    setLevel(0)
    setPhase("transcribing")
    startProgress()
    const pcm = await stopCapture()
    if (disposed || id !== run) return
    if (pcm.length < 1600 || !hasSignal(pcm)) {
      stopProgress()
      setPhase("idle")
      setMessage("No speech detected. Try again.")
      return
    }

    try {
      const result = await transcribeWhistle(pcm)
      if (disposed || id !== run) return
      const text = result.text.trim()
      if (!text) {
        stopProgress()
        setPhase("idle")
        setMessage("No speech detected. Try again.")
        return
      }
      stopProgress()
      props.onTranscript?.(text)
      props.onClose()
    } catch (error) {
      if (disposed || id !== run) return
      stopProgress()
      setPhase("error")
      setMessage(transcriptionMessage(error))
    }
  }

  const startListening = async () => {
    if (phase() === "requesting" || phase() === "listening" || phase() === "transcribing") return
    if (!supported()) {
      setPhase("unavailable")
      setMessage("Voice is not available on this device.")
      return
    }

    const id = ++run
    setMessage(undefined)
    setMuted(false)
    setPhase("requesting")

    try {
      const next = await startCapture({
        onLevel: handleLevel,
        onSilence: () => void finish(),
        onEnded: handleTrackEnded,
      })
      if (disposed || id !== run) {
        void next.stop().catch(() => undefined)
        return
      }
      capture = next
      smoothed = 0
      setPhase("listening")
    } catch (error) {
      if (disposed || id !== run) return
      const name = error instanceof DOMException ? error.name : ""
      if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
        setPhase("denied")
        setMessage("Microphone access is off. Allow it in system settings.")
        return
      }
      setPhase("error")
      setMessage("The microphone could not be started.")
    }
  }

  const toggleMute = () => {
    if (phase() === "transcribing" || phase() === "requesting" || phase() === "unavailable") return
    const active = capture
    if (!active) {
      void startListening()
      return
    }
    const next = !muted()
    setMuted(next)
    active.setMuted(next)
    if (next) {
      smoothed = 0
      setLevel(0)
    }
  }

  const closeWithKeyboard = () => {
    props.onClose()
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const composer = document.querySelector<HTMLElement>(
          ".m-composer-input, .m-composer textarea, .m-composer input, .m-composer [contenteditable='true']",
        )
        if (!composer) return
        composer.focus({ preventScroll: true })
        if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
          const end = composer.value.length
          composer.setSelectionRange(end, end)
        }
      })
    })
  }

  const status = () => {
    if (phase() === "transcribing") return "Transcribing"
    if (phase() === "listening" && !muted()) return "Listening"
    if (phase() === "requesting") return "Starting"
    return "Tap to speak"
  }

  const micOff = () => muted() || phase() !== "listening"

  const muteDisabled = () =>
    phase() === "transcribing" || phase() === "requesting" || phase() === "unavailable"

  const muteLabel = () => {
    if (phase() === "unavailable") return "Microphone unavailable"
    if (phase() === "transcribing") return "Microphone off"
    if (phase() === "requesting") return "Starting microphone"
    if (muted()) return "Unmute microphone"
    if (phase() === "listening") return "Mute microphone"
    if (phase() === "denied" || phase() === "error") return "Try microphone again"
    return "Start listening"
  }

  const endLabel = () => (phase() === "transcribing" ? "Close voice" : "End call")
  const endIcon = (): "stop" | "close" => (phase() === "transcribing" ? "close" : "stop")

  onMount(() => {
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    if (motion) {
      setReduced(motion.matches)
      const onMotionChange = () => setReduced(motion.matches)
      motion.addEventListener("change", onMotionChange)
      onCleanup(() => motion.removeEventListener("change", onMotionChange))
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        props.onClose()
        return
      }
      if (event.key !== "Tab" || !surface) return
      const focusable = Array.from(surface.querySelectorAll<HTMLElement>("button:not(:disabled)"))
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === surface)) {
        event.preventDefault()
        last.focus()
        return
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))

    surface?.focus({ preventScroll: true })
    if (supported()) {
      try {
        void preloadWhistle().catch(() => undefined)
      } catch {
        // A worker that cannot start is reported when listening begins.
      }
    }
    void startListening()

    onCleanup(() => {
      disposed = true
      run++
      void stopCapture()
      stopProgress()
    })
  })

  return (
    <Portal>
      <style>{voiceCSS}</style>
      <div
        ref={surface}
        class="m-voice-surface"
        data-component="voice-surface"
        data-phase={phase()}
        role="dialog"
        aria-modal="true"
        aria-label="Voice"
        tabindex="-1"
        onPointerDown={() => {
          capture?.resume()
        }}
      >
        <header class="m-voice-top">
          <button
            type="button"
            class="m-voice-top-button"
            aria-label="Close voice"
            title="Close voice"
            onClick={() => props.onClose()}
          >
            <Icon name="chevronLeft" size={24} />
          </button>
          <div class="m-voice-heading">
            <div class="m-voice-title">Voice</div>
            <div class="m-voice-status" data-component="voice-status" role="status" aria-live="polite">
              {status()}
            </div>
          </div>
          <span class="m-voice-top-spacer" aria-hidden="true" />
        </header>

        <main class="m-voice-main">
          <div class="m-voice-stage">
            <div class="m-voice-panel" data-component="voice-waveform">
              <Waveform level={level()} reduced={reduced()} dimmed={phase() === "transcribing"} />
            </div>
            <div
              class="m-voice-progress"
              data-component="voice-progress"
              data-active={phase() === "transcribing" ? "true" : "false"}
              aria-hidden="true"
            >
              <span class="m-voice-progress-segment" />
            </div>
            <Show when={message()}>
              {(text) => (
                <p class="m-voice-inline" role="status" aria-live="polite">
                  {text()}
                </p>
              )}
            </Show>
            <p class="m-voice-note" data-component="voice-note">
              Transcription runs on this device. Audio stays private.
            </p>
          </div>
        </main>

        <footer class="m-voice-controls">
          <button
            type="button"
            class="m-voice-control m-voice-mute"
            data-muted={muted() ? "true" : undefined}
            data-off={!muted() && micOff() ? "true" : undefined}
            aria-label={muteLabel()}
            aria-pressed={phase() === "listening" ? (muted() ? "true" : "false") : undefined}
            title={muteLabel()}
            disabled={muteDisabled()}
            onClick={toggleMute}
          >
            <Icon name="mic" size={24} />
            <Show when={micOff()}>
              <span class="m-voice-slash" aria-hidden="true" />
            </Show>
          </button>

          <button
            type="button"
            class="m-voice-control m-voice-end"
            aria-label={endLabel()}
            title={endLabel()}
            onClick={() => void finish()}
          >
            <Icon name={endIcon()} size={26} />
          </button>

          <button
            type="button"
            class="m-voice-control m-voice-keyboard"
            aria-label="Switch to keyboard"
            title="Switch to keyboard"
            onClick={closeWithKeyboard}
          >
            <KeyboardIcon />
          </button>
        </footer>
      </div>
    </Portal>
  )
}

function transcriptionMessage(error: unknown) {
  if (error instanceof WhistleError && error.code === "model-load") return "The voice model could not be loaded."
  return "Transcription failed. Try again."
}

function KeyboardIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="5.5" width="19" height="13" rx="2.5" />
      <path d="M6 9.5h.01M9 9.5h.01M12 9.5h.01M15 9.5h.01M18 9.5h.01M6 12.5h.01M9 12.5h.01M12 12.5h.01M15 12.5h.01M18 12.5h.01M8 15.5h8" />
    </svg>
  )
}

const voiceCSS = `
.m-voice-surface {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: #0f0f0f;
  color: #f2f2f2;
  font-family: var(--m-font);
  overscroll-behavior: contain;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
}

.m-voice-top,
.m-voice-main,
.m-voice-controls {
  animation: m-voice-content-in 220ms var(--m-ease);
}

@keyframes m-voice-content-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.m-voice-surface:focus,
.m-voice-surface:focus-visible {
  outline: none;
}

.m-voice-surface button:focus-visible {
  outline: 2px solid rgba(255, 255, 255, 0.72);
  outline-offset: 3px;
}

.m-voice-top {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 44px;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: calc(var(--m-safe-top) + 8px) 14px 4px;
}

.m-voice-top-button {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.86);
  transition: background 140ms var(--m-ease);
}

.m-voice-top-button:active {
  background: rgba(255, 255, 255, 0.08);
}

.m-voice-heading {
  min-width: 0;
  text-align: center;
}

.m-voice-title {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.2px;
  line-height: 1.25;
}

.m-voice-status {
  margin-top: 2px;
  color: rgba(255, 255, 255, 0.52);
  font-size: 13px;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}

.m-voice-main {
  display: flex;
  flex: 1;
  min-height: 0;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 0 24px 20px;
}

.m-voice-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 300px;
  text-align: center;
}

.m-voice-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 240px;
  height: 56px;
  flex: none;
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 18px;
  background: #1a1a1a;
  transition: border-color 180ms var(--m-ease);
}

.m-voice-surface[data-phase="transcribing"] .m-voice-panel {
  border-color: rgba(255, 255, 255, 0.1);
}

.m-voice-bars {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 6px;
  height: 44px;
  transition: opacity 180ms var(--m-ease);
}

.m-voice-bars[data-dimmed="true"] {
  opacity: 0.42;
}

.m-voice-bars[data-reduced="true"],
.m-voice-bars[data-reduced="true"] .m-voice-square {
  transition: none;
}

.m-voice-bar {
  display: flex;
  flex-direction: column-reverse;
  align-items: center;
  gap: 6px;
  width: 4px;
  height: 44px;
}

.m-voice-square {
  width: 4px;
  height: 4px;
  flex: none;
  border-radius: 1px;
  background: rgba(255, 255, 255, 0.13);
  transition:
    background-color 90ms ease-out,
    opacity 90ms ease-out;
}

.m-voice-square[data-filled="true"] {
  background: rgba(255, 255, 255, 0.92);
}

.m-voice-progress {
  position: relative;
  width: 240px;
  height: 2px;
  margin-top: 12px;
  overflow: hidden;
  border-radius: 999px;
  background: transparent;
  opacity: 0;
  transition: opacity 180ms var(--m-ease);
}

.m-voice-progress[data-active="true"] {
  background: rgba(255, 255, 255, 0.1);
  opacity: 1;
}

.m-voice-progress-segment {
  position: absolute;
  top: 0;
  left: 0;
  width: 72px;
  height: 100%;
  border-radius: inherit;
  background: rgba(255, 255, 255, 0.72);
  transform: translateX(-72px);
}

.m-voice-progress[data-active="true"] .m-voice-progress-segment {
  animation: m-voice-progress 1.8s linear infinite;
}

@keyframes m-voice-progress {
  from {
    transform: translateX(-72px);
  }
  to {
    transform: translateX(240px);
  }
}

.m-voice-inline,
.m-voice-note {
  margin: 0;
  max-width: 280px;
  font-size: 12px;
  line-height: 1.45;
  letter-spacing: -0.01em;
  text-wrap: balance;
}

.m-voice-inline {
  margin-top: 14px;
  color: rgba(255, 255, 255, 0.58);
}

.m-voice-note {
  margin-top: 10px;
  color: rgba(255, 255, 255, 0.46);
}

.m-voice-inline + .m-voice-note {
  margin-top: 6px;
}

.m-voice-controls {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 26px;
  padding: 12px 24px calc(var(--m-safe-bottom) + 24px);
}

.m-voice-control {
  position: relative;
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  flex: none;
  border: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  color: #f2f2f2;
  transition:
    background 140ms var(--m-ease),
    transform 120ms var(--m-ease),
    opacity 140ms ease;
}

.m-voice-control:active {
  transform: scale(0.95);
}

.m-voice-control:disabled {
  opacity: 0.32;
}

.m-voice-control:disabled:active {
  transform: none;
}

.m-voice-mute[data-muted="true"] {
  background: #f2f2f2;
  color: #0f0f0f;
}

.m-voice-mute[data-off="true"] {
  color: rgba(255, 255, 255, 0.5);
}

.m-voice-slash {
  position: absolute;
  width: 26px;
  height: 2px;
  border-radius: 999px;
  background: currentColor;
  transform: rotate(-45deg);
}

.m-voice-end {
  width: 68px;
  height: 68px;
  background: #e5484d;
  color: #ffffff;
}

.m-voice-end:active {
  background: #d83c42;
}

.m-voice-keyboard {
  color: rgba(255, 255, 255, 0.82);
}

@media (prefers-reduced-motion: reduce) {
  .m-voice-top,
  .m-voice-main,
  .m-voice-controls {
    animation: none !important;
  }

  .m-voice-top-button,
  .m-voice-panel,
  .m-voice-bars,
  .m-voice-square,
  .m-voice-progress,
  .m-voice-control {
    transition: none !important;
  }

  .m-voice-progress-segment {
    animation: none !important;
    transform: translateX(84px) !important;
  }
}
`
