import type { Message, Part } from "@opencode-ai/sdk/v2/client"
import { createStore } from "solid-js/store"
import { uuid } from "@/utils/uuid"

// A workspace recipe is a portable description of how a session was set up and
// how the user likes to work: where it runs, which mode/agent/model it uses,
// which permissions and superskills it expects, how the shell was arranged,
// which files were pinned into context, and a deterministic working-style
// profile learned from real evidence. Recipes never silently widen permissions;
// launching one is a diff-and-confirm flow in Settings.
export interface RecipeModel {
  providerID: string
  modelID: string
  variant?: string | null
}

export interface RecipePermissions {
  autoApprove: boolean
  scopes: string[]
}

export interface RecipeLayout {
  showFileTree: boolean
  showSearch: boolean
  showStatus: boolean
  showTerminal: boolean
  showReasoningSummaries: boolean
}

export interface RecipePersonaCommunication {
  tone?: string
  verbosity?: string
  directness?: string
}

export interface RecipePersona {
  headline?: string
  about?: string
  traits?: string[]
  communication?: RecipePersonaCommunication
}

export interface RecipeHabits {
  verifyChanges?: boolean
  preferTests?: boolean
  explainBeforeActing?: boolean
  askBeforeDestructive?: boolean
  keepTerminalOpen?: boolean
  preferLocal?: boolean
}

export interface RecipeAttachment {
  source?: "manual" | "auto"
  sessionTitle?: string
  sessionID?: string
  learnedAt?: number
  files?: string[]
  projectName?: string
  /** Present after the session model refined the profile. */
  refinedAt?: number
  refinedBy?: string
}

export interface Recipe {
  id: string
  name: string
  /** Whether the current name came from model refinement or from the user. */
  nameSource?: "auto" | "user"
  createdAt: number
  updatedAt: number
  project: {
    directory: string
    worktree?: string
  }
  mode: "work" | "chat"
  agent?: string
  model?: RecipeModel
  permissions: RecipePermissions
  superskills: string[]
  layout: RecipeLayout
  pinnedContext: string[]
  /** Deterministic working-style summary derived from real session evidence. */
  persona?: RecipePersona
  /** Working habits observed in the session, never inferred by a model. */
  habits?: RecipeHabits
  /** Languages and tools evidenced by changed files, config files, or commits. */
  conventions?: string[]
  /** User-editable personal note; local only, capped at 1000 characters. */
  notes?: string
  /** Where this recipe came from, with enough context to feel attached to it. */
  attachment?: RecipeAttachment
  /** Manual recipes are created from Settings; auto recipes are captured when a session gets long. */
  source?: "manual" | "auto"
  /** User can freeze a mature auto recipe so later sessions stop revising it. */
  frozen?: boolean
  /** The session an automatic recipe was learned from. */
  sourceSessionID?: string
}

export type RecipeInput = Omit<Recipe, "id" | "createdAt" | "updatedAt">

export interface RecipeEvidence {
  /** Raw user prompt text. Style is derived from length, questions, and politeness only. */
  prompts?: readonly string[]
  /** Files observed in the session, including changed and pinned files. */
  files?: readonly string[]
  /** Files the session actually changed. Drives verification evidence. */
  changedFiles?: readonly string[]
  /** Config files found at the project root, for language/tool conventions. */
  projectFiles?: readonly string[]
  /** Shell commands observed in the session, for tests and commit evidence. */
  commands?: readonly string[]
  /** Commit messages observed in commands. */
  commits?: readonly string[]
  autoApprove?: boolean
  terminal?: boolean
  localOnly?: boolean
  scopes?: readonly string[]
  agent?: string
  mode?: "work" | "chat"
  projectName?: string
}

export interface RecipeProfile {
  /** Short, title-like name proposed by model refinement. */
  name?: string
  persona?: RecipePersona
  habits?: RecipeHabits
  conventions?: string[]
  notes?: string
}

export interface SessionRecipeEvidence {
  prompts: string[]
  changedFiles: string[]
  attachedFiles: string[]
  commands: string[]
}

export interface PermissionDiff {
  autoApprove: boolean
  widenAutoApprove: boolean
  scopesAdded: string[]
  scopesRemoved: string[]
}

export interface RecipeDiff {
  permissions: PermissionDiff
  superskills: { enable: string[]; disable: string[] }
  layout: { key: keyof RecipeLayout; from: boolean; to: boolean }[]
}

