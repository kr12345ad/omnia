import { describe, expect, test } from "bun:test"
import {
  isPointAndAskPayload,
  normalizePointAndAskElement,
  validatePointAndAskPayload,
} from "./types"

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

const payload = {
  displayId: "1",
  point: { x: 120, y: 240 },
  rect: { x: 100, y: 220, width: 40, height: 40 },
  appName: "Firefox",
  windowTitle: "Inbox",
  role: "push button",
  name: "Send",
  value: "Ready",
  screenshotPngBase64: PNG,
  capturedAt: 1_700_000_000_000,
}

describe("point-and-ask wire payload", () => {
  test("accepts a complete payload with a real PNG", () => {
    expect(validatePointAndAskPayload(payload).ok).toBe(true)
    expect(isPointAndAskPayload(payload)).toBe(true)
  })

  test("accepts a payload without optional element metadata", () => {
    expect(
      validatePointAndAskPayload({
        displayId: "2",
        point: { x: 0, y: 0 },
        screenshotPngBase64: PNG,
        capturedAt: 1,
      }).ok,
    ).toBe(true)
  })

  test("never treats an empty screenshot as success", () => {
    const result = validatePointAndAskPayload({ ...payload, screenshotPngBase64: "  " })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("screenshot_empty")
  })

  test("rejects non-PNG screenshots", () => {
    const result = validatePointAndAskPayload({ ...payload, screenshotPngBase64: "R0lGODlhAQAB" })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("screenshot_blocked")
  })

  test("rejects malformed coordinates, rects, metadata, and timestamps", () => {
    expect(validatePointAndAskPayload({ ...payload, point: { x: Number.POSITIVE_INFINITY, y: 0 } }).ok).toBe(false)
    expect(validatePointAndAskPayload({ ...payload, rect: { x: 0, y: 0, width: -1, height: 1 } }).ok).toBe(false)
    expect(validatePointAndAskPayload({ ...payload, windowTitle: 7 }).ok).toBe(false)
    expect(validatePointAndAskPayload({ ...payload, capturedAt: 0 }).ok).toBe(false)
  })
})

describe("point-and-ask element normalization", () => {
  test("keeps valid fields and strips control characters", () => {
    const element = normalizePointAndAskElement({
      appName: "  Firefox  ",
      windowTitle: "Inbox\u0000\n— Firefox",
      role: " push button ",
      name: "Send",
      value: "Ready\u0007",
      rect: payload.rect,
      ignored: "nope",
    })
    expect(element).toEqual({
      appName: "Firefox",
      windowTitle: "Inbox — Firefox",
      role: "push button",
      name: "Send",
      value: "Ready",
      rect: payload.rect,
    })
  })

  test("omits absent and invalid fields instead of failing the capture", () => {
    expect(normalizePointAndAskElement({})).toEqual({
      appName: undefined,
      windowTitle: undefined,
      role: undefined,
      name: undefined,
      value: undefined,
      rect: undefined,
    })
    expect(normalizePointAndAskElement({ rect: { x: 0, y: 0, width: 0, height: 0 } })?.rect).toBeUndefined()
    expect(normalizePointAndAskElement({ name: 42 })).toBeDefined()
    expect(normalizePointAndAskElement(undefined)).toBeUndefined()
    expect(normalizePointAndAskElement("element")).toBeUndefined()
  })

  test("bounds metadata text before it crosses IPC", () => {
    const element = normalizePointAndAskElement({ name: "n".repeat(1000), value: "v".repeat(1000) })
    expect(Array.from(element?.name ?? "")).toHaveLength(400)
    expect(Array.from(element?.value ?? "")).toHaveLength(500)
    expect(element?.name?.endsWith("…")).toBe(true)
    expect(element?.value?.endsWith("…")).toBe(true)
  })
})
