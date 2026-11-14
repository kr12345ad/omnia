import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import type { DatabaseSync, SQLInputValue } from "node:sqlite"

// Brings session history from another install into this one. Sources are read,
// never written: an OpenCode database (`opencode*.db`), Codex CLI rollouts
// (`~/.codex/sessions/**/rollout-*.jsonl`), Claude Code transcripts
// (`~/.claude/projects/**/*.jsonl`) and ChatGPT export conversations
// (`conversations.json`). Everything is inserted into the Omnia database with
// `INSERT OR IGNORE`, so importing twice adds only what is missing and an
// interrupted import resumes on the next run.
// See docs/session-import.md for the user-facing description.

export interface OpencodeSource {
  readonly kind: "opencode"
  readonly path: string
  readonly bytes: number
  readonly sessions: number
  readonly messages: number
  readonly oldest: number | null
  readonly newest: number | null
}

export interface CodexSource {
  readonly kind: "codex"
  readonly path: string
  readonly bytes: number
  readonly sessions: number
  readonly messages: number
  readonly oldest: number | null
  readonly newest: number | null
}

export interface ClaudeSource {
  readonly kind: "claude"
  readonly path: string
  readonly bytes: number
  readonly sessions: number
  readonly messages: number
  readonly oldest: number | null
  readonly newest: number | null
}

export interface ChatGptSource {
  readonly kind: "chatgpt"
  readonly path: string
  readonly bytes: number
  readonly sessions: number
  readonly messages: number
  readonly oldest: number | null
  readonly newest: number | null
}

export type ImportKind = "opencode" | "codex" | "claude" | "chatgpt"
export type ImportSource = OpencodeSource | CodexSource | ClaudeSource | ChatGptSource

export interface ImportReport {
  readonly source: string
  readonly kind: ImportKind
  readonly importedSessions: number
  readonly importedMessages: number
  readonly importedParts: number
  readonly skippedSessions: number
  readonly errors: string[]
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

function randomBase62(length: number): string {
  let result = ""
  while (result.length < length) {
    for (const byte of randomBytes(length - result.length)) {
      if (byte < 248) result += BASE62[byte % 62]
      if (result.length === length) break
    }
  }
  return result
}

export function mintId(prefix: "ses" | "msg" | "prt" | "prj"): string {
  return `${prefix}_${randomBase62(26)}`
}

// Portable importers use content-derived ids so a rerun after the ledger is
// lost still lands on the same primary keys and `INSERT OR IGNORE` stays a
// no-op. Codex keeps random ids for compatibility with existing imports.
function stableId(prefix: "ses" | "msg" | "prt" | "prj", value: string): string {
  const digest = createHash("sha256").update(value).digest()
  let result = ""
  while (result.length < 26) {
    for (const byte of digest) {
      result += BASE62[byte % 62]
      if (result.length === 26) break
    }
  }
  return `${prefix}_${result}`
}

function toSql(value: unknown): SQLInputValue {
  if (value === null || value === undefined) return null
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value
  if (typeof value === "boolean") return value ? 1 : 0
  if (value instanceof Uint8Array || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return value as SQLInputValue
  }
  return JSON.stringify(value)
}

function opencodeDbDir(): string {
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode")
}

function codexSessionsDir(): string {
  return join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions")
}

function claudeProjectsDir(): string {
  return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects")
}

// ChatGPT exports are a zip with `conversations.json` at the root. We only
// auto-detect exports the user has already extracted; the picker in Settings
// can import a file anywhere else.
function chatGptExportDirs(): string[] {
  const home = homedir()
  return [
    join(home, "Downloads"),
    join(home, "Downloads", "chatgpt"),
    join(home, "Documents"),
    join(home, "Desktop"),
  ]
}

function listOpencodeDbs(): string[] {
  const data = opencodeDbDir()
  if (!existsSync(data)) return []
  try {
    return readdirSync(data)
      .filter((name) => /^opencode(?:-[\w.-]+)?\.db$/.test(name))
      .map((name) => join(data, name))
  } catch {
    return []
  }
}

async function previewOpencodeDb(path: string): Promise<OpencodeSource | undefined> {
  const { DatabaseSync } = await import("node:sqlite")
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true })
  } catch {
    return undefined
  }
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    )
    if (!tables.has("session") || !tables.has("message")) return undefined
    const sessions = Number(db.prepare("SELECT COUNT(*) AS n FROM session").get()?.n ?? 0)
    const messages = Number(db.prepare("SELECT COUNT(*) AS n FROM message").get()?.n ?? 0)
    let oldest: number | null = null
    let newest: number | null = null
    try {
      const range = db.prepare("SELECT MIN(time_created) AS lo, MAX(time_created) AS hi FROM session").get() as
        | { lo: number | null; hi: number | null }
        | undefined
      oldest = typeof range?.lo === "number" ? range.lo : null
      newest = typeof range?.hi === "number" ? range.hi : null
    } catch {
      oldest = null
      newest = null
    }
    return { kind: "opencode", path, bytes: statSync(path).size, sessions, messages, oldest, newest }
  } catch {
    return undefined
  } finally {
    db.close()
  }
}

export interface CodexMessage {
  readonly role: "user" | "assistant"
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: { readonly name: string; readonly args: string; readonly result: string }[]
  readonly time: number
}

export interface ParsedCodexRollout {
  readonly id: string | undefined
  readonly cwd: string | undefined
  readonly model: string | undefined
  readonly messages: CodexMessage[]
}

function toEpochMs(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  return fallback
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((entry) => {
        if (typeof entry === "string") return entry
        if (typeof entry === "object" && entry !== null) {
          const text = (entry as { text?: unknown }).text
          return typeof text === "string" ? text : ""
        }
        return ""
      })
      .join("")
  }
  return ""
}

