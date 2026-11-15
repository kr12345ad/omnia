import {
  normalizeRecipe,
  RECIPE_TRAITS,
  type Recipe,
  type RecipeHabits,
  type RecipeLayout,
  type RecipeModel,
  type RecipePersona,
} from "./recipes"
import {
  isRecord,
  packFailure,
  packIssue,
  PACK_ITEM_ID,
  PACK_MAX_ITEMS,
  PACK_MAX_SCOPES,
  PACK_SCOPE,
  parsePackJSON,
  readBooleanMap,
  readItemID,
  readLine,
  readName,
  readPackEnvelope,
  readPermissions,
  readStringArray,
  readText,
  readUnknownFields,
  hasSecret,
  redactLocalText,
  safePackName,
  redactSecrets,
  unsafeLabel,
  uniqueByName,
  uniqueExportName,
  type PackEnvelope,
  type PackIssue,
  type PackMeta,
  type PackResult,
} from "./marketplace-pack"

export const RECIPE_PACK_FORMAT = "omnia.recipe-pack/v1" as const

const LAYOUT_KEYS: readonly (keyof RecipeLayout)[] = [
  "showFileTree",
  "showSearch",
  "showStatus",
  "showTerminal",
  "showReasoningSummaries",
]
const HABIT_KEYS: readonly (keyof RecipeHabits)[] = [
  "verifyChanges",
  "preferTests",
  "explainBeforeActing",
  "askBeforeDestructive",
  "keepTerminalOpen",
  "preferLocal",
]
const SUPERSKILL_ID = /^[a-z0-9][a-z0-9-]{1,63}$/
const RECIPE_ITEM_KEYS = [
  "id",
  "name",
  "description",
  "mode",
  "agent",
  "model",
  "superskills",
  "layout",
  "persona",
  "habits",
  "conventions",
  "notes",
] as const

export interface RecipePackItem {
  id: string
  name: string
  description?: string
  mode: "work" | "chat"
  agent?: string
  model?: RecipeModel
  superskills: string[]
  layout: RecipeLayout
  persona?: RecipePersona
  habits?: RecipeHabits
  conventions: string[]
  notes?: string
}

export interface RecipePack extends PackMeta {
  format: typeof RECIPE_PACK_FORMAT
  recipes: RecipePackItem[]
}

export interface RecipePackPlanItem {
  item: RecipePackItem
  recipe: Recipe
  status: "new" | "duplicate"
  duplicateBy?: "id" | "name"
}

export interface RecipePackPlan {
  items: RecipePackPlanItem[]
  installable: Recipe[]
}

export interface RecipePackExportOptions {
  name: string
  description: string
  author: string
  id?: string
  version?: string
  now?: number
}

export function parseRecipePack(value: unknown): PackResult<RecipePack> {
  const envelope = readPackEnvelope(value, RECIPE_PACK_FORMAT, "recipes")
  if (!envelope.ok) return envelope
  return recipePackFromEnvelope(envelope.pack)
}

function recipePackFromEnvelope(envelope: PackEnvelope): PackResult<RecipePack> {
  const issues: PackIssue[] = []
  const items = envelope.items.flatMap((raw, index) => {
    const item = readRecipeItem(raw, `recipes[${index}]`, issues)
    return item ? [item] : []
  })
  uniqueByName(items, "recipes", issues)
  if (issues.length > 0) return { ok: false, issues }
  const { items: _items, ...meta } = envelope
  return {
    ok: true,
    pack: { ...meta, format: RECIPE_PACK_FORMAT, recipes: items },
  }
}

export function parseRecipePackJSON(text: unknown): PackResult<RecipePack> {
  const envelope = parsePackJSON(text, RECIPE_PACK_FORMAT, "recipes")
  if (!envelope.ok) return envelope
  return recipePackFromEnvelope(envelope.pack)
}

export function packRecipeID(packID: string, itemID: string): string {
  return `pack:${packID}:${itemID}`
}

