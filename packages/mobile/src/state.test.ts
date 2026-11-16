import { describe, expect, test } from "bun:test"
import { attachmentSizeError, isSessionStreaming } from "./state"

describe("attachment limits", () => {
  test("accepts files under the per-file and total limits", () => {
    expect(attachmentSizeError([])).toBeUndefined()
    expect(attachmentSizeError([{ name: "notes.txt", size: 2 * 1024 * 1024 }])).toBeUndefined()
    expect(
      attachmentSizeError([
        { name: "one.png", size: 5 * 1024 * 1024 },
        { name: "two.png", size: 5 * 1024 * 1024 },
      ]),
    ).toBeUndefined()
  })

  test("names the file that is over 8 MB", () => {
    expect(attachmentSizeError([{ name: "huge.mov", size: 8 * 1024 * 1024 + 1 }])).toBe(
      "huge.mov is too large. Attach files up to 8 MB.",
    )
  })

  test("rejects a set whose data URLs would pass the body cap", () => {
    expect(
      attachmentSizeError([
        { name: "one.png", size: 6 * 1024 * 1024 },
        { name: "two.png", size: 5 * 1024 * 1024 },
      ]),
    ).toBe("Those attachments are too large. Keep the total under 10 MB.")
  })
})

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
