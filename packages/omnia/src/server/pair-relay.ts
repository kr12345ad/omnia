// The pairing relay is the only public, stateful part of the server. It lets a
// phone on another network exchange a WebRTC offer and answer with a desktop
// without the desktop opening a port. The 128-bit id in the link is the
// capability: it is unguessable, expires in five minutes, and lives only in
// memory. SDP bodies are never logged and never written to disk.
import { randomBytes } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"

export const PAIR_RELAY_TTL_MS = 5 * 60 * 1000
export const PAIR_RELAY_MAX_SESSIONS = 1_000
export const PAIR_RELAY_MAX_SDP_BYTES = 128 * 1024
export const PAIR_RELAY_MAX_BODY_BYTES = PAIR_RELAY_MAX_SDP_BYTES * 2 + 32 * 1024
export const PAIR_RELAY_MAX_NAME_LENGTH = 80

const RATE_WINDOW_MS = 60_000
const RATE_TRACKED_ADDRESSES = 1_000
const CREATE_LIMIT = 12
const ANSWER_LIMIT = 30
const READ_LIMIT = 360

export type PairRelayOffer = { readonly type: "offer"; readonly sdp: string }
export type PairRelayAnswer = { readonly type: "answer"; readonly sdp: string }

type PairRelaySession = {
  readonly id: string
  readonly offer: PairRelayOffer
  readonly name?: string
  readonly createdAt: number
  readonly expiresAt: number
  answer?: PairRelayAnswer
}

export type PairRelayFailure = {
  readonly ok: false
  readonly status: number
  readonly code: string
  readonly error: string
}

export type PairRelayCreateResult =
  | { readonly ok: true; readonly id: string; readonly expiresAt: number }
  | PairRelayFailure

export type PairRelayOfferResult =
  | { readonly ok: true; readonly offer: PairRelayOffer; readonly expiresAt: number }
  | PairRelayFailure

export type PairRelayAnswerResult = { readonly ok: true } | PairRelayFailure

export type PairRelayPollResult =
  | { readonly ok: true; readonly pending: true; readonly expiresAt: number }
  | { readonly ok: true; readonly pending: false; readonly answer: PairRelayAnswer; readonly expiresAt: number }
  | PairRelayFailure

export type PairRelayStatus = "ok" | "expired" | "missing"

export interface PairRelayOptions {
  readonly now?: () => number
  readonly ttlMs?: number
  readonly maxSessions?: number
  readonly maxSdpBytes?: number
}

type RateEntry = { count: number; resetAt: number }

/**
 * In-memory, TTL-bound pairing sessions. There is deliberately no file
 * argument: a pairing offer is a short-lived secret, and persisting it would
 * outlive the five-minute window that makes the public route safe.
 */
export class PairRelay {
  private readonly sessions = new Map<string, PairRelaySession>()
  // Expired ids are remembered for a bounded time so a phone can be told the
  // link expired (410) instead of that it never existed (404).
  private readonly expired = new Set<string>()
  private readonly rates = new Map<string, RateEntry>()
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly maxSessions: number
  private readonly maxSdpBytes: number

  constructor(options: PairRelayOptions = {}) {
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? PAIR_RELAY_TTL_MS
    this.maxSessions = options.maxSessions ?? PAIR_RELAY_MAX_SESSIONS
    this.maxSdpBytes = options.maxSdpBytes ?? PAIR_RELAY_MAX_SDP_BYTES
  }

