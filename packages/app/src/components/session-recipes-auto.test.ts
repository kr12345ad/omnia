import { describe, expect, test } from "bun:test"

describe("automatic recipe capture wiring", () => {
  test("delegates selection and uses session-aware notices", async () => {
    const file = await Bun.file(new URL("./session-recipes-auto.tsx", import.meta.url)).text()
    expect(file).toContain("selectRecipeCapture({")
    expect(file).toContain("child: !!session()?.parentID")
    expect(file).toContain("const notice = recipeCaptureNotice({")
    expect(file).toContain("title: language.t(notice.titleKey)")
    expect(file).not.toContain("Settings → Recipes")
  })

  test("uses a neutral fallback name and marks auto-created names", async () => {
    const file = await Bun.file(new URL("./session-recipes-auto.tsx", import.meta.url)).text()
    expect(file).toContain('language.t("ops.recipes.auto.name")')
    expect(file).not.toContain('"ops.recipes.auto.name", { project')
    expect(file).toContain('nameSource: "auto"')
  })

  test("refinement sessions cannot raise a user permission or question", async () => {
    const file = await Bun.file(new URL("./session-recipes-auto.tsx", import.meta.url)).text()
    expect(file).toContain('permission: [{ permission: "*", pattern: "*", action: "deny" }]')
  })
})