// Codex CLI rollout transcripts: one JSON object per line, {type, timestamp,
// payload}. Tolerates unknown shapes and version skew: only session_meta,
// response_item (message/reasoning/function_call[_output]) and event_msg
// (user_message/agent_message) are read, everything else is skipped.
export function parseCodexRollout(text: string, fallbackTime: number): ParsedCodexRollout {
  let id: string | undefined
  let cwd: string | undefined
  let model: string | undefined
  const outputs = new Map<string, string>()
  const messages: CodexMessage[] = []
  let sawResponseItems = false
  const eventFallback: CodexMessage[] = []
  const lines = text.split("\n")
  // First pass: header fields and tool outputs (outputs routinely arrive far
  // from their calls, so pairing needs the full file, not streaming order).
  for (const line of lines) {
    if (line.trim().length === 0 || line.length > 1024 * 1024) continue
    let record: { type?: unknown; payload?: unknown }
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof record !== "object" || record === null) continue
    const payload = (typeof record.payload === "object" && record.payload !== null ? record.payload : {}) as Record<
      string,
      unknown
    >
    if (record.type === "session_meta") {
      if (typeof payload.id === "string") id = payload.id
      if (typeof payload.cwd === "string") cwd = payload.cwd
      if (typeof payload.model === "string") model = payload.model
    } else if (record.type === "turn_context") {
      if (cwd === undefined && typeof payload.cwd === "string") cwd = payload.cwd
    } else if (record.type === "response_item") {
      sawResponseItems = true
      const kind = payload.type
      if (kind === "function_call_output" || kind === "custom_tool_call_output") {
        const callId = typeof payload.call_id === "string" ? payload.call_id : ""
        if (callId.length > 0) outputs.set(callId, textOf(payload.output ?? payload.result ?? ""))
      }
    }
  }
  // Second pass: messages in file order, with outputs already paired.
  for (const line of lines) {
    if (line.trim().length === 0 || line.length > 1024 * 1024) continue
    let record: { type?: unknown; timestamp?: unknown; payload?: unknown }
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof record !== "object" || record === null) continue
    const time = toEpochMs(record.timestamp, fallbackTime)
    const payload = (typeof record.payload === "object" && record.payload !== null ? record.payload : {}) as Record<
      string,
      unknown
    >
    switch (record.type) {
      case "response_item": {
        const kind = payload.type
        if (kind === "message") {
          const role = payload.role === "assistant" ? "assistant" : "user"
          const text = textOf(payload.content)
          if (text.length > 0) messages.push({ role, text, reasoning: "", toolCalls: [], time })
        } else if (kind === "reasoning") {
          const text = textOf(payload.content ?? payload.summary ?? payload.text)
          if (text.length > 0) messages.push({ role: "assistant", text: "", reasoning: text, toolCalls: [], time })
        } else if (kind === "function_call" || kind === "custom_tool_call") {
          const name = typeof payload.name === "string" ? payload.name : "tool"
          const callId = typeof payload.call_id === "string" ? payload.call_id : typeof payload.id === "string" ? payload.id : ""
          const args = payload.arguments ?? payload.input ?? ""
          messages.push({
            role: "assistant",
            text: "",
            reasoning: "",
            toolCalls: [{ name, args: typeof args === "string" ? args : JSON.stringify(args), result: outputs.get(callId) ?? "" }],
            time,
          })
        }
        break
      }
      case "event_msg": {
        const kind = payload.type
        if (kind === "user_message" || kind === "agent_message") {
          const text = typeof payload.message === "string" ? payload.message : textOf(payload.message)
          if (text.length > 0) {
            eventFallback.push({ role: kind === "user_message" ? "user" : "assistant", text, reasoning: "", toolCalls: [], time })
          }
        }
        break
      }
      default:
        break
    }
  }
  return { id, cwd, model, messages: sawResponseItems ? messages : eventFallback }
}

function listRolloutFiles(root: string, out: string[] = []): string[] {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) listRolloutFiles(full, out)
    else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) out.push(full)
  }
  return out
}

export interface TranscriptAttachment {
  readonly mime: string
  readonly filename: string
  readonly dataUrl: string
}

export interface TranscriptMessage {
  readonly role: "user" | "assistant"
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: { readonly name: string; readonly args: string; readonly result: string }[]
  readonly attachments: TranscriptAttachment[]
  readonly time: number
}

export interface ParsedTranscript {
  readonly id: string | undefined
  readonly cwd: string | undefined
  readonly model: string | undefined
  readonly title: string | undefined
  readonly messages: TranscriptMessage[]
}

function transcriptMessage(message: {
  role: "user" | "assistant"
  text: string
  reasoning?: string
  toolCalls?: { name: string; args: string; result: string }[]
  attachments?: TranscriptAttachment[]
  time: number
}): TranscriptMessage {
  return {
    role: message.role,
    text: message.text,
    reasoning: message.reasoning ?? "",
    toolCalls: message.toolCalls ?? [],
    attachments: message.attachments ?? [],
    time: message.time,
  }
}

function textFromBlocks(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return textOf(content)
  return content
    .flatMap((block) => {
      if (typeof block === "string") return [block]
      if (typeof block !== "object" || block === null) return []
      const entry = block as { type?: unknown; text?: unknown }
      if (entry.type === "tool_result" || entry.type === "tool_use") return []
      return typeof entry.text === "string" ? [entry.text] : []
    })
    .join("")
}

function imageAttachment(block: unknown): TranscriptAttachment | undefined {
  if (typeof block !== "object" || block === null) return
  const entry = block as { type?: unknown; source?: unknown; mime_type?: unknown; filename?: unknown }
  const source =
    typeof entry.source === "object" && entry.source !== null ? (entry.source as Record<string, unknown>) : undefined
  const mime =
    typeof entry.mime_type === "string"
      ? entry.mime_type
      : typeof source?.media_type === "string"
        ? source.media_type
        : undefined
  const data = typeof source?.data === "string" ? source.data : undefined
  if (entry.type !== "image" || !mime || !data) return
  return {
    mime,
    filename: typeof entry.filename === "string" ? entry.filename : `image.${mime.split("/")[1] ?? "png"}`,
    dataUrl: `data:${mime};base64,${data}`,
  }
}

// Claude Code writes one JSON object per line to `~/.claude/projects/<project>
// /<session>.jsonl`. User and assistant turns use the Anthropic message shape:
// assistant content blocks carry text, thinking and tool_use; tool results
// arrive later as user blocks with `tool_result`. Sidechains are subagent
// transcripts and permission records are pending approvals, so both are
// deliberately skipped.
export function parseClaudeTranscript(text: string, fallbackTime: number): ParsedTranscript {
  const toolResults = new Map<string, string>()
  const lines = text.split("\n")
  for (const line of lines) {
    if (line.trim().length === 0 || line.length > 1024 * 1024) continue
    let record: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== "object" || parsed === null) continue
      record = parsed as Record<string, unknown>
    } catch {
      continue
    }
    const message =
      typeof record.message === "object" && record.message !== null
        ? (record.message as Record<string, unknown>)
        : undefined
    const content = message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (typeof block !== "object" || block === null) continue
      const entry = block as { type?: unknown; tool_use_id?: unknown; content?: unknown; is_error?: unknown }
      if (entry.type !== "tool_result" || typeof entry.tool_use_id !== "string") continue
      toolResults.set(entry.tool_use_id, textOf(entry.content))
    }
  }

  let id: string | undefined
  let cwd: string | undefined
  let model: string | undefined
  let title: string | undefined
  const messages: TranscriptMessage[] = []
  for (const line of lines) {
    if (line.trim().length === 0 || line.length > 1024 * 1024) continue
    let record: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== "object" || parsed === null) continue
      record = parsed as Record<string, unknown>
    } catch {
      continue
    }
    const type = typeof record.type === "string" ? record.type : ""
    // Pending approvals, queued operations and subagent sidechains are state,
    // not history. Credentials never live in transcripts; skipping these
    // records also keeps any approval prompt text out of Omnia.
    if (record.isSidechain === true) continue
    if (
      ["summary", "system", "permission", "approval", "file-history-snapshot", "queue-operation", "progress"].includes(
        type,
      )
    ) {
      if (type === "summary" && typeof record.summary === "string") title = record.summary
      continue
    }
    if (typeof record.sessionId === "string") id = record.sessionId
    if (typeof record.cwd === "string") cwd = record.cwd
    const message =
      typeof record.message === "object" && record.message !== null
        ? (record.message as Record<string, unknown>)
        : undefined
    if (!message) continue
    if (typeof message.model === "string") model = message.model
    const role = message.role === "assistant" ? "assistant" : message.role === "user" ? "user" : undefined
    if (!role) continue
    const time = toEpochMs(record.timestamp ?? message.timestamp, fallbackTime)
    const content = message.content
    const attachments = Array.isArray(content)
      ? content.flatMap((block) => {
          const attachment = imageAttachment(block)
          return attachment ? [attachment] : []
        })
      : []
    if (role === "user") {
      const text = textFromBlocks(content)
      if (text.trim().length === 0 && attachments.length === 0) continue
      messages.push(transcriptMessage({ role, text, attachments, time }))
      continue
    }
    const text: string[] = []
    const reasoning: string[] = []
    const toolCalls: { name: string; args: string; result: string }[] = []
    if (Array.isArray(content)) {
      for (const block of content) {
        if (typeof block !== "object" || block === null) continue
        const entry = block as {
          type?: unknown
          text?: unknown
          thinking?: unknown
          id?: unknown
          name?: unknown
          input?: unknown
        }
        if (entry.type === "text" && typeof entry.text === "string") text.push(entry.text)
        if (entry.type === "thinking" && typeof entry.thinking === "string") reasoning.push(entry.thinking)
        if (entry.type === "tool_use") {
          const callID = typeof entry.id === "string" ? entry.id : ""
          toolCalls.push({
            name: typeof entry.name === "string" ? entry.name : "tool",
            args: typeof entry.input === "string" ? entry.input : JSON.stringify(entry.input ?? {}),
            result: toolResults.get(callID) ?? "",
          })
        }
      }
    } else if (typeof content === "string") {
      text.push(content)
    }
    const body = text.join("")
    if (body.trim().length === 0 && reasoning.length === 0 && toolCalls.length === 0 && attachments.length === 0) continue
    messages.push(
      transcriptMessage({
        role,
        text: body,
        reasoning: reasoning.join("\n"),
        toolCalls,
        attachments,
        time,
      }),
    )
  }
  return { id, cwd, model, title, messages }
}

