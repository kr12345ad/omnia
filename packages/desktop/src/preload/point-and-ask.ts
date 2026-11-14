import { contextBridge, ipcRenderer } from "electron"
import {
  POINT_AND_ASK_CHANNELS,
  validatePointAndAskPayload,
  type PointAndAskCaptureResult,
  type PointAndAskErrorCode,
  type PointAndAskPayload,
} from "../main/point-and-ask/types"

export type PointAndAskBridge = {
  /** Opens the pointing overlay. Resolves when the point is captured or cancelled. */
  capture(): Promise<PointAndAskCaptureResult>
  /** Cancels the current overlay, if any. */
  cancel(): Promise<void>
  /** Announces captures started by the global shortcut. Returns an unsubscribe function. */
  onCaptured(callback: (payload: PointAndAskPayload) => void): () => void
}

const ERROR_CODES = new Set<PointAndAskErrorCode>([
  "busy",
  "cancelled",
  "display_changed",
  "focus_lost",
  "forbidden",
  "invalid_payload",
  "overlay_failed",
  "screenshot_blocked",
  "screenshot_empty",
  "screenshot_unavailable",
  "unsupported",
  "unknown",
])

export const pointAndAskApi: PointAndAskBridge = {
  async capture() {
    return toCaptureResult(await ipcRenderer.invoke(POINT_AND_ASK_CHANNELS.capture))
  },
  async cancel() {
    await ipcRenderer.invoke(POINT_AND_ASK_CHANNELS.cancel)
  },
  onCaptured(callback) {
    if (typeof callback !== "function") return () => undefined
    const handler = (_: unknown, value: unknown) => {
      const result = validatePointAndAskPayload(value)
      // Never hand the renderer an empty or malformed success.
      if (!result.ok) return
      callback(result.payload)
    }
    ipcRenderer.on(POINT_AND_ASK_CHANNELS.captured, handler)
    return () => ipcRenderer.removeListener(POINT_AND_ASK_CHANNELS.captured, handler)
  },
}

/** Called from the preload entrypoint during integration. */
export function exposePointAndAsk() {
  contextBridge.exposeInMainWorld("pointAndAsk", pointAndAskApi)
}

function toCaptureResult(value: unknown): PointAndAskCaptureResult {
  if (!isRecord(value)) {
    return { ok: false, code: "unknown", message: "The main process returned an invalid capture result." }
  }
  if (value.ok === true) {
    const payload = validatePointAndAskPayload(value.payload)
    if (payload.ok) return { ok: true, payload: payload.payload }
    return { ok: false, code: payload.code, message: payload.message }
  }
  const code = typeof value.code === "string" && ERROR_CODES.has(value.code as PointAndAskErrorCode)
    ? (value.code as PointAndAskErrorCode)
    : "unknown"
  const message = typeof value.message === "string" ? value.message : "The capture failed without a detail."
  return { ok: false, code, message }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
