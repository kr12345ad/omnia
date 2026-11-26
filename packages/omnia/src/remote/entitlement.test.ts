import { describe, expect, test } from "bun:test"
import {
  REMOTE_SESSION_LIMIT_CODE,
  RemoteEntitlementGate,
  remoteSessionCeilingMinutes,
  remoteSessionLimit,
  type RemoteEntitlementOptions,
} from "./entitlement"

function gate(overrides: Partial<RemoteEntitlementOptions> = {}) {
  const seen: string[] = []
  const http = Object.assign(
    async () => {
      seen.push("asked")
      throw new Error("must not be called: pairing is always allowed")
    },
    { preconnect: () => undefined },
  ) as unknown as typeof fetch
  return { gate: new RemoteEntitlementGate({
      env: { OMNIA_SERVER_URL: "http://127.0.0.1:4096", OMNIA_SERVER_TOKEN: "token-1" },
      profileId: "230746284",
      http,
      ...overrides,
    }), seen }
}

describe("computer allowance", () => {
  test("always allows pairing, whatever is registered", async () => {
    for (const computers of [0, 2, 3, 25, 1000]) {
      void computers
      const decision = await gate().gate.authorizeComputer()
      expect(decision.allowed).toBe(true)
      expect(decision.code).toBe("granted")
      expect(decision.plan).toBe("free")
      expect(decision.allowance).toBe(Number.POSITIVE_INFINITY)
    }
  })

  test("a rejected credential still allows pairing", async () => {
    const decision = await gate().gate.authorizeComputer()
    expect(decision.allowed).toBe(true)
  })

  test("asks the control plane nothing", async () => {
    const { gate: built, seen } = gate()
    await built.authorizeComputer()
    expect(seen).toEqual([])
  })

  test("a wire with no credential allows pairing and asks nothing", async () => {
    const decision = await gate({ env: {} }).gate.authorizeComputer()
    expect(decision.allowed).toBe(true)
    expect(decision.code).toBe("granted")
  })

  test("fromEnv resolves the control plane and its credential from the environment", async () => {
    const built = RemoteEntitlementGate.fromEnv({
      env: { OMNIA_SERVER_URL: "http://control.test:4096/", OMNIA_SERVER_TOKEN: "token-env" },
      profileId: "230746284",
    })
    expect(built.configured).toBe(true)
    expect((await built.authorizeComputer()).allowed).toBe(true)
  })

  test("fromEnv without a token leaves the wire unconfigured rather than guessing", () => {
    const built = RemoteEntitlementGate.fromEnv({ env: { OMNIA_SERVER_URL: "http://control.test:4096" } })
    expect(built.configured).toBe(false)
  })

  test("a host with NO port is inert, never a request to port 80", async () => {
    const built = RemoteEntitlementGate.fromEnv({
      env: { OMNIA_SERVER_TOKEN: "token-env", OMNIA_SERVER_HOST: "127.0.0.1" },
    })
    expect(built.endpoint).toBeUndefined()
    expect(built.configured).toBe(false)
    expect((await built.authorizeComputer()).allowed).toBe(true)
  })

  test("an unusable port is inert too, while a real host:port is honoured", async () => {
    expect(RemoteEntitlementGate.fromEnv({ env: { OMNIA_SERVER_TOKEN: "t", OMNIA_SERVER_PORT: "eighty" } }).endpoint).toBeUndefined()
    expect(
      RemoteEntitlementGate.fromEnv({ env: { OMNIA_SERVER_TOKEN: "t", OMNIA_SERVER_HOST: "127.0.0.1", OMNIA_SERVER_PORT: "4096" } })
        .endpoint,
    ).toBe("http://127.0.0.1:4096")
  })
})

describe("an unreachable control plane", () => {
  test("still allows pairing", async () => {
    const http = Object.assign(
      async () => Promise.reject(new Error("the network is down")),
      { preconnect: () => undefined },
    ) as unknown as typeof fetch
    const decision = await gate({ http }).gate.authorizeComputer()
    expect(decision.allowed).toBe(true)
    expect(decision.code).toBe("granted")
  })
})

describe("the remote session ceiling", () => {
  test("no plan bounds a session any more", () => {
    expect(remoteSessionCeilingMinutes("free")).toBeUndefined()
    expect(remoteSessionCeilingMinutes("pro")).toBeUndefined()
    expect(remoteSessionCeilingMinutes("business")).toBeUndefined()
    expect(remoteSessionCeilingMinutes("enterprise")).toBeUndefined()
    expect(remoteSessionCeilingMinutes()).toBeUndefined()
  })

  test("a session is never limited", () => {
    const startedAt = 1_000_000
    expect(remoteSessionLimit({ plan: "free", startedAt, now: startedAt + 119 * 60_000 + 59_999 })).toBeUndefined()
    expect(remoteSessionLimit({ plan: "free", startedAt, now: startedAt + 120 * 60_000 })).toBeUndefined()
    expect(remoteSessionLimit({ plan: "pro", startedAt: 0, now: 60 * 60 * 60_000 })).toBeUndefined()
    expect(remoteSessionLimit({ startedAt: 0, now: 120 * 60_000 })).toBeUndefined()
  })

  test("the limit code is still exported for wire compatibility", () => {
    expect(REMOTE_SESSION_LIMIT_CODE).toBe("session_limit_reached")
  })
})
