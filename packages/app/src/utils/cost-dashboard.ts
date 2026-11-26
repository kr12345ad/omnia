import type { Message } from "@opencode-ai/sdk/v2"
import { modelKey, type ModelRef } from "./model-routing"

export type UsageRecord = {
  id: string
  sessionID: string
  at: number
  providerID: string
  modelID: string
  cost: number
  tokens: number
  local: boolean
}

export type UsageBucket = {
  cost: number
  tokens: number
  turns: number
}

export type UsageModel = {
  model: ModelRef
  cost: number
  tokens: number
  turns: number
  local: boolean
  share: number
}

export type UsageSession = {
  sessionID: string
  title: string
  model: ModelRef
  cost: number
  tokens: number
  turns: number
  share: number
}

export type UsageDay = {
  /** Local-midnight timestamp starting the day. */
  day: number
  cost: number
  tokens: number
  turns: number
  share: number
}

export type UsageSummary = {
  hasData: boolean
  total: UsageBucket
  today: UsageBucket
  week: UsageBucket
  month: UsageBucket
  models: UsageModel[]
  sessions: UsageSession[]
  /** Days with recorded turns, newest first, capped. Local data only. */
  days: UsageDay[]
  local: UsageBucket & { share: number }
  cloud: UsageBucket & { share: number }
}

/**
 * Builds the same per-turn cost and token facts that `buildSessionReceipt`
 * sums, but keeps them keyed by assistant message so the dashboard can split
 * spend by model and by session without inventing a second source.
 */
export function usageRecordsFromMessages(input: {
  messages: Record<string, readonly Message[] | undefined>
  isLocal: (model: ModelRef) => boolean
}): UsageRecord[] {
  const seen = new Set<string>()
  return Object.entries(input.messages).flatMap(([sessionID, messages]) =>
    (messages ?? []).flatMap((message) => {
      if (message.role !== "assistant") return []
      if (seen.has(message.id)) return []
      seen.add(message.id)
      return [
        {
          id: message.id,
          sessionID: message.sessionID || sessionID,
          at: message.time.created,
          providerID: message.providerID,
          modelID: message.modelID,
          cost: amount(message.cost),
          tokens: tokenTotal(message.tokens),
          local: input.isLocal({ providerID: message.providerID, modelID: message.modelID }),
        },
      ]
    }),
  )
}

export function summarizeUsageFromMessages(input: {
  messages: Record<string, readonly Message[] | undefined>
  sessions: readonly { id: string; title?: string }[]
  isLocal: (model: ModelRef) => boolean
  now: number
}) {
  return summarizeUsage({
    records: usageRecordsFromMessages({ messages: input.messages, isLocal: input.isLocal }),
    sessions: input.sessions,
    now: input.now,
  })
}