const STORAGE_KEY = "omnia.recipes.v1"
const MAX_RECIPES = 100

/** Automatic names stay short and title-like; users may have older, longer names. */
export const RECIPE_NAME_MAX = 48
const STORED_RECIPE_NAME_MAX = 120
const URL_OR_PATH = /(?:https?:\/\/|www\.|:\/\/)|[\\/]/i

// AI refinement may only describe the durable style vocabulary the UI knows.
// Free-form traits it invents ("prefers source over artifacts", "wants a
// verified macOS build") describe one task, not how the user works.
export const RECIPE_TRAITS = new Set(["concise", "detailed", "contextual", "direct", "exploratory", "warm"])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : []
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return
  const trimmed = value.trim()
  if (!trimmed) return
  return trimmed.slice(0, max)
}

function uniqueStrings(value: unknown, limit = Number.POSITIVE_INFINITY): string[] {
  return [...new Set(strings(value).map((entry) => entry.trim()).filter(Boolean))].slice(0, limit)
}

/**
 * Recipe names are display copy, never provenance. Reject empty, overlong,
 * URL, and path-shaped values so a folder or username cannot become a name.
 */
export function normalizeRecipeName(value: unknown, max = RECIPE_NAME_MAX): string | undefined {
  if (typeof value !== "string") return
  const name = value.replace(/\s+/g, " ").trim()
  if (!name || name.length > max) return
  if (URL_OR_PATH.test(name)) return
  return name
}

export function projectBasename(directory: string): string {
  return directory.split(/[\\/]/).filter(Boolean).at(-1) ?? directory
}

function model(value: unknown): RecipeModel | undefined {
  if (!isRecord(value)) return
  if (typeof value.providerID !== "string" || typeof value.modelID !== "string") return
  return {
    providerID: value.providerID,
    modelID: value.modelID,
    variant: typeof value.variant === "string" ? value.variant : value.variant === null ? null : undefined,
  }
}

function layout(value: unknown): RecipeLayout {
  const record = isRecord(value) ? value : {}
  return {
    showFileTree: bool(record.showFileTree, false),
    showSearch: bool(record.showSearch, false),
    showStatus: bool(record.showStatus, false),
    showTerminal: bool(record.showTerminal, false),
    showReasoningSummaries: bool(record.showReasoningSummaries, false),
  }
}

function broadText(value: unknown, max: number): string | undefined {
  const trimmed = text(value, max)
  if (!trimmed) return
  const cleaned = trimmed
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/(?:^|\s)[\w./-]+\.(?:[a-z0-9]{1,8})\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned || undefined
}

function normalizePersona(value: unknown): RecipePersona | undefined {
  if (!isRecord(value)) return
  const communication = isRecord(value.communication) ? value.communication : {}
  const persona: RecipePersona = {}
  const headline = broadText(value.headline, 180)
  const about = broadText(value.about, 600)
  const traits = [
    ...new Set(
      uniqueStrings(value.traits, 12)
        .map((trait) => trait.toLowerCase())
        .filter((trait) => RECIPE_TRAITS.has(trait)),
    ),
  ].slice(0, 8)
  const tone = text(communication.tone, 40)
  const verbosity = text(communication.verbosity, 40)
  const directness = text(communication.directness, 40)
  if (headline) persona.headline = headline
  if (about) persona.about = about
  if (traits.length > 0) persona.traits = traits
  if (tone || verbosity || directness) {
    persona.communication = {
      ...(tone ? { tone } : {}),
      ...(verbosity ? { verbosity } : {}),
      ...(directness ? { directness } : {}),
    }
  }
  if (!persona.headline && !persona.about && !persona.traits && !persona.communication) return
  return persona
}

function normalizeHabits(value: unknown): RecipeHabits | undefined {
  if (!isRecord(value)) return
  const habits: RecipeHabits = {}
  const keys: (keyof RecipeHabits)[] = [
    "verifyChanges",
    "preferTests",
    "explainBeforeActing",
    "askBeforeDestructive",
    "keepTerminalOpen",
    "preferLocal",
  ]
  for (const key of keys) {
    if (typeof value[key] === "boolean") habits[key] = value[key]
  }
  if (Object.keys(habits).length === 0) return
  return habits
}

