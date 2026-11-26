export type ModelRef = {
  providerID: string
  modelID: string
}

/**
 * The session-level Auto choice. The execution core routes each task to a
 * concrete model and reports that model on its own messages; this side only
 * stores and displays the choice. An empty providerID is what distinguishes
 * it from any catalog model.
 */
export const AUTO_MODEL: ModelRef = { providerID: "", modelID: "auto" }

export function isAutoModel(value: unknown): boolean {
  if (!value || typeof value !== "object") return false
  const candidate = value as Partial<ModelRef>
  return candidate.providerID === "" && candidate.modelID === "auto"
}

export type ModelRoutingTask = "title" | "summary" | "code" | "agent" | "chat"

export type ModelRoutingSettings = {
  default?: ModelRef
  fast?: ModelRef
  strong?: ModelRef
  localOnlyUtility: boolean
  applyToSends: boolean
}

export type AvailableModel = ModelRef & {
  local: boolean
}

export type ModelPickSource = "fast" | "strong" | "default" | "fallback"

export type ModelPick =
  | { model: AvailableModel; source: ModelPickSource; reason?: undefined }
  | { model: undefined; source?: undefined; reason: "no-model" | "local-only" }

const taskSlot: Record<ModelRoutingTask, "fast" | "strong" | "default"> = {
  title: "fast",
  summary: "fast",
  code: "strong",
  agent: "strong",
  chat: "default",
}

export function modelKey(model: ModelRef) {
  return `${model.providerID}/${model.modelID}`
}

export function normalizeModelRef(value: unknown): ModelRef | undefined {
  if (!value || typeof value !== "object") return undefined
  const candidate = value as Partial<ModelRef>
  if (typeof candidate.providerID !== "string" || typeof candidate.modelID !== "string") return undefined
  // Auto is the one ref allowed an empty provider: it names no catalog model.
  if (candidate.providerID === "" && candidate.modelID === "auto") return { ...AUTO_MODEL }
  const providerID = candidate.providerID.trim()
  const modelID = candidate.modelID.trim()
  if (!providerID || !modelID) return undefined
  return { providerID, modelID }
}

/**
 * Chooses the model for one kind of turn.
 *
 * The preferred slot is tried first, then the routing default, then any
 * available model in the caller's order. When local-only utility work is on,
 * cloud candidates are skipped rather than used as a fallback; if no local
 * model is available the caller gets a refusal instead of a silent cloud send.
 */
export function pickModelForTask(input: {
  task: ModelRoutingTask
  routing: ModelRoutingSettings
  available: readonly AvailableModel[]
}): ModelPick {
  const available = uniqueModels(input.available)
  if (available.length === 0) return { model: undefined, reason: "no-model" }

  const slot = taskSlot[input.task] ?? "default"
  const preferred =
    slot === "fast" ? input.routing.fast : slot === "strong" ? input.routing.strong : input.routing.default
  const candidates: { model: AvailableModel; source: ModelPickSource }[] = []
  const add = (model: ModelRef | undefined, source: ModelPickSource) => {
    if (!model) return
    const match = available.find((item) => sameModel(item, model))
    if (!match) return
    if (candidates.some((item) => sameModel(item.model, match))) return
    candidates.push({ model: match, source })
  }

  add(preferred, slot)
  if (slot !== "default") add(input.routing.default, "default")
  for (const model of available) {
    if (candidates.some((item) => sameModel(item.model, model))) continue
    candidates.push({ model, source: "fallback" })
  }

  const candidate = input.routing.localOnlyUtility
    ? candidates.find((item) => item.model.local)
    : candidates[0]
  if (candidate) return candidate
  return { model: undefined, reason: input.routing.localOnlyUtility ? "local-only" : "no-model" }
}

export type SendModelReason = "disabled" | "explicit" | "unavailable" | "local-only"

export type SendModelDecision = {
  model: ModelRef
  routed: boolean
  reason?: SendModelReason
}

/**
 * Decides whether a send should use the routed model or the composer's model.
 *
 * The routing slot must be the model the router actually chose. If the slot is
 * missing, unavailable or blocked by local-only utility rules, the composer
 * model is returned unchanged rather than a weaker fallback, so enabling
 * routing never silently downgrades a send.
 */
export function resolveSendModel(input: {
  routing: ModelRoutingSettings
  task: ModelRoutingTask
  composerModel: ModelRef
  explicitOverride: boolean
  available: readonly AvailableModel[]
}): SendModelDecision {
  if (!input.routing.applyToSends) {
    return { model: input.composerModel, routed: false, reason: "disabled" }
  }
  if (input.explicitOverride) {
    return { model: input.composerModel, routed: false, reason: "explicit" }
  }

  const pick = pickModelForTask({
    task: input.task,
    routing: input.routing,
    available: input.available,
  })
  if (pick.model && pick.source === taskSlot[input.task]) {
    return {
      model: { providerID: pick.model.providerID, modelID: pick.model.modelID },
      routed: true,
    }
  }
  return {
    model: input.composerModel,
    routed: false,
    reason: pick.reason === "local-only" ? "local-only" : "unavailable",
  }
}

function uniqueModels(models: readonly AvailableModel[]) {
  const seen = new Set<string>()
  return models.filter((model) => {
    const key = modelKey(model)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function sameModel(a: ModelRef, b: ModelRef) {
  return a.providerID === b.providerID && a.modelID === b.modelID
}

/**
 * The model that actually did the work on the latest assistant turn, when it
 * differs from what the composer has selected. The core tags each routed turn
 * with the concrete model on the message itself; comparing against the
 * selection is what surfaces an Auto (or per-task routed) send as "via X".
 * Undefined means nothing routed: no assistant turn yet, or the turn used the
 * selected model.
 */
export function routedModelOf(
  messages: readonly { role: string; providerID?: string; modelID?: string }[] | undefined,
  selected: ModelRef | undefined,
): ModelRef | undefined {
  const last = messages?.findLast((message) => message.role === "assistant")
  if (!last?.providerID || !last.modelID) return undefined
  const actual = { providerID: last.providerID, modelID: last.modelID }
  if (selected && sameModel(actual, selected)) return undefined
  return actual
}
