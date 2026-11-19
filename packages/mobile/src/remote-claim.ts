import { Capacitor, CapacitorHttp } from "@capacitor/core"
import { WebRtcTransport, type ClaimPairing, type WebRtcState } from "./transport"
import {
  createSigningIdentity,
  exportPrivateKeyJwk,
  importPrivateKeyJwk,
  nextTimestamp,
  remoteRequestPath,
  signedHeaders,
} from "./remote-signing"

// Production phone pairing uses the public computer-pair claim endpoint, then
// the claimed computer's signed remote command queue as the SDP exchange. The
// phone creates the WebRTC offer and data channel; the desktop answers through
// the existing WebRTC host path. No application traffic crosses the control
// plane.
//
// The native Capacitor HTTP plugin is used on a phone because the WebView's
// origin is not in the server's CORS allowlist. The same requests from a web
// browser would be rejected by CORS; native HTTP sends no Origin header.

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
const MOBILE_USER_AGENT = "Omnia-Mobile/0.1.0"
const POLL_WAIT_MS = 5_000
const POLL_READ_TIMEOUT_MS = 10_000
const CLAIM_TIMEOUT_MS = 15_000
const OFFER_TIMEOUT_MS = 90_000
const ICE_GATHER_TIMEOUT_MS = 4_000
const CHANNEL_OPEN_TIMEOUT_MS = 20_000

export interface ClaimHttpResponse {
  readonly status: number
  readonly data: unknown
}

export interface ClaimHttp {
  get(url: string, headers: Record<string, string>, timeoutMs?: number): Promise<ClaimHttpResponse>
  post(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs?: number,
  ): Promise<ClaimHttpResponse>
}

interface ClaimedComputer {
  readonly computerId: string
  readonly token: string
  readonly label?: string
}

interface Command {
  readonly id: string
  readonly method: string
  readonly params?: unknown
}

interface ClaimSession extends ClaimedComputer {
  readonly privateKey: CryptoKey
  readonly relay: string
  timestamp: number
}

interface OfferPeer {
  readonly pc: RTCPeerConnection
  readonly channel: Promise<RTCDataChannel>
}

type LinkSignal =
  | { readonly kind: "request-offer" }
  | { readonly kind: "offer"; readonly sdp: string }
  | { readonly kind: "answer"; readonly sdp: string }

export async function connectClaimPairing(
  pairing: ClaimPairing,
  origin: string,
  onState?: (state: WebRtcState) => void,
  http: ClaimHttp = defaultClaimHttp(),
): Promise<WebRtcTransport> {
  const connection = await connectClaimPairingWithCredential(pairing, origin, onState, http)
  return connection.transport
}

export interface StoredClaimCredential {
  readonly computerId: string
  readonly token: string
  readonly relay: string
  readonly linkId: string
  readonly privateKeyJwk: JsonWebKey
  readonly publicKeyJwk?: JsonWebKey
  readonly label?: string
}

export interface ClaimCredential {
  readonly transport: WebRtcTransport
  readonly credential: StoredClaimCredential
}

/**
 * Claims a one-time code and returns the transport plus the durable desktop
 * credential the caller persists (separately from the code) for one-and-done
 * reconnects. The credential holds computerId/token plus the exported Ed25519
 * private key; the code itself is never stored.
 */
export async function connectClaimPairingWithCredential(
  pairing: ClaimPairing,
  origin: string,
  onState?: (state: WebRtcState) => void,
  http: ClaimHttp = defaultClaimHttp(),
): Promise<ClaimCredential> {
  const identity = await createSigningIdentity()
  const claimed = await claimCode(pairing, identity.publicKey, http)
  const privateKeyJwk = await exportPrivateKeyJwk(identity.privateKey)
  const session: ClaimSession = {
    ...claimed,
    privateKey: identity.privateKey,
    relay: pairing.relay,
    timestamp: 0,
  }
  const peer = await negotiate(session, pairing.linkId, http)
  try {
    const channel = await peer.channel
    await channelOpened(peer.pc, channel)
    console.info("[omnia] phone WebRTC channel open")
    const transport = new WebRtcTransport(peer.pc, channel, origin)
    transport.onState((state) => onState?.(state))
    onState?.(transport.state)
    return {
      transport,
      credential: {
        computerId: claimed.computerId,
        token: claimed.token,
        relay: pairing.relay,
        linkId: pairing.linkId,
        privateKeyJwk,
        publicKeyJwk: identity.publicKey,
        ...(claimed.label === undefined ? {} : { label: claimed.label }),
      },
    }
  } catch (error) {
    peer.pc.close()
    throw error
  }
}

