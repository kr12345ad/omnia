import { describe, expect, test } from "bun:test"
import type { Recipe } from "./recipes"
import {
  buildRecipeRefineEvidence,
  buildRecipeRefinePrompt,
  extractRecipeProfile,
  isRecipeRefineSession,
  mergeRecipeRefinement,
  shouldRefineRecipe,
  type RecipeRefineEvidence,
} from "./recipe-refine"

const recipe: Recipe = {
  id: "recipe-1",
  name: "How I work in omnia",
  createdAt: 1,
  updatedAt: 1,
  project: { directory: "/work/omnia" },
  mode: "work",
  agent: "build",
  model: { providerID: "ollama", modelID: "qwen" },
  permissions: { autoApprove: false, scopes: ["bash"] },
  superskills: ["memory"],
  layout: {
    showFileTree: true,
    showSearch: false,
    showStatus: false,
    showTerminal: false,
    showReasoningSummaries: false,
  },
  pinnedContext: ["src/app.ts"],
  persona: {
    headline: "Direct work with TypeScript in omnia.",
    about: "You keep prompts short and verify changes.",
    traits: ["direct"],
    communication: { directness: "direct", verbosity: "concise" },
  },
  habits: { verifyChanges: true, explainBeforeActing: true },
  conventions: ["TypeScript"],
  attachment: {
    source: "auto",
    sessionTitle: "Fix login",
    sessionID: "ses_1",
    learnedAt: 2,
    files: ["src/app.ts"],
    projectName: "omnia",
  },
  source: "auto",
  sourceSessionID: "ses_1",
}

const evidence: RecipeRefineEvidence = {
  prompts: Array.from({ length: 20 }, (_, index) => `prompt ${index + 1}`),
  commands: Array.from({ length: 30 }, (_, index) => `bun test ${index + 1}`),
  changedFiles: ["src/app.ts", "src/auth.ts"],
  conventions: ["TypeScript", "Vitest"],
  agent: "build",
  model: { providerID: "ollama", modelID: "qwen" },
  mode: "work",
  layout: recipe.layout,
  autoApprove: false,
  scopes: ["bash", "edit"],
  projectName: "omnia",
  sessionTitle: "Fix login",
}

describe("recipe refine evidence", () => {
  test("caps prompts and commands so the transcript is not sent", () => {
    const payload = buildRecipeRefineEvidence(evidence)
    expect(payload.prompts).toHaveLength(8)
    expect(payload.prompts[0]).toBe("prompt 13")
    expect(payload.commands).toHaveLength(12)
    expect(payload.commands[0]).toBe("bun test 19")
    expect(payload.changedFiles).toEqual(["src/app.ts", "src/auth.ts"])
    expect(payload.conventions).toEqual(["TypeScript", "Vitest"])
    expect(payload.agent).toBe("build")
    expect(payload.model).toBe("ollama/qwen")
    expect(payload.layout).toEqual(["showFileTree"])
    expect(payload.autoApprove).toBe(false)
    expect(payload.scopes).toEqual(["bash", "edit"])
    expect(payload.sessionTitle).toBe("Fix login")
  })

  test("formats the prompt as instructions plus compact JSON evidence", () => {
    const prompt = buildRecipeRefinePrompt(evidence)
    expect(prompt).toContain("Create the working-style profile from this evidence.")
    const json = prompt.split("\n").at(-1) ?? ""
    expect(JSON.parse(json)).toMatchObject({ project: "omnia", model: "ollama/qwen" })
  })
})

