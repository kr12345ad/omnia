import { describe, expect, test } from "bun:test"
import {
  buildRecipePack,
  COMMUNITY_RECIPE_PACKS,
  parseRecipePack,
  parseRecipePackJSON,
  planRecipePackImport,
  RECIPE_PACK_FORMAT,
} from "./recipe-marketplace"
import { PACK_MAX_BYTES, PACK_MAX_ITEMS, validateTeamURL } from "./marketplace-pack"
import type { Recipe } from "./recipes"

const pack = {
  format: RECIPE_PACK_FORMAT,
  id: "team.review",
  name: "Team review",
  description: "Shared review recipes.",
  author: "Platform team",
  version: "1.2.0",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  permissions: { scopes: ["bash", "edit"] },
  recipes: [
    {
      id: "diff-review",
      name: "Diff review",
      description: "Read the change and run the tests.",
      mode: "work",
      superskills: [],
      layout: { showFileTree: true, showTerminal: true },
      persona: {
        headline: "Direct review work.",
        about: "Read the diff before running anything.",
        traits: ["direct"],
        communication: { tone: "direct" },
      },
      habits: { verifyChanges: true, preferTests: true },
      conventions: ["TypeScript"],
      notes: "Run the tests before reporting.",
    },
  ],
}

const recipe: Recipe = {
  id: "recipe-1",
  name: "Review",
  createdAt: 1,
  updatedAt: 1,
  project: { directory: "/Users/krishna/secret-project", worktree: "/Users/krishna/secret-project" },
  mode: "work",
  agent: "build",
  model: { providerID: "ollama", modelID: "qwen" },
  permissions: { autoApprove: true, scopes: ["bash", "edit"] },
  superskills: ["browser"],
  layout: {
    showFileTree: true,
    showSearch: false,
    showStatus: false,
    showTerminal: true,
    showReasoningSummaries: false,
  },
  pinnedContext: ["/Users/krishna/secret-project/src/app.tsx"],
  persona: {
    headline: "Direct review work.",
    about: "Reads the diff first. Work happens in /Users/krishna/secret-project.",
    traits: ["direct"],
    communication: { tone: "direct" },
  },
  habits: { verifyChanges: true },
  conventions: ["TypeScript"],
  notes: "Run the tests. Session ses_abc123 lives at /Users/krishna/secret-project.",
  attachment: {
    source: "auto",
    sessionID: "ses_abc123",
    sessionTitle: "Secret launch",
    learnedAt: 5,
    files: ["/Users/krishna/secret-project/src/app.tsx"],
    projectName: "secret-project",
  },
  sourceSessionID: "ses_abc123",
}

const parsed = () => {
  const result = parseRecipePack(pack)
  if (!result.ok) throw new Error(JSON.stringify(result.issues))
  return result.pack
}

