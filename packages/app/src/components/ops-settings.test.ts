import { describe, expect, test } from "bun:test"
import { budgetStatus, isLocalProvider, sendGate } from "./ops-settings"

describe("budgetStatus", () => {
  test("warns at 80% and blocks at 100%", () => {
    expect(budgetStatus(0, null)).toBe("untracked")
    expect(budgetStatus(3.99, 5)).toBe("ok")
    expect(budgetStatus(4, 5)).toBe("warning")
    expect(budgetStatus(4.99, 5)).toBe("warning")
    expect(budgetStatus(5, 5)).toBe("blocked")
    expect(budgetStatus(8, 5)).toBe("blocked")
  })
})

describe("isLocalProvider", () => {
  test("accepts known local ids, loopback custom providers, and fails closed otherwise", () => {
    expect(isLocalProvider({ id: "ollama" })).toBe(true)
    expect(isLocalProvider({ id: "lmstudio" })).toBe(true)
    expect(isLocalProvider({ id: "custom", options: { baseURL: "http://localhost:1234/v1" } })).toBe(true)
    expect(isLocalProvider({ id: "custom", options: { baseURL: "http://127.0.0.1:8080" } })).toBe(true)
    expect(isLocalProvider({ id: "anthropic" })).toBe(false)
    expect(isLocalProvider({ id: "custom", options: {} })).toBe(false)
  })
})

describe("sendGate", () => {
  const provider = { id: "anthropic" }
  test("local-only mode blocks unknown providers even under budget", () => {
    expect(sendGate({ localOnly: true, provider, cost: 0, budget: null })).toBe("local-only")
    expect(sendGate({ localOnly: true, provider: { id: "ollama" }, cost: 0, budget: null })).toBe("ok")
  })

  test("budget blocks before a cloud send", () => {
    expect(sendGate({ localOnly: false, provider, cost: 5, budget: 5 })).toBe("budget")
    expect(sendGate({ localOnly: false, provider, cost: 4, budget: 5 })).toBe("warning")
  })
})
