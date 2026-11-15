import { describe, expect, test } from "bun:test"
import {
  classifyScroll,
  didScrollUp,
  nestedConsumesWheel,
  resolveScrollSource,
} from "./create-auto-scroll"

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

describe("resolveScrollSource", () => {
  test("tags a recorded programmatic write as programmatic", () => {
    expect(
      resolveScrollSource({
        programmatic: true,
        layout: false,
        lastInputAt: 900,
        now: 1_000,
      }),
    ).toBe("programmatic")
  })

  test("keeps a reflow as layout even right after the click that caused it", () => {
    expect(
      resolveScrollSource({
        programmatic: false,
        layout: true,
        lastInputAt: 950,
        now: 1_000,
      }),
    ).toBe("layout")
  })

  test("treats fresh input after the layout settled as user scroll", () => {
    expect(
      resolveScrollSource({
        programmatic: false,
        layout: false,
        lastInputAt: 990,
        now: 1_000,
        inputWindow: 300,
      }),
    ).toBe("user")
  })

  test("falls back to layout when no input or write explains the move", () => {
    expect(
      resolveScrollSource({
        programmatic: false,
        layout: false,
        lastInputAt: Number.NEGATIVE_INFINITY,
        now: 1_000,
      }),
    ).toBe("layout")
  })
})

describe("classifyScroll", () => {
  const input = {
    previous: 1_000,
    next: 200,
    scrollable: true,
    distanceFromBottom: 2_000,
    threshold: 10,
  }

  test("ignores layout and programmatic moves even when they go up", () => {
    expect(classifyScroll({ ...input, source: "layout" })).toBe("ignore")
    expect(classifyScroll({ ...input, source: "programmatic" })).toBe("ignore")
  })

  test("a user move up leaves the bottom", () => {
    expect(classifyScroll({ ...input, source: "user" })).toBe("depart")
  })

  test("a user move near the bottom returns ownership", () => {
    expect(classifyScroll({ ...input, source: "user", distanceFromBottom: 4 })).toBe("bottom")
    expect(classifyScroll({ ...input, source: "user", scrollable: false })).toBe("bottom")
  })

  test("the first observed user scroll does not depart", () => {
    expect(classifyScroll({ ...input, source: "user", previous: undefined })).toBe("hold")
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