describe("recipe pack schema", () => {
  test("accepts a complete pack and fills optional item defaults", () => {
    const result = parseRecipePack(pack)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.pack.recipes[0]).toMatchObject({
      id: "diff-review",
      name: "Diff review",
      mode: "work",
      superskills: [],
      conventions: ["TypeScript"],
      layout: {
        showFileTree: true,
        showSearch: false,
        showStatus: false,
        showTerminal: true,
        showReasoningSummaries: false,
      },
    })
    expect(result.pack.permissions.scopes).toEqual(["bash", "edit"])
  })

  test("parses the same JSON form it exports", () => {
    const result = parseRecipePackJSON(JSON.stringify(pack))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.pack.recipes[0].name).toBe("Diff review")
  })

  test("rejects an unsupported format and unknown fields", () => {
    const format = parseRecipePack({ ...pack, format: "omnia.recipe-pack/v2" })
    expect(format.ok ? [] : format.issues.map((issue) => issue.code)).toContain("unsupported-format")

    const top = parseRecipePack({ ...pack, extra: true })
    expect(top.ok ? [] : top.issues).toContainEqual({ code: "unknown-field", path: "extra" })

    const item = parseRecipePack({
      ...pack,
      recipes: [{ ...pack.recipes[0], command: "rm -rf /" }],
    })
    expect(item.ok ? [] : item.issues.map((issue) => issue.code)).toContain("unknown-field")
  })

  test("rejects URLs and paths in names", () => {
    expect(parseRecipePack({ ...pack, name: "https://example.com/pack" }).ok).toBe(false)
    expect(parseRecipePack({ ...pack, author: "/Users/krishna" }).ok).toBe(false)
    expect(
      parseRecipePack({ ...pack, recipes: [{ ...pack.recipes[0], name: "../review" }] }).ok,
    ).toBe(false)
  })

  test("rejects packs that contain secrets", () => {
    const result = parseRecipePack({
      ...pack,
      recipes: [{ ...pack.recipes[0], notes: "Use token: abcdefgh12345678 for the API." }],
    })
    expect(result.ok ? [] : result.issues.map((issue) => issue.code)).toContain("secret")
    const key = parseRecipePack({
      ...pack,
      recipes: [{ ...pack.recipes[0], notes: "sk-abcdefghijklmnopqrstuvwxyz" }],
    })
    expect(key.ok ? [] : key.issues.map((issue) => issue.code)).toContain("secret")
  })

  test("rejects permission widening fields in the pack schema", () => {
    const result = parseRecipePack({ ...pack, permissions: { scopes: ["bash"], autoApprove: true } })
    expect(result.ok ? [] : result.issues.map((issue) => issue.code)).toContain("unknown-field")
  })

  test("rejects duplicate ids and names, empty packs, and too many items", () => {
    const duplicateID = parseRecipePack({
      ...pack,
      recipes: [pack.recipes[0], { ...pack.recipes[0], name: "Other review" }],
    })
    expect(duplicateID.ok ? [] : duplicateID.issues.map((issue) => issue.code)).toContain("duplicate-id")

    const duplicateName = parseRecipePack({
      ...pack,
      recipes: [pack.recipes[0], { ...pack.recipes[0], id: "other-review" }],
    })
    expect(duplicateName.ok ? [] : duplicateName.issues.map((issue) => issue.code)).toContain("duplicate-name")

    expect(parseRecipePack({ ...pack, recipes: [] }).ok).toBe(false)

    const many = Array.from({ length: PACK_MAX_ITEMS + 1 }, (_, index) => ({
      ...pack.recipes[0],
      id: `review-${index}`,
      name: `Review ${index}`,
    }))
    const tooMany = parseRecipePack({ ...pack, recipes: many })
    expect(tooMany.ok ? [] : tooMany.issues.map((issue) => issue.code)).toContain("too-many-items")
  })

  test("rejects an oversized JSON file before reading it", () => {
    const result = parseRecipePackJSON(
      JSON.stringify({ ...pack, description: "x".repeat(PACK_MAX_BYTES) }),
    )
    expect(result.ok ? [] : result.issues.map((issue) => issue.code)).toEqual(["too-large"])
  })
})

describe("recipe pack import", () => {
  test("turns items into local recipes with declared scopes and no auto-approval", () => {
    const plan = planRecipePackImport(parsed(), [], { directory: "/work/team", now: 1000 })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.pack.installable).toHaveLength(1)
    const imported = plan.pack.installable[0]
    expect(imported.id).toBe("pack:team.review:diff-review")
    expect(imported.project.directory).toBe("/work/team")
    expect(imported.permissions).toEqual({ autoApprove: false, scopes: ["bash", "edit"] })
    expect(imported.persona?.headline).toBe("Direct review work.")
    expect(imported.createdAt).toBe(1000)
  })

  test("is idempotent and never overwrites a user-edited recipe", () => {
    const first = planRecipePackImport(parsed(), [], { directory: "/work/team", now: 1000 })
    if (!first.ok) throw new Error("plan failed")
    const second = planRecipePackImport(parsed(), first.pack.installable, {
      directory: "/work/team",
      now: 2000,
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.pack.installable).toEqual([])
    expect(second.pack.items.every((item) => item.status === "duplicate" && item.duplicateBy === "id")).toBe(true)

    const edited: Recipe = { ...recipe, id: "local-review", name: "Diff review", notes: "Mine" }
    const third = planRecipePackImport(parsed(), [edited], { directory: "/work/team" })
    expect(third.ok).toBe(true)
    if (!third.ok) return
    expect(third.pack.installable).toEqual([])
    expect(third.pack.items[0].duplicateBy).toBe("name")
    expect(edited.notes).toBe("Mine")
  })

  test("requires a project directory", () => {
    const plan = planRecipePackImport(parsed(), [], { directory: " " })
    expect(plan.ok ? [] : plan.issues.map((issue) => issue.code)).toEqual(["missing-field"])
  })
})

