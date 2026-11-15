import { describe, expect, test } from "bun:test"
import { voiceWaveformLevels, waveformSquares } from "./voice-waveform"

describe("voice waveform", () => {
  test("maps a level to filled squares", () => {
    expect(waveformSquares(0)).toBe(0)
    expect(waveformSquares(0.2)).toBe(1)
    expect(waveformSquares(0.5)).toBe(3)
    expect(waveformSquares(1)).toBe(5)
    expect(waveformSquares(Number.NaN)).toBe(0)
    expect(waveformSquares(-1)).toBe(0)
    expect(waveformSquares(2)).toBe(5)
  })

  test("fills the default 96-column surface", () => {
    expect(voiceWaveformLevels([0.5])).toHaveLength(96)
    expect(voiceWaveformLevels([0.5])[95]).toBe(0.5)
  })

  test("pads a short history on the left and keeps a fixed width", () => {
    const levels = voiceWaveformLevels([0.2, 0.4], 5)
    expect(levels).toEqual([0, 0, 0, 0.2, 0.4])
  })

  test("keeps only the most recent columns and clamps values", () => {
    const levels = voiceWaveformLevels([0.1, 0.2, 0.3, 0.4, 0.5, 2, -1], 4)
    expect(levels).toEqual([0.4, 0.5, 1, 0])
  })
})
