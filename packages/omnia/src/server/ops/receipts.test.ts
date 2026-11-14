import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ReceiptStore } from "./receipts"

function tempDir() {
  return mkdtempSync(join(tmpdir(), "omnia-receipts-"))
}

describe("receipts", () => {
  test("aggregates gate decisions, actions, verifications, and model routes by turn", () => {
    const dir = tempDir()
    const store = new ReceiptStore({ directory: dir, now: () => 4_000 })
    store.recordGate({
      action: "run_command",
      allowed: true,
      status: "granted",
      required: ["PROCESS_EXECUTE"],
      missing: [],
      leaseId: "lease_1",
      sessionId: "session-1",
      computerId: "local",
      origin: "session",
      mode: "live",
      at: 1_000,
      metadata: { files: ["/tmp/a.txt"], command: "echo hi", app: "Terminal", window: "Kitty", intent: "fix the build" },
      resources: ["echo hi"],
    })
    store.observe({
      seq: 1,
      type: "action.requested",
      at: 1_500,
      serverId: "test",
      sessionId: "session-1",
      computerId: "local",
      data: { action: "run_command", requiredScopes: ["PROCESS_EXECUTE"] },
    })
    store.recordVerification({
      id: "verify_1",
      sessionId: "session-1",
      action: "run_command",
      status: "verified",
      reason: "exit code 0",
      evidence: { kind: "read-back", path: "/tmp/a.txt" },
      at: 2_000,
      source: "reported",
    })
    store.observe({
      seq: 2,
      type: "computer_use.routed",
      at: 2_500,
      serverId: "test",
      sessionId: "session-1",
      data: { provider: "local-vision", model: "ui-tars", local: true },
    })

    const receipt = store.receipt("session-1")
    expect(receipt.turns).toHaveLength(1)
    const turn = receipt.turns[0]!
    expect(turn.intent).toBe("fix the build")
    expect(turn.filesChanged).toEqual(["/tmp/a.txt"])
    expect(turn.commands).toEqual(["echo hi"])
    expect(turn.apps).toEqual(["Terminal"])
    expect(turn.windows).toEqual(["Kitty"])
    expect(turn.durationMs).toBe(1_500)
    expect(turn.permissions[0]?.leaseId).toBe("lease_1")
    expect(turn.permissions[0]?.allowed).toBe(true)
    expect(turn.verifications[0]?.status).toBe("verified")
    expect(turn.modelRoute).toEqual([{ provider: "local-vision", model: "ui-tars", route: "local" }])
    expect(turn.tokens).toEqual({ input: null, output: null, total: null })
    expect(turn.cost).toBeNull()

    const reloaded = new ReceiptStore({ directory: dir }).receipt("session-1")
    expect(reloaded.turns[0]?.filesChanged).toEqual(["/tmp/a.txt"])
    const continued = new ReceiptStore({ directory: dir })
    continued.recordGate({
      action: "click",
      allowed: true,
      status: "granted",
      required: ["UI_CONTROL"],
      missing: [],
      sessionId: "session-1",
      origin: "session",
      mode: "live",
      at: 2_600,
      metadata: {},
      resources: [],
    })
    expect(continued.receipt("session-1").turns).toHaveLength(1)
    expect(store.exportLines("session-1").length).toBe(5)
  })

  test("a long idle gap starts a new turn", () => {
    const dir = tempDir()
    const store = new ReceiptStore({ directory: dir })
    store.recordGate({
      action: "click",
      allowed: true,
      status: "granted",
      required: ["UI_CONTROL"],
      missing: [],
      sessionId: "s",
      origin: "session",
      mode: "live",
      at: 1_000,
      metadata: {},
      resources: [],
    })
    store.recordGate({
      action: "click",
      allowed: false,
      status: "permission_required",
      required: ["UI_CONTROL"],
      missing: ["UI_CONTROL"],
      sessionId: "s",
      origin: "session",
      mode: "live",
      at: 1_000_000,
      metadata: {},
      resources: [],
    })
    expect(store.receipt("s").turns).toHaveLength(2)
  })

  test("a caller turn id starts a new turn even inside the idle window", () => {
    const store = new ReceiptStore({ directory: tempDir() })
    const gate = (at: number, turnId?: string) => ({
      action: "click",
      allowed: true,
      status: "granted" as const,
      required: ["UI_CONTROL"] as const,
      missing: [] as const,
      sessionId: "s",
      origin: "session" as const,
      mode: "live" as const,
      at,
      metadata: turnId === undefined ? {} : { turnId },
      resources: [] as const,
    })
    store.recordGate(gate(1_000, "turn-a"))
    store.recordGate(gate(1_001, "turn-b"))
    store.recordGate(gate(1_002))
    const turns = store.receipt("s").turns
    expect(turns).toHaveLength(2)
    expect(turns[1]?.permissions).toHaveLength(2)
  })
})