/**
 * Turn a validated pack item into a local recipe. The imported recipe keeps the
 * working-style profile but never the exporter's project path, pinned files, or
 * session provenance. Scopes are recorded only; auto-approval always starts off.
 */
export function recipeFromPackItem(
  pack: RecipePack,
  item: RecipePackItem,
  directory: string,
  now: number,
): Recipe {
  const raw = {
    id: packRecipeID(pack.id, item.id),
    name: item.name,
    createdAt: now,
    updatedAt: now,
    project: { directory },
    mode: item.mode,
    agent: item.agent,
    model: item.model,
    permissions: { autoApprove: false, scopes: pack.permissions.scopes },
    superskills: item.superskills,
    layout: item.layout,
    pinnedContext: [],
    persona: item.persona,
    habits: item.habits,
    conventions: item.conventions,
    notes: item.notes,
  }
  // The pack schema already validated every field, and the caller supplies a
  // non-empty directory, so normalization cannot reject this recipe.
  return normalizeRecipe(raw)!
}

export function planRecipePackImport(
  pack: RecipePack,
  existing: readonly Recipe[],
  options: { directory: string; now?: number },
): PackResult<RecipePackPlan> {
  if (options.directory.trim().length === 0) return packFailure("missing-field", "project.directory")
  const now = options.now ?? Date.now()
  const ids = new Set(existing.map((recipe) => recipe.id))
  const names = new Set(existing.map((recipe) => recipe.name.trim().toLowerCase()))
  const items = pack.recipes.map((item) => {
    const recipe = recipeFromPackItem(pack, item, options.directory, now)
    const duplicateBy = ids.has(recipe.id)
      ? ("id" as const)
      : names.has(recipe.name.trim().toLowerCase())
        ? ("name" as const)
        : undefined
    return {
      item,
      recipe,
      status: duplicateBy ? ("duplicate" as const) : ("new" as const),
      ...(duplicateBy ? { duplicateBy } : {}),
    }
  })
  return {
    ok: true,
    pack: {
      items,
      installable: items.flatMap((item) => (item.status === "new" ? [item.recipe] : [])),
    },
  }
}

/**
 * Build a portable pack from local recipes. Project paths, pinned files,
 * attachments, session ids, and source-session ids stay on this computer. The
 * persona, habits, conventions, and notes travel after path redaction.
 */
export function buildRecipePack(recipes: readonly Recipe[], options: RecipePackExportOptions): RecipePack {
  const now = options.now ?? Date.now()
  const used = new Set<string>()
  const names = new Set<string>()
  const items = recipes.slice(0, PACK_MAX_ITEMS).map((recipe, index) => {
    const id = exportItemID(recipe, index, used)
    const description = itemDescription(recipe)
    const model = exportModel(recipe.model)
    const persona = exportPersona(recipe.persona)
    const habits = exportHabits(recipe.habits)
    const notes = redactProfileText(recipe.notes)
    return {
      id,
      name: uniqueExportName(recipe.name, names),
      ...(description ? { description } : {}),
      mode: recipe.mode,
      ...(recipe.agent && recipe.agent.length <= 80 && !unsafeLabel(recipe.agent) && !hasSecret(recipe.agent)
        ? { agent: recipe.agent }
        : {}),
      ...(model ? { model } : {}),
      superskills: recipe.superskills.filter((skill) => SUPERSKILL_ID.test(skill)),
      layout: { ...recipe.layout },
      ...(persona ? { persona } : {}),
      ...(habits ? { habits } : {}),
      conventions: (recipe.conventions ?? []).filter((value) => value.length <= 40 && !unsafeLabel(value)),
      ...(notes ? { notes } : {}),
    } satisfies RecipePackItem
  })
  const id = options.id ?? `user.${now.toString(36)}`
  return {
    format: RECIPE_PACK_FORMAT,
    id,
    name: safePackName(options.name, id),
    description: options.description,
    author: options.author,
    version: options.version ?? "1.0.0",
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    permissions: {
      scopes: [...new Set(recipes.flatMap((recipe) => recipe.permissions.scopes))]
        .filter((scope) => PACK_SCOPE.test(scope))
        .slice(0, PACK_MAX_SCOPES),
    },
    recipes: items,
  }
}

