import { describe, expect, test } from "bun:test"
import { resolveAutoRun } from "./run"
import type { AvailableModel } from "./models"

const catalog: AvailableModel[] = [
  { providerID: "ollama", modelID: "llama3.1-8b", local: true },
  { providerID: "anthropic", modelID: "claude-opus-4-6", local: false },
]

describe("auto-router headless resolution", () => {
  test("disabled or catalog-less runs pass the model through untagged", async () => {
    const explicit = { providerID: "acme", modelID: "picked" }
    expect(await resolveAutoRun("hi", explicit, undefined)).toEqual({ model: explicit })
    expect(await resolveAutoRun("hi", explicit, { enabled: false, available: catalog })).toEqual({ model: explicit })
    expect(await resolveAutoRun("hi", explicit, { enabled: true })).toEqual({ model: explicit })
  })

  test("enabled runs route heuristically and tag the call", async () => {
    const resolved = await resolveAutoRun("hi", undefined, { enabled: true, available: catalog })
    expect(resolved.model).toEqual({ providerID: "ollama", modelID: "llama3.1-8b" })
    expect(resolved.tag).toMatchObject({ model: "ollama/llama3.1-8b", effort: "none", mode: "direct" })
  })

  test("an injected classifier answers the single short call", async () => {
    const resolved = await resolveAutoRun("fix it", undefined, {
      enabled: true,
      available: catalog,
      classify: async (prompt) => (prompt.includes("fix it") ? "code" : "chat"),
    })
    expect(resolved.model).toEqual({ providerID: "anthropic", modelID: "claude-opus-4-6" })
  })
})
