import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sessionProof } from "../api"
import { startOmniaServer } from "../server"
import type { ServerComputerDriver } from "../computers"
import type { ActionResult, ComputerAction, ElementReference, FindRequest, Observation } from "../../protocol"

function fakeDriver(): ServerComputerDriver {
  const observation: Observation = { id: "obs-1", backend: "test", elements: [] }
  return {
    id: "local",
    backend: "test",
    getInfo: async () => ({ id: "local", name: "Test Computer", platform: "linux", backend: "test", connected: true }),
    capabilities: () => [],
    observe: async () => observation,
    find: async (request: FindRequest) => ({ query: request.query, matches: [] }),
    execute: async (_action: ComputerAction): Promise<ActionResult> => ({
      success: true,
      status: "success",
      message: "ok",
      observation,
    }),
    revalidateTarget: async (reference: ElementReference) => ({ valid: reference.elementId === "omnia-1" }),
  } as unknown as ServerComputerDriver
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), "omnia-ops-routes-"))
}

const OPS_ENV = [
  "OMNIA_LEASES_FILE",
  "OMNIA_WATCHES_FILE",
  "OMNIA_JOURNAL_FILE",
  "OMNIA_RECEIPTS_DIR",
  "OMNIA_LEDGER_DIR",
] as const

describe("ops routes", () => {
  test("require the server bearer and expose leases, verify, receipts, ledger, watches", async () => {
    const dir = tempDir()
    const previous = OPS_ENV.map((key) => [key, process.env[key]] as const)
    process.env.OMNIA_LEASES_FILE = join(dir, "leases.json")
    process.env.OMNIA_WATCHES_FILE = join(dir, "watches.json")
    process.env.OMNIA_JOURNAL_FILE = join(dir, "journal.jsonl")
    process.env.OMNIA_RECEIPTS_DIR = join(dir, "receipts")
    process.env.OMNIA_LEDGER_DIR = join(dir, "ledger")
    const server = await startOmniaServer({ token: "ops-test-token", drivers: [] })
    try {
      const unauthorized = await fetch(`${server.url}/v1/ops/leases`)
      expect(unauthorized.status).toBe(401)

      const headers = { authorization: `Bearer ${server.token}`, "content-type": "application/json" }
      const created = await fetch(`${server.url}/v1/ops/leases`, {
        method: "POST",
        headers,
        body: JSON.stringify({ scopes: ["UI_CONTROL"], ttlSeconds: 60, oneShot: true, createdBy: "operator" }),
      })
      expect(created.status).toBe(200)
      const createdBody = (await created.json()) as { lease: { id: string; oneShot: boolean } }
      expect(createdBody.lease.oneShot).toBe(true)

      const listed = await fetch(`${server.url}/v1/ops/leases`, { headers })
      expect(listed.status).toBe(200)
      expect(((await listed.json()) as { leases: unknown[] }).leases).toHaveLength(1)

      const verified = await fetch(`${server.url}/v1/ops/verify`, {
        method: "POST",
        headers: {
          ...headers,
          "x-omnia-session-proof": sessionProof(server.token, "session-1"),
        },
        body: JSON.stringify({
          sessionId: "session-1",
          action: "click",
          status: "verified",
          reason: "read-back matched",
          evidence: { kind: "screenshot", ref: "shot-1" },
        }),
      })
      expect(verified.status).toBe(200)

      const receipt = await fetch(`${server.url}/v1/ops/receipts/session-1`, { headers })
      expect(receipt.status).toBe(200)
      const receiptBody = (await receipt.json()) as { receipt: { turns: { verifications: unknown[] }[] } }
      expect(receiptBody.receipt.turns).toHaveLength(1)
      expect(receiptBody.receipt.turns[0]?.verifications).toHaveLength(1)

      const exportResponse = await fetch(`${server.url}/v1/ops/receipts/session-1/export`, { headers })
      expect(exportResponse.status).toBe(200)
      expect((await exportResponse.text()).trim().length).toBeGreaterThan(0)

      const ledger = await fetch(`${server.url}/v1/ops/ledger/session-1`, { headers })
      expect(ledger.status).toBe(200)

      const watch = await fetch(`${server.url}/v1/ops/watches`, {
        method: "POST",
        headers: {
          ...headers,
          "x-omnia-session-proof": sessionProof(server.token, "session-1"),
        },
        body: JSON.stringify({ kind: "interval", target: "tick", intervalSeconds: 60, sessionId: "session-1" }),
      })
      expect(watch.status).toBe(200)
      const watchBody = (await watch.json()) as { watch: { id: string } }
      const removed = await fetch(`${server.url}/v1/ops/watches/${watchBody.watch.id}`, {
        method: "DELETE",
        headers,
      })
      expect(removed.status).toBe(200)

      const revoked = await fetch(`${server.url}/v1/ops/leases/${createdBody.lease.id}`, {
        method: "DELETE",
        headers,
      })
      expect(revoked.status).toBe(200)
    } finally {
      await server.stop()
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  test("a one-shot lease lets one computer action through and the journal records the leaseId", async () => {
    const dir = tempDir()
    const previous = OPS_ENV.map((key) => [key, process.env[key]] as const)
    process.env.OMNIA_LEASES_FILE = join(dir, "leases.json")
    process.env.OMNIA_WATCHES_FILE = join(dir, "watches.json")
    process.env.OMNIA_JOURNAL_FILE = join(dir, "journal.jsonl")
    process.env.OMNIA_RECEIPTS_DIR = join(dir, "receipts")
    process.env.OMNIA_LEDGER_DIR = join(dir, "ledger")
    const server = await startOmniaServer({ token: "ops-action-token", drivers: [fakeDriver()] })
    try {
      const headers = {
        authorization: `Bearer ${server.token}`,
        "content-type": "application/json",
        "x-omnia-session-proof": sessionProof(server.token, "session-lease"),
      }
      const created = await fetch(`${server.url}/v1/ops/leases`, {
        method: "POST",
        headers,
        body: JSON.stringify({ scopes: ["UI_CONTROL"], ttlSeconds: 60, oneShot: true }),
      })
      const lease = ((await created.json()) as { lease: { id: string } }).lease
      const action = {
        action: "click",
        target: { kind: "element", elementId: "omnia-1" },
        sessionId: "session-lease",
        leaseId: lease.id,
      }
      const first = await fetch(`${server.url}/v1/computers/local/actions`, {
        method: "POST",
        headers,
        body: JSON.stringify(action),
      })
      expect(first.status).toBe(200)
      const second = await fetch(`${server.url}/v1/computers/local/actions`, {
        method: "POST",
        headers,
        body: JSON.stringify(action),
      })
      expect(second.status).toBe(428)

      const journal = readFileSync(process.env.OMNIA_JOURNAL_FILE!, "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as { leaseId?: string | null; action?: string })
      expect(journal.some((record) => record.leaseId === lease.id && record.action === "click")).toBe(true)

      const receipt = await fetch(`${server.url}/v1/ops/receipts/session-lease`, { headers })
      const receiptBody = (await receipt.json()) as { receipt: { turns: { permissions: { leaseId?: string }[] }[] } }
      expect(receiptBody.receipt.turns.flatMap((turn) => turn.permissions).some((entry) => entry.leaseId === lease.id)).toBe(true)
    } finally {
      await server.stop()
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})
