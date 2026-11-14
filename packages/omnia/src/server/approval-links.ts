// One-time mobile approval links.
//
// A link carries a small signed request summary and nothing else. The HMAC
// binds the payload to the server's secret, the expiry bounds how long a leaked
// link is useful, and the in-process used map makes every consume one-shot.
// Only the request id and session id are authoritative: the HTML page renders
// the summary a caller supplied, so every displayed value is escaped.
//
// This module deliberately does not know about PermissionManager. The API
// layer passes approve/deny/answer callbacks, which keeps the transport,
// signing, expiry, CSRF and HTML concerns independent of the controller that
// actually resolves the request.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

export const APPROVAL_LINK_PATH = "/approve"
export const APPROVAL_LINK_VERSION = 1
export const APPROVAL_LINK_MIN_TTL_SECONDS = 1
export const APPROVAL_LINK_MAX_TTL_SECONDS = 7 * 24 * 60 * 60

const CLOCK_SKEW_MS = 60_000
const MAX_TRACKED_TOKENS = 20_000
const MAX_BODY_BYTES = 16 * 1024
const MAX_OPTIONS = 8
const MAX_SESSION_ID = 256
const MAX_REQUEST_ID = 256
const MAX_TITLE = 300
const MAX_ACTION = 300
const MAX_APP = 200
const MAX_COMMAND = 4_000
const MAX_QUESTION = 4_000
const MAX_DETAIL = 4_000
const MAX_RISK = 40
const MAX_OPTION_LABEL = 160
const MAX_OPTION_DESCRIPTION = 400

export type ApprovalLinkKind = "permission" | "question"
export type ApprovalLinkDecision = "approve" | "deny" | "answer"

export interface ApprovalLinkOption {
  readonly label: string
  readonly description?: string
}

export interface ApprovalLinkPayload {
  readonly version: 1
  readonly jti: string
  readonly csrf: string
  readonly sessionID: string
  readonly requestID: string
  readonly kind: ApprovalLinkKind
  readonly sessionTitle?: string
  readonly action?: string
  readonly app?: string
  readonly command?: string
  readonly risk?: string
  readonly destructive?: boolean
  readonly question?: string
  readonly options?: readonly ApprovalLinkOption[]
  readonly detail?: string
  readonly issuedAt: number
  readonly expiresAt: number
}

export interface CreateApprovalLinkInput {
  readonly sessionID: string
  readonly requestID: string
  readonly kind: ApprovalLinkKind
  readonly ttlSeconds: number
  readonly baseUrl: string
  readonly secret: string
  readonly sessionTitle?: string
  /** Alias for sessionTitle, for callers that already name the field title. */
  readonly title?: string
  readonly action?: string
  readonly app?: string
  readonly command?: string
  readonly risk?: string
  readonly destructive?: boolean
  readonly question?: string
  readonly options?: readonly ApprovalLinkOption[]
  readonly detail?: string
  /** Override the mount path. Defaults to /approve. */
  readonly path?: string
  /** Test hook; normal callers use the wall clock. */
  readonly now?: number
}

export interface CreatedApprovalLink {
  readonly token: string
  readonly url: string
  readonly expiresAt: number
}

export type ApprovalLinkReadResult =
  | { readonly status: "valid"; readonly payload: ApprovalLinkPayload }
  | { readonly status: "used"; readonly payload: ApprovalLinkPayload }
  | { readonly status: "expired"; readonly payload: ApprovalLinkPayload }
  | { readonly status: "invalid"; readonly reason: string }

export type ApprovalLinkConsumeResult =
  | { readonly status: "ok"; readonly payload: ApprovalLinkPayload }
  | { readonly status: "used"; readonly payload: ApprovalLinkPayload }
  | { readonly status: "expired"; readonly payload: ApprovalLinkPayload }
  | { readonly status: "invalid"; readonly reason: string }

export interface ApprovalLinkReadOptions {
  readonly now?: number
}

export class ApprovalLinkError extends Error {
  readonly code = "approval_link_error"

  constructor(message: string) {
    super(message)
    this.name = "ApprovalLinkError"
  }
}