/** Validates a model-proposed profile against the same schema used by saved recipes. */
export function normalizeRecipeProfile(value: unknown): RecipeProfile | undefined {
  if (!isRecord(value)) return
  const name = normalizeRecipeName(value.name)
  const persona = normalizePersona(value.persona)
  const habits = normalizeHabits(value.habits)
  const conventions = uniqueStrings(value.conventions, 8)
  const notes = text(value.notes, 600)
  if (!name && !persona && !habits && conventions.length === 0 && !notes) return
  return {
    ...(name ? { name } : {}),
    ...(persona ? { persona } : {}),
    ...(habits ? { habits } : {}),
    ...(conventions.length > 0 ? { conventions } : {}),
    ...(notes ? { notes } : {}),
  }
}

function normalizeAttachment(
  value: unknown,
  legacy: {
    source?: "manual" | "auto"
    sourceSessionID?: string
    createdAt: number
    pinnedContext: string[]
    directory: string
  },
): RecipeAttachment | undefined {
  const record = isRecord(value) ? value : {}
  const source =
    record.source === "auto" || record.source === "manual" ? record.source : legacy.source
  const sessionID = text(record.sessionID, 240) ?? legacy.sourceSessionID
  const sessionTitle = text(record.sessionTitle, 300)
  const learnedAt =
    typeof record.learnedAt === "number" && Number.isFinite(record.learnedAt)
      ? record.learnedAt
      : source
        ? legacy.createdAt
        : undefined
  const explicitFiles = uniqueStrings(record.files, 24)
  const files = explicitFiles.length > 0 ? explicitFiles : source ? uniqueStrings(legacy.pinnedContext, 24) : []
  if (!source && sessionID === undefined && sessionTitle === undefined && learnedAt === undefined && files.length === 0)
    return
  return {
    ...(source ? { source } : {}),
    ...(sessionID ? { sessionID } : {}),
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(learnedAt !== undefined ? { learnedAt } : {}),
    ...(files.length > 0 ? { files } : {}),
    projectName: text(record.projectName, 240) ?? projectBasename(legacy.directory),
    ...(typeof record.refinedAt === "number" && Number.isFinite(record.refinedAt)
      ? { refinedAt: record.refinedAt }
      : {}),
    ...(text(record.refinedBy, 200) ? { refinedBy: text(record.refinedBy, 200)! } : {}),
  }
}

export function normalizeRecipe(value: unknown): Recipe | undefined {
  if (!isRecord(value)) return
  if (typeof value.id !== "string" || value.id.length === 0) return
  const name = normalizeRecipeName(value.name, STORED_RECIPE_NAME_MAX)
  if (!name) return
  const project = isRecord(value.project) ? value.project : {}
  if (typeof project.directory !== "string" || project.directory.length === 0) return
  const permissions = isRecord(value.permissions) ? value.permissions : {}
  const createdAt = typeof value.createdAt === "number" ? value.createdAt : Date.now()
  const source = value.source === "auto" ? "auto" : value.source === "manual" ? "manual" : undefined
  const sourceSessionID = typeof value.sourceSessionID === "string" ? value.sourceSessionID : undefined
  const nameSource =
    value.nameSource === "user" || value.nameSource === "auto"
      ? value.nameSource
      : source === "auto"
        ? "auto"
        : undefined
  const pinnedContext = strings(value.pinnedContext)
  return {
    id: value.id,
    name,
    nameSource,
    createdAt,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : Date.now(),
    project: {
      directory: project.directory,
      worktree: typeof project.worktree === "string" ? project.worktree : undefined,
    },
    mode: value.mode === "chat" ? "chat" : "work",
    agent: typeof value.agent === "string" ? value.agent : undefined,
    model: model(value.model),
    permissions: {
      autoApprove: bool(permissions.autoApprove, false),
      scopes: strings(permissions.scopes),
    },
    superskills: strings(value.superskills),
    layout: layout(value.layout),
    pinnedContext,
    persona: normalizePersona(value.persona),
    habits: normalizeHabits(value.habits),
    conventions: uniqueStrings(value.conventions, 12),
    notes: text(value.notes, 1000),
    attachment: normalizeAttachment(value.attachment, {
      source,
      sourceSessionID,
      createdAt,
      pinnedContext,
      directory: project.directory,
    }),
    source,
    ...(value.frozen === true ? { frozen: true } : {}),
    sourceSessionID,
  }
}

function load(): Recipe[] {
  if (typeof localStorage === "undefined") return []
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]")
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry) => {
      const recipe = normalizeRecipe(entry)
      return recipe ? [recipe] : []
    })
  } catch {
    return []
  }
}

const [state, setState] = createStore<{ items: Recipe[] }>({ items: load() })