function readRecipeItem(value: unknown, path: string, issues: PackIssue[]): RecipePackItem | undefined {
  if (!isRecord(value)) {
    issues.push(packIssue("not-object", path))
    return
  }
  readUnknownFields(value, path, RECIPE_ITEM_KEYS, issues)
  const id = readItemID(value.id, `${path}.id`, issues)
  const name = readName(value.name, `${path}.name`, issues)
  const description = readLine(value.description, `${path}.description`, 300, issues, false)
  const mode = value.mode === undefined ? "work" : value.mode === "chat" || value.mode === "work" ? value.mode : undefined
  if (mode === undefined) issues.push(packIssue("invalid-field", `${path}.mode`))
  const agent = readName(value.agent, `${path}.agent`, issues, false)
  const model = readModel(value.model, `${path}.model`, issues)
  const superskills =
    readStringArray(value.superskills, `${path}.superskills`, 32, 64, issues, SUPERSKILL_ID) ?? []
  const layout = readBooleanMap(value.layout, `${path}.layout`, LAYOUT_KEYS, issues) ?? {}
  const persona = readPersona(value.persona, `${path}.persona`, issues)
  const habits = readBooleanMap(value.habits, `${path}.habits`, HABIT_KEYS, issues) ?? {}
  const conventions = readConventions(value.conventions, `${path}.conventions`, issues)
  const notes = readText(value.notes, `${path}.notes`, 1000, issues)
  if (!id || !name || mode === undefined) return
  return {
    id,
    name,
    ...(description ? { description } : {}),
    mode,
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
    superskills,
    layout: {
      showFileTree: layout.showFileTree === true,
      showSearch: layout.showSearch === true,
      showStatus: layout.showStatus === true,
      showTerminal: layout.showTerminal === true,
      showReasoningSummaries: layout.showReasoningSummaries === true,
    },
    ...(persona ? { persona } : {}),
    ...(Object.keys(habits).length > 0 ? { habits: habits as RecipeHabits } : {}),
    conventions,
    ...(notes ? { notes } : {}),
  }
}

function readModel(value: unknown, path: string, issues: PackIssue[]): RecipeModel | undefined {
  if (value === undefined) return
  if (!isRecord(value)) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  readUnknownFields(value, path, ["providerID", "modelID", "variant"], issues)
  const providerID = readModelPart(value.providerID, `${path}.providerID`, issues)
  const modelID = readModelPart(value.modelID, `${path}.modelID`, issues)
  const variant = readModelPart(value.variant, `${path}.variant`, issues)
  if (!providerID || !modelID) return
  return { providerID, modelID, ...(variant ? { variant } : {}) }
}

function readModelPart(value: unknown, path: string, issues: PackIssue[]): string | undefined {
  if (value === undefined || value === null) return
  if (typeof value !== "string") {
    issues.push(packIssue("invalid-field", path))
    return
  }
  const part = value.trim()
  if (part.length === 0 || part.length > 160 || /[\u0000-\u001f\u007f]/.test(part)) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  return part
}

function readPersona(value: unknown, path: string, issues: PackIssue[]): RecipePersona | undefined {
  if (value === undefined) return
  if (!isRecord(value)) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  readUnknownFields(value, path, ["headline", "about", "traits", "communication"], issues)
  const headline = readLine(value.headline, `${path}.headline`, 180, issues, false)
  const about = readLine(value.about, `${path}.about`, 600, issues, false)
  const traits = readTraits(value.traits, `${path}.traits`, issues)
  const communication = readCommunication(value.communication, `${path}.communication`, issues)
  if (!headline && !about && traits.length === 0 && !communication) return
  return {
    ...(headline ? { headline } : {}),
    ...(about ? { about } : {}),
    ...(traits.length > 0 ? { traits } : {}),
    ...(communication ? { communication } : {}),
  }
}