/**
 * Reconnects from a stored desktop credential without spending a new claim
 * code. Goes straight to the signed command poll plus offer/answer using the
 * stored computerId/token/keys. Throws a permanent error (401/403/404) when
 * the desktop no longer accepts the credential so the caller drops it and
 * falls back to setup instead of looping.
 */
export async function connectStoredClaim(
  credential: StoredClaimCredential,
  origin: string,
  onState?: (state: WebRtcState) => void,
  http: ClaimHttp = defaultClaimHttp(),
): Promise<WebRtcTransport> {
  if (!credential.computerId || !credential.token || !credential.relay || !credential.linkId) {
    throw new Error("The saved desktop connection is incomplete. Pair the phone again. (401)")
  }
  if (typeof credential.privateKeyJwk !== "object" || credential.privateKeyJwk === null) {
    throw new Error("The saved desktop key is missing. Pair the phone again. (401)")
  }
  let privateKey: CryptoKey
  try {
    privateKey = await importPrivateKeyJwk(credential.privateKeyJwk)
  } catch {
    throw new Error("The saved desktop key could not be restored. Pair the phone again. (401)")
  }
  const session: ClaimSession = {
    computerId: credential.computerId,
    token: credential.token,
    privateKey,
    relay: credential.relay,
    timestamp: 0,
  }
  const peer = await negotiate(session, credential.linkId, http)
  try {
    const channel = await peer.channel
    await channelOpened(peer.pc, channel)
    console.info("[omnia] phone WebRTC channel open")
    const transport = new WebRtcTransport(peer.pc, channel, origin)
    transport.onState((state) => onState?.(state))
    onState?.(transport.state)
    return transport
  } catch (error) {
    peer.pc.close()
    throw error
  }
}

async function claimCode(
  pairing: ClaimPairing,
  publicKey: JsonWebKey,
  http: ClaimHttp,
): Promise<ClaimedComputer> {
  const response = await http.post(
    `${pairing.relay}/v1/computers/pair/claim`,
    { "content-type": "application/json" },
    JSON.stringify({
      code: pairing.code,
      name: `omnia-mobile:${pairing.linkId}`,
      platform: Capacitor.getPlatform(),
      publicKey,
    }),
    CLAIM_TIMEOUT_MS,
  )
  const body = record(response.data)
  if (response.status === 410) {
    throw new Error("This pairing code expired. Ask the desktop to show a new code.")
  }
  if (response.status === 404) {
    throw new Error("This pairing code is not valid or was already used. Ask the desktop to show a new code.")
  }
  if (response.status === 429) {
    throw new Error("Too many pairing attempts. Wait a moment and try again.")
  }
  if (
    response.status !== 200 ||
    body?.ok !== true ||
    typeof body.computerId !== "string" ||
    typeof body.token !== "string"
  ) {
    throw new Error(
      typeof body?.error === "string" ? body.error : `The pairing service rejected the code (${response.status}).`,
    )
  }
  const label = typeof body.label === "string" && body.label.length > 0 ? body.label : undefined
  if (label === undefined && typeof body.name === "string" && body.name.length > 0) {
    return { computerId: body.computerId, token: body.token, label: body.name }
  }
  return label === undefined
    ? { computerId: body.computerId, token: body.token }
    : { computerId: body.computerId, token: body.token, label }
}