function save() {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.items))
  } catch {
    // Recipes are a convenience; a full store must not break settings.
  }
}

export function permissionDiff(recipe: RecipePermissions, current: RecipePermissions): PermissionDiff {
  const before = new Set(current.scopes)
  const after = new Set(recipe.scopes)
  return {
    autoApprove: recipe.autoApprove,
    widenAutoApprove: recipe.autoApprove && !current.autoApprove,
    scopesAdded: [...after].filter((scope) => !before.has(scope)),
    scopesRemoved: [...before].filter((scope) => !after.has(scope)),
  }
}

export function recipeDiff(
  recipe: Recipe,
  current: { permissions: RecipePermissions; superskills: string[]; layout: RecipeLayout },
): RecipeDiff {
  const active = new Set(current.superskills)
  return {
    permissions: permissionDiff(recipe.permissions, current.permissions),
    superskills: {
      enable: recipe.superskills.filter((id) => !active.has(id)),
      disable: current.superskills.filter((id) => !recipe.superskills.includes(id)),
    },
    layout: (Object.keys(recipe.layout) as (keyof RecipeLayout)[])
      .filter((key) => current.layout[key] !== recipe.layout[key])
      .map((key) => ({ key, from: current.layout[key], to: recipe.layout[key] })),
  }
}

const layoutNames: Record<keyof RecipeLayout, string> = {
  showFileTree: "file tree",
  showSearch: "search",
  showStatus: "status bar",
  showTerminal: "terminal",
  showReasoningSummaries: "reasoning summaries",
}

const habitPrompts: Record<keyof RecipeHabits, string> = {
  verifyChanges: "verify changes before finishing",
  preferTests: "run or prefer tests for changes",
  explainBeforeActing: "explain the plan before acting",
  askBeforeDestructive: "ask before destructive actions",
  keepTerminalOpen: "keep the terminal open when relevant",
  preferLocal: "prefer local tools and models",
}

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim()
const capitalize = (value: string) => (value ? value[0].toUpperCase() + value.slice(1) : value)

function isoTimestampDate(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return
  return date.toISOString().slice(0, 10)
}

const TEST_COMMAND =
  /(?:^|[\s;&|])(?:bun|npm|pnpm|yarn|npx|bunx|deno)\s+(?:run\s+)?(?:test|vitest|jest)\b|\b(?:vitest|jest|pytest|cargo\s+test|go\s+test|dotnet\s+test|mvn\s+test|gradle\s+test|rspec|phpunit)\b/i
const CONVENTIONAL_COMMIT = /^(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^)]+\))?!?:\s+\S/i
const COMMIT_ARGUMENT = /(?:^|\s)git\s+commit\b[^\n]*?(?:-m|--message)\s+(?:"([^"]+)"|'([^']+)')/g

const extensionConventions: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  py: "Python",
  pyi: "Python",
  rs: "Rust",
  go: "Go",
  rb: "Ruby",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  swift: "Swift",
  cs: "C#",
  php: "PHP",
  ex: "Elixir",
  exs: "Elixir",
  lua: "Lua",
  dart: "Dart",
  vue: "Vue",
  svelte: "Svelte",
  sql: "SQL",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  css: "CSS",
  scss: "CSS",
  sass: "CSS",
  html: "HTML",
  htm: "HTML",
  graphql: "GraphQL",
  gql: "GraphQL",
  tf: "Terraform",
  nix: "Nix",
  zig: "Zig",
}

const headlineConventions = new Set([
  "TypeScript",
  "JavaScript",
  "Python",
  "Rust",
  "Go",
  "Ruby",
  "Java",
  "Kotlin",
  "Swift",
  "C#",
  "PHP",
  "Elixir",
  "Lua",
  "Dart",
  "Vue",
  "Svelte",
])

const habitKeys: (keyof RecipeHabits)[] = [
  "verifyChanges",
  "preferTests",
  "explainBeforeActing",
  "askBeforeDestructive",
  "keepTerminalOpen",
  "preferLocal",
]

export function activeRecipeHabits(habits: RecipeHabits | undefined): (keyof RecipeHabits)[] {
  if (!habits) return []
  return habitKeys.filter((key) => habits[key] === true)
}

export function recipeCommunicationStyle(recipe: Recipe): string[] {
  const communication = recipe.persona?.communication
  return [communication?.tone, communication?.verbosity, communication?.directness].filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  )
}

