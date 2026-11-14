import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createGate } from "../gate"
import { createJournalWriter, readJournal } from "../journal"
import { PermissionManager } from "../permissions"
import { LeaseStore } from "./leases"

function tempDir() {
  return mkdtempSync(join(tmpdir(), "omnia-gate-"))
}

describe("gate", () => {
  test("a matching lease allows an action and the decision is journaled with leaseId", () => {
    const dir = tempDir()
    const journal = createJournalWriter({ file: join(dir, "events.jsonl") })
    const leases = new LeaseStore({ file: join(dir, "leases.json") })
    const permissions = new PermissionManager({ UI_CONTROL: "prompt" })
    const gate = createGate({ permissions, leases, journal })
    const lease = leases.create({ scopes: ["UI_CONTROL"], ttlSeconds: 60, oneShot: true, createdBy: "operator" })

    const allowed = gate.check({
      action: "click",
      scopes: ["UI_CONTROL"],
      sessionId: "session-1",
      computerId: "local",
      leaseId: lease.id,
    })
    expect(allowed.allowed).toBe(true)
    expect(allowed.leaseId).toBe(lease.id)

    const denied = gate.check({ action: "click", scopes: ["UI_CONTROL"], sessionId: "session-1", computerId: "local" })
    expect(denied.allowed).toBe(false)
    expect(denied.status).toBe("permission_required")

    const records = readJournal(journal.path)
    expect(records).toHaveLength(2)
    expect(records[0]?.leaseId).toBe(lease.id)
    expect(records[0]?.origin).toBe("session")
    expect(records[0]?.action).toBe("click")
    expect(records[1]?.leaseId).toBeNull()
    expect(records[1]?.type).toBe("permission.required")
    expect(records.every((record) => typeof record.fingerprint === "string" && record.fingerprint.length === 64)).toBe(true)
  })

  test("desktop origin is allowed but still journaled", () => {
    const dir = tempDir()
    const journal = createJournalWriter({ file: join(dir, "events.jsonl") })
    const permissions = new PermissionManager({ UI_CONTROL: "denied" })
    const gate = createGate({ permissions, journal, leases: new LeaseStore({ file: join(dir, "leases.json") }) })

    const decision = gate.check({ action: "click", scopes: ["UI_CONTROL"], origin: "desktop" })
    expect(decision.allowed).toBe(true)
    const records = readJournal(journal.path)
    expect(records).toHaveLength(1)
    expect(records[0]?.origin).toBe("desktop")
    expect(records[0]?.mode).toBe("live")
  })

  test("a lease cannot lift an operator-denied scope", () => {
    const dir = tempDir()
    const leases = new LeaseStore({ file: join(dir, "leases.json"), allowSecrets: true })
    const permissions = new PermissionManager({ SECRETS: "denied" })
    const gate = createGate({ permissions, leases, journal: createJournalWriter({ file: join(dir, "events.jsonl") }) })
    const lease = leases.create({ scopes: ["SECRETS"], ttlSeconds: 60 })
    const decision = gate.check({ action: "credentials", scopes: ["SECRETS"], sessionId: "s", leaseId: lease.id })
    expect(decision.allowed).toBe(false)
    expect(decision.status).toBe("denied")
  })

  test("an expired lease does not bypass a prompt", () => {
    const dir = tempDir()
    let now = 1_000
    const leases = new LeaseStore({ file: join(dir, "leases.json"), now: () => now })
    const permissions = new PermissionManager({ UI_CONTROL: "prompt" }, "ask_destructive", { now: () => now })
    const gate = createGate({ permissions, leases, journal: createJournalWriter({ file: join(dir, "events.jsonl") }) })
    const lease = leases.create({ scopes: ["UI_CONTROL"], ttlSeconds: 10 })
    now += 11_000
    const decision = gate.check({ action: "click", scopes: ["UI_CONTROL"], sessionId: "s", leaseId: lease.id })
    expect(decision.allowed).toBe(false)
    expect(decision.status).toBe("permission_required")
  })
})
