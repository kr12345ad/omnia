import { createOpencodeClient, type GlobalEvent, type OpencodeClient } from "@opencode-ai/sdk/v2/client"
import type { FilePartInput, Message, Part, Session, SessionStatus, TextPartInput } from "@opencode-ai/sdk/v2/client"

// No cloud default: pairing is LAN or relay-per-QR only, so there is no
// server URL until a pairing supplies one. The loopback placeholder keeps
// request URLs well-formed without ever pointing at a cloud host.
export const MOBILE_SERVER_URL = "http://127.0.0.1"
export const MOBILE_SERVER_ORIGIN = new URL(MOBILE_SERVER_URL).origin

export type MobileClient = OpencodeClient

export type SessionSummary = {
  id: string
  title: string
  directory?: string
  updated: number
}

export type ChatMessage = {
  info: Message
  parts: Part[]
}

/**
 * A file ready to travel in a prompt. `url` is a data URL because the phone
 * cannot share a desktop filesystem path; the server accepts the same
 * `FilePartInput` shape it accepts from the desktop.
 */
export type PromptAttachment = {
  filename: string
  mime: string
  url: string
}

export type ModelChoice = {
  providerID: string
  providerName: string
  modelID: string
  modelName: string
}

export type ModelRef = {
  providerID: string
  modelID: string
}

/**
 * The session-level Auto choice, shared with the desktop. The router picks a
 * concrete model per task; the phone only stores and displays the choice. An
 * empty providerID is what distinguishes it from any catalog model.
 */
export const AUTO_MODEL: ModelRef = { providerID: "", modelID: "auto" }

export function isAutoModel(value: unknown): boolean {
  if (!value || typeof value !== "object") return false
  const candidate = value as Partial<ModelRef>
  return candidate.providerID === "" && candidate.modelID === "auto"
}

export function createMobileClient(fetchImpl: typeof fetch): MobileClient {
  return createOpencodeClient({
    baseUrl: MOBILE_SERVER_URL,
    fetch: fetchImpl,
    throwOnError: true,
  })
}

/**
 * The desktop can expose a synthetic "/" project. It is not a usable session
 * directory and the server rejects it, so every request drops it here instead
 * of relying on each call site to remember the check.
 */
export function usableDirectory(directory?: string): string | undefined {
  const value = directory?.trim()
  if (!value) return
  if (/^\/+$/.test(value)) return
  return value
}

export function orderSessions(sessions: SessionSummary[]): SessionSummary[] {
  return [...sessions].sort((a, b) => b.updated - a.updated)
}

export function mergeSessions(incoming: SessionSummary[], current?: SessionSummary): SessionSummary[] {
  const byID = new Map(incoming.map((session) => [session.id, session]))
  // Keep the selected session visible when a refresh races the desktop's list.
  if (current && !byID.has(current.id)) byID.set(current.id, current)
  return orderSessions([...byID.values()])
}

export function upsertSession(sessions: SessionSummary[], session: SessionSummary): SessionSummary[] {
  // Appending and deduplicating makes session.created followed by
  // session.updated replace the row instead of adding a second one.
  return mergeSessions([...sessions, session])
}

export function resolveModel(models: ModelChoice[], saved?: ModelRef): ModelRef | undefined {
  // Auto names no catalog model, so a saved Auto choice is kept as-is instead
  // of falling back to the first desktop model.
  if (saved && isAutoModel(saved)) return { ...AUTO_MODEL }
  if (models.length === 0) return
  const match = saved && models.find((model) => model.providerID === saved.providerID && model.modelID === saved.modelID)
  const choice = match ?? models[0]
  if (!choice) return
  return { providerID: choice.providerID, modelID: choice.modelID }
}

export async function listProjects(client: MobileClient): Promise<string[]> {
  const result = await client.project.list()
  const projects = result.data ?? []
  return projects
    .map((project) => usableDirectory(project.worktree))
    .filter((worktree): worktree is string => worktree !== undefined)
}

