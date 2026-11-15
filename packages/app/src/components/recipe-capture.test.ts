import { describe, expect, test } from "bun:test"
import { OPS_SETTINGS } from "@/i18n/ops-settings"
import type { Recipe } from "./recipes"
import { recipeCaptureNotice, selectRecipeCapture, type RecipeCaptureInput } from "./recipe-capture"

const recipe = (id: string, patch: Partial<Recipe> = {}): Recipe => ({
  id,
  name: `Recipe ${id}`,
  createdAt: 1,
  updatedAt: 1,
  project: { directory: "/work/app" },
  mode: "work",
  permissions: { autoApprove: false, scopes: [] },
  superskills: [],
  layout: {
    showFileTree: false,
    showSearch: false,
    showStatus: false,
    showTerminal: false,
    showReasoningSummaries: false,
  },
  pinnedContext: [],
  source: "auto",
  sourceSessionID: "ses_1",
  ...patch,
})

const input = (patch: Partial<RecipeCaptureInput> = {}): RecipeCaptureInput => ({
  sessionID: "ses_1",
  child: false,
  captured: false,
  bindings: [],
  recipes: [],
  ...patch,
})

describe("selectRecipeCapture", () => {
  test("creates the first recipe for a session", () => {
    expect(selectRecipeCapture(input())).toEqual({ action: "create" })
  })

  test("never captures anything for child or subagent sessions", () => {
    expect(
      selectRecipeCapture(input({ child: true, recipes: [recipe("recipe-1")] })),
    ).toEqual({ action: "skip", reason: "child" })
  })

  test("evolves the recipe owned by the session when the marker was lost", () => {
    const owned = recipe("recipe-1")
    expect(
      selectRecipeCapture(input({ captured: false, recipes: [owned] })),
    ).toEqual({ action: "evolve", recipe: owned, source: "owned" })
  })

  test("does not evolve an owned recipe twice in the same session", () => {
    expect(
      selectRecipeCapture(input({ captured: true, recipes: [recipe("recipe-1")] })),
    ).toEqual({ action: "skip", reason: "captured" })
  })

  test("never evolves a frozen owned recipe", () => {
    expect(
      selectRecipeCapture(input({ recipes: [recipe("recipe-1", { frozen: true })] })),
    ).toEqual({ action: "skip", reason: "frozen" })
  })

  test("recreates a deleted recipe when its source session reopens", () => {
    expect(selectRecipeCapture(input({ captured: true }))).toEqual({ action: "create" })
  })

  test("evolves an automatic recipe bound to the session", () => {
    const bound = recipe("recipe-2", { sourceSessionID: "ses_2" })
    expect(
      selectRecipeCapture(
        input({
          bindings: [{ recipeID: "recipe-2", name: bound.name, system: "system", appliedAt: 10 }],
          recipes: [bound],
        }),
      ),
    ).toEqual({ action: "evolve", recipe: bound, source: "bound" })
  })

  test("does not evolve a frozen bound recipe", () => {
    const bound = recipe("recipe-2", { sourceSessionID: "ses_2", frozen: true })
    expect(
      selectRecipeCapture(
        input({
          bindings: [{ recipeID: "recipe-2", name: bound.name, system: "system", appliedAt: 10 }],
          recipes: [bound],
        }),
      ),
    ).toEqual({ action: "skip", reason: "frozen" })
  })

  test("does not evolve a bound recipe a second time in the same session", () => {
    const bound = recipe("recipe-2", { sourceSessionID: "ses_2" })
    expect(
      selectRecipeCapture(
        input({
          captured: true,
          bindings: [{ recipeID: "recipe-2", name: bound.name, system: "system", appliedAt: 10 }],
          recipes: [bound],
        }),
      ),
    ).toEqual({ action: "skip", reason: "captured" })
  })

  test("does not create an automatic sibling of a manual bound recipe", () => {
    const manual = recipe("recipe-2", { source: "manual", sourceSessionID: undefined })
    expect(
      selectRecipeCapture(
        input({
          bindings: [{ recipeID: "recipe-2", name: manual.name, system: "system", appliedAt: 10 }],
          recipes: [manual],
        }),
      ),
    ).toEqual({ action: "skip", reason: "bound" })
  })

  test("recreates a deleted recipe even when a manual recipe is now bound", () => {
    const manual = recipe("recipe-2", { source: "manual", sourceSessionID: undefined })
    expect(
      selectRecipeCapture(
        input({
          captured: true,
          bindings: [{ recipeID: "recipe-2", name: manual.name, system: "system", appliedAt: 10 }],
          recipes: [manual],
        }),
      ),
    ).toEqual({ action: "create" })
  })

  test("ignores bindings whose recipe was deleted so the source session can recreate it", () => {
    expect(
      selectRecipeCapture(
        input({
          captured: true,
          bindings: [{ recipeID: "recipe-deleted", name: "Deleted", system: "system", appliedAt: 10 }],
        }),
      ),
    ).toEqual({ action: "create" })
  })

  test("prefers the session's own recipe over a different automatic binding", () => {
    const owned = recipe("recipe-1")
    const bound = recipe("recipe-2", { sourceSessionID: "ses_2" })
    expect(
      selectRecipeCapture(
        input({
          bindings: [{ recipeID: "recipe-2", name: bound.name, system: "system", appliedAt: 10 }],
          recipes: [bound, owned],
        }),
      ),
    ).toEqual({ action: "evolve", recipe: owned, source: "owned" })
  })

  test("keeps one recipe per session across distinct sessions", () => {
    const first = recipe("recipe-1", { sourceSessionID: "ses_1" })
    const second = recipe("recipe-2", { sourceSessionID: "ses_2" })
    expect(selectRecipeCapture(input({ recipes: [first, second] }))).toEqual({
      action: "evolve",
      recipe: first,
      source: "owned",
    })
    expect(selectRecipeCapture(input({ sessionID: "ses_2", recipes: [first, second] }))).toEqual({
      action: "evolve",
      recipe: second,
      source: "owned",
    })
  })

  test("does not treat another session's recipe as owned", () => {
    expect(
      selectRecipeCapture(input({ recipes: [recipe("recipe-2", { sourceSessionID: "ses_2" })] })),
    ).toEqual({ action: "create" })
  })

  test("does not treat a manual recipe as an owned source", () => {
    expect(
      selectRecipeCapture(input({ recipes: [recipe("recipe-1", { source: "manual" })] })),
    ).toEqual({ action: "create" })
  })

  test("evolves a single legacy duplicate instead of creating another", () => {
    const older = recipe("recipe-1", { updatedAt: 1 })
    const newer = recipe("recipe-2", { updatedAt: 2 })
    expect(selectRecipeCapture(input({ recipes: [older, newer] }))).toEqual({
      action: "evolve",
      recipe: newer,
      source: "owned",
    })
  })

  test("evolves the most recently bound automatic recipe", () => {
    const older = recipe("recipe-1", { sourceSessionID: "ses_2" })
    const newer = recipe("recipe-2", { sourceSessionID: "ses_3" })
    expect(
      selectRecipeCapture(
        input({
          bindings: [
            { recipeID: "recipe-1", name: older.name, system: "system", appliedAt: 1 },
            { recipeID: "recipe-2", name: newer.name, system: "system", appliedAt: 2 },
          ],
          recipes: [older, newer],
        }),
      ),
    ).toEqual({ action: "evolve", recipe: newer, source: "bound" })
  })
})