  create(input: unknown): PairRelayCreateResult {
    this.sweep()
    if (!isRecord(input)) return invalid("The request body must be an object.")
    const offer = parseDescription(input.offer, "offer", this.maxSdpBytes)
    if (offer === undefined) {
      return invalid("The offer must be a WebRTC offer with an SDP body under 128 KB.")
    }
    if (input.name !== undefined && typeof input.name !== "string") {
      return invalid("The name must be a string.")
    }
    const name = typeof input.name === "string" ? cleanName(input.name) : undefined
    if (name !== undefined && name.length > PAIR_RELAY_MAX_NAME_LENGTH) {
      return invalid(`The name must be at most ${PAIR_RELAY_MAX_NAME_LENGTH} characters.`)
    }
    if (this.sessions.size >= this.maxSessions) {
      return {
        ok: false,
        status: 503,
        code: "pair_relay_full",
        error: "The pairing relay is busy. Try again in a minute.",
      }
    }
    const id = this.allocateId()
    const createdAt = this.now()
    const expiresAt = createdAt + this.ttlMs
    this.sessions.set(id, {
      id,
      offer,
      ...(name === undefined ? {} : { name }),
      createdAt,
      expiresAt,
    })
    return { ok: true, id, expiresAt }
  }

  status(id: string): PairRelayStatus {
    this.sweep()
    if (this.sessions.has(id)) return "ok"
    return this.expired.has(id) ? "expired" : "missing"
  }

  offer(id: string): PairRelayOfferResult {
    this.sweep()
    const session = this.sessions.get(id)
    if (session === undefined) return this.absent(id)
    return { ok: true, offer: session.offer, expiresAt: session.expiresAt }
  }

  answer(id: string, input: unknown): PairRelayAnswerResult {
    this.sweep()
    const session = this.sessions.get(id)
    if (session === undefined) return this.absent(id)
    const answer = parseDescription(input, "answer", this.maxSdpBytes)
    if (answer === undefined) {
      return invalid("The answer must be a WebRTC answer with an SDP body under 128 KB.")
    }
    // The first answer wins. Overwriting would let anyone holding the link
    // replace the phone that already connected.
    if (session.answer !== undefined) {
      return {
        ok: false,
        status: 409,
        code: "pair_already_answered",
        error: "This pairing link already has an answer.",
      }
    }
    session.answer = answer
    return { ok: true }
  }

  poll(id: string): PairRelayPollResult {
    this.sweep()
    const session = this.sessions.get(id)
    if (session === undefined) return this.absent(id)
    if (session.answer === undefined) return { ok: true, pending: true, expiresAt: session.expiresAt }
    return { ok: true, pending: false, answer: session.answer, expiresAt: session.expiresAt }
  }

  /** Returns seconds to wait when this address is over its window, else undefined. */
  rateLimit(kind: "create" | "answer" | "read", address: string): number | undefined {
    const limit = kind === "create" ? CREATE_LIMIT : kind === "answer" ? ANSWER_LIMIT : READ_LIMIT
    const key = `${kind}\n${address}`
    const at = this.now()
    const entry = this.rates.get(key)
    if (entry === undefined || entry.resetAt <= at) {
      if (entry === undefined && this.rates.size >= RATE_TRACKED_ADDRESSES) {
        const oldest = this.rates.keys().next().value
        if (oldest !== undefined) this.rates.delete(oldest)
      }
      this.rates.set(key, { count: 1, resetAt: at + RATE_WINDOW_MS })
      return undefined
    }
    entry.count += 1
    if (entry.count <= limit) return undefined
    return Math.max(1, Math.ceil((entry.resetAt - at) / 1000))
  }

  close(): void {
    this.sessions.clear()
    this.expired.clear()
    this.rates.clear()
  }

  private absent(id: string): PairRelayFailure {
    if (this.expired.has(id)) {
      return {
        ok: false,
        status: 410,
        code: "pair_expired",
        error: "This pairing link expired. Ask the desktop to show a new QR code.",
      }
    }
    return {
      ok: false,
      status: 404,
      code: "pair_not_found",
      error: "This pairing link is not valid. Ask the desktop to show a new QR code.",
    }
  }

