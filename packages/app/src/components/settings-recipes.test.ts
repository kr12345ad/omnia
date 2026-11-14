import { describe, expect, test } from "bun:test"

const source = (path: URL) => Bun.file(path).text()

describe("settings recipes ownership", () => {
  test("does not require per-session contexts at init", async () => {
    const file = await source(new URL("./settings-recipes.tsx", import.meta.url))
    for (const hook of ["useSync", "useSDK", "useServerSDK", "usePrompt", "useLocal"]) {
      expect(file).not.toMatch(new RegExp(`\\b${hook}\\s*\\(`))
    }
    expect(file).toMatch(/\buseServerSync\s*\(/)
  })

  test("does not expose manual recipe creation", async () => {
    const file = await source(new URL("./settings-recipes.tsx", import.meta.url))
    expect(file).not.toContain("createFromSession")
    expect(file).not.toContain("ops.recipes.create")
  })

  test("general settings do not mount the recipes tab", async () => {
    const file = await source(new URL("./settings-v2/general.tsx", import.meta.url))
    expect(file).not.toContain("SettingsRecipes")
  })
})
