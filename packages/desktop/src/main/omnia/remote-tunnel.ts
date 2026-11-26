import type { OpenTunnelPromiseClient } from "@opentunnel/client"
import { getStore } from "../store"
import { OMNIA_REMOTE_TUNNEL_KEY } from "../store-keys"

// Anywhere pairing over OpenTunnel (also by anomaly, like upstream opencode).
// One tunnel per device in the default profile, shared with the opentunnel
// CLI; Omnia claims its own `omnia` route so it never fights the CLI's
// routes. Blind TLS: the relay never sees plaintext or the private key —
// TLS terminates in this process and the tunnel only forwards opaque bytes
// to the bundled loopback Omnia server.
//
// The tunnel URL feeds the WebRTC relay base, so a phone anywhere can claim
// a code and exchange SDP through it. Opt-in only: env OMNIA_REMOTE_TUNNEL=1
// or the settings store flag. LAN and Tailscale keep working regardless.

export const REMOTE_TUNNEL_ROUTE = "omnia"
const RECONNECT_MIN_MS = 1_000
const RECONNECT_MAX_MS = 30_000

export type RemoteTunnelLog = (message: string, data?: Record<string, unknown>) => void
export type RemoteTunnelState = "off" | "starting" | "ready" | "error"
type ClientFactory = () => OpenTunnelPromiseClient

let client: OpenTunnelPromiseClient | undefined
type TunnelConnection = {
  close(): Promise<void>
  closed: Promise<void>
  urls: Record<string, string | undefined>
}
let connection: TunnelConnection | undefined
let currentUrl: string | undefined
let state: RemoteTunnelState = "off"
let supervisor: Promise<void> | undefined
let attachWaiter: Promise<string> | undefined
let notifyAttached: ((url: string) => void) | undefined
let notifyFailed: ((error: unknown) => void) | undefined
let stopped = false
let attachAbort: AbortController | undefined

const noop: RemoteTunnelLog = () => {}

let createClient: ClientFactory | undefined

async function getClientFactory(): Promise<ClientFactory> {
  if (createClient === undefined) {
    // Dynamic import on purpose: the tunnel SDK is optional progressive
    // enhancement. If it fails to load (e.g. an Effect version mismatch),
    // pairing falls back to LAN/Tailscale instead of breaking the host.
    const { create } = await import("@opentunnel/client")
    createClient = create
  }
  return createClient
}

/** Test seam: swap the SDK client factory. */
export function setRemoteTunnelClientFactory(factory: ClientFactory | undefined): void {
  createClient = factory
}

/** Test seam: clear all module state between tests. */
export function resetRemoteTunnelForTests(): void {
  stopped = true
  attachAbort?.abort()
  attachAbort = undefined
  supervisor = undefined
  attachWaiter = undefined
  notifyAttached = undefined
  notifyFailed = undefined
  connection = undefined
  currentUrl = undefined
  client = undefined
  state = "off"
  stopped = false
  createClient = undefined
}

export function isRemoteTunnelEnabled(): boolean {
  const env = process.env.OMNIA_REMOTE_TUNNEL?.trim().toLowerCase()
  if (env === "1" || env === "true" || env === "on") return true
  if (env === "0" || env === "false" || env === "off") return false
  try {
    return getStore().get(OMNIA_REMOTE_TUNNEL_KEY) === true
  } catch {
    return false
  }
}

export function writeRemoteTunnelEnabled(enabled: boolean): void {
  getStore().set(OMNIA_REMOTE_TUNNEL_KEY, enabled)
}

/** The public tunnel URL once attached, for the WebRTC relay base. */
export function remoteTunnelUrl(): string | undefined {
  return currentUrl
}

export function remoteTunnelStatus(): RemoteTunnelState {
  return state
}

function isFatalTunnelError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  const record = error as { code?: unknown; message?: unknown }
  if (record.code === "bad_token") return true
  return typeof record.message === "string" && record.message.startsWith("Certificate issuance failed")
}

/**
 * Attach the device tunnel and forward the `omnia` route at `target`
 * (the bundled loopback Omnia server). Idempotent: concurrent callers share
 * the in-flight attach, and late callers get the live URL at once. Resolves
 * with the public URL on first attach; the supervisor keeps it healed until
 * stopped. No-op rejection unless enabled.
 */
