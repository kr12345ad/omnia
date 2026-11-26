import { describe, expect, test } from "bun:test"
import {
  classifyHeuristically,
  classifyPrompt,
  effortFor,
  parseKindToken,
  routeHeuristically,
  routeWithModel,
} from "./router"
import type { AvailableModel } from "./models"

const localSmall: AvailableModel = { providerID: "ollama", modelID: "llama3.1-8b", local: true }
const cloudStrong: AvailableModel = {
  providerID: "anthropic",
  modelID: "claude-opus-4-6",
  local: false,
  descriptor: {
    id: "claude-opus-4-6",
    providerId: "anthropic",
    capabilities: {
      tools: { enabled: true, choices: [], parallel: true, streaming: true, providerExecuted: false },
      reasoning: { enabled: true, efforts: [], visible: true },
      streaming: true,
      input: [],
      output: [],
    },
    limits: {},
  },
}
const catalog = [cloudStrong, localSmall]

describe("auto-router classification", () => {
  test("greets as trivial, summaries as summary", () => {
    expect(classifyHeuristically("hi")).toBe("trivial")
    expect(classifyHeuristically("thanks!")).toBe("trivial")
    expect(classifyHeuristically("Summarize this thread for me")).toBe("summary")
  })

  test("code signals classify up", () => {
    expect(classifyHeuristically("Refactor the login flow to use sessions")).toBe("code")
    expect(classifyHeuristically("```ts\nconst x = 1\n```")).toBe("code")
  })

  test("tool-heavy multi-step work is agent, plain questions are chat", () => {
    expect(classifyHeuristically("Research our competitors and email me a comparison of pricing and features")).toBe(
      "agent",
    )
    expect(classifyHeuristically("What is the capital of France?")).toBe("chat")
    expect(classifyHeuristically("")).toBe("chat")
  })

  test("effort is router-decided per kind", () => {
    expect(effortFor("trivial")).toBe("none")
    expect(effortFor("summary")).toBe("minimal")
    expect(effortFor("chat")).toBe("low")
    expect(effortFor("code")).toBe("medium")
    expect(effortFor("agent")).toBe("high")
  })

  test("trivial tasks ride the cheap local model, code rides the strong one", () => {
    expect(routeHeuristically("hi", catalog).model).toEqual({ providerID: "ollama", modelID: "llama3.1-8b" })
    expect(routeHeuristically("Refactor the login flow", catalog).model).toEqual({
      providerID: "anthropic",
      modelID: "claude-opus-4-6",
    })
  })

  test("routing needs a model from somewhere", () => {
    expect(() => routeHeuristically("hi", [])).toThrow()
    expect(routeHeuristically("hi", [], { providerID: "acme", modelID: "fallback" }).model).toEqual({
      providerID: "acme",
      modelID: "fallback",
    })
  })

  test("kind tokens parse strictly", () => {
    expect(parseKindToken(" Code ")).toBe("code")
    expect(parseKindToken("nonsense")).toBeUndefined()
  })

  test("the classify prompt carries the task", () => {
    expect(classifyPrompt("do the thing")).toContain("do the thing")
  })
})

describe("auto-router model classification", () => {
  test("a single short call decides the kind", async () => {
    const decision = await routeWithModel("fix the bug", catalog, { classify: async () => "code" })
    expect(decision.kind).toBe("code")
    expect(decision.model).toEqual({ providerID: "anthropic", modelID: "claude-opus-4-6" })
  })

  test("garbage or failing classifiers fall back to heuristics", async () => {
    const garbage = await routeWithModel("hi", catalog, { classify: async () => "banana" })
    expect(garbage.kind).toBe("trivial")
    const failing = await routeWithModel("hi", catalog, {
      classify: async () => {
        throw new Error("provider is down")
      },
    })
    expect(failing.kind).toBe("trivial")
  })
})
