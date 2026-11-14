// The single permission gate. Every caller that acts on the machine should ask
// this before dispatch: it applies the durable lease store, records one journal
// line per decision, and emits the decision on the event bus. The frozen v27
// interface is preserved; leases are resolved through PermissionManager so a
// direct permissions.evaluate call cannot bypass a lease decision.
import type { AuditTrail } from "../security/audit"
import type { EventBus } from "./events"
import type { JournalWriter } from "./journal"
import {
  requiredScopesForAction,
  type OmniaScope,
  type PermissionDecision,
  type PermissionManager,
} from "./permissions"
import type { LeaseStore } from "./ops/leases"

export type GateOrigin = "session" | "desktop" | "remote"
export type GateMode = "live" | "simulate"

export interface GateRequest {
  readonly action: string
  readonly scopes?: readonly OmniaScope[] // default: requiredScopesForAction(action)
  readonly sessionId?: string
  readonly computerId?: string
  readonly app?: string
  readonly approval?: {
    readonly approved?: boolean
    readonly approvedBy?: string
    readonly scopes?: readonly OmniaScope[]
    readonly fingerprint?: string
  }
  readonly leaseId?: string
  readonly origin?: GateOrigin // default: sessionId ? "session" : "desktop"
  readonly mode?: GateMode // default: "live"
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface GateDecision extends PermissionDecision {
  readonly leaseId?: string
}

export interface Gate {
  check(request: GateRequest): GateDecision
}

export function createGate(options: {
  permissions: PermissionManager
  leases?: LeaseStore
  journal?: JournalWriter
  trail?: AuditTrail
  events?: EventBus
  now?: () => number
}): Gate {
  // The gate owns the audit wiring when it is the composition root; a runtime
  // that already attached the same stores keeps its first attachment.
  options.permissions.attachAudit({
    ...(options.leases === undefined ? {} : { leases: options.leases }),
    ...(options.journal === undefined ? {} : { journal: options.journal }),
    ...(options.trail === undefined ? {} : { trail: options.trail }),
  })
  return {
    check(request) {
      const required = request.scopes ?? requiredScopesForAction(request.action)
      const origin = request.origin ?? (request.sessionId === undefined ? "desktop" : "session")
      const mode = request.mode ?? "live"
      const decision =
        origin === "desktop" && request.leaseId === undefined
          ? options.permissions.recordDecision(
              {
                allowed: true,
                status: "granted" as const,
                required,
                missing: [],
                reason: "Desktop origin is the approver.",
              },
              required,
              {
                ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
                action: request.action,
                origin,
                mode,
                ...(request.metadata === undefined ? {} : { metadata: request.metadata }),
              },
              origin,
            )
          : options.permissions.evaluate(required, {
              ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
              ...(request.approval === undefined ? {} : { approval: request.approval }),
              ...(request.leaseId === undefined ? {} : { leaseId: request.leaseId }),
              ...(request.computerId === undefined ? {} : { computerId: request.computerId }),
              ...(request.app === undefined ? {} : { app: request.app }),
              action: request.action,
              origin,
              mode,
              ...(request.metadata === undefined ? {} : { metadata: request.metadata }),
            })
      options.events?.emit("permission.decided", {
        ...(request.computerId === undefined ? {} : { computerId: request.computerId }),
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        data: {
          action: request.action,
          allowed: decision.allowed,
          status: decision.status,
          required: [...required],
          missing: [...decision.missing],
          origin,
          mode,
          ...(decision.leaseId === undefined ? {} : { leaseId: decision.leaseId }),
          ...(decision.reason === undefined ? {} : { reason: decision.reason }),
        },
      })
      return decision
    },
  }
}
