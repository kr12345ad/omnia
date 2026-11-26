import { autoTag, type AutoCallTag } from "./tagging"
import { routeHeuristically, routeWithModel, type ModelRef } from "./router"
import type { AvailableModel } from "./models"

export interface AutoRunOptions {
  readonly enabled: boolean
  readonly available?: readonly AvailableModel[]
  // Single short classification call bound by the host to the user's
  // configured default model. Absent means pure heuristics, no network.
  readonly classify?: (prompt: string) => Promise<string>
}

export interface ResolvedAutoRun {
  readonly model?: ModelRef
  readonly tag?: AutoCallTag
}

// Auto mode for the headless runner: the router picks the executor model and
// the tag records what it chose for upstream cost attribution. Without a model
// catalog there is nothing to choose from, so the call passes through
// unchanged. Multi-part fan-out stays with delegation-capable hosts via
// planDelegations; a headless turn always runs as one direct turn.
export async function resolveAutoRun(
  prompt: string,
  model: ModelRef | undefined,
  auto: AutoRunOptions | undefined,
): Promise<ResolvedAutoRun> {
  if (auto?.enabled !== true) return { model }
  const available = auto.available ?? []
  if (available.length === 0) return { model }
  if (auto.classify === undefined) {
    const decision = routeHeuristically(prompt, available, model)
    return { model: decision.model, tag: autoTag(decision, "direct") }
  }
  const decision = await routeWithModel(prompt, available, {
    classify: auto.classify,
    ...(model === undefined ? {} : { fallback: model }),
  })
  return { model: decision.model, tag: autoTag(decision, "direct") }
}
