import { describe, expect, test } from "bun:test"
import { clampScrollTop, createSmoothScroll } from "./smooth-scroll"

function element(input: { scrollTop?: number; scrollHeight?: number; clientHeight?: number }): HTMLElement {
  return {
    scrollTop: input.scrollTop ?? 0,
    scrollHeight: input.scrollHeight ?? 1000,
    clientHeight: input.clientHeight ?? 400,
  } as HTMLElement
}

function scrollableElement(input: { scrollHeight?: number; clientHeight?: number }): {
  element: HTMLElement
  state: { scrollTop: number; scrollHeight: number; clientHeight: number }
} {
  const state = {
    scrollTop: 0,
    scrollHeight: input.scrollHeight ?? 1000,
    clientHeight: input.clientHeight ?? 400,
  }
  const target = {} as HTMLElement
  Object.defineProperties(target, {
    scrollTop: {
      get: () => state.scrollTop,
      set: (value: number) => {
        state.scrollTop = Math.max(0, Math.min(value, state.scrollHeight - state.clientHeight))
      },
    },
    scrollHeight: { get: () => state.scrollHeight },
    clientHeight: { get: () => state.clientHeight },
  })
  return { element: target, state }
}

async function frames(count: number) {
  for (let index = 0; index < count; index++) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
}

describe("smooth scroll", () => {
  test("clamps the target to the scrollable range", () => {
    const el = element({ scrollHeight: 1000, clientHeight: 400 })
    expect(clampScrollTop(el, -50)).toBe(0)
    expect(clampScrollTop(el, 600)).toBe(600)
    expect(clampScrollTop(el, 5000)).toBe(600)
  })

  test("sets the position directly when motion is reduced or unavailable", () => {
    const el = element({ scrollTop: 100, scrollHeight: 1000, clientHeight: 400 })
    const scroller = createSmoothScroll(() => el, { reducedMotion: () => true })
    scroller.to(700)
    expect(el.scrollTop).toBe(600)
    expect(scroller.animating()).toBe(false)
  })

  test("toEnd targets the bottom of the scroll range", () => {
    const el = element({ scrollTop: 0, scrollHeight: 900, clientHeight: 400 })
    const scroller = createSmoothScroll(() => el, { reducedMotion: () => true })
    scroller.toEnd()
    expect(el.scrollTop).toBe(500)
  })

  test("does nothing without an element", () => {
    const scroller = createSmoothScroll(() => null)
    expect(() => scroller.to(100)).not.toThrow()
    expect(scroller.animating()).toBe(false)
  })

  test("cancel stops an in-flight animation", () => {
    const el = element({ scrollTop: 0, scrollHeight: 1000, clientHeight: 400 })
    const scroller = createSmoothScroll(() => el, { reducedMotion: () => false })
    scroller.to(600)
    expect(scroller.animating()).toBe(true)
    scroller.cancel()
    expect(scroller.animating()).toBe(false)
  })

  test("re-clamps an in-flight end target when the content shrinks", async () => {
    const { element: el, state } = scrollableElement({ scrollHeight: 1000, clientHeight: 400 })
    const scroller = createSmoothScroll(() => el, { reducedMotion: () => false })
    scroller.toEnd()
    expect(scroller.animating()).toBe(true)

    // Streaming/layout shrank the transcript while the ease was running. The
    // old 600px target is now past the 100px maximum; it must not write forever.
    state.scrollHeight = 500
    await frames(500)

    expect(scroller.animating()).toBe(false)
    expect(state.scrollTop).toBe(100)
  })

  test("user input during a streaming ease leaves the viewport where they put it", async () => {
    const { element: el, state } = scrollableElement({ scrollHeight: 40_000, clientHeight: 400 })
    const scroller = createSmoothScroll(() => el, { reducedMotion: () => false })
    scroller.toEnd()
    await frames(3)
    expect(state.scrollTop).toBeGreaterThan(0)

    // The caller cancels on wheel/touch/pointer/key before applying the gesture.
    scroller.cancel()
    el.scrollTop = 1_200
    await frames(30)

    expect(scroller.animating()).toBe(false)
    expect(state.scrollTop).toBe(1_200)
  })
})
