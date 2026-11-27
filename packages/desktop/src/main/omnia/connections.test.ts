import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { handlers } from "../../../test-support/electron"
import { activateTestUserData, useTestUserData } from "../../../test-support/user-data"

const userData = useTestUserData("omnia-connections-")

const connections = await import("./connections")
connections.registerGoogleConnectionsIpcHandlers()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

function invoke(channel: string, ...args: unknown[]) {
  return Promise.resolve(handlers.get(channel)!({}, ...args))
}

const opened: string[] = []
const realFetch = globalThis.fetch

/** Loopback callback traffic must reach the real HTTP server, not the mocks. */
function testFetch(handler: (url: string) => Promise<Response>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith("http://127.0.0.1:")) return realFetch(input, init)
    return handler(url)
  }) as unknown as typeof fetch
}

beforeEach(() => {
  activateTestUserData(userData)
  opened.length = 0
  delete process.env.OMNIA_GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_ID
})

afterAll(() => {
  delete process.env.OMNIA_GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_ID
})

async function startFlow(clientId = "test-client-id.apps.googleusercontent.com") {
  const started = (await invoke("connections-google-start", { clientId })) as {
    state: string
    authorizeUrl: string
    redirectUri: string
  }
  expect(started.authorizeUrl).toContain("https://accounts.google.com/o/oauth2/v2/auth")
  expect(started.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
  return started
}

async function completeCallback(redirectUri: string, state: string, code = "auth-code") {
  const url = new URL(redirectUri)
  const response = await fetch(`${url.origin}/?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`)
  expect(response.status).toBe(200)
}

describe("google connections", () => {
  test("status is disconnected with no stored credential", async () => {
    const status = (await invoke("connections-google-status")) as { connected: boolean }
    expect(status.connected).toBe(false)
  })

  test("start requires a client id", async () => {
    await expect(invoke("connections-google-start", {})).rejects.toThrow("client ID")
  })

  test("second start while a flow is pending throws", async () => {
    await startFlow()
    await expect(invoke("connections-google-start", { clientId: "other" })).rejects.toThrow("already in progress")
    await invoke("connections-google-cancel")
  })

  test("full flow stores the credential and reports the handle", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = testFetch(async (url) => {
      if (url.includes("/token")) {
        return jsonResponse({ access_token: "access-1", refresh_token: "refresh-1" })
      }
      if (url.includes("userinfo")) {
        return jsonResponse({ email: "ada@example.test" })
      }
      throw new Error(`unexpected fetch ${url}`)
    })
    try {
      const started = await startFlow()
      const polling = invoke("connections-google-poll", { timeoutMs: 5000 })
      await completeCallback(started.redirectUri, started.state)
      const status = (await polling) as { connected: boolean; handle?: string }
      expect(status.connected).toBe(true)
      expect(status.handle).toBe("ada@example.test")
      const again = (await invoke("connections-google-status")) as { connected: boolean; handle?: string }
      expect(again.connected).toBe(true)
      expect(again.handle).toBe("ada@example.test")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("wrong state is rejected on the loopback callback", async () => {
    const started = await startFlow()
    const url = new URL(started.redirectUri)
    const response = await fetch(`${url.origin}/?code=auth-code&state=tampered`)
    expect(response.status).toBe(400)
    await invoke("connections-google-cancel")
  })

  test("disconnect removes the credential", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = testFetch(async (url) => {
      if (url.includes("/token")) return jsonResponse({ access_token: "a", refresh_token: "r" })
      if (url.includes("userinfo")) return jsonResponse({ email: "ada@example.test" })
      if (url.includes("/revoke")) return jsonResponse({})
      throw new Error(`unexpected fetch ${url}`)
    })
    try {
      const started = await startFlow()
      const polling = invoke("connections-google-poll", { timeoutMs: 5000 })
      await completeCallback(started.redirectUri, started.state)
      await polling
      const result = (await invoke("connections-google-disconnect")) as {
        connected: boolean
        revoked: boolean
      }
      expect(result).toEqual({ connected: false, revoked: true })
      const status = (await invoke("connections-google-status")) as { connected: boolean }
      expect(status.connected).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