function listClaudeFiles(root: string, out: string[] = []): string[] {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) listClaudeFiles(full, out)
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(full)
  }
  return out
}

const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024

async function previewClaudeFile(path: string): Promise<ClaudeSource | undefined> {
  let stat
  try {
    stat = statSync(path)
  } catch {
    return undefined
  }
  if (stat.size > MAX_TRANSCRIPT_BYTES) {
    return { kind: "claude", path, bytes: stat.size, sessions: 1, messages: 0, oldest: null, newest: null }
  }
  let text
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return undefined
  }
  const parsed = parseClaudeTranscript(text, Math.round(stat.mtimeMs))
  const times = parsed.messages.map((message) => message.time)
  return {
    kind: "claude",
    path,
    bytes: stat.size,
    sessions: 1,
    messages: parsed.messages.filter((message) => message.text.length > 0).length,
    oldest: times.length > 0 ? Math.min(...times) : null,
    newest: times.length > 0 ? Math.max(...times) : null,
  }
}

interface ChatGptNode {
  readonly id?: unknown
  readonly parent?: unknown
  readonly children?: unknown
  readonly message?: unknown
}

interface ChatGptConversation {
  readonly id: string | undefined
  readonly title: string | undefined
  readonly created: number
  readonly updated: number
  readonly model: string | undefined
  readonly messages: TranscriptMessage[]
}

function chatGptAssetFile(pointer: string, base: string): { mime: string; filename: string; dataUrl: string } | undefined {
  const id = pointer.replace(/^file-service:\/\//, "").replace(/^file:\/\//, "")
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..")) return
  for (const candidate of [join(base, id), join(base, "..", id), join(base, "files", id)]) {
    let data
    try {
      data = readFileSync(candidate)
    } catch {
      continue
    }
    if (data.byteLength > 20 * 1024 * 1024) continue
    const extension = basename(candidate).split(".").pop()?.toLowerCase()
    const mime =
      extension === "png"
        ? "image/png"
        : extension === "jpg" || extension === "jpeg"
          ? "image/jpeg"
          : extension === "webp"
            ? "image/webp"
            : extension === "gif"
              ? "image/gif"
              : "application/octet-stream"
    return { mime, filename: basename(candidate), dataUrl: `data:${mime};base64,${data.toString("base64")}` }
  }
}

function chatGptAttachment(block: unknown, base: string): TranscriptAttachment | undefined {
  if (typeof block !== "object" || block === null) return
  const entry = block as { content_type?: unknown; asset_pointer?: unknown; name?: unknown; mime_type?: unknown }
  if (entry.content_type !== "image_asset_pointer" || typeof entry.asset_pointer !== "string") return
  const file = chatGptAssetFile(entry.asset_pointer, base)
  if (!file) return
  return {
    mime: typeof entry.mime_type === "string" ? entry.mime_type : file.mime,
    filename: typeof entry.name === "string" ? entry.name : file.filename,
    dataUrl: file.dataUrl,
  }
}

function chatGptContent(message: Record<string, unknown>, base: string) {
  const content = typeof message.content === "object" && message.content !== null ? message.content : undefined
  if (content === undefined) return { text: "", attachments: [] as TranscriptAttachment[] }
  const record = content as { content_type?: unknown; parts?: unknown; text?: unknown }
  const parts = Array.isArray(record.parts) ? record.parts : typeof record.text === "string" ? [record.text] : []
  const text = parts
    .flatMap((part) => {
      if (typeof part === "string") return [part]
      if (typeof part !== "object" || part === null) return []
      const entry = part as { content_type?: unknown; text?: unknown }
      return entry.content_type === "image_asset_pointer" || typeof entry.text !== "string" ? [] : [entry.text]
    })
    .join("")
  const attachments = parts.flatMap((part) => {
    const attachment = chatGptAttachment(part, base)
    return attachment ? [attachment] : []
  })
  const metadata =
    typeof message.metadata === "object" && message.metadata !== null
      ? (message.metadata as { attachments?: unknown })
      : undefined
  const listed = Array.isArray(metadata?.attachments)
    ? metadata.attachments.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return []
        const item = entry as { id?: unknown; name?: unknown; mime_type?: unknown }
        if (typeof item.id !== "string") return []
        const file = chatGptAssetFile(`file-service://${item.id}`, base)
        if (!file) return []
        return [
          {
            mime: typeof item.mime_type === "string" ? item.mime_type : file.mime,
            filename: typeof item.name === "string" ? item.name : file.filename,
            dataUrl: file.dataUrl,
          },
        ]
      })
    : []
  return { text, attachments: [...attachments, ...listed].filter((item, index, all) => all.findIndex((entry) => entry.dataUrl === item.dataUrl) === index) }
}