function readTraits(value: unknown, path: string, issues: PackIssue[]): string[] {
  const traits = readStringArray(value, path, 8, 40, issues) ?? []
  return [...new Set(traits.map((trait) => trait.toLowerCase()))].filter((trait) => {
    if (RECIPE_TRAITS.has(trait)) return true
    issues.push(packIssue("invalid-field", path, trait))
    return false
  })
}

function readCommunication(
  value: unknown,
  path: string,
  issues: PackIssue[],
): RecipePersona["communication"] | undefined {
  if (value === undefined) return
  if (!isRecord(value)) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  readUnknownFields(value, path, ["tone", "verbosity", "directness"], issues)
  const tone = readLine(value.tone, `${path}.tone`, 40, issues, false)
  const verbosity = readLine(value.verbosity, `${path}.verbosity`, 40, issues, false)
  const directness = readLine(value.directness, `${path}.directness`, 40, issues, false)
  if (!tone && !verbosity && !directness) return
  return {
    ...(tone ? { tone } : {}),
    ...(verbosity ? { verbosity } : {}),
    ...(directness ? { directness } : {}),
  }
}

function readConventions(value: unknown, path: string, issues: PackIssue[]): string[] {
  const conventions = readStringArray(value, path, 12, 40, issues) ?? []
  return conventions.filter((convention) => {
    if (!unsafeLabel(convention)) return true
    issues.push(packIssue("invalid-field", path, convention))
    return false
  })
}

function exportItemID(recipe: Recipe, index: number, used: Set<string>): string {
  const base =
    recipe.id
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .replace(/^[^A-Za-z0-9]+/, "")
      .slice(0, 64) || "item"
  const id = used.has(base) ? `${base.slice(0, 56)}-${index + 1}` : base
  used.add(id)
  return PACK_ITEM_ID.test(id) ? id : `item-${index + 1}`
}

function exportModel(model: RecipeModel | undefined): RecipeModel | undefined {
  if (!model) return
  const providerID = model.providerID.trim()
  const modelID = model.modelID.trim()
  if (!providerID || !modelID || providerID.length > 160 || modelID.length > 160) return
  if (/[\u0000-\u001f\u007f]/.test(`${providerID}${modelID}`)) return
  const variant =
    typeof model.variant === "string" &&
    model.variant.trim().length > 0 &&
    model.variant.length <= 160 &&
    !/[\u0000-\u001f\u007f]/.test(model.variant)
      ? model.variant.trim()
      : undefined
  return { providerID, modelID, ...(variant ? { variant } : {}) }
}

function redactProfileText(value: string | undefined): string | undefined {
  return redactSecrets(redactLocalText(value?.replace(/(?:https?:\/\/|www\.)\S+/gi, "")))
}

function itemDescription(recipe: Recipe): string | undefined {
  const value = recipe.persona?.headline ?? recipe.persona?.about
  return redactProfileText(value)?.slice(0, 300)
}

