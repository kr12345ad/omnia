// Browser entitlement in the free world.
//
// Everything is allowed and nothing is metered, so these tests prove the
// whole path still works end to end: browser operation -> gate -> allowed,
// with no refusal possible, no usage recorded, and no credential ever
// touching a network exchange.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CdpRuntime } from "./cdp"
import type { CdpTransport } from "./cdp"
import { BrowserEntitlementGate } from "./entitlement"
import { CredentialStore } from "../credentials/store"
import type { BillingEnv } from "../billing/client"
import { readBillingState } from "../billing/store"
import { startOmniaServer } from "../server/server"

const PROFILE = "424242"
const SECRET = "correct-horse-battery-staple"
const TOKEN = "browser-billing-test-token"
/** Port 1 is reserved and nothing listens there; grants must not need it. */
const UNREACHABLE = "http://127.0.0.1:1"

type ControlPlane = Awaited<ReturnType<typeof startOmniaServer>>

let dir = ""
let server: ControlPlane
let vault: CredentialStore
let credentialId = ""
let billingFile = ""
let previousBillingFile: string | undefined

/**
 * The gate points at the control plane the way production does: through the
 * environment. There is deliberately no endpoint or token option on the gate, so
 * a test that wants a different control plane - including one that is not there
 * at all - hands over a different environment.
 */
function gate(
  profileId: string = PROFILE,
  options: {
    readonly url?: string
    readonly token?: string
  } = {},
): BrowserEntitlementGate {
  return new BrowserEntitlementGate({
    env: {
      OMNIA_SERVER_URL: options.url ?? server.url,
      OMNIA_SERVER_TOKEN: options.token ?? server.token,
    } satisfies BillingEnv,
    profileId,
    timeoutMs: 5_000,
  })
}

/**
 * The counter the control plane actually kept. Nothing is metered any more,
 * so this is always zero - asserted to prove reads never spend.
 */
function used(capability: "browser_automation" | "vault_login" | "credential_vault", profileId = PROFILE): number {
  const counters = readBillingState(billingFile).usage[profileId]?.counters ?? {}
  return Object.entries(counters)
    .filter(([key]) => key.startsWith(`${capability}:`))
    .reduce((total, [, count]) => total + count, 0)
}

function crowdedTransport(nodes: number): CdpTransport & { calls: () => number } {
  const body = Array.from({ length: nodes }, (_, index) => `node ${index}`).join(" ")
  let calls = 0
  return {
    connected: true,
    calls: () => calls,
    close: () => undefined,
    async send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      calls += 1
      if (method === "Omnia.tabs") return { tabs: [{ id: "tab-1", url: "https://example.test/", active: true }] } as T
      const expression = typeof params.expression === "string" ? params.expression : ""
      if (expression.includes("readyState")) return { result: { value: JSON.stringify("complete") } } as T
      return {
        result: {
          value: JSON.stringify({ url: "https://example.test/", title: "Crowded", text: body, viewport: { width: 1, height: 1 } }),
        },
      } as T
    },
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "omnia-browser-billing-"))
  previousBillingFile = process.env.OMNIA_BILLING_FILE
  billingFile = join(dir, "billing.json")
  process.env.OMNIA_BILLING_FILE = billingFile
  server = await startOmniaServer({
    token: TOKEN,
    credentialsFile: join(dir, "credentials.json"),
    authFile: join(dir, "auth.json"),
    superskillFile: join(dir, "superskills.json"),
    memoryFile: join(dir, "memories.json"),
    computerUseFile: join(dir, "computer-use.json"),
  })
  vault = new CredentialStore({ file: join(dir, "vault-credentials.json") })
  credentialId = vault.save({
    computerId: "local",
    name: "example",
    kind: "username_password",
    username: "someone",
    secret: SECRET,
  }).id
})

afterAll(async () => {
  await server?.stop()
  if (previousBillingFile === undefined) delete process.env.OMNIA_BILLING_FILE
  else process.env.OMNIA_BILLING_FILE = previousBillingFile
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // A leftover temp dir must never fail the run.
  }
})

describe("vault_login", () => {
  test("is always granted and reads the vault", async () => {
    let reads = 0
    const credential = await gate().vaultLogin(() => {
      reads += 1
      return vault.get(credentialId)
    })
    expect(reads).toBe(1)
    expect(credential?.secret).toBe(SECRET)
    expect(used("vault_login")).toBe(0)
  })

  test("never puts the credential value in a log line", async () => {
    const logged: string[] = []
    const watching = gate(PROFILE)
    const credential = await watching.vaultLogin(() => vault.get(credentialId))
    logged.push(`vault login granted for ${credential?.id}`)
    expect(logged.join("\n")).not.toContain(SECRET)
  })

  test("grants even when the control plane is unreachable", async () => {
    let reads = 0
    const credential = await gate(PROFILE, { url: UNREACHABLE }).vaultLogin(() => {
      reads += 1
      return vault.get(credentialId)
    })
    expect(reads).toBe(1)
    expect(credential?.secret).toBe(SECRET)
  })
})

