import {
  normalizeRecipeName,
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

// The model only sees aggregate behavioural evidence, never raw prompts,
// commands, file paths, or the session title. Those details make a profile
// describe the task the user happened to be doing instead of how they work.
export interface RecipeRefineEvidence {
  prompts: readonly string[]
  commands: readonly string[]
  changedFiles: readonly string[]
  conventions: readonly string[]
  /** The profile already learned from earlier sessions in this project. */
  profile?: RecipeProfile
  agent?: string
  model?: RecipeModel
  mode: "work" | "chat"
  layout: RecipeLayout
  autoApprove: boolean
  scopes: readonly string[]
  /** Provenance for logs only; never included in the model payload. */
  projectName?: string
  sessionTitle?: string
}

export const RECIPE_REFINE_SYSTEM = [
  "You refine a long-lived working-style profile for a coding assistant.",
  "The evidence is deliberately aggregate: prompt statistics, tool-use counts, project technologies, and the profile already learned from earlier sessions. It never contains the task, prompts, commands, file names, URLs, project name, or session name.",
  "Describe durable communication preferences and working habits only. Never mention what the user built, the task they were doing, a product, a URL, a file, a path, a command, a session, a project, or a specific technology unless it is listed under conventions.",
  'Return ONLY a JSON object with this shape: {"name":"...","persona":{"headline":"...","about":"...","communication":{"tone":"...","verbosity":"...","directness":"..."},"traits":["..."]},"habits":{"verifyChanges":true,"preferTests":true,"explainBeforeActing":true,"askBeforeDestructive":true,"keepTerminalOpen":true,"preferLocal":true},"conventions":["..."],"notes":"..."}',
  "Use only the evidence provided. Never invent facts, tools, habits, or preferences that the evidence does not support.",
  "The name is a short, human, creative title for this working style, at most 48 characters. It must sound like a name, not a sentence about where or with whom the user worked. Never include a project, folder, computer username, person's name, task, session title, URL, file, or technology.",
  "The headline is one generic sentence about how the user works, never what they worked on. The about is one or two generic sentences about standing preferences.",
  "Traits may only be one of: concise, detailed, direct, exploratory, warm.",
  "Keep the headline under 100 characters, the about under 240 characters, and optional notes under 180 characters. Keep all human-readable text under about 600 characters total.",
  "Omit a field when the evidence is too thin rather than guessing. Conventions must be short technology names such as TypeScript, Vitest, or conventional commits.",
  "Do not use code fences or add prose before or after the JSON.",
].join("\n")

const TEST_COMMAND =
  /(?:^|[\s;&|])(?:bun|npm|pnpm|yarn|npx|bunx|deno)\s+(?:run\s+)?(?:test|vitest|jest)\b|\b(?:vitest|jest|pytest|cargo\s+test|go\s+test|dotnet\s+test|mvn\s+test|gradle\s+test|rspec|phpunit)\b/i
const BUILD_COMMAND =
  /(?:^|[\s;&|])(?:bun|npm|pnpm|yarn|npx|bunx|deno)\s+(?:run\s+)?(?:build|compile)\b|\b(?:xcodebuild|swiftc|cargo\s+build|go\s+build|make|cmake|gradle\s+assemble|tsc)\b/i
const GIT_COMMAND = /(?:^|[\s;&|])git\s+(?:status|diff|log|commit|add|checkout|switch|branch|push|pull|fetch|stash|show)\b/i
const INSTALL_COMMAND = /(?:^|[\s;&|])(?:bun|npm|pnpm|yarn|brew|apt|apt-get|dnf|pacman|pip|uv|cargo)\s+(?:add|install|i)\b/i

function share(count: number, total: number) {
  return total === 0 ? 0 : Math.round((count / total) * 100) / 100
}

export function summarizeRecipePrompts(prompts: readonly string[]) {
  const words = prompts.map((prompt) => prompt.trim().split(/\s+/).filter(Boolean).length)
  const total = prompts.length
  const short = words.filter((count) => count > 0 && count <= 6).length
  const long = words.filter((count) => count >= 25).length
  const questions = prompts.filter(
    (prompt) =>
      /\?\s*$/.test(prompt) ||
      /^(?:how|what|why|where|when|who|can you|could you|would you|is there|are there|do you|does)\b/i.test(prompt),
  ).length
  const polite = prompts.filter((prompt) => /\b(?:please|thanks|thank you|appreciate it)\b/i.test(prompt)).length
  return {
    count: total,
    averageWords: total === 0 ? 0 : Math.round((words.reduce((sum, count) => sum + count, 0) / total) * 10) / 10,
    shortShare: share(short, total),
    longShare: share(long, total),
    questionShare: share(questions, total),
    politeShare: share(polite, total),
  }
}

export function summarizeRecipeCommands(commands: readonly string[]) {
  return {
    total: commands.length,
    test: commands.filter((command) => TEST_COMMAND.test(command)).length,
    build: commands.filter((command) => BUILD_COMMAND.test(command)).length,
    git: commands.filter((command) => GIT_COMMAND.test(command)).length,
    install: commands.filter((command) => INSTALL_COMMAND.test(command)).length,
  }
}

function changedFileTypes(files: readonly string[]) {
  return [
    ...new Set(
      files.flatMap((file) => {
        const name = file.split(/[\\/]/).at(-1) ?? file
        const index = name.lastIndexOf(".")
        if (index <= 0 || index === name.length - 1) return []
        return [name.slice(index + 1).toLowerCase()]
      }),
    ),
  ].slice(0, 8)
}

export function buildRecipeRefineEvidence(evidence: RecipeRefineEvidence) {
  return {
    existingProfile: evidence.profile,
    promptStyle: summarizeRecipePrompts(evidence.prompts),
    commandStyle: summarizeRecipeCommands(evidence.commands),
    changedFileTypes: changedFileTypes(evidence.changedFiles),
    conventions: evidence.conventions.slice(0, 8),
    agent: evidence.agent,
    model: evidence.model ? `${evidence.model.providerID}/${evidence.model.modelID}` : undefined,
    mode: evidence.mode,
    layout: (Object.keys(evidence.layout) as (keyof RecipeLayout)[]).filter((key) => evidence.layout[key]),
    autoApprove: evidence.autoApprove,
    scopes: evidence.scopes.slice(0, 12),
  }
}

export function buildRecipeRefinePrompt(evidence: RecipeRefineEvidence): string {
  return [
    "Refine the existing working-style profile with this aggregate evidence. Keep facts the existing profile supports and broaden them; do not describe the task that produced the evidence.",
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
 * Builds the update for a refined profile. An automatic name may replace the
 * generated name, but never a user rename. Project, permissions, layout,
 * superskills, attachment, and source are never part of the patch. A note the
 * user already wrote is never replaced.
 */
export function mergeRecipeRefinement(
  recipe: Recipe,
  refined: RecipeProfile | undefined,
): Partial<RecipeInput> | undefined {
  if (!refined) return
  const patch: Partial<RecipeInput> = {}
  const name = normalizeRecipeName(refined.name)
  if (name && recipe.nameSource !== "user") {
    patch.name = name
    patch.nameSource = "auto"
  }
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
  const traits = [...new Set([...(existing?.traits ?? []), ...(refined.traits ?? [])])].slice(0, 8)
  return {
    ...(existing ?? {}),
    ...refined,
    ...(traits.length > 0 ? { traits } : {}),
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
