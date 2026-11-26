import { describe, expect, test } from "bun:test"
import {
  AUTO_ROUTED_TOOL,
  autoTag,
  autoUsageFields,
  isAutoUsage,
  tagModelRequest,
  tagRunMetadata,
} from "./tagging"
import type { RoutingDecision } from "./router"

const decision: RoutingDecision = {
  model: { providerID: "ollama", modelID: "llama3.1-8b" },
  effort: "low",
  reason: "short answer; cheap model with low reasoning",
  kind: "chat",
  auto: true,
}

describe("auto-router cost attribution", () => {
  test("tagged model requests carry the routed model and router-owned effort", () => {
    const tagged = tagModelRequest(
      { model: "acme/user-pick", prompt: "hi", reasoning: { enabled: true, effort: "high" } },
      decision,
    )
    expect(tagged.model).toEqual({ providerID: "ollama", modelID: "llama3.1-8b" })
    expect(tagged.reasoning).toEqual({ enabled: true, effort: "low" })
    expect(tagged.metadata).toMatchObject({
      auto: { routed: true, model: "ollama/llama3.1-8b", effort: "low", kind: "chat" },
    })
  })

  test("trivial work disables reasoning instead of inheriting the slider", () => {
    const tagged = tagModelRequest(
      { model: "acme/user-pick", prompt: "hi" },
      { ...decision, effort: "none", kind: "trivial" },
    )
    expect(tagged.reasoning).toEqual({ enabled: false })
  })

  test("run metadata travels as flat strings", () => {
    expect(tagRunMetadata({ session: "s1" }, decision)).toEqual({
      session: "s1",
      "auto.routed": "true",
      "auto.model": "ollama/llama3.1-8b",
      "auto.effort": "low",
    })
  })

  test("usage rows reuse the existing columns: model plus the auto marker", () => {
    const row = autoUsageFields(
      decision,
      { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
      { userId: "u1", provider: "ollama", sessionId: "s1" },
    )
    expect(row).toMatchObject({
      userId: "u1",
      model: "ollama/llama3.1-8b",
      provider: "ollama",
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.001,
      tool: AUTO_ROUTED_TOOL,
      sessionId: "s1",
    })
    expect(isAutoUsage(row)).toBe(true)
    expect(isAutoUsage({ tool: "bash" })).toBe(false)
  })

  test("call tags name the routed model for the Costs page", () => {
    expect(autoTag(decision, "direct")).toEqual({
      model: "ollama/llama3.1-8b",
      effort: "low",
      reason: decision.reason,
      mode: "direct",
    })
  })
})
