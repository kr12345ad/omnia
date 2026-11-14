import { beforeEach, describe, expect, test } from "bun:test"
import type { Recipe } from "./recipes"
import { clearSessionRecipe, sessionRecipeBinding, sessionRecipeSystem, setSessionRecipe } from "./session-recipes"

const recipe: Recipe = {
  id: "recipe-1",
  name: "Review",
  createdAt: 1,
  updatedAt: 1,
  project: { directory: "/work/app" },
  mode: "work",
  agent: "build",
  model: { providerID: "ollama", modelID: "qwen" },
  permissions: { autoApprove: false, scopes: [] },
  superskills: [],
  layout: {
    showFileTree: true,
    showSearch: false,
    showStatus: false,
    showTerminal: false,
    showReasoningSummaries: false,
  },
  pinnedContext: [],
}

describe("session recipe bindings", () => {
  beforeEach(() => clearSessionRecipe("ses_1"))

  test("stores a snapshot and exposes it to the prompt layer", () => {
    expect(sessionRecipeSystem("ses_1")).toBeUndefined()
    setSessionRecipe("ses_1", recipe)
    expect(sessionRecipeBinding("ses_1")).toMatchObject({ recipeID: "recipe-1", name: "Review" })
    expect(sessionRecipeSystem("ses_1")).toContain("Workspace recipe: Review")
  })

  test("removes a binding without touching the saved recipe", () => {
    setSessionRecipe("ses_1", recipe)
    clearSessionRecipe("ses_1")
    expect(sessionRecipeSystem("ses_1")).toBeUndefined()
  })

  test("snapshots personal fields into the session prompt", () => {
    setSessionRecipe("ses_1", {
      ...recipe,
      persona: {
        headline: "Direct, test-first work.",
        about: "You keep prompts short.",
        communication: { tone: "warm", verbosity: "concise", directness: "direct" },
      },
      habits: { verifyChanges: true, preferTests: true },
      conventions: ["TypeScript"],
      notes: "Prefer small diffs.",
      attachment: { source: "manual", sessionTitle: "Fix login", learnedAt: 1, projectName: "app" },
    })
    const system = sessionRecipeSystem("ses_1")
    expect(system).toContain("Working style: Direct, test-first work.")
    expect(system).toContain("Traits: warm, concise, direct")
    expect(system).toContain("Working habits: verify changes before finishing; run or prefer tests for changes")
    expect(system).toContain("Project conventions: TypeScript")
    expect(system).toContain("Personal note from the user: Prefer small diffs.")
    expect(system).toContain("Attachment: created from “Fix login” in app on 1970-01-01")
  })
})
