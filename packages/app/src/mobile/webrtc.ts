// The phone is a renderer, not a server. This transport carries the app's
// ordinary HTTP and SSE traffic over a WebRTC data channel to the desktop,
// which is the only peer that owns a session. A pairing payload is either a
// LAN signaling URL plus a one-time token, or a public relay link whose
// 128-bit id stands in for the token.

export type LanPairing = {
  readonly kind: "lan"
  readonly url: string
  readonly token: string
}

export type RemotePairing = {
  readonly kind: "remote"
  readonly relay: string
  readonly id: string
  readonly link: string
}

/**
 * A production pairing code claimed through the public computer-pair endpoint.
 *
 * The code is single-use and short-lived. `linkId` is a second capability the
 * desktop creates with the code; the desktop only accepts the phone's answer
 * when it carries the same id, so a stray signal cannot take over the pairing.
 */
export type ClaimPairing = {
  readonly kind: "claim"
  readonly relay: string
  readonly code: string
  readonly linkId: string
  readonly link: string
}

export type Pairing = LanPairing | RemotePairing | ClaimPairing

export type PairingPayload = Pairing & { readonly version: 1 }

import { decodeSocketChunk, type SocketHost, type TunnelledWebSocket } from "./websocket"

export type WebRtcState = "connecting" | "connected" | "closed" | "failed"

const MAX_CHUNK_BYTES = 16 * 1024
const ICE_GATHER_TIMEOUT_MS = 4_000
const CONNECT_TIMEOUT_MS = 15_000
const CHANNEL_OPEN_TIMEOUT_MS = 20_000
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

// No cloud default: pairing is LAN or relay-per-QR only, so a deep link that
// names no relay is not a remote pairing. The empty default keeps every
// no-relay claim and remote link unparseable instead of pointing at a cloud.
export const DEFAULT_PAIR_RELAY = ""

const REMOTE_ID = /^[A-Za-z0-9_-]{16,64}$/
const LINK_ID = /^[A-Za-z0-9_-]{16,64}$/

export function parsePairingPayload(raw: string): Pairing | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return
  if (trimmed.startsWith("{")) {
    try {
      const value = JSON.parse(trimmed) as {
        kind?: unknown
        relay?: unknown
        code?: unknown
        linkId?: unknown
        url?: unknown
        token?: unknown
        link?: unknown
      }
      if (value.kind === "claim") {
        return claimFromParts(value.relay, value.code, value.linkId, value.link)
      }
      if (typeof value.link === "string") return parseRemoteLink(value.link)
      if (typeof value.url === "string" && typeof value.token === "string") {
        return { kind: "lan", url: value.url, token: value.token }
      }
    } catch {
      return
    }
    return
  }
  try {
    const url = new URL(trimmed)
    if (url.protocol === "omnia:") return parseOmniaLink(url)
    if (url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname))) {
      const remote = remoteFromPage(url)
      if (remote !== undefined) return remote
    }
    // Legacy pairing codes used `http://host:port/#CODE`. Accept them so a
    // phone can join a desktop that has not been updated yet.
    if (url.hash.length > 1) {
      const claim = claimFromHash(url)
      if (claim !== undefined) return claim
      return { kind: "lan", url: url.origin, token: decodeURIComponent(url.hash.slice(1)) }
    }
  } catch {
    return
  }
}

/** The link a phone should keep so it can reconnect later. */
export function pairingLink(pairing: Pairing): string {
  if (pairing.kind === "claim") return pairing.link
  if (pairing.kind === "remote") return pairing.link
  return `omnia://pair?v=1&url=${encodeURIComponent(pairing.url)}&token=${encodeURIComponent(pairing.token)}`
}

function parseRemoteLink(raw: string): RemotePairing | undefined {
  try {
    const url = new URL(raw)
    if (url.protocol === "omnia:") {
      const parsed = parseOmniaLink(url)
      return parsed?.kind === "remote" ? parsed : undefined
    }
    const parsed = remoteFromPage(url)
    return parsed?.kind === "remote" ? parsed : undefined
  } catch {
    return undefined
  }
}