  private allocateId(): string {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = randomBytes(16).toString("base64url")
      if (!this.sessions.has(id) && !this.expired.has(id)) return id
    }
    throw new Error("Could not allocate a pairing id.")
  }

  private sweep(): void {
    const at = this.now()
    for (const [id, session] of this.sessions) {
      if (session.expiresAt > at) continue
      this.sessions.delete(id)
      this.expired.add(id)
    }
    while (this.expired.size > this.maxSessions) {
      const oldest = this.expired.values().next().value
      if (oldest === undefined) break
      this.expired.delete(oldest)
    }
  }
}

export function isPairRelayPath(pathname: string): boolean {
  return pathname === "/v1/pair" || pathname.startsWith("/v1/pair/")
}

export interface PairRelayRouteHelpers {
  readonly json: (response: ServerResponse, status: number, value: unknown) => void
  readonly readBody: (request: IncomingMessage, limit?: number) => Promise<unknown>
}

type RelayRequest = {
  readonly method: string
  readonly pathname: string
  readonly segments: readonly string[]
}

/**
 * Serves POST /v1/pair and its offer/answer children. The server's public-route
 * gate admits these paths; this handler still rate-limits each address, caps
 * the body, and validates every SDP before it is stored.
 */
export async function handlePairRelayRoute(
  relay: PairRelay,
  request: IncomingMessage,
  response: ServerResponse,
  parsed: RelayRequest,
  helpers: PairRelayRouteHelpers,
  publicUrl?: string,
): Promise<boolean> {
  if (!isPairRelayPath(parsed.pathname)) return false
  const address = clientAddress(request)

  if (parsed.pathname === "/v1/pair") {
    if (parsed.method !== "POST") return unknownRoute(helpers, response)
    const retryAfter = relay.rateLimit("create", address)
    if (retryAfter !== undefined) {
      request.resume()
      return rateLimited(helpers, response, retryAfter)
    }
    const body = await helpers.readBody(request, PAIR_RELAY_MAX_BODY_BYTES)
    const result = relay.create(body)
    if (!result.ok) return failure(helpers, response, result)
    helpers.json(response, 200, {
      ok: true,
      id: result.id,
      url: `${pairRelayBaseUrl(request, publicUrl)}/pair/${result.id}`,
      expiresAt: result.expiresAt,
    })
    return true
  }

  const encoded = parsed.segments[2]
  const id = encoded === undefined ? undefined : decodeSegment(encoded)
  if (id === undefined || id.length === 0) {
    helpers.json(response, 400, { ok: false, error: "The pairing id in the path is not valid." })
    return true
  }

  if (parsed.segments.length === 3) {
    if (parsed.method !== "GET") return unknownRoute(helpers, response)
    const retryAfter = relay.rateLimit("read", address)
    if (retryAfter !== undefined) return rateLimited(helpers, response, retryAfter)
    const result = relay.offer(id)
    if (!result.ok) return failure(helpers, response, result)
    helpers.json(response, 200, { ok: true, id, offer: result.offer, expiresAt: result.expiresAt })
    return true
  }

  if (parsed.segments.length === 4 && parsed.segments[3] === "answer") {
    if (parsed.method === "GET") {
      const retryAfter = relay.rateLimit("read", address)
      if (retryAfter !== undefined) return rateLimited(helpers, response, retryAfter)
      const result = relay.poll(id)
      if (!result.ok) return failure(helpers, response, result)
      if (result.pending) {
        helpers.json(response, 202, { ok: true, pending: true, expiresAt: result.expiresAt })
        return true
      }
      helpers.json(response, 200, { ok: true, answer: result.answer, expiresAt: result.expiresAt })
      return true
    }
    if (parsed.method === "POST") {
      const retryAfter = relay.rateLimit("answer", address)
      if (retryAfter !== undefined) {
        request.resume()
        return rateLimited(helpers, response, retryAfter)
      }
      const body = await helpers.readBody(request, PAIR_RELAY_MAX_BODY_BYTES)
      const answer = isRecord(body) ? body.answer : undefined
      const result = relay.answer(id, answer)
      if (!result.ok) return failure(helpers, response, result)
      helpers.json(response, 200, { ok: true })
      return true
    }
  }

  return unknownRoute(helpers, response)
}

