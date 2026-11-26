import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { randomBytes, timingSafeEqual } from "node:crypto"
import QRCode from "qrcode"
import { RTCPeerConnection, type RTCDataChannel } from "werift"
import { isPrivateHost, lanAddress, tailscaleAddresses, BUNDLED_OMNIA_PORT } from "./bundled-server"
import { ensureRemoteTunnelStarted, remoteTunnelUrl } from "./remote-tunnel"

// The phone runs the normal app renderer, but every session request goes over
// a WebRTC data channel to this process. The desktop remains the only place
// that owns a session, a credential, or a sidecar connection.
//
// Pairing is a QR code. The LAN path carries a signaling URL and a one-time
// token; the token only authorizes an SDP exchange, and the data channel is
// DTLS-encrypted by WebRTC. When the public relay answers, the QR instead
// carries a short-lived https link and no token is exposed at all. The relay
// only sees the two SDP bodies, never application traffic.

const MAX_BODY_BYTES = 16 * 1024 * 1024
const MAX_CHUNK_BYTES = 16 * 1024
const MAX_SIGNAL_BYTES = 256 * 1024
const ICE_GATHER_TIMEOUT_MS = 5_000
const CHANNEL_OPEN_TIMEOUT_MS = 15_000
// STUN discovers the public path; TURN is the fallback for symmetric NAT and
// cellular CGNAT, where STUN alone cannot open a direct path. The public
// openrelay service is only a bootstrap; a self-hosted TURN is preferred.
const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  {
    urls: [
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:443",
      "turn:openrelay.metered.ca:443?transport=tcp",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
]
const RELAY_REQUEST_TIMEOUT_MS = 3_000
const RELAY_POLL_INTERVAL_MS = 1_000
const RELAY_TTL_MS = 5 * 60_000
const PRODUCTION_POLL_INTERVAL_MS = 1_000
const PRODUCTION_SIGNAL_TIMEOUT_MS = 45_000
const PRODUCTION_ANSWER_TIMEOUT_MS = 20_000

export interface WebRtcServerTarget {
  readonly url: string
  readonly username?: string
  readonly password?: string
}

export interface WebRtcPairingAddress {
  /** loopback is the desktop itself; lan/tailscale/public reach it from a phone. */
  readonly kind: "loopback" | "lan" | "tailscale" | "public"
  readonly url: string
  /** The omnia:// link for this address, carrying the one-time signaling token. */
  readonly link: string
}

export interface WebRtcPairing {
  /** The LAN signaling URL, also present in relay mode as a fallback. */
  readonly url: string
  /** The one-time LAN signaling token. Empty when only the relay link is used. */
  readonly token: string
  /** The link to encode and copy: a relay link or an omnia:// LAN link. */
  readonly link: string
  readonly qr: string
  readonly mode: "lan" | "relay" | "production"
  readonly expiresAt?: number
  /** A local-network payload the UI can offer when the production service is unavailable. */
  readonly fallback?: {
    readonly link: string
    readonly qr: string
  }
  /** Every address a phone can pair with, so the Mobile tab can offer them all. */
  readonly addresses?: readonly WebRtcPairingAddress[]
}

/**
 * The control-plane operations a production phone pairing needs. The desktop
 * main process supplies them so this module never reads the session token or
 * chooses a control-plane URL itself.
 */
export interface ProductionPairingAdapter {
  ensureRegistered(): Promise<{ computerId: string; serverUrl: string } | undefined>
  createCode(name: string): Promise<{ code: string; expiresAt: number; serverUrl: string }>
  cancelCode(code: string): Promise<void>
  listComputers(): Promise<Array<{ id: string; name?: string }>>
  signal(computerId: string, params: unknown, timeoutMs?: number): Promise<unknown>
}

export interface WebRtcHost {
  readonly pairing: () => Promise<WebRtcPairing>
  /** Answers a link signal the desktop's own remote agent received. */
  readonly signal: (params: unknown) => Promise<unknown>
  readonly close: () => Promise<void>
}

type SignalRequest = {
  readonly token?: unknown
  readonly sdp?: unknown
  readonly type?: unknown
}

type ForwardRequest = {
  readonly id: string
  readonly method: string
  readonly path: string
  readonly query: string
  readonly headers: Record<string, string>
  readonly body: Uint8Array
  readonly abort: AbortController
}

type Incoming =
  | { readonly type: "request-start"; readonly id: string; readonly method: string; readonly path: string; readonly query?: string; readonly headers?: Record<string, string>; readonly length?: number }
  | { readonly type: "request-chunk"; readonly id: string; readonly data: string }
  | { readonly type: "request-end"; readonly id: string }
  | { readonly type: "abort"; readonly id: string }
  | { readonly type: "ws-open"; readonly id: string; readonly path: string; readonly query?: string }
  | { readonly type: "ws-send"; readonly id: string; readonly data: string; readonly binary?: boolean }
  | { readonly type: "ws-close"; readonly id: string; readonly code?: number; readonly reason?: string }
  | { readonly type: "ping" }

type PendingRequest = {
  readonly id: string
  readonly method: string
  readonly path: string
  readonly query: string
  readonly headers: Record<string, string>
  readonly chunks: Uint8Array[]
  size: number
  readonly abort: AbortController
}

function json(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "POST, GET, OPTIONS",
  })
  response.end(body)
}

