import { describe, expect, test } from "bun:test"
import { concatSamples, createSilenceTracker, decodeWav, resampleLinear, WHISTLE_SAMPLE_RATE } from "./audio"

function encodeWav(channels: Float32Array[], sampleRate: number) {
  const frames = channels[0]?.length ?? 0
  const dataSize = frames * channels.length * 2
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
  view.setUint32(28, sampleRate * channels.length * 2, true)
  view.setUint16(32, channels.length * 2, true)
  view.setUint16(34, 16, true)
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
  test("decodes 16-bit PCM WAV into float channels", () => {
    const wav = decodeWav(encodeWav([new Float32Array([0, 0.5, -0.5, 1, -1])], 8000))
    expect(wav.sampleRate).toBe(8000)
    expect(wav.channels).toHaveLength(1)
    expect(wav.channels[0][1]).toBeCloseTo(0.5, 3)
    expect(wav.channels[0][2]).toBeCloseTo(-0.5, 3)
  })

  test("resamples 8 kHz to the 16 kHz model rate", () => {
    const output = resampleLinear(new Float32Array([0, 1, 0, -1]), 8000)
    expect(output).toHaveLength(8)
    expect(Array.from(output)).toEqual([0, 0.5, 1, 0.5, 0, -0.5, -1, -1])
    expect(resampleLinear(new Float32Array([0.1]), WHISTLE_SAMPLE_RATE)).toHaveLength(1)
  })

  test("concatenates captured PCM chunks in order", () => {
    const joined = concatSamples([new Float32Array([1, 2]), new Float32Array([]), new Float32Array([3])])
    expect(Array.from(joined)).toEqual([1, 2, 3])
  })

  test("finishes a sentence after two seconds of silence following speech", () => {
    const tracker = createSilenceTracker()
    for (let index = 0; index < 3; index++) expect(tracker.push(0.05)).toBe(false)
    for (let index = 0; index < 19; index++) expect(tracker.push(0)).toBe(false)
    expect(tracker.push(0)).toBe(true)
  })

  test("does not finish on silence before anyone has spoken", () => {
    const tracker = createSilenceTracker()
    for (let index = 0; index < 50; index++) expect(tracker.push(0)).toBe(false)
  })

  test("a short pause is not the end of the sentence", () => {
    const tracker = createSilenceTracker()
    for (let index = 0; index < 3; index++) tracker.push(0.05)
    for (let index = 0; index < 10; index++) expect(tracker.push(0)).toBe(false)
    tracker.push(0.05)
    for (let index = 0; index < 10; index++) expect(tracker.push(0)).toBe(false)
  })
})
