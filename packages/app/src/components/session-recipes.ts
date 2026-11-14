import { createSignal } from "solid-js"
import { recipeSystemPrompt, type Recipe } from "./recipes"

// A session recipe is a snapshot of the recipe text loaded into the system
// prompt for the rest of a session. The snapshot matters: editing or deleting
// the saved recipe later must not silently change a session that is already
// running. Bindings stay in local storage next to the recipes themselves.
export interface SessionRecipeBinding {
  recipeID: string
  name: string
  system: string
  appliedAt: number
}

/** Two working styles can coexist; a third would make the prompt contradictory. */
export const MAX_SESSION_RECIPES = 2

const STORAGE_KEY = "omnia.session-recipes.v1"
const MAX_BINDINGS = 250

export type SessionRecipeSetResult =
  | { readonly ok: true; readonly binding: SessionRecipeBinding }
  | { readonly ok: false; readonly reason: "full" }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function normalize(value: unknown): SessionRecipeBinding | undefined {
  if (!isRecord(value)) return
  if (typeof value.recipeID !== "string" || value.recipeID.length === 0) return
  if (typeof value.name !== "string" || value.name.trim().length === 0) return
  if (typeof value.system !== "string" || value.system.trim().length === 0) return
  return {
    recipeID: value.recipeID,
    name: value.name.trim(),
    system: value.system,
    appliedAt: typeof value.appliedAt === "number" ? value.appliedAt : Date.now(),
  }
}

function normalizeList(value: unknown): SessionRecipeBinding[] {
  // Older builds stored one object per session. Accept that shape and keep it
  // as a one-recipe list so existing sessions survive the upgrade.
  const entries = Array.isArray(value) ? value : [value]
  const seen = new Set<string>()
  const list: SessionRecipeBinding[] = []
  for (const entry of entries) {
    const binding = normalize(entry)
    if (!binding || seen.has(binding.recipeID)) continue
    seen.add(binding.recipeID)
    list.push(binding)
    if (list.length === MAX_SESSION_RECIPES) break
  }
  return list
}

function load(): Record<string, SessionRecipeBinding[]> {
  if (typeof localStorage === "undefined") return {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}")
    if (!isRecord(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([sessionID, entry]) => {
        const list = normalizeList(entry)
        return list.length > 0 ? [[sessionID, list]] : []
      }),
    )
  } catch {
    return {}
  }
}

const [bindings, setBindings] = createSignal<Record<string, SessionRecipeBinding[]>>(load())

function newest(list: SessionRecipeBinding[]) {
  return list.reduce((latest, binding) => Math.max(latest, binding.appliedAt), 0)
}

function persist(next: Record<string, SessionRecipeBinding[]>) {
  setBindings(next)
  if (typeof localStorage === "undefined") return
  try {
    const entries = Object.entries(next)
      .map(([sessionID, list]) => [sessionID, list.slice(0, MAX_SESSION_RECIPES)] as const)
      .filter(([, list]) => list.length > 0)
      .sort(([, left], [, right]) => newest(right) - newest(left))
      .slice(0, MAX_BINDINGS)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // A full store must not break sending.
  }
}

function read(sessionID: string): SessionRecipeBinding[] {
  // Storage is shared between windows; the signal is the local fallback when a
  // previous write could not be persisted.
  return load()[sessionID] ?? bindings()[sessionID] ?? []
}

export function sessionRecipeBindings(sessionID: string | undefined): SessionRecipeBinding[] {
  if (sessionID === undefined) return []
  return bindings()[sessionID] ?? []
}

/** The first bound recipe, kept for callers that only need "is one active?". */
export function sessionRecipeBinding(sessionID: string | undefined): SessionRecipeBinding | undefined {
  return sessionRecipeBindings(sessionID)[0]
}

export function sessionRecipeCount(sessionID: string | undefined): number {
  return sessionRecipeBindings(sessionID).length
}

export function sessionRecipeFull(sessionID: string | undefined): boolean {
  return sessionRecipeCount(sessionID) >= MAX_SESSION_RECIPES
}

export function sessionRecipeSystem(sessionID: string | undefined): string | undefined {
  if (sessionID === undefined) return
  // Read storage as the source of truth so a recipe applied in another window
  // still reaches the next prompt in this one.
  const list = load()[sessionID] ?? bindings()[sessionID] ?? []
  if (list.length === 0) return
  if (list.length === 1) return list[0]!.system
  return [
    `The user selected ${list.length} workspace recipes for this session. All of them are standing working preferences. Follow all of them; where they conflict, prefer the instruction that is more specific to the current project.`,
    ...list.map((binding) => binding.system),
  ].join("\n\n---\n\n")
}

export function setSessionRecipe(sessionID: string, recipe: Recipe): SessionRecipeSetResult {
  const current = read(sessionID)
  const index = current.findIndex((binding) => binding.recipeID === recipe.id)
  if (index === -1 && current.length >= MAX_SESSION_RECIPES) return { ok: false, reason: "full" }
  const binding: SessionRecipeBinding = {
    recipeID: recipe.id,
    name: recipe.name,
    system: recipeSystemPrompt(recipe),
    appliedAt: Date.now(),
  }
  const next =
    index === -1
      ? [...current, binding]
      : current.map((entry, position) => (position === index ? binding : entry))
  persist({ ...bindings(), [sessionID]: next })
  return { ok: true, binding }
}

export function clearSessionRecipe(sessionID: string, recipeID?: string) {
  const current = read(sessionID)
  if (current.length === 0) return
  const next = { ...bindings() }
  if (recipeID === undefined) {
    delete next[sessionID]
  } else {
    const remaining = current.filter((binding) => binding.recipeID !== recipeID)
    if (remaining.length === 0) delete next[sessionID]
    else next[sessionID] = remaining
  }
  persist(next)
}

export function useSessionRecipes() {
  return {
    bindings: sessionRecipeBindings,
    binding: sessionRecipeBinding,
    count: sessionRecipeCount,
    full: sessionRecipeFull,
    all: bindings,
    set: setSessionRecipe,
    clear: clearSessionRecipe,
  }
}
