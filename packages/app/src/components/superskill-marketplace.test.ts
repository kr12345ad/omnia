import { describe, expect, test } from "bun:test"
import type { Superskill, SuperskillSummary } from "@/superskills"
import {
  buildSuperskillFromPack,
  buildSuperskillPack,
  COMMUNITY_SUPERSKILL_PACKS,
  parseSuperskillPack,
  parseSuperskillPackJSON,
  planSuperskillPackImport,
  SUPERSKILL_PACK_FORMAT,
} from "./superskill-marketplace"

const pack = {
  format: SUPERSKILL_PACK_FORMAT,
  id: "team.browser",
  name: "Team browser",
  description: "Shared browser skills.",
  author: "Platform team",
  version: "1.0.0",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  permissions: { scopes: ["BROWSER", "FILES_READ"] },
  superskills: [
    {
      id: "page-notes",
      name: "Page notes",
      description: "Capture the visible page.",
      instructions: "Read the page, then summarize it.",
      scopes: ["BROWSER"],
      methods: [
        {
          name: "capture",
          description: "Return the visible text.",
          parameters: { type: "object", properties: {} },
        },
      ],
    },
  ],
}

const parsed = () => {
  const result = parseSuperskillPack(pack)
  if (!result.ok) throw new Error(JSON.stringify(result.issues))
  return result.pack
}

const skill: Superskill = {
  id: "page-notes",
  name: "Page notes",
  description: "Capture the visible page.",
  instructions: "Use /Users/krishna/secret-project/notes.md and session ses_abc123. token: abcdefgh12345678",
  enabled: true,
  version: "1.0.0",
  author: "Platform team",
  scopes: ["BROWSER"],
  bridge: {
    type: "stdio",
    command: "python3 /Users/krishna/secret-project/bridge.py",
    env: { API_TOKEN: "sk-abcdefghijklmnopqrstuvwxyz" },
    timeoutMs: 30000,
  },
  methods: [
    {
      name: "capture",
      description: "Reads /Users/krishna/secret-project/page.html",
      parameters: { type: "object", properties: {} },
      scopes: ["BROWSER"],
    },
  ],
}

const summary: SuperskillSummary = {
  id: "page-notes",
  name: "Page notes",
  description: "Capture the visible page.",
  enabled: false,
  bridgeType: "stdio",
  methods: ["capture"],
}

describe("superskill pack schema", () => {
  test("accepts a complete pack and keeps declared scopes", () => {
    const result = parseSuperskillPack(pack)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.pack.superskills[0]).toMatchObject({
      id: "page-notes",
      scopes: ["BROWSER"],
      methods: [{ name: "capture", description: "Return the visible text." }],
    })
    expect(result.pack.permissions.scopes).toEqual(["BROWSER", "FILES_READ"])
  })

  test("parses the same JSON form it exports", () => {
    const result = parseSuperskillPackJSON(JSON.stringify(pack))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.pack.superskills[0].name).toBe("Page notes")
  })

  test("refuses bridge commands, URLs, and environment values", () => {
    for (const key of ["bridge", "command", "url", "env"]) {
      const result = parseSuperskillPack({
        ...pack,
        superskills: [{ ...pack.superskills[0], [key]: "value" }],
      })
      expect(result.ok ? [] : result.issues.map((issue) => issue.code)).toContain("bridge-not-allowed")
    }
  })

  test("rejects unknown scopes and scopes missing from the pack declaration", () => {
    const unknown = parseSuperskillPack({ ...pack, permissions: { scopes: ["ROOT"] } })
    expect(unknown.ok ? [] : unknown.issues.map((issue) => issue.code)).toContain("unsupported-scope")

    const undeclared = parseSuperskillPack({
      ...pack,
      superskills: [{ ...pack.superskills[0], scopes: ["BROWSER", "FILES_WRITE"] }],
    })
    expect(undeclared.ok ? [] : undeclared.issues.map((issue) => issue.code)).toContain(
      "scope-not-declared",
    )
  })

  test("rejects duplicate item ids and names", () => {
    const duplicateID = parseSuperskillPack({
      ...pack,
      superskills: [pack.superskills[0], { ...pack.superskills[0], name: "Other page notes" }],
    })
    expect(duplicateID.ok ? [] : duplicateID.issues.map((issue) => issue.code)).toContain("duplicate-id")

    const duplicateName = parseSuperskillPack({
      ...pack,
      superskills: [pack.superskills[0], { ...pack.superskills[0], id: "other-page-notes" }],
    })
    expect(duplicateName.ok ? [] : duplicateName.issues.map((issue) => issue.code)).toContain("duplicate-name")
  })

  test("requires methods and rejects duplicate method names", () => {
    expect(
      parseSuperskillPack({ ...pack, superskills: [{ ...pack.superskills[0], methods: [] }] }).ok,
    ).toBe(false)
    const duplicate = parseSuperskillPack({
      ...pack,
      superskills: [
        {
          ...pack.superskills[0],
          methods: [pack.superskills[0].methods[0], pack.superskills[0].methods[0]],
        },
      ],
    })
    expect(duplicate.ok ? [] : duplicate.issues.map((issue) => issue.code)).toContain("duplicate-name")
  })

  test("bundles a small, valid community catalog", () => {
    expect(COMMUNITY_SUPERSKILL_PACKS).toHaveLength(1)
    const items = COMMUNITY_SUPERSKILL_PACKS.flatMap((entry) => entry.superskills)
    expect(items.length).toBeGreaterThanOrEqual(1)
    expect(items.length).toBeLessThanOrEqual(3)
    for (const entry of COMMUNITY_SUPERSKILL_PACKS) {
      expect(parseSuperskillPack(entry).ok).toBe(true)
      expect(entry.author).toBe("Omnia")
    }
  })
})