export function recipeTraits(recipe: Recipe): string[] {
  const communication = recipe.persona?.communication
  return uniqueStrings(
    [...(recipe.persona?.traits ?? []), communication?.tone, communication?.verbosity, communication?.directness],
    8,
  )
}

/** Context files that should travel with a recipe, including files learned with it. */
export function recipeContextFiles(recipe: Recipe): string[] {
  return uniqueStrings([...recipe.pinnedContext, ...(recipe.attachment?.files ?? [])])
}

export function recipeHasPersonality(recipe: Recipe): boolean {
  return (
    recipeTraits(recipe).length > 0 ||
    !!recipe.persona?.headline ||
    !!recipe.persona?.about ||
    activeRecipeHabits(recipe.habits).length > 0 ||
    (recipe.conventions?.length ?? 0) > 0 ||
    !!recipe.notes
  )
}

/**
 * Derives a working-style profile from facts the session actually produced.
 * Nothing here calls a model or reads a preference the user did not show:
 * prompts only contribute length/question/politeness signals, habits come from
 * approvals and tool use, and conventions come from observed files or commits.
 */
export function buildRecipePersona(input: RecipeEvidence): RecipeProfile {
  const prompts = uniqueStrings(input.prompts, 40)
  const communication = promptCommunication(prompts)
  const habits = evidenceHabits(input, prompts)
  const conventions = evidenceConventions(input)
  const traits = uniqueStrings([communication.verbosity, communication.directness, communication.tone], 8)
  const persona: RecipePersona = {}
  if (traits.length > 0) persona.traits = traits
  if (Object.keys(communication).length > 0) persona.communication = communication
  const headline = buildHeadline({
    communication,
    habits,
    conventions,
    projectName: input.projectName,
  })
  const about = buildAbout({
    communication,
    habits,
    conventions,
    agent: input.agent,
    mode: input.mode,
  })
  if (headline) persona.headline = headline
  if (about) persona.about = about
  const profile: RecipeProfile = {}
  if (persona.headline || persona.about || persona.traits || persona.communication) profile.persona = persona
  if (Object.keys(habits).length > 0) profile.habits = habits
  if (conventions.length > 0) profile.conventions = conventions
  return profile
}

function promptCommunication(prompts: string[]): RecipePersonaCommunication {
  if (prompts.length === 0) return {}
  const words = prompts.map((prompt) => prompt.split(/\s+/).length)
  const short = words.filter((count) => count <= 6).length
  const long = words.filter((count) => count >= 25).length
  const questions = prompts.filter(
    (prompt) =>
      /\?\s*$/.test(prompt) ||
      /^(?:how|what|why|where|when|who|can you|could you|would you|is there|are there|do you|does)\b/i.test(prompt),
  ).length
  const polite = prompts.filter((prompt) => /\b(?:please|thanks|thank you|appreciate it)\b/i.test(prompt)).length
  const communication: RecipePersonaCommunication = {}
  if (short / prompts.length >= 0.5) communication.verbosity = "concise"
  else if (long / prompts.length >= 0.4) communication.verbosity = "detailed"
  if (questions / prompts.length >= 0.4) communication.directness = "exploratory"
  else if (short / prompts.length >= 0.5) communication.directness = "direct"
  if (polite >= 2 && polite / prompts.length >= 0.25) communication.tone = "warm"
  return communication
}

function evidenceHabits(input: RecipeEvidence, prompts: string[]): RecipeHabits {
  const habits: RecipeHabits = {}
  const changed = input.changedFiles?.length ?? 0
  const sensitive = (input.scopes ?? []).some((scope) =>
    /^(?:bash|shell|edit|write|computer|screen|input|browser)/i.test(scope),
  )
  if (input.autoApprove !== undefined) habits.askBeforeDestructive = !input.autoApprove
  else if (sensitive) habits.askBeforeDestructive = true
  if (changed > 0 || input.autoApprove === false) habits.verifyChanges = true
  if ((input.commands ?? []).some((command) => TEST_COMMAND.test(command))) habits.preferTests = true
  if (
    prompts.filter((prompt) =>
      /\b(?:plan|explain|walk me through|before (?:you|making|editing|changing))\b/i.test(prompt),
    ).length >= 2
  )
    habits.explainBeforeActing = true
  if (input.terminal) habits.keepTerminalOpen = true
  if (input.localOnly) habits.preferLocal = true
  return habits
}

