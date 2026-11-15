import { describe, expect, test } from "bun:test"
import { shouldContainWheel } from "./home-scroll-controller"

const input = (value: Partial<Parameters<typeof shouldContainWheel>[0]> = {}) => ({
  insideViewport: true,
  nested: false,
  isViewport: false,
  deltaY: 100,
  scrollTop: 0,
  scrollHeight: 400,
  clientHeight: 100,
  ...value,
})

describe("shouldContainWheel", () => {
  test("contains wheel events that originate outside the home viewport", () => {
    expect(shouldContainWheel(input({ insideViewport: false }))).toBe(true)
  })

  test("lets the home viewport scroll when the pointer is over its own content", () => {
    expect(shouldContainWheel(input())).toBe(false)
  })

  test("never contains the home viewport element itself", () => {
    expect(shouldContainWheel(input({ nested: true, isViewport: true }))).toBe(false)
  })

  test("keeps the gesture in a nested scroller while it can move", () => {
    expect(shouldContainWheel(input({ nested: true, scrollTop: 150 }))).toBe(false)
    expect(shouldContainWheel(input({ nested: true, deltaY: -100, scrollTop: 150 }))).toBe(false)
  })

  test("contains the gesture at a nested boundary", () => {
    expect(shouldContainWheel(input({ nested: true, scrollTop: 300 }))).toBe(true)
    expect(shouldContainWheel(input({ nested: true, deltaY: -100, scrollTop: 0 }))).toBe(true)
    expect(shouldContainWheel(input({ nested: true, scrollHeight: 100 }))).toBe(true)
  })
})
