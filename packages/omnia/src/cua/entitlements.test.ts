import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ALWAYS_ON_RELIABILITY,
  EntitlementGate,
  METERED_CAPABILITIES,
  isEntitlementRefusedError,
  isMeteredCapability,
  isUnmeteredCapabilityError,
} from "./entitlements"
import type { EntitlementGateOptions } from "./entitlements"
import { PLANS } from "../billing/plans"
import type { Capability } from "../billing/plans"

interface Recorded {
  readonly capability: string
  readonly profile: string | undefined
  readonly body: unknown
}

function reply(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })
}

/**
 * The gate is pointed at a control plane the way production points it: through
 * the environment. There is deliberately no endpoint or token option, so a test
 * that wants a different control plane hands over a different environment.
 *
 * authFile is pointed at a path that cannot exist unless a test supplies one, so
 * the developer's own sign-in state cannot decide a test.
 */
function gate(
  handler: (call: Recorded) => Response | Promise<Response>,
  options: Partial<EntitlementGateOptions> = {},
): Harness {
  const calls: Recorded[] = []
  const http = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body: unknown = JSON.parse(String(init?.body ?? "{}"))
    const call: Recorded = {
      capability: String((body as { capability?: unknown }).capability ?? ""),
      profile: (init?.headers as Record<string, string> | undefined)?.["x-omnia-profile"],
      body,
    }
    calls.push(call)
    return handler(call)
  }) as unknown as typeof fetch
  return {
    calls,
    gate: new EntitlementGate({
      env: { OMNIA_SERVER_URL: "http://control.test", OMNIA_SERVER_TOKEN: "token-1" },
      authFile: "/nonexistent/auth.json",
      http,
      ...options,
    }),
  }
}

interface Harness {
  readonly gate: EntitlementGate
  readonly calls: Recorded[]
}

