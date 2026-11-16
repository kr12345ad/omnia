import { describe, expect, test } from "bun:test"
import { isSessionStreaming } from "./state"

describe("streaming session selection", () => {
  test("marks only the open session as streaming", () => {
    const busy = new Set(["session-a", "session-b"])
    expect(isSessionStreaming("session-a", busy)).toBe(true)
    expect(isSessionStreaming("session-b", busy)).toBe(true)
    expect(isSessionStreaming("session-c", busy)).toBe(false)
  })

  test("a background busy session does not mark the open one", () => {
    expect(isSessionStreaming("session-a", new Set(["session-b"]))).toBe(false)
  })

  test("no selection is never streaming", () => {
    expect(isSessionStreaming(undefined, new Set(["session-a"]))).toBe(false)
  })
})
