import { describe, expect, test } from "bun:test"
import type { AssistantMessage } from "@opencode-ai/sdk/v2"
import {
  startOfLocalDay,
  summarizeUsage,
  summarizeUsageFromMessages,
  usageRecordsFromMessages,
  type UsageRecord,
} from "./cost-dashboard"

const now = new Date(2026, 10, 15, 12, 0, 0).getTime()
const at = (day: number, hour = 12) => new Date(2026, 10, day, hour, 0, 0).getTime()

const message = (overrides: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: "msg_1",
  sessionID: "ses_1",
  role: "assistant",
  time: { created: at(15, 9) },
  parentID: "msg_user",
  modelID: "small",
  providerID: "local",
  mode: "build",
  agent: "build",
  path: { cwd: "/repo", root: "/repo" },
  cost: 0.01,
  tokens: { total: 100, input: 60, output: 30, reasoning: 10, cache: { read: 0, write: 0 } },
  ...overrides,
})

const record = (overrides: Partial<UsageRecord> = {}): UsageRecord => ({
  id: "msg_1",
  sessionID: "ses_1",
  at: at(15, 9),
  providerID: "local",
  modelID: "small",
  cost: 1,
  tokens: 100,
  local: true,
  ...overrides,
})

const bucket = (cost: number, tokens: number, turns: number) => ({ cost, tokens, turns })

describe("summarizeUsage", () => {
  test("buckets spend by local calendar day for today, 7 days and 30 days", () => {
    const summary = summarizeUsage({
      now,
      sessions: [],
      records: [
        record({ id: "today", at: at(15, 0), cost: 1, tokens: 100 }),
        record({ id: "yesterday", at: at(14, 23), cost: 2, tokens: 200 }),
        record({ id: "six", at: at(9), cost: 3, tokens: 300 }),
        record({ id: "seven", at: at(8), cost: 4, tokens: 400 }),
        record({ id: "twenty-nine", at: new Date(2026, 9, 17, 12).getTime(), cost: 5, tokens: 500 }),
        record({ id: "thirty", at: new Date(2026, 9, 16, 12).getTime(), cost: 6, tokens: 600 }),
      ],
    })

    expect(summary.today).toEqual(bucket(1, 100, 1))
    expect(summary.week).toEqual(bucket(6, 600, 3))
    expect(summary.month).toEqual(bucket(15, 1_500, 5))
    expect(summary.total).toEqual(bucket(21, 2_100, 6))
    expect(startOfLocalDay(now)).toBe(at(15, 0))
  })

  test("splits spend and tokens by model and marks local providers", () => {
    const summary = summarizeUsage({
      now,
      sessions: [],
      records: [
        record({ id: "a", providerID: "local", modelID: "small", cost: 3, tokens: 300, local: true }),
        record({ id: "b", providerID: "cloud", modelID: "large", cost: 5, tokens: 500, local: false }),
        record({ id: "c", providerID: "cloud", modelID: "large", cost: 2, tokens: 200, local: false }),
      ],
    })

    expect(summary.models.map((item) => item.model)).toEqual([
      { providerID: "cloud", modelID: "large" },
      { providerID: "local", modelID: "small" },
    ])
    expect(summary.models[0]).toMatchObject({ cost: 7, tokens: 700, turns: 2, local: false, share: 0.7 })
    expect(summary.models[1]).toMatchObject({ cost: 3, tokens: 300, turns: 1, local: true, share: 0.3 })
    expect(summary.local).toMatchObject(bucket(3, 300, 1))
    expect(summary.cloud).toMatchObject(bucket(7, 700, 2))
    expect(summary.local.share).toBeCloseTo(0.3)
    expect(summary.cloud.share).toBeCloseTo(0.7)
  })

  test("ranks sessions by spend and names their top model", () => {
    const summary = summarizeUsage({
      now,
      sessions: [
        { id: "ses_a", title: "Alpha" },
        { id: "ses_b", title: "Beta" },
      ],
      records: [
        record({ id: "a1", sessionID: "ses_a", providerID: "local", modelID: "small", cost: 3, tokens: 300 }),
        record({ id: "a2", sessionID: "ses_a", providerID: "cloud", modelID: "large", cost: 5, tokens: 500 }),
        record({ id: "b1", sessionID: "ses_b", providerID: "cloud", modelID: "large", cost: 2, tokens: 200 }),
      ],
    })

    expect(summary.sessions).toHaveLength(2)
    expect(summary.sessions[0]).toMatchObject({
      sessionID: "ses_a",
      title: "Alpha",
      model: { providerID: "cloud", modelID: "large" },
      cost: 8,
      tokens: 800,
      turns: 2,
    })
    expect(summary.sessions[0].share).toBeCloseTo(0.8)
    expect(summary.sessions[1]).toMatchObject({ sessionID: "ses_b", title: "Beta", cost: 2, tokens: 200 })
  })

  test("uses the session id when a title is unavailable", () => {
    const summary = summarizeUsage({
      now,
      sessions: [],
      records: [record({ sessionID: "ses_missing" })],
    })
    expect(summary.sessions[0].title).toBe("ses_missing")
  })

  test("does not count the same record twice", () => {
    const summary = summarizeUsage({
      now,
      sessions: [],
      records: [record({ id: "same", cost: 2, tokens: 200 }), record({ id: "same", cost: 2, tokens: 200 })],
    })
    expect(summary.total).toEqual(bucket(2, 200, 1))
    expect(summary.today).toEqual(bucket(2, 200, 1))
    expect(summary.models).toHaveLength(1)
    expect(summary.sessions).toHaveLength(1)
  })

  test("groups spend by local day, newest first", () => {
    const summary = summarizeUsage({
      now,
      sessions: [],
      records: [
        record({ id: "today-a", at: at(15, 9), cost: 1, tokens: 100 }),
        record({ id: "today-b", at: at(15, 18), cost: 3, tokens: 300 }),
        record({ id: "yesterday", at: at(14, 23), cost: 2, tokens: 200 }),
      ],
    })

    expect(summary.days).toHaveLength(2)
    expect(summary.days[0]).toMatchObject({ day: startOfLocalDay(at(15, 9)), cost: 4, tokens: 400, turns: 2 })
    expect(summary.days[0].share).toBeCloseTo(4 / 6)
    expect(summary.days[1]).toMatchObject({ day: startOfLocalDay(at(14, 23)), cost: 2, tokens: 200, turns: 1 })
  })

  test("reports an empty dashboard without inventing zeros as data", () => {
    const summary = summarizeUsage({ now, sessions: [], records: [] })
    expect(summary.hasData).toBe(false)
    expect(summary.total).toEqual(bucket(0, 0, 0))
    expect(summary.today).toEqual(bucket(0, 0, 0))
    expect(summary.week).toEqual(bucket(0, 0, 0))
    expect(summary.month).toEqual(bucket(0, 0, 0))
    expect(summary.models).toEqual([])
    expect(summary.sessions).toEqual([])
    expect(summary.local.share).toBe(0)
    expect(summary.cloud.share).toBe(0)
  })

  test("falls back to token share when nothing cost money", () => {
    const summary = summarizeUsage({
      now,
      sessions: [],
      records: [
        record({ id: "local", cost: 0, tokens: 300, local: true }),
        record({ id: "cloud", providerID: "cloud", modelID: "large", cost: 0, tokens: 100, local: false }),
      ],
    })
    expect(summary.local.share).toBeCloseTo(0.75)
    expect(summary.cloud.share).toBeCloseTo(0.25)
    expect(summary.models[0].share).toBeCloseTo(0.75)
  })
})