function evidenceConventions(input: RecipeEvidence): string[] {
  const observed = [...(input.files ?? []), ...(input.changedFiles ?? []), ...(input.projectFiles ?? [])]
  const conventions = observed.flatMap((file) => {
    const byExtension = extensionConventions[extensionOf(file) ?? ""]
    const byConfig = configConvention(file)
    return [byExtension, byConfig].filter((value): value is string => !!value)
  })
  const commits = input.commits ?? commitsFromCommands(input.commands ?? [])
  if (commits.filter((message) => CONVENTIONAL_COMMIT.test(message)).length >= 2) {
    conventions.push("conventional commits")
  }
  return uniqueStrings(conventions, 6)
}

function extensionOf(file: string): string | undefined {
  const name = file.split(/[\\/]/).at(-1) ?? file
  const index = name.lastIndexOf(".")
  if (index <= 0 || index === name.length - 1) return
  return name.slice(index + 1).toLowerCase()
}

function configConvention(file: string): string | undefined {
  const name = (file.split(/[\\/]/).at(-1) ?? file).toLowerCase()
  if (name === "tsconfig.json" || name.startsWith("tsconfig.")) return "TypeScript"
  if (name === "package.json") return "Node"
  if (name === "bun.lock" || name === "bun.lockb") return "Bun"
  if (name === "pnpm-lock.yaml") return "pnpm"
  if (name === "yarn.lock") return "Yarn"
  if (name === "package-lock.json") return "npm"
  if (name === "cargo.toml" || name === "rust-toolchain.toml" || name === "rust-toolchain") return "Rust"
  if (
    name === "pyproject.toml" ||
    name === "requirements.txt" ||
    name === "setup.py" ||
    name === "poetry.lock" ||
    name === "uv.lock"
  )
    return "Python"
  if (name === "go.mod" || name === "go.sum") return "Go"
  if (name === "gemfile" || name === "gemfile.lock") return "Ruby"
  if (name === "pom.xml") return "Java"
  if (name === "build.gradle" || name === "build.gradle.kts") return "Gradle"
  if (name === "composer.json") return "PHP"
  if (name === "package.swift") return "Swift"
  if (name === "pubspec.yaml") return "Dart"
  if (name === "mix.exs") return "Elixir"
  if (name === "deno.json" || name === "deno.jsonc") return "Deno"
  if (name.startsWith("vitest.config.")) return "Vitest"
  if (name.startsWith("jest.config.")) return "Jest"
  if (name.startsWith("playwright.config.")) return "Playwright"
  if (name.startsWith("vite.config.")) return "Vite"
  if (name.startsWith("next.config.")) return "Next.js"
  if (name.startsWith("tailwind.config.")) return "Tailwind CSS"
  if (name.startsWith("eslint.config.") || name === ".eslintrc" || name.startsWith(".eslintrc.")) return "ESLint"
  if (name.startsWith("prettier.config.") || name === ".prettierrc" || name.startsWith(".prettierrc."))
    return "Prettier"
  return
}

function commitsFromCommands(commands: readonly string[]): string[] {
  return commands.flatMap((command) =>
    [...command.matchAll(COMMIT_ARGUMENT)].flatMap((match) => {
      const message = match[1] ?? match[2]
      return message ? [message] : []
    }),
  )
}

function buildHeadline(input: {
  communication: RecipePersonaCommunication
  habits: RecipeHabits
  conventions: string[]
  projectName?: string
}): string | undefined {
  const style: string[] = []
  if (input.communication.directness === "direct") style.push("direct")
  else if (input.communication.verbosity === "concise") style.push("concise")
  else if (input.communication.verbosity === "detailed") style.push("contextual")
  if (input.communication.tone === "warm") style.push("warm")
  if (input.habits.preferTests) style.push("test-first")
  else if (input.habits.verifyChanges) style.push("verification-minded")
  if (input.habits.preferLocal) style.push("local-first")
  const lead = style.slice(0, 2)
  const convention = input.conventions.find((value) => headlineConventions.has(value))
  if (lead.length === 0 && !convention) return
  const subject = lead.length > 0 ? `${capitalize(lead.join(", "))} work` : `${convention} work`
  const withConventions = lead.length > 0 && convention ? ` with ${convention}` : ""
  const project = input.projectName ? ` in ${oneLine(input.projectName)}` : ""
  return `${subject}${withConventions}${project}.`
}

