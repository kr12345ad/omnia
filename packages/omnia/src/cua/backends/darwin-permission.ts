import { execFile } from "node:child_process"
import { resolveDarwinAxHelperPath } from "./darwin-helper"

export type DarwinAccessibilityState = "granted" | "denied" | "unknown"

export type DarwinAccessibilityIssue =
  | "granted"
  | "unsigned_app"
  | "adhoc_app"
  | "grant_missing"
  | "helper_unavailable"
  | "unknown"

export interface DarwinCodeIdentity {
  path: string
  signed: boolean
  valid: boolean
  identifier?: string
  teamIdentifier?: string
  adhoc?: boolean
  cdhash?: string
}

export interface DarwinAccessibilityStatus {
  state: DarwinAccessibilityState
  trusted: boolean
  helper?: string
  helperIdentity?: DarwinCodeIdentity
  app?: DarwinCodeIdentity
  bundle?: string
  reason?: "helper_missing" | "helper_failed" | "invalid_output"
}

export interface DarwinAccessibilityQuery {
  helper?: string
  appPath?: string
  timeoutMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function codeIdentity(value: unknown, fallbackPath?: string): DarwinCodeIdentity | undefined {
  if (!isRecord(value)) return undefined
  const path = text(value.path) ?? fallbackPath
  if (path === undefined) return undefined
  return {
    path,
    signed: value.signed === true,
    valid: value.valid === true,
    ...(text(value.identifier) === undefined ? {} : { identifier: text(value.identifier)! }),
    ...(text(value.teamIdentifier) === undefined ? {} : { teamIdentifier: text(value.teamIdentifier)! }),
    ...(value.adhoc === true ? { adhoc: true } : {}),
    ...(text(value.cdhash) === undefined ? {} : { cdhash: text(value.cdhash)! }),
  }
}

// The helper answers with the trust of the process that actually calls the
// Accessibility API plus the code identity of the responsible app bundle.
// Parsing is separate from spawning so the diagnosis can be tested directly.
export function parseDarwinAccessibilityStatus(raw: unknown): DarwinAccessibilityStatus | undefined {
  if (!isRecord(raw) || typeof raw.trusted !== "boolean") return undefined
  const helperIdentity = codeIdentity(raw.helper, text(raw.helperPath))
  const app = codeIdentity(raw.app)
  return {
    state: raw.trusted ? "granted" : "denied",
    trusted: raw.trusted,
    ...(text(raw.helperPath) === undefined ? {} : { helper: text(raw.helperPath)! }),
    ...(helperIdentity === undefined ? {} : { helperIdentity }),
    ...(app === undefined ? {} : { app }),
    ...(text(raw.bundle) === undefined ? {} : { bundle: text(raw.bundle)! }),
  }
}

// TCC identifies the Accessibility client by the responsible app bundle. An
// unsigned or invalid app cannot be matched against the stored grant, so the
// permission can never stick for that build even while System Settings shows it
// enabled. That is a different problem from a missing grant and needs a
// different action.
export function darwinAccessibilityIssue(status: DarwinAccessibilityStatus): DarwinAccessibilityIssue {
  if (status.state === "granted") return "granted"
  if (status.reason !== undefined) return "helper_unavailable"
  if (status.app === undefined) return "unknown"
  if (status.app.signed !== true || status.app.valid !== true) return "unsigned_app"
  // Ad-hoc signatures store the build's cdhash as the TCC requirement, so a
  // rebuild invalidates the grant even though the app looks signed.
  if (status.app.adhoc === true) return "adhoc_app"
  return "grant_missing"
}

export function darwinAccessibilityMessage(status: DarwinAccessibilityStatus): string {
  switch (darwinAccessibilityIssue(status)) {
    case "granted":
      return "macOS Accessibility permission is granted for this app."
    case "unsigned_app":
      return "macOS cannot remember the Accessibility grant for this Omnia build because the app is not validly code signed. Sign this build with the local macOS signing script (cd packages/desktop && bun run sign:mac), then enable Omnia once in System Settings > Privacy & Security > Accessibility."
    case "adhoc_app":
      return "This Omnia build is only ad-hoc signed, so macOS ties its Accessibility grant to this exact build and a rebuild silently revokes it. Sign it with the stable local identity (cd packages/desktop && bun run sign:mac), then enable Omnia again."
    case "grant_missing":
      return "macOS Accessibility permission is not granted for this app; enable Omnia in System Settings > Privacy & Security > Accessibility. If Omnia is already enabled there, remove the stale Omnia entry and add this build again."
    case "helper_unavailable":
      return "The macOS Accessibility helper is unavailable; the app will compile it on first use. If it still fails, reinstall Omnia."
    default:
      return "macOS Accessibility permission could not be verified; enable Omnia in System Settings > Privacy & Security > Accessibility."
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.trim())
  } catch {
    return undefined
  }
}

export function readDarwinAccessibilityStatus(
  query: DarwinAccessibilityQuery = {},
): Promise<DarwinAccessibilityStatus> {
  const helper = query.helper ?? resolveDarwinAxHelperPath()
  if (helper === undefined) {
    return Promise.resolve({ state: "unknown", trusted: false, reason: "helper_missing" })
  }
  const params = query.appPath === undefined || query.appPath.length === 0 ? {} : { appPath: query.appPath }
  return new Promise((resolve) => {
    execFile(
      helper,
      ["trust", JSON.stringify(params)],
      { timeout: query.timeoutMs ?? 5000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error !== null && error !== undefined) {
          resolve({ state: "unknown", trusted: false, helper, reason: "helper_failed" })
          return
        }
        const parsed = parseDarwinAccessibilityStatus(parseJson(String(stdout)))
        if (parsed === undefined) {
          resolve({ state: "unknown", trusted: false, helper, reason: "invalid_output" })
          return
        }
        resolve({ ...parsed, helper: parsed.helper ?? helper })
      },
    )
  })
}
