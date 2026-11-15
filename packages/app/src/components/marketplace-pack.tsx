// Shared envelope for portable Omnia packs. A pack is untrusted JSON: validate
// the shape and size before reading items, scan every string for credentials,
// and never fetch or execute anything while parsing. The recipe and superskill
// modules own the item schemas and keep their own versioned format strings.
export const PACK_MAX_BYTES = 256 * 1024
export const PACK_MAX_ITEMS = 40
export const PACK_MAX_NAME = 80
export const PACK_MAX_DESCRIPTION = 600
export const PACK_MAX_SCOPES = 32

export type PackFormat = "omnia.recipe-pack/v1" | "omnia.superskill-pack/v1"

export type PackIssueCode =
  | "invalid-json"
  | "too-large"
  | "not-object"
  | "unsupported-format"
  | "missing-field"
  | "invalid-field"
  | "unknown-field"
  | "too-many-items"
  | "empty-pack"
  | "duplicate-id"
  | "duplicate-name"
  | "unsafe-name"
  | "secret"
  | "scope-not-declared"
  | "unsupported-scope"
  | "bridge-not-allowed"

export interface PackIssue {
  code: PackIssueCode
  path: string
  detail?: string
}

export type PackResult<T> = { ok: true; pack: T } | { ok: false; issues: PackIssue[] }

export interface PackMeta {
  format: PackFormat
  id: string
  name: string
  description: string
  author: string
  version: string
  createdAt: string
  updatedAt: string
  permissions: { scopes: string[] }
}

export interface PackEnvelope extends PackMeta {
  items: unknown[]
}