// The used map is process-local. A multi-process deployment needs a shared
// store; the single control-plane process this module is built for does not.
const used = new Map<string, number>()

export function create(input: CreateApprovalLinkInput): CreatedApprovalLink {
  const secret = requireSecret(input.secret)
  const now = input.now ?? Date.now()
  if (!Number.isFinite(now)) throw new ApprovalLinkError("The issue time is invalid.")
  const sessionID = requireText(input.sessionID, "sessionID", MAX_SESSION_ID)
  const requestID = requireText(input.requestID, "requestID", MAX_REQUEST_ID)
  if (input.kind !== "permission" && input.kind !== "question") {
    throw new ApprovalLinkError('kind must be "permission" or "question".')
  }
  const ttlSeconds = input.ttlSeconds
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < APPROVAL_LINK_MIN_TTL_SECONDS ||
    ttlSeconds > APPROVAL_LINK_MAX_TTL_SECONDS
  ) {
    throw new ApprovalLinkError(
      `ttlSeconds must be an integer between ${APPROVAL_LINK_MIN_TTL_SECONDS} and ${APPROVAL_LINK_MAX_TTL_SECONDS}.`,
    )
  }
  const options = normalizeOptions(input.options)
  const expiresAt = now + ttlSeconds * 1_000
  const payload: ApprovalLinkPayload = {
    version: APPROVAL_LINK_VERSION,
    jti: randomBytes(16).toString("base64url"),
    csrf: randomBytes(24).toString("base64url"),
    sessionID,
    requestID,
    kind: input.kind,
    ...optionalText("sessionTitle", input.sessionTitle ?? input.title, MAX_TITLE),
    ...optionalText("action", input.action, MAX_ACTION),
    ...optionalText("app", input.app, MAX_APP),
    ...optionalText("command", input.command, MAX_COMMAND),
    ...optionalText("risk", input.risk, MAX_RISK),
    ...(input.destructive === true ? { destructive: true } : {}),
    ...optionalText("question", input.question, MAX_QUESTION),
    ...(options === undefined ? {} : { options }),
    ...optionalText("detail", input.detail, MAX_DETAIL),
    issuedAt: now,
    expiresAt,
  }
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const token = `${body}.${sign(secret, body)}`
  return { token, url: linkUrl(input.baseUrl, token, input.path), expiresAt }
}

export function read(token: string, secret: string, options: ApprovalLinkReadOptions = {}): ApprovalLinkReadResult {
  const key = requireSecret(secret)
  const now = options.now ?? Date.now()
  const split = splitToken(token)
  if (split === undefined) return invalid("malformed token")
  if (!safeEqual(split.signature, sign(key, split.body))) return invalid("invalid signature")
  const payload = decodePayload(split.body)
  if (payload === undefined) return invalid("invalid payload")
  if (payload.issuedAt > now + CLOCK_SKEW_MS) return invalid("token is not valid yet")
  if (payload.expiresAt <= now) return { status: "expired", payload }
  pruneUsed(now)
  if (used.has(payload.jti)) return { status: "used", payload }
  return { status: "valid", payload }
}

export function consume(
  token: string,
  secret: string,
  options: ApprovalLinkReadOptions = {},
): ApprovalLinkConsumeResult {
  const result = read(token, secret, options)
  if (result.status !== "valid") return result
  rememberUsed(result.payload.jti, result.payload.expiresAt)
  // The validity check and the write happen in one synchronous turn, so two
  // concurrent consumes cannot both observe a valid token.
  return { status: "ok", payload: result.payload }
}

/** Burn a link without running a controller callback. */
export function revoke(token: string, secret: string, options: ApprovalLinkReadOptions = {}): boolean {
  const result = read(token, secret, options)
  if (result.status !== "valid") return false
  rememberUsed(result.payload.jti, result.payload.expiresAt)
  return true
}

export interface ApprovalCallbackResult {
  readonly ok?: boolean
  readonly message?: string
}

export type ApprovalCallback = (
  payload: ApprovalLinkPayload,
) => Promise<ApprovalCallbackResult | void> | ApprovalCallbackResult | void