export function ensureRemoteTunnelStarted(target: string, log: RemoteTunnelLog = noop): Promise<string> {
  if (!isRemoteTunnelEnabled()) return Promise.reject(new Error("Remote tunnel is not enabled."))
  stopped = false
  if (currentUrl !== undefined) return Promise.resolve(currentUrl)
  if (attachWaiter === undefined) {
    attachWaiter = new Promise<string>((resolve, reject) => {
      notifyAttached = resolve
      notifyFailed = reject
    })
    attachWaiter.catch(() => undefined)
  }
  supervisor ??= supervise(target, log).finally(() => {
    supervisor = undefined
  })
  return attachWaiter
}

function settleAttached(url: string): void {
  notifyAttached?.(url)
  notifyAttached = undefined
  notifyFailed = undefined
}

function settleFailed(error: unknown): void {
  notifyFailed?.(error)
  notifyAttached = undefined
  notifyFailed = undefined
  attachWaiter = undefined
}

async function supervise(target: string, log: RemoteTunnelLog): Promise<void> {
  state = "starting"
  let delay = RECONNECT_MIN_MS
  // The SDK holds transient reconnects itself; `closed` settles on fatal
  // error or stop, and only setup failures reach the retry below.
  while (!stopped && isRemoteTunnelEnabled()) {
    try {
      try {
        client ??= (await getClientFactory())()
      } catch (error) {
        state = "error"
        log("remote tunnel: SDK unavailable, pairing stays local", {
          error: error instanceof Error ? error.message : String(error),
        })
        settleFailed(error)
        break
      }
      const get = client.tunnel.get
      const known = typeof get === "function" ? await get.call(client.tunnel).catch(() => undefined) : undefined
      if (known === undefined) {
        log("remote tunnel: setting up remote access; this can take a minute")
      }
      attachAbort = new AbortController()
      const conn = await client.tunnel.connect({
        routes: { [REMOTE_TUNNEL_ROUTE]: target },
        signal: attachAbort.signal,
        onEvent: (event) => {
          if (event.type === "route-conflict") {
            log("remote tunnel: route busy elsewhere, waiting for it")
            return
          }
          if (event.type === "disconnected" || event.type === "reconnecting") {
            log(`remote tunnel: ${event.type}`)
          }
        },
      })
      const url = conn.urls[REMOTE_TUNNEL_ROUTE]?.replace(/\/+$/, "")
      if (!url) {
        await conn.close().catch(() => undefined)
        throw new Error("The tunnel attached without the omnia route URL.")
      }
      connection = conn
      currentUrl = url
      state = "ready"
      delay = RECONNECT_MIN_MS
      log("remote tunnel: ready", { url })
      settleAttached(url)
      await conn.closed
      connection = undefined
      currentUrl = undefined
      if (stopped || !isRemoteTunnelEnabled()) break
      state = "starting"
      log("remote tunnel: connection closed, re-attaching")
    } catch (error) {
      connection = undefined
      currentUrl = undefined
      if (stopped || !isRemoteTunnelEnabled()) break
      if (isFatalTunnelError(error)) {
        state = "error"
        log("remote tunnel: stopped", { error: error instanceof Error ? error.message : String(error) })
        settleFailed(error)
        break
      }
      state = "starting"
      log("remote tunnel: unavailable, retrying", {
        error: error instanceof Error ? error.message : String(error),
      })
      await new Promise((resolve) => setTimeout(resolve, delay))
      delay = Math.min(delay * 2, RECONNECT_MAX_MS)
    }
  }
  if (stopped || !isRemoteTunnelEnabled()) {
    state = "off"
    settleFailed(new Error("Remote tunnel is not enabled."))
    return
  }
  state = "error"
  settleFailed(new Error("Remote tunnel stopped unexpectedly."))
}

export async function stopRemoteTunnel(): Promise<void> {
  stopped = true
  attachAbort?.abort()
  attachAbort = undefined
  const conn = connection
  connection = undefined
  currentUrl = undefined
  if (conn !== undefined) await conn.close().catch(() => undefined)
  if (client !== undefined) {
    await client.dispose?.().catch(() => undefined)
    client = undefined
  }
  state = "off"
  settleFailed(new Error("Remote tunnel stopped."))
}