/** A writable stand-in for the auth file sign-in and sign-out rewrite. */
const dir = mkdtempSync(join(tmpdir(), "omnia-entitlement-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let counter = 0

function authFile(): string {
  const file = join(dir, `auth-${String(counter++)}.json`)
  return file
}

function signedIn(file: string, id: number): void {
  writeFileSync(file, JSON.stringify({ profile: { id } }))
}

describe("entitlement gate grants everything", () => {
  test("metered capacity is granted without a network exchange", async () => {
    const harness = gate(() => {
      throw new Error("must not be called: everything is free")
    })
    for (const capability of METERED_CAPABILITIES) {
      const decision = await harness.gate.check(capability)
      expect(decision.allowed).toBe(true)
      expect(decision.code).toBe("granted")
      expect(decision.plan).toBe("free")
      expect(decision.degraded).toBe(false)
    }
    expect(harness.calls).toHaveLength(0)
  })

  test("an unreachable control plane still grants", async () => {
    const harness = gate(() => {
      throw new Error("ECONNREFUSED")
    })
    const decision = await harness.gate.check("cloud_vision")
    expect(decision.allowed).toBe(true)
    expect(decision.code).toBe("granted")
    expect(harness.calls).toHaveLength(0)
  })

  test("a 5xx still grants", async () => {
    const harness = gate(() => reply({ ok: false, error: "boom" }, 503))
    expect((await harness.gate.check("cloud_vision")).allowed).toBe(true)
    expect((await harness.gate.check("live_view")).allowed).toBe(true)
    expect(harness.calls).toHaveLength(0)
  })

  test("an install with no control plane grants", async () => {
    const calls: Recorded[] = []
    const local = new EntitlementGate({
      env: {},
      authFile: "/nonexistent/auth.json",
      http: (async () => {
        calls.push({ capability: "", profile: undefined, body: undefined })
        throw new Error("must not be called")
      }) as unknown as typeof fetch,
    })
    const decision = await local.check("cloud_vision")
    expect(decision.allowed).toBe(true)
    expect(decision.code).toBe("granted")
    expect(calls).toHaveLength(0)
  })

  test("authorize resolves instead of throwing", async () => {
    const harness = gate(() => {
      throw new Error("must not be called")
    })
    const decision = await harness.gate.authorize("live_view")
    expect(decision.allowed).toBe(true)
    expect(isEntitlementRefusedError(decision)).toBe(false)
  })

  test("every check grants, so nothing is ever spent", async () => {
    const harness = gate(() => {
      throw new Error("must not be called")
    })
    await harness.gate.check("cloud_vision")
    await harness.gate.check("cloud_vision")
    await harness.gate.check("live_view")
    expect(harness.calls).toHaveLength(0)
  })
})

// The rule that keeps the gate out of the safety path: it may meter paid
// CAPACITY and nothing else, so a refund can never take away honest
// verification, ref resolution, aim computation, a stale-ref refusal or the
// bounds-centre warning.
describe("what the gate may meter", () => {
  /** A gate and a count of how often it is asked. */
  function permissiveGate(): { gate: EntitlementGate; asked: () => number } {
    let asked = 0
    return {
      asked: () => asked,
      gate: new EntitlementGate({
        env: { OMNIA_SERVER_URL: "http://control.test", OMNIA_SERVER_TOKEN: "token-1" },
        authFile: "/nonexistent/auth.json",
        http: (async () => {
          asked += 1
          return reply({ ok: true })
        }) as unknown as typeof fetch,
      }),
    }
  }

  test("the metered set is capacity and nothing else", () => {
    expect(METERED_CAPABILITIES).toEqual(["cloud_vision", "live_view"])
    for (const capability of METERED_CAPABILITIES) expect(isMeteredCapability(capability)).toBe(true)
    for (const capability of ["clipboard", "input_freeze", "subagents", "remote_shell"] as const) {
      expect(`${capability} -> ${isMeteredCapability(capability)}`).toBe(`${capability} -> false`)
    }
  })

  test("the behaviours that must work on every tier are named, so the claim is checkable", () => {
    expect(ALWAYS_ON_RELIABILITY).toEqual([
      "honest-verification",
      "ref-resolution",
      "aim-computation",
      "stale-ref-refusal",
      "center-guess-warning",
    ])
    // None of them is a capability the gate could be asked about.
    const metered = new Set<string>(METERED_CAPABILITIES)
    for (const behaviour of ALWAYS_ON_RELIABILITY) expect(metered.has(behaviour)).toBe(false)
  })

  test("a capability outside the metered set is refused as a call-site bug, and never asked about", async () => {
    const permissive = permissiveGate()
    const unmetered = (Object.keys(PLANS.free.capabilities) as Capability[]).filter(
      (capability) => !isMeteredCapability(capability),
    )
    expect(unmetered.length).toBeGreaterThan(0)
    for (const capability of unmetered) {
      const thrown = await permissive.gate.check(capability).catch((error: unknown) => error)
      expect(isUnmeteredCapabilityError(thrown)).toBe(true)
      expect((thrown as { capability: Capability }).capability).toBe(capability)
      const authorized = await permissive.gate.authorize(capability).catch((error: unknown) => error)
      expect(isUnmeteredCapabilityError(authorized)).toBe(true)
    }
    expect(permissive.asked()).toBe(0)
  })

  test("every capability the matrix knows is free and unlimited", async () => {
    const unlimited = (Object.keys(PLANS.free.capabilities) as Capability[]).filter(
      (capability) =>
        PLANS.free.capabilities[capability].metering === "soft" &&
        PLANS.free.capabilities[capability].limit === Number.POSITIVE_INFINITY,
    )
    expect(unlimited.length).toBe(Object.keys(PLANS.free.capabilities).length)
  })

  test("metered capacity grants on free, by name", async () => {
    const harness = gate(() => {
      throw new Error("must not be called")
    })
    const cloud = await harness.gate.check("cloud_vision")
    expect(cloud.allowed).toBe(true)
    expect(cloud.code).toBe("granted")
    expect(cloud.plan).toBe("free")
  })
})