export async function listSessions(client: MobileClient, directory?: string): Promise<SessionSummary[]> {
  const usable = usableDirectory(directory)
  const result = await client.session.list(usable ? { directory: usable } : undefined)
  return orderSessions(
    (result.data ?? []).map((session: Session) => ({
      id: session.id,
      title: session.title || "Untitled session",
      directory: session.directory,
      updated: session.time?.updated ?? session.time?.created ?? 0,
    })),
  )
}

export async function listSessionStatus(client: MobileClient): Promise<Record<string, SessionStatus>> {
  const result = await client.session.status()
  return result.data ?? {}
}

export async function createSession(
  client: MobileClient,
  directory?: string,
  title = "New session",
): Promise<SessionSummary> {
  const usable = usableDirectory(directory)
  const result = await client.session.create({ ...(usable ? { directory: usable } : {}), title })
  const session = result.data
  if (!session) throw new Error("The desktop did not return a session.")
  return {
    id: session.id,
    title: session.title || title,
    directory: session.directory,
    updated: session.time?.updated ?? session.time?.created ?? Date.now(),
  }
}

export async function listMessages(
  client: MobileClient,
  sessionID: string,
  directory?: string,
): Promise<ChatMessage[]> {
  const usable = usableDirectory(directory)
  const result = await client.session.messages({
    sessionID,
    ...(usable ? { directory: usable } : {}),
  })
  return (result.data ?? []).map((message) => ({ info: message.info, parts: message.parts }))
}

export function promptParts(input: {
  text: string
  attachments?: PromptAttachment[]
}): Array<TextPartInput | FilePartInput> {
  const parts: Array<TextPartInput | FilePartInput> = []
  if (input.text.trim()) parts.push({ type: "text", text: input.text })
  for (const attachment of input.attachments ?? []) {
    parts.push({
      type: "file",
      mime: attachment.mime,
      filename: attachment.filename,
      url: attachment.url,
    })
  }
  return parts
}

export async function sendPrompt(
  client: MobileClient,
  input: {
    sessionID: string
    directory?: string
    text: string
    model?: ModelRef
    attachments?: PromptAttachment[]
  },
): Promise<void> {
  const usable = usableDirectory(input.directory)
  await client.session.prompt({
    sessionID: input.sessionID,
    ...(usable ? { directory: usable } : {}),
    ...(input.model ? { model: input.model } : {}),
    parts: promptParts({ text: input.text, attachments: input.attachments }),
  })
}

export async function abortSession(client: MobileClient, sessionID: string, directory?: string): Promise<void> {
  const usable = usableDirectory(directory)
  await client.session.abort({
    sessionID,
    ...(usable ? { directory: usable } : {}),
  })
}

export async function subscribe(
  client: MobileClient,
  signal: AbortSignal,
  onEvent: (event: GlobalEvent) => void,
): Promise<void> {
  // The generated SSE client retries forever on its own. Limit it to one
  // attempt so the caller owns backoff and can stop on 401/403 instead of
  // silently hammering the desktop.
  let failure: unknown
  const result = await client.global.event({
    signal,
    sseMaxRetryAttempts: 1,
    onSseError: (error) => {
      failure = error
    },
  })
  for await (const event of result.stream) onEvent(event)
  if (failure !== undefined && !signal.aborted) throw failure
}

export async function listModels(client: MobileClient): Promise<ModelChoice[]> {
  const result = await client.config.providers()
  const providers = result.data?.providers ?? []
  return providers.flatMap((provider) =>
    Object.values(provider.models ?? {}).map((model) => ({
      providerID: provider.id,
      providerName: provider.name,
      modelID: model.id,
      modelName: model.name,
    })),
  )
}

export function partSessionID(part: Part): string | undefined {
  return "sessionID" in part ? part.sessionID : undefined
}

export function messageSessionID(message: Message): string {
  return message.sessionID
}
