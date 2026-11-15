import type { Message, Part, PermissionRequest, ToolPart } from "@opencode-ai/sdk/v2"
import { parseComputerUseOutcome, type ComputerUseOutcomeStatus } from "@/computer-use"

export type ReceiptToolKind = "shell" | "edit" | "browser" | "computer" | "other"

export type ReceiptPermissionDecision = {
  requestID: string
  sessionID: string
  directory?: string
  messageID?: string
  reply: "once" | "always" | "reject" | "pending"
  detail: string
  time: number
  /** Present when the decision came from a server receipt that recorded a lease. */
  leaseId?: string
  origin?: string
}

export type SessionReceiptTool = {
  tool: string
  kind: ReceiptToolKind
  status: "pending" | "running" | "completed" | "error"
  detail: string
}

export type SessionReceiptData = {
  sessionID: string
  messageID: string
  intent: string
  files: string[]
  tools: SessionReceiptTool[]
  /** `edit` also counts shell calls that reported files they changed. */
  counts: Record<ReceiptToolKind, number>
  decisions: ReceiptPermissionDecision[]
  models: string[]
  tokens: {
    total: number
    input: number
    output: number
    reasoning: number
    cacheRead: number
    cacheWrite: number
  }
  cost: number
  startedAt?: number
  endedAt?: number
  durationMs?: number
  verification: "verified" | "failed" | "unverified"
  verificationNote?: string
}

const SHELL_TOOLS = new Set(["bash", "shell", "sh", "run_command", "terminal", "command", "exec", "cmd"])
const EDIT_TOOLS = new Set([
  "edit",
  "write",
  "apply_patch",
  "patch",
  "multiedit",
  "multi_edit",
  "create",
  "delete",
  "move",
  "rename",
])
const BROWSER_PREFIXES = ["browser"]
const COMPUTER_PREFIXES = ["computer", "cua"]
const COMPUTER_TOOLS = new Set([
  "act",
  "apps",
  "click",
  "double_click",
  "drag",
  "find",
  "focus_window",
  "key",
  "observe",
  "read_value",
  "resize",
  "right_click",
  "screenshot",
  "scroll",
  "snapshot",
  "switch",
  "type",
  "visual",
  "wait",
])
const RECEIPT_FILE_KEYS = [
  "files",
  "changedFiles",
  "fileChanges",
  "filediff",
  "fileDiff",
  "filePaths",
  "file_paths",
] as const
const EDIT_METADATA_FILE_KEYS = ["filepath", "filePath", "file_path", "path"] as const
const FILE_PATH_VALUE_KEYS = ["file", "filePath", "file_path", "path", "relativePath", "movePath"] as const

export function classifyReceiptTool(tool: string): ReceiptToolKind {
  if (SHELL_TOOLS.has(tool)) return "shell"
  if (EDIT_TOOLS.has(tool)) return "edit"
  if (BROWSER_PREFIXES.some((prefix) => tool.startsWith(prefix))) return "browser"
  if (COMPUTER_PREFIXES.some((prefix) => tool.startsWith(prefix))) return "computer"
  if (COMPUTER_TOOLS.has(tool)) return "computer"
  return "other"
}