function parseOmniaLink(url: URL): Pairing | undefined {
  const pathID = url.pathname.match(/^\/remote\/([A-Za-z0-9_-]{16,64})\/?$/)?.[1]
  if (url.host === "pair" && (url.pathname === "/remote" || pathID !== undefined)) {
    const id = pathID ?? url.searchParams.get("id")
    if (id === null || id === undefined || !REMOTE_ID.test(id)) return
    // No cloud default: a remote link without an explicit relay is not a
    // remote pairing. Relay-per-QR only.
    const relayParam = url.searchParams.get("relay")
    if (relayParam === null) return
    const relay = normalizeRelay(relayParam)
    if (relay === undefined) return
    return { kind: "remote", relay, id, link: `${relay}/pair/${id}` }
  }
  if (url.host === "pair" && url.pathname === "/claim") {
    return claimFromParts(
      url.searchParams.get("relay") ?? DEFAULT_PAIR_RELAY,
      url.searchParams.get("code"),
      url.searchParams.get("link"),
      url.searchParams.get("url"),
    )
  }
  const target = url.searchParams.get("url")
  const token = url.searchParams.get("token")
  if (target && token) return { kind: "lan", url: target, token }
  return
}

function remoteFromPage(url: URL): Pairing | undefined {
  if (url.pathname === "/pair/claim" || url.pathname === "/pair/claim/") {
    return claimFromParts(
      url.origin,
      url.searchParams.get("code"),
      url.searchParams.get("link"),
      url.searchParams.get("url"),
    )
  }
  const match = url.pathname.match(/^\/pair\/([^/]+)\/?$/)
  if (match === null) return
  const value = decodeURIComponent(match[1]!)
  const claim = claimFromParts(url.origin, value, url.searchParams.get("link"), undefined)
  if (claim !== undefined) return claim
  if (!REMOTE_ID.test(value)) return
  return { kind: "remote", relay: url.origin, id: value, link: `${url.origin}/pair/${value}` }
}

function claimFromHash(url: URL): ClaimPairing | undefined {
  const claim = claimFromParts(url.origin, url.hash.slice(1), url.searchParams.get("link"), undefined)
  if (claim !== undefined) return claim
  return undefined
}

function claimFromParts(
  relay: unknown,
  code: unknown,
  linkId: unknown,
  link: unknown,
): ClaimPairing | undefined {
  if (typeof relay !== "string" || typeof code !== "string") return undefined
  if (typeof linkId !== "string" || !LINK_ID.test(linkId)) return undefined
  const normalizedRelay = normalizeRelay(relay)
  if (normalizedRelay === undefined) return undefined
  const normalizedCode = normalizeClaimCode(code)
  if (normalizedCode === undefined) return undefined
  const canonical = `${normalizedRelay}/pair/${encodeURIComponent(normalizedCode)}?link=${encodeURIComponent(linkId)}`
  return {
    kind: "claim",
    relay: normalizedRelay,
    code: normalizedCode,
    linkId,
    link: typeof link === "string" && link.startsWith("omnia://") ? link : canonical,
  }
}

