import { describe, expect, test } from "bun:test"
import {
  POINT_AND_ASK_LIMITS,
  buildPointAndAskContextItem,
  formatPointAndAskContext,
  isPointAndAskBridge,
  isPointAndAskPayload,
  pointAndAskImageDataUrl,
  sanitizePointAndAskMetadata,
  sanitizePointAndAskText,
  truncatePointAndAskText,
  validatePointAndAskPayload,
} from "./point-and-ask-context"

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

const basePayload = {
  displayId: "1",
  point: { x: 640.4, y: 360.6 },
  rect: { x: 600, y: 320, width: 100, height: 40 },
  appName: "Firefox",
  windowTitle: "Inbox — Mozilla Firefox",
  role: "push button",
  name: "Send",
  value: "Ready",
  screenshotPngBase64: PNG,
  capturedAt: 1_700_000_000_000,
}

describe("point-and-ask context formatting", () => {
  test("formats a compact block with the question and element metadata", () => {
    const text = formatPointAndAskContext(basePayload, "Why is this disabled?")
    expect(text).toContain("Point & Ask")
    expect(text).toContain("Question: Why is this disabled?")
    expect(text).toContain("Application: Firefox")
    expect(text).toContain("Window: Inbox — Mozilla Firefox")
    expect(text).toContain("Role: push button")
    expect(text).toContain("Name: Send")
    expect(text).toContain("Value: Ready")
    expect(text).toContain("Element bounds: 600, 320, 100 × 40")
    expect(text).toContain("Display: 1")
    expect(text).toContain("Point: 640, 361")
    expect(text).toContain("Captured: 2023-11-14T22:13:20.000Z")
  })

  test("omits the question when it is blank", () => {
    const text = formatPointAndAskContext(basePayload, "   ")
    expect(text).not.toContain("Question:")
  })

  test("formats a payload with missing metadata without empty labels", () => {
    const text = formatPointAndAskContext({
      displayId: "2",
      point: { x: 10, y: 20 },
      screenshotPngBase64: PNG,
      capturedAt: 1_700_000_000_000,
    })
    expect(text).toContain("Point & Ask")
    expect(text).toContain("Display: 2")
    expect(text).toContain("Point: 10, 20")
    expect(text).not.toContain("Application:")
    expect(text).not.toContain("Window:")
    expect(text).not.toContain("Role:")
    expect(text).not.toContain("Name:")
    expect(text).not.toContain("Value:")
    expect(text).not.toContain("Element bounds:")
  })

  test("strips markup and control characters from formatted fields", () => {
    const text = formatPointAndAskContext({
      ...basePayload,
      appName: "<b>Firefox</b>",
      windowTitle: "Inbox\u0000 — <i>Firefox</i>",
      name: "<script>alert(1)</script>Send",
    })
    expect(text).toContain("Application: Firefox")
    expect(text).toContain("Window: Inbox — Firefox")
    expect(text).toContain("Name: Send")
    expect(text).not.toContain("<")
    expect(text).not.toContain("\u0000")
  })
})

describe("point-and-ask sanitization", () => {
  test("strips HTML tags and script bodies", () => {
    expect(sanitizePointAndAskText("<b>Open</b>", 100)).toBe("Open")
    expect(sanitizePointAndAskText("Save<script>alert(1)</script> changes", 100)).toBe("Save changes")
    expect(sanitizePointAndAskText("<img src=x onerror=alert(1)>Click", 100)).toBe("Click")
    expect(sanitizePointAndAskText("<!-- hidden -->Visible", 100)).toBe("Visible")
  })

  test("strips entity-encoded markup", () => {
    expect(sanitizePointAndAskText("&lt;b&gt;Open&lt;/b&gt;", 100)).toBe("Open")
    expect(sanitizePointAndAskText("Fish &amp; Chips", 100)).toBe("Fish & Chips")
  })

  test("strips control characters and collapses whitespace", () => {
    expect(sanitizePointAndAskText("A\u0000B\u0007C", 100)).toBe("ABC")
    expect(sanitizePointAndAskText("  a \n\t b  ", 100)).toBe("a b")
    expect(sanitizePointAndAskText("\u009b31mRed", 100)).toBe("31mRed")
    expect(sanitizePointAndAskText("   ", 100)).toBeUndefined()
    expect(sanitizePointAndAskText(undefined, 100)).toBeUndefined()
  })

  test("truncates by code point and marks the cut", () => {
    expect(truncatePointAndAskText("a😀b", 2)).toBe("a…")
    expect(truncatePointAndAskText("short", 10)).toBe("short")
    expect(truncatePointAndAskText("abc", 1)).toBe("…")

    const long = "x".repeat(1000)
    const sanitized = sanitizePointAndAskText(long, POINT_AND_ASK_LIMITS.name)
    expect(sanitized).toBeDefined()
    expect(Array.from(sanitized ?? "")).toHaveLength(POINT_AND_ASK_LIMITS.name)
    expect(sanitized?.endsWith("…")).toBe(true)
  })

  test("sanitizes every metadata field and drops empty values", () => {
    const metadata = sanitizePointAndAskMetadata({
      ...basePayload,
      appName: "<b>  </b>",
      windowTitle: "Inbox\n—\tFirefox",
      role: "push button\r",
      name: `<script>bad()</script>${"n".repeat(500)}`,
      value: "A\u0000B",
    })
    expect(metadata.appName).toBeUndefined()
    expect(metadata.windowTitle).toBe("Inbox — Firefox")
    expect(metadata.role).toBe("push button")
    expect(Array.from(metadata.name ?? "")).toHaveLength(POINT_AND_ASK_LIMITS.name)
    expect(metadata.value).toBe("AB")
    expect(metadata.rect).toEqual(basePayload.rect)
  })
})