export function buildSessionReceipt(input: {
  sessionID: string
  messageID: string
  messages: readonly Message[]
  parts: Record<string, readonly Part[] | undefined>
  decisions?: readonly ReceiptPermissionDecision[]
  pendingPermissions?: readonly PermissionRequest[]
}): SessionReceiptData {
  const message = input.messages.find(
    (item): item is Extract<Message, { role: "user" }> => item.id === input.messageID && item.role === "user",
  )
  const assistants = input.messages.filter(
    (item): item is Extract<Message, { role: "assistant" }> =>
      item.role === "assistant" && item.parentID === input.messageID,
  )
  const assistantIDs = new Set(assistants.map((item) => item.id))
  const toolParts = assistants.flatMap((item) => (input.parts[item.id] ?? []).filter(isToolPart))

  const counts: Record<ReceiptToolKind, number> = { shell: 0, edit: 0, browser: 0, computer: 0, other: 0 }
  const tools = toolParts.map((part) => {
    const kind = classifyReceiptTool(part.tool)
    counts[kind] += 1
    // A shell command that reports files it changed is a file edit even though
    // the call itself remains a shell tool call. Action totals use the tool
    // part count, so this does not double count the call.
    if (kind === "shell" && toolPartFiles(part).length > 0) counts.edit += 1
    return {
      tool: part.tool,
      kind,
      status: part.state.status,
      detail: toolDetail(part),
    } satisfies SessionReceiptTool
  })

  const files = collectReceiptFiles({ message, assistants, parts: input.parts })
  const intent = userText(message, input.parts[message?.id ?? ""] ?? []) || message?.summary?.title || ""
  const models = [
    ...new Set(assistants.flatMap((item) => (item.modelID ? [`${item.providerID}/${item.modelID}`] : []))),
  ]
  const tokens = assistants.reduce(
    (total, item) => ({
      total: total.total + (item.tokens.total ?? item.tokens.input + item.tokens.output + item.tokens.reasoning),
      input: total.input + item.tokens.input,
      output: total.output + item.tokens.output,
      reasoning: total.reasoning + item.tokens.reasoning,
      cacheRead: total.cacheRead + item.tokens.cache.read,
      cacheWrite: total.cacheWrite + item.tokens.cache.write,
    }),
    { total: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  )
  const cost = assistants.reduce((total, item) => total + (Number.isFinite(item.cost) ? item.cost : 0), 0)
  const startedAt = message?.time.created
  const endedAt = latestCompletion(assistants)
  const verification = verificationOf(toolParts)
  const decisions = [
    ...(input.decisions ?? []).filter(
      (decision) =>
        decision.sessionID === input.sessionID && !!decision.messageID && assistantIDs.has(decision.messageID),
    ),
    ...(input.pendingPermissions ?? [])
      .filter((request) => !!request.tool?.messageID && assistantIDs.has(request.tool.messageID))
      .map((request) => ({
        requestID: request.id,
        sessionID: request.sessionID,
        messageID: request.tool?.messageID,
        reply: "pending" as const,
        detail: [request.permission, ...(request.patterns ?? [])].filter(Boolean).join(" · "),
        time: Date.now(),
      })),
  ].sort((a, b) => a.time - b.time)

  return {
    sessionID: input.sessionID,
    messageID: input.messageID,
    intent,
    files,
    tools,
    counts,
    decisions,
    models,
    tokens,
    cost,
    startedAt,
    endedAt,
    durationMs:
      startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt ? endedAt - startedAt : undefined,
    verification: verification.status,
    verificationNote: verification.note,
  }
}

export function toolDetail(part: ToolPart) {
  const values = [
    inputValue(part, "command"),
    inputValue(part, "filePath"),
    inputValue(part, "path"),
    inputValue(part, "pattern"),
    inputValue(part, "url"),
    inputValue(part, "app"),
    inputValue(part, "application"),
    inputValue(part, "window"),
    inputValue(part, "windowTitle"),
    inputValue(part, "selector"),
    inputValue(part, "action"),
    inputValue(part, "targetName"),
    inputValue(part, "query"),
    inputValue(part, "text"),
    part.state.status === "completed" ? part.state.title : undefined,
    part.state.status === "error" ? part.state.error : undefined,
  ]
  return (
    values.find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim() ?? part.tool
  )
}

export function compact(value: string, max = 160) {
  const text = value.replace(/\s+/g, " ").trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function isToolPart(part: Part): part is ToolPart {
  return part.type === "tool"
}

function inputValue(part: ToolPart, key: string) {
  const value = part.state.input[key]
  return typeof value === "string" ? value : undefined
}

/**
 * Collects every path this turn changed. The message diff summary is the
 * primary source, but v2 sessions do not project it, so tool part metadata is
 * used as well. Shell tools are included because a shell command is a file
 * edit when it reports the files it changed.
 */
export function collectReceiptFiles(input: {
  message: Extract<Message, { role: "user" }> | undefined
  assistants: readonly Extract<Message, { role: "assistant" }>[]
  parts: Record<string, readonly Part[] | undefined>
}) {
  const files: string[] = []
  const seen = new Set<string>()
  const root = input.assistants.find((assistant) => assistant.path?.root)?.path.root
  const add = (file: string, base = root) => {
    const value = receiptFilePath(file, base)
    if (!value || seen.has(value)) return
    seen.add(value)
    files.push(value)
  }

  for (const diff of input.message?.summary?.diffs ?? []) {
    if (typeof diff.file === "string") add(diff.file, root)
  }

  for (const assistant of input.assistants) {
    for (const part of input.parts[assistant.id] ?? []) {
      if (part.type === "patch") {
        for (const file of part.files) add(file, assistant.path?.root)
        continue
      }
      if (part.type !== "tool") continue
      for (const file of toolPartFiles(part)) add(file, assistant.path?.root)
    }
  }

  return files
}

function toolPartFiles(part: ToolPart) {
  const kind = classifyReceiptTool(part.tool)
  if (kind !== "shell" && kind !== "edit") return []
  const metadata = part.state.status === "pending" ? part.metadata : (part.state.metadata ?? part.metadata)
  if (!isRecord(metadata)) return []
  const files = RECEIPT_FILE_KEYS.flatMap((key) => readFileValue(metadata[key]))
  if (kind === "edit") files.push(...EDIT_METADATA_FILE_KEYS.flatMap((key) => readFileValue(metadata[key])))
  return [...new Set(files)]
}

function readFileValue(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : []
  if (Array.isArray(value)) return value.flatMap(readFileValue)
  if (!isRecord(value)) return []
  return FILE_PATH_VALUE_KEYS.flatMap((key) => {
    const file = value[key]
    return typeof file === "string" && file.trim() ? [file.trim()] : []
  })
}

function receiptFilePath(file: string, root: string | undefined): string | undefined {
  const unquoted = file.startsWith('"') && file.endsWith('"') ? file.slice(1, -1) : file
  const value = unquoted.replaceAll("\\", "/")
  if (!value) return undefined
  const base = root?.replaceAll("\\", "/").replace(/\/+$/, "")
  if (!base) return value.startsWith("./") ? value.slice(2) : value
  if (value === base) return undefined
  if (value.startsWith(`${base}/`)) return value.slice(base.length + 1)
  return value.startsWith("./") ? value.slice(2) : value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function userText(message: Extract<Message, { role: "user" }> | undefined, parts: readonly Part[]) {
  if (!message) return ""
  return parts
    .filter((part) => part.type === "text" && !part.synthetic && !part.ignored)
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim()
}

function latestCompletion(assistants: readonly Extract<Message, { role: "assistant" }>[]) {
  return assistants.reduce<number | undefined>((max, item) => {
    if (typeof item.time.completed !== "number") return max
    return max === undefined ? item.time.completed : Math.max(max, item.time.completed)
  }, undefined)
}

function verificationOf(parts: readonly ToolPart[]): {
  status: SessionReceiptData["verification"]
  note?: string
} {
  const outcomes = parts.flatMap((part) => {
    const metadata = ("metadata" in part.state ? part.state.metadata : undefined) ?? part.metadata
    const kind = classifyReceiptTool(part.tool)
    if (kind !== "computer" && kind !== "browser" && !verificationMetadata(metadata)) return []
    const parsed = parseComputerUseOutcome({
      metadata,
      output: part.state.status === "completed" ? part.state.output : undefined,
    })
    return [
      {
        status: verificationStatus(metadata) ?? parsed?.status ?? ("unverified" as const),
        action: parsed?.action,
        reason: parsed?.reason,
      },
    ]
  })
  if (outcomes.length === 0) {
    return { status: "unverified" }
  }
  const failed = outcomes.find((outcome) => outcome.status === "failed" || outcome.status === "not_verified")
  if (failed) {
    return {
      status: "failed",
      note: [failed.action, failed.reason].filter(Boolean).join(" · ") || undefined,
    }
  }
  if (outcomes.every((outcome) => outcome.status === "verified")) return { status: "verified" }
  const unverified = outcomes.find((outcome) => outcome.status === "unverified")
  return {
    status: "unverified",
    note: [unverified?.action, unverified?.reason].filter(Boolean).join(" · ") || undefined,
  }
}

function verificationMetadata(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false
  return "verification" in metadata || "verified" in metadata
}

function verificationStatus(metadata: unknown): ComputerUseOutcomeStatus | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return
  const raw = metadata as Record<string, unknown>
  const value = raw.verification
  if (typeof value === "string") return normalizedStatus(value)
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    if (record.verified === true || record.passed === true || record.ok === true) return "verified"
    if (typeof record.status === "string") return normalizedStatus(record.status)
    if (record.verified === false) return "unverified"
  }
  if (raw.verified === true) return "verified"
  if (raw.success === false) return "failed"
}

function normalizedStatus(value: string): ComputerUseOutcomeStatus {
  if (value === "verified" || value === "passed") return "verified"
  if (value === "failed" || value === "not_verified") return "failed"
  return "unverified"
}

/**
 * A retried turn stages the same prompt again, which leaves two adjacent user
 * messages with identical text. Keep the later one so the receipts dialog
 * shows one receipt per intent while preserving genuine repeated prompts that
 * are separated by another turn.
 */
export function dedupeReceiptTurns<T extends { text: string }>(turns: readonly T[]): T[] {
  const out: T[] = []
  for (const turn of turns) {
    const normalized = turn.text.trim().replace(/\s+/g, " ").toLowerCase()
    const previous = out.at(-1)
    if (
      normalized.length > 0 &&
      previous !== undefined &&
      previous.text.trim().replace(/\s+/g, " ").toLowerCase() === normalized
    ) {
      out[out.length - 1] = turn
      continue
    }
    out.push(turn)
  }
  return out
}

export function statusCopy(status: ComputerUseOutcomeStatus) {
  if (status === "verified") return "verified" as const
  if (status === "failed" || status === "not_verified") return "failed" as const
  return "unverified" as const
}