function buildAbout(input: {
  communication: RecipePersonaCommunication
  habits: RecipeHabits
  conventions: string[]
  agent?: string
  mode?: "work" | "chat"
}): string | undefined {
  const clauses: string[] = []
  if (input.communication.verbosity === "concise") clauses.push("keep prompts short")
  else if (input.communication.verbosity === "detailed") clauses.push("give the agent plenty of context")
  if (input.communication.directness === "direct") clauses.push("say what you mean")
  else if (input.communication.directness === "exploratory") clauses.push("work by asking questions")
  if (input.communication.tone === "warm") clauses.push("keep the conversation warm")
  if (input.habits.verifyChanges) clauses.push("verify changes")
  if (input.habits.preferTests) clauses.push("lean on tests")
  if (input.habits.explainBeforeActing) clauses.push("ask for a plan before edits")
  if (input.habits.askBeforeDestructive) clauses.push("stop before destructive actions")
  if (input.agent && input.mode !== "chat") clauses.push(`prefer the ${oneLine(input.agent)} agent`)
  if (input.habits.keepTerminalOpen) clauses.push("keep a terminal close")
  if (input.habits.preferLocal) clauses.push("keep work local")
  const conventions = input.conventions.slice(0, 2)
  if (conventions.length > 0) clauses.push(`reach for ${conventions.join(" and ")}`)
  if (clauses.length === 0) return
  return `You ${joinNatural(clauses.slice(0, 6))}.`
}

function joinNatural(values: string[]): string {
  if (values.length <= 1) return values[0] ?? ""
  return `${values.slice(0, -1).join(", ")}${values.length > 2 ? "," : ""} and ${values.at(-1)}`
}

export function sessionRecipeEvidence(input: {
  messages: readonly Message[]
  parts: Record<string, readonly Part[] | undefined>
}): SessionRecipeEvidence {
  const userMessages = input.messages.filter(
    (message): message is Extract<Message, { role: "user" }> => message.role === "user",
  )
  return {
    prompts: uniqueStrings(
      userMessages.flatMap((message) =>
        (input.parts[message.id] ?? []).flatMap((part) =>
          part.type === "text" && !part.synthetic && !part.ignored && part.text.trim() ? [part.text] : [],
        ),
      ),
      40,
    ),
    changedFiles: uniqueStrings(
      userMessages.flatMap((message) =>
        (message.summary?.diffs ?? []).flatMap((diff) => (typeof diff.file === "string" ? [diff.file] : [])),
      ),
      24,
    ),
    attachedFiles: uniqueStrings(
      userMessages.flatMap((message) =>
        (input.parts[message.id] ?? []).flatMap((part) =>
          part.type === "file" && typeof part.filename === "string" ? [part.filename] : [],
        ),
      ),
      24,
    ),
    commands: uniqueStrings(
      input.messages.flatMap((message) =>
        (input.parts[message.id] ?? []).flatMap((part) =>
          part.type === "tool" && typeof part.state.input.command === "string" ? [part.state.input.command] : [],
        ),
      ),
      200,
    ),
  }
}

/**
 * The system prompt a session receives after the user chooses a recipe. It is
 * deliberately factual: the recipe describes standing preferences, never a new
 * task, and it cannot grant permissions on its own.
 */
