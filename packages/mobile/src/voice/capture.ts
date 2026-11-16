import {
  concatSamples,
  createSilenceTracker,
  mixToMono,
  resampleLinear,
  WHISTLE_SAMPLE_RATE,
  type SilenceTracker,
} from "./audio"

export type VoiceCapture = {
  stop(): Promise<Float32Array>
  setMuted(muted: boolean): void
  resume(): void
}

export type VoiceCaptureOptions = {
  onLevel?: (level: number) => void
  onSilence?: () => void
  onEnded?: () => void
}

const WORKLET_BLOCK = 1024
const FALLBACK_BLOCK = 2048

// The worklet batches 128-sample render quanta into larger frames so the main
// thread sees one message every 20-65 ms instead of every 8 ms.
const WORKLET_SOURCE = `
class PCMCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(${WORKLET_BLOCK})
    this.offset = 0
  }
  process(inputs) {
    const input = inputs[0]
    if (!input || input.length === 0) return true
    const frames = input[0].length
    for (let frame = 0; frame < frames; frame++) {
      let sum = 0
      for (let channel = 0; channel < input.length; channel++) sum += input[channel][frame]
      this.buffer[this.offset++] = sum / input.length
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer])
        this.buffer = new Float32Array(${WORKLET_BLOCK})
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor("omnia-pcm-capture", PCMCapture)
`

export async function startCapture(options: VoiceCaptureOptions = {}): Promise<VoiceCapture> {
  // Create the context before awaiting permission so it is still inside the
  // tap that opened the voice surface. Mobile WebViews can leave a context
  // created later suspended until another gesture.
  const context = createContext()
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (error) {
    void context.close().catch(() => undefined)
    throw error
  }

  let stopped = false
  let muted = false
  let silenceFired = false
  let chunks: Float32Array[] = []
  let source: MediaStreamAudioSourceNode | undefined
  let worklet: AudioWorkletNode | undefined
  let processor: ScriptProcessorNode | undefined
  let sink: GainNode | undefined
  let silence: SilenceTracker

  const resume = () => {
    if (context.state === "suspended") void context.resume().catch(() => undefined)
  }

  const emit = (chunk: Float32Array) => {
    if (stopped || chunk.length === 0) return
    if (muted) {
      silence.reset()
      options.onLevel?.(0)
      return
    }

    let sum = 0
    for (let index = 0; index < chunk.length; index++) sum += chunk[index] * chunk[index]
    const rms = Math.sqrt(sum / chunk.length)
    options.onLevel?.(Math.min(1, Math.max(0, rms * 9)))
    chunks.push(chunk)
    if (!silenceFired && silence.push(rms)) {
      silenceFired = true
      options.onSilence?.()
    }
  }

  try {
    source = context.createMediaStreamSource(stream)
    sink = context.createGain()
    sink.gain.value = 0
    sink.connect(context.destination)

    let block = FALLBACK_BLOCK
    try {
      if (!context.audioWorklet) throw new Error("AudioWorklet unavailable")
      const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "application/javascript" }))
      try {
        await context.audioWorklet.addModule(url)
      } finally {
        URL.revokeObjectURL(url)
      }
      worklet = new AudioWorkletNode(context, "omnia-pcm-capture")
      block = WORKLET_BLOCK
    } catch {
      // Older WebViews have no worklet or refuse blob modules. ScriptProcessor
      // is deprecated but still the reliable fallback on those devices.
      processor = context.createScriptProcessor(FALLBACK_BLOCK, 1, 1)
    }

    silence = createSilenceTracker({ stepMs: (block / context.sampleRate) * 1000 })

    if (worklet) {
      worklet.port.onmessage = (event) => {
        if (event.data instanceof Float32Array) emit(event.data)
      }
      source.connect(worklet)
      worklet.connect(sink)
    } else if (processor) {
      processor.onaudioprocess = (event) => {
        const input = event.inputBuffer
        const channels = Array.from({ length: input.numberOfChannels }, (_, index) => input.getChannelData(index))
        emit(mixToMono(channels).slice())
      }
      source.connect(processor)
      processor.connect(sink)
    }
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop())
    void context.close().catch(() => undefined)
    throw error
  }

  stream.getAudioTracks().forEach((track) => {
    track.enabled = true
    track.onended = () => {
      if (stopped) return
      options.onEnded?.()
    }
  })

  resume()

  let stopping: Promise<Float32Array> | undefined
  const stop = () => {
    if (stopping) return stopping
    stopped = true
    stopping = (async () => {
      if (worklet) worklet.port.onmessage = null
      if (processor) processor.onaudioprocess = null
      stream.getTracks().forEach((track) => {
        track.onended = null
        track.stop()
      })
      disconnect(worklet)
      disconnect(processor)
      disconnect(source)
      disconnect(sink)
      const rate = context.sampleRate
      if (context.state !== "closed") await context.close().catch(() => undefined)
      const pcm = concatSamples(chunks)
      chunks = []
      return rate === WHISTLE_SAMPLE_RATE ? pcm : resampleLinear(pcm, rate)
    })()
    return stopping
  }

  const setMuted = (next: boolean) => {
    if (stopped || muted === next) return
    muted = next
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !next
    })
    silence.reset()
    options.onLevel?.(0)
    if (!next) resume()
  }

  return { stop, setMuted, resume }
}

function createContext() {
  try {
    return new AudioContext({ sampleRate: WHISTLE_SAMPLE_RATE })
  } catch {
    return new AudioContext()
  }
}

function disconnect(node: AudioNode | undefined) {
  try {
    node?.disconnect()
  } catch {
    // A stream teardown may have disconnected the node already.
  }
}