function exportPersona(persona: RecipePersona | undefined): RecipePersona | undefined {
  if (!persona) return
  const headline = redactProfileText(persona.headline)
  const about = redactProfileText(persona.about)
  const traits = (persona.traits ?? []).filter((trait) => RECIPE_TRAITS.has(trait))
  const communication = persona.communication
  const next: RecipePersona = {
    ...(headline ? { headline } : {}),
    ...(about ? { about } : {}),
    ...(traits.length > 0 ? { traits } : {}),
    ...(communication ? { communication } : {}),
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function exportHabits(habits: RecipeHabits | undefined): RecipeHabits | undefined {
  if (!habits) return
  const next = Object.fromEntries(
    HABIT_KEYS.flatMap((key) => (habits[key] === true ? [[key, true] as const] : [])),
  ) as RecipeHabits
  return Object.keys(next).length > 0 ? next : undefined
}

const COMMUNITY_RAW: readonly unknown[] = [
  {
    format: RECIPE_PACK_FORMAT,
    id: "community.review-loop",
    name: "Review loop",
    description: "A diff-first review pass and a short pre-release check.",
    author: "Omnia",
    version: "1.0.0",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    permissions: { scopes: ["bash", "edit", "read"] },
    recipes: [
      {
        id: "diff-review",
        name: "Diff review",
        description: "Read the change, run the tests, and report only what the evidence supports.",
        mode: "work",
        superskills: [],
        layout: { showFileTree: true, showSearch: false, showStatus: false, showTerminal: true, showReasoningSummaries: false },
        persona: {
          headline: "Evidence-first review work.",
          about: "You read the diff before running anything, keep the review to what changed, and say when a claim has no test behind it.",
          traits: ["direct", "concise"],
          communication: { tone: "direct", verbosity: "concise" },
        },
        habits: { verifyChanges: true, preferTests: true, askBeforeDestructive: true },
        conventions: ["TypeScript"],
      },
      {
        id: "release-check",
        name: "Release check",
        description: "A short pass over tests, changelog, version, and the worktree before shipping.",
        mode: "work",
        superskills: [],
        layout: {
          showFileTree: true,
          showSearch: false,
          showStatus: true,
          showTerminal: true,
          showReasoningSummaries: false,
        },
        persona: {
          headline: "Calm, check-by-check release work.",
          about: "You run the full test command, read the changelog, confirm the version, and check for stray files before calling a release done.",
          traits: ["detailed", "direct"],
          communication: { verbosity: "detailed", directness: "direct" },
        },
        habits: { verifyChanges: true, preferTests: true, askBeforeDestructive: true },
        conventions: ["conventional commits"],
      },
    ],
  },
  {
    format: RECIPE_PACK_FORMAT,
    id: "community.frontend-polish",
    name: "Frontend polish",
    description: "Two passes for interface work: spacing and type, then keyboard and screen-reader checks.",
    author: "Omnia",
    version: "1.0.0",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    permissions: { scopes: ["bash", "edit", "read"] },
    recipes: [
      {
        id: "design-pass",
        name: "Design pass",
        description: "Tighten spacing, type, and color against the existing design system.",
        mode: "work",
        superskills: [],
        layout: { showFileTree: true, showSearch: false, showStatus: false, showTerminal: true, showReasoningSummaries: false },
        persona: {
          headline: "Quiet, system-led interface work.",
          about: "You keep the existing design language, fix spacing and type first, and leave motion until the layout reads without it.",
          traits: ["detailed", "direct"],
          communication: { verbosity: "detailed", directness: "direct" },
        },
        habits: { verifyChanges: true, explainBeforeActing: true },
        conventions: ["Tailwind CSS", "TypeScript"],
      },
      {
        id: "a11y-sweep",
        name: "Accessibility sweep",
        description: "Check focus order, labels, contrast, and reduced motion before closing the task.",
        mode: "work",
        superskills: [],
        layout: { showFileTree: true, showSearch: false, showStatus: false, showTerminal: true, showReasoningSummaries: false },
        persona: {
          headline: "Keyboard-first accessibility work.",
          about: "You tab through the change, name every control, check contrast, and respect reduced-motion settings.",
          traits: ["detailed", "contextual"],
          communication: { verbosity: "detailed" },
        },
        habits: { verifyChanges: true, preferTests: true, askBeforeDestructive: true },
        conventions: ["TypeScript"],
      },
    ],
  },
]

export const COMMUNITY_RECIPE_PACKS: readonly RecipePack[] = COMMUNITY_RAW.flatMap((raw) => {
  const parsed = parseRecipePack(raw)
  return parsed.ok ? [parsed.pack] : []
})