/**
 * The public page a scanned link opens. It carries no offer and no token: it
 * only tells the reader what the link does and hands the id to the installed
 * app through the omnia:// scheme. The id itself is already in the URL.
 */
export function handlePairPage(
  relay: PairRelay,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  publicUrl?: string,
): boolean {
  if (request.method !== "GET") return false
  const match = url.pathname.match(/^\/pair\/([^/]+)\/?$/)
  if (match === null) return false
  const encoded = match[1]
  if (encoded === undefined) return false
  let id: string
  try {
    id = decodeURIComponent(encoded)
  } catch {
    htmlPage(response, 404, renderPairPage({ status: "missing" }))
    return true
  }
  const status = relay.status(id)
  if (status === "missing") {
    htmlPage(response, 404, renderPairPage({ status: "missing" }))
    return true
  }
  if (status === "expired") {
    htmlPage(response, 410, renderPairPage({ status: "expired" }))
    return true
  }
  htmlPage(response, 200, renderPairPage({ status: "active", id, baseUrl: pairRelayBaseUrl(request, publicUrl) }))
  return true
}

/**
 * The absolute base for the public link. An explicit deployment URL wins; then
 * the forwarded headers Cloudflare or a reverse proxy sets; then Host. A
 * caller-controlled Host can only change the link returned to that caller, and
 * the desktop uses its own configured relay URL anyway.
 */
export function pairRelayBaseUrl(request: IncomingMessage, publicUrl?: string): string {
  const configured = publicUrl?.trim()
  if (configured !== undefined && configured.length > 0) return configured.replace(/\/+$/, "")
  const proto = firstHeader(request, "x-forwarded-proto") === "https" ? "https" : "http"
  const forwarded = firstHeader(request, "x-forwarded-host")
  const host = forwarded ?? firstHeader(request, "host")
  const safe = host !== undefined && /^[A-Za-z0-9.:[\]-]{1,253}$/.test(host) ? host : "127.0.0.1"
  return `${proto}://${safe}`
}

function clientAddress(request: IncomingMessage): string {
  const socket = request.socket.remoteAddress ?? "unknown"
  const loopback = socket === "127.0.0.1" || socket === "::1" || socket === "::ffff:127.0.0.1"
  // The hosted server sits behind Cloudflare on loopback. CF-Connecting-IP is
  // set by Cloudflare and cannot be chosen by the phone; elsewhere the socket
  // address is the only trustworthy source.
  if (loopback) {
    const cloudflare = firstHeader(request, "cf-connecting-ip")
    if (cloudflare !== undefined && cloudflare.length <= 64) return cloudflare
  }
  return socket
}

function firstHeader(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  const raw = Array.isArray(value) ? value[0] : value
  const first = raw?.split(",")[0]?.trim()
  return first !== undefined && first.length > 0 ? first : undefined
}

function decodeSegment(value: string): string | undefined {
  try {
    return decodeURIComponent(value)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseDescription<T extends "offer" | "answer">(
  value: unknown,
  expected: T,
  maxSdpBytes: number,
): { readonly type: T; readonly sdp: string } | undefined {
  if (!isRecord(value)) return undefined
  if (value.type !== expected) return undefined
  if (typeof value.sdp !== "string") return undefined
  if (value.sdp.length === 0 || value.sdp.includes("\u0000")) return undefined
  if (Buffer.byteLength(value.sdp, "utf8") > maxSdpBytes) return undefined
  // Every real SDP starts with v=0. Refusing anything else keeps the public
  // store from becoming a generic blob cache with a pairing label.
  if (!value.sdp.startsWith("v=0")) return undefined
  return { type: expected, sdp: value.sdp }
}

function cleanName(value: string): string | undefined {
  const name = value.replace(/[\u0000-\u001f\u007f]/g, "").trim()
  return name.length === 0 ? undefined : name
}

function invalid(error: string): PairRelayFailure {
  return { ok: false, status: 400, code: "pair_invalid", error }
}

function unknownRoute(helpers: PairRelayRouteHelpers, response: ServerResponse): true {
  helpers.json(response, 404, { ok: false, error: "Unknown pairing route." })
  return true
}

function rateLimited(helpers: PairRelayRouteHelpers, response: ServerResponse, retryAfter: number): true {
  response.setHeader("retry-after", String(retryAfter))
  helpers.json(response, 429, {
    ok: false,
    code: "pair_rate_limited",
    error: "Too many pairing requests. Try again shortly.",
  })
  return true
}

function failure(helpers: PairRelayRouteHelpers, response: ServerResponse, result: PairRelayFailure): true {
  helpers.json(response, result.status, { ok: false, error: result.error, code: result.code })
  return true
}

function htmlPage(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  })
  response.end(body)
}

