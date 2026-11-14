import type { EventBus } from "../events"
import {
  create,
  createApprovalHandler,
  type ApprovalHandler,
  type ApprovalLinkPayload,
  type CreateApprovalLinkInput,
  type CreatedApprovalLink,
} from "../approval-links"

// One handler instance per event bus is what enforces single use: the token's
// consumed set lives inside the handler. The secret is the server token by
// default, so a link cannot survive a token rotation.
const handlers = new WeakMap<EventBus, ApprovalHandler>()
const decisions: ApprovalDecision[] = []

export interface ApprovalDecision extends Record<string, unknown> {
  readonly requestID: string
  readonly sessionID: string
  readonly kind: "permission" | "question"
  readonly decision: "approve" | "deny" | "answer"
  readonly answer?: string
  readonly at: number
}

export function drainApprovalDecisions(): ApprovalDecision[] {
  return decisions.splice(0, decisions.length)
}

export const APPROVAL_PUBLIC_PATH = "/v1/approve"

export function approvalHandlerFor(events: EventBus, secret: string): ApprovalHandler {
  const existing = handlers.get(events)
  if (existing !== undefined) return existing
  const handler = createApprovalHandler({
    secret,
    path: APPROVAL_PUBLIC_PATH,
    callbacks: {
      approve(payload) {
        decide(events, payload, "approve")
      },
      deny(payload) {
        decide(events, payload, "deny")
      },
      answer(payload, answer) {
        decide(events, payload, "answer", answer)
      },
    },
  })
  handlers.set(events, handler)
  return handler
}

export function createApprovalLink(
  input: Omit<CreateApprovalLinkInput, "secret"> & { secret: string },
): CreatedApprovalLink {
  return create(input)
}

function decide(
  events: EventBus,
  payload: ApprovalLinkPayload,
  decision: "approve" | "deny" | "answer",
  answer?: string,
) {
  const record: ApprovalDecision = {
    requestID: payload.requestID,
    sessionID: payload.sessionID,
    kind: payload.kind,
    decision,
    ...(answer === undefined ? {} : { answer }),
    at: Date.now(),
  }
  decisions.push(record)
  events.emit("approval.decided", { sessionId: payload.sessionID, data: record })
}