export type ApprovalAnswerCallback = (
  payload: ApprovalLinkPayload,
  answer: string,
) => Promise<ApprovalCallbackResult | void> | ApprovalCallbackResult | void

export interface ApprovalHandlerCallbacks {
  readonly approve?: ApprovalCallback
  readonly deny?: ApprovalCallback
  readonly answer?: ApprovalAnswerCallback
}

export interface ApprovalHandlerOptions {
  readonly secret: string
  readonly callbacks?: ApprovalHandlerCallbacks
  readonly path?: string
  readonly now?: () => number
  readonly maxBodyBytes?: number
}

export type ApprovalHandler = (request: Request) => Promise<Response>

/** A Web Request/Response handler the API layer can mount at `path`. */
export function createApprovalHandler(options: ApprovalHandlerOptions): ApprovalHandler {
  const secret = requireSecret(options.secret)
  const path = normalizePath(options.path ?? APPROVAL_LINK_PATH)
  const now = options.now ?? Date.now
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES
  const callbacks = options.callbacks ?? {}

  return async (request) => {
    const token = tokenFromRequest(request, path)
    if (token === undefined) return pageResponse(404, statusPage("invalid"), false)
    if (request.method !== "GET" && request.method !== "POST") {
      return pageResponse(405, statusPage("invalid", undefined, "Use GET or POST."), false, { allow: "GET, POST" })
    }
    const nowMs = now()
    const current = read(token, secret, { now: nowMs })
    if (request.method === "GET") {
      if (current.status === "valid") return pageResponse(200, actionPage(current.payload), true)
      if (current.status === "expired") return pageResponse(410, statusPage("expired", current.payload), false)
      if (current.status === "used") return pageResponse(410, statusPage("used", current.payload), false)
      return pageResponse(400, statusPage("invalid"), false)
    }

    if (current.status !== "valid") {
      if (current.status === "expired") return pageResponse(410, statusPage("expired", current.payload), false)
      if (current.status === "used") return pageResponse(410, statusPage("used", current.payload), false)
      return pageResponse(400, statusPage("invalid"), false)
    }
    const payload = current.payload

    const contentType = (request.headers.get("content-type") ?? "").toLowerCase()
    if (!contentType.startsWith("application/x-www-form-urlencoded")) {
      return pageResponse(415, statusPage("invalid", undefined, "This form must be submitted as a normal form post."), false)
    }
    const length = Number(request.headers.get("content-length") ?? "0")
    if (Number.isFinite(length) && length > maxBodyBytes) {
      return pageResponse(413, statusPage("invalid", undefined, "That form is too large."), false)
    }
    const body = await readBoundedBody(request, maxBodyBytes)
    if (body === undefined) {
      return pageResponse(413, statusPage("invalid", undefined, "That form is too large."), false)
    }
    const form = new URLSearchParams(body)
    const csrf = form.get("csrf") ?? ""
    if (!safeEqual(csrf, payload.csrf)) {
      return pageResponse(403, statusPage("invalid", undefined, "This page expired. Reload the link and try again."), false)
    }

    const decision = parseDecision(form.get("decision"))
    if (decision === undefined) {
      return pageResponse(400, statusPage("invalid", undefined, "Choose an action first."), false)
    }
    if (payload.kind === "permission" && decision === "answer") {
      return pageResponse(400, statusPage("invalid", undefined, "This request accepts Allow or Deny."), false)
    }
    if (payload.kind === "question" && decision === "approve") {
      return pageResponse(400, statusPage("invalid", undefined, "This request expects an answer."), false)
    }
    if (payload.kind === "permission" && decision === "approve" && payload.destructive === true && form.get("confirm") !== "5s") {
      return pageResponse(
        400,
        statusPage("invalid", undefined, "Confirm this destructive action from the approval page."),
        false,
      )
    }

    const answer = decision === "answer" ? (form.get("answer") ?? "").trim() : ""
    if (decision === "answer") {
      if (answer.length === 0) {
        return pageResponse(400, statusPage("invalid", undefined, "Type or choose an answer first."), false)
      }
      if (answer.length > 2_000) {
        return pageResponse(400, statusPage("invalid", undefined, "That answer is too long."), false)
      }
      if (payload.options !== undefined && !payload.options.some((option) => option.label === answer)) {
        return pageResponse(400, statusPage("invalid", undefined, "Choose one of the listed answers."), false)
      }
    }

    const callback =
      decision === "approve"
        ? callbacks.approve
        : decision === "deny"
          ? callbacks.deny
          : callbacks.answer
    if (callback === undefined) {
      return pageResponse(
        503,
        statusPage("invalid", undefined, "This approval channel is not connected to a controller yet."),
        false,
      )
    }

    const consumed = consume(token, secret, { now: nowMs })
    if (consumed.status !== "ok") {
      if (consumed.status === "expired") return pageResponse(410, statusPage("expired", consumed.payload), false)
      if (consumed.status === "used") return pageResponse(410, statusPage("used", consumed.payload), false)
      return pageResponse(400, statusPage("invalid"), false)
    }

    let outcome: ApprovalCallbackResult | void
    try {
      outcome =
        decision === "answer"
          ? await (callback as ApprovalAnswerCallback)(payload, answer)
          : await (callback as ApprovalCallback)(payload)
    } catch {
      return pageResponse(502, resultPage("failed", "The request could not be completed."), false)
    }
    if (outcome !== undefined && outcome.ok === false) {
      return pageResponse(409, resultPage("failed", outcome.message), false)
    }
    return pageResponse(200, resultPage(decision, outcome?.message), false)
  }
}

