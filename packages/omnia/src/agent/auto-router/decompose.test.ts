import { describe, expect, test } from "bun:test"
import { createRunContext } from "../run-context"
import { validateDelegation } from "../delegation"
import type { Environment } from "../contracts"
import { planDelegations, planTask, splitTask } from "./decompose"
import type { AvailableModel } from "./models"

const localSmall: AvailableModel = { providerID: "ollama", modelID: "llama3.1-8b", local: true }
const cloudStrong: AvailableModel = { providerID: "anthropic", modelID: "claude-opus-4-6", local: false }
const catalog = [localSmall, cloudStrong]

const environment: Environment = {
  cwd: "/workspace/project",
  platform: "linux",
  ci: false,
  tools: ["read", "write", "delete"],
  variables: {},
}

describe("auto-router decomposition", () => {
  test("numbered lists split into parts", () => {
    expect(splitTask("1. Summarize the server logs\n2. Draft the incident update\n3. File the follow-up ticket")).toHaveLength(3)
  })

  test("sequencing conjunctions split, single shots stay whole", () => {
    expect(splitTask("Summarize the server logs and then email the team the highlights")).toHaveLength(2)
    expect(splitTask("What is 2+2?")).toEqual(["What is 2+2?"])
    expect(splitTask("   ")).toEqual([])
  })

  test("single-shot tasks plan direct with no subagent overhead", () => {
    const plan = planTask("What is 2+2?", catalog)
    expect(plan.mode).toBe("direct")
    if (plan.mode !== "direct") throw new Error("expected direct")
    expect(plan.decision.model).toEqual({ providerID: "ollama", modelID: "llama3.1-8b" })
  })

  test("multi-part jobs fan out with per-part routing", () => {
    const plan = planTask(
      "1. Summarize the server logs\n2. Refactor the retry helper\n3. Draft the incident update",
      catalog,
    )
    expect(plan.mode).toBe("fanout")
    if (plan.mode !== "fanout") throw new Error("expected fanout")
    expect(plan.subtasks).toHaveLength(3)
    const kinds = plan.subtasks.map((subtask) => subtask.kind)
    expect(kinds).toContain("code")
  })

  test("delegations are constrained to the parent and capped by its subagent limit", () => {
    const plan = planTask(
      "1. Summarize the server logs\n2. Refactor the retry helper\n3. Draft the incident update",
      catalog,
    )
    if (plan.mode !== "fanout") throw new Error("expected fanout")
    const parent = createRunContext({
      runID: "parent",
      agentID: "auto",
      environment,
      limits: { maxSubagents: 2 },
      createdAt: 1,
    })
    const routed = planDelegations(parent, plan.subtasks)
    expect(routed).toHaveLength(2)
    for (const entry of routed) {
      expect(validateDelegation(parent, entry.contract)).toEqual([])
      expect(entry.contract.scope.maxSubagents).toBe(0)
      expect(entry.contract.scope.maxSteps).toBeLessThanOrEqual(parent.limits.maxSteps)
      for (const tool of entry.contract.scope.tools) {
        expect([...environment.tools, "*"]).toContain(tool)
      }
    }
    const cheap = routed.find((entry) => entry.effort === "minimal" || entry.effort === "low")
    expect(cheap?.contract.scope.maxSteps).toBeLessThanOrEqual(4)
  })

  test("child contracts nest under the parent run", () => {
    const plan = planTask("Summarize the logs and then draft the update for the team", catalog)
    if (plan.mode !== "fanout") throw new Error("expected fanout")
    const parent = createRunContext({ runID: "parent", agentID: "auto", environment, createdAt: 1 })
    const [first] = planDelegations(parent, plan.subtasks)
    expect(first?.contract.parentRunID).toBe("parent")
    expect(first?.contract.childRunID).toContain("parent:subagent:auto-subtask-0")
  })
})