async function negotiate(session: ClaimSession, linkId: string, http: ClaimHttp): Promise<OfferPeer> {
  const deadline = Date.now() + OFFER_TIMEOUT_MS
  let peer: { pc: RTCPeerConnection; channel: Promise<RTCDataChannel> } | undefined
  while (Date.now() < deadline) {
    const command = await nextCommand(session, http)
    if (command === undefined) continue
    const signal = signalFromCommand(command, linkId)
    if (signal === undefined) {
      await reportCommand(session, command, emptyCommandResult(command), http).catch(() => undefined)
      continue
    }
    if (signal.kind === "request-offer") {
      if (peer !== undefined) {
        await reportCommand(session, command, errorResult(command, "The offer was already created."), http)
        continue
      }
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
      try {
        const channel = pc.createDataChannel("omnia", { ordered: true })
        await pc.setLocalDescription(await pc.createOffer())
        await waitForIce(pc)
        const local = pc.localDescription
        if (!local) throw new Error("The offer has no local description.")
        peer = { pc, channel: Promise.resolve(channel) }
        await reportCommand(session, command, offerResult(command, local.sdp, linkId), http)
      } catch (error) {
        pc.close()
        throw error
      }
      continue
    }
    if (signal.kind === "offer") {
      // A desktop that publishes its own offer (the relay shape) still works.
      if (peer !== undefined) {
        await reportCommand(session, command, errorResult(command, "The offer was already answered."), http)
        continue
      }
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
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
        await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp })
        await pc.setLocalDescription(await pc.createAnswer())
        await waitForIce(pc)
        const local = pc.localDescription
        if (!local) throw new Error("The answer has no local description.")
        await reportCommand(session, command, answerResult(command, local.sdp, linkId), http)
        return { pc, channel: incoming.promise }
      } catch (error) {
        clearTimeout(incomingTimer)
        pc.close()
        throw error
      }
    }
    if (signal.kind === "answer") {
      if (peer === undefined) {
        await reportCommand(session, command, errorResult(command, "No offer is waiting for an answer."), http)
        continue
      }
      try {
        await peer.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp })
        await reportCommand(session, command, ackResult(command, linkId), http)
        return peer
      } catch (error) {
        peer.pc.close()
        throw error
      }
    }
  }
  peer?.pc.close()
  throw new Error("The desktop did not answer the connection offer. Make sure Omnia is open and try a new code.")
}

async function nextCommand(session: ClaimSession, http: ClaimHttp): Promise<Command | undefined> {
  const url = `${session.relay}/v1/computers/${encodeURIComponent(session.computerId)}/remote/commands?wait=${POLL_WAIT_MS}`
  session.timestamp = nextTimestamp(session.timestamp)
  const headers = await signedHeaders({
    token: session.token,
    computerId: session.computerId,
    method: "GET",
    path: remoteRequestPath(url, session.relay),
    privateKey: session.privateKey,
    timestampMs: session.timestamp,
  })
  const response = await http.get(url, headers, POLL_READ_TIMEOUT_MS)
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    throw new Error("The desktop did not accept this pairing. Ask for a new code. (401)")
  }
  if (response.status !== 200) {
    await delay(500)
    return undefined
  }
  const body = record(response.data)
  const command = record(body?.command)
  if (command === undefined || typeof command.id !== "string" || typeof command.method !== "string") {
    return undefined
  }
  return { id: command.id, method: command.method, ...(command.params === undefined ? {} : { params: command.params }) }
}

function signalFromCommand(command: Command, linkId: string): LinkSignal | undefined {
  if (command.method === "link-signal") return parseSignal(command.params, linkId)
  if (command.method !== "find") return undefined
  const params = record(command.params)
  if (typeof params?.query !== "string") return undefined
  try {
    return parseSignal(JSON.parse(params.query) as unknown, linkId)
  } catch {
    return undefined
  }
}

function parseSignal(value: unknown, linkId: string): LinkSignal | undefined {
  const recordValue = record(value)
  if (recordValue === undefined) return undefined
  if (recordValue.omnia !== undefined && recordValue.omnia !== "link-signal") return undefined
  if (recordValue.linkId !== linkId) return undefined
  if (recordValue.kind === "request-offer") return { kind: "request-offer" }
  if (recordValue.kind !== "offer" && recordValue.kind !== "answer") return undefined
  if (typeof recordValue.sdp !== "string" || !recordValue.sdp.startsWith("v=0")) return undefined
  return { kind: recordValue.kind, sdp: recordValue.sdp }
}

