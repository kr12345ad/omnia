import { describe, expect, test } from "bun:test"
import {
  availableFromInput,
  availableFromProviders,
  costHintFromMetadata,
  isLocalProvider,
  pickCheap,
  pickStrong,
  sizeClass,
} from "./models"

describe("auto-router model catalog", () => {
  test("cost hints only come from metadata, never invented", () => {
    expect(costHintFromMetadata({ cost: { input: 1, output: 2 } })).toEqual({ input: 1, output: 2 })
    expect(costHintFromMetadata({ pricing: { prompt: 0.5, completion: 1.5 } })).toEqual({ input: 0.5, output: 1.5 })
    expect(costHintFromMetadata({ name: "fancy" })).toBeUndefined()
    expect(costHintFromMetadata({ cost: { input: "free" } })).toBeUndefined()
    expect(costHintFromMetadata(undefined)).toBeUndefined()
  })

  test("local detection covers ids, flags, and loopback endpoints", () => {
    expect(isLocalProvider("ollama")).toBe(true)
    expect(isLocalProvider("acme", { local: true })).toBe(true)
    expect(isLocalProvider("acme", undefined, "http://localhost:11434")).toBe(true)
    expect(isLocalProvider("anthropic")).toBe(false)
  })

  test("size classes separate small from large", () => {
    expect(sizeClass("llama3.1-8b")).toBe("small")
    expect(sizeClass("claude-opus-4-6")).toBe("large")
    expect(sizeClass("gpt-4o")).toBe("medium")
  })

  test("cheap prefers local, strong prefers capable", () => {
    const local = availableFromInput({ providerID: "ollama", modelID: "llama3.1-8b" })
    const cloud = availableFromInput({ providerID: "anthropic", modelID: "claude-opus-4-6" })
    expect(local.local).toBe(true)
    expect(pickCheap([cloud, local])).toBe(local)
    expect(pickStrong([local, cloud])).toBe(cloud)
    expect(pickCheap([])).toBeUndefined()
  })

  test("providers flatten into a catalog", () => {
    const catalog = availableFromProviders([
      {
        id: "ollama",
        models: [
          {
            id: "llama3.1-8b",
            providerId: "ollama",
            capabilities: {
              tools: { enabled: false, choices: [], parallel: false, streaming: false, providerExecuted: false },
              reasoning: { enabled: false, efforts: [], visible: true },
              streaming: true,
              input: [],
              output: [],
            },
            limits: {},
          },
        ],
        stream: () => [],
      },
    ])
    expect(catalog).toHaveLength(1)
    expect(catalog[0]?.local).toBe(true)
  })
})