const PACK_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const PACK_ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const PACK_SCOPE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const PACK_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[A-Za-z0-9.-]{1,32})?$/
const NAME_FORBIDDEN = /(?:https?:\/\/|www\.|:\/\/)|[\\/]|[\u0000-\u001f\u007f]/i
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/,
  /\bnpm_[A-Za-z0-9]{30,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i,
  /(?:api[_-]?key|token|secret|password|passwd|authorization)\s*[:=]\s*\S{8,}/i,
]
const LOCAL_PATH =
  /(?:^|[\s("'`])(?:~\/|\/(?:Users|home|private|tmp|var|opt|Volumes|mnt|root)\/|[A-Za-z]:\\|\.{1,2}\/|\/)[^\s)"'`]+/g
const SESSION_ID = /\b(?:ses|msg|prt|run)_[A-Za-z0-9]+\b/g

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function unsafeLabel(value: string): boolean {
  return NAME_FORBIDDEN.test(value)
}

export type TeamSourceResult =
  | { ok: true; url: string }
  | { ok: false; reason: "empty" | "url" | "https" | "credentials" }

/** Team packs may come from an https URL; never from http, file, or data URLs. */
export function validateTeamURL(value: unknown): TeamSourceResult {
  if (typeof value !== "string" || value.trim().length === 0) return { ok: false, reason: "empty" }
  const raw = value.trim()
  const url = (() => {
    try {
      return new URL(raw)
    } catch {
      return undefined
    }
  })()
  if (!url) return { ok: false, reason: "url" }
  if (url.protocol !== "https:") return { ok: false, reason: "https" }
  if (url.username || url.password) return { ok: false, reason: "credentials" }
  return { ok: true, url: raw }
}

export function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

export function packIssue(code: PackIssueCode, path: string, detail?: string): PackIssue {
  return { code, path, ...(detail ? { detail } : {}) }
}

export function packFailure(code: PackIssueCode, path = ""): PackResult<never> {
  return { ok: false, issues: [packIssue(code, path)] }
}

/** Parse a pack JSON string after enforcing the byte cap, then validate the envelope. */
export function parsePackJSON(text: unknown, format: PackFormat, itemField: string): PackResult<PackEnvelope> {
  if (typeof text !== "string") return packFailure("invalid-json")
  if (byteLength(text) > PACK_MAX_BYTES) return packFailure("too-large")
  const parsed = parseJSON(text)
  if (!parsed.ok) return parsed
  return readPackEnvelope(parsed.value, format, itemField)
}

export function readPackEnvelope(
  value: unknown,
  format: PackFormat,
  itemField: string,
): PackResult<PackEnvelope> {
  if (!isRecord(value)) return packFailure("not-object")
  if (value.format !== format) {
    return packFailure(typeof value.format === "string" ? "unsupported-format" : "missing-field", "format")
  }
  if (byteLength(JSON.stringify(value)) > PACK_MAX_BYTES) return packFailure("too-large")
  const issues: PackIssue[] = []
  const allowed = new Set([
    "format",
    "id",
    "name",
    "description",
    "author",
    "version",
    "createdAt",
    "updatedAt",
    "permissions",
    itemField,
  ])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(packIssue("unknown-field", key))
  }
  const id = readID(value.id, "id", issues)
  const name = readName(value.name, "name", issues)
  const description = readLine(value.description, "description", PACK_MAX_DESCRIPTION, issues)
  const author = readName(value.author, "author", issues)
  const version = readVersion(value.version, "version", issues)
  const createdAt = readDate(value.createdAt, "createdAt", issues)
  const updatedAt = readDate(value.updatedAt, "updatedAt", issues)
  const permissions = readPermissions(value.permissions, issues)
  const rawItems = value[itemField]
  if (!Array.isArray(rawItems)) issues.push(packIssue("missing-field", itemField))
  else if (rawItems.length === 0) issues.push(packIssue("empty-pack", itemField))
  else if (rawItems.length > PACK_MAX_ITEMS) issues.push(packIssue("too-many-items", itemField))
  const secret = findSecret(value)
  if (secret.deep) issues.push(packIssue("invalid-field", secret.path ?? "pack"))
  else if (secret.path) issues.push(packIssue("secret", secret.path))
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    pack: {
      format,
      id: id!,
      name: name!,
      description: description!,
      author: author!,
      version: version!,
      createdAt: createdAt!,
      updatedAt: updatedAt!,
      permissions: permissions!,
      items: rawItems as unknown[],
    },
  }
}

export function readID(value: unknown, path: string, issues: PackIssue[]): string | undefined {
  if (typeof value !== "string" || !PACK_ID.test(value)) {
    issues.push(packIssue(typeof value === "string" ? "invalid-field" : "missing-field", path))
    return
  }
  return value
}

export function readItemID(value: unknown, path: string, issues: PackIssue[]): string | undefined {
  if (typeof value !== "string" || !PACK_ITEM_ID.test(value)) {
    issues.push(packIssue(typeof value === "string" ? "invalid-field" : "missing-field", path))
    return
  }
  return value
}

export function readName(
  value: unknown,
  path: string,
  issues: PackIssue[],
  required = true,
): string | undefined {
  if (value === undefined && !required) return
  if (typeof value !== "string" || value.trim().length === 0) {
    issues.push(packIssue(required ? "missing-field" : "invalid-field", path))
    return
  }
  const name = value.replace(/\s+/g, " ").trim()
  if (name.length > PACK_MAX_NAME || name === "." || name === "..") {
    issues.push(packIssue("invalid-field", path))
    return
  }
  if (NAME_FORBIDDEN.test(name)) {
    issues.push(packIssue("unsafe-name", path))
    return
  }
  return name
}

/** Single-line copy. Pack metadata and item summaries never carry line breaks. */
export function readLine(
  value: unknown,
  path: string,
  max: number,
  issues: PackIssue[],
  required = true,
): string | undefined {
  if (value === undefined && !required) return
  if (typeof value !== "string") {
    issues.push(packIssue(required ? "missing-field" : "invalid-field", path))
    return
  }
  const line = value.replace(/\s+/g, " ").trim()
  if ((required && line.length === 0) || line.length > max) {
    issues.push(packIssue(required && line.length === 0 ? "missing-field" : "invalid-field", path))
    return
  }
  return line
}

/** Free text keeps line breaks, for notes and instructions. */
export function readText(
  value: unknown,
  path: string,
  max: number,
  issues: PackIssue[],
  required = false,
): string | undefined {
  if (value === undefined && !required) return
  if (typeof value !== "string") {
    issues.push(packIssue(required ? "missing-field" : "invalid-field", path))
    return
  }
  const text = value.trim()
  if ((required && text.length === 0) || text.length > max) {
    issues.push(packIssue(required && text.length === 0 ? "missing-field" : "invalid-field", path))
    return
  }
  return text
}

export function readVersion(value: unknown, path: string, issues: PackIssue[]): string | undefined {
  if (typeof value !== "string" || !PACK_VERSION.test(value)) {
    issues.push(packIssue(typeof value === "string" ? "invalid-field" : "missing-field", path))
    return
  }
  return value
}

export function readDate(value: unknown, path: string, issues: PackIssue[]): string | undefined {
  if (typeof value !== "string" || value.length > 40 || !Number.isFinite(Date.parse(value))) {
    issues.push(packIssue(typeof value === "string" ? "invalid-field" : "missing-field", path))
    return
  }
  return value
}

export function readPermissions(
  value: unknown,
  issues: PackIssue[],
): { scopes: string[] } | undefined {
  if (!isRecord(value)) {
    issues.push(packIssue("missing-field", "permissions"))
    return
  }
  for (const key of Object.keys(value)) {
    if (key !== "scopes") issues.push(packIssue("unknown-field", `permissions.${key}`))
  }
  const scopes = readScopes(value.scopes, "permissions.scopes", issues)
  if (!scopes) return
  return { scopes }
}

export function readScopes(value: unknown, path: string, issues: PackIssue[]): string[] | undefined {
  if (!Array.isArray(value)) {
    issues.push(packIssue("missing-field", path))
    return
  }
  if (value.length > PACK_MAX_SCOPES) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  const scopes = value.flatMap((scope, index) => {
    if (typeof scope !== "string" || !PACK_SCOPE.test(scope)) {
      issues.push(packIssue("invalid-field", `${path}[${index}]`))
      return []
    }
    return [scope]
  })
  return [...new Set(scopes)]
}

export function readStringArray(
  value: unknown,
  path: string,
  max: number,
  maxLength: number,
  issues: PackIssue[],
  pattern?: RegExp,
): string[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  if (value.length > max) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  const entries = value.flatMap((entry, index) => {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > maxLength) {
      issues.push(packIssue("invalid-field", `${path}[${index}]`))
      return []
    }
    if (pattern && !pattern.test(entry)) {
      issues.push(packIssue("invalid-field", `${path}[${index}]`))
      return []
    }
    return [entry]
  })
  return [...new Set(entries)]
}

