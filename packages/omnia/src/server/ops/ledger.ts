// Per-session provider/network ledger. It records only what the server
// actually knows: the provider and model a computer-use route selected, whether
// that route is local or cloud, how many requests were made, byte counts when a
// caller reports them, and how many secret redactions occurred. Unknown fields
// stay null rather than being guessed, so the ledger can never claim zero
// egress for a request whose size was never measured.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"
import type { ServerEvent } from "../events"

export type LedgerRoute = "local" | "cloud" | "unknown"

export interface LedgerRecordInput {
  readonly sessionId: string
  readonly provider: string
  readonly model?: string
  readonly route?: LedgerRoute
  readonly requests?: number
  readonly bytesIn?: number | null
  readonly bytesOut?: number | null
  readonly redactions?: number
  readonly at?: number
}

export interface LedgerEntry {
  readonly id: string
  readonly sessionId: string
  readonly provider: string
  readonly model: string | null
  readonly route: LedgerRoute
  readonly requests: number
  readonly bytesIn: number | null
  readonly bytesOut: number | null
  readonly redactions: number
  readonly at: number
}

export interface LedgerSummary {
  readonly provider: string
  readonly model: string | null
  readonly route: LedgerRoute
  readonly requests: number
  readonly bytesIn: number | null
  readonly bytesOut: number | null
  readonly redactions: number
  readonly firstAt: number
  readonly lastAt: number
}

export function defaultLedgerDir(): string {
  return join(homedir(), ".local", "share", "omnia", "ledger")
}

function sessionFileName(sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 48) || "session"
  return `${safe}-${createHash("sha256").update(sessionId).digest("hex").slice(0, 12)}.jsonl`
}

function isLedgerEntry(value: unknown): value is LedgerEntry {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.id === "string" && typeof entry.sessionId === "string" && typeof entry.provider === "string"
}

export class LedgerStore {
  private readonly directory: string
  private readonly now: () => number
  private readonly entries = new Map<string, LedgerEntry[]>()
  private sequence = 0

  constructor(options: { directory?: string; now?: () => number } = {}) {
    this.directory = options.directory ?? process.env.OMNIA_LEDGER_DIR ?? defaultLedgerDir()
    this.now = options.now ?? Date.now
  }

  record(input: LedgerRecordInput): LedgerEntry {
    const at = input.at ?? this.now()
    const entry: LedgerEntry = {
      id: `ledger_${at.toString(36)}_${(this.sequence += 1).toString(36)}`,
      sessionId: input.sessionId,
      provider: input.provider,
      model: input.model ?? null,
      route: input.route ?? "unknown",
      requests: input.requests ?? 1,
      bytesIn: input.bytesIn ?? null,
      bytesOut: input.bytesOut ?? null,
      redactions: input.redactions ?? 0,
      at,
    }
    const existing = this.entries.get(input.sessionId) ?? this.load(input.sessionId)
    existing.push(entry)
    this.entries.set(input.sessionId, existing)
    this.persist(entry)
    return entry
  }

  observe(event: ServerEvent): void {
    if (event.sessionId === undefined) return
    const data = event.data ?? {}
    if (event.type !== "computer_use.routed" && event.type !== "computer_use.analyzed" && event.type !== "computer_use.executed") return
    const provider = typeof data.provider === "string" ? data.provider : undefined
    if (provider === undefined || provider === "none") return
    const model = typeof data.model === "string" ? data.model : undefined
    const route = data.local === true ? "local" : data.local === false ? "cloud" : "unknown"
    this.record({
      sessionId: event.sessionId,
      provider,
      ...(model === undefined ? {} : { model }),
      route,
      at: event.at,
    })
  }

  list(sessionId: string): LedgerEntry[] {
    return [...(this.entries.get(sessionId) ?? this.load(sessionId))].sort((left, right) => left.at - right.at)
  }

  summary(sessionId: string): LedgerSummary[] {
    const grouped = new Map<string, LedgerEntry[]>()
    for (const entry of this.list(sessionId)) {
      const key = `${entry.provider}\u0000${entry.model ?? ""}\u0000${entry.route}`
      const list = grouped.get(key) ?? []
      list.push(entry)
      grouped.set(key, list)
    }
    return [...grouped.values()].map((entries) => {
      const first = entries[0]!
      return {
        provider: first.provider,
        model: first.model,
        route: first.route,
        requests: entries.reduce((total, entry) => total + entry.requests, 0),
        // A total is only meaningful when every contribution was measured.
        bytesIn: entries.every((entry) => entry.bytesIn !== null)
          ? entries.reduce((total, entry) => total + (entry.bytesIn ?? 0), 0)
          : null,
        bytesOut: entries.every((entry) => entry.bytesOut !== null)
          ? entries.reduce((total, entry) => total + (entry.bytesOut ?? 0), 0)
          : null,
        redactions: entries.reduce((total, entry) => total + entry.redactions, 0),
        firstAt: first.at,
        lastAt: entries.at(-1)!.at,
      }
    })
  }

  private file(sessionId: string): string {
    return join(this.directory, sessionFileName(sessionId))
  }

  private load(sessionId: string): LedgerEntry[] {
    const file = this.file(sessionId)
    if (!existsSync(file)) return []
    let text: string
    try {
      text = readFileSync(file, "utf8")
    } catch {
      return []
    }
    return text
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .flatMap((line): LedgerEntry[] => {
        try {
          const parsed: unknown = JSON.parse(line)
          return isLedgerEntry(parsed) ? [parsed] : []
        } catch {
          return []
        }
      })
  }

  private persist(entry: LedgerEntry): void {
    try {
      mkdirSync(dirname(this.file(entry.sessionId)), { recursive: true, mode: 0o700 })
      appendFileSync(this.file(entry.sessionId), `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    } catch {
      // A ledger write failure must never break the action or the event bus.
    }
  }
}
