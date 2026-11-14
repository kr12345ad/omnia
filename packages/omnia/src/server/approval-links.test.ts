import { describe, expect, test } from "bun:test"
import {
  APPROVAL_LINK_MAX_TTL_SECONDS,
  ApprovalLinkError,
  consume,
  create,
  createApprovalHandler,
  read,
  revoke,
  type ApprovalLinkPayload,
  type CreateApprovalLinkInput,
} from "./approval-links"

const SECRET = "test-secret-that-is-long-enough-for-hmac"
const BASE_URL = "https://omnia.example"
const NOW = 1_700_000_000_000

function input(overrides: Partial<CreateApprovalLinkInput> = {}): CreateApprovalLinkInput {
  return {
    sessionID: "ses_test",
    requestID: "per_test",
    kind: "permission",
    ttlSeconds: 300,
    baseUrl: BASE_URL,
    secret: SECRET,
    sessionTitle: "Morning inbox triage",
    action: "Run a shell command",
    app: "Terminal",
    command: "ls -la",
    risk: "medium",
    now: NOW,
    ...overrides,
  }
}

function payloadOf(result: ReturnType<typeof read>): ApprovalLinkPayload {
  if (result.status !== "valid") throw new Error(`expected a valid link, got ${result.status}`)
  return result.payload
}

function formBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString()
}

function post(url: string, fields: Record<string, string>): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: formBody(fields),
  })
}

describe("approval link tokens", () => {
  test("creates a signed link with the requested lifetime", () => {
    const link = create(input())
    expect(link.expiresAt).toBe(NOW + 300_000)
    expect(link.url.startsWith(`${BASE_URL}/approve/`)).toBe(true)
    expect(link.url.endsWith(link.token)).toBe(true)
    expect(link.token.split(".")).toHaveLength(2)
    expect(link.url).not.toContain(SECRET)
  })

  test("reads back the request summary without changing it", () => {
    const link = create(input({ kind: "question", question: "Which folder?", options: [{ label: "Inbox" }, { label: "Archive", description: "Move it away" }] }))
    const payload = payloadOf(read(link.token, SECRET, { now: NOW + 1_000 }))
    expect(payload.sessionID).toBe("ses_test")
    expect(payload.requestID).toBe("per_test")
    expect(payload.kind).toBe("question")
    expect(payload.sessionTitle).toBe("Morning inbox triage")
    expect(payload.question).toBe("Which folder?")
    expect(payload.options).toEqual([{ label: "Inbox" }, { label: "Archive", description: "Move it away" }])
    expect(payload.issuedAt).toBe(NOW)
    expect(payload.expiresAt).toBe(NOW + 300_000)
  })

  test("accepts title as an alias for sessionTitle", () => {
    const link = create(input({ sessionTitle: undefined, title: "Alias title" }))
    expect(payloadOf(read(link.token, SECRET, { now: NOW })).sessionTitle).toBe("Alias title")
  })

  test("rejects tampered payloads and signatures", () => {
    const link = create(input())
    const [body, signature] = link.token.split(".") as [string, string]

    const changedPayload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>
    changedPayload.command = "rm -rf /"
    const reencoded = Buffer.from(JSON.stringify(changedPayload), "utf8").toString("base64url")
    expect(read(`${reencoded}.${signature}`, SECRET, { now: NOW }).status).toBe("invalid")

    const last = signature.at(-1) === "A" ? "B" : "A"
    expect(read(`${body}.${signature.slice(0, -1)}${last}`, SECRET, { now: NOW }).status).toBe("invalid")
    expect(read(link.token, `${SECRET}-other`, { now: NOW }).status).toBe("invalid")
    expect(read("not-a-token", SECRET, { now: NOW }).status).toBe("invalid")
  })

  test("expires exactly at the signed expiry time", () => {
    const link = create(input({ ttlSeconds: 30 }))
    expect(read(link.token, SECRET, { now: link.expiresAt - 1 }).status).toBe("valid")
    const expired = read(link.token, SECRET, { now: link.expiresAt })
    expect(expired.status).toBe("expired")
    expect(expired.status === "expired" ? expired.payload.expiresAt : 0).toBe(link.expiresAt)
    expect(consume(link.token, SECRET, { now: link.expiresAt }).status).toBe("expired")
  })

  test("consumes a link once", () => {
    const link = create(input())
    const first = consume(link.token, SECRET, { now: NOW + 1_000 })
    expect(first.status).toBe("ok")
    expect(consume(link.token, SECRET, { now: NOW + 1_001 }).status).toBe("used")
    expect(read(link.token, SECRET, { now: NOW + 1_002 }).status).toBe("used")

    const other = create(input({ requestID: "per_other" }))
    expect(consume(other.token, SECRET, { now: NOW + 1_000 }).status).toBe("ok")
  })

  test("revokes a link without running a callback", () => {
    const link = create(input())
    expect(revoke(link.token, SECRET, { now: NOW + 1_000 })).toBe(true)
    expect(read(link.token, SECRET, { now: NOW + 1_001 }).status).toBe("used")
    expect(revoke(link.token, SECRET, { now: NOW + 1_002 })).toBe(false)
  })

  test("validates the secret, ttl, kind, and base URL", () => {
    expect(() => create(input({ secret: "" }))).toThrow(ApprovalLinkError)
    expect(() => create(input({ ttlSeconds: 0 }))).toThrow(ApprovalLinkError)
    expect(() => create(input({ ttlSeconds: APPROVAL_LINK_MAX_TTL_SECONDS + 1 }))).toThrow(ApprovalLinkError)
    expect(() => create(input({ kind: "other" as never }))).toThrow(ApprovalLinkError)
    expect(() => create(input({ baseUrl: "javascript:alert(1)" }))).toThrow(ApprovalLinkError)
    expect(() => create(input({ baseUrl: "https://user:pass@omnia.example" }))).toThrow(ApprovalLinkError)
    expect(() => create(input({ baseUrl: "https://omnia.example/?next=https://evil.example" }))).toThrow(ApprovalLinkError)
    expect(() => create(input({ options: [{ label: "A" }, { label: "A" }] }))).toThrow(ApprovalLinkError)
  })

  test("keeps the path on the configured origin and never follows caller redirects", () => {
    const link = create(input({ baseUrl: "https://omnia.example/product", path: "/mobile/approve" }))
    const url = new URL(link.url)
    expect(url.origin).toBe("https://omnia.example")
    expect(url.pathname.startsWith("/product/mobile/approve/")).toBe(true)
    expect(url.search).toBe("")
    expect(url.hash).toBe("")
  })
})