function readJson(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_SIGNAL_BYTES) {
        reject(new Error("The signaling request is too large."))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      } catch {
        reject(new Error("The signaling request is not valid JSON."))
      }
    })
    request.on("error", reject)
  })
}

function tokenMatches(expected: string, presented: unknown): boolean {
  if (typeof presented !== "string") return false
  const left = Buffer.from(expected)
  const right = Buffer.from(presented)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function pairLink(url: string, token: string): string {
  return `omnia://pair?v=1&url=${encodeURIComponent(url)}&token=${encodeURIComponent(token)}`
}

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ICE_GATHER_TIMEOUT_MS)
    pc.iceGatheringStateChange.subscribe((state) => {
      if (state !== "complete") return
      clearTimeout(timer)
      resolve()
    })
  })
}

function resolveRelayUrl(value: string | null | undefined): string | undefined {
  // No hosted relay anymore: off unless OMNIA_PAIR_RELAY_URL names one (or the
  // caller passes the desktop's own public origin when remote expose is on).
  // LAN omnia:// pairing plus the bundled server's own pair relay cover
  // same-network and tailnet phones without it.
  const configured = value === undefined ? process.env.OMNIA_PAIR_RELAY_URL : value
  if (configured === undefined || configured === null) return undefined
  const trimmed = configured.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "off") return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol === "https:") return url.origin
    // Plain http only reaches the relay privately: loopback, LAN, or tailnet.
    if (url.protocol === "http:" && isPrivateHost(url.hostname)) return url.origin
    return undefined
  } catch {
    return undefined
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function renderQr(payload: string): Promise<string> {
  return QRCode.toString(payload, {
    type: "svg",
    margin: 1,
    width: 320,
    color: { dark: "#111111", light: "#ffffff" },
  })
}

function waitForChannel(channel: RTCDataChannel): Promise<void> {
  if (channel.readyState === "open") return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The phone data channel did not open.")), CHANNEL_OPEN_TIMEOUT_MS)
    channel.stateChange.subscribe((state) => {
      if (state !== "open") return
      clearTimeout(timer)
      resolve()
    })
  })
}

function cleanHeaders(input: Record<string, string> | undefined): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(input ?? {})) {
    if (typeof value !== "string") continue
    const lower = name.toLowerCase()
    if (
      lower === "authorization" ||
      lower === "cookie" ||
      lower === "host" ||
      lower === "connection" ||
      lower === "content-length" ||
      lower === "transfer-encoding" ||
      lower === "upgrade" ||
      lower === "origin" ||
      lower === "referer"
    )
      continue
    headers[lower] = value
  }
  return headers
}

function chunk(value: Uint8Array): string {
  return Buffer.from(value).toString("base64")
}