describe("superskill pack import", () => {
  test("deduplicates by id and name", () => {
    const first = planSuperskillPackImport(parsed(), [])
    expect(first.installable).toHaveLength(1)
    expect(first.items[0].status).toBe("new")

    const byID = planSuperskillPackImport(parsed(), [summary])
    expect(byID.installable).toEqual([])
    expect(byID.items[0].duplicateBy).toBe("id")

    const byName = planSuperskillPackImport(parsed(), [{ ...summary, id: "other-page-notes" }])
    expect(byName.installable).toEqual([])
    expect(byName.items[0].duplicateBy).toBe("name")
  })

  test("builds a disabled skill with a bridge the user typed", () => {
    const built = buildSuperskillFromPack(parsed(), parsed().superskills[0], {
      type: "stdio",
      command: "python3 bridge.py",
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.skill).toMatchObject({
      id: "page-notes",
      enabled: false,
      author: "Platform team",
      version: "1.0.0",
      scopes: ["BROWSER"],
      bridge: { type: "stdio", command: "python3 bridge.py", timeoutMs: 30000 },
    })

    const empty = buildSuperskillFromPack(parsed(), parsed().superskills[0], {
      type: "stdio",
      command: " ",
    })
    expect(empty.ok ? undefined : empty.reason).toBe("command")

    const insecure = buildSuperskillFromPack(parsed(), parsed().superskills[0], {
      type: "http",
      url: "http://localhost:7331",
    })
    expect(insecure.ok ? undefined : insecure.reason).toBe("https")
  })
})

describe("superskill pack export", () => {
  test("keeps exported skill names unique when the library repeats one", () => {
    const exported = buildSuperskillPack(
      [
        { ...skill, id: "page-notes", name: "Page notes" },
        { ...skill, id: "page-notes-2", name: "Page notes" },
      ],
      {
        name: "Repeated names",
        description: "A superskill shared from Omnia.",
        author: "Omnia user",
        id: "user.test",
      },
    )
    expect(exported.superskills[1].name).toBe("Page notes (2)")
    expect(parseSuperskillPack(exported).ok).toBe(true)
  })

  test("falls back to safe ids when a name contains a URL", () => {
    const exported = buildSuperskillPack(
      [{ ...skill, id: "safe-skill", name: "https://example.com/skill" }],
      {
        name: "https://example.com/pack",
        description: "A superskill shared from Omnia.",
        author: "Omnia user",
        id: "user.test",
      },
    )
    expect(exported.name).toBe("user.test")
    expect(exported.superskills[0].name).toBe("safe-skill")
    expect(parseSuperskillPack(exported).ok).toBe(true)
  })

  test("drops bridge commands, URLs, environment values, and local paths", () => {
    const exported = buildSuperskillPack([skill], {
      id: "user.test",
      name: "My page notes",
      description: "A superskill shared from Omnia.",
      author: "Omnia user",
      now: Date.parse("2026-11-15T00:00:00.000Z"),
    })
    const json = JSON.stringify(exported)
    expect(json).not.toContain("krishna")
    expect(json).not.toContain("/Users")
    expect(json).not.toContain("ses_abc123")
    expect(json).not.toContain("API_TOKEN")
    expect(json).not.toContain("sk-")
    expect(json).not.toContain("abcdefgh12345678")
    expect(json).not.toContain("bridge.py")
    expect(exported.permissions.scopes).toEqual(["BROWSER"])
    expect(exported.superskills[0].instructions).not.toContain("/Users")
    expect(parseSuperskillPack(exported).ok).toBe(true)
  })
})
