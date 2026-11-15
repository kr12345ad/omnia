import type { Recipe } from "./recipes"
import type { SessionRecipeBinding } from "./session-recipes"

/**
 * How the open session should learn its recipe. A session may create one
 * recipe, evolve the recipe it already created, or evolve an automatic recipe
 * it explicitly bound to the session. It never creates a second recipe for the
 * same session, even when the persisted capture marker is lost.
 */
export type RecipeCapture =
  | { action: "create" }
  | { action: "evolve"; recipe: Recipe; source: "owned" | "bound" }
  | { action: "skip"; reason: "child" | "captured" | "frozen" | "bound" }

export interface RecipeCaptureInput {
  sessionID: string
  /** Subagent sessions are internal work and must not write workspace recipes. */
  child: boolean
  /** The localStorage capture marker, with an in-memory fallback. */
  captured: boolean
  bindings: readonly SessionRecipeBinding[]
  recipes: readonly Recipe[]
}

export function selectRecipeCapture(input: RecipeCaptureInput): RecipeCapture {
  if (input.child) return { action: "skip", reason: "child" }

  // An existing recipe whose source is this session is the strongest signal.
  // Prefer the most recently updated one so legacy duplicates never cause a
  // new recipe to be created.
  const owned = input.recipes
    .filter((recipe) => recipe.source === "auto" && recipe.sourceSessionID === input.sessionID)
    .sort((left, right) => right.updatedAt - left.updatedAt)[0]
  if (owned) return evolveOrSkip(owned, "owned", input.captured)

  const bound = input.bindings
    .slice()
    .sort((left, right) => right.appliedAt - left.appliedAt)
    .flatMap((binding) => {
      const recipe = input.recipes.find((entry) => entry.id === binding.recipeID)
      return recipe ? [recipe] : []
    })
  const autoBound = bound.find((recipe) => recipe.source === "auto")
  if (autoBound) return evolveOrSkip(autoBound, "bound", input.captured)

  // A manual recipe already in context is still "a recipe in this session".
  // Creating an automatic sibling would give the session two instructions.
  // Stale bindings to deleted recipes do not count.
  if (bound.length > 0 && !input.captured) return { action: "skip", reason: "bound" }

  // A marker without a surviving recipe means the user deleted it. Reopening
  // the source session is how they get it back, even if another recipe has
  // been applied to the session since.
  return { action: "create" }
}

function evolveOrSkip(recipe: Recipe, source: "owned" | "bound", captured: boolean): RecipeCapture {
  if (recipe.frozen) return { action: "skip", reason: "frozen" }
  if (captured) return { action: "skip", reason: "captured" }
  return { action: "evolve", recipe, source }
}

export interface RecipeCaptureNotice {
  titleKey: "ops.recipes.auto.created" | "ops.recipes.auto.evolved"
  descriptionKey:
    | "ops.recipes.auto.createdDescription"
    | "ops.recipes.auto.createdFromSession"
    | "ops.recipes.auto.evolvedDescription"
    | "ops.recipes.auto.evolvedFromSession"
  params: { name: string; session?: string }
}

/** Session-aware toast copy for a recipe that was just created or evolved. */
export function recipeCaptureNotice(input: {
  created: boolean
  name: string
  sessionTitle?: string
}): RecipeCaptureNotice {
  const session = input.sessionTitle?.trim()
  if (input.created) {
    return {
      titleKey: "ops.recipes.auto.created",
      descriptionKey: session ? "ops.recipes.auto.createdFromSession" : "ops.recipes.auto.createdDescription",
      params: session ? { name: input.name, session } : { name: input.name },
    }
  }
  return {
    titleKey: "ops.recipes.auto.evolved",
    descriptionKey: session ? "ops.recipes.auto.evolvedFromSession" : "ops.recipes.auto.evolvedDescription",
    params: session ? { name: input.name, session } : { name: input.name },
  }
}
