import { createStore, reconcile } from "solid-js/store"
import { type Accessor, batch, createEffect, createMemo, createRoot, getOwner, onCleanup } from "solid-js"
import { useNavigate, useParams, useSearchParams } from "@solidjs/router"
import { createSimpleContext } from "@opencode-ai/ui/context"
import type { ServerSDK } from "./server-sdk"
import type { ServerSync } from "./server-sync"
import { usePlatform } from "@/context/platform"
import { useOpsClient } from "@/context/ops"
import { useLanguage } from "@/context/language"
import { useSettings } from "@/context/settings"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { isInternalSessionMetadata } from "@opencode-ai/core/session/visibility"
import { inboxKey, sortInbox, withoutInternalSessions } from "@/utils/attention-inbox"
import { sessionVisibility, type InternalSessionNode, type SessionVisibility } from "@/utils/internal-session"
import { decode64 } from "@/utils/base64"
import { EventSessionError, type PermissionRequest, type QuestionRequest } from "@opencode-ai/sdk/v2"
import { Persist, persisted } from "@/utils/persist"
import { playSoundById } from "@/utils/sound"
import { dismissToast, showToast } from "@/utils/toast"
import { useGlobal } from "./global"
import { ServerConnection, useServer } from "./server"
import { type DraftTab, useTabs } from "./tabs"
import { requireServerKey } from "@/utils/session-route"
import type { ServerScope } from "@/utils/server-scope"

type NotificationBase = {
  directory?: string
  session?: string
  title?: string
  metadata?: unknown
  time: number
  viewed: boolean
}

type TurnCompleteNotification = NotificationBase & {
  type: "turn-complete"
}

type ErrorNotification = NotificationBase & {
  type: "error"
  error: EventSessionError["properties"]["error"]
}

/**
 * A request that is still blocking an agent. Unlike a turn-complete notice,
 * this stays in the attention list until the server reports that the request
 * was answered or rejected.
 */
export type AttentionNotification = NotificationBase & {
  type: "permission" | "question"
  requestID: string
  title: string
  detail: string
  /** The assistant message that asked; receipts use it to associate the decision. */
  messageID?: string
  /** Permission resources, kept structured so the inbox can show the pattern. */
  patterns?: string[]
  /** First question's choices, so a single question can be answered inline. */
  options?: string[]
  /** How many questions the request contains; inline answering needs exactly one. */
  questionCount?: number
}

export type PermissionDecision = {
  requestID: string
  sessionID: string
  directory?: string
  messageID?: string
  reply: "once" | "always" | "reject"
  detail: string
  time: number
}

type PendingAttention = {
  type: "permission" | "question"
  directory: string
  request: PermissionRequest | QuestionRequest
  time: number
  attempts: number
  timer?: ReturnType<typeof setTimeout>
}

const ATTENTION_LOOKUP_DELAYS = [300, 800, 1_500, 2_500]

export type Notification = TurnCompleteNotification | ErrorNotification | AttentionNotification

type NotificationIndex = {
  session: {
    all: Record<string, Notification[]>
    unseen: Record<string, Notification[]>
    unseenCount: Record<string, number>
    unseenHasError: Record<string, boolean>
  }
  project: {
    all: Record<string, Notification[]>
    unseen: Record<string, Notification[]>
    unseenCount: Record<string, number>
    unseenHasError: Record<string, boolean>
  }
}

const MAX_NOTIFICATIONS = 500
const MAX_DECISIONS = 500
const NOTIFICATION_TTL_MS = 1000 * 60 * 60 * 24 * 30

function pruneNotifications(list: Notification[]) {
  const cutoff = Date.now() - NOTIFICATION_TTL_MS
  const pruned = list.filter((n) => n.time >= cutoff)
  if (pruned.length <= MAX_NOTIFICATIONS) return pruned
  return pruned.slice(pruned.length - MAX_NOTIFICATIONS)
}

function createNotificationIndex(): NotificationIndex {
  return {
    session: {
      all: {},
      unseen: {},
      unseenCount: {},
      unseenHasError: {},
    },
    project: {
      all: {},
      unseen: {},
      unseenCount: {},
      unseenHasError: {},
    },
  }
}

function buildNotificationIndex(list: Notification[]) {
  const index = createNotificationIndex()

  list.forEach((notification) => {
    if (notification.session) {
      const all = index.session.all[notification.session] ?? []
      index.session.all[notification.session] = [...all, notification]
      if (!notification.viewed) {
        const unseen = index.session.unseen[notification.session] ?? []
        index.session.unseen[notification.session] = [...unseen, notification]
        index.session.unseenCount[notification.session] = unseen.length + 1
        if (notification.type === "error") index.session.unseenHasError[notification.session] = true
      }
    }

    if (notification.directory) {
      const all = index.project.all[notification.directory] ?? []
      index.project.all[notification.directory] = [...all, notification]
      if (!notification.viewed) {
        const unseen = index.project.unseen[notification.directory] ?? []
        index.project.unseen[notification.directory] = [...unseen, notification]
        index.project.unseenCount[notification.directory] = unseen.length + 1
        if (notification.type === "error") index.project.unseenHasError[notification.directory] = true
      }
    }
  })

  return index
}

