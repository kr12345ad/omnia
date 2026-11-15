import { describe, expect, test } from "bun:test"
import { didScrollUp, nestedConsumesWheel } from "./create-auto-scroll"

describe("didScrollUp", () => {
  test("ignores the first observed scroll", () => {
    expect(didScrollUp(undefined, 120)).toBe(false)
  })

  test("allows one pixel of rounding jitter", () => {
    expect(didScrollUp(120, 119)).toBe(false)
    expect(didScrollUp(120, 120)).toBe(false)
  })

  test("detects a backward move", () => {
    expect(didScrollUp(120, 118)).toBe(true)
    expect(didScrollUp(120, 0)).toBe(true)
  })

  test("treats forward movement as programmatic anchoring", () => {
    expect(didScrollUp(120, 121)).toBe(false)
    expect(didScrollUp(120, 4_000)).toBe(false)
  })
})

describe("nestedConsumesWheel", () => {
  const element = (scrollTop: number, clientHeight = 100, scrollHeight = 400) =>
    ({ scrollTop, clientHeight, scrollHeight }) as HTMLElement

  test("consumes upward wheel only while it can move up", () => {
    expect(nestedConsumesWheel(element(50), -10)).toBe(true)
    expect(nestedConsumesWheel(element(0), -10)).toBe(false)
  })

  test("consumes downward wheel only while it can move down", () => {
    expect(nestedConsumesWheel(element(50), 10)).toBe(true)
    expect(nestedConsumesWheel(element(300), 10)).toBe(false)
    expect(nestedConsumesWheel(element(0, 100, 100), 10)).toBe(false)
  })

  test("ignores a zero delta", () => {
    expect(nestedConsumesWheel(element(50), 0)).toBe(false)
  })
})
