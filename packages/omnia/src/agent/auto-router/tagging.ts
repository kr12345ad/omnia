import type { ReasoningEffort } from "../../models/capabilities"
import type { ModelRequestInput } from "../../models/request"
import type { UsageEvent } from "../../enterprise/types"
import { autoModelKey, type RoutingDecision } from "./router"

// The fixed tool marker auto-routed usage rows carry. The Costs page filters
// on it and breaks down by the existing per-model buckets; no new accounting.
export const AUTO_ROUTED_TOOL = "auto-router" as const

export interface AutoCallTag {
  readonly model: string
  readonly effort: ReasoningEffort
  readonly reason: string
  readonly mode: "direct" | "fanout"
}

export const autoTag = (decision: Pick<RoutingDecision, "model" | "effort" | "reason">, mode: AutoCallTag["mode"]): AutoCallTag => ({
  model: autoModelKey(decision.model),
  effort: decision.effort,
  reason: decision.reason,
  mode,
})

// In Auto mode the router owns reasoning effort: any caller-supplied effort
// is dropped and replaced, so there is nothing for a thinking slider to set.
export function tagModelRequest(
  input: ModelRequestInput,
  decision: Pick<RoutingDecision, "model" | "effort" | "reason" | "kind">,
): ModelRequestInput {
  const auto = {
    routed: true,
    model: autoModelKey(decision.model),
    effort: decision.effort,
    kind: decision.kind,
    reason: decision.reason,
  }
  const metadata = { ...(input.metadata ?? {}), auto }
  const reasoning = decision.effort === "none" ? { enabled: false } : { enabled: true, effort: decision.effort }
  return { ...input, model: decision.model, metadata, reasoning }
}

// RunContext metadata is a string map, so the same tag travels flattened.
export function tagRunMetadata(
  metadata: Readonly<Record<string, string>> | undefined,
  decision: Pick<RoutingDecision, "model" | "effort">,
): Record<string, string> {
  return {
    ...metadata,
    "auto.routed": "true",
    "auto.model": autoModelKey(decision.model),
    "auto.effort": decision.effort,
  }
}

export interface AutoUsageInput {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costUsd: number
}

export interface AutoUsageIds {
  readonly userId: string
  readonly provider?: string
  readonly sessionId?: string
  readonly durationMs?: number
}

// Shapes a row for the existing usage store: the model column carries the
// routed model, the tool column carries the auto flag. Both survive the
// client usage ingest, so Costs breaks down auto-routed spend per model.
export function autoUsageFields(
  decision: Pick<RoutingDecision, "model">,
  usage: AutoUsageInput,
  ids: AutoUsageIds,
): Omit<UsageEvent, "id" | "at"> {
  return {
    userId: ids.userId,
    model: autoModelKey(decision.model),
    ...(ids.provider === undefined ? {} : { provider: ids.provider }),
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    tool: AUTO_ROUTED_TOOL,
    ...(ids.sessionId === undefined ? {} : { sessionId: ids.sessionId }),
    ...(ids.durationMs === undefined ? {} : { durationMs: ids.durationMs }),
  }
}

export function isAutoUsage(event: Pick<UsageEvent, "tool">): boolean {
  return event.tool === AUTO_ROUTED_TOOL
}