// ChatGPT's export is one array of conversations with a `mapping` tree. The
// visible conversation is the chain from the root to `current_node`; messages
// from edited branches are not part of the conversation the user saw.
export function parseChatGptConversations(
  value: unknown,
  fallbackTime: number,
  baseDirectory = "",
): ChatGptConversation[] {
  const list = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null && Array.isArray((value as { conversations?: unknown }).conversations)
      ? ((value as { conversations: unknown[] }).conversations ?? [])
      : []
  return list.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return []
    const conversation = entry as Record<string, unknown>
    const mapping =
      typeof conversation.mapping === "object" && conversation.mapping !== null
        ? (conversation.mapping as Record<string, ChatGptNode>)
        : undefined
    if (mapping === undefined) return []
    const chain: ChatGptNode[] = []
    const currentNode = typeof conversation.current_node === "string" ? conversation.current_node : undefined
    if (currentNode !== undefined) {
      const seen = new Set<string>()
      let cursor: string | undefined = currentNode
      while (cursor && mapping[cursor] && !seen.has(cursor)) {
        seen.add(cursor)
        chain.push(mapping[cursor])
        const parent: unknown = mapping[cursor].parent
        cursor = typeof parent === "string" ? parent : undefined
      }
      chain.reverse()
    }
    const nodes =
      chain.length > 0
        ? chain
        : Object.values(mapping).toSorted(
            (a, b) =>
              toEpochMs(
                typeof a.message === "object" && a.message !== null
                  ? (a.message as { create_time?: unknown }).create_time
                  : undefined,
                fallbackTime,
              ) -
              toEpochMs(
                typeof b.message === "object" && b.message !== null
                  ? (b.message as { create_time?: unknown }).create_time
                  : undefined,
                fallbackTime,
              ),
          )
    const messages: TranscriptMessage[] = []
    for (const node of nodes) {
      if (typeof node.message !== "object" || node.message === null) continue
      const message = node.message as Record<string, unknown>
      const author =
        typeof message.author === "object" && message.author !== null
          ? (message.author as { role?: unknown })
          : undefined
      if (author?.role !== "user" && author?.role !== "assistant") continue
      const content = chatGptContent(message, baseDirectory)
      if (content.text.trim().length === 0 && content.attachments.length === 0) continue
      messages.push(
        transcriptMessage({
          role: author.role,
          text: content.text,
          attachments: content.attachments,
          time: toEpochMs(message.create_time ?? conversation.update_time, fallbackTime),
        }),
      )
    }
    if (messages.length === 0) return []
    const last = messages[messages.length - 1]
    const model = Object.values(mapping)
      .reverse()
      .flatMap((node) => {
        if (typeof node.message !== "object" || node.message === null) return []
        const message = node.message as Record<string, unknown>
        const meta =
          typeof message.metadata === "object" && message.metadata !== null
            ? (message.metadata as { model_slug?: unknown })
            : undefined
        return typeof meta?.model_slug === "string" ? [meta.model_slug] : []
      })
      .find((value): value is string => !!value)
    const times = messages.map((message) => message.time)
    return [
      {
        id: typeof conversation.conversation_id === "string" ? conversation.conversation_id : typeof conversation.id === "string" ? conversation.id : undefined,
        title: typeof conversation.title === "string" ? conversation.title : undefined,
        created: times.length > 0 ? Math.min(...times) : toEpochMs(conversation.create_time, fallbackTime),
        updated: toEpochMs(conversation.update_time, last.time),
        model,
        messages,
      },
    ]
  })
}

async function previewChatGptFile(path: string): Promise<ChatGptSource | undefined> {
  let stat
  try {
    stat = statSync(path)
  } catch {
    return undefined
  }
  if (stat.size > 200 * 1024 * 1024) {
    return { kind: "chatgpt", path, bytes: stat.size, sessions: 0, messages: 0, oldest: null, newest: null }
  }
  let value
  try {
    value = JSON.parse(readFileSync(path, "utf8")) as unknown
  } catch {
    return undefined
  }
  const conversations = parseChatGptConversations(value, Math.round(stat.mtimeMs), dirname(path))
  const times = conversations.flatMap((conversation) => conversation.messages.map((message) => message.time))
  return {
    kind: "chatgpt",
    path,
    bytes: stat.size,
    sessions: conversations.length,
    messages: conversations.reduce((sum, conversation) => sum + conversation.messages.length, 0),
    oldest: times.length > 0 ? Math.min(...times) : null,
    newest: times.length > 0 ? Math.max(...times) : null,
  }
}

function listChatGptExports(): string[] {
  const found = new Set<string>()
  for (const dir of chatGptExportDirs()) {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isFile() && /^conversations.*\.json$/.test(entry.name)) found.add(join(dir, entry.name))
    }
  }
  return [...found]
}

async function previewCodexFile(path: string): Promise<CodexSource | undefined> {
  let stat
  try {
    stat = statSync(path)
  } catch {
    return undefined
  }
  if (stat.size > MAX_TRANSCRIPT_BYTES) {
    return { kind: "codex", path, bytes: stat.size, sessions: 1, messages: 0, oldest: null, newest: null }
  }
  let text
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return undefined
  }
  const parsed = parseCodexRollout(text, Math.round(stat.mtimeMs))
  const times = parsed.messages.map((message) => message.time)
  return {
    kind: "codex",
    path,
    bytes: stat.size,
    sessions: 1,
    messages: parsed.messages.filter((message) => message.text.length > 0).length,
    oldest: times.length > 0 ? Math.min(...times) : null,
    newest: times.length > 0 ? Math.max(...times) : null,
  }
}

export async function detectImportSources(omniaDbPath?: string): Promise<ImportSource[]> {
  const sources: ImportSource[] = []
  for (const path of listOpencodeDbs()) {
    if (omniaDbPath !== undefined && resolve(path) === resolve(omniaDbPath)) continue
    const preview = await previewOpencodeDb(path)
    if (preview !== undefined && preview.sessions > 0) sources.push(preview)
  }
  const root = codexSessionsDir()
  for (const path of listRolloutFiles(root)) {
    const preview = await previewCodexFile(path)
    if (preview !== undefined && preview.messages > 0) sources.push(preview)
  }
  for (const path of listClaudeFiles(claudeProjectsDir())) {
    const preview = await previewClaudeFile(path)
    if (preview !== undefined && preview.messages > 0) sources.push(preview)
  }
  for (const path of listChatGptExports()) {
    const preview = await previewChatGptFile(path)
    if (preview !== undefined && preview.sessions > 0) sources.push(preview)
  }
  return sources.sort((a, b) => (b.newest ?? 0) - (a.newest ?? 0))
}

export interface ImportLedger {
  readonly version: 1
  readonly opencode: Record<string, { importedAt: number; sessions: number; messages: number }>
  readonly codex: Record<string, { sessionId: string; importedAt: number; messages: number }>
  readonly claude: Record<string, { sessionId: string; importedAt: number; messages: number }>
  readonly chatgpt: Record<string, { importedAt: number; sessions: number; messages: number }>
}

const LEDGER_NAME = "session-import.json"

export function ledgerPath(userDataPath: string): string {
  return join(userDataPath, LEDGER_NAME)
}