describe("extractRecipeProfile", () => {
  test("extracts fenced JSON surrounded by prose", () => {
    const text = [
      "Here is the profile:",
      "```json",
      JSON.stringify({
        persona: {
          headline: "Direct, test-first work.",
          about: "You keep prompts short and lean on tests.",
          communication: { tone: "warm", verbosity: "concise", directness: "direct" },
          traits: ["direct", "test-first"],
        },
        habits: { verifyChanges: true, preferTests: true },
        conventions: ["TypeScript", "Vitest"],
        notes: "Prefer small diffs.",
      }),
      "```",
    ].join("\n")
    expect(extractRecipeProfile(text)).toEqual({
      persona: {
        headline: "Direct, test-first work.",
        about: "You keep prompts short and lean on tests.",
        communication: { tone: "warm", verbosity: "concise", directness: "direct" },
        traits: ["direct", "test-first"],
      },
      habits: { verifyChanges: true, preferTests: true },
      conventions: ["TypeScript", "Vitest"],
      notes: "Prefer small diffs.",
    })
  })

  test("accepts a wrapped profile object", () => {
    expect(extractRecipeProfile('{"profile":{"conventions":["Rust"]}}')).toEqual({ conventions: ["Rust"] })
  })

  test("rejects invalid JSON, unsupported shapes, and empty profiles", () => {
    expect(extractRecipeProfile("not json")).toBeUndefined()
    expect(extractRecipeProfile('{"habits":{"verifyChanges":"yes"}}')).toBeUndefined()
    expect(extractRecipeProfile('{"persona":{},"habits":{},"conventions":[]}')).toBeUndefined()
    expect(extractRecipeProfile("```json\n{broken}\n```")).toBeUndefined()
  })
})

describe("shouldRefineRecipe", () => {
  const cloud = { providerID: "openai", modelID: "gpt" }
  const local = { providerID: "ollama", modelID: "qwen" }
  const isLocal = (value: { providerID: string }) => value.providerID === "ollama"

  test("skips missing models and cloud models in local-only mode", () => {
    expect(shouldRefineRecipe({ localOnly: false, isLocal })).toBe(false)
    expect(shouldRefineRecipe({ localOnly: true, model: cloud, isLocal })).toBe(false)
  })

  test("allows cloud models normally and local models in local-only mode", () => {
    expect(shouldRefineRecipe({ localOnly: false, model: cloud, isLocal })).toBe(true)
    expect(shouldRefineRecipe({ localOnly: true, model: local, isLocal })).toBe(true)
  })
})

describe("mergeRecipeRefinement", () => {
  test("invalid or missing refinement leaves the deterministic profile untouched", () => {
    expect(mergeRecipeRefinement(recipe, extractRecipeProfile("not json"))).toBeUndefined()
  })

  test("keeps user-authored notes", () => {
    const patch = mergeRecipeRefinement(
      { ...recipe, notes: "My own note." },
      { notes: "Model note.", conventions: ["TypeScript", "Vitest"] },
    )
    expect(patch?.notes).toBeUndefined()
    expect(patch?.conventions).toEqual(["TypeScript", "Vitest"])
  })

  test("adds a model note only when the recipe has none", () => {
    expect(mergeRecipeRefinement({ ...recipe, notes: undefined }, { notes: "Model note." })).toEqual({
      notes: "Model note.",
    })
  })

  test("merges persona and habits without touching configuration or attachment", () => {
    const patch = mergeRecipeRefinement(recipe, {
      persona: {
        headline: "Warm, test-first work.",
        communication: { tone: "warm" },
        traits: ["warm"],
      },
      habits: { preferTests: true },
    })
    expect(patch).toEqual({
      persona: {
        headline: "Warm, test-first work.",
        about: recipe.persona?.about,
        traits: ["warm"],
        communication: { directness: "direct", verbosity: "concise", tone: "warm" },
      },
      habits: { verifyChanges: true, explainBeforeActing: true, preferTests: true },
    })
    expect(patch).not.toHaveProperty("name")
    expect(patch).not.toHaveProperty("project")
    expect(patch).not.toHaveProperty("permissions")
    expect(patch).not.toHaveProperty("layout")
    expect(patch).not.toHaveProperty("attachment")
    expect(patch).not.toHaveProperty("source")
  })
})

describe("isRecipeRefineSession", () => {
  test("recognizes only the internal refinement marker", () => {
    expect(isRecipeRefineSession({ omnia: { recipeRefine: true } })).toBe(true)
    expect(isRecipeRefineSession({ omnia: { recipeRefine: false } })).toBe(false)
    expect(isRecipeRefineSession({ mode: "chat" })).toBe(false)
    expect(isRecipeRefineSession(undefined)).toBe(false)
  })
})