export function recipeSystemPrompt(recipe: Recipe): string {
  const enabledLayout = (Object.keys(recipe.layout) as (keyof RecipeLayout)[])
    .filter((key) => recipe.layout[key])
    .map((key) => layoutNames[key])
  const worktree = recipe.project.worktree ? ` (worktree ${oneLine(recipe.project.worktree)})` : ""
  const traits = recipeTraits(recipe)
  const communication = recipeCommunicationStyle(recipe)
  const habits = activeRecipeHabits(recipe.habits)
  const conventions = recipe.conventions ?? []
  const contextFiles = recipeContextFiles(recipe)
  const attachment = recipe.attachment
  const attachmentDate = isoTimestampDate(attachment?.learnedAt)
  const attachmentLines: string[] = []
  if (attachment?.source) {
    const origin = attachment.source === "auto" ? "learned automatically from" : "created from"
    const title = attachment.sessionTitle ? `“${oneLine(attachment.sessionTitle)}”` : "a session"
    const project = attachment.projectName ? ` in ${oneLine(attachment.projectName)}` : ""
    const date = attachmentDate ? ` on ${attachmentDate}` : ""
    attachmentLines.push(`Attachment: ${origin} ${title}${project}${date}`)
  } else if (attachment?.projectName) {
    attachmentLines.push(`Attachment project: ${oneLine(attachment.projectName)}`)
  }
  return [
    `Workspace recipe: ${oneLine(recipe.name)}`,
    "The user selected this saved recipe for the current session. Treat it as standing working preferences, not as a new task, and follow it unless the user explicitly overrides it.",
    `Project: ${recipe.project.directory}${worktree}`,
    `Mode: ${recipe.mode === "chat" ? "chat" : "agent work"}`,
    recipe.agent
      ? `Recorded agent preference: ${oneLine(recipe.agent)} (the running agent may differ)`
      : "Recorded agent preference: none",
    recipe.model
      ? `Recorded model preference: ${recipe.model.providerID}/${recipe.model.modelID} (the running model may differ)`
      : "Recorded model preference: none",
    `Auto-approval: ${recipe.permissions.autoApprove ? "on for this project" : "off"}`,
    recipe.permissions.scopes.length > 0
      ? `Permission scopes observed while working this way: ${recipe.permissions.scopes.join(", ")}`
      : "Permission scopes observed while working this way: none recorded",
    recipe.superskills.length > 0
      ? `Enabled superskills: ${recipe.superskills.join(", ")}`
      : "Enabled superskills: none recorded",
    enabledLayout.length > 0
      ? `Layout preferences: keep ${enabledLayout.join(", ")} visible when relevant`
      : "Layout preferences: default",
    recipe.persona?.headline ? `Working style: ${oneLine(recipe.persona.headline)}` : undefined,
    recipe.persona?.about ? `About this working style: ${oneLine(recipe.persona.about)}` : undefined,
    traits.length > 0 ? `Traits: ${traits.join(", ")}` : undefined,
    communication.length > 0 ? `Communication style: ${communication.join(", ")}` : undefined,
    habits.length > 0 ? `Working habits: ${habits.map((habit) => habitPrompts[habit]).join("; ")}` : undefined,
    conventions.length > 0 ? `Project conventions: ${conventions.join(", ")}` : undefined,
    recipe.notes ? `Personal note from the user: ${oneLine(recipe.notes)}` : undefined,
    ...attachmentLines,
    contextFiles.length > 0
      ? `Context files to favor when relevant: ${contextFiles.join(", ")}`
      : "Context files to favor: none recorded",
    "This recipe only carries preferences. Do not widen permissions, change the project, or create new tasks because of it.",
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n")
}

export function useRecipes() {
  return {
    list: () => state.items,
    get(id: string) {
      return state.items.find((recipe) => recipe.id === id)
    },
    create(input: RecipeInput): Recipe {
      const now = Date.now()
      const recipe: Recipe = {
        ...input,
        nameSource: input.nameSource ?? (input.source === "auto" ? "auto" : undefined),
        id: uuid(),
        createdAt: now,
        updatedAt: now,
      }
      setState("items", (items) => [recipe, ...items].slice(0, MAX_RECIPES))
      save()
      return recipe
    },
    /**
     * Add imported recipes without ever replacing a local one. Duplicate ids and
     * names are skipped, so importing the same pack twice is a no-op.
     */
    addMany(input: readonly Recipe[]): Recipe[] {
      const ids = new Set(state.items.map((recipe) => recipe.id))
      const names = new Set(state.items.map((recipe) => recipe.name.trim().toLowerCase()))
      const candidates = input.flatMap((recipe) => {
        const name = recipe.name.trim().toLowerCase()
        if (ids.has(recipe.id) || names.has(name)) return []
        ids.add(recipe.id)
        names.add(name)
        return [recipe]
      })
      const added = candidates.slice(0, Math.max(0, MAX_RECIPES - state.items.length))
      if (added.length > 0) {
        setState("items", (items) => [...added, ...items].slice(0, MAX_RECIPES))
        save()
      }
      return added
    },
    rename(id: string, name: string) {
      const next = normalizeRecipeName(name)
      if (!next) return
      setState("items", (items) =>
        items.map((recipe) =>
          recipe.id === id ? { ...recipe, name: next, nameSource: "user", updatedAt: Date.now() } : recipe,
        ),
      )
      save()
    },
    update(id: string, patch: Partial<RecipeInput>) {
      const next = "notes" in patch ? { ...patch, notes: text(patch.notes, 1000) } : patch
      setState("items", (items) =>
        items.map((recipe) => (recipe.id === id ? { ...recipe, ...next, updatedAt: Date.now() } : recipe)),
      )
      save()
    },
    remove(id: string) {
      setState("items", (items) => items.filter((recipe) => recipe.id !== id))
      save()
    },
  }
}
