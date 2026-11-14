import {
  normalizeRecipeProfile,
  type Recipe,
  type RecipeInput,
  type RecipeLayout,
  type RecipeModel,
  type RecipePersona,
  type RecipeProfile,
} from "./recipes"

/** A refinement that takes longer than this keeps the deterministic profile. */
export const RECIPE_REFINE_TIMEOUT_MS = 45_000

// The model only sees a compact summary of the session, never the transcript.
export interface RecipeRefineEvidence {
  prompts: readonly string[]
  commands: readonly string[]
  changedFiles: readonly string[]
  conventions: readonly string[]
  agent?: string
  model?: RecipeModel
  mode: "work" | "chat"
  layout: RecipeLayout
  autoApprove: boolean
  scopes: readonly string[]
  projectName: string
  sessionTitle?: string
}

export const RECIPE_REFINE_SYSTEM = [
  "You infer a concise, factual working-style profile from one coding session.",
  'Return ONLY a JSON object with this shape: {"persona":{"headline":"...","about":"...","communication":{"tone":"...","verbosity":"...","directness":"..."},"traits":["..."]},"habits":{"verifyChanges":true,"preferTests":true,"explainBeforeActing":true,"askBeforeDestructive":true,"keepTerminalOpen":true,"preferLocal":true},"conventions":["..."],"notes":"..."}',
  "Use only the evidence provided. Never invent facts, tools, habits, or preferences that the evidence does not support.",
  "Do not mention permissions, access, approvals, or policy. Do not change any permissions.",
  "Keep the headline under 100 characters, the about under 240 characters, and optional notes under 180 characters. Keep all human-readable text under about 600 characters total.",
  "Omit a field when the evidence is too thin rather than guessing. Conventions must be short technology names such as TypeScript, Vitest, or conventional commits.",
  "Do not use code fences or add prose before or after the JSON.",
].join("\n")

export function buildRecipeRefineEvidence(evidence: RecipeRefineEvidence) {
  return {
    sessionTitle: evidence.sessionTitle ? compactText(evidence.sessionTitle, 160) : undefined,
    project: evidence.projectName,
    agent: evidence.agent,
    model: evidence.model ? `${evidence.model.providerID}/${evidence.model.modelID}` : undefined,
    mode: evidence.mode,
    layout: (Object.keys(evidence.layout) as (keyof RecipeLayout)[]).filter((key) => evidence.layout[key]),
    autoApprove: evidence.autoApprove,
    scopes: evidence.scopes.slice(0, 12),
    prompts: evidence.prompts.slice(-8).map((prompt) => compactText(prompt, 400)),
    commands: evidence.commands.slice(-12).map((command) => compactText(command, 240)),
    changedFiles: evidence.changedFiles.slice(0, 24),
    conventions: evidence.conventions.slice(0, 8),
  }
}

export function buildRecipeRefinePrompt(evidence: RecipeRefineEvidence): string {
  return [
    "Create the working-style profile from this evidence.",
    JSON.stringify(buildRecipeRefineEvidence(evidence)),
  ].join("\n")
}

export function shouldRefineRecipe(input: {
  localOnly: boolean
  model?: RecipeModel
  isLocal: (model: RecipeModel) => boolean
}): boolean {
  if (!input.model) return false
  if (!input.localOnly) return true
  return input.isLocal(input.model)
}

export function isRecipeRefineSession(metadata: unknown): boolean {
  if (!isRecord(metadata)) return false
  const omnia = metadata.omnia
  if (!isRecord(omnia)) return false
  return omnia.recipeRefine === true
}

/** Parses model output defensively and validates it against the recipe profile schema. */
export function extractRecipeProfile(text: string): RecipeProfile | undefined {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim()
  if (!cleaned) return
  const candidate = findJsonObject(cleaned)
  if (!candidate) return
  try {
    const parsed: unknown = JSON.parse(candidate)
    const value = isRecord(parsed) && isRecord(parsed.profile) ? parsed.profile : parsed
    return normalizeRecipeProfile(value)
  } catch {
    return
  }
}

/**
 * Builds the update for a refined profile. Name, project, permissions, layout,
 * superskills, attachment, and source are never part of the patch. A note the
 * user already wrote is never replaced.
 */
export function mergeRecipeRefinement(
  recipe: Recipe,
  refined: RecipeProfile | undefined,
): Partial<RecipeInput> | undefined {
  if (!refined) return
  const patch: Partial<RecipeInput> = {}
  if (refined.persona) {
    const persona = mergePersona(recipe.persona, refined.persona)
    if (persona) patch.persona = persona
  }
  if (refined.habits) patch.habits = { ...recipe.habits, ...refined.habits }
  if (refined.conventions?.length) {
    patch.conventions = [...new Set([...(recipe.conventions ?? []), ...refined.conventions])].slice(0, 8)
  }
  if (!recipe.notes && refined.notes) patch.notes = refined.notes
  if (Object.keys(patch).length === 0) return
  return patch
}

function mergePersona(
  existing: RecipePersona | undefined,
  refined: RecipePersona | undefined,
): RecipePersona | undefined {
  if (!refined) return existing
  const communication = { ...existing?.communication, ...refined.communication }
  return {
    ...(existing ?? {}),
    ...refined,
    ...(Object.keys(communication).length > 0 ? { communication } : {}),
  }
}

function findJsonObject(value: string): string | undefined {
  const start = value.indexOf("{")
  if (start < 0) return
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = start; index < value.length; index++) {
    const character = value[index]
    if (quoted) {
      if (escaped) {
        escaped = false
        continue
      }
      if (character === "\\") {
        escaped = true
        continue
      }
      if (character === '"') quoted = false
      continue
    }
    if (character === '"') {
      quoted = true
      continue
    }
    if (character === "{") depth++
    if (character === "}") {
      depth--
      if (depth === 0) return value.slice(start, index + 1)
    }
  }
  return
}

function compactText(value: string, max: number) {
  const text = value.replace(/\s+/g, " ").trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
