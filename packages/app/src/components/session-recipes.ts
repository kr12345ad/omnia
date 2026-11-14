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

const STORAGE_KEY = "omnia.session-recipes.v1"
const MAX_BINDINGS = 250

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

function load(): Record<string, SessionRecipeBinding> {
  if (typeof localStorage === "undefined") return {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}")
    if (!isRecord(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([sessionID, entry]) => {
        const binding = normalize(entry)
        return binding ? [[sessionID, binding]] : []
      }),
    )
  } catch {
    return {}
  }
}

const [bindings, setBindings] = createSignal<Record<string, SessionRecipeBinding>>(load())

function persist(next: Record<string, SessionRecipeBinding>) {
  setBindings(next)
  if (typeof localStorage === "undefined") return
  try {
    const entries = Object.entries(next)
      .sort(([, left], [, right]) => right.appliedAt - left.appliedAt)
      .slice(0, MAX_BINDINGS)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // A full store must not break sending.
  }
}

export function sessionRecipeBinding(sessionID: string | undefined): SessionRecipeBinding | undefined {
  if (sessionID === undefined) return
  return bindings()[sessionID]
}

export function sessionRecipeSystem(sessionID: string | undefined): string | undefined {
  if (sessionID === undefined) return
  // Read storage as the source of truth so a recipe applied in another window
  // still reaches the next prompt in this one.
  return (load()[sessionID] ?? bindings()[sessionID])?.system
}

export function setSessionRecipe(sessionID: string, recipe: Recipe): SessionRecipeBinding {
  const binding: SessionRecipeBinding = {
    recipeID: recipe.id,
    name: recipe.name,
    system: recipeSystemPrompt(recipe),
    appliedAt: Date.now(),
  }
  persist({ ...bindings(), [sessionID]: binding })
  return binding
}

export function clearSessionRecipe(sessionID: string) {
  const next = { ...bindings() }
  delete next[sessionID]
  persist(next)
}

export function useSessionRecipes() {
  return {
    binding: sessionRecipeBinding,
    all: bindings,
    set: setSessionRecipe,
    clear: clearSessionRecipe,
  }
}