export async function startWebRtcHost(options: {
  server: WebRtcServerTarget
  log?: (message: string, data?: Record<string, unknown>) => void
  /** Relay origin. Defaults to OMNIA_PAIR_RELAY_URL; off when unset. null or "off" disables it. */
  relayUrl?: string | null
  relayFetch?: typeof fetch
  /** The desktop's public origin when remote expose is on: the relay fallback and a listed address. */
  publicUrl?: string
  /** Production pairing through the control plane's computer-pair claim. */
  production?: ProductionPairingAdapter
}): Promise<WebRtcHost> {
  const token = randomBytes(32).toString("base64url")
  const peers = new Set<RTCPeerConnection>()
  const channels = new Set<RTCDataChannel>()
  const pending = new Map<string, PendingRequest>()
  const sockets = new Map<string, { socket: WebSocket; channel: RTCDataChannel }>()
  const relayBase = (): string | undefined =>
    // An explicit relay always wins. Otherwise prefer the live OpenTunnel URL
    // (it appears once the tunnel attaches), then the relay env, then the
    // public origin from opt-in remote expose.
    options.relayUrl !== undefined
      ? resolveRelayUrl(options.relayUrl)
      : (remoteTunnelUrl() ?? resolveRelayUrl(undefined) ?? options.publicUrl?.replace(/\/+$/, ""))
  const relayFetch = options.relayFetch ?? fetch
  const production = options.production
  // Anywhere pairing: attach the OpenTunnel route when opted in. Fire-and-
  // forget on purpose — pairing falls back to LAN until the tunnel is ready,
  // and first-run certificate issuance can take a minute.
  void ensureRemoteTunnelStarted(`127.0.0.1:${BUNDLED_OMNIA_PORT}`, options.log).catch(() => undefined)
  let relayActive: { pc: RTCPeerConnection; abort: AbortController; connected: boolean } | undefined
  let productionActive:
    | { pc?: RTCPeerConnection; abort: AbortController; linkId: string; code?: string; connected: boolean }
    | undefined
  let server: Server | undefined
  let port = 0

  const stopRelay = () => {
    const active = relayActive
    if (active === undefined || active.connected) return
    relayActive = undefined
    active.abort.abort()
    peers.delete(active.pc)
    void active.pc.close().catch(() => undefined)
  }

  const stopProduction = () => {
    const active = productionActive
    if (active === undefined) return
    productionActive = undefined
    active.abort.abort()
    if (active.pc !== undefined) {
      peers.delete(active.pc)
      void active.pc.close().catch(() => undefined)
    }
    if (active.code !== undefined) void production?.cancelCode(active.code).catch(() => undefined)
  }

  const send = (channel: RTCDataChannel, value: unknown) => {
    if (channel.readyState !== "open") return
    channel.send(JSON.stringify(value))
  }

  // A large conversation can be several megabytes. Sending every 16 KiB chunk
  // as fast as the SCTP stack accepts it overflows the browser's receive
  // buffer, and the stream then never reaches response-end. Wait for the
  // channel to drain before queueing the next chunk.
  const sendBackpressured = async (channel: RTCDataChannel, value: unknown) => {
    while (channel.readyState === "open" && channel.bufferedAmount > 1_000_000) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    send(channel, value)
  }

  const finish = (channel: RTCDataChannel, id: string, value: unknown) => {
    pending.delete(id)
    send(channel, value)
  }

  const forward = async (channel: RTCDataChannel, request: ForwardRequest) => {
    options.log?.("phone request", { method: request.method, path: request.path, query: request.query, bytes: request.body.length })
    const headers = new Headers(cleanHeaders(request.headers))
    if (options.server.password) {
      headers.set(
        "authorization",
        `Basic ${Buffer.from(`${options.server.username ?? "opencode"}:${options.server.password}`).toString("base64")}`,
      )
    }
    const target = new URL(`${request.path}${request.query}`, options.server.url)
    // Copy into an exact-size ArrayBuffer. A pooled Buffer's `.buffer` can be
    // the whole 8 KiB pool, which makes fetch send trailing garbage and the
    // sidecar reject an otherwise valid JSON body with 400 BadRequest.
    const body = request.body.length > 0 ? new Uint8Array(request.body).buffer : undefined
    const response = await fetch(target, {
      method: request.method,
      headers,
      body,
      signal: request.abort.signal,
    }).catch((error: unknown) => {
      options.log?.("phone request failed", { path: request.path, error: String(error) })
      finish(channel, request.id, {
        type: "response-error",
        id: request.id,
        message: error instanceof Error ? error.message : String(error),
      })
      return undefined
    })
    if (!response) return

    options.log?.("phone response", { method: request.method, path: request.path, status: response.status })
    const responseHeaders: Record<string, string> = {}
    response.headers.forEach((value, name) => {
      if (name === "content-length" || name === "connection" || name === "transfer-encoding") return
      responseHeaders[name] = value
    })
    await sendBackpressured(channel, {
      type: "response-start",
      id: request.id,
      status: response.status,
      headers: responseHeaders,
    })

    if (response.body) {
      const reader = response.body.getReader()
      try {
        for (;;) {
          const next = await reader.read()
          if (next.done) break
          for (let offset = 0; offset < next.value.byteLength; offset += MAX_CHUNK_BYTES) {
            await sendBackpressured(channel, {
              type: "response-chunk",
              id: request.id,
              data: chunk(next.value.subarray(offset, offset + MAX_CHUNK_BYTES)),
            })
          }
        }
      } catch (error) {
        if (!request.abort.signal.aborted) {
          send(channel, {
            type: "response-error",
            id: request.id,
            message: error instanceof Error ? error.message : String(error),
          })
        }
        pending.delete(request.id)
        return
      }
    }

    await sendBackpressured(channel, { type: "response-end", id: request.id })
    pending.delete(request.id)
  }

  const startRequest = (channel: RTCDataChannel, message: Extract<Incoming, { type: "request-start" }>) => {
    if (pending.has(message.id)) {
      send(channel, { type: "response-error", id: message.id, message: "A request with that id is already open." })
      return
    }
    if (!message.path.startsWith("/")) {
      send(channel, { type: "response-error", id: message.id, message: "The request path must be origin-relative." })
      return
    }
    pending.set(message.id, {
      id: message.id,
      method: message.method,
      path: message.path,
      query: message.query ?? "",
      headers: message.headers ?? {},
      chunks: [],
      size: 0,
      abort: new AbortController(),
    })
  }

  const addChunk = (channel: RTCDataChannel, message: Extract<Incoming, { type: "request-chunk" }>) => {
    const request = pending.get(message.id)
    if (!request) return
    const value = Buffer.from(message.data, "base64")
    request.size += value.byteLength
    if (request.size > MAX_BODY_BYTES) {
      request.abort.abort()
      finish(channel, request.id, { type: "response-error", id: request.id, message: "The request body is too large." })
      return
    }
    request.chunks.push(value)
  }

  const endRequest = (channel: RTCDataChannel, message: Extract<Incoming, { type: "request-end" }>) => {
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(request.id)
    const body = request.chunks.length === 0 ? new Uint8Array() : Buffer.concat(request.chunks)
    void forward(channel, { ...request, body })
  }

  const abortRequest = (id: string) => {
    const request = pending.get(id)
    if (!request) return
    request.abort.abort()
    pending.delete(id)
  }

  const openSocket = (channel: RTCDataChannel, message: Extract<Incoming, { type: "ws-open" }>) => {
    if (!message.path.startsWith("/")) {
      send(channel, { type: "ws-error", id: message.id, message: "The socket path must be origin-relative." })
      return
    }
    const target = new URL(`${message.path}${message.query ?? ""}`, options.server.url)
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:"
    const socket = new WebSocket(target)
    socket.binaryType = "arraybuffer"
    sockets.set(message.id, { socket, channel })
    socket.onopen = () => send(channel, { type: "ws-open", id: message.id })
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        send(channel, { type: "ws-message", id: message.id, data: event.data, binary: false })
        return
      }
      if (event.data instanceof ArrayBuffer) {
        send(channel, {
          type: "ws-message",
          id: message.id,
          data: Buffer.from(event.data).toString("base64"),
          binary: true,
        })
        return
      }
      if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((value) =>
          send(channel, {
            type: "ws-message",
            id: message.id,
            data: Buffer.from(value).toString("base64"),
            binary: true,
          }),
        )
      }
    }
    socket.onclose = (event) => {
      sockets.delete(message.id)
      send(channel, { type: "ws-close", id: message.id, code: event.code, reason: event.reason })
    }
    socket.onerror = () => {
      sockets.delete(message.id)
      send(channel, { type: "ws-error", id: message.id, message: "The terminal socket failed." })
    }
  }

  const writeSocket = (message: Extract<Incoming, { type: "ws-send" }>) => {
    const entry = sockets.get(message.id)
    if (!entry) return
    entry.socket.send(message.binary === true ? Buffer.from(message.data, "base64") : message.data)
  }

  const closeSocket = (message: Extract<Incoming, { type: "ws-close" }>) => {
    const entry = sockets.get(message.id)
    if (!entry) return
    sockets.delete(message.id)
    entry.socket.close(message.code ?? 1000, message.reason ?? "")
  }

  const attach = (channel: RTCDataChannel) => {
    channels.add(channel)
    options.log?.("phone data channel attached")
    channel.onMessage.subscribe((data) => {
      let message: Incoming
      try {
        message = JSON.parse(typeof data === "string" ? data : data.toString("utf8")) as Incoming
      } catch {
        return
      }
      if (message.type === "request-start") {
        startRequest(channel, message)
        return
      }
      if (message.type === "request-chunk") {
        addChunk(channel, message)
        return
      }
      if (message.type === "request-end") {
        endRequest(channel, message)
        return
      }
      if (message.type === "abort") {
        abortRequest(message.id)
        return
      }
      if (message.type === "ws-open") {
        openSocket(channel, message)
        return
      }
      if (message.type === "ws-send") {
        writeSocket(message)
        return
      }
      if (message.type === "ws-close") {
        closeSocket(message)
        return
      }
      if (message.type === "ping") send(channel, { type: "pong" })
    })
    channel.stateChange.subscribe((state) => {
      if (state !== "closed") return
      channels.delete(channel)
      for (const [id, request] of pending) {
        if (request.abort.signal.aborted) continue
        request.abort.abort()
        pending.delete(id)
      }
      for (const [id, entry] of sockets) {
        if (entry.channel !== channel) continue
        entry.socket.close()
        sockets.delete(id)
      }
    })
  }

  const pollRelayAnswer = async (
    pc: RTCPeerConnection,
    base: string,
    id: string,
    expiresAt: number,
    signal: AbortSignal,
  ) => {
    const closePending = () => {
      peers.delete(pc)
      void pc.close().catch(() => undefined)
      if (relayActive?.pc === pc) relayActive = undefined
    }
    while (!signal.aborted && Date.now() < expiresAt) {
      try {
        const response = await relayFetch(`${base}/v1/pair/${encodeURIComponent(id)}/answer`, {
          signal: AbortSignal.timeout(RELAY_REQUEST_TIMEOUT_MS),
        })
        if (response.status === 202) {
          await delay(RELAY_POLL_INTERVAL_MS)
          continue
        }
        if (!response.ok) {
          options.log?.("phone relay answer poll stopped", { status: response.status })
          closePending()
          return
        }
        const body = (await response.json()) as { answer?: { type?: unknown; sdp?: unknown } }
        if (body.answer?.type !== "answer" || typeof body.answer.sdp !== "string") {
          options.log?.("phone relay returned an invalid answer")
          closePending()
          return
        }
        await pc.setRemoteDescription({ type: "answer", sdp: body.answer.sdp })
        if (relayActive?.pc === pc) relayActive.connected = true
        options.log?.("phone relay answer received", { id })
        return
      } catch (error) {
        if (signal.aborted) return
        options.log?.("phone relay answer poll failed", {
          error: error instanceof Error ? error.message : String(error),
        })
        await delay(RELAY_POLL_INTERVAL_MS)
      }
    }
    if (signal.aborted) return
    options.log?.("phone relay pairing expired", { id })
    closePending()
  }

  // Relay mode publishes an offer and waits for the phone's answer. The LAN
  // signaling server stays up: if the production relay is missing, refusing,
  // or slow, pairing() falls back to the QR path that already worked.
  const createOfferPeer = async (label: string) => {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const abort = new AbortController()
    const channel = pc.createDataChannel("omnia", { ordered: true })
    attach(channel)
    peers.add(pc)
    pc.connectionStateChange.subscribe((state) => {
      if (state !== "failed" && state !== "closed") return
      peers.delete(pc)
      void pc.close().catch(() => undefined)
      if (relayActive?.pc === pc) relayActive = undefined
      if (productionActive?.pc === pc) productionActive = undefined
    })
    await pc.setLocalDescription(await pc.createOffer())
    await waitForIce(pc)
    const local = pc.localDescription
    if (!local) throw new Error(`The ${label} offer has no local description.`)
    return { pc, abort, sdp: local.sdp }
  }

  const startRelayPairing = async (): Promise<WebRtcPairing | undefined> => {
    const base = relayBase()
    if (base === undefined) return undefined
    stopRelay()
    let peer: Awaited<ReturnType<typeof createOfferPeer>> | undefined
    try {
      peer = await createOfferPeer("relay")
      const response = await relayFetch(`${base}/v1/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ offer: { type: "offer", sdp: peer.sdp }, name: "Omnia Desktop" }),
        signal: AbortSignal.timeout(RELAY_REQUEST_TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`The pairing relay answered ${response.status}.`)
      const body = (await response.json()) as { id?: unknown; url?: unknown; expiresAt?: unknown }
      if (typeof body.id !== "string" || body.id.length === 0) {
        throw new Error("The pairing relay returned no id.")
      }
      const serverLink = typeof body.url === "string" ? body.url : undefined
      // Prefer the relay origin this desktop actually called. A reverse proxy
      // that forwards a loopback Host must not put an unreachable URL in the QR.
      const link =
        serverLink !== undefined && serverLink.startsWith(`${base}/pair/`)
          ? serverLink
          : `${base}/pair/${encodeURIComponent(body.id)}`
      const expiresAt = typeof body.expiresAt === "number" ? body.expiresAt : Date.now() + RELAY_TTL_MS
      relayActive = { pc: peer.pc, abort: peer.abort, connected: false }
      void pollRelayAnswer(peer.pc, base, body.id, expiresAt, peer.abort.signal)
      options.log?.("phone relay pairing ready", { id: body.id, expiresAt })
      return { url, token, link, qr: await renderQr(link), mode: "relay", expiresAt }
    } catch (error) {
      options.log?.("phone relay unavailable; using LAN signaling", {
        error: error instanceof Error ? error.message : String(error),
      })
      relayActive = undefined
      peer?.abort.abort()
      if (peer) {
        peers.delete(peer.pc)
        await peer.pc.close().catch(() => undefined)
      }
      return undefined
    }
  }

  const answer = async (
    request: SignalRequest,
    onPeer?: (pc: RTCPeerConnection) => void,
  ): Promise<{ sdp: string; type: "answer" }> => {
    if (typeof request.sdp !== "string" || request.sdp.length === 0) throw new Error("The offer has no SDP.")
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    peers.add(pc)
    onPeer?.(pc)
    const close = () => {
      peers.delete(pc)
      void pc.close().catch(() => undefined)
    }
    pc.connectionStateChange.subscribe((state) => {
      if (state === "failed" || state === "closed") close()
    })
    pc.onDataChannel.subscribe((channel) => {
      attach(channel)
      void waitForChannel(channel).catch((error) => {
        options.log?.("phone data channel failed", { error: String(error) })
        close()
      })
    })
    await pc.setRemoteDescription({ type: "offer", sdp: request.sdp })
    const description = await pc.createAnswer()
    await pc.setLocalDescription(description)
    await waitForIce(pc)
    const local = pc.localDescription
    if (!local) throw new Error("The answer has no local description.")
    return { sdp: local.sdp, type: "answer" }
  }

  const http = createServer((request, response) => {
    if (request.method === "OPTIONS") {
      json(response, 204, {})
      return
    }
    if (request.method === "GET" && request.url === "/health") {
      json(response, 200, { ok: true, name: "omnia" })
      return
    }
    if (request.method === "POST" && request.url === "/offer") {
      void readJson(request)
        .then(async (body) => {
          if (typeof body !== "object" || body === null) throw new Error("The signaling body must be an object.")
          const signal = body as SignalRequest
          if (!tokenMatches(token, signal.token)) throw new Error("The pairing token is wrong.")
          if (signal.type !== "offer") throw new Error("The signaling body must be an offer.")
          return answer(signal)
        })
        .then((value) => json(response, 200, value))
        .catch((error: unknown) => {
          if (response.headersSent) return
          json(response, 400, { error: error instanceof Error ? error.message : String(error) })
        })
      return
    }
    json(response, 404, { error: "Not found." })
  })

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject)
    http.listen(0, "0.0.0.0", () => {
      http.off("error", reject)
      const address = http.address()
      if (address === null || typeof address === "string") {
        reject(new Error("The phone signaling server did not bind."))
        return
      }
      port = address.port
      resolve()
    })
  })
  server = http

  const url = `http://${lanAddress() ?? "127.0.0.1"}:${port}`
  const lanLink = pairLink(url, token)
  let qr: string | undefined

  // Every address a phone can reach this host on. Loopback is the desktop
  // itself; LAN covers the same network; each tailnet address rides the
  // existing 0.0.0.0 bind over Tailscale with no code of its own. Public
  // origins pair through the relay link instead: the signaling port is
  // dynamic, so a direct link at the public origin would 404.
  const directAddresses = (): WebRtcPairingAddress[] => {
    const entries: WebRtcPairingAddress[] = [
      { kind: "loopback", url: `http://127.0.0.1:${port}`, link: pairLink(`http://127.0.0.1:${port}`, token) },
    ]
    const lan = lanAddress()
    if (lan !== undefined) {
      entries.push({ kind: "lan", url: `http://${lan}:${port}`, link: pairLink(`http://${lan}:${port}`, token) })
    }
    for (const ip of tailscaleAddresses()) {
      entries.push({ kind: "tailscale", url: `http://${ip}:${port}`, link: pairLink(`http://${ip}:${port}`, token) })
    }
    return entries
  }

  const closeProductionPeer = () => {
    const active = productionActive
    if (active?.pc !== undefined) {
      peers.delete(active.pc)
      void active.pc.close().catch(() => undefined)
    }
    if (active?.code !== undefined) void production?.cancelCode(active.code).catch(() => undefined)
    productionActive = undefined
  }

  const isLinkOffer = (value: unknown, linkId: string): value is { kind: "offer"; sdp: string; linkId: string } => {
    if (typeof value !== "object" || value === null) return false
    const record = value as Record<string, unknown>
    return (
      record.kind === "offer" &&
      typeof record.sdp === "string" &&
      record.sdp.startsWith("v=0") &&
      record.linkId === linkId
    )
  }

  const awaitProductionPhone = async (abort: AbortSignal, expiresAt: number, linkId: string) => {
    const marker = `omnia-mobile:${linkId}`
    let phone: { id: string } | undefined
    while (!abort.aborted && Date.now() < expiresAt) {
      try {
        const computers = await production!.listComputers()
        phone = computers.find((computer) => computer.name === marker)
        if (phone !== undefined) break
      } catch (error) {
        options.log?.("phone production computer list failed", {
          error: error instanceof Error ? error.message : String(error),
        })
      }
      await delay(PRODUCTION_POLL_INTERVAL_MS)
    }
    if (abort.aborted) return
    if (phone === undefined) {
      options.log?.("phone production pairing expired", { linkId })
      closeProductionPeer()
      return
    }
    try {
      // The phone cannot call the desktop's signal route, so the desktop asks
      // the phone's signed runtime for its offer. The answer then goes back
      // through the same queue; the data channel is created by the phone and
      // attached by the existing answer path.
      const offer = await production!.signal(phone.id, { kind: "request-offer", linkId }, PRODUCTION_SIGNAL_TIMEOUT_MS)
      if (abort.aborted) return
      if (!isLinkOffer(offer, linkId)) {
        options.log?.("phone production returned an invalid offer", { linkId })
        closeProductionPeer()
        return
      }
      const value = await answer({ sdp: offer.sdp }, (pc) => {
        if (productionActive?.linkId === linkId) productionActive.pc = pc
      })
      await production!.signal(phone.id, { kind: "answer", sdp: value.sdp, linkId }, PRODUCTION_ANSWER_TIMEOUT_MS)
      if (productionActive?.linkId === linkId) productionActive.connected = true
      options.log?.("phone production answer sent", { linkId })
    } catch (error) {
      if (abort.aborted) return
      options.log?.("phone production signal failed", {
        linkId,
        error: error instanceof Error ? error.message : String(error),
      })
      closeProductionPeer()
    }
  }

  // Production pairing claims a control-plane code on the phone, then uses the
  // phone's signed remote runtime as the signal channel. The desktop keeps the
  // answer peer in memory; only the SDP bodies cross the control plane.
  const startProductionPairing = async (): Promise<WebRtcPairing | undefined> => {
    if (production === undefined) return undefined
    stopProduction()
    stopRelay()
    try {
      const registration = await production.ensureRegistered()
      if (registration === undefined) return undefined
      const code = await production.createCode("Omnia Mobile")
      const linkId = randomBytes(16).toString("base64url")
      const base = code.serverUrl.replace(/\/+$/, "")
      const link = `${base}/pair/${encodeURIComponent(code.code)}?link=${encodeURIComponent(linkId)}`
      const abort = new AbortController()
      productionActive = { abort, linkId, code: code.code, connected: false }
      void awaitProductionPhone(abort.signal, code.expiresAt, linkId)
      options.log?.("phone production pairing ready", { linkId, expiresAt: code.expiresAt })
      return {
        url,
        token,
        link,
        qr: await renderQr(link),
        mode: "production",
        expiresAt: code.expiresAt,
        fallback: { link: lanLink, qr: await renderQr(lanLink) },
      }
    } catch (error) {
      options.log?.("phone production unavailable; using LAN signaling", {
        error: error instanceof Error ? error.message : String(error),
      })
      closeProductionPeer()
      return undefined
    }
  }

  // The desktop's own remote agent calls this when a link signal arrives. It
  // answers a phone offer through the same path the production handshake uses.
  const signal = async (params: unknown): Promise<unknown> => {
    if (typeof params !== "object" || params === null) throw new Error("The link signal must be an object.")
    const record = params as Record<string, unknown>
    if (record.kind === "probe") return { ok: true, kind: "probe" }
    if (record.kind !== "offer") throw new Error("The link signal must be an offer.")
    if (typeof record.sdp !== "string" || record.sdp.length === 0) throw new Error("The link offer has no SDP.")
    const active = productionActive
    if (active === undefined || active.connected) throw new Error("No phone pairing is waiting for this link.")
    if (record.linkId !== active.linkId) throw new Error("The link signal does not match this pairing.")
    const value = await answer({ sdp: record.sdp }, (pc) => {
      if (productionActive?.linkId === active.linkId) productionActive.pc = pc
    })
    return { kind: "answer", sdp: value.sdp, linkId: active.linkId }
  }

  options.log?.("phone signaling ready", {
    url,
    port,
    relay: relayBase(),
    tailscale: tailscaleAddresses(),
    publicUrl: options.publicUrl,
    production: production !== undefined,
  })

  return {
    pairing: async () => {
      const claimed = await startProductionPairing()
      if (claimed !== undefined) {
        const pairing: WebRtcPairing = { ...claimed, addresses: directAddresses() }
        options.log?.("phone pairing addresses", {
          mode: pairing.mode,
          addresses: pairing.addresses?.map((address) => `${address.kind}=${address.url}`),
        })
        return pairing
      }
      const relay = await startRelayPairing()
      if (relay !== undefined) {
        const base = relayBase()
        const pairing: WebRtcPairing = {
          ...relay,
          addresses: [
            ...directAddresses(),
            ...(base === undefined ? [] : [{ kind: "public" as const, url: base, link: relay.link }]),
          ],
        }
        options.log?.("phone pairing addresses", {
          mode: pairing.mode,
          addresses: pairing.addresses?.map((address) => `${address.kind}=${address.url}`),
        })
        return pairing
      }
      qr ??= await renderQr(lanLink)
      const pairing: WebRtcPairing = { url, token, link: lanLink, qr, mode: "lan", addresses: directAddresses() }
      options.log?.("phone pairing addresses", {
        mode: pairing.mode,
        addresses: pairing.addresses?.map((address) => `${address.kind}=${address.url}`),
      })
      return pairing
    },
    signal,
    close: async () => {
      stopProduction()
      stopRelay()
      for (const request of pending.values()) request.abort.abort()
      pending.clear()
      for (const entry of sockets.values()) entry.socket.close()
      sockets.clear()
      for (const channel of channels) channel.close()
      channels.clear()
      for (const peer of peers) await peer.close().catch(() => undefined)
      peers.clear()
      await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve())
      server = undefined
    },
  }
}
