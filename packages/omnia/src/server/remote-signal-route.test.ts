import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startOmniaServer } from "./server"
import { RemoteAgent, createRemoteKeyPair } from "../remote"
import type { HostDriver } from "../daemon"
import type { ServerComputerDriver } from "./computers"
import type { ActionResult, ComputerAction, Observation } from "../protocol"

function localDriver(): ServerComputerDriver {
  return {
    id: "local",
    backend: "test",
    getInfo: async () => ({ id: "local", name: "Local", platform: "linux", connected: true }),
    capabilities: () => [],
    observe: async (): Promise<Observation> => ({ id: "local-obs", elements: [] }),
    find: async () => ({ matches: [] }),
    execute: async (): Promise<ActionResult> => ({ success: true, status: "success", message: "ok" }),
  }
}

function hostDriver(): HostDriver {
  return {
    id: "remote-host",
    backend: "test-remote",
    capabilities: [],
    getInfo: async () => ({
      id: "remote-host",
      name: "Remote Test",
      platform: "linux",
      connected: true,
    }),
    observe: async (): Promise<Observation> => ({ id: "remote-obs", elements: [] }),
    find: async () => ({ matches: [] }),
    execute: async (_action: ComputerAction): Promise<ActionResult> => ({
      success: true,
      status: "success",
      message: "ok",
    }),
    revalidateTarget: async () => ({ valid: true }),
  }
}

async function withServer<T>(fn: (server: Awaited<ReturnType<typeof startOmniaServer>>) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "omnia-signal-route-"))
  const server = await startOmniaServer({
    drivers: [localDriver()],
    credentialsFile: join(dir, "credentials.json"),
    authFile: join(dir, "auth.json"),
    superskillFile: join(dir, "superskills.json"),
    memoryFile: join(dir, "memories.json"),
    computerUseFile: join(dir, "computer-use.json"),
    pairingsFile: join(dir, "pairings.json"),
  })
  try {
    return await fn(server)
  } finally {
    await server.stop()
  }
}

const auth = (server: { token: string }) => ({
  authorization: `Bearer ${server.token}`,
  "content-type": "application/json",
})

describe("link signal route", () => {
  test("delivers a signal to the claimed computer and returns its answer", async () => {
    await withServer(async (server) => {
      const created = await fetch(`${server.url}/v1/computers/pair`, {
        method: "POST",
        headers: auth(server),
        body: JSON.stringify({ name: "Phone" }),
      })
      const offer = (await created.json()) as { pairing?: { code?: string } }
      expect(offer.pairing?.code).toBeDefined()

      const keys = createRemoteKeyPair()
      const claimed = await fetch(`${server.url}/v1/computers/pair/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: offer.pairing!.code,
          name: "omnia-mobile:test-link",
          platform: "test",
          publicKey: keys.publicKey,
        }),
      })
      const claim = (await claimed.json()) as { computerId?: string; token?: string }
      expect(claim.computerId).toBeDefined()
      expect(claim.token).toBeDefined()

      const agent = new RemoteAgent({
        serverUrl: server.url,
        computerId: claim.computerId!,
        token: claim.token!,
        driver: hostDriver(),
        keys,
        onLinkSignal: async (params) => ({ kind: "answer", echo: params }),
      })
      agent.start()
      try {
        const signaled = await fetch(`${server.url}/v1/computers/${claim.computerId}/remote/signal`, {
          method: "POST",
          headers: auth(server),
          body: JSON.stringify({ signal: { kind: "offer", sdp: "v=0\r\n" }, timeoutMs: 5000 }),
        })
        expect(signaled.status).toBe(200)
        expect(await signaled.json()).toEqual({
          ok: true,
          result: { kind: "answer", echo: { kind: "offer", sdp: "v=0\r\n" } },
        })
      } finally {
        agent.stop()
      }
    })
  }, 20_000)

  test("refuses a signal without the desktop credential", async () => {
    await withServer(async (server) => {
      const response = await fetch(`${server.url}/v1/computers/remote-missing/remote/signal`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ signal: { kind: "offer" } }),
      })
      expect(response.status).toBe(401)
    })
  })

  test("answers an unknown computer with 404", async () => {
    await withServer(async (server) => {
      const response = await fetch(`${server.url}/v1/computers/remote-missing/remote/signal`, {
        method: "POST",
        headers: auth(server),
        body: JSON.stringify({ signal: { kind: "offer" } }),
      })
      expect(response.status).toBe(404)
    })
  })
})