export function readLedger(userDataPath: string): ImportLedger {
  try {
    const parsed = JSON.parse(readFileSync(ledgerPath(userDataPath), "utf8"))
    if (typeof parsed === "object" && parsed !== null) {
      return {
        version: 1,
        opencode: typeof parsed.opencode === "object" && parsed.opencode !== null ? parsed.opencode : {},
        codex: typeof parsed.codex === "object" && parsed.codex !== null ? parsed.codex : {},
        claude: typeof parsed.claude === "object" && parsed.claude !== null ? parsed.claude : {},
        chatgpt: typeof parsed.chatgpt === "object" && parsed.chatgpt !== null ? parsed.chatgpt : {},
      }
    }
  } catch {
    // Missing or corrupt ledger imports everything the ids do not already cover.
  }
  return { version: 1, opencode: {}, codex: {}, claude: {}, chatgpt: {} }
}

function writeLedger(userDataPath: string, ledger: ImportLedger): void {
  mkdirSync(userDataPath, { recursive: true })
  writeFileSync(ledgerPath(userDataPath), JSON.stringify(ledger, null, 2), { mode: 0o600 })
}

const SESSION_CHUNK = 50
const PAGE_ROWS = 2000
// Session history this installer knows how to carry over. `message` and `part`
// feed the timeline, `session_message` is the durable V2 history a continued
// session is resumed from, and `todo`/`session_share` carry state the session
// view reads back. Any other table with a `session_id` column is copied too, so
// a newer source schema does not silently lose a table this file predates.
const IMPORTED_SESSION_TABLES = ["message", "session_message", "todo", "part", "session_share"]
// `session_input` holds prompts an installation has admitted but not run yet.
// Importing another installation's pending prompts would re-run its unfinished
// work here, so it is deliberately not history.

function tableNames(db: DatabaseSync): Set<string> {
  return new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => String((row as { name: unknown }).name)),
  )
}