export const { use: useNotification, provider: NotificationProvider } = createSimpleContext({
  name: "Notification",
  gate: false,
  init: () => {
    const params = useParams<{ serverKey?: string; dir?: string; id?: string }>()
    const [search] = useSearchParams<{ draftId?: string }>()
    const global = useGlobal()
    const server = useServer()
    const tabs = useTabs()
    const navigate = useNavigate()
    const platform = usePlatform()
    const settings = useSettings()
    const language = useLanguage()
    const ops = useOpsClient()
    const owner = getOwner()
    const states = new Map<ServerScope, { dispose: () => void; state: NotificationState }>()

    const activeServer = createMemo(() => {
      if (params.serverKey) return requireServerKey(params.serverKey)
      if (search.draftId) {
        const draft = tabs.store.find((tab): tab is DraftTab => tab.type === "draft" && tab.draftID === search.draftId)
        if (draft) return draft.server
      }
      return server.key
    })
    const activeDirectory = createMemo(() => decode64(params.dir))
    const activeSession = createMemo(() => params.id)

    const ensure = (key: ServerConnection.Key) => {
      const conn = global.servers.list().find((item) => ServerConnection.key(item) === key)
      if (!conn) throw new Error(`Notification server not found: ${key}`)
      const ctx = global.ensureServerCtx(conn)
      const existing = states.get(ctx.sdk.scope)
      if (existing) return existing.state
      const root = createRoot(
        (dispose) => ({
          dispose,
          state: createServerNotificationState({
            sdk: ctx.sdk,
            sync: ctx.sync,
            active: () => server.scope(activeServer()) === ctx.sdk.scope,
            directory: activeDirectory,
            sessionID: activeSession,
            platform,
            settings,
            language,
            navigate,
            ops,
          }),
        }),
        owner ?? undefined,
      )
      states.set(ctx.sdk.scope, root)
      return root.state
    }

    createEffect(() => {
      global.servers.list().forEach((conn) => ensure(ServerConnection.key(conn)))
    })

    createEffect(() => {
      const scopes = new Set(global.servers.list().map((conn) => server.scope(ServerConnection.key(conn))))
      states.forEach((value, scope) => {
        if (scopes.has(scope)) return
        value.dispose()
        states.delete(scope)
      })
    })

    onCleanup(() => states.forEach((value) => value.dispose()))

    const selected = () => {
      const list = global.servers.list()
      const key = activeServer()
      if (list.some((conn) => ServerConnection.key(conn) === key)) return ensure(key)
      const conn = list.find((conn) => ServerConnection.key(conn) === server.key) ?? list[0]
      if (!conn) throw new Error("Notification server not found")
      return ensure(ServerConnection.key(conn))
    }

    return {
      ready: () => selected().ready(),
      ensureServerState: ensure,
      attention: {
        list: () => selected().attention.list(),
        count: () => selected().attention.count(),
      },
      inbox: {
        list: () => selected().inbox.list(),
        count: () => selected().inbox.count(),
        decisions: (session: string) => selected().inbox.decisions(session),
        reconcile: () => selected().inbox.reconcile(),
        markRead: (notification: Notification) => selected().inbox.markRead(notification),
      },
      session: {
        all: (session: string) => selected().session.all(session),
        unseen: (session: string) => selected().session.unseen(session),
        unseenCount: (session: string) => selected().session.unseenCount(session),
        unseenHasError: (session: string) => selected().session.unseenHasError(session),
        manualUnread: (session: string) => selected().session.manualUnread(session),
        markUnread: (session: string) => selected().session.markUnread(session),
        markRead: (session: string) => selected().session.markViewed(session),
        pinned: (session: string) => selected().session.pinned(session),
        togglePinned: (session: string) => selected().session.togglePinned(session),
        markViewed: (session: string) => selected().session.markViewed(session),
      },
      project: {
        all: (directory: string) => selected().project.all(directory),
        unseen: (directory: string) => selected().project.unseen(directory),
        unseenCount: (directory: string) => selected().project.unseenCount(directory),
        unseenHasError: (directory: string) => selected().project.unseenHasError(directory),
        markViewed: (directory: string) => selected().project.markViewed(directory),
      },
    }
  },
})

type NotificationState = ReturnType<typeof createServerNotificationState>