function requireSecret(secret: string): string {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new ApprovalLinkError("An approval link needs a signing secret.")
  }
  return secret
}

function requireText(value: string, field: string, max: number): string {
  const text = typeof value === "string" ? value.trim() : ""
  if (text.length === 0) throw new ApprovalLinkError(`${field} is required.`)
  if (text.length > max) throw new ApprovalLinkError(`${field} is too long.`)
  return text
}

function optionalText(field: string, value: string | undefined, max: number): Record<string, string> {
  if (value === undefined) return {}
  const text = value.trim()
  if (text.length === 0) return {}
  if (text.length > max) throw new ApprovalLinkError(`${field} is too long.`)
  return { [field]: text }
}

function normalizeOptions(
  options: readonly ApprovalLinkOption[] | undefined,
): readonly ApprovalLinkOption[] | undefined {
  if (options === undefined) return undefined
  if (options.length === 0) return undefined
  if (options.length > MAX_OPTIONS) throw new ApprovalLinkError(`At most ${MAX_OPTIONS} answers are allowed.`)
  const seen = new Set<string>()
  return options.map((option) => {
    const label = requireText(option.label, "option label", MAX_OPTION_LABEL)
    if (seen.has(label)) throw new ApprovalLinkError("Answer labels must be unique.")
    seen.add(label)
    const description = option.description?.trim() ?? ""
    if (description.length > MAX_OPTION_DESCRIPTION) throw new ApprovalLinkError("An answer description is too long.")
    return { label, ...(description.length === 0 ? {} : { description }) }
  })
}

function normalizePath(value: string): string {
  const prefixed = value.startsWith("/") ? value : `/${value}`
  const trimmed = prefixed.replace(/\/+$/, "")
  if (trimmed.length === 0) throw new ApprovalLinkError("The approval path cannot be the site root.")
  if (trimmed.includes("?") || trimmed.includes("#")) {
    throw new ApprovalLinkError("The approval path must not include a query or fragment.")
  }
  const segments = trimmed.split("/").filter((segment) => segment.length > 0)
  if (segments.some((segment) => segment === "." || segment === ".." || !/^[A-Za-z0-9._~-]+$/.test(segment))) {
    throw new ApprovalLinkError("The approval path contains an unsafe segment.")
  }
  return `/${segments.join("/")}`
}

function linkUrl(baseUrl: string, token: string, path: string | undefined): string {
  let base: URL
  try {
    base = new URL(baseUrl)
  } catch {
    throw new ApprovalLinkError("baseUrl must be an absolute http(s) URL.")
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new ApprovalLinkError("baseUrl must be an absolute http(s) URL.")
  }
  if (base.username.length > 0 || base.password.length > 0) {
    throw new ApprovalLinkError("baseUrl must not carry credentials.")
  }
  if (base.search.length > 0 || base.hash.length > 0) {
    throw new ApprovalLinkError("baseUrl must not include a query or fragment.")
  }
  const prefix = base.pathname.replace(/\/+$/, "")
  return `${base.origin}${prefix}${normalizePath(path ?? APPROVAL_LINK_PATH)}/${token}`
}