describe("recipeCaptureNotice", () => {
  test("describes a created recipe with its session title", () => {
    expect(recipeCaptureNotice({ created: true, name: "The Quiet Builder", sessionTitle: " Fix login " })).toEqual({
      titleKey: "ops.recipes.auto.created",
      descriptionKey: "ops.recipes.auto.createdFromSession",
      params: { name: "The Quiet Builder", session: "Fix login" },
    })
  })

  test("describes an updated recipe with its session title", () => {
    expect(recipeCaptureNotice({ created: false, name: "Review", sessionTitle: "Fix login" })).toEqual({
      titleKey: "ops.recipes.auto.evolved",
      descriptionKey: "ops.recipes.auto.evolvedFromSession",
      params: { name: "Review", session: "Fix login" },
    })
  })

  test("falls back to this session when the title is unavailable", () => {
    expect(recipeCaptureNotice({ created: true, name: "Review" })).toEqual({
      titleKey: "ops.recipes.auto.created",
      descriptionKey: "ops.recipes.auto.createdDescription",
      params: { name: "Review" },
    })
    expect(recipeCaptureNotice({ created: false, name: "Review", sessionTitle: "   " })).toEqual({
      titleKey: "ops.recipes.auto.evolved",
      descriptionKey: "ops.recipes.auto.evolvedDescription",
      params: { name: "Review" },
    })
  })
})

describe("recipe capture toast copy", () => {
  test("names the recipe and source session instead of pointing at Settings", () => {
    expect(OPS_SETTINGS["ops.recipes.auto.created"]).toBe("Recipe created")
    expect(OPS_SETTINGS["ops.recipes.auto.evolved"]).toBe("Recipe updated")
    expect(OPS_SETTINGS["ops.recipes.auto.createdFromSession"]).toBe(
      "“{{name}}” was learned from “{{session}}”.",
    )
    expect(OPS_SETTINGS["ops.recipes.auto.evolvedFromSession"]).toBe(
      "“{{name}}” was updated from “{{session}}”.",
    )
    expect(OPS_SETTINGS["ops.recipes.auto.createdDescription"]).toBe("“{{name}}” was learned from this session.")
    expect(OPS_SETTINGS["ops.recipes.auto.evolvedDescription"]).toBe("“{{name}}” was updated from this session.")
    for (const [key, value] of Object.entries(OPS_SETTINGS)) {
      if (!key.startsWith("ops.recipes.auto.")) continue
      expect(value).not.toContain("Settings → Recipes")
    }
  })

  test("uses a neutral fallback name without a project or username", () => {
    expect(OPS_SETTINGS["ops.recipes.auto.name"]).toBe("Working style")
    expect(OPS_SETTINGS["ops.recipes.manual.name"]).toBe("Working style")
    expect(OPS_SETTINGS["ops.recipes.defaultName"]).toBe("Working style")
    for (const key of ["ops.recipes.auto.name", "ops.recipes.manual.name", "ops.recipes.defaultName"] as const) {
      expect(OPS_SETTINGS[key]).not.toContain("{{project}}")
      expect(OPS_SETTINGS[key]).not.toContain("{{title}}")
    }
  })
})