export function normalizeClaimCode(value: string): string | undefined {
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]/g, "")
  if (cleaned.length !== 8) return undefined
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`
}

function normalizeRelay(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol === "https:") return url.origin
    if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return url.origin
    return
  } catch {
    return
  }
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]"
}

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ICE_GATHER_TIMEOUT_MS)
    const done = () => {
      if (pc.iceGatheringState !== "complete") return
      clearTimeout(timer)
      pc.removeEventListener("icegatheringstatechange", done)
      resolve()
    }
    pc.addEventListener("icegatheringstatechange", done)
  })
}

function decodeChunk(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function encodeChunk(value: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < value.length; offset += 0x8000) {
    binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

type PendingRequest = {
  readonly controller: ReadableStreamDefaultController<Uint8Array>
  readonly stream: ReadableStream<Uint8Array>
  readonly started: (response: Response) => void
  readonly failed: (error: Error) => void
  readonly method: string
  closed: boolean
  responded: boolean
}

export class WebRtcTransport implements SocketHost {
  readonly fetch: typeof fetch
  private readonly pending = new Map<string, PendingRequest>()
  private readonly sockets = new Map<string, TunnelledWebSocket>()
  private readonly listeners = new Set<(state: WebRtcState) => void>()
  private stateValue: WebRtcState = "connecting"

  constructor(
    private readonly pc: RTCPeerConnection,
    private readonly channel: RTCDataChannel,
    private readonly origin: string,
  ) {
    this.fetch = ((input, init) => this.request(input, init)) as typeof fetch
    channel.addEventListener("message", (event) => this.receive(event.data))
    channel.addEventListener("close", () => {
      this.setState("closed")
      for (const request of this.pending.values()) {
        if (request.closed) continue
        request.closed = true
        const error = new Error("The phone connection closed.")
        if (request.responded) request.controller.error(error)
        else request.failed(error)
      }
      this.pending.clear()
      for (const socket of this.sockets.values()) socket.handleClose(1006, "The phone connection closed.")
      this.sockets.clear()
    })
    channel.addEventListener("error", () => this.setState("failed"))
  }

  get state(): WebRtcState {
    return this.stateValue
  }

  onState(listener: (state: WebRtcState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  close(): void {
    for (const request of this.pending.values()) {
      if (!request.closed) {
        request.closed = true
        const error = new Error("The phone connection closed.")
        if (request.responded) request.controller.error(error)
        else request.failed(error)
      }
    }
    this.pending.clear()
    for (const socket of this.sockets.values()) socket.handleClose(1006, "The phone connection closed.")
    this.sockets.clear()
    this.channel.close()
    this.pc.close()
    this.setState("closed")
  }

  private setState(state: WebRtcState) {
    if (this.stateValue === state) return
    this.stateValue = state
    for (const listener of this.listeners) listener(state)
  }

  openSocket(socket: TunnelledWebSocket, path: string, query: string): void {
    this.sockets.set(socket.id, socket)
    this.send({ type: "ws-open", id: socket.id, path, query })
  }

  sendSocket(id: string, data: string, binary: boolean): void {
    this.send({ type: "ws-send", id, data, binary })
  }

  closeSocket(id: string, code: number, reason: string): void {
    this.send({ type: "ws-close", id, code, reason })
    this.sockets.delete(id)
  }

  private send(value: unknown): void {
    if (this.channel.readyState !== "open") return
    this.channel.send(JSON.stringify(value))
  }

  private async sendBackpressured(value: unknown): Promise<void> {
    while (this.channel.readyState === "open" && this.channel.bufferedAmount > 1_000_000) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    this.send(value)
  }

  private receive(data: unknown): void {
    let message: {
      type?: unknown
      id?: unknown
      status?: unknown
      headers?: unknown
      data?: unknown
      message?: unknown
      binary?: unknown
      code?: unknown
      reason?: unknown
    }
    try {
      message = JSON.parse(typeof data === "string" ? data : "") as typeof message
    } catch {
      return
    }
    if (typeof message.id !== "string") return
    if (message.type === "ws-open") {
      this.sockets.get(message.id)?.handleOpen()
      return
    }
    if (message.type === "ws-message" && typeof message.data === "string") {
      const socket = this.sockets.get(message.id)
      if (!socket) return
      socket.handleMessage(message.binary === true ? decodeSocketChunk(message.data) : message.data)
      return
    }
    if (message.type === "ws-close") {
      const socket = this.sockets.get(message.id)
      this.sockets.delete(message.id)
      socket?.handleClose(typeof message.code === "number" ? message.code : 1000, typeof message.reason === "string" ? message.reason : "")
      return
    }
    if (message.type === "ws-error") {
      const socket = this.sockets.get(message.id)
      this.sockets.delete(message.id)
      socket?.handleError(typeof message.message === "string" ? message.message : "The terminal socket failed.")
      return
    }
    const request = this.pending.get(message.id)
    if (!request) return
    if (message.type === "response-start") {
      const status = typeof message.status === "number" ? message.status : 500
      const headers = new Headers(
        typeof message.headers === "object" && message.headers !== null
          ? Object.entries(message.headers as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            )
          : undefined,
      )
      headers.delete("content-length")
      headers.delete("transfer-encoding")
      headers.delete("connection")
      const noBody = request.method === "HEAD" || status === 204 || status === 205 || status === 304
      request.responded = true
      request.started(new Response(noBody ? null : request.stream, { status, headers }))
      return
    }
    if (message.type === "response-chunk" && typeof message.data === "string") {
      if (request.closed) return
      request.controller.enqueue(decodeChunk(message.data))
      return
    }
    if (message.type === "response-end") {
      if (!request.closed) {
        request.closed = true
        request.controller.close()
      }
      this.pending.delete(message.id)
      return
    }
    if (message.type === "response-error") {
      const error = new Error(typeof message.message === "string" ? message.message : "The phone request failed.")
      if (!request.closed) {
        request.closed = true
        if (request.responded) request.controller.error(error)
        else request.failed(error)
      }
      this.pending.delete(message.id)
    }
  }

  private async request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== this.origin) return globalThis.fetch(request)
    if (this.channel.readyState !== "open") throw new Error("The phone is not connected to the desktop.")

    const id = crypto.randomUUID()
    const body = new Uint8Array(await request.arrayBuffer())
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value
      },
    })
    const response = Promise.withResolvers<Response>()
    const pending: PendingRequest = {
      controller,
      stream,
      started: response.resolve,
      failed: response.reject,
      method: request.method,
      closed: false,
      responded: false,
    }
    this.pending.set(id, pending)

    const headers: Record<string, string> = {}
    request.headers.forEach((value, name) => {
      if (
        name === "host" ||
        name === "content-length" ||
        name === "connection" ||
        name === "accept-encoding" ||
        name === "authorization" ||
        name === "cookie" ||
        name === "origin" ||
        name === "referer"
      )
        return
      headers[name] = value
    })

    const abort = () => {
      this.send({ type: "abort", id })
      if (!pending.closed) {
        pending.closed = true
        const error = new DOMException("The request was aborted.", "AbortError")
        if (pending.responded) pending.controller.error(error)
        else pending.failed(error)
      }
      this.pending.delete(id)
    }
    request.signal.addEventListener("abort", abort, { once: true })

    this.send({
      type: "request-start",
      id,
      method: request.method,
      path: url.pathname,
      query: url.search,
      headers,
      length: body.byteLength,
    })
    for (let offset = 0; offset < body.byteLength; offset += MAX_CHUNK_BYTES) {
      await this.sendBackpressured({
        type: "request-chunk",
        id,
        data: encodeChunk(body.subarray(offset, offset + MAX_CHUNK_BYTES)),
      })
    }
    this.send({ type: "request-end", id })

    const value = await response.promise
    request.signal.removeEventListener("abort", abort)
    if (!value.body) this.pending.delete(id)
    return value
  }

  static async connect(
    pairing: Pairing,
    origin = "",
    onState?: (state: WebRtcState) => void,
  ): Promise<WebRtcTransport> {
    if (pairing.kind === "claim") {
      throw new Error("This pairing code must be claimed by Omnia Mobile.")
    }
    if (pairing.kind === "remote") return connectRemotePairing(pairing, origin, onState)
    return connectLan(pairing, origin, onState)
  }
}

/**
 * Joins a desktop that published its offer through a relay. The link
 * is `https://<relay>/pair/<id>` or `omnia://pair/remote?id=<id>&relay=<relay>`;
 * the id is the only credential and the relay forgets it after five minutes.
 * There is no default relay: a remote link always names its own.
 */
