import { createStore } from "solid-js/store"
import type { GlobalEvent, Message, Part, Session } from "@opencode-ai/sdk/v2/client"
import { ensureLocalNetwork } from "./capacitor"
import {
  AUTO_MODEL,
  MOBILE_SERVER_ORIGIN,
  abortSession,
  createMobileClient,
  createSession,
  listMessages,
  listModels,
  listProjects,
  listSessionStatus,
  listSessions,
  mergeSessions,
  isAutoModel,
  resolveModel,
  sendPrompt,
  usableDirectory,
  subscribe,
  upsertSession,
  type ChatMessage,
  type MobileClient,
  type ModelChoice,
  type ModelRef,
  type PromptAttachment,
  type SessionSummary,
} from "./api"
import { friendlyError, isAuthError, isPermanentPairingError } from "./errors"
import { connectClaimPairingWithCredential, connectStoredClaim } from "./remote-claim"
import {
  findStoredClaim,
  findStoredComputerById,
  listComputers,
  readStoredComputers,
  removeStoredComputer,
  saveClaimComputer,
  savePairingComputer,
  touchStoredComputer,
} from "./stored-computers"
import { WebRtcTransport, parsePairingPayload, type Pairing, type WebRtcState } from "./transport"

const PAIRING_KEY = "omnia.mobile.pairing"
const THEME_KEY = "omnia.mobile.theme"
const MODEL_KEY = "omnia.mobile.model"
const EVENT_RETRY_MIN_MS = 500
const EVENT_RETRY_MAX_MS = 15_000
const RECONNECT_MIN_MS = 1_000
const RECONNECT_MAX_MS = 15_000

// The phone link rejects request bodies over 16 MB. A data URL costs a third
// more than the file it carries, so leave headroom for the prompt text and JSON
// envelope instead of letting the transport fail after the upload starts.
const ATTACHMENT_LIMIT_BYTES = 8 * 1024 * 1024
const ATTACHMENT_TOTAL_LIMIT_BYTES = 10 * 1024 * 1024

export function attachmentSizeError(files: { name: string; size: number }[]): string | undefined {
  const oversized = files.find((file) => file.size > ATTACHMENT_LIMIT_BYTES)
  if (oversized) return `${oversized.name || "That file"} is too large. Attach files up to 8 MB.`
  const total = files.reduce((sum, file) => sum + file.size, 0)
  if (total > ATTACHMENT_TOTAL_LIMIT_BYTES) return "Those attachments are too large. Keep the total under 10 MB."
  return
}

export type MobileTheme = "system" | "light" | "dark"
export type MobileStatus = "setup" | "connecting" | "ready" | "error"
export type MobileTransportState = WebRtcState | "idle"
export type MobileConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "failed" | "auth"

export type MobileStore = {
  status: MobileStatus
  error?: string
  lastError?: string
  pairing?: Pairing
  connectionState: MobileConnectionState
  clientReady: boolean
  transportState: MobileTransportState
  directory?: string
  sessions: SessionSummary[]
  sessionID?: string
  messages: ChatMessage[]
  models: ModelChoice[]
  model?: ModelRef
  loadingModels: boolean
  modelsLoaded: boolean
  modelsError?: string
  sending: boolean
  streaming: boolean
  streamingSession?: string
  loadingSessions: boolean
  loadingMessages: boolean
  theme: MobileTheme
}

