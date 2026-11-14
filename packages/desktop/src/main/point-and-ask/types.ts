// Wire types for Point & Ask. This module is intentionally free of Electron
// imports: the preload and the renderer both validate payloads with it.

export type PointAndAskPoint = {
  /** Global Electron screen coordinates in device-independent pixels. */
  readonly x: number
  readonly y: number
}

export type PointAndAskRect = {
  /** Global Electron screen coordinates in device-independent pixels. */
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type PointAndAskElement = {
  readonly appName?: string
  readonly windowTitle?: string
  readonly role?: string
  readonly name?: string
  readonly value?: string
  readonly rect?: PointAndAskRect
}

/** What the main process returns when a point was captured successfully. */
export type PointAndAskPayload = {
  readonly displayId: string
  readonly point: PointAndAskPoint
  readonly rect?: PointAndAskRect
  readonly appName?: string
  readonly windowTitle?: string
  readonly role?: string
  readonly name?: string
  readonly value?: string
  /** Raw base64 PNG bytes for the display, without a data URL prefix. */
  readonly screenshotPngBase64: string
  readonly capturedAt: number
}

export type PointAndAskErrorCode =
  | "busy"
  | "cancelled"
  | "display_changed"
  | "focus_lost"
  | "forbidden"
  | "invalid_payload"
  | "overlay_failed"
  | "screenshot_blocked"
  | "screenshot_empty"
  | "screenshot_unavailable"
  | "unsupported"
  | "unknown"

export type PointAndAskCaptureResult =
  | { readonly ok: true; readonly payload: PointAndAskPayload }
  | { readonly ok: false; readonly code: PointAndAskErrorCode; readonly message: string }

export type PointAndAskProviderInput = {
  readonly point: PointAndAskPoint
  readonly display: {
    readonly id: string
    readonly bounds: PointAndAskRect
    readonly scaleFactor: number
  }
}

/**
 * Implemented by an accessibility backend during integration. The controller
 * never drives the OS itself: it only asks a provider what is under a point.
 */
export interface PointAndAskElementProvider {
  resolve(input: PointAndAskProviderInput): Promise<PointAndAskElement | undefined>
}

export const DEFAULT_POINT_AND_ASK_SHORTCUT = "Alt+Shift+P"

export const POINT_AND_ASK_CHANNELS = {
  capture: "point-and-ask:capture",
  cancel: "point-and-ask:cancel",
  captured: "point-and-ask:captured",
} as const

const PNG_BASE64_PREFIX = "iVBORw0KGgo"
const MAX_STRING_LENGTH = 500

export function isPointAndAskPayload(value: unknown): value is PointAndAskPayload {
  return validatePointAndAskPayload(value).ok
}

export type PointAndAskValidation =
  | { readonly ok: true; readonly payload: PointAndAskPayload }
  | {
      readonly ok: false
      readonly code: Extract<PointAndAskErrorCode, "invalid_payload" | "screenshot_empty" | "screenshot_blocked">
      readonly message: string
    }

/**
 * Structural and capability validation for payloads crossing IPC. A success is
 * never allowed to carry an empty screenshot, because the renderer would then
 * show a working Point & Ask panel with nothing to look at.
 */
export function validatePointAndAskPayload(value: unknown): PointAndAskValidation {
  if (!isRecord(value)) return invalid("The capture payload is not an object.")
  if (typeof value.displayId !== "string" || value.displayId.trim().length === 0)
    return invalid("The capture payload has no display id.")
  if (!isPoint(value.point)) return invalid("The capture payload has no valid point.")
  if (value.rect !== undefined && !isRect(value.rect)) return invalid("The capture payload has an invalid element rect.")
  for (const key of ["appName", "windowTitle", "role", "name", "value"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "string")
      return invalid(`The capture payload has a non-string ${key}.`)
  }
  if (typeof value.screenshotPngBase64 !== "string" || value.screenshotPngBase64.trim().length === 0)
    return { ok: false, code: "screenshot_empty", message: "The capture payload has no screenshot." }
  if (!value.screenshotPngBase64.trim().startsWith(PNG_BASE64_PREFIX))
    return { ok: false, code: "screenshot_blocked", message: "The capture payload screenshot is not a PNG." }
  if (typeof value.capturedAt !== "number" || !Number.isFinite(value.capturedAt) || value.capturedAt <= 0)
    return invalid("The capture payload has no valid timestamp.")
  return { ok: true, payload: value as PointAndAskPayload }
}

/** Runtime guard for the object returned by an accessibility provider. */
export function normalizePointAndAskElement(value: unknown): PointAndAskElement | undefined {
  if (!isRecord(value)) return undefined
  const appName = text(value.appName, 200)
  const windowTitle = text(value.windowTitle, 400)
  const role = text(value.role, 120)
  const name = text(value.name, 400)
  const valueText = text(value.value, MAX_STRING_LENGTH)
  const rect = isRect(value.rect) ? value.rect : undefined
  return { appName, windowTitle, role, name, value: valueText, rect }
}

function invalid(message: string): PointAndAskValidation {
  return { ok: false, code: "invalid_payload", message }
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined
  const cleaned = value
    .replace(/[\t\n\r]/g, " ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (cleaned.length === 0) return undefined
  const chars = Array.from(cleaned)
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join("")}…` : cleaned
}

function isPoint(value: unknown): value is PointAndAskPoint {
  if (!isRecord(value)) return false
  return isFiniteNumber(value.x) && isFiniteNumber(value.y)
}

function isRect(value: unknown): value is PointAndAskRect {
  if (!isRecord(value)) return false
  return (
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    isFiniteNumber(value.width) &&
    isFiniteNumber(value.height) &&
    value.width > 0 &&
    value.height > 0
  )
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
