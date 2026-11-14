// Process-local composition of the ops stores, keyed by the server's EventBus.
// The server already owns one EventBus per instance, so this keeps the API
// routes and the ComputerManager on the same lease/receipt/journal view without
// threading a new dependency through every constructor. File locations honor
// the usual OMNIA_* overrides and otherwise use ~/.local/share/omnia.
import { AuditTrail } from "../../security/audit"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import type { EventBus } from "../events"
import type { Gate } from "../gate"
import { createGate } from "../gate"
import { createJournalWriter, type JournalWriter } from "../journal"
import type { PermissionManager } from "../permissions"
import { LedgerStore } from "./ledger"
import { LeaseStore } from "./leases"
import { ReceiptStore } from "./receipts"
import { VerificationStore } from "./verification"
import { WatchStore } from "./watches"

export interface OpsRuntime {
  readonly leases: LeaseStore
  readonly journal: JournalWriter
  readonly trail: AuditTrail
  readonly receipts: ReceiptStore
  readonly ledger: LedgerStore
  readonly verifications: VerificationStore
  readonly watches: WatchStore
  attachToPermissions(permissions: PermissionManager): void
  gateFor(permissions: PermissionManager): Gate
  pollWatches(): Promise<void>
  stop(): void
}

const runtimes = new WeakMap<EventBus, OpsRuntime>()

// Production keeps the documented ~/.local/share/omnia locations. A test run
// gets one temp tree per process so the suite never writes into a developer's
// real leases, journal, receipts, or watches. Explicit OMNIA_* overrides win in
// both cases.
function opsDataDir(): string {
  if (process.env.OMNIA_DATA_DIR !== undefined && process.env.OMNIA_DATA_DIR.length > 0) return process.env.OMNIA_DATA_DIR
  if (process.env.NODE_ENV === "test") return join(tmpdir(), "omnia-ops-test", String(process.pid))
  return join(homedir(), ".local", "share", "omnia")
}

export function opsFor(input: { events: EventBus; now?: () => number }): OpsRuntime {
  const existing = runtimes.get(input.events)
  if (existing !== undefined) return existing
  const now = input.now ?? Date.now
  const dataDir = opsDataDir()
  const journal = createJournalWriter({
    file: process.env.OMNIA_JOURNAL_FILE ?? join(dataDir, "journal", "events.jsonl"),
  })
  const leases = new LeaseStore({
    file: process.env.OMNIA_LEASES_FILE ?? join(dataDir, "leases.json"),
    now,
  })
  const trail = new AuditTrail()
  const receipts = new ReceiptStore({
    directory: process.env.OMNIA_RECEIPTS_DIR ?? join(dataDir, "receipts"),
    now,
  })
  const ledger = new LedgerStore({
    directory: process.env.OMNIA_LEDGER_DIR ?? join(dataDir, "ledger"),
    now,
  })
  const verifications = new VerificationStore({
    events: input.events,
    now,
    onRecord: (record) => receipts.recordVerification(record),
  })
  const watches = new WatchStore({
    file: process.env.OMNIA_WATCHES_FILE ?? join(dataDir, "watches.json"),
    now,
    events: input.events,
  })
  const gates = new WeakMap<PermissionManager, Gate>()
  let timer: ReturnType<typeof setInterval> | undefined

  input.events.subscribe((event) => {
    if (event.type === "server.stopped") {
      runtime.stop()
      return
    }
    if (event.type !== "action.verification") verifications.observe(event)
    receipts.observe(event)
    ledger.observe(event)
  })

  const runtime: OpsRuntime = {
    leases,
    journal,
    trail,
    receipts,
    ledger,
    verifications,
    watches,
    attachToPermissions(permissions) {
      permissions.attachAudit({
        leases,
        journal,
        trail,
        onDecision: (record) => {
          receipts.recordGate(record)
        },
      })
    },
    gateFor(permissions) {
      const existingGate = gates.get(permissions)
      if (existingGate !== undefined) return existingGate
      runtime.attachToPermissions(permissions)
      const gate = createGate({ permissions, leases, journal, trail, events: input.events, now })
      gates.set(permissions, gate)
      return gate
    },
    async pollWatches() {
      await watches.poll()
    },
    stop() {
      if (timer !== undefined) clearInterval(timer)
      runtimes.delete(input.events)
    },
  }
  runtimes.set(input.events, runtime)
  timer = setInterval(() => void watches.poll().catch(() => undefined), 1000)
  // A watch poll must not keep a short-lived CLI or test process alive.
  if (typeof timer === "object" && timer !== null && "unref" in timer) timer.unref()
  return runtime
}
