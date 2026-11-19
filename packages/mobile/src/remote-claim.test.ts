import { afterEach, describe, expect, test } from "bun:test"
import { connectClaimPairing, connectStoredClaim, type ClaimHttp } from "./remote-claim"
import { createSigningIdentity, exportPrivateKeyJwk } from "./remote-signing"
import { WebRtcTransport, type ClaimPairing } from "./transport"

const LINK_ID = "Lk9d2fQ1s7Vx4mNp8RtY6bWc"
const PAIRING: ClaimPairing = {
  kind: "claim",
  relay: "https://relay.test",
  code: "ABCD-EFGH",
  linkId: LINK_ID,
  link: `https://relay.test/pair/ABCD-EFGH?link=${LINK_ID}`,
}

class FakeChannel {
  readonly readyState = "open"
  addEventListener(): void {}
  removeEventListener(): void {}
  send(): void {}
  close(): void {}
}

class FakePeer {
  iceGatheringState = "complete"
  connectionState = "connected"
  localDescription: { type: "offer" | "answer"; sdp: string } | undefined
  addEventListener(): void {}
  removeEventListener(): void {}
  createDataChannel(): FakeChannel {
    return new FakeChannel()
  }
  async createOffer(): Promise<{ type: "offer"; sdp: string }> {
    return { type: "offer", sdp: "v=0\r\nfake-offer" }
  }
  async createAnswer(): Promise<{ type: "answer"; sdp: string }> {
    return { type: "answer", sdp: "v=0\r\nfake-answer" }
  }
  async setLocalDescription(value: { type: "offer" | "answer"; sdp: string }): Promise<void> {
    this.localDescription = value
  }
  async setRemoteDescription(): Promise<void> {}
  close(): void {}
}

const originalPeer = globalThis.RTCPeerConnection
const originalChannel = globalThis.RTCDataChannel

afterEach(() => {
  globalThis.RTCPeerConnection = originalPeer
  globalThis.RTCDataChannel = originalChannel
})

describe("production claim pairing", () => {
  test("claims the code, offers over the command queue, and applies the desktop answer", async () => {
    globalThis.RTCPeerConnection = FakePeer as unknown as typeof RTCPeerConnection
    globalThis.RTCDataChannel = FakeChannel as unknown as typeof RTCDataChannel

    const commands = [
      { id: "cmd-1", method: "find", params: { query: JSON.stringify({ omnia: "link-signal", kind: "request-offer", linkId: LINK_ID }) } },
      { id: "cmd-2", method: "find", params: { query: JSON.stringify({ omnia: "link-signal", kind: "answer", sdp: "v=0\r\nfake-answer", linkId: LINK_ID }) } },
    ]
    const results: Array<{ url: string; body: string }> = []
    let claims = 0
    let claimBody: string | undefined
    const http: ClaimHttp = {
      async get() {
        const command = commands.shift()
        return { status: 200, data: { ok: true, command: command ?? null } }
      },
      async post(url, _headers, body) {
        if (url.endsWith("/v1/computers/pair/claim")) {
          claims += 1
          claimBody = body
          return { status: 200, data: { ok: true, computerId: "remote-phone", token: "phone-token" } }
        }
        results.push({ url, body })
        return { status: 200, data: { ok: true } }
      },
    }

    const transport = await connectClaimPairing(PAIRING, "https://omnia.openfoodpantry.org", undefined, http)
    expect(transport).toBeInstanceOf(WebRtcTransport)
    expect(claims).toBe(1)
    expect(results).toHaveLength(2)

    expect(JSON.parse(claimBody!)).toMatchObject({
      code: "ABCD-EFGH",
      name: `omnia-mobile:${LINK_ID}`,
    })

    const offer = JSON.parse(results[0]!.body) as {
      id: string
      ok: boolean
      result: { observation: { id: string } }
    }
    expect(offer.id).toBe("cmd-1")
    expect(offer.ok).toBe(true)
    expect(JSON.parse(offer.result.observation.id)).toMatchObject({
      omnia: "link-signal",
      kind: "offer",
      linkId: LINK_ID,
      sdp: "v=0\r\nfake-offer",
    })

    const ack = JSON.parse(results[1]!.body) as { id: string; result: { matches: unknown[] } }
    expect(ack.id).toBe("cmd-2")
    expect(ack.result.matches).toEqual([])
  })

  test("reconnects from a stored credential without spending a new claim code", async () => {
    globalThis.RTCPeerConnection = FakePeer as unknown as typeof RTCPeerConnection
    globalThis.RTCDataChannel = FakeChannel as unknown as typeof RTCDataChannel

    const identity = await createSigningIdentity()
    const privateKeyJwk = await exportPrivateKeyJwk(identity.privateKey)
    const commands = [
      { id: "cmd-1", method: "find", params: { query: JSON.stringify({ omnia: "link-signal", kind: "request-offer", linkId: LINK_ID }) } },
      { id: "cmd-2", method: "find", params: { query: JSON.stringify({ omnia: "link-signal", kind: "answer", sdp: "v=0\r\nfake-answer", linkId: LINK_ID }) } },
    ]
    const results: Array<{ url: string; body: string }> = []
    let claims = 0
    const http: ClaimHttp = {
      async get() {
        const command = commands.shift()
        return { status: 200, data: { ok: true, command: command ?? null } }
      },
      async post(url, _headers, body) {
        if (url.endsWith("/v1/computers/pair/claim")) {
          claims += 1
          return { status: 200, data: { ok: true, computerId: "remote-phone", token: "phone-token" } }
        }
        results.push({ url, body })
        return { status: 200, data: { ok: true } }
      },
    }

    const transport = await connectStoredClaim(
      { computerId: "remote-phone", token: "phone-token", relay: "https://relay.test", linkId: LINK_ID, privateKeyJwk },
      "https://omnia.openfoodpantry.org",
      undefined,
      http,
    )
    expect(transport).toBeInstanceOf(WebRtcTransport)
    expect(claims).toBe(0)
    expect(results).toHaveLength(2)
    expect(results[0]!.url).toContain("/v1/computers/remote-phone/remote/results")
  })

  test("an expired stored credential surfaces a permanent error without looping", async () => {
    globalThis.RTCPeerConnection = FakePeer as unknown as typeof RTCPeerConnection
    globalThis.RTCDataChannel = FakeChannel as unknown as typeof RTCDataChannel

    const identity = await createSigningIdentity()
    const privateKeyJwk = await exportPrivateKeyJwk(identity.privateKey)
    const http: ClaimHttp = {
      async get() {
        return { status: 401, data: { ok: false } }
      },
      async post() {
        return { status: 401, data: { ok: false } }
      },
    }
    const error = await connectStoredClaim(
      { computerId: "remote-phone", token: "stale", relay: "https://relay.test", linkId: LINK_ID, privateKeyJwk },
      "https://omnia.openfoodpantry.org",
      undefined,
      http,
    ).then(
      () => undefined,
      (failure: unknown) => failure as Error,
    )
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).toMatch(/401/)
  })
})
