import { readControlPlaneUrl } from "./remote-agent"
import { readAuthSession, type ControlPlaneAuth } from "./auth-session"

export { readAuthSession }
export type { ControlPlaneAuth }

export const CONTROL_PLANE_SIGNED_OUT_MESSAGE =
  "Sign in to Omnia and configure the control plane before using computer control."

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// The bundled loopback server's operator credential. No account exists
// unsigned: the only credential is the sidecar password the main process
// generated at startup (the bundled server's bearer token), plus, when remote
// access is opted in, the tunnel identity in the SDK's XDG store. Set once the
// sidecar password exists, before any control-plane call runs.
let localAuth: ControlPlaneAuth | undefined

export function setLocalControlPlaneAuth(auth: ControlPlaneAuth | undefined): void {
  localAuth = auth
}

export function controlPlaneAuth(): ControlPlaneAuth | undefined {
  const session = readAuthSession()
  if (session !== undefined) {
    const url = readControlPlaneUrl() ?? session.url
    return { url: url.replace(/\/+$/, ""), clientToken: session.clientToken }
  }
  // No sign-in is required to use the app: unsigned is a normal supported
  // state, served by the bundled loopback server under its operator
  // credential. Enterprise sessions still win when one is stored.
  return localAuth
}

export function isReady(): boolean {
  return controlPlaneAuth() !== undefined
}

/**
 * A value that changes with the active credential, so a caller can tell "the
 * same credential" apart from "signed in, signed out, or a different token".
 * Unsigned the fingerprint is the bundled server plus the per-launch operator
 * credential, which is stable for the life of the sidecar that was forked
 * with it.
 */
export function controlPlaneFingerprint(): string | undefined {
  const auth = controlPlaneAuth()
  return auth === undefined ? undefined : `${auth.url}\n${auth.clientToken}`
}

export async function fetchControlPlane(path: string, init: RequestInit = {}): Promise<Response> {
  const auth = controlPlaneAuth()
  if (auth === undefined) throw new Error(CONTROL_PLANE_SIGNED_OUT_MESSAGE)
  const headers = new Headers(init.headers)
  headers.set("authorization", `Bearer ${auth.clientToken}`)
  return fetch(`${auth.url}${path.startsWith("/") ? path : `/${path}`}`, { ...init, headers })
}

export type ControlPlaneRequestInit = {
  readonly body?: unknown
  readonly headers?: Record<string, string>
  /**
   * Statuses that carry an answer instead of a failure. `/v1/billing/check`
   * answers a refusal with 402, so the default "any non-2xx throws" rule would
   * turn a metered refusal into an exception.
   */
  readonly accept?: (status: number, ok: boolean) => boolean
}

/**
 * A failure the control plane reported, with the status that carried it.
 *
 * `name` stays `Error` so nothing a caller renders changes; the status is what
 * lets a caller tell "the server said no" apart from a dropped connection.
 */
export class ControlPlaneRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function controlPlaneRequest(
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  init: ControlPlaneRequestInit = {},
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const response = await fetchControlPlane(path, {
    method,
    headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(300000),
  })
  const text = await response.text()
  let json: Record<string, unknown> = {}
  try {
    const parsed: unknown = text.length === 0 ? {} : JSON.parse(text)
    if (isRecord(parsed)) json = parsed
  } catch {
    json = {}
  }
  const ok = response.ok && json.ok === true
  // The predicate is told whether the response was already ok, so an override
  // can widen what is accepted (a 402 refusal is a decision) instead of
  // silently replacing the ok-check and rejecting every successful response.
  const accept = init.accept ?? (() => ok)
  if (!accept(response.status, ok))
    throw new ControlPlaneRequestError(errorMessage(json, text, response.status, path), response.status)
  return { status: response.status, json }
}

export async function controlPlaneCall(
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
  headers?: Record<string, string>,
): Promise<Record<string, unknown>> {
  return (await controlPlaneRequest(path, method, { body, ...(headers === undefined ? {} : { headers }) })).json
}

function errorMessage(json: Record<string, unknown>, text: string, status: number, path: string): string {
  if (typeof json.error === "string") return json.error
  if (isRecord(json.error) && typeof json.error.message === "string") return json.error.message
  const result = isRecord(json.result) ? json.result : undefined
  const resultError = result?.error
  if (typeof resultError === "string") return resultError
  if (isRecord(resultError) && typeof resultError.message === "string") return resultError.message
  if (typeof result?.message === "string") return result.message
  // A proxy or a server that does not host the API answers with its HTML error
  // page. Returning that document as an exception message fills logs and toasts
  // with thousands of characters and hides the actual HTTP failure.
  if (/^\s*<(?:!doctype|html)/i.test(text))
    return `The control plane does not serve ${path} (HTTP ${status} returned an HTML page instead of JSON).`
  return text.length > 0 ? text.slice(0, 300) : `Request failed with HTTP ${status}.`
}