function offerResult(command: Command, sdp: string, linkId: string): Record<string, unknown> {
  const offer = { omnia: "link-signal", kind: "offer", sdp, linkId }
  if (command.method === "link-signal") return offer
  return { query: "omnia-link-signal", observation: { id: JSON.stringify(offer), elements: [] } }
}

function answerResult(command: Command, sdp: string, linkId: string): Record<string, unknown> {
  const answer = { omnia: "link-signal", kind: "answer", sdp, linkId }
  if (command.method === "link-signal") return answer
  return { query: "omnia-link-signal", observation: { id: JSON.stringify(answer), elements: [] } }
}

function ackResult(command: Command, linkId: string): Record<string, unknown> {
  if (command.method === "link-signal") return { ok: true, kind: "ack", linkId }
  return { query: "omnia-link-signal", matches: [] }
}

function errorResult(command: Command, message: string): Record<string, unknown> {
  if (command.method === "link-signal") return { ok: false, error: message }
  return { query: "omnia-link-signal", matches: [], metadata: { error: message } }
}

function emptyCommandResult(command: Command): Record<string, unknown> {
  if (command.method === "find") return { query: "omnia-link-signal", matches: [] }
  return { ok: false, error: "This phone only accepts link signals." }
}

async function reportCommand(
  session: ClaimSession,
  command: Command,
  result: Record<string, unknown>,
  http: ClaimHttp,
): Promise<void> {
  const url = `${session.relay}/v1/computers/${encodeURIComponent(session.computerId)}/remote/results`
  const body = JSON.stringify({ id: command.id, ok: true, result })
  session.timestamp = nextTimestamp(session.timestamp)
  const headers = await signedHeaders({
    token: session.token,
    computerId: session.computerId,
    method: "POST",
    path: remoteRequestPath(url, session.relay),
    privateKey: session.privateKey,
    timestampMs: session.timestamp,
    body,
  })
  const response = await http.post(
    url,
    { ...headers, "content-type": "application/json" },
    body,
    CLAIM_TIMEOUT_MS,
  )
  if (response.status !== 200) {
    throw new Error("The desktop did not accept the connection answer.")
  }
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

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function defaultClaimHttp(): ClaimHttp {
  if (Capacitor.isNativePlatform()) return nativeClaimHttp
  return webClaimHttp
}

const nativeClaimHttp: ClaimHttp = {
  async get(url, headers, timeoutMs = POLL_READ_TIMEOUT_MS) {
    const response = await CapacitorHttp.request({
      url,
      method: "GET",
      headers: withUserAgent(headers),
      responseType: "json",
      connectTimeout: 10_000,
      readTimeout: timeoutMs,
    })
    return { status: response.status, data: parseData(response.data) }
  },
  async post(url, headers, body, timeoutMs = CLAIM_TIMEOUT_MS) {
    const response = await CapacitorHttp.request({
      url,
      method: "POST",
      headers: withUserAgent(headers),
      data: body,
      responseType: "json",
      connectTimeout: 10_000,
      readTimeout: timeoutMs,
    })
    return { status: response.status, data: parseData(response.data) }
  },
}

const webClaimHttp: ClaimHttp = {
  async get(url, headers, timeoutMs = POLL_READ_TIMEOUT_MS) {
    const response = await fetch(url, {
      headers: withUserAgent(headers),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { status: response.status, data: await readData(response) }
  },
  async post(url, headers, body, timeoutMs = CLAIM_TIMEOUT_MS) {
    const response = await fetch(url, {
      method: "POST",
      headers: withUserAgent(headers),
      body,
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { status: response.status, data: await readData(response) }
  },
}

function withUserAgent(headers: Record<string, string>): Record<string, string> {
  return { "user-agent": MOBILE_USER_AGENT, ...headers }
}

async function readData(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.length === 0) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

function parseData(value: unknown): unknown {
  if (typeof value !== "string") return value
  if (value.length === 0) return undefined
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}
