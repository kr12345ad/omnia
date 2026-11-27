import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { app, ipcMain, shell } from "electron"
import { decryptString, encryptString, writeSecretFile } from "./secret-storage"

// Optional Google connection for the Connectors tab. OAuth runs entirely in
// the desktop main process and tokens live in an OS-keychained file; the
// renderer only ever sees profile metadata. No Omnia-account sign-in involved.
//
// Desktop clients use the loopback + PKCE/S256 flow (no client secret):
// bind 127.0.0.1:0, open the consent URL, validate `state`, exchange the code
// with the verifier. Phones and other hosts use the static Pages callback
// (packages/pages/oauth/callback.html), which returns the code over an
// omnia:// deep link — same storage contract here.

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
const REVOKE_URL = "https://oauth2.googleapis.com/revoke"

const DEFAULT_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const

export interface GoogleConnectionStatus {
  readonly connected: boolean
  readonly handle?: string
  readonly scopes?: readonly string[]
}

type StoredGoogle = {
  refreshToken: string
  handle?: string
  scopes: readonly string[]
}

type PendingFlow = {
  readonly state: string
  readonly verifier: string
  readonly clientId: string
  readonly scopes: readonly string[]
  readonly redirectUri: string
  readonly server: Server
  readonly decision: Promise<{ code: string; state: string }>
  readonly settle: (value: { code: string; state: string }) => void
  readonly fail: (error: Error) => void
  settled: boolean
}

let pending: PendingFlow | undefined

function storageFile(): string {
  return join(app.getPath("userData"), "connections-google.json")
}

function readStored(): StoredGoogle | undefined {
  try {
    if (!existsSync(storageFile())) return undefined
    const raw = readFileSync(storageFile(), "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return undefined
    const record = parsed as Record<string, unknown>
    const token =
      typeof record.refreshToken === "string"
        ? (decryptString(record.refreshToken) ?? record.refreshToken)
        : undefined
    if (!token) return undefined
    return {
      refreshToken: token,
      handle: typeof record.handle === "string" ? record.handle : undefined,
      scopes: Array.isArray(record.scopes) ? record.scopes.filter((s): s is string => typeof s === "string") : [],
    }
  } catch {
    return undefined
  }
}

function persist(stored: StoredGoogle): void {
  const encrypted = encryptString(stored.refreshToken)
  if (encrypted === undefined) {
    console.warn("Omnia is storing the Google token unencrypted because no system keychain is available.")
  }
  writeSecretFile(
    storageFile(),
    JSON.stringify({ refreshToken: encrypted ?? stored.refreshToken, handle: stored.handle, scopes: stored.scopes }),
  )
}

function clearPending(error?: Error): void {
  const flow = pending
  pending = undefined
  if (!flow) return
  try {
    flow.server.close()
  } catch {
    // Already closed.
  }
  if (!flow.settled) {
    flow.settled = true
    if (error) flow.fail(error)
  }
}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url")
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return base64Url(new Uint8Array(digest))
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
}

function queryParam(url: string | undefined, name: string): string | undefined {
  if (!url) return undefined
  const query = url.split("?", 2)[1] ?? ""
  for (const part of query.split("&")) {
    const [key, value = ""] = part.split("=")
    if (key === name) return decodeURIComponent(value)
  }
  return undefined
}

export function googleConnectionStatus(): GoogleConnectionStatus {
  const stored = readStored()
  if (!stored) return { connected: false }
  return { connected: true, handle: stored.handle, scopes: stored.scopes }
}

