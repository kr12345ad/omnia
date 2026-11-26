import type { ReasoningEffort } from "../../models/capabilities"
import { createDelegation, defaultParentScope, type DelegationContract, type DelegationScope } from "../delegation"
import type { RunContext } from "../contracts"
import { classifyHeuristically, effortFor, routeWithModel, type ModelClassifier, type ModelRef, type TaskKind } from "./router"
import { pickCheap, pickStrong, type AvailableModel } from "./models"

export interface PlannedSubtask {
  readonly index: number
  readonly title: string
  readonly prompt: string
  readonly kind: TaskKind
  readonly model: ModelRef
  readonly effort: ReasoningEffort
}

export type AutoPlan =
  | { readonly mode: "direct"; readonly decision: PlannedSubtask }
  | { readonly mode: "fanout"; readonly subtasks: readonly PlannedSubtask[] }

export interface PlanOptions {
  readonly fallback?: ModelRef
  readonly maxSubtasks?: number
}

const LIST_ITEM = /^\s*(?:\d+[.)\-:]|[-*•])\s+\S/
const CONJUNCTION = /\s+(?:and then|then|plus|also|afterwards|followed by)\s+|\s*;\s*/i

// Multi-part jobs split on numbered/bulleted lists first, then on sequencing
// conjunctions. Parts shorter than a real instruction stay glued together.
export function splitTask(task: string, maxParts = 4): string[] {
  const text = task.trim()
  if (text.length === 0) return []
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0)
  const items = lines.filter((line) => LIST_ITEM.test(line))
  if (items.length >= 2) {
    const cleaned = items.map((item) => item.replace(/^\s*(?:\d+[.)\-:]|[-*•])\s+/, "").trim())
    if (cleaned.every((item) => item.length >= 8)) return cleaned.slice(0, Math.max(1, maxParts))
  }
  const parts = text
    .split(CONJUNCTION)
    .map((part) => part.trim())
    .filter((part) => part.length >= 12)
  if (parts.length >= 2) return parts.slice(0, Math.max(1, maxParts))
  return [text]
}

function routePart(prompt: string, title: string, index: number, available: readonly AvailableModel[], fallback?: ModelRef): PlannedSubtask {
  const kind = classifyHeuristically(prompt)
  const cheap = kind === "trivial" || kind === "summary" || kind === "chat"
  const picked = cheap ? pickCheap(available) : pickStrong(available)
  if (picked === undefined) {
    if (fallback === undefined) throw new Error("Auto routing needs at least one available model.")
    return { index, title, prompt, kind, model: fallback, effort: effortFor(kind) }
  }
  return {
    index,
    title,
    prompt,
    kind,
    model: { providerID: picked.providerID, modelID: picked.modelID },
    effort: effortFor(kind),
  }
}

// Single-shot tasks stay direct: no subagent overhead. Multi-part jobs fan
// out, each part routed and scoped on its own.
export function planTask(task: string, available: readonly AvailableModel[], options: PlanOptions = {}): AutoPlan {
  const parts = splitTask(task, options.maxSubtasks ?? 4)
  if (parts.length <= 1) {
    return {
      mode: "direct",
      decision: routePart(task.trim(), task.trim().slice(0, 80), 0, available, options.fallback),
    }
  }
  return {
    mode: "fanout",
    subtasks: parts.map((prompt, index) => routePart(prompt, prompt.slice(0, 80), index, available, options.fallback)),
  }
}

export async function planTaskWithModel(
  task: string,
  available: readonly AvailableModel[],
  classifier: ModelClassifier,
  options: PlanOptions = {},
): Promise<AutoPlan> {
  const parts = splitTask(task, options.maxSubtasks ?? 4)
  if (parts.length <= 1) {
    const decision = await routeWithModel(task, available, classifier)
    return {
      mode: "direct",
      decision: { index: 0, title: task.trim().slice(0, 80), prompt: task.trim(), kind: decision.kind, model: decision.model, effort: decision.effort },
    }
  }
  const subtasks: PlannedSubtask[] = []
  for (const [index, prompt] of parts.entries()) {
    const decision = await routeWithModel(prompt, available, classifier)
    subtasks.push({ index, title: prompt.slice(0, 80), prompt, kind: decision.kind, model: decision.model, effort: decision.effort })
  }
  return { mode: "fanout", subtasks }
}

export interface RoutedDelegation {
  readonly contract: DelegationContract
  readonly model: ModelRef
  readonly effort: ReasoningEffort
}

export interface DelegateOptions {
  readonly parentScope?: DelegationScope
  readonly childAgentID?: (subtask: PlannedSubtask) => string
}

const CHEAP_LIMITS = { maxSteps: 4, maxToolCalls: 8, maxRetries: 1, maxDurationMs: 2 * 60 * 1000 } as const
const STRONG_LIMITS = { maxSteps: 16, maxToolCalls: 32, maxRetries: 2, maxDurationMs: 10 * 60 * 1000 } as const
const READ_ONLY_TOOL = /read|list|glob|grep|search|show|describe|get|inspect/i

// Cheap subtasks get a narrow scope: read-only-ish tools where the parent has
// any, tight step/tool budgets, and no further delegation. Strong subtasks
// keep the parent's tools with a smaller but workable budget. The delegation
// contract clamps everything to the parent, so these are ceilings, not grants.
export function planDelegations(
  parent: RunContext,
  subtasks: readonly PlannedSubtask[],
  options: DelegateOptions = {},
): readonly RoutedDelegation[] {
  const parentScope = options.parentScope ?? defaultParentScope(parent)
  const capped = subtasks.slice(0, Math.max(0, parent.limits.maxSubagents))
  return capped.map((subtask) => {
    const cheap = subtask.kind === "trivial" || subtask.kind === "summary" || subtask.kind === "chat"
    const limits = cheap ? CHEAP_LIMITS : STRONG_LIMITS
    const readOnly = parentScope.tools.filter((tool) => tool === "*" || READ_ONLY_TOOL.test(tool))
    return {
      contract: createDelegation({
        parent,
        childAgentID: options.childAgentID?.(subtask) ?? `auto-subtask-${subtask.index}`,
        task: subtask.prompt,
        parentScope,
        scope: {
          ...parentScope,
          tools: cheap && readOnly.length > 0 ? readOnly : [...parentScope.tools],
          maxSteps: limits.maxSteps,
          maxToolCalls: limits.maxToolCalls,
          maxRetries: limits.maxRetries,
          maxDurationMs: limits.maxDurationMs,
          maxSubagents: 0,
          maxSensitivity: cheap ? "public" : parentScope.maxSensitivity,
        },
      }),
      model: subtask.model,
      effort: subtask.effort,
    }
  })
}
