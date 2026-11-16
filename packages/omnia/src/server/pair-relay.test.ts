import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PairRelay, PAIR_RELAY_MAX_SDP_BYTES, PAIR_RELAY_TTL_MS } from "./pair-relay"
import { startOmniaServer } from "./server"

const OFFER = {
  type: "offer",
  sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\n",
}
const ANSWER = {
  type: "answer",
  sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\n",
}

async function withServer<T>(
  fn: (server: Awaited<ReturnType<typeof startOmniaServer>>) => Promise<T>,
  now?: () => number,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "omnia-pair-relay-"))
  const server = await startOmniaServer({
    authFile: join(dir, "auth.json"),
    pairingsFile: join(dir, "pairings.json"),
    pairRelayUrl: "https://omnia.example.test",
    ...(now === undefined ? {} : { now }),
  })
  try {
    return await fn(server)
  } finally {
    await server.stop()
  }
}

const json = { "content-type": "application/json" }

describe("pair relay store", () => {
  test("expires a session after five minutes", () => {
    let clock = 1_000
    const relay = new PairRelay({ now: () => clock })
    const created = relay.create({ offer: OFFER, name: "Desk" })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.expiresAt).toBe(clock + PAIR_RELAY_TTL_MS)
    expect(relay.offer(created.id)).toMatchObject({ ok: true, offer: OFFER })
    clock += PAIR_RELAY_TTL_MS + 1
    expect(relay.status(created.id)).toBe("expired")
    expect(relay.offer(created.id)).toMatchObject({ ok: false, status: 410, code: "pair_expired" })
    expect(relay.answer(created.id, ANSWER)).toMatchObject({ ok: false, status: 410, code: "pair_expired" })
    expect(relay.poll(created.id)).toMatchObject({ ok: false, status: 410, code: "pair_expired" })
  })

  test("rejects unknown ids", () => {
    const relay = new PairRelay()
    expect(relay.status("no-such-pairing-id")).toBe("missing")
    expect(relay.offer("no-such-pairing-id")).toMatchObject({ ok: false, status: 404, code: "pair_not_found" })
    expect(relay.answer("no-such-pairing-id", ANSWER)).toMatchObject({
      ok: false,
      status: 404,
      code: "pair_not_found",
    })
    expect(relay.poll("no-such-pairing-id")).toMatchObject({ ok: false, status: 404, code: "pair_not_found" })
  })

  test("rejects the wrong description type and oversized SDP", () => {
    const relay = new PairRelay()
    expect(relay.create({ offer: { type: "answer", sdp: OFFER.sdp } })).toMatchObject({
      ok: false,
      status: 400,
      code: "pair_invalid",
    })
    expect(relay.create({ offer: { type: "offer", sdp: "not an sdp" } })).toMatchObject({ ok: false, status: 400 })
    expect(
      relay.create({
        offer: { type: "offer", sdp: `v=0\r\n${"x".repeat(PAIR_RELAY_MAX_SDP_BYTES)}` },
      }),
    ).toMatchObject({ ok: false, status: 400 })

    const created = relay.create({ offer: OFFER })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(relay.answer(created.id, { type: "offer", sdp: ANSWER.sdp })).toMatchObject({ ok: false, status: 400 })
    expect(
      relay.answer(created.id, { type: "answer", sdp: `v=0\r\n${"x".repeat(PAIR_RELAY_MAX_SDP_BYTES)}` }),
    ).toMatchObject({ ok: false, status: 400 })
  })

  test("caps the number of live sessions", () => {
    const relay = new PairRelay({ maxSessions: 1 })
    expect(relay.create({ offer: OFFER }).ok).toBe(true)
    expect(relay.create({ offer: OFFER })).toMatchObject({ ok: false, status: 503, code: "pair_relay_full" })
  })

  test("keeps the first answer", () => {
    const relay = new PairRelay()
    const created = relay.create({ offer: OFFER })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(relay.answer(created.id, ANSWER).ok).toBe(true)
    expect(relay.answer(created.id, { ...ANSWER, sdp: `${ANSWER.sdp}a=second\r\n` })).toMatchObject({
      ok: false,
      status: 409,
      code: "pair_already_answered",
    })
    expect(relay.poll(created.id)).toMatchObject({ ok: true, pending: false, answer: ANSWER })
  })
})