export async function startGoogleConnection(input?: {
  clientId?: string
  scopes?: string[]
}): Promise<{ state: string; authorizeUrl: string; redirectUri: string }> {
  if (pending) throw new Error("A Google connection is already in progress.")
  const clientId =
    input?.clientId?.trim() || process.env.OMNIA_GOOGLE_CLIENT_ID?.trim() || process.env.GOOGLE_CLIENT_ID?.trim()
  if (!clientId) {
    throw new Error("Set a Google OAuth client ID first (Google Cloud Console, Desktop app).")
  }
  const scopes = input?.scopes?.length ? [...input.scopes] : [...DEFAULT_SCOPES]
  const verifier = base64Url(randomBytes(32))
  const challenge = await sha256(verifier)
  const state = base64Url(randomBytes(16))

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const flow = pending
    if (!flow) {
      sendJson(res, 410, { error: "no_flow" })
      return
    }
    const code = queryParam(req.url, "code")
    const returnedState = queryParam(req.url, "state") ?? ""
    const expected = Buffer.from(flow.state)
    const actual = Buffer.from(returnedState)
    if (!code || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      sendJson(res, 400, { error: "invalid_state" })
      return
    }
    flow.settled = true
    sendJson(res, 200, { ok: true })
    flow.settle({ code, state: returnedState })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  if (typeof address !== "object" || !address) {
    server.close()
    throw new Error("Could not bind the loopback callback.")
  }
  const redirectUri = `http://127.0.0.1:${address.port}/`
  const authorizeUrl =
    `${AUTHORIZE_URL}?response_type=code` +
    `&client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${encodeURIComponent(scopes.join(" "))}` +
    `&state=${encodeURIComponent(state)}` +
    `&code_challenge=${encodeURIComponent(challenge)}` +
    `&code_challenge_method=S256&access_type=offline&prompt=consent`

  let settle!: (value: { code: string; state: string }) => void
  let fail!: (error: Error) => void
  const decision = new Promise<{ code: string; state: string }>((ok, no) => {
    settle = ok
    fail = no
  })
  // A cancelled flow with no poller attached must not surface as unhandled.
  void decision.catch(() => undefined)
  void decision.catch(() => undefined)
  pending = { state, verifier, clientId, scopes, redirectUri, server, decision, settle, fail, settled: false }
  await shell.openExternal(authorizeUrl)
  return { state, authorizeUrl, redirectUri }
}

export function pollGoogleConnection(timeoutMs = 300_000): Promise<GoogleConnectionStatus> {
  const flow = pending
  if (!flow) return Promise.resolve(googleConnectionStatus())
  const deadline = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error("The Google sign-in timed out.")), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([flow.decision, deadline]).then(
    async ({ code }) => {
      const tokens = await exchangeCode(flow, code)
      const handle = await fetchHandle(tokens.accessToken).catch(() => undefined)
      persist({ refreshToken: tokens.refreshToken, handle, scopes: flow.scopes })
      clearPending()
      return googleConnectionStatus()
    },
    async (error) => {
      clearPending(error instanceof Error ? error : new Error(String(error)))
      throw error
    },
  )
}

export function cancelGoogleConnection(): void {
  clearPending(new Error("The Google sign-in was cancelled."))
}

async function exchangeCode(
  flow: Pick<PendingFlow, "clientId" | "verifier" | "redirectUri">,
  code: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: flow.clientId,
      redirect_uri: flow.redirectUri,
      code_verifier: flow.verifier,
    }).toString(),
  })
  if (!response.ok) throw new Error("Google refused the authorization code.")
  const body = (await response.json()) as { access_token?: unknown; refresh_token?: unknown; error_description?: unknown }
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string") {
    throw new Error(
      typeof body.error_description === "string" ? body.error_description : "Google did not return tokens.",
    )
  }
  return { accessToken: body.access_token, refreshToken: body.refresh_token }
}

async function fetchHandle(accessToken: string): Promise<string | undefined> {
  const response = await fetch(USERINFO_URL, { headers: { authorization: `Bearer ${accessToken}` } })
  if (!response.ok) return undefined
  const body = (await response.json()) as { email?: unknown; name?: unknown }
  return typeof body.email === "string" ? body.email : typeof body.name === "string" ? body.name : undefined
}

export async function disconnectGoogleConnection(): Promise<GoogleConnectionStatus & { revoked: boolean }> {
  const stored = readStored()
  if (stored) {
    await fetch(REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: stored.refreshToken }).toString(),
    }).catch(() => undefined)
  }
  rmSync(storageFile(), { force: true })
  return { connected: false, revoked: true }
}

export function registerGoogleConnectionsIpcHandlers(): void {
  ipcMain.handle("connections-google-start", (_event, input: unknown) => {
    const value = (input ?? {}) as { clientId?: unknown; scopes?: unknown }
    return startGoogleConnection({
      clientId: typeof value.clientId === "string" ? value.clientId : undefined,
      scopes: Array.isArray(value.scopes) ? value.scopes.filter((s): s is string => typeof s === "string") : undefined,
    })
  })
  ipcMain.handle("connections-google-poll", (_event, input: unknown) => {
    const value = (input ?? {}) as { timeoutMs?: unknown }
    return pollGoogleConnection(typeof value.timeoutMs === "number" ? value.timeoutMs : undefined)
  })
  ipcMain.handle("connections-google-cancel", () => {
    cancelGoogleConnection()
  })
  ipcMain.handle("connections-google-status", () => googleConnectionStatus())
  ipcMain.handle("connections-google-disconnect", () => disconnectGoogleConnection())
}
