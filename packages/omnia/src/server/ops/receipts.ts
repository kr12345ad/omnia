// Per-session receipts: a factual reconstruction of what happened, assembled
// from permission decisions, action events, verification records, model routes,
// watches and the provider ledger. Every fact is persisted as one JSONL line
// under ~/.local/share/omnia/receipts/ so a receipt survives a restart and can
// be exported without asking a model to summarize anything.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"
import { redactText } from "../../security/redaction"
import type { PermissionDecisionRecord } from "../permissions"
import type { ServerEvent } from "../events"
import type { ActionVerificationRecord } from "./verification"

export const RECEIPT_TURN_GAP_MS = 2 * 60 * 1000

export type ReceiptKind = "permission" | "action" | "verification" | "model" | "watch" | "turn"

export interface ReceiptRecord {
  readonly id: string
  readonly kind: ReceiptKind
  readonly sessionId: string
  readonly turn: number
  readonly at: number
  readonly action?: string
  readonly intent?: string
  readonly files?: readonly string[]
  readonly commands?: readonly string[]
  readonly app?: string
  readonly window?: string
  readonly status?: string
  readonly reason?: string
  readonly required?: readonly string[]
  readonly missing?: readonly string[]
  readonly leaseId?: string
  readonly origin?: string
  readonly turnId?: string
  readonly provider?: string
  readonly model?: string
  readonly route?: string
  readonly requests?: number
  readonly bytesIn?: number | null
  readonly bytesOut?: number | null
  readonly redactions?: number
  readonly tokensIn?: number | null
  readonly tokensOut?: number | null
  readonly cost?: number | null
  readonly evidence?: { readonly kind?: string; readonly ref?: string; readonly path?: string }
}

export interface ReceiptTurn {
  readonly index: number
  readonly startedAt: number
  readonly endedAt: number
  readonly durationMs: number
  readonly intent: string | null
  readonly filesChanged: readonly string[]
  readonly commands: readonly string[]
  readonly apps: readonly string[]
  readonly windows: readonly string[]
  readonly permissions: readonly {
    readonly action: string
    readonly allowed: boolean
    readonly status: string
    readonly required: readonly string[]
    readonly missing: readonly string[]
    readonly leaseId?: string
    readonly origin?: string
    readonly at: number
  }[]
  readonly verifications: readonly {
    readonly action: string
    readonly status: string
    readonly reason?: string
    readonly evidence?: { readonly kind?: string; readonly ref?: string; readonly path?: string }
    readonly at: number
  }[]
  readonly modelRoute: readonly { readonly provider: string; readonly model: string | null; readonly route: string }[]
  readonly tokens: { readonly input: number | null; readonly output: number | null; readonly total: number | null }
  readonly cost: number | null
  readonly actions: readonly { readonly action: string; readonly status?: string; readonly at: number }[]
}

export interface SessionReceipt {
  readonly sessionId: string
  readonly generatedAt: number
  readonly turns: readonly ReceiptTurn[]
}

export function defaultReceiptsDir(): string {
  return join(homedir(), ".local", "share", "omnia", "receipts")
}

function sessionFileName(sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 48) || "session"
  return `${safe}-${createHash("sha256").update(sessionId).digest("hex").slice(0, 12)}.jsonl`
}

function stringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const list = value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
  return list.length === 0 ? undefined : [...new Set(list)]
}

function clean(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const safe = redactText(value).trim()
  return safe.length === 0 ? undefined : safe.slice(0, 2000)
}

function isReceiptRecord(value: unknown): value is ReceiptRecord {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.id === "string" && typeof record.sessionId === "string" && typeof record.turn === "number"
}

export class ReceiptStore {
  private readonly directory: string
  private readonly now: () => number
  private readonly records = new Map<string, ReceiptRecord[]>()
  private readonly turnState = new Map<string, { turn: number; lastAt: number }>()
  private readonly turnIds = new Map<string, string>()
  private sequence = 0

  constructor(options: { directory?: string; now?: () => number } = {}) {
    this.directory = options.directory ?? process.env.OMNIA_RECEIPTS_DIR ?? defaultReceiptsDir()
    this.now = options.now ?? Date.now
  }

  recordGate(record: PermissionDecisionRecord): void {
    const metadata = record.metadata
    const command = typeof metadata.command === "string" ? metadata.command : undefined
    this.append({
      kind: "permission",
      sessionId: record.sessionId ?? "global",
      at: record.at,
      action: record.action,
      status: record.status,
      ...(record.reason === undefined ? {} : { reason: record.reason }),
      required: record.required,
      missing: record.missing,
      ...(record.leaseId === undefined ? {} : { leaseId: record.leaseId }),
      origin: record.origin,
      files: stringList(metadata.files) ?? stringList(metadata.paths),
      commands: command === undefined ? undefined : [command],
      app: typeof metadata.app === "string" ? metadata.app : record.app,
      window: typeof metadata.window === "string" ? metadata.window : undefined,
      intent: typeof metadata.intent === "string" ? metadata.intent : undefined,
      turnId: typeof metadata.turnId === "string" ? metadata.turnId : undefined,
    })
  }