describe("pair relay routes", () => {
  test("creates an offer, polls the answer, and serves the public page", async () => {
    let clock = 5_000
    await withServer(
      async (server) => {
        const created = await fetch(`${server.url}/v1/pair`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ offer: OFFER, name: "Office desktop" }),
        })
        expect(created.status).toBe(200)
        const body = (await created.json()) as { ok: boolean; id: string; url: string; expiresAt: number }
        expect(body.ok).toBe(true)
        expect(body.id).toMatch(/^[A-Za-z0-9_-]{22}$/)
        expect(body.url).toBe(`https://omnia.example.test/pair/${body.id}`)
        expect(body.expiresAt).toBe(clock + PAIR_RELAY_TTL_MS)

        const offer = await fetch(`${server.url}/v1/pair/${body.id}`)
        expect(offer.status).toBe(200)
        expect(await offer.json()).toMatchObject({ ok: true, id: body.id, offer: OFFER })

        const pending = await fetch(`${server.url}/v1/pair/${body.id}/answer`)
        expect(pending.status).toBe(202)
        expect(await pending.json()).toMatchObject({ ok: true, pending: true })

        const answered = await fetch(`${server.url}/v1/pair/${body.id}/answer`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ answer: ANSWER }),
        })
        expect(answered.status).toBe(200)
        expect(await answered.json()).toEqual({ ok: true })

        const answer = await fetch(`${server.url}/v1/pair/${body.id}/answer`)
        expect(answer.status).toBe(200)
        expect(await answer.json()).toMatchObject({ ok: true, answer: ANSWER })

        const page = await fetch(`${server.url}/pair/${body.id}`)
        expect(page.status).toBe(200)
        const html = await page.text()
        expect(html).toContain("Pair with Omnia")
        expect(html).toContain(`omnia://pair/remote?id=${body.id}`)
        expect(html).toContain(`relay=${encodeURIComponent("https://omnia.example.test")}`)
        expect(html).toContain(`https://omnia.example.test/pair/${body.id}`)
        expect(html).not.toContain("a=group:BUNDLE")
        expect(page.headers.get("content-security-policy")).toContain("default-src 'none'")
      },
      () => clock,
    )
  })

  test("answers 410 once the link expires", async () => {
    let clock = 10_000
    await withServer(
      async (server) => {
        const created = (await (
          await fetch(`${server.url}/v1/pair`, {
            method: "POST",
            headers: json,
            body: JSON.stringify({ offer: OFFER }),
          })
        ).json()) as { id: string }

        clock += PAIR_RELAY_TTL_MS + 1
        expect((await fetch(`${server.url}/v1/pair/${created.id}`)).status).toBe(410)
        expect((await fetch(`${server.url}/v1/pair/${created.id}/answer`)).status).toBe(410)
        const answer = await fetch(`${server.url}/v1/pair/${created.id}/answer`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ answer: ANSWER }),
        })
        expect(answer.status).toBe(410)
        const page = await fetch(`${server.url}/pair/${created.id}`)
        expect(page.status).toBe(410)
        expect(await page.text()).toContain("Pairing link expired")
      },
      () => clock,
    )
  })

  test("rejects unknown ids and malformed descriptions", async () => {
    await withServer(async (server) => {
      expect((await fetch(`${server.url}/v1/pair/no-such-pairing-id`)).status).toBe(404)
      expect((await fetch(`${server.url}/pair/no-such-pairing-id`)).status).toBe(404)

      const wrongType = await fetch(`${server.url}/v1/pair`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ offer: { type: "answer", sdp: OFFER.sdp } }),
      })
      expect(wrongType.status).toBe(400)
      expect(await wrongType.json()).toMatchObject({ ok: false, code: "pair_invalid" })

      const oversizedSdp = await fetch(`${server.url}/v1/pair`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ offer: { type: "offer", sdp: `v=0\r\n${"x".repeat(PAIR_RELAY_MAX_SDP_BYTES)}` } }),
      })
      expect(oversizedSdp.status).toBe(400)

      const oversizedBody = await fetch(`${server.url}/v1/pair`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ offer: { type: "offer", sdp: `v=0\r\n${"x".repeat(PAIR_RELAY_MAX_SDP_BYTES * 4)}` } }),
      })
      expect(oversizedBody.status).toBe(413)

      const missingAnswer = await fetch(`${server.url}/v1/pair`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ offer: OFFER }),
      })
      const created = (await missingAnswer.json()) as { id: string }
      const badAnswer = await fetch(`${server.url}/v1/pair/${created.id}/answer`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ answer: { type: "offer", sdp: ANSWER.sdp } }),
      })
      expect(badAnswer.status).toBe(400)
    })
  })

  test("rate-limits offer creation per address", async () => {
    await withServer(async (server) => {
      const statuses: number[] = []
      for (let index = 0; index < 13; index += 1) {
        const response = await fetch(`${server.url}/v1/pair`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ offer: OFFER }),
        })
        statuses.push(response.status)
        if (response.status === 429) expect(response.headers.get("retry-after")).not.toBeNull()
      }
      expect(statuses.slice(0, 12)).toEqual(Array.from({ length: 12 }, () => 200))
      expect(statuses[12]).toBe(429)
    })
  })

  test("does not reflect a hostile id into the public page", async () => {
    await withServer(async (server) => {
      const page = await fetch(`${server.url}/pair/${encodeURIComponent("<script>alert(1)</script>")}`)
      expect(page.status).toBe(404)
      const html = await page.text()
      expect(html).not.toContain("<script>alert(1)</script>")
    })
  })

  test("allows the phone webview origin only on the public relay", async () => {
    await withServer(async (server) => {
      const allowed = await fetch(`${server.url}/v1/pair`, {
        method: "POST",
        headers: { ...json, origin: "https://localhost" },
        body: JSON.stringify({ offer: OFFER }),
      })
      expect(allowed.status).toBe(200)
      expect(allowed.headers.get("access-control-allow-origin")).toBe("https://localhost")

      const denied = await fetch(`${server.url}/v1/health`, { headers: { origin: "https://localhost" } })
      expect(denied.status).toBe(403)
    })
  })

  test("never writes the SDP to the audit journal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnia-pair-relay-audit-"))
    const server = await startOmniaServer({
      authFile: join(dir, "auth.json"),
      pairingsFile: join(dir, "pairings.json"),
      pairRelayUrl: "https://omnia.example.test",
    })
    try {
      const created = (await (
        await fetch(`${server.url}/v1/pair`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ offer: OFFER }),
        })
      ).json()) as { id: string }
      await fetch(`${server.url}/v1/pair/${created.id}`)
      await fetch(`${server.url}/v1/pair/${created.id}/answer`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ answer: ANSWER }),
      })

      const audit = readFileSync(join(dir, "audit", `${server.serverId}.jsonl`), "utf8")
      expect(audit).toContain("request.public.completed")
      expect(audit).not.toContain("a=group:BUNDLE")
      expect(audit).not.toContain("v=0")
    } finally {
      await server.stop()
    }
  })
})
