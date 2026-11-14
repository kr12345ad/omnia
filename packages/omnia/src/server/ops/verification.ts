// Post-action verification records. The computer-use manager already computes a
// verification verdict (verified / unverified) for every action and emits it on
// action.verified/completed/failed. This module aggregates those events into a
// durable-enough receipt view and also accepts an explicit report from the
// agent or driver through POST /v1/ops/verify. A record is factual: it says what
// was checked, the verdict, and where the evidence lives; it never upgrades an
// unverified action to verified.
import type { EventBus, ServerEvent } from "../events"

export type VerificationState = "verified" | "failed" | "unverified"

export interface VerificationEvidence {
  readonly kind?: string
  readonly ref?: string
  readonly path?: string
}

export interface ActionVerificationRecord {
  readonly id: string
  readonly sessionId: string
  readonly computerId?: string
  readonly action: string
  readonly status: VerificationState
  readonly reason?: string
  readonly evidence?: VerificationEvidence
  readonly at: number
  readonly source: "event" | "reported"
}

export interface VerificationReportInput {
  readonly sessionId: string
  readonly computerId?: string
  readonly action: string
  readonly status: VerificationState
  readonly reason?: string
  readonly evidence?: VerificationEvidence
}

let verificationSequence = 0

function isVerificationState(value: unknown): value is VerificationState {
  return value === "verified" || value === "failed" || value === "unverified"
}

export class VerificationStore {
  private readonly records = new Map<string, ActionVerificationRecord[]>()
  private readonly now: () => number
  private readonly events: EventBus | undefined
  private readonly onRecord: ((record: ActionVerificationRecord) => void) | undefined

  constructor(options: {
    events?: EventBus
    now?: () => number
    onRecord?: (record: ActionVerificationRecord) => void
  } = {}) {
    this.now = options.now ?? Date.now
    this.events = options.events
    this.onRecord = options.onRecord
  }

  record(input: VerificationReportInput): ActionVerificationRecord {
    const at = this.now()
    const record: ActionVerificationRecord = {
      id: `verify_${at.toString(36)}_${(verificationSequence += 1).toString(36)}`,
      sessionId: input.sessionId,
      ...(input.computerId === undefined ? {} : { computerId: input.computerId }),
      action: input.action,
      status: input.status,
      ...(input.reason === undefined ? {} : { reason: input.reason.slice(0, 1000) }),
      ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      at,
      source: "reported",
    }
    this.store(record)
    this.events?.emit("action.verification", {
      sessionId: record.sessionId,
      ...(record.computerId === undefined ? {} : { computerId: record.computerId }),
      data: { verification: record },
    })
    return record
  }

  observe(event: ServerEvent): void {
    if (event.sessionId === undefined) return
    const data = event.data ?? {}
    if (event.type === "action.verified" || event.type === "action.completed" || event.type === "action.failed") {
      const reported = data.verification
      const status =
        event.type === "action.failed"
          ? "failed"
          : isVerificationState(reported)
            ? reported
            : event.type === "action.verified"
              ? "verified"
              : "unverified"
      const action = typeof data.action === "string" && data.action.length > 0 ? data.action : "unknown"
      const record: ActionVerificationRecord = {
        id: `verify_${event.at.toString(36)}_${event.seq.toString(36)}`,
        sessionId: event.sessionId,
        ...(event.computerId === undefined ? {} : { computerId: event.computerId }),
        action,
        status,
        ...(typeof data.reason === "string" ? { reason: data.reason.slice(0, 1000) } : {}),
        ...(typeof data.summary === "string" ? { reason: data.summary.slice(0, 1000) } : {}),
        ...(typeof data.target === "string" ? { evidence: { ref: data.target } } : {}),
        at: event.at,
        source: "event",
      }
      this.store(record)
      return
    }
    if (event.type === "computer_use.executed") {
      const action = typeof data.action === "string" && data.action.length > 0 ? data.action : "computer_use"
      const record: ActionVerificationRecord = {
        id: `verify_${event.at.toString(36)}_${event.seq.toString(36)}`,
        sessionId: event.sessionId,
        ...(event.computerId === undefined ? {} : { computerId: event.computerId }),
        action,
        status: data.verified === true ? "verified" : "unverified",
        ...(typeof data.reason === "string" ? { reason: data.reason.slice(0, 1000) } : {}),
        at: event.at,
        source: "event",
      }
      this.store(record)
    }
  }

  list(sessionId: string): ActionVerificationRecord[] {
    return [...(this.records.get(sessionId) ?? [])].sort((left, right) => left.at - right.at)
  }

  private store(record: ActionVerificationRecord): void {
    const existing = this.records.get(record.sessionId) ?? []
    const duplicate = existing.some(
      (entry) =>
        entry.at === record.at &&
        entry.action === record.action &&
        entry.status === record.status &&
        entry.source === record.source,
    )
    if (duplicate) return
    existing.push(record)
    // Keep a bounded in-memory view; the receipt log is the durable record.
    if (existing.length > 2000) existing.splice(0, existing.length - 2000)
    this.records.set(record.sessionId, existing)
    this.onRecord?.(record)
  }
}