function columnNames(db: DatabaseSync, table: string): string[] {
  try {
    return db
      .prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`)
      .all()
      .map((row) => String((row as { name: unknown }).name))
  } catch {
    return []
  }
}

// Copies an OpenCode database into the Omnia database. Every insert is
// `INSERT OR IGNORE` on a primary key, so a rerun only adds what is missing and
// an interrupted import can be started again without duplicating history.
// Source rows are read through column intersection and copied verbatim; the
// source database is opened read-only and never modified.
export async function importOpencodeDb(
  destDbPath: string,
  sourcePath: string,
  userDataPath: string,
): Promise<ImportReport> {
  const { DatabaseSync } = await import("node:sqlite")
  if (!existsSync(destDbPath)) throw new Error(`Omnia database not found: ${destDbPath}`)
  if (resolve(destDbPath) === resolve(sourcePath)) throw new Error("Source and destination are the same database")
  const dest = new DatabaseSync(destDbPath)
  const source = new DatabaseSync(sourcePath, { readOnly: true })
  let importedSessions = 0
  let importedMessages = 0
  let importedParts = 0
  let skippedSessions = 0
  try {
    // The app keeps its own connection to this database while an import runs,
    // so wait for its writer instead of failing the whole import with SQLITE_BUSY.
    dest.exec("PRAGMA busy_timeout = 5000")
    const destinationTables = tableNames(dest)
    const sourceTables = tableNames(source)
    const sourceColumns = new Map<string, Set<string>>()
    const columnsIn = (table: string) => {
      const cached = sourceColumns.get(table)
      if (cached !== undefined) return cached
      const columns = new Set(columnNames(source, table))
      sourceColumns.set(table, columns)
      return columns
    }
    // Shapes are cached by column list, so every row of a table reuses one
    // prepared statement: preparing per row was the dominant cost on large histories.
    const statements = new Map<string, { run: (...params: SQLInputValue[]) => { changes: number | bigint } }>()
    const insertRow = (table: string, names: string[], values: Record<string, unknown>) => {
      const key = `${table}:${names.join(",")}`
      let statement = statements.get(key)
      if (statement === undefined) {
        statement = dest.prepare(
          `INSERT OR IGNORE INTO "${table}" (${names.map((name) => `"${name}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
        )
        statements.set(key, statement)
      }
      return Number(statement.run(...names.map((name) => toSql(values[name]))).changes) > 0
    }
    const sharedColumns = (table: string) => {
      if (!sourceTables.has(table) || !destinationTables.has(table)) return []
      const sourceNames = columnsIn(table)
      return columnNames(dest, table).filter((name) => sourceNames.has(name) && name !== "rowid")
    }
    const sessions = (source.prepare("SELECT * FROM session").all() as Record<string, unknown>[]).filter(
      (row): row is Record<string, unknown> & { id: string } => typeof row.id === "string",
    )

    // Projects and their directories come first: sessions reference them, and a
    // session whose source project row is gone still needs a row to stay reachable.
    dest.exec("BEGIN IMMEDIATE")
    try {
      const projectIds = new Set(
        sessions.flatMap((session) => (typeof session.project_id === "string" ? [session.project_id] : [])),
      )
      const projectColumns = sharedColumns("project")
      const directoryColumns = sharedColumns("project_directory")
      for (const projectId of projectIds) {
        if (projectColumns.length > 0) {
          const row = sourceTables.has("project")
            ? (source.prepare("SELECT * FROM project WHERE id = ?").get(projectId) as
                | Record<string, unknown>
                | undefined)
            : undefined
          insertRow("project", projectColumns, row ?? placeholderProject(projectId, sessions))
        }
        if (directoryColumns.length === 0) continue
        for (const row of source
          .prepare("SELECT * FROM project_directory WHERE project_id = ?")
          .all(projectId) as Record<string, unknown>[]) {
          insertRow("project_directory", directoryColumns, row)
        }
      }
      dest.exec("COMMIT")
    } catch (error) {
      try {
        dest.exec("ROLLBACK")
      } catch {
        // Already rolled back or never began; the error below carries the cause.
      }
      throw error
    }

    // Databases created before the `session_v2` → `session` rename can keep a
    // foreign key from `session_message` to the old `session_v2` table. Mirror
    // each imported session there when the constraint still points at it, so a
    // session's durable history can be inserted instead of failing every row.
    const messageParent = (() => {
      try {
        const link = dest
          .prepare("PRAGMA foreign_key_list(session_message)")
          .all()
          .find((entry) => String((entry as { from: unknown }).from) === "session_id")
        return link === undefined ? "session" : String((link as { table: unknown }).table)
      } catch {
        return "session"
      }
    })()
    const mirrorColumns =
      messageParent !== "session" && destinationTables.has(messageParent)
        ? columnNames(dest, messageParent).filter((name) => name !== "rowid")
        : []

    // History tables beyond the three this file names explicitly, so a newer
    // source schema loses nothing just because a table was added there first.
    const historyTables = [
      ...IMPORTED_SESSION_TABLES,
      ...[...destinationTables]
        .filter(
          (table) =>
            table !== "session_input" &&
            !IMPORTED_SESSION_TABLES.includes(table) &&
            ["session", "project", "project_directory"].indexOf(table) === -1 &&
            columnNames(dest, table).includes("session_id") &&
            columnsIn(table).has("session_id"),
        )
        .sort(),
    ].filter((table) => sharedColumns(table).length > 0)

    // Sessions commit in bounded chunks: a two-gigabyte source would otherwise
    // hold one enormous write transaction (and its WAL) open for minutes, and a
    // failure partway through would throw away every chunk that had succeeded.
    for (let start = 0; start < sessions.length; start += SESSION_CHUNK) {
      const chunk = sessions.slice(start, start + SESSION_CHUNK)
      const ids = chunk.map((session) => session.id)
      dest.exec("BEGIN IMMEDIATE")
      try {
        const sessionColumns = sharedColumns("session")
        const heldSession = dest.prepare("SELECT 1 AS present FROM session WHERE id = ?")
        for (const session of chunk) {
          if (insertRow("session", sessionColumns, session)) {
            importedSessions += 1
            continue
          }
          // `INSERT OR IGNORE` also swallows a NOT NULL violation, which would
          // otherwise surface much later as a foreign key error on a child row.
          if (heldSession.get(session.id) === undefined) {
            throw new Error(`session ${session.id} has no value for a required column`)
          }
        }
        if (mirrorColumns.length > 0) {
          for (const session of chunk) {
            const names = mirrorColumns.filter((name) => name in session)
            if (names.length > 0) insertRow(messageParent, names, session)
          }
        }
        const placeholders = new Array(ids.length).fill("?").join(", ")
        // Attachments live in `blob`, which has no session_id of its own. Copy
        // only the content-addressed blobs referenced by the selected sessions'
        // `blob_ref` rows, before blob_ref is inserted and enforces its foreign key.
        const blobColumns = sharedColumns("blob")
        if (
          blobColumns.length > 0 &&
          sourceTables.has("blob_ref") &&
          destinationTables.has("blob_ref") &&
          columnsIn("blob").has("hash") &&
          columnsIn("blob_ref").has("hash")
        ) {
          const rows = source
            .prepare(
              `SELECT DISTINCT b.* FROM "blob" b INNER JOIN "blob_ref" r ON r.hash = b.hash WHERE r.session_id IN (${placeholders})`,
            )
            .all(...ids) as Record<string, unknown>[]
          for (const row of rows) insertRow("blob", blobColumns, row)
        }
        for (const table of historyTables) {
          const names = sharedColumns(table)
          // Pages are read by rowid rather than in one result: a chunk of
          // sessions can own a gigabyte of tool output, and materializing all of
          // it at once peaked the import over a gigabyte of memory.
          const page = source.prepare(
            `SELECT rowid AS import_rowid, ${names.map((name) => `"${name}"`).join(", ")} FROM "${table}" WHERE session_id IN (${placeholders}) AND rowid > ? ORDER BY rowid LIMIT ${PAGE_ROWS}`,
          )
          // A table naming its own failure is the difference between "the
          // import failed" and "the import failed on session_message".
          try {
            let cursor = 0
            while (true) {
              const rows = page.all(...ids, cursor) as Record<string, unknown>[]
              if (rows.length === 0) break
              for (const row of rows) {
                cursor = Number(row.import_rowid)
                try {
                  if (!insertRow(table, names, row)) continue
                } catch (error) {
                  throw new Error(
                    `${table} row ${String(row.id ?? row.message_id ?? row.session_id ?? "?")}: ${error instanceof Error ? error.message : String(error)}`,
                  )
                }
                if (table === "message") importedMessages += 1
                else if (table === "part") importedParts += 1
              }
              if (rows.length < PAGE_ROWS) break
            }
          } catch (error) {
            throw new Error(
              `${error instanceof Error ? error.message : String(error)} (${table}, sessions ${start}-${start + chunk.length})`,
            )
          }
        }
        dest.exec("COMMIT")
      } catch (error) {
        try {
          dest.exec("ROLLBACK")
        } catch {
          // Already rolled back or never began; the error below carries the cause.
        }
        // Rows committed by earlier chunks stay: they are valid history and a
        // rerun continues from the first missing row.
        throw error
      }
    }
    skippedSessions = sessions.length - importedSessions
    // A large import writes everything through the WAL; fold it back so the next
    // launch does not begin behind a multi-hundred-megabyte journal. A reader
    // holding the database (the app itself) only makes this a no-op.
    try {
      dest.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    } catch {
      // Not fatal: the next checkpoint finishes the same work.
    }
  } finally {
    source.close()
    dest.close()
  }
  const ledger = readLedger(userDataPath)
  const previous = ledger.opencode[sourcePath]
  writeLedger(userDataPath, {
    ...ledger,
    opencode: {
      ...ledger.opencode,
      [sourcePath]: {
        importedAt: Date.now(),
        sessions: (previous?.sessions ?? 0) + importedSessions,
        messages: (previous?.messages ?? 0) + importedMessages,
      },
    },
  })
  return { source: sourcePath, kind: "opencode", importedSessions, importedMessages, importedParts, skippedSessions, errors: [] }
}

// A project row built from the session that points at it, used when the source
// database no longer holds the project record itself.
function placeholderProject(id: string, sessions: (Record<string, unknown> & { id: string })[]) {
  const directory = sessions.find(
    (session) => session.project_id === id && typeof session.directory === "string",
  )?.directory
  const now = Date.now()
  return {
    id,
    worktree: typeof directory === "string" && directory.length > 0 ? directory : homedir(),
    vcs: null,
    name: null,
    sandboxes: "[]",
    time_created: now,
    time_updated: now,
  }
}

// Codex stores tool arguments as a JSON string. Decode them when possible and
// fall back to keeping the raw text under one key, so the part still renders.
function toolInput(args: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(args)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return { arguments: parsed }
  } catch {
    return { arguments: args }
  }
}

function titleOf(firstUserText: string | undefined, fallback: string): string {
  if (firstUserText === undefined) return fallback
  const line = firstUserText.split("\n", 1)[0].trim()
  if (line.length === 0) return fallback
  return line.length > 80 ? `${line.slice(0, 77)}…` : line
}

export interface TranscriptImportInput {
  readonly kind: "codex" | "claude" | "chatgpt"
  readonly sourcePath: string
  readonly parsed: ParsedTranscript
  readonly sessionId: string
  readonly providerID: string
  readonly fallbackModel: string
  readonly slugPrefix: string
  readonly mode: "work" | "chat" | "code"
  readonly metadata: Record<string, unknown>
  readonly stable: boolean
  readonly projectId?: string
}

function attachmentsOf(message: TranscriptMessage) {
  return message.attachments.filter((attachment) => attachment.dataUrl.startsWith("data:"))
}

async function importTranscript(
  destDbPath: string,
  input: TranscriptImportInput,
): Promise<{ importedMessages: number; importedParts: number }> {
  const { DatabaseSync } = await import("node:sqlite")
  if (!existsSync(destDbPath)) throw new Error(`Omnia database not found: ${destDbPath}`)
  const dest = new DatabaseSync(destDbPath)
  let importedMessages = 0
  let importedParts = 0
  try {
    dest.exec("PRAGMA busy_timeout = 5000")
    const sessionColumns = columnNames(dest, "session")
    const messageColumns = columnNames(dest, "message")
    const partColumns = columnNames(dest, "part")
    const blobColumns = columnNames(dest, "blob")
    const blobRefColumns = columnNames(dest, "blob_ref")
    const cwd = input.parsed.cwd ?? dirname(input.sourcePath)
    let resolvedProject = input.projectId
    if (resolvedProject === undefined) {
      try {
        const match = dest.prepare("SELECT id FROM project WHERE worktree = ? LIMIT 1").get(cwd) as { id: string } | undefined
        resolvedProject = match?.id
      } catch {
        resolvedProject = undefined
      }
    }
    const now = Date.now()
    if (resolvedProject === undefined) {
      resolvedProject = input.stable ? stableId("prj", cwd) : mintId("prj")
      if (sessionColumns.includes("project_id")) {
        const names = ["id", "worktree", "time_created", "time_updated", "sandboxes"].filter((name) =>
          columnNames(dest, "project").includes(name),
        )
        dest
          .prepare(`INSERT OR IGNORE INTO project (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
          .run(
            ...names.map((name) =>
              toSql(name === "id" ? resolvedProject : name === "worktree" ? cwd : name === "sandboxes" ? "[]" : now),
            ),
          )
      }
    }
    const firstUser = input.parsed.messages.find((message) => message.role === "user" && message.text.length > 0)?.text
    const created = input.parsed.messages[0]?.time ?? now
    const updated = input.parsed.messages[input.parsed.messages.length - 1]?.time ?? created
    // `session.model` is a JSON column holding the selected model, not a plain
    // model id: writing a bare string there makes the session list undecodable.
    const model = { id: input.parsed.model ?? input.fallbackModel, providerID: input.providerID }
    const sessionRow: Record<string, unknown> = {
      id: input.sessionId,
      project_id: resolvedProject,
      slug: `${input.slugPrefix}-${basename(input.sourcePath, ".jsonl").slice(-12)}`,
      directory: cwd,
      title:
        input.parsed.title !== undefined && input.parsed.title.length > 0
          ? input.parsed.title
          : titleOf(firstUser, `${input.slugPrefix} session ${new Date(created).toLocaleDateString()}`),
      version: "1",
      metadata: { mode: input.mode, importedFrom: input.kind, sourceFile: input.sourcePath, ...input.metadata },
      cost: 0,
      tokens_input: 0,
      tokens_output: 0,
      tokens_reasoning: 0,
      tokens_cache_read: 0,
      tokens_cache_write: 0,
      agent: "build",
      model,
      time_created: created,
      time_updated: updated,
    }
    const sessionNames = sessionColumns.filter((name) => name in sessionRow)
    dest.exec("BEGIN IMMEDIATE")
    try {
      dest
        .prepare(`INSERT OR IGNORE INTO session (${sessionNames.map((n) => `"${n}"`).join(", ")}) VALUES (${sessionNames.map(() => "?").join(", ")})`)
        .run(...sessionNames.map((name) => toSql(sessionRow[name])))
      // Message rows must decode as `SessionV1.Info`: a user message needs an
      // agent and model, an assistant message needs its parent, model, mode,
      // path, cost and tokens. Rows missing those fields render as broken turns.
      let parentId: string | undefined
      let clock = created
      for (const [messageIndex, message] of input.parsed.messages.entries()) {
        clock = Math.max(clock + 1, message.time)
        const messageId = input.stable
          ? stableId("msg", `${input.sessionId}:${messageIndex}`)
          : mintId("msg")
        const isUser = message.role === "user"
        const messageRow: Record<string, unknown> = {
          id: messageId,
          session_id: input.sessionId,
          time_created: clock,
          time_updated: clock,
          data: {
            role: message.role,
            ...(isUser
              ? { agent: "build", model: { providerID: model.providerID, modelID: model.id } }
              : {
                  parentID: parentId ?? messageId,
                  mode: input.mode,
                  agent: "build",
                  modelID: model.id,
                  providerID: model.providerID,
                  path: { cwd, root: cwd },
                  cost: 0,
                  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                }),
            time: { created: clock, ...(isUser ? {} : { completed: clock }) },
          },
        }
        const messageNames = messageColumns.filter((name) => name in messageRow)
        dest
          .prepare(`INSERT OR IGNORE INTO message (${messageNames.map((n) => `"${n}"`).join(", ")}) VALUES (${messageNames.map(() => "?").join(", ")})`)
          .run(...messageNames.map((name) => toSql(messageRow[name])))
        parentId = messageId
        importedMessages += 1
        const parts: Record<string, unknown>[] = []
        if (message.reasoning.length > 0) {
          parts.push({ type: "reasoning", text: message.reasoning, time: { start: clock, end: clock } })
        }
        if (message.text.length > 0) {
          parts.push({ type: "text", text: message.text, time: { start: clock, end: clock } })
        }
        for (const attachment of attachmentsOf(message)) {
          parts.push({ type: "file", mime: attachment.mime, filename: attachment.filename, url: attachment.dataUrl })
        }
        for (const call of message.toolCalls) {
          parts.push({
            type: "tool",
            tool: call.name,
            callID: input.stable
              ? stableId("prt", `${input.sessionId}:${messageIndex}:${call.name}:${call.args}`).replace("prt_", "call_")
              : mintId("prt").replace("prt_", "call_"),
            // A completed tool part carries a record input, a title, metadata
            // and a start/end time; a bare argument string fails to decode.
            state: {
              status: "completed",
              input: toolInput(call.args),
              output: call.result,
              title: call.name,
              metadata: {},
              time: { start: clock, end: clock },
            },
          })
        }
        // Attachment bytes also land in the content-addressed blob tables when
        // this database has them, so a copied image survives a later cleanup of
        // the source file instead of only living in a data URL.
        let attachmentIndex = 0
        for (const attachment of attachmentsOf(message)) {
          const comma = attachment.dataUrl.indexOf(",")
          const base64 = comma === -1 ? "" : attachment.dataUrl.slice(comma + 1)
          if (!base64) continue
          const bytes = Buffer.from(base64, "base64")
          if (bytes.byteLength === 0) continue
          const hash = createHash("sha256").update(bytes).digest("hex")
          if (blobColumns.length > 0) {
            const names = ["hash", "mime", "bytes", "width", "height", "data", "time_created"].filter((name) =>
              blobColumns.includes(name),
            )
            dest
              .prepare(`INSERT OR IGNORE INTO blob (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
              .run(
                ...names.map((name) =>
                  toSql(
                    name === "hash"
                      ? hash
                      : name === "mime"
                        ? attachment.mime
                        : name === "bytes"
                          ? bytes.byteLength
                          : name === "data"
                            ? base64
                            : name === "time_created"
                              ? clock
                              : name === "width" || name === "height"
                                ? 0
                                : null,
                  ),
                ),
              )
          }
          if (blobRefColumns.length > 0) {
            const names = ["session_id", "message_id", "hash", "seq"].filter((name) => blobRefColumns.includes(name))
            dest
              .prepare(`INSERT OR IGNORE INTO blob_ref (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
              .run(
                ...names.map((name) =>
                  toSql(name === "session_id" ? input.sessionId : name === "message_id" ? messageId : name === "hash" ? hash : attachmentIndex),
                ),
              )
          }
          attachmentIndex += 1
        }
        for (const [partIndex, part] of parts.entries()) {
          const partId = input.stable
            ? stableId("prt", `${input.sessionId}:${messageIndex}:part:${partIndex}`)
            : mintId("prt")
          const partNames = ["id", "message_id", "session_id", "time_created", "time_updated", "data"].filter((name) =>
            partColumns.includes(name),
          )
          const values: Record<string, unknown> = {
            id: partId,
            message_id: messageId,
            session_id: input.sessionId,
            time_created: clock,
            time_updated: clock,
            data: part,
          }
          dest
            .prepare(`INSERT OR IGNORE INTO part (${partNames.map((n) => `"${n}"`).join(", ")}) VALUES (${partNames.map(() => "?").join(", ")})`)
            .run(...partNames.map((name) => toSql(values[name])))
          importedParts += 1
        }
      }
      dest.exec("COMMIT")
    } catch (error) {
      try {
        dest.exec("ROLLBACK")
      } catch {
        // Already rolled back; the error below carries the cause.
      }
      throw error
    }
  } finally {
    dest.close()
  }
  return { importedMessages, importedParts }
}

export async function importCodexFile(
  destDbPath: string,
  filePath: string,
  userDataPath: string,
  projectId?: string,
): Promise<ImportReport> {
  const errors: string[] = []
  const ledger = readLedger(userDataPath)
  if (ledger.codex[filePath] !== undefined) {
    return { source: filePath, kind: "codex", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 1, errors }
  }
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    return { source: filePath, kind: "codex", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 0, errors: [`cannot read ${filePath}`] }
  }
  if (stat.size > MAX_TRANSCRIPT_BYTES) {
    return { source: filePath, kind: "codex", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 0, errors: [`${filePath} is larger than 50 MB; split it before importing`] }
  }
  const codex = parseCodexRollout(readFileSync(filePath, "utf8"), Math.round(stat.mtimeMs))
  if (codex.messages.length === 0) {
    return { source: filePath, kind: "codex", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 1, errors: [`no importable messages in ${filePath}`] }
  }
  const parsed: ParsedTranscript = {
    id: codex.id,
    cwd: codex.cwd,
    model: codex.model,
    title: undefined,
    messages: codex.messages.map((message) => transcriptMessage(message)),
  }
  const sessionId = mintId("ses")
  const { importedMessages, importedParts } = await importTranscript(destDbPath, {
    kind: "codex",
    sourcePath: filePath,
    parsed,
    sessionId,
    providerID: "codex",
    fallbackModel: "codex",
    slugPrefix: "codex",
    mode: "code",
    metadata: { codexId: codex.id ?? null },
    stable: false,
    projectId,
  })
  writeLedger(userDataPath, {
    ...ledger,
    codex: { ...ledger.codex, [filePath]: { sessionId, importedAt: Date.now(), messages: importedMessages } },
  })
  return { source: filePath, kind: "codex", importedSessions: 1, importedMessages, importedParts, skippedSessions: 0, errors }
}

export async function importClaudeFile(
  destDbPath: string,
  filePath: string,
  userDataPath: string,
  projectId?: string,
): Promise<ImportReport> {
  const ledger = readLedger(userDataPath)
  if (ledger.claude[filePath] !== undefined) {
    return { source: filePath, kind: "claude", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 1, errors: [] }
  }
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    return { source: filePath, kind: "claude", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 0, errors: [`cannot read ${filePath}`] }
  }
  if (stat.size > MAX_TRANSCRIPT_BYTES) {
    return { source: filePath, kind: "claude", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 0, errors: [`${filePath} is larger than 50 MB; split it before importing`] }
  }
  const parsed = parseClaudeTranscript(readFileSync(filePath, "utf8"), Math.round(stat.mtimeMs))
  if (parsed.messages.length === 0) {
    return { source: filePath, kind: "claude", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 1, errors: [`no importable messages in ${filePath}`] }
  }
  const sessionId = stableId("ses", `claude:${parsed.id ?? filePath}`)
  const { importedMessages, importedParts } = await importTranscript(destDbPath, {
    kind: "claude",
    sourcePath: filePath,
    parsed,
    sessionId,
    providerID: "claude",
    fallbackModel: "claude",
    slugPrefix: "claude",
    mode: "code",
    metadata: { claudeId: parsed.id ?? null },
    stable: true,
    projectId,
  })
  writeLedger(userDataPath, {
    ...ledger,
    claude: { ...ledger.claude, [filePath]: { sessionId, importedAt: Date.now(), messages: importedMessages } },
  })
  return { source: filePath, kind: "claude", importedSessions: 1, importedMessages, importedParts, skippedSessions: 0, errors: [] }
}

export async function importChatGptFile(
  destDbPath: string,
  filePath: string,
  userDataPath: string,
  projectId?: string,
): Promise<ImportReport> {
  const ledger = readLedger(userDataPath)
  if (ledger.chatgpt[filePath] !== undefined) {
    return { source: filePath, kind: "chatgpt", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 1, errors: [] }
  }
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    return { source: filePath, kind: "chatgpt", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 0, errors: [`cannot read ${filePath}`] }
  }
  if (stat.size > 200 * 1024 * 1024) {
    return { source: filePath, kind: "chatgpt", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 0, errors: [`${filePath} is larger than 200 MB`] }
  }
  let value: unknown
  try {
    value = JSON.parse(readFileSync(filePath, "utf8"))
  } catch {
    return { source: filePath, kind: "chatgpt", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 0, errors: [`${filePath} is not a ChatGPT conversations export`] }
  }
  const conversations = parseChatGptConversations(value, Math.round(stat.mtimeMs), dirname(filePath))
  if (conversations.length === 0) {
    return { source: filePath, kind: "chatgpt", importedSessions: 0, importedMessages: 0, importedParts: 0, skippedSessions: 1, errors: [`no importable conversations in ${filePath}`] }
  }
  let importedSessions = 0
  let importedMessages = 0
  let importedParts = 0
  let skippedSessions = 0
  const errors: string[] = []
  for (const [index, conversation] of conversations.entries()) {
    const parsed: ParsedTranscript = {
      id: conversation.id,
      cwd: undefined,
      model: conversation.model,
      title: conversation.title,
      messages: conversation.messages,
    }
    const sessionId = stableId("ses", `chatgpt:${conversation.id ?? `${filePath}:${index}`}`)
    try {
      const result = await importTranscript(destDbPath, {
        kind: "chatgpt",
        sourcePath: filePath,
        parsed,
        sessionId,
        providerID: "chatgpt",
        fallbackModel: "chatgpt",
        slugPrefix: "chatgpt",
        mode: "chat",
        metadata: { chatgptId: conversation.id ?? null },
        stable: true,
        projectId,
      })
      importedSessions += 1
      importedMessages += result.importedMessages
      importedParts += result.importedParts
    } catch (error) {
      skippedSessions += 1
      errors.push(`${conversation.title ?? conversation.id ?? `conversation ${index}`}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (errors.length === 0) {
    writeLedger(userDataPath, {
      ...ledger,
      chatgpt: {
        ...ledger.chatgpt,
        [filePath]: { importedAt: Date.now(), sessions: importedSessions, messages: importedMessages },
      },
    })
  }
  return { source: filePath, kind: "chatgpt", importedSessions, importedMessages, importedParts, skippedSessions, errors }
}