  recordVerification(record: ActionVerificationRecord): void {
    this.append({
      kind: "verification",
      sessionId: record.sessionId,
      at: record.at,
      action: record.action,
      status: record.status,
      ...(record.reason === undefined ? {} : { reason: record.reason }),
      ...(record.evidence === undefined ? {} : { evidence: record.evidence }),
    })
  }

  recordModel(input: {
    readonly sessionId: string
    readonly provider: string
    readonly model?: string | null
    readonly route?: string
    readonly requests?: number
    readonly bytesIn?: number | null
    readonly bytesOut?: number | null
    readonly redactions?: number
    readonly tokensIn?: number | null
    readonly tokensOut?: number | null
    readonly cost?: number | null
    readonly at?: number
  }): void {
    this.append({
      kind: "model",
      sessionId: input.sessionId,
      at: input.at ?? this.now(),
      provider: input.provider,
      model: input.model ?? undefined,
      route: input.route,
      requests: input.requests,
      bytesIn: input.bytesIn,
      bytesOut: input.bytesOut,
      redactions: input.redactions,
      tokensIn: input.tokensIn,
      tokensOut: input.tokensOut,
      cost: input.cost,
    })
  }

  observe(event: ServerEvent): void {
    if (event.sessionId === undefined) return
    const data = event.data ?? {}
    if (event.type === "session.attached") {
      this.append({ kind: "turn", sessionId: event.sessionId, at: event.at })
      return
    }
    if (event.type === "action.requested") {
      const action = typeof data.action === "string" ? data.action : "action"
      this.append({
        kind: "action",
        sessionId: event.sessionId,
        at: event.at,
        action,
        status: "requested",
        required: stringList(data.requiredScopes),
        ...(typeof data.app === "string" ? { app: data.app } : {}),
        ...(typeof data.window === "string" ? { window: data.window } : {}),
        ...(typeof data.intent === "string" ? { intent: data.intent } : {}),
      })
      return
    }
    if (event.type === "action.verified" || event.type === "action.completed" || event.type === "action.failed") {
      const action = typeof data.action === "string" ? data.action : "action"
      this.append({
        kind: "action",
        sessionId: event.sessionId,
        at: event.at,
        action,
        status: event.type === "action.verified" ? "verified" : event.type === "action.failed" ? "failed" : "completed",
        ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
        ...(typeof data.summary === "string" ? { reason: data.summary } : {}),
      })
      return
    }
    if (event.type === "computer_use.routed" || event.type === "computer_use.analyzed" || event.type === "computer_use.executed") {
      const provider = typeof data.provider === "string" ? data.provider : undefined
      if (provider === undefined || provider === "none") return
      this.append({
        kind: "model",
        sessionId: event.sessionId,
        at: event.at,
        provider,
        ...(typeof data.model === "string" ? { model: data.model } : {}),
        route: data.local === true ? "local" : data.local === false ? "cloud" : "unknown",
        ...(typeof data.action === "string" ? { action: data.action } : {}),
      })
      return
    }
    if (event.type === "watch.triggered") {
      this.append({
        kind: "watch",
        sessionId: event.sessionId,
        at: event.at,
        action: "watch.triggered",
        status: "triggered",
        ...(typeof data.watchId === "string" ? { intent: data.watchId } : {}),
      })
      return
    }
    if (event.type === "superskill.called") {
      const skill = typeof data.superskill === "string" ? data.superskill : "superskill"
      const method = typeof data.method === "string" ? data.method : "call"
      this.append({ kind: "action", sessionId: event.sessionId, at: event.at, action: `${skill}.${method}`, status: "called" })
    }
  }

