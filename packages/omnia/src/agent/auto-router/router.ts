import type { ReasoningEffort } from "../../models/capabilities"
import { modelKey, pickCheap, pickStrong, type AvailableModel } from "./models"

export type TaskKind = "trivial" | "summary" | "chat" | "code" | "agent"

export interface ModelRef {
  readonly providerID: string
  readonly modelID: string
}

export interface RoutingDecision {
  readonly model: ModelRef
  readonly effort: ReasoningEffort
  readonly reason: string
  readonly kind: TaskKind
  readonly auto: true
}

export const TASK_KINDS: readonly TaskKind[] = ["trivial", "summary", "chat", "code", "agent"]

const GREETING = /^(?:hi|hey|hello|yo|thanks|thank you|thx|ok|okay|yes|no|sure|bye|got it)\b[!. ]*$/i
const SUMMARY = /\bsummariz\w*|\bsummaris\w*|\b(summary|tldr|tl;dr|recap|headline|title)\b/i
const CODE = /```|\b(refactor|implement|debug|compile|traceback|stack trace|pull request|endpoint|regex|breakpoint)\b|\.(?:ts|js|tsx|jsx|py|rs|go|java|rb|php|swift|kt|cpp|c|h|sql|sh|ya?ml|json|tf)\b|\b(?:function|class|const|interface|struct|impl|enum|fn|def)\s+\w+/i
const AGENT_TOOL = /\b(search|fetch|browse|deploy|schedule|investigate|research|compar\w*|migrat\w*|upgrad\w*|set up|create a|send|email|look (?:into|up|at))\b/i

// Cheap to run, deliberately conservative: anything resembling code or
// multi-step work classifies up, never down.
export function classifyHeuristically(task: string): TaskKind {
  const text = task.trim()
  if (text.length === 0) return "chat"
  if (text.length <= 80 && GREETING.test(text)) return "trivial"
  if (SUMMARY.test(text)) return "summary"
  if (CODE.test(text)) return "code"
  if (AGENT_TOOL.test(text) && (text.length > 100 || /\band\b/i.test(text))) return "agent"
  return "chat"
}

export function effortFor(kind: TaskKind): ReasoningEffort {
  if (kind === "trivial") return "none"
  if (kind === "summary") return "minimal"
  if (kind === "chat") return "low"
  if (kind === "code") return "medium"
  return "high"
}

function fallbackModel(available: readonly AvailableModel[], fallback?: ModelRef): ModelRef {
  if (fallback !== undefined) return fallback
  const first = available[0]
  if (first === undefined) throw new Error("Auto routing needs at least one available model.")
  return { providerID: first.providerID, modelID: first.modelID }
}

function decide(kind: TaskKind, available: readonly AvailableModel[], fallback?: ModelRef): RoutingDecision {
  const cheap = kind === "trivial" || kind === "summary" || kind === "chat"
  const picked = cheap ? pickCheap(available) : pickStrong(available)
  const model = picked === undefined ? fallbackModel(available, fallback) : { providerID: picked.providerID, modelID: picked.modelID }
  const effort = effortFor(kind)
  const reason =
    kind === "trivial"
      ? `trivial task; cheapest model with ${effort} reasoning`
      : kind === "summary"
        ? `summarization; cheap model with ${effort} reasoning`
        : kind === "chat"
          ? `short answer; cheap model with ${effort} reasoning`
          : kind === "code"
            ? `code work; capable model with ${effort} reasoning`
            : `multi-step work; capable model with ${effort} reasoning`
  return { model, effort, reason, kind, auto: true }
}

// Pure heuristics, no network: the fallback when the default model is
// unavailable, and the only classifier the headless runner uses directly.
export function routeHeuristically(
  task: string,
  available: readonly AvailableModel[],
  fallback?: ModelRef,
): RoutingDecision {
  return decide(classifyHeuristically(task), available, fallback)
}

export function parseKindToken(token: string): TaskKind | undefined {
  const normalized = token.trim().toLowerCase().replace(/^["'`<]+|["'`>]+$/g, "")
  return (TASK_KINDS as readonly string[]).includes(normalized) ? (normalized as TaskKind) : undefined
}

// The single cheap classification call, phrased so the answer is one token.
// The caller binds `classify` to its configured default model with a tiny
// output budget; this module never touches the network itself.
export function classifyPrompt(task: string): string {
  return [
    "Classify the task below with exactly one word: trivial, summary, chat, code, or agent.",
    "trivial is a greeting or acknowledgement. summary asks for a summary or title.",
    "code writes, reads, or fixes code. agent needs tools or several steps. chat is anything else.",
    "Reply with only the word.",
    "",
    task,
  ].join("\n")
}

export interface ModelClassifier {
  readonly classify: (prompt: string) => Promise<string>
  readonly fallback?: ModelRef
}

export async function routeWithModel(
  task: string,
  available: readonly AvailableModel[],
  classifier: ModelClassifier,
): Promise<RoutingDecision> {
  const kind = await classifier
    .classify(classifyPrompt(task))
    .then(parseKindToken)
    .catch(() => undefined)
  return decide(kind ?? classifyHeuristically(task), available, classifier.fallback)
}

export const autoModelKey = (model: ModelRef): string => modelKey(model)