describe("usageRecordsFromMessages", () => {
  test("keeps one record per assistant message across session arrays", () => {
    const item = message()
    const records = usageRecordsFromMessages({
      messages: {
        ses_1: [item],
        ses_2: [item],
      },
      isLocal: () => true,
    })
    expect(records).toHaveLength(1)
    expect(records[0].sessionID).toBe("ses_1")
  })

  test("ignores user messages and derives tokens when no total is present", () => {
    const records = usageRecordsFromMessages({
      messages: {
        ses_1: [
          {
            id: "msg_user",
            sessionID: "ses_1",
            role: "user",
            time: { created: at(15, 9) },
            agent: "build",
            model: { providerID: "local", modelID: "small" },
          },
          message({
            id: "msg_assistant",
            tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 0, write: 0 } },
          }),
        ],
      },
      isLocal: () => false,
    })
    expect(records).toHaveLength(1)
    expect(records[0].tokens).toBe(17)
    expect(records[0].local).toBe(false)
  })

  test("clamps invalid costs and token counts instead of counting them", () => {
    const records = usageRecordsFromMessages({
      messages: {
        ses_1: [
          message({
            id: "msg_bad",
            cost: -2,
            tokens: { total: -1, input: -3, output: -4, reasoning: -5, cache: { read: 0, write: 0 } },
          }),
        ],
      },
      isLocal: () => true,
    })
    expect(records[0].cost).toBe(0)
    expect(records[0].tokens).toBe(0)
  })

  test("summarizes the same messages in one call", () => {
    const summary = summarizeUsageFromMessages({
      messages: { ses_1: [message({ id: "msg_a", cost: 1, tokens: { total: 100, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } })] },
      sessions: [{ id: "ses_1", title: "Alpha" }],
      isLocal: () => true,
      now,
    })
    expect(summary.hasData).toBe(true)
    expect(summary.total).toEqual(bucket(1, 100, 1))
    expect(summary.sessions[0].title).toBe("Alpha")
  })
})
