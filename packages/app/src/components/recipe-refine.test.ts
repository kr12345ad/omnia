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
  name: "The Quiet Builder",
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
  profile: {
    persona: { headline: "Direct work.", traits: ["direct"] },
    habits: { verifyChanges: true },
    conventions: ["TypeScript"],
  },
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
  test("sends behavioural aggregates instead of raw session content", () => {
    const payload = buildRecipeRefineEvidence(evidence)
    expect(payload.promptStyle).toEqual({
      count: 20,
      averageWords: 2,
      shortShare: 1,
      longShare: 0,
      questionShare: 0,
      politeShare: 0,
    })
    expect(payload.commandStyle).toEqual({ total: 30, test: 30, build: 0, git: 0, install: 0 })
    expect(payload.changedFileTypes).toEqual(["ts"])
    expect(payload.conventions).toEqual(["TypeScript", "Vitest"])
    expect(payload.existingProfile).toEqual(evidence.profile)
    expect(payload.agent).toBe("build")
    expect(payload.model).toBe("ollama/qwen")
    expect(payload.layout).toEqual(["showFileTree"])
    expect(payload.autoApprove).toBe(false)
    expect(payload.scopes).toEqual(["bash", "edit"])
  })

  test("never includes the session title, project name, raw prompts, commands, or file paths", () => {
    const serialized = JSON.stringify(buildRecipeRefineEvidence(evidence))
    expect(serialized).not.toContain("Fix login")
    expect(serialized).not.toContain("omnia")
    expect(serialized).not.toContain("prompt 1")
    expect(serialized).not.toContain("bun test")
    expect(serialized).not.toContain("src/app.ts")
  })

  test("formats the prompt as broad refinement instructions plus aggregate evidence", () => {
    const prompt = buildRecipeRefinePrompt(evidence)
    expect(prompt).toContain("Refine the existing working-style profile")
    expect(prompt).toContain("do not describe the task")
    const json = prompt.split("\n").at(-1) ?? ""
    expect(JSON.parse(json)).toMatchObject({
      promptStyle: { count: 20 },
      existingProfile: { persona: { headline: "Direct work." } },
    })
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
        traits: ["direct"],
      },
      habits: { verifyChanges: true, preferTests: true },
      conventions: ["TypeScript", "Vitest"],
      notes: "Prefer small diffs.",
    })
  })

  test("accepts a wrapped profile object", () => {
    expect(extractRecipeProfile('{"profile":{"conventions":["Rust"]}}')).toEqual({ conventions: ["Rust"] })
  })

  test("normalizes a generated name and ignores malformed ones", () => {
    expect(extractRecipeProfile('{"name":"  The Quiet Builder  "}')).toEqual({ name: "The Quiet Builder" })
    expect(extractRecipeProfile('{"name":"https://example.com/quiet"}')).toBeUndefined()
    expect(extractRecipeProfile('{"name":"/Users/krishna/quiet"}')).toBeUndefined()
    expect(extractRecipeProfile(`{"name":"${"a".repeat(49)}"}`)).toBeUndefined()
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

  test("applies a generated name to an automatic recipe", () => {
    const patch = mergeRecipeRefinement(
      { ...recipe, name: "Working style", nameSource: "auto" },
      { name: "The Quiet Builder" },
    )
    expect(patch).toEqual({ name: "The Quiet Builder", nameSource: "auto" })
  })

  test("never replaces a user-renamed recipe's name", () => {
    const patch = mergeRecipeRefinement(
      { ...recipe, name: "My Review", nameSource: "user" },
      { name: "Model Name", conventions: ["Rust"] },
    )
    expect(patch).not.toHaveProperty("name")
    expect(patch).not.toHaveProperty("nameSource")
    expect(patch?.conventions).toEqual(["TypeScript", "Rust"])
  })

  test("ignores a malformed generated name", () => {
    expect(mergeRecipeRefinement(recipe, { name: "https://example.com/work" })).toBeUndefined()
    expect(mergeRecipeRefinement(recipe, { name: "src/app.ts" })).toBeUndefined()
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
        traits: ["direct", "warm"],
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