export function readBooleanMap(
  value: unknown,
  path: string,
  keys: readonly string[],
  issues: PackIssue[],
): Record<string, boolean> | undefined {
  if (value === undefined) return {}
  if (!isRecord(value)) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  const allowed = new Set(keys)
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(packIssue("unknown-field", `${path}.${key}`))
  }
  const result: Record<string, boolean> = {}
  for (const key of keys) {
    const entry = value[key]
    if (entry === undefined) continue
    if (typeof entry !== "boolean") {
      issues.push(packIssue("invalid-field", `${path}.${key}`))
      continue
    }
    result[key] = entry
  }
  return result
}

export function readUnknownFields(
  value: Record<string, unknown>,
  path: string,
  allowed: readonly string[],
  issues: PackIssue[],
): void {
  const keys = new Set(allowed)
  for (const key of Object.keys(value)) {
    if (!keys.has(key)) issues.push(packIssue("unknown-field", path ? `${path}.${key}` : key))
  }
}

/** Plain JSON data with a bounded depth and serialized size, for method schemas. */
export function isPlainData(value: unknown, depth = 0): boolean {
  if (depth > 8) return false
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (Array.isArray(value)) return value.every((entry) => isPlainData(entry, depth + 1))
  if (isRecord(value)) return Object.values(value).every((entry) => isPlainData(entry, depth + 1))
  return false
}

