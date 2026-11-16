import { afterEach, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { RTCPeerConnection, type RTCDataChannel } from "werift"
import { parsePairingPayload } from "@opencode-ai/app/mobile/webrtc"
import { startWebRtcHost, type ProductionPairingAdapter } from "./webrtc-host"

const servers: Server[] = []
const peers: RTCPeerConnection[] = []

afterEach(async () => {
  for (const peer of peers.splice(0)) await peer.close().catch(() => undefined)
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
})

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 5_000)
    pc.iceGatheringStateChange.subscribe((state) => {
      if (state !== "complete") return
      clearTimeout(timer)
      resolve()
    })
  })
}

describe("production phone pairing", () => {
  test("creates a claim link, answers the offer, and cancels the code on close", async () => {
    const dummy = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ ok: true }))
    })
    servers.push(dummy)
    await new Promise<void>((resolve) => dummy.listen(0, "127.0.0.1", resolve))
    const address = dummy.address()
    if (address === null || typeof address === "string") throw new Error("dummy did not bind")

    let marker: string | undefined
    let cancelled = false
    let phonePc: RTCPeerConnection | undefined
    const phoneReady = Promise.withResolvers<RTCDataChannel>()
    const adapter: ProductionPairingAdapter = {
      ensureRegistered: async () => ({ computerId: "probe", serverUrl: "https://relay.example" }),
      createCode: async () => ({
        code: "ABCD-EFGH",
        expiresAt: Date.now() + 60_000,
        serverUrl: "https://relay.example",
      }),
      cancelCode: async () => {
        cancelled = true
      },
      listComputers: async () => (marker === undefined ? [] : [{ id: "phone-1", name: marker }]),
      signal: async (_computerId, params) => {
        const value = params as Record<string, unknown>
        if (value.kind === "request-offer") {
          const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] })
          peers.push(pc)
          phonePc = pc
          const channel = pc.createDataChannel("omnia", { ordered: true })
          await pc.setLocalDescription(await pc.createOffer())
          await waitForIce(pc)
          const local = pc.localDescription
          if (!local) throw new Error("phone offer missing")
          phoneReady.resolve(channel)
          return { kind: "offer", sdp: local.sdp, linkId: value.linkId }
        }
        if (value.kind === "answer") {
          if (phonePc === undefined) throw new Error("phone has no offer")
          await phonePc.setRemoteDescription({ type: "answer", sdp: String(value.sdp) })
          return { ok: true }
        }
        throw new Error(`unexpected signal ${String(value.kind)}`)
      },
    }

    const host = await startWebRtcHost({
      server: { url: `http://127.0.0.1:${address.port}` },
      production: adapter,
    })
    try {
      const pairing = await host.pairing()
      expect(pairing.mode).toBe("production")
      const parsed = parsePairingPayload(pairing.link)
      expect(parsed?.kind).toBe("claim")
      if (parsed?.kind !== "claim") return
      expect(parsed.code).toBe("ABCD-EFGH")
      expect(pairing.fallback?.link.startsWith("omnia://pair?")).toBe(true)

      marker = `omnia-mobile:${parsed.linkId}`
      const channel = await Promise.race([
        phoneReady.promise,
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error("phone data channel did not open")), 15_000),
        ),
      ])
      const pong = Promise.withResolvers<void>()
      channel.onMessage.subscribe((data) => {
        if (typeof data === "string" && data.includes('"pong"')) pong.resolve()
      })
      const sendPing = () => channel.send(JSON.stringify({ type: "ping" }))
      if (channel.readyState === "open") {
        sendPing()
      } else {
        const opened = Promise.withResolvers<void>()
        const timer = setTimeout(
          () => opened.reject(new Error("phone data channel did not open")),
          15_000,
        )
        channel.stateChange.subscribe((state) => {
          if (state !== "open") return
          clearTimeout(timer)
          opened.resolve()
        })
        await opened.promise
        sendPing()
      }
      await Promise.race([
        pong.promise,
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error("desktop did not answer the channel ping")), 10_000),
        ),
      ])
    } finally {
      await host.close()
    }
    expect(cancelled).toBe(true)
  }, 30_000)
})