  receipt(sessionId: string): SessionReceipt {
    const records = this.entries(sessionId)
    const grouped = new Map<number, ReceiptRecord[]>()
    for (const record of records) {
      const list = grouped.get(record.turn) ?? []
      list.push(record)
      grouped.set(record.turn, list)
    }
    const turns = [...grouped.entries()]
      .sort(([left], [right]) => left - right)
      .map(([index, entries]): ReceiptTurn => {
        const permissions = entries
          .filter((entry) => entry.kind === "permission")
          .map((entry) => ({
            action: entry.action ?? "unknown",
            allowed: entry.status === "granted",
            status: entry.status ?? "unknown",
            required: entry.required ?? [],
            missing: entry.missing ?? [],
            ...(entry.leaseId === undefined ? {} : { leaseId: entry.leaseId }),
            ...(entry.origin === undefined ? {} : { origin: entry.origin }),
            at: entry.at,
          }))
        const verifications = entries
          .filter((entry) => entry.kind === "verification")
          .map((entry) => ({
            action: entry.action ?? "unknown",
            status: entry.status ?? "unverified",
            ...(entry.reason === undefined ? {} : { reason: entry.reason }),
            ...(entry.evidence === undefined ? {} : { evidence: entry.evidence }),
            at: entry.at,
          }))
        const model = entries.filter((entry) => entry.kind === "model")
        const tokens = model.reduce<{ input: number | null; output: number | null }>(
          (total, entry) => ({
            input: total.input === null || entry.tokensIn === undefined || entry.tokensIn === null ? null : total.input + entry.tokensIn,
            output: total.output === null || entry.tokensOut === undefined || entry.tokensOut === null ? null : total.output + entry.tokensOut,
          }),
          { input: 0, output: 0 },
        )
        const cost = model.every((entry) => typeof entry.cost === "number")
          ? model.reduce((total, entry) => total + (entry.cost ?? 0), 0)
          : null
        const actions = entries
          .filter((entry) => entry.kind === "action")
          .map((entry) => ({
            action: entry.action ?? "unknown",
            ...(entry.status === undefined ? {} : { status: entry.status }),
            at: entry.at,
          }))
        return {
          index,
          startedAt: entries[0]!.at,
          endedAt: entries.at(-1)!.at,
          durationMs: Math.max(0, entries.at(-1)!.at - entries[0]!.at),
          intent: entries.flatMap((entry) => (entry.intent === undefined ? [] : [entry.intent]))[0] ?? null,
          filesChanged: [...new Set(entries.flatMap((entry) => entry.files ?? []))],
          commands: [...new Set(entries.flatMap((entry) => entry.commands ?? []))],
          apps: [...new Set(entries.flatMap((entry) => (entry.app === undefined ? [] : [entry.app])))],
          windows: [...new Set(entries.flatMap((entry) => (entry.window === undefined ? [] : [entry.window])))],
          permissions,
          verifications,
          modelRoute: [
            ...new Map(
              model
                .filter((entry) => entry.provider !== undefined)
                .map((entry) => [
                  `${entry.provider}\u0000${entry.model ?? ""}\u0000${entry.route ?? "unknown"}`,
                  { provider: entry.provider!, model: entry.model ?? null, route: entry.route ?? "unknown" },
                ]),
            ).values(),
          ],
          tokens: {
            input: tokens.input,
            output: tokens.output,
            total: tokens.input === null || tokens.output === null ? null : tokens.input + tokens.output,
          },
          cost,
          actions,
        }
      })
    return { sessionId, generatedAt: this.now(), turns }
  }

  exportLines(sessionId: string): string[] {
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
  }

  private append(record: Omit<ReceiptRecord, "id" | "turn">): void {
    const sessionId = record.sessionId
    const state = this.turnState.get(sessionId)
    const lastTurnId = this.turnIds.get(sessionId)
    const explicitTurn = record.turnId
    const startsTurn =
      state === undefined ||
      record.kind === "turn" ||
      (explicitTurn !== undefined && explicitTurn !== lastTurnId) ||
      record.at - state.lastAt > RECEIPT_TURN_GAP_MS
    const turn = startsTurn ? (state?.turn ?? 0) + 1 : state.turn
    this.turnState.set(sessionId, { turn, lastAt: record.at })
    if (explicitTurn !== undefined) this.turnIds.set(sessionId, explicitTurn)
    if (record.kind === "turn") return
    const complete: ReceiptRecord = {
      id: `receipt_${record.at.toString(36)}_${(this.sequence += 1).toString(36)}`,
      ...record,
      turn,
      ...(record.reason === undefined ? {} : { reason: clean(record.reason) }),
      ...(record.intent === undefined ? {} : { intent: clean(record.intent) }),
      files: record.files?.map((file) => clean(file)).filter((file): file is string => file !== undefined),
      commands: record.commands?.map((command) => clean(command)).filter((command): command is string => command !== undefined),
    }
    const existing = this.records.get(sessionId) ?? this.load(sessionId)
    existing.push(complete)
    this.records.set(sessionId, existing)
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      appendFileSync(this.file(sessionId), `${JSON.stringify(complete)}\n`, { mode: 0o600 })
    } catch {
      // Receipt persistence must never fail the action that produced it.
    }
  }

  private entries(sessionId: string): ReceiptRecord[] {
    return [...(this.records.get(sessionId) ?? this.load(sessionId))].sort((left, right) => left.at - right.at)
  }

  private file(sessionId: string): string {
    return join(this.directory, sessionFileName(sessionId))
  }

  private load(sessionId: string): ReceiptRecord[] {
    const file = this.file(sessionId)
    if (!existsSync(file)) return []
    let text: string
    try {
      text = readFileSync(file, "utf8")
    } catch {
      return []
    }
    const records = text
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .flatMap((line): ReceiptRecord[] => {
        try {
          const parsed: unknown = JSON.parse(line)
          return isReceiptRecord(parsed) ? [parsed] : []
        } catch {
          return []
        }
      })
    const last = records.at(-1)
    const lastTurnId = records.findLast((record) => record.turnId !== undefined)?.turnId
    if (last !== undefined && !this.turnState.has(sessionId)) {
      this.turnState.set(sessionId, { turn: last.turn, lastAt: last.at })
    }
    if (lastTurnId !== undefined && !this.turnIds.has(sessionId)) this.turnIds.set(sessionId, lastTurnId)
    return records
  }
}
