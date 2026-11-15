import type { Message, Part, ToolPart } from "@opencode-ai/sdk/v2"
import {
  classifyReceiptTool,
  collectReceiptFiles,
  compact,
  toolDetail,
  type ReceiptPermissionDecision,
  type ReceiptToolKind,
} from "./session-receipt-data"

export type ActionIndexKind = "prompt" | "reply" | "tool" | "receipt"

export type ActionIndexEntry = {
  id: string
  kind: ActionIndexKind
  sessionID: string
  parentMessageID: string
  parentText: string
  sessionTitle?: string
  text: string
  snippet: string
  detail?: string
  time: number
  tool?: string
  toolKind?: ReceiptToolKind
  error?: boolean
  fileCount?: number
  toolCount?: number
}

const DEFAULT_SESSION_LIMIT = 40
const DEFAULT_ENTRY_LIMIT = 12_000

/**
 * A bounded client-side index of what is already loaded. It deliberately does
 * not fetch: prompts, replies, tool calls and receipt summaries for the most
 * recent loaded sessions are enough for Find Anything to answer "what did the
 * agent do" without a server-side search API.
 */
export function buildActionIndex(input: {
  messages: Record<string, readonly Message[] | undefined>
  parts: Record<string, readonly Part[] | undefined>
  decisions?: Record<string, readonly ReceiptPermissionDecision[] | undefined>
  sessionTitles?: Record<string, string | undefined>
  sessionLimit?: number
  entryLimit?: number
}) {
  const sessionLimit = input.sessionLimit ?? DEFAULT_SESSION_LIMIT
  const entryLimit = input.entryLimit ?? DEFAULT_ENTRY_LIMIT
  const entries: ActionIndexEntry[] = []
  const sessions = Object.entries(input.messages)
    .filter((entry): entry is [string, Message[]] => Array.isArray(entry[1]) && entry[1].length > 0)
    .map(([sessionID, messages]) => ({
      sessionID,
      messages,
      latest: messages.reduce((max, message) => Math.max(max, message.time.created), 0),
    }))
    .sort((a, b) => b.latest - a.latest)
    .slice(0, sessionLimit)

  for (const session of sessions) {
    const parent = new Map<string, string>()
    const parentText = new Map<string, string>()
    const assistantIDs = new Map<string, string[]>()

    for (const message of session.messages) {
      if (message.role === "user") {
        parent.set(message.id, message.id)
        parentText.set(message.id, userText(session.messages, input.parts, message.id) || message.summary?.title || "")
        continue
      }
      if (!message.parentID) continue
      parent.set(message.id, message.parentID)
      const list = assistantIDs.get(message.parentID) ?? []
      assistantIDs.set(message.parentID, [...list, message.id])
    }

    for (const message of session.messages) {
      if (entries.length >= entryLimit) break
      if (message.role === "user") {
        const text = parentText.get(message.id) ?? ""
        if (text) {
          entries.push({
            id: `${session.sessionID}:prompt:${message.id}`,
            kind: "prompt",
            sessionID: session.sessionID,
            parentMessageID: message.id,
            parentText: text,
            sessionTitle: input.sessionTitles?.[session.sessionID],
            text,
            snippet: compact(text),
            time: message.time.created,
          })
        }
        const receipt = receiptEntry({
          sessionID: session.sessionID,
          message,
          messages: session.messages,
          parts: input.parts,
          decisions: input.decisions?.[session.sessionID] ?? [],
          sessionTitle: input.sessionTitles?.[session.sessionID],
          parentText: text,
          assistantIDs: assistantIDs.get(message.id) ?? [],
        })
        if (receipt) entries.push(receipt)
        continue
      }

      const parentID = message.parentID
      if (!parentID) continue
      const inTurn = parentText.get(parentID) ?? ""
      const messageParts = input.parts[message.id] ?? []
      for (const part of messageParts) {
        if (entries.length >= entryLimit) break
        if (part.type === "text" && !part.synthetic && !part.ignored && part.text.trim()) {
          const text = compact(part.text, 240)
          entries.push({
            id: `${session.sessionID}:reply:${part.id}`,
            kind: "reply",
            sessionID: session.sessionID,
            parentMessageID: parentID,
            parentText: inTurn,
            sessionTitle: input.sessionTitles?.[session.sessionID],
            text,
            snippet: text,
            time: part.time?.start ?? message.time.created,
          })
          continue
        }
        if (part.type !== "tool") continue
        const detail = toolDetail(part)
        const error = part.state.status === "error"
        const errorText = part.state.status === "error" ? part.state.error : ""
        entries.push({
          id: `${session.sessionID}:tool:${part.id}`,
          kind: "tool",
          sessionID: session.sessionID,
          parentMessageID: parentID,
          parentText: inTurn,
          sessionTitle: input.sessionTitles?.[session.sessionID],
          text: [part.tool, detail, errorText].filter(Boolean).join(" "),
          snippet: compact(errorText || detail || part.tool),
          time: partTime(part, message.time.created),
          tool: part.tool,
          toolKind: classifyReceiptTool(part.tool),
          error,
        })
      }
    }
    if (entries.length >= entryLimit) break
  }

  return entries
}

function receiptEntry(input: {
  sessionID: string
  message: Extract<Message, { role: "user" }>
  messages: readonly Message[]
  parts: Record<string, readonly Part[] | undefined>
  decisions: readonly ReceiptPermissionDecision[]
  sessionTitle?: string
  parentText: string
  assistantIDs: readonly string[]
}): ActionIndexEntry | undefined {
  const tools = input.assistantIDs.flatMap((id) => (input.parts[id] ?? []).filter(isToolPart))
  const assistants = input.messages.filter(
    (item): item is Extract<Message, { role: "assistant" }> =>
      item.role === "assistant" && input.assistantIDs.includes(item.id),
  )
  const files = collectReceiptFiles({ message: input.message, assistants, parts: input.parts })
  if (tools.length === 0 && files.length === 0) return
  const models = [
    ...new Set(
      input.assistantIDs.flatMap((id) => {
        const message = input.messages.find((item) => item.id === id)
        return message?.role === "assistant" && message.modelID
          ? [`${message.providerID}/${message.modelID}`]
          : []
      }),
    ),
  ]
  const text = [
    input.parentText,
    input.message.summary?.title,
    input.message.summary?.body,
    files.join(" "),
    models.join(" "),
    tools.map((part) => `${part.tool} ${toolDetail(part)}`).join(" "),
    input.decisions.map((decision) => decision.detail).join(" "),
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
  return {
    id: `${input.sessionID}:receipt:${input.message.id}`,
    kind: "receipt",
    sessionID: input.sessionID,
    parentMessageID: input.message.id,
    parentText: input.parentText,
    sessionTitle: input.sessionTitle,
    text,
    snippet: compact(input.parentText || files[0] || tools[0]?.tool || ""),
    time: input.message.time.created + 1,
    fileCount: files.length,
    toolCount: tools.length,
  }
}

function userText(messages: readonly Message[], parts: Record<string, readonly Part[] | undefined>, messageID: string) {
  const message = messages.find((item) => item.id === messageID)
  if (message?.role !== "user") return ""
  return (parts[messageID] ?? [])
    .filter((part) => part.type === "text" && !part.synthetic && !part.ignored)
    .map((part) => (part.type === "text" ? part.text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
}

function partTime(part: ToolPart, fallback: number) {
  return "time" in part.state && typeof part.state.time.start === "number" ? part.state.time.start : fallback
}

function isToolPart(part: Part): part is ToolPart {
  return part.type === "tool"
}
