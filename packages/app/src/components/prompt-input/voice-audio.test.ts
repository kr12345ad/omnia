import { describe, expect, test } from "bun:test"
import {
  createSilenceTracker,
  decodeWav,
  hasSignal,
  mixToMono,
  resampleLinear,
  WHISTLE_SAMPLE_RATE,
} from "./voice-audio"

function encodeWav(channels: Float32Array[], sampleRate: number, bitsPerSample = 16) {
  const frames = channels[0]?.length ?? 0
  const bytesPerSample = bitsPerSample / 8
  const dataSize = frames * channels.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const tag = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index))
  }

  tag(0, "RIFF")
  view.setUint32(4, 36 + dataSize, true)
  tag(8, "WAVE")
  tag(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels.length, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels.length * bytesPerSample, true)
  view.setUint16(32, channels.length * bytesPerSample, true)
  view.setUint16(34, bitsPerSample, true)
  tag(36, "data")
  view.setUint32(40, dataSize, true)

  let offset = 44
  for (let frame = 0; frame < frames; frame++) {
    for (const channel of channels) {
      const sample = Math.max(-1, Math.min(1, channel[frame] ?? 0))
      view.setInt16(offset, Math.round(sample * 32767), true)
      offset += 2
    }
  }
  return new Uint8Array(buffer)
}

describe("voice audio", () => {
  test("decodes a 16-bit mono WAV", () => {
    const wav = decodeWav(encodeWav([new Float32Array([0, 0.5, -0.5, 1, -1])], 8000))
    expect(wav.sampleRate).toBe(8000)
    expect(wav.channels).toHaveLength(1)
    expect(wav.channels[0]).toHaveLength(5)
    expect(wav.channels[0]![0]).toBe(0)
    expect(wav.channels[0]![1]).toBeCloseTo(0.5, 3)
    expect(wav.channels[0]![2]).toBeCloseTo(-0.5, 3)
    expect(wav.channels[0]![3]).toBeCloseTo(1, 3)
    expect(wav.channels[0]![4]).toBeCloseTo(-1, 3)
  })

  test("deinterleaves stereo WAV channels", () => {
    const wav = decodeWav(encodeWav([new Float32Array([1, 0, -1]), new Float32Array([0.5, -0.5, 0])], 16_000))
    expect(wav.channels).toHaveLength(2)
    expect(wav.channels[0]![0]).toBeCloseTo(1, 3)
    expect(wav.channels[0]![1]).toBe(0)
    expect(wav.channels[0]![2]).toBeCloseTo(-1, 3)
    expect(wav.channels[1]![0]).toBeCloseTo(0.5, 3)
    expect(wav.channels[1]![1]).toBeCloseTo(-0.5, 3)
    expect(wav.channels[1]![2]).toBe(0)
  })

  test("rejects a WAV that is not PCM or float", () => {
    const bytes = encodeWav([new Float32Array([0, 1])], 8000)
    new DataView(bytes.buffer).setUint16(20, 2, true)
    expect(() => decodeWav(bytes)).toThrow("Unsupported WAV format")
  })

  test("rejects a file without RIFF/WAVE headers", () => {
    expect(() => decodeWav(new Uint8Array(32))).toThrow("Not a WAV file")
  })

  test("mixes stereo to mono by averaging channels", () => {
    const mono = mixToMono([new Float32Array([1, -1]), new Float32Array([0.5, 0.5])])
    expect(Array.from(mono)).toEqual([0.75, -0.25])
  })

  test("returns a mono channel unchanged and handles no channels", () => {
    const channel = new Float32Array([0.25, -0.25])
    expect(mixToMono([channel])).toBe(channel)
    expect(mixToMono([])).toHaveLength(0)
  })

  test("resamples 8 kHz to 16 kHz with linear interpolation", () => {
    const output = resampleLinear(new Float32Array([0, 1, 0, -1]), 8000)
    expect(output).toHaveLength(8)
    expect(Array.from(output)).toEqual([0, 0.5, 1, 0.5, 0, -0.5, -1, -1])
  })

  test("resamples 48 kHz to 16 kHz at the model rate", () => {
    const input = new Float32Array(4800)
    for (let index = 0; index < input.length; index++) input[index] = index / input.length
    const output = resampleLinear(input, 48_000)
    expect(output).toHaveLength(1600)
    expect(output[0]).toBe(0)
    expect(output[output.length - 1]).toBeCloseTo(1, 2)
  })

  test("leaves an already 16 kHz clip alone", () => {
    const input = new Float32Array([0.1, 0.2])
    expect(resampleLinear(input, WHISTLE_SAMPLE_RATE)).toBe(input)
    expect(resampleLinear(new Float32Array(0), 44_100)).toHaveLength(0)
  })

  test("detects silence and signal", () => {
    expect(hasSignal(new Float32Array([0, 0, 0]))).toBe(false)
    expect(hasSignal(new Float32Array([0, 0.01, 0]))).toBe(true)
    expect(hasSignal(new Float32Array([0, 0.0001, 0]))).toBe(false)
    expect(hasSignal(new Float32Array([0, 0.0001, 0]), 0.00001)).toBe(true)
  })

  test("finishes a sentence after two seconds of silence following speech", () => {
    const tracker = createSilenceTracker()
    for (let index = 0; index < 3; index++) expect(tracker.push(0.05)).toBe(false)
    for (let index = 0; index < 19; index++) expect(tracker.push(0)).toBe(false)
    expect(tracker.push(0)).toBe(true)
  })

  test("never finishes on silence when nobody has spoken", () => {
    const tracker = createSilenceTracker()
    for (let index = 0; index < 50; index++) expect(tracker.push(0)).toBe(false)
  })

  test("a short pause is not the end of the sentence", () => {
    const tracker = createSilenceTracker()
    for (let index = 0; index < 3; index++) tracker.push(0.05)
    for (let index = 0; index < 10; index++) expect(tracker.push(0)).toBe(false)
    tracker.push(0.05)
    for (let index = 0; index < 10; index++) expect(tracker.push(0)).toBe(false)
    tracker.reset()
    for (let index = 0; index < 30; index++) expect(tracker.push(0)).toBe(false)
  })
})
