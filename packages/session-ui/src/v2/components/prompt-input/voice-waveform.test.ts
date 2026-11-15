import { describe, expect, test } from "bun:test"
import { waveformSquares } from "./voice-waveform"

describe("voice waveform", () => {
  test("maps a level and bar weight to filled squares", () => {
    expect(waveformSquares(0, 1)).toBe(0)
    expect(waveformSquares(0.2, 1)).toBe(1)
    expect(waveformSquares(0.5, 1)).toBe(3)
    expect(waveformSquares(1, 1)).toBe(5)
    expect(waveformSquares(1, 0.45)).toBe(2)
    expect(waveformSquares(Number.NaN, 1)).toBe(0)
    expect(waveformSquares(-1, 1)).toBe(0)
    expect(waveformSquares(2, 1)).toBe(5)
  })
})