describe("approval link HTML page", () => {
  test("escapes every caller-supplied summary value and uses no external assets", async () => {
    const link = create(
      input({
        sessionTitle: '<script>alert("session")</script>',
        action: "<b>Delete</b> & rotate",
        app: 'App "quoted"',
        command: 'rm -rf <target> && echo "done"',
        risk: "high",
        destructive: true,
      }),
    )
    const handler = createApprovalHandler({ secret: SECRET, now: () => NOW + 1_000, callbacks: { approve: () => undefined } })
    const response = await handler(new Request(link.url))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain("&lt;script&gt;alert(&quot;session&quot;)&lt;/script&gt;")
    expect(html).toContain("&lt;b&gt;Delete&lt;/b&gt; &amp; rotate")
    expect(html).toContain("rm -rf &lt;target&gt; &amp;&amp; echo &quot;done&quot;")
    expect(html).not.toContain('<script>alert("session")</script>')
    expect(html).not.toContain("rm -rf <target>")
    expect(html).not.toContain("<img")
    expect(html).not.toContain("http://")
    expect(html).not.toContain("https://")
    expect(response.headers.get("referrer-policy")).toBe("no-referrer")
    expect(response.headers.get("content-security-policy")).toContain("script-src 'nonce-")
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'")
    expect(html).toContain('name="confirm" value="5s"')
    expect(html).toContain("data-approval-confirm-button")
    expect(html).toContain("Allow in 5")
  })

  test("escapes question text and answer options", async () => {
    const link = create(
      input({
        kind: "question",
        question: '<img src=x onerror="alert(1)"> which file?',
        options: [{ label: "<b>Delete</b>", description: '"quoted" description' }],
      }),
    )
    const handler = createApprovalHandler({ secret: SECRET, now: () => NOW + 1_000 })
    const html = await (await handler(new Request(link.url))).text()
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; which file?")
    expect(html).toContain("&lt;b&gt;Delete&lt;/b&gt;")
    expect(html).toContain("&quot;quoted&quot; description")
    expect(html).not.toContain('<img src=x')
  })

  test("renders clear expired, used, and invalid states", async () => {
    const expired = create(input({ now: NOW - 60_000, ttlSeconds: 30 }))
    const used = create(input({ requestID: "per_used" }))
    consume(used.token, SECRET, { now: NOW })
    const handler = createApprovalHandler({ secret: SECRET, now: () => NOW, callbacks: {} })

    const expiredResponse = await handler(new Request(expired.url))
    expect(expiredResponse.status).toBe(410)
    expect(await expiredResponse.text()).toContain("This approval link expired")

    const usedResponse = await handler(new Request(used.url))
    expect(usedResponse.status).toBe(410)
    expect(await usedResponse.text()).toContain("already used")

    const invalidResponse = await handler(new Request("https://omnia.example/approve/nope"))
    expect(invalidResponse.status).toBe(400)
    expect(await invalidResponse.text()).toContain("not valid")
  })
})