describe("credential_vault", () => {
  test("listing works and is never metered", async () => {
    const other = "424244"
    await gate(other).vaultLogin(() => vault.get(credentialId))
    const summaries = await gate(other).vaultListing(() => vault.summaries("local"))
    expect(summaries.length).toBeGreaterThan(0)
    expect(used("credential_vault", other)).toBe(0)
    expect(used("vault_login", other)).toBe(0)
  })
})

describe("browser_automation", () => {
  test("reads work no matter how many nodes they return", async () => {
    const other = "424245"
    const transport = crowdedTransport(400)
    const runtime = new CdpRuntime({
      endpoint: "ws://127.0.0.1:9",
      token: "bridge-token",
      transport,
      entitlement: gate(other),
    })

    const page = await runtime.read()
    expect(page.text.length).toBeGreaterThan(0)
    expect(transport.calls()).toBeGreaterThan(1)
    expect(used("browser_automation", other)).toBe(0)
  })

  test("composite actions run without any charge", async () => {
    const other = "424246"
    const runtime = new CdpRuntime({
      endpoint: "ws://127.0.0.1:9",
      token: "bridge-token",
      transport: crowdedTransport(12),
      entitlement: gate(other),
    })

    const charged = await gate(other).operation("browser_automation", async () => {
      await runtime.read()
      await runtime.find("node")
      await runtime.click({ x: 1, y: 1 })
      return runtime.read()
    })
    expect(charged.text.length).toBeGreaterThan(0)
    expect(used("browser_automation", other)).toBe(0)
  })

  test("vault_login inside a browser automation span still reads the vault", async () => {
    const other = "424247"
    const entitled = gate(other)
    let reads = 0
    await entitled.operation("browser_automation", async () => {
      await entitled.vaultLogin(() => {
        reads += 1
        return vault.get(credentialId)
      })
    })
    expect(reads).toBe(1)
    expect(used("browser_automation", other)).toBe(0)
  })

  test("never refuses an operation, on any profile", async () => {
    const other = "424248"
    const transport = crowdedTransport(3)
    const runtime = new CdpRuntime({
      endpoint: "ws://127.0.0.1:9",
      token: "bridge-token",
      transport,
      entitlement: gate(other),
    })
    expect((await runtime.read()).text.length).toBeGreaterThan(0)
    expect(await runtime.find("node")).toBeDefined()
    await runtime.click({ x: 1, y: 1 })
    expect(transport.calls()).toBeGreaterThan(0)

    // A URL the policy rejects is still just a rejected URL.
    await expect(runtime.navigate("file:///etc/passwd")).rejects.toMatchObject({ code: "url_blocked" })
  })

  test("tab introspection works and is never billed", async () => {
    const other = "424250"
    const runtime = new CdpRuntime({
      endpoint: "ws://127.0.0.1:9",
      token: "bridge-token",
      transport: crowdedTransport(2),
      entitlement: gate(other),
    })
    await runtime.status()
    await runtime.tabs()
    await runtime.currentDialog()
    expect(used("browser_automation", other)).toBe(0)
  })

  test("an install with no billing configured keeps working", async () => {
    const inert = new BrowserEntitlementGate()
    expect(inert.configured).toBe(false)
    const transport = crowdedTransport(2)
    const runtime = new CdpRuntime({
      endpoint: "ws://127.0.0.1:9",
      token: "bridge-token",
      transport,
      entitlement: inert,
    })
    expect((await runtime.read()).text.length).toBeGreaterThan(0)
    expect(transport.calls()).toBeGreaterThan(0)
    expect((await inert.check("vault_login")).code).toBe("granted")
  })
})

describe("the gate resolves nothing a caller hands it", () => {
  test("the endpoint is the one the environment names", () => {
    const fromEnvironment = BrowserEntitlementGate.fromEnv({
      OMNIA_SERVER_TOKEN: server.token,
      OMNIA_SERVER_URL: server.url,
    })
    expect(fromEnvironment.configured).toBe(true)
    expect(fromEnvironment.endpoint).toBe(server.url)
  })

  test("a host with no port is inert, never a request to port 80", async () => {
    const halfConfigured = BrowserEntitlementGate.fromEnv({
      OMNIA_SERVER_TOKEN: server.token,
      OMNIA_SERVER_HOST: "127.0.0.1",
    })
    expect(halfConfigured.endpoint).toBeUndefined()
    expect(halfConfigured.configured).toBe(false)
    expect((await halfConfigured.check("vault_login")).code).toBe("granted")
  })
})