describe("point-and-ask payload validation", () => {
  test("accepts a complete payload", () => {
    const result = validatePointAndAskPayload(basePayload)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.payload.displayId).toBe("1")
    expect(isPointAndAskPayload(basePayload)).toBe(true)
  })

  test("accepts a payload without element metadata", () => {
    const result = validatePointAndAskPayload({
      displayId: "3",
      point: { x: 0, y: 0 },
      screenshotPngBase64: PNG,
      capturedAt: 1,
    })
    expect(result.ok).toBe(true)
  })

  test("rejects an empty screenshot", () => {
    const result = validatePointAndAskPayload({ ...basePayload, screenshotPngBase64: "   " })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("screenshot_empty")
  })

  test("rejects a screenshot that is not a PNG", () => {
    const result = validatePointAndAskPayload({ ...basePayload, screenshotPngBase64: "bm90IGEgcG5n" })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("screenshot_blocked")
  })

  test("rejects an invalid point or rect", () => {
    const point = validatePointAndAskPayload({ ...basePayload, point: { x: Number.NaN, y: 1 } })
    expect(point.ok).toBe(false)
    const rect = validatePointAndAskPayload({ ...basePayload, rect: { x: 0, y: 0, width: 0, height: 10 } })
    expect(rect.ok).toBe(false)
  })

  test("rejects non-string metadata and a missing timestamp", () => {
    expect(validatePointAndAskPayload({ ...basePayload, name: 42 }).ok).toBe(false)
    expect(validatePointAndAskPayload({ ...basePayload, capturedAt: undefined }).ok).toBe(false)
  })

  test("rejects non-objects", () => {
    expect(validatePointAndAskPayload(undefined).ok).toBe(false)
    expect(validatePointAndAskPayload([]).ok).toBe(false)
    expect(validatePointAndAskPayload("payload").ok).toBe(false)
  })
})

describe("point-and-ask context item", () => {
  test("builds a text, image, and metadata item without an action", () => {
    const item = buildPointAndAskContextItem(
      {
        ...basePayload,
        name: "<b>Send</b>\u0000",
      },
      "What is this?",
    )
    expect(item).toBeDefined()
    expect(item?.type).toBe("point-and-ask")
    expect(item?.question).toBe("What is this?")
    expect(item?.text).toContain("Question: What is this?")
    expect(item?.text).toContain("Name: Send")
    expect(item?.text).not.toContain("<b>")
    expect(item?.image).toEqual({
      type: "image",
      mime: "image/png",
      filename: "point-and-ask-1700000000000.png",
      base64: PNG,
    })
    expect(item?.metadata.name).toBe("Send")
    expect(item?.metadata.appName).toBe("Firefox")
    expect(item?.point).toEqual(basePayload.point)
    expect(item?.displayId).toBe("1")
    expect(item?.capturedAt).toBe(1_700_000_000_000)
    expect(Object.keys(item ?? {})).not.toContain("action")
  })

  test("does not build an item from an invalid payload", () => {
    expect(buildPointAndAskContextItem({ ...basePayload, screenshotPngBase64: "" })).toBeUndefined()
  })

  test("provides a data URL for the preview", () => {
    expect(pointAndAskImageDataUrl(PNG)).toBe(`data:image/png;base64,${PNG}`)
  })
})

describe("point-and-ask bridge validation", () => {
  test("accepts the optional preload shape", () => {
    const bridge = {
      capture: async () => ({ ok: false as const, code: "cancelled" as const, message: "no" }),
      cancel: async () => undefined,
      onCaptured: () => () => undefined,
    }
    expect(isPointAndAskBridge(bridge)).toBe(true)
  })

  test("rejects partial or non-object bridges", () => {
    expect(isPointAndAskBridge(undefined)).toBe(false)
    expect(isPointAndAskBridge({ capture: () => undefined })).toBe(false)
    expect(isPointAndAskBridge({ capture: "nope", cancel: () => undefined, onCaptured: () => undefined })).toBe(false)
  })
})