export function readStoredPairing(): Pairing | undefined {
  try {
    const raw = localStorage.getItem(PAIRING_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as { kind?: unknown; url?: unknown; token?: unknown; link?: unknown }
    if (typeof parsed.link === "string") return parsePairingPayload(parsed.link)
    if (typeof parsed.url !== "string" || typeof parsed.token !== "string") return
    return { kind: "lan", url: parsed.url, token: parsed.token }
  } catch {
    return
  }
}

export function readStoredTheme(): MobileTheme {
  const raw = localStorage.getItem(THEME_KEY)
  return raw === "light" || raw === "dark" ? raw : "system"
}

function mostRecentStoredPairing(): Pairing | undefined {
  try {
    const computers = readStoredComputers()
    if (computers.length === 0) return
    const link = computers[0]!.link
    const pairing = parsePairingPayload(link)
    if (!pairing) {
      removeStoredComputer(computers[0]!.id)
      return
    }
    return pairing
  } catch {
    return
  }
}

export function applyTheme(theme: MobileTheme) {
  if (theme === "system") delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
  const dark =
    theme === "dark" ||
    (theme === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true)
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#212121" : "#ffffff")
}

export function isSessionStreaming(
  currentSessionID: string | undefined,
  busySessions: ReadonlySet<string>,
): boolean {
  return currentSessionID !== undefined && busySessions.has(currentSessionID)
}

export function createMobileApp() {
  const storedPairing = readStoredPairing()
  const storedComputers = readStoredComputers()
  const fallbackPairing =
    storedPairing ?? (storedComputers.length > 0 ? parsePairingPayload(storedComputers[0]!.link) : undefined)
  const initialPairing = storedPairing ?? fallbackPairing
  const [store, setStore] = createStore<MobileStore>({
    status: initialPairing ? "connecting" : "setup",
    pairing: initialPairing,
    connectionState: initialPairing ? "connecting" : "idle",
    clientReady: false,
    transportState: initialPairing ? "connecting" : "idle",
    sessions: [],
    messages: [],
    models: [],
    loadingModels: false,
    modelsLoaded: false,
    sending: false,
    streaming: false,
    loadingSessions: false,
    loadingMessages: false,
    theme: readStoredTheme(),
  })

  const busySessions = new Set<string>()
  let transport: WebRtcTransport | undefined
  let client: MobileClient | undefined
  let eventAbort: AbortController | undefined
  let connection = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let reconnectDelay = RECONNECT_MIN_MS
  let messageRequest = 0
  let sendingCount = 0

  applyTheme(store.theme)

  const syncStreaming = () => {
    const active = isSessionStreaming(store.sessionID, busySessions)
    setStore("streaming", active)
    setStore("streamingSession", active ? store.sessionID : undefined)
  }

  const setLastError = (error: unknown) => {
    const message = friendlyError(error)
    setStore("lastError", message)
    return message
  }

  const reportError = (error: unknown) => {
    const message = setLastError(error)
    setStore("error", message)
    return message
  }

  const reportUnavailable = () => {
    if (store.connectionState === "auth") {
      return reportError(new Error("The desktop rejected the connection. Pair the phone again."))
    }
    if (!store.pairing) return reportError(new Error("This phone is not paired with a desktop."))
    if (store.connectionState === "connecting" || store.connectionState === "reconnecting") {
      return reportError(new Error("Still connecting to your desktop."))
    }
    return reportError(new Error("Could not reach your desktop."))
  }

  const setTheme = (theme: MobileTheme) => {
    localStorage.setItem(THEME_KEY, theme)
    setStore("theme", theme)
    applyTheme(theme)
  }

  const savePairing = (pairing: Pairing | undefined) => {
    if (pairing) localStorage.setItem(PAIRING_KEY, JSON.stringify(pairing))
    else localStorage.removeItem(PAIRING_KEY)
  }

  const setModel = (model: ModelRef | undefined) => {
    // Auto is the one ref allowed an empty provider: it names no catalog
    // model. Anything else still needs both halves to be stored.
    const value =
      model && (isAutoModel(model) || (model.providerID.trim() && model.modelID.trim()))
        ? { providerID: model.providerID, modelID: model.modelID }
        : undefined
    if (value) localStorage.setItem(MODEL_KEY, JSON.stringify(value))
    else localStorage.removeItem(MODEL_KEY)
    setStore("model", value)
  }

  const toSummary = (session: Session): SessionSummary => ({
    id: session.id,
    title: session.title || "Untitled session",
    directory: session.directory,
    updated: session.time?.updated ?? session.time?.created ?? 0,
  })

  const applySessionEvent = (session: Session) => {
    setStore("sessions", (sessions) => upsertSession(sessions, toSummary(session)))
  }

  const upsertMessage = (info: Message) => {
    if (!store.sessionID || info.sessionID !== store.sessionID) return
    const index = store.messages.findIndex((message) => message.info.id === info.id)
    if (index >= 0) {
      setStore("messages", index, "info", info)
      return
    }
    // Drop the optimistic user row once the server confirms the real one.
    const withoutLocal =
      info.role === "user"
        ? store.messages.filter((message) => !message.info.id.startsWith("local-"))
        : store.messages
    setStore("messages", [...withoutLocal, { info, parts: [] }])
  }

  const upsertPart = (part: Part) => {
    if (!store.sessionID || part.sessionID !== store.sessionID) return
    const index = store.messages.findIndex((message) => message.info.id === part.messageID)
    if (index < 0) return
    const partIndex = store.messages[index].parts.findIndex((entry) => entry.id === part.id)
    if (partIndex >= 0) {
      setStore("messages", index, "parts", partIndex, part)
      return
    }
    setStore("messages", index, "parts", (parts) => [...parts, part])
  }

  const removePart = (messageID: string, partID: string) => {
    const index = store.messages.findIndex((message) => message.info.id === messageID)
    if (index < 0) return
    setStore(
      "messages",
      index,
      "parts",
      store.messages[index].parts.filter((part) => part.id !== partID),
    )
  }

  const onEvent = (event: GlobalEvent) => {
    const payload = event.payload
    switch (payload.type) {
      case "message.updated":
        upsertMessage(payload.properties.info)
        return
      case "message.part.updated":
        upsertPart(payload.properties.part)
        return
      case "message.part.removed":
        if (store.sessionID === payload.properties.sessionID) {
          removePart(payload.properties.messageID, payload.properties.partID)
        }
        return
      case "session.created":
      case "session.updated":
        applySessionEvent(payload.properties.info)
        return
      case "session.deleted": {
        const sessionID = payload.properties.info.id
        busySessions.delete(sessionID)
        setStore("sessions", (sessions) => sessions.filter((session) => session.id !== sessionID))
        if (store.sessionID === sessionID) {
          messageRequest += 1
          setStore("sessionID", undefined)
          setStore("messages", [])
          setStore("loadingMessages", false)
        }
        syncStreaming()
        return
      }
      case "session.status": {
        const sessionID = payload.properties.sessionID
        if (payload.properties.status.type === "idle") busySessions.delete(sessionID)
        else busySessions.add(sessionID)
        syncStreaming()
        return
      }
      case "session.idle":
        busySessions.delete(payload.properties.sessionID)
        syncStreaming()
        return
      case "session.error": {
        const sessionID = payload.properties.sessionID
        if (sessionID === undefined) return
        busySessions.delete(sessionID)
        syncStreaming()
        if (sessionID === store.sessionID) {
          reportError(new Error("The desktop reported an error for this session."))
        }
        return
      }
      default:
        return
    }
  }

  const refreshSessions = async () => {
    if (!client) {
      reportUnavailable()
      return
    }
    setStore("loadingSessions", true)
    try {
      const sessions = await listSessions(client)
      const current = store.sessions.find((session) => session.id === store.sessionID)
      setStore("sessions", mergeSessions(sessions, current))
      if (store.status === "ready") setStore("error", undefined)
    } catch (error) {
      reportError(error)
    } finally {
      setStore("loadingSessions", false)
    }
  }

  const refreshMessages = async () => {
    const sessionID = store.sessionID
    if (!client || !sessionID) return
    const request = ++messageRequest
    const session = store.sessions.find((entry) => entry.id === sessionID)
    try {
      const messages = await listMessages(client, sessionID, session?.directory ?? store.directory)
      if (request !== messageRequest || store.sessionID !== sessionID) return
      setStore("messages", messages)
    } catch (error) {
      if (request !== messageRequest || store.sessionID !== sessionID) return
      reportError(error)
    }
  }

  const refreshModels = async () => {
    if (!client) return
    setStore("loadingModels", true)
    setStore("modelsError", undefined)
    try {
      const models = await listModels(client)
      setStore("models", models)
      setStore("modelsLoaded", true)
      setModel(resolveModel(models, readStoredModel()))
    } catch (error) {
      setStore("modelsLoaded", false)
      setStore("modelsError", setLastError(error))
    } finally {
      setStore("loadingModels", false)
    }
  }

  const refreshProjects = async () => {
    if (!client) return
    try {
      const projects = await listProjects(client)
      const current = usableDirectory(store.directory)
      const directory = current && projects.includes(current) ? current : projects[0]
      setStore("directory", usableDirectory(directory))
    } catch (error) {
      setLastError(error)
    }
  }

  const refreshSessionStatus = async () => {
    if (!client) return
    try {
      const statuses = await listSessionStatus(client)
      busySessions.clear()
      for (const [sessionID, status] of Object.entries(statuses)) {
        if (status.type !== "idle") busySessions.add(sessionID)
      }
      syncStreaming()
    } catch (error) {
      setLastError(error)
    }
  }

  const stopEvents = () => {
    const abort = eventAbort
    abort?.abort()
    eventAbort = undefined
  }

  const clearReconnect = () => {
    if (reconnectTimer !== undefined) clearTimeout(reconnectTimer)
    reconnectTimer = undefined
  }

  const scheduleReconnect = (pairing: Pairing, generation: number) => {
    clearReconnect()
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      if (generation !== connection) return
      void attempt(pairing, { retry: true, reconnecting: true }).catch(() => undefined)
    }, reconnectDelay)
    reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS)
  }

  const startEvents = () => {
    if (!client) return
    stopEvents()
    const abort = new AbortController()
    eventAbort = abort
    let retryDelay = EVENT_RETRY_MIN_MS
    const run = (async () => {
      while (!abort.signal.aborted) {
        let failure: unknown
        try {
          await subscribe(
            client!,
            abort.signal,
            (event) => {
              retryDelay = EVENT_RETRY_MIN_MS
              onEvent(event)
            },
          )
        } catch (error) {
          failure = error
        }
        if (abort.signal.aborted) return
        if (isAuthError(failure)) {
          // Stop instead of retrying a rejected credential forever. Keep the
          // pairing so the parent can show a re-pair action.
          connection += 1
          clearReconnect()
          stopEvents()
          transport?.close()
          transport = undefined
          client = undefined
          busySessions.clear()
          sendingCount = 0
          messageRequest += 1
          setStore("loadingMessages", false)
          syncStreaming()
          setStore("sending", false)
          setStore("transportState", "failed")
          setStore("clientReady", false)
          setStore("connectionState", "auth")
          setStore("status", "error")
          reportError(failure)
          return
        }
        if (failure !== undefined) setLastError(failure)
        // Reconnect means the phone may have missed events. Refresh the list
        // and the open conversation before resubscribing.
        void refreshSessions()
        void refreshMessages()
        void refreshSessionStatus()
        await wait(retryDelay, abort.signal)
        retryDelay = Math.min(retryDelay * 2, EVENT_RETRY_MAX_MS)
      }
    })()
    void run
  }

  const attempt = async (pairing: Pairing, options: { retry: boolean; reconnecting: boolean }) => {
    const generation = ++connection
    clearReconnect()
    const previous = transport
    transport = undefined
    client = undefined
    messageRequest += 1
    setStore("loadingMessages", false)
    stopEvents()
    previous?.close()
    busySessions.clear()
    syncStreaming()
    if (!options.reconnecting) {
      reconnectDelay = RECONNECT_MIN_MS
      setStore("error", undefined)
      setStore("lastError", undefined)
    }
    setStore("pairing", pairing)
    setStore("status", "connecting")
    setStore("connectionState", options.reconnecting ? "reconnecting" : "connecting")
    setStore("clientReady", false)
    setStore("transportState", "connecting")
    setStore("modelsLoaded", false)
    // Persist before dialing. A transient failure must not silently lose the
    // pairing, and an app restart should retry the same desktop. An expired
    // relay link stops at the permanent-pairing check below. A production
    // claim code is one-time and is never written to storage; only the
    // durable computer credential (computerId/token/keys under
    // omnia.mobile.computers) is kept, alongside the reusable link row.
    if (pairing.kind !== "claim") savePairing(pairing)
    const storedClaim =
      pairing.kind === "claim" ? findStoredClaim(pairing.relay, pairing.linkId) : undefined
    const allowed = await ensureLocalNetwork().catch(() => true)
    if (generation !== connection) return
    if (!allowed) {
      clearReconnect()
      sendingCount = 0
      setStore("sending", false)
      const message = reportError(
        new Error("Local network access is required to reach your desktop. Allow it in system settings and try again."),
      )
      setStore("status", "error")
      setStore("connectionState", "failed")
      setStore("clientReady", false)
      setStore("transportState", "idle")
      throw new Error(message)
    }
    let established = false
    const onTransportState = (state: WebRtcState) => {
      if (generation !== connection) return
      if (state !== "closed" && state !== "failed") {
        setStore("transportState", state)
        return
      }
      setStore("transportState", state)
      if (!established) return
      // The channel was open and then closed. Keep the pairing and retry
      // in the background so a transient network drop does not fall back
      // to the QR setup screen. A claim with a stored desktop credential
      // reconnects the same way; only a one-time code without a stored
      // credential asks for a fresh code.
      stopEvents()
      client = undefined
      transport = undefined
      busySessions.clear()
      sendingCount = 0
      messageRequest += 1
      setStore("loadingMessages", false)
      syncStreaming()
      setStore("sending", false)
      setStore("clientReady", false)
      if (pairing.kind === "claim" && !findStoredClaim(pairing.relay, pairing.linkId)) {
        clearReconnect()
        setStore("connectionState", "failed")
        setStore("status", "error")
        reportError(new Error("The one-time connection to your desktop closed. Pair again from the desktop."))
        return
      }
      setStore("connectionState", "reconnecting")
      setStore("status", "connecting")
      reportError(new Error("The desktop connection closed."))
      reconnectDelay = RECONNECT_MIN_MS
      scheduleReconnect(pairing, generation)
    }
    try {
      let next: WebRtcTransport
      if (pairing.kind === "claim") {
        if (storedClaim) {
          next = await connectStoredClaim(
            {
              computerId: storedClaim.computerId!,
              token: storedClaim.token!,
              relay: storedClaim.relay!,
              linkId: storedClaim.linkId!,
              privateKeyJwk: storedClaim.privateKeyJwk!,
              ...(storedClaim.publicKeyJwk === undefined ? {} : { publicKeyJwk: storedClaim.publicKeyJwk }),
            },
            MOBILE_SERVER_ORIGIN,
            onTransportState,
          )
        } else {
          const claimed = await connectClaimPairingWithCredential(pairing, MOBILE_SERVER_ORIGIN, onTransportState)
          next = claimed.transport
          // Durable credential only; the one-time code is never stored.
          saveClaimComputer(claimed.credential)
        }
      } else {
        next = await WebRtcTransport.connect(pairing, MOBILE_SERVER_ORIGIN, onTransportState)
      }
      if (generation !== connection) {
        next.close()
        return
      }
      if (next.state === "closed" || next.state === "failed") {
        next.close()
        throw new Error("The desktop connection closed.")
      }
      established = true
      transport = next
      client = createMobileClient(next.fetch)
      clearReconnect()
      reconnectDelay = RECONNECT_MIN_MS
      if (pairing.kind === "claim") {
        const current =
          findStoredClaim(pairing.relay, pairing.linkId) ??
          (storedClaim ? findStoredComputerById(storedClaim.id) : undefined)
        if (current) touchStoredComputer(current.id)
      } else {
        savePairingComputer(pairing)
      }
      setStore({
        status: "ready",
        connectionState: "connected",
        clientReady: true,
        transportState: "connected",
        error: undefined,
        lastError: undefined,
      })
      startEvents()
      await Promise.all([refreshProjects(), refreshSessions(), refreshModels()])
      void refreshSessionStatus()
      if (store.sessionID) void refreshMessages()
    } catch (error) {
      if (generation !== connection) return
      // A stored desktop credential the server rejects is dropped so the
      // phone falls back to setup with a clear one-line error instead of
      // looping on a dead credential.
      if (pairing.kind === "claim" && storedClaim && (isAuthError(error) || isPermanentPairingError(error))) {
        removeStoredComputer(storedClaim.id)
        const message = reportError(error)
        stopEvents()
        client = undefined
        established = false
        transport?.close()
        transport = undefined
        busySessions.clear()
        sendingCount = 0
        messageRequest += 1
        setStore("loadingMessages", false)
        syncStreaming()
        setStore("sending", false)
        setStore("clientReady", false)
        setStore("transportState", "failed")
        clearReconnect()
        setStore("pairing", undefined)
        setStore("status", "setup")
        setStore("connectionState", "failed")
        throw new Error(message)
      }
      const message = reportError(error)
      stopEvents()
      client = undefined
      established = false
      transport?.close()
      transport = undefined
      busySessions.clear()
      sendingCount = 0
      messageRequest += 1
      setStore("loadingMessages", false)
      syncStreaming()
      setStore("sending", false)
      setStore("clientReady", false)
      setStore("transportState", "failed")
      if (isAuthError(error)) {
        clearReconnect()
        setStore("status", "error")
        setStore("connectionState", "auth")
        throw new Error(message)
      }
      if (isPermanentPairingError(error)) {
        clearReconnect()
        setStore("status", "error")
        setStore("connectionState", "failed")
        throw new Error(message)
      }
      if (pairing.kind === "claim") {
        clearReconnect()
        setStore("status", "error")
        setStore("connectionState", "failed")
        throw new Error(message)
      }
      if (options.retry) {
        setStore("status", "connecting")
        setStore("connectionState", options.reconnecting ? "reconnecting" : "connecting")
        scheduleReconnect(pairing, generation)
        throw new Error(message)
      }
      clearReconnect()
      setStore("status", "error")
      setStore("connectionState", "failed")
      throw new Error(message)
    }
  }

  const connect = (pairing: Pairing) =>
    attempt(pairing, { retry: store.pairing !== undefined, reconnecting: false })

  const reconnect = async () => {
    const pairing = store.pairing ?? readStoredPairing() ?? mostRecentStoredPairing()
    if (!pairing) {
      const message = reportError(new Error("This phone is not paired with a desktop."))
      throw new Error(message)
    }
    if (pairing.kind === "claim" && !findStoredClaim(pairing.relay, pairing.linkId)) {
      const message = reportError(new Error("This pairing used a one-time code. Ask the desktop for a new code."))
      setStore("status", "error")
      setStore("connectionState", "failed")
      throw new Error(message)
    }
    setStore("error", undefined)
    reconnectDelay = RECONNECT_MIN_MS
    await attempt(pairing, { retry: true, reconnecting: true })
  }

  const forgetComputer = (id: string) => {
    removeStoredComputer(id)
  }

  const removePairing = () => {
    savePairing(undefined)
    if (store.pairing?.kind === "lan") {
      disconnect()
    }
  }

  const disconnect = () => {
    connection += 1
    clearReconnect()
    reconnectDelay = RECONNECT_MIN_MS
    stopEvents()
    transport?.close()
    transport = undefined
    client = undefined
    busySessions.clear()
    sendingCount = 0
    messageRequest += 1
    savePairing(undefined)
    setModel(undefined)
    setStore({
      status: "setup",
      error: undefined,
      lastError: undefined,
      pairing: undefined,
      connectionState: "idle",
      clientReady: false,
      transportState: "idle",
      directory: undefined,
      sessions: [],
      sessionID: undefined,
      messages: [],
      models: [],
      model: undefined,
      loadingModels: false,
      modelsLoaded: false,
      modelsError: undefined,
      sending: false,
      streaming: false,
      streamingSession: undefined,
      loadingSessions: false,
      loadingMessages: false,
    })
  }

  const selectSession = async (sessionID: string) => {
    if (!client) {
      reportUnavailable()
      return
    }
    const request = ++messageRequest
    setStore("sessionID", sessionID)
    setStore("messages", [])
    setStore("loadingMessages", true)
    setStore("error", undefined)
    syncStreaming()
    try {
      const session = store.sessions.find((entry) => entry.id === sessionID)
      const messages = await listMessages(client, sessionID, session?.directory ?? store.directory)
      if (request !== messageRequest || store.sessionID !== sessionID) return
      setStore("messages", messages)
    } catch (error) {
      if (request !== messageRequest || store.sessionID !== sessionID) return
      reportError(error)
    } finally {
      if (request === messageRequest && store.sessionID === sessionID) setStore("loadingMessages", false)
    }
  }

  const newSession = async (title = "New session") => {
    if (!client) {
      const message = reportUnavailable()
      throw new Error(message)
    }
    try {
      const session = await createSession(client, usableDirectory(store.directory), title)
      setStore("sessions", (sessions) => upsertSession(sessions, session))
      await selectSession(session.id)
      return session
    } catch (error) {
      const message = reportError(error)
      throw new Error(message)
    }
  }

  const send = async (text: string, files: File[] = []) => {
    const value = text.trim()
    if (!value && files.length === 0) return
    if (!client) {
      reportUnavailable()
      return
    }
    if (!store.sessionID) return
    const sizeError = attachmentSizeError(files)
    if (sizeError) throw new Error(sizeError)
    const sessionID = store.sessionID
    const session = store.sessions.find((entry) => entry.id === sessionID)
    const directory = usableDirectory(session?.directory ?? store.directory)
    // Only send a model that listModels confirmed for this connection. Before
    // that, let the desktop use its own default instead of a stale saved ID.
    const model = store.modelsLoaded ? store.model : undefined
    const localID = `local-${Date.now()}`
    const attachments: PromptAttachment[] = await Promise.all(files.map(readAttachment))
    if (store.sessionID !== sessionID) return
    const parts: ChatMessage["parts"] = []
    if (value) {
      parts.push({
        id: `${localID}-text`,
        sessionID,
        messageID: localID,
        type: "text",
        text: value,
      })
    }
    for (const [index, attachment] of attachments.entries()) {
      parts.push({
        id: `${localID}-file-${index}`,
        sessionID,
        messageID: localID,
        type: "file",
        mime: attachment.mime,
        filename: attachment.filename,
        url: attachment.url,
      })
    }
    const optimistic: ChatMessage = {
      info: {
        id: localID,
        sessionID,
        role: "user",
        time: { created: Date.now() },
        agent: "",
        model: model ?? { providerID: "", modelID: "" },
      },
      parts,
    }
    setStore("messages", (messages) => [...messages, optimistic])
    busySessions.add(sessionID)
    syncStreaming()
    sendingCount += 1
    setStore("sending", true)
    setStore("error", undefined)
    try {
      await sendPrompt(client, {
        sessionID,
        ...(directory ? { directory } : {}),
        text: value,
        ...(model ? { model } : {}),
        attachments,
      })
    } catch (error) {
      setStore("messages", (messages) => messages.filter((message) => message.info.id !== localID))
      reportError(error)
    } finally {
      busySessions.delete(sessionID)
      if (store.streamingSession === sessionID) {
        setStore("streamingSession", undefined)
        setStore("streaming", false)
      } else {
        syncStreaming()
      }
      sendingCount = Math.max(0, sendingCount - 1)
      if (sendingCount === 0) setStore("sending", false)
    }
  }

  const abort = async () => {
    const sessionID = store.sessionID
    if (!client) {
      reportUnavailable()
      return
    }
    if (!sessionID) return
    const session = store.sessions.find((entry) => entry.id === sessionID)
    const directory = usableDirectory(session?.directory ?? store.directory)
    try {
      await abortSession(client, sessionID, directory)
    } catch (error) {
      reportError(error)
    } finally {
      busySessions.delete(sessionID)
      if (store.streamingSession === sessionID) {
        setStore("streamingSession", undefined)
        setStore("streaming", false)
      } else {
        syncStreaming()
      }
    }
  }

  const switchComputer = async (id: string) => {
    const computer = findStoredComputerById(id) ?? readStoredComputers().find((item) => item.id === id)
    if (!computer) {
      const message = reportError(new Error("That saved desktop is no longer valid."))
      throw new Error(message)
    }
    const pairing = parsePairingPayload(computer.link)
    if (!pairing) {
      removeStoredComputer(id)
      const message = reportError(new Error("That saved desktop is no longer valid."))
      throw new Error(message)
    }
    await connect(pairing)
  }

  return {
    store,
    connect,
    reconnect,
    disconnect,
    switchComputer,
    listComputers,
    forgetComputer,
    removePairing,
    refreshSessions,
    refreshModels,
    selectSession,
    newSession,
    send,
    abort,
    setTheme,
    setModel,
  }
}

function readAttachment(file: File): Promise<PromptAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(`Could not read ${file.name || "that file"}.`))
        return
      }
      resolve({
        filename: file.name || "Attachment",
        mime: file.type || "application/octet-stream",
        url: reader.result,
      })
    }
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name || "that file"}.`))
    reader.readAsDataURL(file)
  })
}

function readStoredModel(): ModelRef | undefined {
  try {
    const raw = localStorage.getItem(MODEL_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as { providerID?: unknown; modelID?: unknown }
    if (typeof parsed.providerID !== "string" || typeof parsed.modelID !== "string") return
    if (isAutoModel(parsed)) return { ...AUTO_MODEL }
    if (!parsed.providerID || !parsed.modelID) return
    return { providerID: parsed.providerID, modelID: parsed.modelID }
  } catch {
    return
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
    if (signal.aborted) done()
  })
}

export type MobileApp = ReturnType<typeof createMobileApp>