export async function connectRemote(
  link: string,
  origin = "",
  onState?: (state: WebRtcState) => void,
): Promise<WebRtcTransport> {
  const pairing = parsePairingPayload(link)
  if (pairing === undefined || pairing.kind !== "remote") {
    throw new Error("That is not an Omnia remote pairing link.")
  }
  return connectRemotePairing(pairing, origin, onState)
}

async function connectLan(
  pairing: LanPairing,
  origin: string,
  onState?: (state: WebRtcState) => void,
): Promise<WebRtcTransport> {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
  const channel = pc.createDataChannel("omnia", { ordered: true })
  const opened = channelOpened(pc, channel)

  try {
    await pc.setLocalDescription(await pc.createOffer())
    await waitForIce(pc)
    const local = pc.localDescription
    if (!local) throw new Error("The offer has no local description.")

    const response = await fetch(`${pairing.url.replace(/\/+$/, "")}/offer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: pairing.token, type: "offer", sdp: local.sdp }),
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw new Error(error instanceof Error ? error.message : String(error))
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => "")
      throw new Error(detail || `The desktop rejected the pairing (${response.status}).`)
    }
    const answer = (await response.json()) as { sdp?: unknown; type?: unknown }
    if (typeof answer.sdp !== "string" || answer.type !== "answer") {
      throw new Error("The desktop returned an invalid answer.")
    }
    await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp })
    await opened
  } catch (error) {
    pc.close()
    throw error
  }

  console.info("[omnia] phone WebRTC channel open")
  const transport = new WebRtcTransport(pc, channel, origin)
  onState?.(transport.state)
  return transport
}

async function connectRemotePairing(
  pairing: RemotePairing,
  origin: string,
  onState?: (state: WebRtcState) => void,
): Promise<WebRtcTransport> {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
  // The desktop is the offerer in relay mode, so it creates the data channel
  // and the phone receives it through the datachannel event.
  const incoming = Promise.withResolvers<RTCDataChannel>()
  incoming.promise.catch(() => undefined)
  const incomingTimer = setTimeout(
    () => incoming.reject(new Error("The desktop did not open the data channel in time.")),
    CHANNEL_OPEN_TIMEOUT_MS,
  )
  pc.addEventListener(
    "datachannel",
    (event) => {
      clearTimeout(incomingTimer)
      incoming.resolve(event.channel)
    },
    { once: true },
  )
  pc.addEventListener("connectionstatechange", () => {
    if (pc.connectionState !== "failed") return
    clearTimeout(incomingTimer)
    incoming.reject(new Error("The WebRTC connection failed."))
  })

  try {
    const offerResponse = await relayFetch(`${pairing.relay}/v1/pair/${encodeURIComponent(pairing.id)}`, {
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    })
    relayFailure(offerResponse)
    const body = (await offerResponse.json()) as { offer?: { type?: unknown; sdp?: unknown } }
    if (body.offer?.type !== "offer" || typeof body.offer.sdp !== "string") {
      throw new Error("The pairing relay returned an invalid offer.")
    }

    await pc.setRemoteDescription({ type: "offer", sdp: body.offer.sdp })
    await pc.setLocalDescription(await pc.createAnswer())
    await waitForIce(pc)
    const local = pc.localDescription
    if (!local) throw new Error("The answer has no local description.")

    const answerResponse = await relayFetch(`${pairing.relay}/v1/pair/${encodeURIComponent(pairing.id)}/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer: { type: "answer", sdp: local.sdp } }),
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    })
    relayFailure(answerResponse)

    const channel = await incoming.promise
    await channelOpened(pc, channel)
    console.info("[omnia] phone WebRTC channel open")
    const transport = new WebRtcTransport(pc, channel, origin)
    onState?.(transport.state)
    return transport
  } catch (error) {
    clearTimeout(incomingTimer)
    pc.close()
    throw error
  }
}