export function summarizeUsage(input: {
  records: readonly UsageRecord[]
  sessions: readonly { id: string; title?: string }[]
  now: number
}): UsageSummary {
  const records = uniqueRecords(input.records)
  const titles = new Map<string, string>()
  for (const session of input.sessions) {
    if (titles.has(session.id)) continue
    titles.set(session.id, session.title?.trim() || session.id)
  }

  const total = emptyBucket()
  const today = emptyBucket()
  const week = emptyBucket()
  const month = emptyBucket()
  const local = emptyBucket()
  const cloud = emptyBucket()
  const todayStart = startOfLocalDay(input.now)
  const weekStart = startOfLocalDayOffset(input.now, 6)
  const monthStart = startOfLocalDayOffset(input.now, 29)
  const models = new Map<string, UsageModel>()
  const sessions = new Map<string, SessionSpend>()
  const days = new Map<number, UsageBucket>()

  for (const record of records) {
    const bucket = { cost: amount(record.cost), tokens: amount(record.tokens), turns: 1 }
    add(total, bucket)
    if (record.at >= todayStart) add(today, bucket)
    if (record.at >= weekStart) add(week, bucket)
    if (record.at >= monthStart) add(month, bucket)
    add(record.local ? local : cloud, bucket)

    const dayStart = startOfLocalDay(record.at)
    const day = days.get(dayStart) ?? emptyBucket()
    add(day, bucket)
    days.set(dayStart, day)

    const key = modelKey({ providerID: record.providerID, modelID: record.modelID })
    const model = models.get(key) ?? {
      model: { providerID: record.providerID, modelID: record.modelID },
      cost: 0,
      tokens: 0,
      turns: 0,
      local: record.local,
      share: 0,
    }
    add(model, bucket)
    model.local = model.local && record.local
    models.set(key, model)

    const session = sessions.get(record.sessionID) ?? {
      title: titles.get(record.sessionID) ?? record.sessionID,
      cost: 0,
      tokens: 0,
      turns: 0,
      models: new Map<string, { model: ModelRef; cost: number; tokens: number; turns: number }>(),
    }
    add(session, bucket)
    const sessionModel = session.models.get(key) ?? {
      model: { providerID: record.providerID, modelID: record.modelID },
      cost: 0,
      tokens: 0,
      turns: 0,
    }
    add(sessionModel, bucket)
    session.models.set(key, sessionModel)
    sessions.set(record.sessionID, session)
  }

  const modelRows = [...models.values()]
    .map((model) => ({ ...model, share: shareOf(model, total) }))
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens || modelKey(a.model).localeCompare(modelKey(b.model)))

  const sessionRows = [...sessions.entries()]
    .map(([sessionID, session]) => {
      const top = [...session.models.values()].sort(
        (a, b) => b.cost - a.cost || b.tokens - a.tokens || modelKey(a.model).localeCompare(modelKey(b.model)),
      )[0]
      return {
        sessionID,
        title: session.title,
        model: top?.model ?? { providerID: "", modelID: "" },
        cost: session.cost,
        tokens: session.tokens,
        turns: session.turns,
        share: shareOf(session, total),
      }
    })
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens || a.sessionID.localeCompare(b.sessionID))

  const dayRows = [...days.entries()]
    .map(([day, bucket]) => ({ day, ...bucket, share: shareOf(bucket, total) }))
    .sort((a, b) => b.day - a.day)
    .slice(0, 14)

  return {
    hasData: records.length > 0,
    total,
    today,
    week,
    month,
    models: modelRows,
    sessions: sessionRows,
    days: dayRows,
    local: { ...local, share: shareOf(local, total) },
    cloud: { ...cloud, share: shareOf(cloud, total) },
  }
}

export function startOfLocalDay(at: number) {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function startOfLocalDayOffset(at: number, days: number) {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - days)
  return date.getTime()
}

type SessionSpend = UsageBucket & {
  title: string
  models: Map<string, { model: ModelRef; cost: number; tokens: number; turns: number }>
}

function emptyBucket(): UsageBucket {
  return { cost: 0, tokens: 0, turns: 0 }
}

function add(bucket: UsageBucket, value: UsageBucket) {
  bucket.cost += value.cost
  bucket.tokens += value.tokens
  bucket.turns += value.turns
}

function shareOf(bucket: UsageBucket, total: UsageBucket) {
  if (total.cost > 0) return bucket.cost / total.cost
  if (total.tokens > 0) return bucket.tokens / total.tokens
  return 0
}

function uniqueRecords(records: readonly UsageRecord[]) {
  const seen = new Set<string>()
  return records.filter((record) => {
    if (seen.has(record.id)) return false
    seen.add(record.id)
    return true
  })
}

function amount(value: number) {
  return Number.isFinite(value) && value > 0 ? value : 0
}

function tokenTotal(tokens: { total?: number; input: number; output: number; reasoning: number }) {
  if (typeof tokens.total === "number" && Number.isFinite(tokens.total)) return amount(tokens.total)
  return amount(tokens.input + tokens.output + tokens.reasoning)
}