function sign(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("base64url")
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8")
  const b = Buffer.from(right, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

function splitToken(token: string): { body: string; signature: string } | undefined {
  if (typeof token !== "string") return undefined
  const separator = token.indexOf(".")
  if (separator <= 0 || separator !== token.lastIndexOf(".")) return undefined
  const body = token.slice(0, separator)
  const signature = token.slice(separator + 1)
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(signature)) return undefined
  return { body, signature }
}

function decodePayload(body: string): ApprovalLinkPayload | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"))
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (record.version !== APPROVAL_LINK_VERSION) return undefined
  if (!isText(record.jti, 300) || !isText(record.csrf, 300)) return undefined
  if (!isText(record.sessionID, MAX_SESSION_ID) || !isText(record.requestID, MAX_REQUEST_ID)) return undefined
  if (record.kind !== "permission" && record.kind !== "question") return undefined
  if (!isTimestamp(record.issuedAt) || !isTimestamp(record.expiresAt) || record.expiresAt <= record.issuedAt) {
    return undefined
  }
  const options = decodeOptions(record.options)
  return {
    version: APPROVAL_LINK_VERSION,
    jti: record.jti,
    csrf: record.csrf,
    sessionID: record.sessionID,
    requestID: record.requestID,
    kind: record.kind,
    ...(isText(record.sessionTitle, MAX_TITLE) ? { sessionTitle: record.sessionTitle } : {}),
    ...(isText(record.action, MAX_ACTION) ? { action: record.action } : {}),
    ...(isText(record.app, MAX_APP) ? { app: record.app } : {}),
    ...(isText(record.command, MAX_COMMAND) ? { command: record.command } : {}),
    ...(isText(record.risk, MAX_RISK) ? { risk: record.risk } : {}),
    ...(record.destructive === true ? { destructive: true } : {}),
    ...(isText(record.question, MAX_QUESTION) ? { question: record.question } : {}),
    ...(options === undefined ? {} : { options }),
    ...(isText(record.detail, MAX_DETAIL) ? { detail: record.detail } : {}),
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
  }
}

function decodeOptions(value: unknown): readonly ApprovalLinkOption[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_OPTIONS) return undefined
  const options: ApprovalLinkOption[] = []
  for (const item of value) {
    if (typeof item !== "object" || item === null) return undefined
    const record = item as Record<string, unknown>
    if (!isText(record.label, MAX_OPTION_LABEL)) return undefined
    if (record.description !== undefined && !isText(record.description, MAX_OPTION_DESCRIPTION)) return undefined
    options.push({
      label: record.label,
      ...(record.description === undefined ? {} : { description: record.description }),
    })
  }
  return options
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function invalid(reason: string): ApprovalLinkReadResult {
  return { status: "invalid", reason }
}

function pruneUsed(now: number): void {
  for (const [jti, expiresAt] of used) {
    if (expiresAt <= now) used.delete(jti)
  }
}

function rememberUsed(jti: string, expiresAt: number): void {
  if (used.size >= MAX_TRACKED_TOKENS) {
    const oldest = used.keys().next().value
    if (oldest !== undefined) used.delete(oldest)
  }
  used.set(jti, expiresAt)
}

function tokenFromRequest(request: Request, path: string): string | undefined {
  const url = new URL(request.url)
  if (!url.pathname.startsWith(`${path}/`)) return undefined
  const rest = url.pathname.slice(path.length + 1)
  if (rest.length === 0 || rest.includes("/")) return undefined
  try {
    return decodeURIComponent(rest)
  } catch {
    return undefined
  }
}