function createServerNotificationState(input: {
  sdk: ServerSDK
  sync: ServerSync
  active: Accessor<boolean>
  directory: Accessor<string | undefined>
  sessionID: Accessor<string | undefined>
  platform: ReturnType<typeof usePlatform>
  settings: ReturnType<typeof useSettings>
  language: ReturnType<typeof useLanguage>
  navigate: (href: string) => void
  ops: () => ReturnType<typeof useOpsClient> extends () => infer Client ? Client : never
}) {
  const serverSDK = () => input.sdk
  const serverSync = () => input.sync
  const platform = input.platform
  const settings = input.settings
  const language = input.language

  const empty: Notification[] = []

  const currentDirectory = input.directory
  const currentSession = input.sessionID

  const [store, setStore, _, ready] = persisted(
    Persist.serverGlobal(serverSDK().scope, "notification", ["notification.v1"]),
    createStore({
      list: [] as Notification[],
      unread: [] as string[],
      pins: [] as string[],
      decisions: [] as PermissionDecision[],
    }),
  )
  const [index, setIndex] = createStore<NotificationIndex>(buildNotificationIndex(store.list))

  const meta = { pruned: false, disposed: false, swept: false }

  const updateUnseen = (scope: "session" | "project", key: string, unseen: Notification[]) => {
    setIndex(scope, "unseen", key, unseen)
    setIndex(scope, "unseenCount", key, unseen.length)
    setIndex(
      scope,
      "unseenHasError",
      key,
      unseen.some((notification) => notification.type === "error"),
    )
  }

  const appendToIndex = (notification: Notification) => {
    if (notification.session) {
      setIndex("session", "all", notification.session, (all = []) => [...all, notification])
      if (!notification.viewed) {
        setIndex("session", "unseen", notification.session, (unseen = []) => [...unseen, notification])
        setIndex("session", "unseenCount", notification.session, (count = 0) => count + 1)
        if (notification.type === "error") setIndex("session", "unseenHasError", notification.session, true)
      }
    }

    if (notification.directory) {
      setIndex("project", "all", notification.directory, (all = []) => [...all, notification])
      if (!notification.viewed) {
        setIndex("project", "unseen", notification.directory, (unseen = []) => [...unseen, notification])
        setIndex("project", "unseenCount", notification.directory, (count = 0) => count + 1)
        if (notification.type === "error") setIndex("project", "unseenHasError", notification.directory, true)
      }
    }
  }

  const removeFromIndex = (notification: Notification) => {
    if (notification.session) {
      setIndex("session", "all", notification.session, (all = []) => all.filter((n) => n !== notification))
      if (!notification.viewed) {
        const unseen = (index.session.unseen[notification.session] ?? empty).filter((n) => n !== notification)
        updateUnseen("session", notification.session, unseen)
      }
    }

    if (notification.directory) {
      setIndex("project", "all", notification.directory, (all = []) => all.filter((n) => n !== notification))
      if (!notification.viewed) {
        const unseen = (index.project.unseen[notification.directory] ?? empty).filter((n) => n !== notification)
        updateUnseen("project", notification.directory, unseen)
      }
    }
  }

  createEffect(() => {
    if (!ready()) return
    if (meta.pruned) return
    meta.pruned = true
    const list = pruneNotifications(store.list)
    batch(() => {
      setStore("list", list)
      setIndex(reconcile(buildNotificationIndex(list), { merge: false }))
    })
  })

  const append = (notification: Notification) => {
    const list = pruneNotifications([...store.list, notification])
    const keep = new Set(list)
    const removed = store.list.filter((n) => !keep.has(n))

    batch(() => {
      if (keep.has(notification)) appendToIndex(notification)
      removed.forEach((n) => removeFromIndex(n))
      setStore("list", list)
    })
  }

  const resolveSession = async (directory: string, sessionID: string) => {
    const sync = serverSync()
    const scoped = sync.ensureDirSyncContext(directory)
    const cached = scoped.session.get(sessionID)
    if (cached) return cached
    // `remember` deliberately keeps internal sessions out of `data.info`, so a
    // store lookup alone can never reveal the marker. Resolve directly; the
    // result is returned even when it is not cached.
    return sync.session.resolve(sessionID).catch(() => undefined)
  }

  /**
   * Resolves the whole parent chain. `unknown` is a first-class answer: the
   * metadata may simply not have arrived yet, and treating that as visible is
   * what let the recipe-refinement session leak into Needs You.
   */
  const resolveVisibility = async (directory: string, sessionID: string | undefined): Promise<SessionVisibility> => {
    if (!sessionID) return "visible"
    const sync = serverSync()
    const known = new Map<string, InternalSessionNode>()
    let id: string | undefined = sessionID
    while (id && !known.has(id)) {
      if (sync.session.isInternalTree(id)) return "internal"
      const info = await resolveSession(directory, id)
      if (!info) return "unknown"
      known.set(id, info)
      id = info.parentID
    }
    return sessionVisibility(sessionID, (next) => known.get(next))
  }

  const attentionEligibility = async (directory: string, sessionID: string | undefined) => {
    if (!sessionID) return "drop" as const
    const visibility = await resolveVisibility(directory, sessionID)
    if (visibility === "internal") return "drop" as const
    if (visibility === "unknown") return "wait" as const
    const session = await resolveSession(directory, sessionID)
    if (!session) return "wait" as const
    // Child sessions report through their parent's composer dock. Keeping the
    // existing rule here also means a child of a visible session never produces
    // a second inbox row.
    if (session.parentID) return "drop" as const
    return "show" as const
  }

  const visibleSession = async (directory: string, sessionID: string | undefined) => {
    if (!sessionID) return
    if ((await attentionEligibility(directory, sessionID)) !== "show") return
    return resolveSession(directory, sessionID)
  }

  const viewedInCurrentSession = (directory: string, sessionID?: string) => {
    if (!input.active()) return false
    const activeDirectory = currentDirectory()
    const activeSession = currentSession()
    if (!activeSession) return false
    if (!sessionID) return false
    if (activeDirectory && directory !== activeDirectory) return false
    return sessionID === activeSession
  }

  const attentionToast = new Map<string, number>()
  const lastAttentionAt = new Map<string, number>()
  const ATTENTION_COOLDOWN_MS = 5_000

  const directoryName = (directory: string) => directory.split(/[\\/]/).filter(Boolean).pop() ?? directory
  const isAttention = (notification: Notification): notification is AttentionNotification =>
    notification.type === "permission" || notification.type === "question"

  const attentionDetail = (type: "permission" | "question", request: PermissionRequest | QuestionRequest) => {
    if (type === "question" && "questions" in request) {
      return request.questions[0]?.question ?? language.t("notification.question.title")
    }
    if (type === "permission" && "permission" in request) {
      return [request.permission, ...(request.patterns ?? [])].filter(Boolean).join(" · ")
    }
    return language.t(type === "permission" ? "notification.permission.title" : "notification.question.title")
  }

  const recordDecision = (notification: AttentionNotification, reply: PermissionDecision["reply"]) => {
    const decision = {
      requestID: notification.requestID,
      sessionID: notification.session ?? "",
      directory: notification.directory,
      messageID: notification.messageID,
      reply,
      detail: notification.detail,
      time: Date.now(),
    }
    setStore("decisions", (list = []) => [...list.slice(-(MAX_DECISIONS - 1)), decision])
  }

  const pendingAttention = new Map<string, PendingAttention>()
  const sweptInternal = new Set<string>()

  const resolvedAttention = (requestID: string, reply?: PermissionDecision["reply"]) => {
    const pending = pendingAttention.get(requestID)
    if (pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      pendingAttention.delete(requestID)
    }
    const toast = attentionToast.get(requestID)
    if (toast !== undefined) {
      dismissToast(toast)
      attentionToast.delete(requestID)
    }
    const resolved = store.list.filter(
      (notification): notification is AttentionNotification =>
        isAttention(notification) && notification.requestID === requestID,
    )
    batch(() => {
      resolved.forEach((notification) => {
        removeFromIndex(notification)
        if (reply) recordDecision(notification, reply)
      })
      setStore("list", (list) =>
        list.filter((notification) => !(isAttention(notification) && notification.requestID === requestID)),
      )
    })
  }

  const dismissAttentionToast = (requestID: string) => {
    const toast = attentionToast.get(requestID)
    if (toast === undefined) return
    dismissToast(toast)
    attentionToast.delete(requestID)
  }

  const removeInternalSessionNotifications = (sessions: Set<string>) => {
    if (sessions.size === 0) return
    const removed = store.list.filter((notification) => !!notification.session && sessions.has(notification.session))
    if (removed.length === 0) return
    removed.forEach((notification) => {
      if (isAttention(notification)) dismissAttentionToast(notification.requestID)
    })
    batch(() => {
      const next = withoutInternalSessions(store.list, (session) => !!session && sessions.has(session))
      setStore("list", next)
      setIndex(reconcile(buildNotificationIndex(next), { merge: false }))
    })
  }

  const removePendingSessions = (sessions: Set<string>) => {
    pendingAttention.forEach((entry) => {
      if (!sessions.has(entry.request.sessionID)) return
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      pendingAttention.delete(entry.request.id)
    })
  }

  /**
   * Re-checks every row and queued request against the live parent chain.
   * Running this after metadata events catches both a late internal marker and
   * its descendants, including rows persisted before this filter existed.
   */
  let sweeping = false
  let sweepAgain = false
  let sweepAll = false
  let sweepInbox = false
  const sweepInternalAttention = async (scope: "attention" | "inbox" | "all" = "attention") => {
    if (scope === "all") sweepAll = true
    if (scope === "inbox" || scope === "all") sweepInbox = true
    if (meta.disposed) return
    if (sweeping) {
      sweepAgain = true
      return
    }
    sweeping = true
    try {
      do {
        sweepAgain = false
        const all = sweepAll
        const inbox = sweepInbox
        sweepAll = false
        sweepInbox = false
        const sync = serverSync()
        const rows = store.list.filter((notification) => {
          if (!notification.session) return false
          if (isAttention(notification)) return true
          if (inbox && !notification.viewed) return true
          if (!all) return false
          // A notice for an unknown session is left alone: resolving every
          // persisted notice on startup would fan out into hundreds of reads.
          return !!sync.session.get(notification.session) || sync.session.isInternalTree(notification.session)
        })
        const queued = [...pendingAttention.values()]
        const targets = new Map<string, string>()
        rows.forEach((notification) => {
          if (notification.session) targets.set(notification.session, notification.directory ?? "")
        })
        queued.forEach((entry) => targets.set(entry.request.sessionID, entry.directory))
        const internal = new Set<string>()
        for (const [sessionID, directory] of targets) {
          if ((await resolveVisibility(directory, sessionID)) === "internal") internal.add(sessionID)
        }
        if (meta.disposed || internal.size === 0) continue
        removePendingSessions(internal)
        removeInternalSessionNotifications(internal)
      } while ((sweepAgain || sweepAll || sweepInbox) && !meta.disposed)
    } finally {
      sweeping = false
    }
  }

  const flushPendingAttention = (sessionID: string) => {
    pendingAttention.forEach((entry) => {
      if (entry.request.sessionID !== sessionID) return
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.timer = undefined
      void settlePendingAttention(entry)
    })
  }

  const listPendingRequests = async (directory: string) => {
    const sdk = serverSDK()
    if ((await sdk.protocol) === "v1") {
      const [permissions, questions] = await Promise.all([
        sdk.client.permission.list({ directory }),
        sdk.client.question.list({ directory }),
      ])
      return { permissions: permissions.data ?? [], questions: questions.data ?? [] }
    }
    const [permissions, questions] = await Promise.all([
      sdk.api.permission.request.list({ location: { directory } }),
      sdk.api.question.request.list({ location: { directory } }),
    ])
    return { permissions: permissions.data, questions: questions.data }
  }

  /**
   * The server is the authority on whether a blocking request still exists.
   * Called when the inbox opens so a persisted row cannot keep looking
   * actionable after it was answered on another client or before a restart.
   */
  const reconcileAttention = async () => {
    await sweepInternalAttention("inbox")
    if (meta.disposed) return
    const directories = [
      ...new Set(store.list.filter(isAttention).flatMap((item) => (item.directory ? [item.directory] : []))),
    ]
    const stale = new Set<string>()
    for (const directory of directories) {
      const live = await listPendingRequests(directory).catch(() => undefined)
      if (!live) continue
      const ids = new Set([...live.permissions.map((item) => item.id), ...live.questions.map((item) => item.id)])
      store.list.forEach((notification) => {
        if (!isAttention(notification) || notification.directory !== directory) return
        if (!ids.has(notification.requestID)) stale.add(notification.requestID)
      })
    }
    if (stale.size === 0) return
    const removed = store.list.filter(
      (notification): notification is AttentionNotification =>
        isAttention(notification) && stale.has(notification.requestID),
    )
    removed.forEach((notification) => dismissAttentionToast(notification.requestID))
    batch(() => {
      const next = store.list.filter(
        (notification) => !(isAttention(notification) && stale.has(notification.requestID)),
      )
      setStore("list", next)
      setIndex(reconcile(buildNotificationIndex(next), { merge: false }))
    })
  }

  const presentAttention = (entry: PendingAttention) => {
    if (meta.disposed) return
    const { request, directory, time, type } = entry
    if (store.list.some((notification) => isAttention(notification) && notification.requestID === request.id)) return

    const session = serverSync().session.get(request.sessionID)
    const title = session?.title ?? request.sessionID
    const detail = attentionDetail(type, request)
    const viewed = viewedInCurrentSession(directory, request.sessionID)
    const question = type === "question" && "questions" in request ? request.questions[0] : undefined
    const patterns = type === "permission" && "patterns" in request ? request.patterns : undefined
    append({
      directory,
      session: request.sessionID,
      time,
      viewed,
      type,
      requestID: request.id,
      title,
      detail,
      messageID: request.tool?.messageID,
      ...(patterns?.length ? { patterns } : {}),
      ...(question?.options?.length ? { options: question.options.map((option) => option.label) } : {}),
      ...(type === "question" && "questions" in request ? { questionCount: request.questions.length } : {}),
    })

    // The legacy shell runs its own alert listener; only the new shell uses
    // this one so a permission never produces two toasts or two sounds.
    if (!settings.general.newLayoutDesigns()) return

    const sessionKey = `${directory}:${request.sessionID}`
    const last = lastAttentionAt.get(sessionKey) ?? 0
    if (time - last < ATTENTION_COOLDOWN_MS) return
    lastAttentionAt.set(sessionKey, time)

    const description =
      type === "permission"
        ? language.t("notification.permission.description", {
            sessionTitle: title,
            projectName: directoryName(directory),
          })
        : language.t("notification.question.description", {
            sessionTitle: title,
            projectName: directoryName(directory),
          })
    const href = `/${base64Encode(directory)}/session/${request.sessionID}`

    if (type === "permission" && settings.sounds.permissionsEnabled()) {
      void playSoundById(settings.sounds.permissions())
    }
    if (type === "permission" && settings.notifications.permissions()) {
      void platform.notify(language.t("notification.permission.title"), description, () => input.navigate(href))
    }
    if (type === "question" && settings.notifications.agent()) {
      void platform.notify(language.t("notification.question.title"), description, () => input.navigate(href))
    }

    // The legacy shell owns its own persistent toast; only the new shell uses
    // this one, so an alert never appears twice.
    if (viewed) return

    const dismiss = () => dismissAttentionToast(request.id)
    const toast = showToast({
      persistent: true,
      icon: type === "permission" ? "checklist" : "bubble-5",
      title:
        type === "permission" ? language.t("notification.permission.title") : language.t("notification.question.title"),
      description,
      actions: [
        {
          label: language.t("notification.action.goToSession"),
          onClick: () => {
            dismiss()
            input.navigate(href)
          },
        },
        { label: language.t("common.dismiss"), onClick: dismiss },
      ],
    })
    attentionToast.set(request.id, toast)
  }

  const settlePendingAttention = async (entry: PendingAttention) => {
    const eligibility = await attentionEligibility(entry.directory, entry.request.sessionID)
    if (meta.disposed || pendingAttention.get(entry.request.id) !== entry) return
    if (eligibility === "drop") {
      pendingAttention.delete(entry.request.id)
      await sweepInternalAttention("all")
      return
    }
    if (eligibility === "show") {
      pendingAttention.delete(entry.request.id)
      presentAttention(entry)
      return
    }
    const delay = ATTENTION_LOOKUP_DELAYS[entry.attempts]
    entry.attempts += 1
    if (delay === undefined) {
      // Never turn an unresolved session into a permanent user-facing row.
      pendingAttention.delete(entry.request.id)
      return
    }
    entry.timer = setTimeout(() => void settlePendingAttention(entry), delay)
  }

  const queueAttention = (entry: Omit<PendingAttention, "attempts">) => {
    if (meta.disposed) return
    if (store.list.some((notification) => isAttention(notification) && notification.requestID === entry.request.id))
      return
    if (pendingAttention.has(entry.request.id)) return
    const pending = { ...entry, attempts: 0 }
    pendingAttention.set(entry.request.id, pending)
    void settlePendingAttention(pending)
  }

  const handleAttention = (
    directory: string,
    type: "permission" | "question",
    request: PermissionRequest | QuestionRequest,
    time: number,
  ) => {
    queueAttention({ type, directory, request, time })
  }

  const handleSessionMetadata = (directory: string, info: { id?: string; parentID?: string; metadata?: unknown }) => {
    const sessionID = info.id
    if (!sessionID) return
    if (isInternalSessionMetadata(info.metadata)) {
      removePendingSessions(new Set([sessionID]))
      if (sweptInternal.has(sessionID)) return
      sweptInternal.add(sessionID)
      void sweepInternalAttention("all")
      return
    }
    flushPendingAttention(sessionID)
    if (!info.parentID) return
    // A child can become internal only through an ancestor. Re-check it when
    // the parent chain changes instead of waiting for another attention event.
    void resolveVisibility(directory, sessionID).then((visibility) => {
      if (visibility !== "internal" || sweptInternal.has(sessionID)) return
      sweptInternal.add(sessionID)
      void sweepInternalAttention("all")
    })
  }

  const handleSessionIdle = (directory: string, event: { properties: { sessionID?: string } }, time: number) => {
    const sessionID = event.properties.sessionID
    void visibleSession(directory, sessionID).then((session) => {
      if (meta.disposed || !session || !sessionID) return

      if (settings.sounds.agentEnabled()) {
        void playSoundById(settings.sounds.agent())
      }

      append({
        directory,
        time,
        viewed: viewedInCurrentSession(directory, sessionID),
        type: "turn-complete",
        session: sessionID,
        title: session.title ?? sessionID,
      })

      const href = `/${base64Encode(directory)}/session/${sessionID}`
      if (settings.notifications.agent()) {
        void platform.notify(language.t("notification.session.responseReady.title"), session.title ?? sessionID, () =>
          input.navigate(href),
        )
      }
    })
  }

  const handleSessionError = (
    directory: string,
    event: { properties: { sessionID?: string; error?: EventSessionError["properties"]["error"] } },
    time: number,
  ) => {
    const sessionID = event.properties.sessionID
    const error = "error" in event.properties ? event.properties.error : undefined
    if (!sessionID) {
      if (settings.sounds.errorsEnabled()) void playSoundById(settings.sounds.errors())
      append({
        directory,
        time,
        viewed: false,
        type: "error",
        session: "global",
        title: undefined,
        error,
      })
      if (settings.notifications.errors()) {
        const description =
          typeof error === "string" ? error : language.t("notification.session.error.fallbackDescription")
        void platform.notify(language.t("notification.session.error.title"), description, () =>
          input.navigate(`/${base64Encode(directory)}`),
        )
      }
      return
    }
    void visibleSession(directory, sessionID).then((session) => {
      if (meta.disposed || !session) return

      if (settings.sounds.errorsEnabled()) {
        void playSoundById(settings.sounds.errors())
      }

      append({
        directory,
        time,
        viewed: viewedInCurrentSession(directory, sessionID),
        type: "error",
        session: sessionID,
        title: session.title ?? sessionID,
        error,
      })
      const description =
        session.title ??
        (typeof error === "string" ? error : language.t("notification.session.error.fallbackDescription"))
      if (settings.notifications.errors()) {
        void platform.notify(language.t("notification.session.error.title"), description, () =>
          input.navigate(`/${base64Encode(directory)}/session/${sessionID}`),
        )
      }
    })
  }

  const handleApprovalDecision = (props: Record<string, unknown>) => {
    const requestID = typeof props.requestID === "string" ? props.requestID : undefined
    const sessionID = typeof props.sessionID === "string" ? props.sessionID : undefined
    const decision = props.decision
    if (!requestID || !sessionID) return
    if (props.kind === "permission" && (decision === "approve" || decision === "deny")) {
      void serverSDK()
        .api.permission.reply({ sessionID, requestID, reply: decision === "approve" ? "once" : "reject" })
        .catch(() => undefined)
    }
    if (props.kind === "question" && decision === "answer" && typeof props.answer === "string") {
      void serverSDK()
        .api.question.reply({ sessionID, requestID, answers: [[props.answer]] })
        .catch(() => undefined)
    }
    if (props.kind === "question" && decision === "deny") {
      void serverSDK()
        .api.question.reject({ sessionID, requestID })
        .catch(() => undefined)
    }
  }

  const unsub = serverSDK().event.listen((e) => {
    const event = e.details
    const directory = e.name
    const time = Date.now()

    // Phone approvals arrive through the ops decision queue. The engine still
    // owns the request, so reply through its API and let the normal replied
    // event clear the attention row.
    const custom = event as unknown as { type: string; properties?: Record<string, unknown> }
    if (custom.type === "approval.decided") {
      handleApprovalDecision(custom.properties ?? {})
      return
    }

    if (event.type === "permission.asked") {
      handleAttention(directory, "permission", event.properties as PermissionRequest, time)
      return
    }
    if (event.type === "question.asked") {
      handleAttention(directory, "question", event.properties as QuestionRequest, time)
      return
    }
    if (event.type === "session.created" || event.type === "session.updated") {
      const info = (event.properties as { info?: { id?: string; parentID?: string; metadata?: unknown } }).info
      if (info) handleSessionMetadata(directory, info)
      return
    }
    if (event.type === "server.connected") {
      void reconcileAttention()
      return
    }
    if (
      event.type === "permission.replied" ||
      event.type === "question.replied" ||
      event.type === "question.rejected"
    ) {
      const properties = event.properties as { requestID?: string; reply?: PermissionDecision["reply"] }
      if (properties.requestID) resolvedAttention(properties.requestID, properties.reply)
      return
    }

    if (event.type !== "session.idle" && event.type !== "session.error") return

    if (event.type === "session.idle") {
      handleSessionIdle(directory, event, time)
      return
    }
    handleSessionError(directory, event, time)
  })
  let pollTimer: ReturnType<typeof setInterval> | undefined
  const pollDecisions = async () => {
    const client = input.ops()
    if (!client) return
    const result = await client.approvals.decisions().catch(() => undefined)
    if (!result) return
    result.decisions.forEach(handleApprovalDecision)
  }
  if (typeof setInterval === "function") {
    pollTimer = setInterval(() => void pollDecisions(), 2_500)
    if (typeof pollTimer === "object" && pollTimer !== null && "unref" in pollTimer) pollTimer.unref()
  }
  createEffect(() => {
    if (!ready()) return
    if (meta.swept) return
    meta.swept = true
    void sweepInternalAttention()
  })

  onCleanup(() => {
    meta.disposed = true
    pendingAttention.forEach((entry) => {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
    })
    pendingAttention.clear()
    sweptInternal.clear()
    unsub()
    if (pollTimer !== undefined) clearInterval(pollTimer)
  })

  const attention = createMemo(() => sortInbox(store.list.filter(isAttention)))
  // Everything that still asks for a human: unresolved requests, unseen errors,
  // and turns that finished while the user was somewhere else. The inbox sort
  // keeps the titlebar badge, the quick dialog, and the full page in one order.
  const inbox = createMemo(() =>
    sortInbox(store.list.filter((notification) => isAttention(notification) || !notification.viewed)),
  )
  const decisions = (session: string) =>
    (store.decisions ?? [])
      .filter((decision) => decision.sessionID === session)
      .slice()
      .reverse()

  return {
    ready,
    attention: {
      list: () => attention(),
      count: () => attention().length,
    },
    inbox: {
      list: () => inbox(),
      count: () => inbox().length,
      decisions,
      reconcile: reconcileAttention,
      markRead(notification: Notification) {
        if (notification.viewed) return
        const key = inboxKey(notification)
        const at = store.list.findIndex((item) => item === notification || inboxKey(item) === key)
        if (at === -1) return
        const next = store.list.map((item, index) => (index === at ? { ...item, viewed: true } : item))
        batch(() => {
          setStore("list", next)
          setIndex(reconcile(buildNotificationIndex(next), { merge: false }))
        })
      },
    },
    session: {
      all(session: string) {
        return index.session.all[session] ?? empty
      },
      unseen(session: string) {
        return index.session.unseen[session] ?? empty
      },
      unseenCount(session: string) {
        const count = index.session.unseenCount[session] ?? 0
        return (store.unread ?? []).includes(session) && count === 0 ? 1 : count
      },
      unseenHasError(session: string) {
        return index.session.unseenHasError[session] ?? false
      },
      manualUnread(session: string) {
        return (store.unread ?? []).includes(session)
      },
      markUnread(session: string) {
        if ((store.unread ?? []).includes(session)) return
        setStore("unread", (unread = []) => [...unread, session])
      },
      pinned(session: string) {
        return (store.pins ?? []).includes(session)
      },
      togglePinned(session: string) {
        setStore("pins", (pins = []) =>
          pins.includes(session) ? pins.filter((item) => item !== session) : [...pins, session],
        )
      },
      markViewed(session: string) {
        const unseen = index.session.unseen[session] ?? empty
        const manual = (store.unread ?? []).includes(session)
        if (!unseen.length && !manual) return

        const projects = [
          ...new Set(unseen.flatMap((notification) => (notification.directory ? [notification.directory] : []))),
        ]
        batch(() => {
          setStore("list", (n) => n.session === session && !n.viewed, "viewed", true)
          setStore("unread", (unread = []) => unread.filter((item) => item !== session))
          updateUnseen("session", session, [])
          projects.forEach((directory) => {
            const next = (index.project.unseen[directory] ?? empty).filter(
              (notification) => notification.session !== session,
            )
            updateUnseen("project", directory, next)
          })
        })
      },
    },
    project: {
      all(directory: string) {
        return index.project.all[directory] ?? empty
      },
      unseen(directory: string) {
        return index.project.unseen[directory] ?? empty
      },
      unseenCount(directory: string) {
        return index.project.unseenCount[directory] ?? 0
      },
      unseenHasError(directory: string) {
        return index.project.unseenHasError[directory] ?? false
      },
      markViewed(directory: string) {
        const unseen = index.project.unseen[directory] ?? empty
        if (!unseen.length) return

        const sessions = [
          ...new Set(unseen.flatMap((notification) => (notification.session ? [notification.session] : []))),
        ]
        batch(() => {
          setStore("list", (n) => n.directory === directory && !n.viewed, "viewed", true)
          updateUnseen("project", directory, [])
          sessions.forEach((session) => {
            const next = (index.session.unseen[session] ?? empty).filter(
              (notification) => notification.directory !== directory,
            )
            updateUnseen("session", session, next)
          })
        })
      },
    },
  }
}