describe("approval link handler", () => {
  test("approves once through the callback and rejects the second use", async () => {
    const link = create(input())
    let calls = 0
    let seen: ApprovalLinkPayload | undefined
    const handler = createApprovalHandler({
      secret: SECRET,
      now: () => NOW + 1_000,
      callbacks: {
        approve: (payload) => {
          calls += 1
          seen = payload
        },
      },
    })
    const payload = payloadOf(read(link.token, SECRET, { now: NOW }))
    const response = await handler(post(link.url, { csrf: payload.csrf, decision: "approve" }))
    expect(response.status).toBe(200)
    expect(await response.text()).toContain("Approved")
    expect(calls).toBe(1)
    expect(seen?.requestID).toBe("per_test")

    const second = await handler(post(link.url, { csrf: payload.csrf, decision: "approve" }))
    expect(second.status).toBe(410)
    expect(await second.text()).toContain("already used")
    expect(calls).toBe(1)
  })

  test("refuses a form without the CSRF token and leaves the link usable", async () => {
    const link = create(input())
    let calls = 0
    const handler = createApprovalHandler({
      secret: SECRET,
      now: () => NOW + 1_000,
      callbacks: { approve: () => void (calls += 1) },
    })
    const payload = payloadOf(read(link.token, SECRET, { now: NOW }))
    expect((await handler(post(link.url, { decision: "approve" }))).status).toBe(403)
    expect(calls).toBe(0)
    expect(read(link.token, SECRET, { now: NOW + 1_001 }).status).toBe("valid")
    expect((await handler(post(link.url, { csrf: payload.csrf, decision: "approve" }))).status).toBe(200)
  })

  test("requires the five-second confirmation for destructive approvals", async () => {
    const link = create(input({ destructive: true }))
    let calls = 0
    const handler = createApprovalHandler({
      secret: SECRET,
      now: () => NOW + 1_000,
      callbacks: { approve: () => void (calls += 1) },
    })
    const payload = payloadOf(read(link.token, SECRET, { now: NOW }))
    const unconfirmed = await handler(post(link.url, { csrf: payload.csrf, decision: "approve" }))
    expect(unconfirmed.status).toBe(400)
    expect(calls).toBe(0)
    const confirmed = await handler(post(link.url, { csrf: payload.csrf, decision: "approve", confirm: "5s" }))
    expect(confirmed.status).toBe(200)
    expect(calls).toBe(1)
  })

  test("answers a question, validates the chosen answer, and can deny", async () => {
    const link = create(
      input({
        kind: "question",
        question: "Which folder?",
        options: [{ label: "Inbox" }, { label: "Archive" }],
      }),
    )
    const answers: string[] = []
    const denials: string[] = []
    const handler = createApprovalHandler({
      secret: SECRET,
      now: () => NOW + 1_000,
      callbacks: {
        answer: (_payload, answer) => void answers.push(answer),
        deny: (payload) => void denials.push(payload.requestID),
      },
    })
    const payload = payloadOf(read(link.token, SECRET, { now: NOW }))

    const invalid = await handler(post(link.url, { csrf: payload.csrf, decision: "answer", answer: "Other" }))
    expect(invalid.status).toBe(400)
    expect(answers).toEqual([])

    const answered = await handler(post(link.url, { csrf: payload.csrf, decision: "answer", answer: "Inbox" }))
    expect(answered.status).toBe(200)
    expect(await answered.text()).toContain("Answer sent")
    expect(answers).toEqual(["Inbox"])

    const deniedLink = create(input({ requestID: "per_deny", kind: "question", options: [{ label: "Inbox" }] }))
    const deniedPayload = payloadOf(read(deniedLink.token, SECRET, { now: NOW }))
    const denied = await handler(post(deniedLink.url, { csrf: deniedPayload.csrf, decision: "deny" }))
    expect(denied.status).toBe(200)
    expect(await denied.text()).toContain("Denied")
    expect(denials).toEqual(["per_deny"])
  })

  test("does not consume a link when the controller is not wired", async () => {
    const link = create(input())
    const handler = createApprovalHandler({ secret: SECRET, now: () => NOW + 1_000 })
    const payload = payloadOf(read(link.token, SECRET, { now: NOW }))
    const response = await handler(post(link.url, { csrf: payload.csrf, decision: "approve" }))
    expect(response.status).toBe(503)
    expect(read(link.token, SECRET, { now: NOW + 1_001 }).status).toBe("valid")
  })

  test("rejects wrong methods, paths, and content types", async () => {
    const link = create(input())
    const handler = createApprovalHandler({
      secret: SECRET,
      now: () => NOW + 1_000,
      callbacks: { approve: () => undefined },
    })
    expect((await handler(new Request(link.url, { method: "DELETE" }))).status).toBe(405)
    expect((await handler(new Request("https://omnia.example/base/other/token"))).status).toBe(404)
    const wrongType = new Request(link.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    expect((await handler(wrongType)).status).toBe(415)
  })

  test("never emits a redirect for caller-controlled query parameters", async () => {
    const link = create(input())
    const handler = createApprovalHandler({ secret: SECRET, now: () => NOW + 1_000 })
    const response = await handler(new Request(`${link.url}?next=https://evil.example&redirect=https://evil.example`))
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
    expect(await response.text()).not.toContain("evil.example")
  })
})