function channelOpened(pc: RTCPeerConnection, channel: RTCDataChannel): Promise<void> {
  const opened = Promise.withResolvers<void>()
  opened.promise.catch(() => undefined)
  if (channel.readyState === "open") {
    opened.resolve()
    return opened.promise
  }
  const timer = setTimeout(
    () => opened.reject(new Error("The desktop did not open the data channel in time.")),
    CHANNEL_OPEN_TIMEOUT_MS,
  )
  const settle = () => clearTimeout(timer)
  channel.addEventListener(
    "open",
    () => {
      settle()
      opened.resolve()
    },
    { once: true },
  )
  channel.addEventListener(
    "error",
    () => {
      settle()
      opened.reject(new Error("The phone data channel failed."))
    },
    { once: true },
  )
  pc.addEventListener("connectionstatechange", () => {
    if (pc.connectionState !== "failed") return
    settle()
    opened.reject(new Error("The WebRTC connection failed."))
  })
  return opened.promise
}

function relayFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init).catch((error: unknown) => {
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
      throw new Error("The pairing relay did not answer in time. Try again.")
    }
    throw new Error("Could not reach the pairing relay. Check your connection and try again.")
  })
}

function relayFailure(response: Response): void {
  if (response.status === 404) {
    throw new Error("This pairing link is no longer available. Ask the desktop to show a new QR code.")
  }
  if (response.status === 410) {
    throw new Error("This pairing link expired. Ask the desktop to show a new QR code.")
  }
  if (response.status === 409) {
    throw new Error("This pairing link was already used. Ask the desktop to show a new QR code.")
  }
  if (response.status === 429) {
    throw new Error("Too many pairing attempts. Wait a moment and try again.")
  }
  if (!response.ok) {
    throw new Error(`The pairing relay rejected the request (${response.status}).`)
  }
}
