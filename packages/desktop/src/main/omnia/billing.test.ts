import { rmSync } from "node:fs"
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { writeTestAuthSession } from "../../../test-support/auth-session"
import { activateTestUserData, useTestUserData } from "../../../test-support/user-data"
import { forgetEnterpriseProfile } from "./enterprise"

// billing.ts reaches the control plane through the signed-in session. The
// fake app answers with a userData directory this suite owns. The signed-in
// session is a real file in that directory, so no module in this process is
// replaced for later suites.
const userData = useTestUserData("omnia-billing-")

const controlPlane = "https://control.example/omnia"
let session: { url: string; clientToken: string; profileId?: string } | undefined

const billing = await import("./billing")

type CapturedRequest = { url: string; method: string; headers: Headers; body: Record<string, unknown> }
const requests: CapturedRequest[] = []
let responses: Response[] = []
let failure: Error | undefined
const originalFetch = globalThis.fetch

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

beforeEach(() => {
  activateTestUserData(userData)
  // Configured through the environment the real reader consults, so no module
  // in this process is replaced for later suites.
  process.env.OMNIA_CONTROL_PLANE_URL = controlPlane
  delete process.env.OMNIA_ENTERPRISE_PROFILE
  forgetEnterpriseProfile()
  requests.length = 0
  responses = []
  failure = undefined
  session = { url: controlPlane, clientToken: "client-token", profileId: "7" }
  writeTestAuthSession(userData, session)
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
    })
    if (failure) throw failure
    return responses.shift() ?? jsonResponse({ ok: true })
  }) as unknown as typeof fetch
})

afterAll(() => {
  globalThis.fetch = originalFetch
  delete process.env.OMNIA_CONTROL_PLANE_URL
  delete process.env.OMNIA_TEST_USER_DATA
  rmSync(userData, { force: true, recursive: true })
  mock.restore()
})

describe("billing routes", () => {
  test("reads the entitlement over the signed-in control-plane session", async () => {
    responses = [
      jsonResponse({
        ok: true,
        plan: "pro",
        computers: 5,
        billingConfigured: true,
        capabilities: { input_freeze: { allowed: true, code: "granted", used: 2, limit: 99 } },
      }),
    ]

    expect(await billing.readBillingEntitlement()).toEqual({
      plan: "pro",
      computers: 5,
      billingConfigured: true,
      monthlyUsd: 0,
      capabilities: { input_freeze: { allowed: true, code: "granted", used: 2, limit: 99 } },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe(`${controlPlane}/v1/billing/entitlement`)
    expect(requests[0].method).toBe("GET")
    expect(requests[0].headers.get("authorization")).toBe("Bearer client-token")
    // Entitlements are keyed by profile and the token does not carry one.
    expect(requests[0].headers.get("x-omnia-profile")).toBe("7")
  })

  test("falls back to the free plan rather than inventing one the server did not send", async () => {
    responses = [jsonResponse({ ok: true, plan: "platinum", computers: 3, billingConfigured: true, capabilities: {} })]
    expect((await billing.readBillingEntitlement()).plan).toBe("free")
  })
})

describe("billing failures", () => {
  test("surfaces a refused entitlement as the server's own sentence", async () => {
    responses = [jsonResponse({ ok: false, error: "Billing is not configured on this server." }, 503)]

    // The refusal must read as a sentence rather than as the raw JSON body.
    await expect(billing.readBillingEntitlement()).rejects.toThrow("Billing is not configured on this server.")
  })

  test("asks for no session before the user signs in", async () => {
    session = undefined
    writeTestAuthSession(userData, undefined)
    await expect(billing.readBillingEntitlement()).rejects.toThrow("Sign in")
    expect(requests).toHaveLength(0)
  })
})
