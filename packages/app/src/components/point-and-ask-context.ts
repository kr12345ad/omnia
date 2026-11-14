// Pure Point & Ask context helpers. Everything here is deterministic and free
// of Solid, Electron, and DOM APIs so the sanitizer, validator, and formatter
// can be tested directly.

export type PointAndAskPoint = {
  /** Global screen coordinates in device-independent pixels. */
  x: number
  y: number
}

export type PointAndAskRect = {
  /** Global screen coordinates in device-independent pixels. */
  x: number
  y: number
  width: number
  height: number
}

export type PointAndAskPayload = {
  displayId: string
  point: PointAndAskPoint
  rect?: PointAndAskRect
  appName?: string
  windowTitle?: string
  role?: string
  name?: string
  value?: string
  /** Raw base64 PNG bytes, without a data URL prefix. */
  screenshotPngBase64: string
  capturedAt: number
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
  | { ok: true; payload: PointAndAskPayload }
  | { ok: false; code: PointAndAskErrorCode; message: string }

/** The optional preload contract. Browser builds simply have no bridge. */
export type PointAndAskBridge = {
  capture(): Promise<PointAndAskCaptureResult>
  cancel(): Promise<void>
  onCaptured(callback: (payload: PointAndAskPayload) => void): () => void
}

export type PointAndAskValidationFailure = {
  ok: false
  code: Extract<PointAndAskErrorCode, "invalid_payload" | "screenshot_empty" | "screenshot_blocked">
  message: string
}

export type PointAndAskValidation = { ok: true; payload: PointAndAskPayload } | PointAndAskValidationFailure

export type PointAndAskMetadata = {
  appName?: string
  windowTitle?: string
  role?: string
  name?: string
  value?: string
  rect?: PointAndAskRect
}

export type PointAndAskImageAttachment = {
  type: "image"
  mime: "image/png"
  filename: string
  /** Raw base64 PNG bytes. The composer decides how to store the blob. */
  base64: string
}

/**
 * The value handed to `onInsertContext`. The composer is deliberately not
 * edited by this workstream: integration maps this shape onto its own prompt
 * context item. No field describes an action, so the item cannot click the
 * captured element.
 */
export type PointAndAskContextItem = {
  type: "point-and-ask"
  text: string
  question?: string
  image: PointAndAskImageAttachment
  metadata: PointAndAskMetadata
  displayId: string
  point: PointAndAskPoint
  capturedAt: number
}

export const POINT_AND_ASK_LIMITS = {
  appName: 80,
  windowTitle: 160,
  role: 80,
  name: 200,
  value: 300,
  question: 600,
} as const

const PNG_BASE64_PREFIX = "iVBORw0KGgo"
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g
const LINE_BREAKS = /\r\n?/g
const WHITESPACE = /\s+/g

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

export function isPointAndAskPayload(value: unknown): value is PointAndAskPayload {
  return validatePointAndAskPayload(value).ok
}

export function isPointAndAskBridge(value: unknown): value is PointAndAskBridge {
  if (!isRecord(value)) return false
  return (
    typeof value.capture === "function" &&
    typeof value.cancel === "function" &&
    typeof value.onCaptured === "function"
  )
}

/**
 * Metadata is untrusted: an accessibility element's name can contain markup,
 * terminal escapes, or an unbounded value. Strip tags and control characters,
 * collapse whitespace, then truncate by code point so surrogate pairs survive.
 */
export function sanitizePointAndAskText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined
  const stripped = stripHtml(value).replace(LINE_BREAKS, "\n").replace(CONTROL_CHARACTERS, "")
  const collapsed = stripped.replace(WHITESPACE, " ").trim()
  if (collapsed.length === 0) return undefined
  return truncatePointAndAskText(collapsed, maxLength)
}

export function truncatePointAndAskText(value: string, maxLength: number): string {
  const limit = Math.max(1, Math.floor(maxLength))
  const characters = Array.from(value)
  if (characters.length <= limit) return value
  if (limit === 1) return "…"
  return `${characters.slice(0, limit - 1).join("")}…`
}