function parseDecision(value: string | null): ApprovalLinkDecision | undefined {
  return value === "approve" || value === "deny" || value === "answer" ? value : undefined
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<string | undefined> {
  if (request.body === null) return ""
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    if (chunk.value === undefined) continue
    size += chunk.value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return undefined
    }
    chunks.push(chunk.value)
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8")
}

function htmlResponse(
  status: number,
  body: string,
  script: boolean,
  extraHeaders: Record<string, string> = {},
): Response {
  const nonce = script ? randomBytes(18).toString("base64url") : undefined
  const rendered = nonce === undefined ? body : body.replaceAll("__APPROVAL_NONCE__", nonce)
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-length": String(Buffer.byteLength(rendered)),
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "content-security-policy": script
      ? `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'none'; connect-src 'none'; font-src 'none'`
      : "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'none'; connect-src 'none'; font-src 'none'",
    ...extraHeaders,
  })
  return new Response(rendered, { status, headers })
}

function pageResponse(
  status: number,
  body: string,
  script: boolean,
  extraHeaders: Record<string, string> = {},
): Response {
  return htmlResponse(status, body, script, extraHeaders)
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function escapeAttribute(value: string): string {
  return escapeHtml(value)
}

const STYLES = `
  :root {
    color-scheme: light dark;
    --bg: #f5f5f3;
    --panel: #ffffff;
    --text: #17171a;
    --muted: #626269;
    --faint: #8a8a91;
    --line: #dededb;
    --accent: #1f5fd1;
    --danger: #b42318;
    --danger-soft: #fef3f2;
    --ok: #157f3b;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #111113;
      --panel: #1a1a1d;
      --text: #f4f4f5;
      --muted: #b0b0b8;
      --faint: #86868f;
      --line: #333338;
      --accent: #7aa8ff;
      --danger: #ff8f85;
      --danger-soft: #2a1918;
      --ok: #79dda6;
    }
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    background: var(--bg);
    color: var(--text);
    font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    -webkit-text-size-adjust: 100%;
  }
  main { width: 100%; max-width: 36rem; margin: 0 auto; padding: 24px 20px 56px; }
  header { display: flex; flex-direction: column; gap: 4px; margin-bottom: 20px; }
  h1 { margin: 0; font-size: 1.5rem; line-height: 1.2; letter-spacing: -0.02em; }
  h2 { margin: 0 0 10px; font-size: 0.8125rem; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); }
  p { margin: 0; }
  .lede { color: var(--muted); font-size: 0.9375rem; }
  .card {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 16px;
    margin-bottom: 16px;
  }
  dl { display: flex; flex-direction: column; gap: 10px; margin: 0; }
  .row { display: flex; flex-direction: column; gap: 2px; }
  dt { color: var(--muted); font-size: 0.75rem; font-weight: 600; }
  dd { margin: 0; overflow-wrap: anywhere; }
  pre {
    margin: 0;
    padding: 10px;
    overflow-x: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    border-radius: 8px;
    background: var(--bg);
    font: 0.8125rem/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  .risk { display: inline-block; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); font-size: 0.75rem; font-weight: 650; }
  .risk-high, .risk-critical { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 40%, transparent); }
  .risk-medium { color: #9a6700; }
  .question { font-size: 1.0625rem; line-height: 1.45; margin: 2px 0 14px; }
  form { display: flex; flex-direction: column; gap: 12px; margin: 0; }
  .actions { display: flex; flex-direction: column; gap: 10px; }
  button {
    width: 100%;
    min-height: 48px;
    border: 1px solid transparent;
    border-radius: 10px;
    padding: 10px 16px;
    font: inherit;
    font-weight: 650;
    cursor: pointer;
  }
  button.primary { background: var(--text); color: var(--panel); }
  button.secondary { background: transparent; color: var(--text); border-color: var(--line); }
  button.danger { background: var(--danger); color: #fff; }
  button:disabled { opacity: 0.55; cursor: not-allowed; }
  button:focus-visible, input:focus-visible, textarea:focus-visible, label:focus-within {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }
  .confirm { border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent); background: var(--danger-soft); border-radius: 10px; padding: 12px; }
  .confirm p { color: var(--danger); font-size: 0.875rem; margin-bottom: 10px; }
  .option {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 12px;
    cursor: pointer;
  }
  .option input { margin-top: 4px; width: 18px; height: 18px; flex: none; }
  .option span { display: flex; flex-direction: column; gap: 2px; }
  .option small { color: var(--muted); font-size: 0.8125rem; }
  textarea {
    width: 100%;
    min-height: 96px;
    resize: vertical;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--panel);
    color: var(--text);
    padding: 10px 12px;
    font: inherit;
  }
  .note { color: var(--faint); font-size: 0.75rem; margin-top: 12px; }
  .state-title { margin: 0 0 8px; }
  .state-title.expired { color: var(--danger); }
  .state-title.ok { color: var(--ok); }
  @media (max-width: 380px) {
    main { padding: 18px 14px 40px; }
    h1 { font-size: 1.35rem; }
    .card { padding: 14px; }
  }
`

function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(title)}</title>
  <style>${STYLES}</style>