export function uniqueByName<T extends { id: string; name: string }>(
  items: readonly T[],
  path: string,
  issues: PackIssue[],
): T[] {
  const ids = new Set<string>()
  const names = new Set<string>()
  return items.filter((item) => {
    if (ids.has(item.id)) {
      issues.push(packIssue("duplicate-id", path, item.id))
      return false
    }
    if (names.has(item.name.toLowerCase())) {
      issues.push(packIssue("duplicate-name", path, item.name))
      return false
    }
    ids.add(item.id)
    names.add(item.name.toLowerCase())
    return true
  })
}

/** Pack names travel to other machines; keep them display-safe and bounded. */
export function safePackName(value: string, fallback: string): string {
  const name = value.replace(/\s+/g, " ").trim().slice(0, PACK_MAX_NAME)
  if (!name || name === "." || name === ".." || unsafeLabel(name) || hasSecret(name)) return fallback
  return name
}

/** Keep exported names unique so a local library with repeated names still yields a valid pack. */
export function uniqueExportName(name: string, used: Set<string>): string {
  const cleaned = name.replace(/\s+/g, " ").trim().slice(0, PACK_MAX_NAME)
  const base = cleaned && !unsafeLabel(cleaned) && !hasSecret(cleaned) ? cleaned : "item"
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase())
    return base
  }
  for (let index = 2; index < 100; index++) {
    const suffix = ` (${index})`
    const candidate = `${base.slice(0, PACK_MAX_NAME - suffix.length)}${suffix}`
    if (used.has(candidate.toLowerCase())) continue
    used.add(candidate.toLowerCase())
    return candidate
  }
  return base
}

const STRONG_LOCAL_PATH = /(?:~\/|\/(?:Users|home|private|tmp|var|opt|Volumes|mnt|root)\/|[A-Za-z]:\\|\.{1,2}\/)/
const RELATIVE_FILE_PATH = /(?:^|[\s("'`])(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8}\b/

/** Remove local paths and session identifiers from text that travels with a pack. */
export function redactLocalText(value: string | undefined): string | undefined {
  if (!value) return
  const cleaned = value
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => !STRONG_LOCAL_PATH.test(sentence) && !RELATIVE_FILE_PATH.test(sentence))
    .join(" ")
    .replace(SESSION_ID, "")
    .replace(/\bfile:\/\/\S+/gi, "")
    .replace(LOCAL_PATH, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim()
  return cleaned || undefined
}

const SECRET_REDACTION = new RegExp(SECRET_PATTERNS.map((pattern) => pattern.source).join("|"), "gi")

/** Replace credential-shaped strings before text leaves this computer in a pack. */
export function redactSecrets(value: string | undefined): string | undefined {
  if (!value) return
  const cleaned = value.replace(SECRET_REDACTION, "[redacted]").replace(/[ \t]+/g, " ").trim()
  return cleaned || undefined
}

export function hasSecret(value: unknown): boolean {
  const found = findSecret(value)
  return found.path !== undefined || found.deep === true
}

function parseJSON(text: string): { ok: true; value: unknown } | { ok: false; issues: PackIssue[] } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, issues: [packIssue("invalid-json", "")] }
  }
}

function findSecret(value: unknown, path = "", depth = 0): { path?: string; deep?: boolean } {
  if (depth > 12) return { path: path || "pack", deep: true }
  if (typeof value === "string") {
    return SECRET_PATTERNS.some((pattern) => pattern.test(value)) ? { path: path || "pack" } : {}
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = findSecret(value[index], `${path}[${index}]`, depth + 1)
      if (found.path || found.deep) return found
    }
    return {}
  }
  if (!isRecord(value)) return {}
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_PATTERNS.some((pattern) => pattern.test(key))) return { path: path ? `${path}.${key}` : key }
    const found = findSecret(entry, path ? `${path}.${key}` : key, depth + 1)
    if (found.path || found.deep) return found
  }
  return {}
}
