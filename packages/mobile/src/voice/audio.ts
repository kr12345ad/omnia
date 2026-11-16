export const WHISTLE_SAMPLE_RATE = 16_000

// Whistle takes 16 kHz mono PCM. Microphones usually hand back 44.1 or 48 kHz,
// so the capture pipeline keeps the native rate while listening and this
// resampler brings the finished sentence to the model's rate once.
export function resampleLinear(
  samples: Float32Array,
  inputRate: number,
  outputRate = WHISTLE_SAMPLE_RATE,
): Float32Array {
  if (!Number.isFinite(inputRate) || inputRate <= 0) throw new Error("Invalid input sample rate")
  if (!Number.isFinite(outputRate) || outputRate <= 0) throw new Error("Invalid output sample rate")
  if (samples.length === 0) return new Float32Array(0)
  if (inputRate === outputRate) return samples

  const ratio = inputRate / outputRate
  const length = Math.max(1, Math.round(samples.length / ratio))
  const output = new Float32Array(length)
  for (let index = 0; index < length; index++) {
    const position = index * ratio
    const start = Math.floor(position)
    const end = Math.min(start + 1, samples.length - 1)
    const fraction = position - start
    output[index] = samples[start] * (1 - fraction) + samples[end] * fraction
  }
  return output
}

export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0)
  if (channels.length === 1) return channels[0]
  const length = Math.min(...channels.map((channel) => channel.length))
  const mono = new Float32Array(length)
  for (let index = 0; index < length; index++) {
    let sum = 0
    for (const channel of channels) sum += channel[index]
    mono[index] = sum / channels.length
  }
  return mono
}

export function concatSamples(chunks: readonly Float32Array[]): Float32Array {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0)
  const output = new Float32Array(length)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

export function hasSignal(samples: Float32Array, threshold = 0.001) {
  for (const sample of samples) {
    if (Math.abs(sample) > threshold) return true
  }
  return false
}

export type DecodedWav = {
  sampleRate: number
  channels: Float32Array[]
}

// A small RIFF reader for the local smoke script and tests. The app itself
// captures PCM directly with Web Audio, not this parser.
export function decodeWav(input: ArrayBuffer | Uint8Array): DecodedWav {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number) =>
    String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])

  if (bytes.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file")

  let format: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | undefined
  let data: { offset: number; size: number } | undefined

  for (let offset = 12; offset + 8 <= bytes.byteLength; ) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    const end = Math.min(start + size, bytes.byteLength)
    if (id === "fmt ") {
      format = {
        audioFormat: view.getUint16(start, true),
        channels: view.getUint16(start + 2, true),
        sampleRate: view.getUint32(start + 4, true),
        bitsPerSample: view.getUint16(start + 14, true),
      }
    }
    if (id === "data") data = { offset: start, size: end - start }
    offset = start + size + (size % 2)
  }

  if (!format) throw new Error("WAV is missing a fmt chunk")
  if (!data) throw new Error("WAV is missing a data chunk")
  if (format.channels < 1) throw new Error("WAV has no channels")
  if (format.sampleRate < 1) throw new Error("WAV has no sample rate")

  const bytesPerSample = format.bitsPerSample / 8
  if (!Number.isInteger(bytesPerSample) || bytesPerSample < 1) throw new Error("Unsupported WAV sample size")
  const frameSize = bytesPerSample * format.channels
  const frames = Math.floor(data.size / frameSize)
  const channels = Array.from({ length: format.channels }, () => new Float32Array(frames))

  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < format.channels; channel++) {
      const offset = data.offset + frame * frameSize + channel * bytesPerSample
      channels[channel][frame] = readSample(view, offset, format.audioFormat, format.bitsPerSample)
    }
  }

  return { sampleRate: format.sampleRate, channels }
}

function readSample(view: DataView, offset: number, audioFormat: number, bitsPerSample: number) {
  if (audioFormat === 3) {
    if (bitsPerSample !== 32) throw new Error("Unsupported WAV float size")
    return view.getFloat32(offset, true)
  }
  if (audioFormat !== 1) throw new Error(`Unsupported WAV format ${audioFormat}`)
  if (bitsPerSample === 8) return (view.getUint8(offset) - 128) / 128
  if (bitsPerSample === 16) return view.getInt16(offset, true) / 32768
  if (bitsPerSample === 24) {
    const value = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16)
    return (value & 0x800000 ? value - 0x1000000 : value) / 8388608
  }
  if (bitsPerSample === 32) return view.getInt32(offset, true) / 2147483648
  throw new Error(`Unsupported WAV sample size ${bitsPerSample}`)
}

/**
 * A push-to-talk sentence ends when the reader has spoken and then stopped.
 * The tracker is time-based rather than a single threshold: one quiet frame is
 * a pause, two seconds of quiet after real speech is the end of the sentence.
 */
export type SilenceTracker = {
  push(rms: number): boolean
  reset(): void
}

export function createSilenceTracker(options?: {
  speechRms?: number
  silenceRms?: number
  speechMs?: number
  silenceMs?: number
  stepMs?: number
}): SilenceTracker {
  const speechRms = options?.speechRms ?? 0.02
  const silenceRms = options?.silenceRms ?? 0.01
  const speechMs = options?.speechMs ?? 250
  const silenceMs = options?.silenceMs ?? 2_000
  const stepMs = options?.stepMs ?? 100
  let spoken = 0
  let quiet = 0

  return {
    push(rms) {
      if (!Number.isFinite(rms)) return false
      if (rms >= speechRms) {
        spoken += stepMs
        quiet = 0
      } else if (spoken >= speechMs && rms < silenceRms) {
        quiet += stepMs
      }
      return spoken >= speechMs && quiet >= silenceMs
    },
    reset() {
      spoken = 0
      quiet = 0
    },
  }
}