</head>
<body>
  <main>
    ${body}
  </main>
</body>
</html>`
}

function summary(payload: ApprovalLinkPayload): string {
  const rows: string[] = []
  const add = (label: string, value: string | undefined, pre = false) => {
    if (value === undefined || value.length === 0) return
    rows.push(
      `<div class="row"><dt>${escapeHtml(label)}</dt><dd>${pre ? `<pre>${escapeHtml(value)}</pre>` : escapeHtml(value)}</dd></div>`,
    )
  }
  add("Session", payload.sessionTitle ?? payload.sessionID)
  add("Action", payload.action)
  add("App", payload.app)
  add("Command", payload.command, true)
  if (payload.risk !== undefined) {
    const risk = payload.risk.toLowerCase()
    const className = /^(low|medium|high|critical)$/.test(risk) ? `risk risk-${risk}` : "risk"
    rows.push(
      `<div class="row"><dt>Risk</dt><dd><span class="${className}">${escapeHtml(payload.risk)}</span></dd></div>`,
    )
  }
  add("Request", payload.requestID)
  return `<section class="card" aria-label="Request summary"><h2>Request</h2><dl>${rows.join("")}</dl></section>`
}

function actionPage(payload: ApprovalLinkPayload): string {
  const heading = payload.kind === "permission" ? "Approval needed" : "Question from Omnia"
  const body =
    payload.kind === "permission"
      ? permissionForm(payload)
      : questionForm(payload)
  const expiry = new Date(payload.expiresAt).toUTCString()
  return shell(
    heading,
    `<header>
      <h1>${escapeHtml(heading)}</h1>
      <p class="lede">This link can be used once and expires ${escapeHtml(expiry)}.</p>
    </header>
    ${payload.kind === "question" && payload.question !== undefined ? `<p class="question">${escapeHtml(payload.question)}</p>` : ""}
    ${summary(payload)}
    ${body}
    <p class="note">Only approve this request if you recognize the session and the action.</p>`,
  )
}

function permissionForm(payload: ApprovalLinkPayload): string {
  const destructive = payload.destructive === true
  const allow = destructive
    ? `<button class="danger" type="button" data-approval-allow aria-expanded="false">Allow…</button>`
    : `<button class="primary" type="submit" name="decision" value="approve">Allow</button>`
  const confirm = destructive
    ? `<div class="confirm" data-approval-confirm hidden>
        <p><strong>This action is destructive.</strong> Check the command, then confirm.</p>
        <button class="danger" type="submit" name="decision" value="approve" data-approval-confirm-button disabled>Allow in 5…</button>
        <button class="secondary" type="button" data-approval-cancel>Cancel</button>
      </div>`
    : ""
  const script = destructive
    ? `<script nonce="__APPROVAL_NONCE__">