describe("recipe pack export", () => {
  test("keeps the working-style profile and redacts local paths and session ids", () => {
    const exported = buildRecipePack([recipe], {
      id: "user.test",
      name: "My review recipe",
      description: "A recipe shared from Omnia.",
      author: "Omnia user",
      now: Date.parse("2026-11-15T00:00:00.000Z"),
    })
    const json = JSON.stringify(exported)
    expect(json).not.toContain("krishna")
    expect(json).not.toContain("/Users")
    expect(json).not.toContain("secret-project")
    expect(json).not.toContain("ses_abc123")
    expect(json).not.toContain("Secret launch")
    expect(exported.recipes[0].persona?.headline).toBe("Direct review work.")
    expect(exported.recipes[0].persona?.about).toBe("Reads the diff first.")
    expect(exported.recipes[0].notes).toContain("Run the tests.")
    expect(exported.permissions.scopes).toEqual(["bash", "edit"])
    expect(exported.recipes[0].id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
    expect(exported.recipes[0].superskills).toEqual(["browser"])
  })

  test("redacts credential-shaped strings from exported text", () => {
    const exported = buildRecipePack(
      [{ ...recipe, notes: "Run the tests. token: abcdefgh12345678" }],
      {
        name: "Leaky recipe",
        description: "A recipe shared from Omnia.",
        author: "Omnia user",
        id: "user.test",
      },
    )
    const json = JSON.stringify(exported)
    expect(json).not.toContain("abcdefgh12345678")
    expect(exported.recipes[0].notes).toContain("[redacted]")
  })

  test("caps a whole-library export at the pack item limit", () => {
    const many = Array.from({ length: PACK_MAX_ITEMS + 1 }, (_, index) => ({
      ...recipe,
      id: `recipe-${index}`,
      name: `Review ${index}`,
    }))
    const exported = buildRecipePack(many, {
      name: "Large library",
      description: "A recipe shared from Omnia.",
      author: "Omnia user",
      id: "user.test",
    })
    expect(exported.recipes).toHaveLength(PACK_MAX_ITEMS)
    expect(parseRecipePack(exported).ok).toBe(true)
  })

  test("keeps exported item names unique when the library repeats one", () => {
    const exported = buildRecipePack(
      [
        { ...recipe, id: "first", name: "Review" },
        { ...recipe, id: "second", name: "Review" },
      ],
      {
        name: "Repeated names",
        description: "A recipe shared from Omnia.",
        author: "Omnia user",
        id: "user.test",
      },
    )
    expect(exported.recipes[0].name).toBe("Review")
    expect(exported.recipes[1].name).toBe("Review (2)")
    expect(parseRecipePack(exported).ok).toBe(true)
  })

  test("drops a sentence that contains a local path with spaces", () => {
    const exported = buildRecipePack(
      [
        {
          ...recipe,
          notes:
            "Run the tests. Work lives in /Users/krishna/My Project/file.ts. The diff is in src/My Folder/foo.ts.",
        },
      ],
      {
        name: "Spaced path",
        description: "A recipe shared from Omnia.",
        author: "Omnia user",
        id: "user.test",
      },
    )
    expect(JSON.stringify(exported)).not.toContain("My Project")
    expect(exported.recipes[0].notes).toBe("Run the tests.")
  })

  test("drops private URLs from the working-style profile", () => {
    const exported = buildRecipePack(
      [{ ...recipe, notes: "See https://internal.example.com/runbook for details." }],
      {
        name: "Private notes",
        description: "A recipe shared from Omnia.",
        author: "Omnia user",
        id: "user.test",
      },
    )
    expect(JSON.stringify(exported)).not.toContain("internal.example.com")
  })

  test("sanitizes recipe ids that cannot travel as pack item ids", () => {
    const exported = buildRecipePack([{ ...recipe, id: "pack:team.review:diff-review" }], {
      name: "Imported recipe",
      description: "A recipe shared from Omnia.",
      author: "Omnia user",
      id: "user.test",
    })
    expect(exported.recipes[0].id).toBe("pack-team.review-diff-review")
    expect(parseRecipePack(exported).ok).toBe(true)
  })

  test("bundles a small, valid community catalog", () => {
    expect(COMMUNITY_RECIPE_PACKS).toHaveLength(2)
    const items = COMMUNITY_RECIPE_PACKS.flatMap((entry) => entry.recipes)
    expect(items.length).toBeGreaterThanOrEqual(3)
    expect(items.length).toBeLessThanOrEqual(6)
    for (const entry of COMMUNITY_RECIPE_PACKS) {
      expect(parseRecipePack(entry).ok).toBe(true)
      expect(entry.author).toBe("Omnia")
    }
  })
})

describe("team source", () => {
  test("accepts only https URLs without credentials", () => {
    expect(validateTeamURL("https://example.com/pack.json")).toEqual({
      ok: true,
      url: "https://example.com/pack.json",
    })
    expect(validateTeamURL("http://example.com/pack.json")).toEqual({ ok: false, reason: "https" })
    expect(validateTeamURL("file:///Users/krishna/pack.json")).toEqual({ ok: false, reason: "https" })
    expect(validateTeamURL("javascript:alert(1)")).toEqual({ ok: false, reason: "https" })
    expect(validateTeamURL("https://user:pass@example.com/pack.json")).toEqual({
      ok: false,
      reason: "credentials",
    })
    expect(validateTeamURL("not a url")).toEqual({ ok: false, reason: "url" })
    expect(validateTeamURL(" ")).toEqual({ ok: false, reason: "empty" })
  })
})
