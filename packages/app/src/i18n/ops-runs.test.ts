import { describe, expect, test } from "bun:test"
import { dict } from "./en"
import { OPS_RUNS } from "./ops-runs"

describe("ops runs and approvals copy", () => {
  test("every ops key is present in the English dictionary", () => {
    for (const [key, value] of Object.entries(OPS_RUNS)) {
      expect(dict[key as keyof typeof dict]).toBe(value)
      expect(value.trim().length).toBeGreaterThan(0)
    }
  })

  test("uses the runs and approvals prefixes", () => {
    for (const key of Object.keys(OPS_RUNS)) {
      expect(key.startsWith("ops.runs.") || key.startsWith("ops.approvals.")).toBe(true)
    }
  })

  test("keeps the count and error placeholders the UI passes", () => {
    expect(OPS_RUNS["ops.runs.nextRun"]).toContain("{{when}}")
    expect(OPS_RUNS["ops.runs.lastSuccess"]).toContain("{{when}}")
    expect(OPS_RUNS["ops.runs.lastFailed"]).toContain("{{when}}")
    expect(OPS_RUNS["ops.runs.ranNowFailed"]).toContain("{{error}}")
    expect(OPS_RUNS["ops.approvals.expires"]).toContain("{{when}}")
    expect(OPS_RUNS["ops.approvals.page.confirmIn"]).toContain("{{count}}")
    expect(OPS_RUNS["ops.runs.everyMinutes"]).toContain("{{count}}")
    expect(OPS_RUNS["ops.runs.everyHours"]).toContain("{{count}}")
    expect(OPS_RUNS["ops.runs.everyDays"]).toContain("{{count}}")
  })

  test("explains that links are single-use and unavailable without a bridge", () => {
    expect(OPS_RUNS["ops.approvals.singleUse"].toLowerCase()).toContain("single-use")
    expect(OPS_RUNS["ops.approvals.unavailableTitle"].toLowerCase()).toContain("not available")
  })
})