function renderPairPage(input: {
  readonly status: "active" | "expired" | "missing"
  readonly id?: string
  readonly baseUrl?: string
}): string {
  const title =
    input.status === "active"
      ? "Pair with Omnia"
      : input.status === "expired"
        ? "Pairing link expired"
        : "Pairing link not found"
  const detail =
    input.status === "active"
      ? "<p>This link connects the Omnia app on your phone to the desktop that created it. The connection is end-to-end encrypted and the desktop stays the host.</p>"
      : input.status === "expired"
        ? "<p>This pairing link expired before a phone connected. Ask the desktop to show a new QR code, then scan it again.</p>"
        : "<p>This pairing link is not valid. Check the link, or ask the desktop to show a new QR code.</p>"
  const action =
    input.status === "active" && input.id !== undefined && input.baseUrl !== undefined
      ? renderActiveAction(input.id, input.baseUrl)
      : ""
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
  background: #f6f6f4; color: #171717;
  font: 16px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
main { width: 100%; max-width: 440px; padding: 28px; border: 1px solid #deded9; border-radius: 18px; background: #fff; }
h1 { margin: 0 0 14px; font-size: 22px; line-height: 1.25; letter-spacing: -0.3px; }
p { margin: 0 0 14px; color: #5c5c57; }
a.button { display: flex; align-items: center; justify-content: center; min-height: 48px; margin: 18px 0;
  border-radius: 12px; background: #171717; color: #fff; font-weight: 600; text-decoration: none; }
code { display: block; padding: 10px 12px; border-radius: 10px; background: #f1f1ee;
  color: #171717; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.muted { font-size: 13px; color: #77776f; }
@media (prefers-color-scheme: dark) {
  body { background: #111; color: #f4f4f2; }
  main { border-color: #2e2e2b; background: #1b1b19; }
  p { color: #b6b6ae; }
  a.button { background: #f4f4f2; color: #111; }
  code { background: #262624; color: #f4f4f2; }
  .muted { color: #8f8f87; }
}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
${detail}
${action}
</main>
</body>
</html>`
  return body
}

function renderActiveAction(id: string, baseUrl: string): string {
  // Carry the relay origin so a self-hosted page does not hand the phone back
  // to the production relay. The phone defaults to production when it is absent.
  const deepLink = `omnia://pair/remote?id=${encodeURIComponent(id)}&relay=${encodeURIComponent(baseUrl)}`
  const link = `${baseUrl}/pair/${encodeURIComponent(id)}`
  return `<a class="button" href="${escapeHtml(deepLink)}">Open Omnia Mobile</a>
<p>If the app does not open, copy this link into Omnia Mobile:</p>
<code>${escapeHtml(link)}</code>
<p class="muted">This link expires in five minutes and can be used once.</p>`
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    if (character === "&") return "&amp;"
    if (character === "<") return "&lt;"
    if (character === ">") return "&gt;"
    if (character === '"') return "&quot;"
    return "&#39;"
  })
}