(function () {
  var start = document.querySelector("[data-approval-allow]");
  var panel = document.querySelector("[data-approval-confirm]");
  var confirm = document.querySelector("[data-approval-confirm-button]");
  var cancel = document.querySelector("[data-approval-cancel]");
  if (!start || !panel || !confirm) return;
  var timer;
  var remaining = 5;
  start.addEventListener("click", function () {
    if (timer) return;
    remaining = 5;
    panel.hidden = false;
    start.setAttribute("aria-expanded", "true");
    confirm.disabled = true;
    confirm.textContent = "Allow in " + remaining + "…";
    timer = window.setInterval(function () {
      remaining -= 1;
      if (remaining <= 0) {
        window.clearInterval(timer);
        timer = undefined;
        confirm.disabled = false;
        confirm.textContent = "Allow this action";
        confirm.focus();
        return;
      }
      confirm.textContent = "Allow in " + remaining + "…";
    }, 1000);
  });
  if (cancel) cancel.addEventListener("click", function () {
    if (timer) window.clearInterval(timer);
    timer = undefined;
    panel.hidden = true;
    start.setAttribute("aria-expanded", "false");
    start.focus();
  });
})();
</script>`
    : ""
  return `<section class="card">
    <h2>Decision</h2>
    <form method="post" action="" data-approval-form>
      <input type="hidden" name="csrf" value="${escapeAttribute(payload.csrf)}">
      ${destructive ? `<input type="hidden" name="confirm" value="5s">` : ""}
      <div class="actions">
        ${allow}
        <button class="secondary" type="submit" name="decision" value="deny">Deny</button>
      </div>
      ${confirm}
      ${destructive ? `<noscript><p class="note">JavaScript is required to confirm destructive actions.</p></noscript>` : ""}
    </form>
    ${script}
  </section>`
}

function questionForm(payload: ApprovalLinkPayload): string {
  const options = payload.options ?? []
  const choices =
    options.length === 0
      ? `<label class="row" for="approval-answer"><span class="note">Your answer</span><textarea id="approval-answer" name="answer" maxlength="2000" required placeholder="Type your answer"></textarea></label>`
      : options
          .map(
            (option, index) => `<label class="option">
              <input type="radio" name="answer" value="${escapeAttribute(option.label)}" required${index === 0 ? " autofocus" : ""}>
              <span>${escapeHtml(option.label)}${option.description === undefined ? "" : `<small>${escapeHtml(option.description)}</small>`}</span>
            </label>`,
          )
          .join("")
  return `<section class="card">
    <h2>Answer</h2>
    <form method="post" action="">
      <input type="hidden" name="csrf" value="${escapeAttribute(payload.csrf)}">
      ${choices}
      <div class="actions">
        <button class="primary" type="submit" name="decision" value="answer">Send answer</button>
        <button class="secondary" type="submit" name="decision" value="deny">Dismiss</button>
      </div>
    </form>
  </section>`
}

function statusPage(status: "expired" | "used" | "invalid", payload?: ApprovalLinkPayload, detail?: string): string {
  const copy =
    status === "expired"
      ? {
          heading: "This approval link expired",
          message: "Ask the desktop app for a new link if this request is still waiting.",
          className: "expired",
        }
      : status === "used"
        ? {
            heading: "This approval link was already used",
            message: "Approval links work once. Ask for a new link if the request is still waiting.",
            className: "expired",
          }
        : {
            heading: "This approval link is not valid",
            message: "The link may be incomplete or out of date. Ask for a new one.",
            className: "expired",
          }
  return shell(
    copy.heading,
    `<header>
      <h1 class="state-title ${copy.className}">${escapeHtml(copy.heading)}</h1>
      <p class="lede">${escapeHtml(detail ?? copy.message)}</p>
    </header>
    ${payload === undefined ? "" : summary(payload)}`,
  )
}

function resultPage(decision: ApprovalLinkDecision | "failed", message: string | undefined): string {
  const result =
    decision === "approve"
      ? { heading: "Approved", message: "The desktop app has been told to allow this request.", className: "ok" }
      : decision === "deny"
        ? { heading: "Denied", message: "The desktop app has been told to deny this request.", className: "expired" }
        : decision === "answer"
          ? { heading: "Answer sent", message: "The desktop app has received your answer.", className: "ok" }
          : { heading: "Request not completed", message: "The approval channel could not apply that action.", className: "expired" }
  return shell(
    result.heading,
    `<header>
      <h1 class="state-title ${result.className}">${escapeHtml(result.heading)}</h1>
      <p class="lede">${escapeHtml(message ?? result.message)}</p>
    </header>`,
  )
}