export function sanitizePointAndAskMetadata(payload: PointAndAskPayload): PointAndAskMetadata {
  const metadata: PointAndAskMetadata = {}
  const appName = sanitizePointAndAskText(payload.appName, POINT_AND_ASK_LIMITS.appName)
  const windowTitle = sanitizePointAndAskText(payload.windowTitle, POINT_AND_ASK_LIMITS.windowTitle)
  const role = sanitizePointAndAskText(payload.role, POINT_AND_ASK_LIMITS.role)
  const name = sanitizePointAndAskText(payload.name, POINT_AND_ASK_LIMITS.name)
  const value = sanitizePointAndAskText(payload.value, POINT_AND_ASK_LIMITS.value)
  if (appName !== undefined) metadata.appName = appName
  if (windowTitle !== undefined) metadata.windowTitle = windowTitle
  if (role !== undefined) metadata.role = role
  if (name !== undefined) metadata.name = name
  if (value !== undefined) metadata.value = value
  if (payload.rect !== undefined) metadata.rect = { ...payload.rect }
  return metadata
}

/** Compact plain-text block for the model and for the context chip preview. */
export function formatPointAndAskContext(payload: PointAndAskPayload, question?: string): string {
  const metadata = sanitizePointAndAskMetadata(payload)
  const lines = ["Point & Ask"]
  const cleanQuestion = sanitizeQuestion(question)
  if (cleanQuestion !== undefined) lines.push(`Question: ${cleanQuestion}`)
  if (metadata.appName !== undefined) lines.push(`Application: ${metadata.appName}`)
  if (metadata.windowTitle !== undefined) lines.push(`Window: ${metadata.windowTitle}`)
  if (metadata.role !== undefined) lines.push(`Role: ${metadata.role}`)
  if (metadata.name !== undefined) lines.push(`Name: ${metadata.name}`)
  if (metadata.value !== undefined) lines.push(`Value: ${metadata.value}`)
  if (metadata.rect !== undefined)
    lines.push(
      `Element bounds: ${round(metadata.rect.x)}, ${round(metadata.rect.y)}, ${round(metadata.rect.width)} × ${round(metadata.rect.height)}`,
    )
  lines.push(`Display: ${sanitizePointAndAskText(payload.displayId, 120) ?? payload.displayId.trim()}`)
  lines.push(`Point: ${round(payload.point.x)}, ${round(payload.point.y)}`)
  lines.push(`Captured: ${formatTimestamp(payload.capturedAt)}`)
  return lines.join("\n")
}

export function buildPointAndAskContextItem(
  value: unknown,
  question?: string,
): PointAndAskContextItem | undefined {
  const validated = validatePointAndAskPayload(value)
  if (!validated.ok) return undefined
  const payload = validated.payload
  const cleanQuestion = sanitizeQuestion(question)
  return {
    type: "point-and-ask",
    text: formatPointAndAskContext(payload, cleanQuestion),
    ...(cleanQuestion === undefined ? {} : { question: cleanQuestion }),
    image: {
      type: "image",
      mime: "image/png",
      filename: `point-and-ask-${payload.capturedAt}.png`,
      base64: payload.screenshotPngBase64,
    },
    metadata: sanitizePointAndAskMetadata(payload),
    displayId: sanitizePointAndAskText(payload.displayId, 120) ?? payload.displayId.trim(),
    point: { ...payload.point },
    capturedAt: payload.capturedAt,
  }
}

export function pointAndAskImageDataUrl(base64: string): string {
  return `data:image/png;base64,${base64}`
}

export function sanitizeQuestion(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const stripped = value.replace(LINE_BREAKS, "\n").replace(CONTROL_CHARACTERS, "")
  const collapsed = stripped.replace(WHITESPACE, " ").trim()
  if (collapsed.length === 0) return undefined
  return truncatePointAndAskText(collapsed, POINT_AND_ASK_LIMITS.question)
}

function stripHtml(value: string): string {
  // Run twice so entity-encoded markup (`&lt;b&gt;`) cannot survive as tags
  // after the first decode.
  return stripTags(decodeEntities(stripTags(value)))
}

function stripTags(value: string): string {
  return value
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
}

function decodeEntities(value: string): string {
  const entities: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"',
    "#39": "'",
  }
  return value.replace(/&(#39|amp|apos|gt|lt|nbsp|quot);/gi, (match, name: string) => {
    return entities[name.toLowerCase()] ?? match
  })
}

function formatTimestamp(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toISOString()
}

function round(value: number): number {
  return Math.round(value)
}

function invalid(message: string): PointAndAskValidationFailure {
  return { ok: false, code: "invalid_payload", message }
}

function isPoint(value: unknown): value is PointAndAskPoint {
  if (!isRecord(value)) return false
  return Number.isFinite(value.x) && Number.isFinite(value.y)
}

function isRect(value: unknown): value is PointAndAskRect {
  if (!isRecord(value)) return false
  return (
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.width) &&
    Number.isFinite(value.height) &&
    (value.width as number) > 0 &&
    (value.height as number) > 0
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
