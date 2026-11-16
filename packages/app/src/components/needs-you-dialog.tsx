import { createEffect, createMemo, createSignal, For, on, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { DialogBody, DialogFooter, DialogHeader, DialogTitleGroup, DialogV2 } from "@opencode-ai/ui/v2/dialog-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { useLanguage } from "@/context/language"
import { useNotification, type Notification } from "@/context/notification"
import { usePermission } from "@/context/permission"
import { useServer } from "@/context/server"
import { useOpsClient } from "@/context/ops"
import { useServerSync } from "@/context/server-sync"
import { sessionHref } from "@/utils/session-route"
import { showToast } from "@/utils/toast"

type InboxKind = "permission" | "question" | "error" | "review"
type Filter = "all" | "permission" | "question" | "error" | "review"

const FILTERS: { id: Filter; label: "all" | "permissions" | "questions" | "errors" | "reviews" }[] = [
  { id: "all", label: "all" },
  { id: "permission", label: "permissions" },
  { id: "question", label: "questions" },
  { id: "error", label: "errors" },
  { id: "review", label: "reviews" },
]

export function DialogNeedsYou() {
  const dialog = useDialog()
  const language = useLanguage()
  const notification = useNotification()
  const permission = usePermission()
  const ops = useOpsClient()
  const server = useServer()
  const sync = useServerSync()
  const navigate = useNavigate()
  const [filter, setFilter] = createSignal<Filter>("all")
  const [active, setActive] = createSignal(0)
  const [responding, setResponding] = createStore({} as Record<string, boolean>)
  let listRef: HTMLDivElement | undefined

  const items = createMemo(() => notification.inbox.list())
  const filtered = createMemo(() =>
    filter() === "all" ? items() : items().filter((item) => kindOf(item) === filter()),
  )
  const counts = createMemo(() => {
    const next: Record<Filter, number> = { all: items().length, permission: 0, question: 0, error: 0, review: 0 }
    items().forEach((item) => {
      next[kindOf(item)] += 1
    })
    return next
  })
  const activeItem = createMemo(() => filtered()[active()])

  createEffect(
    on([filter, items], () => {
      setActive(0)
    }),
  )

  onMount(() => {
    requestAnimationFrame(() => listRef?.focus())
  })

  const move = (delta: -1 | 1) => {
    const count = filtered().length
    if (count === 0) return
    setActive((index) => (index + delta + count) % count)
    requestAnimationFrame(() => {
      listRef?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" })
    })
  }

  const changeFilter = (next: Filter) => {
    setFilter(next)
    requestAnimationFrame(() => listRef?.focus())
  }

  const open = async (item: Notification | undefined) => {
    if (!item) return
    const kind = kindOf(item)
    if (item.session && item.session !== "global") notification.session.markViewed(item.session)
    else if (item.directory) notification.project.markViewed(item.directory)
    dialog.close()
    if (!item.session || item.session === "global") {
      if (item.directory) navigate(`/${base64Encode(item.directory)}`)
      return
    }
    try {
      // A persisted attention row can outlive the session it points at. Verify
      // the target before opening a tab that would only render "session cannot
      // be found"; force the check because a stale cached session would
      // otherwise pass without asking the server.
      await sync().session.resolve(item.session, { force: true })
    } catch {
      notification.session.markViewed(item.session)
      showToast({
        variant: "error",
        title: language.t("session.error.notFound"),
        description: language.t("session.error.notFound.description"),
      })
      return
    }
    navigate(sessionHref(server.key, item.session))
    if (kind === "question") focusQuestionDock()
  }

  const respond = (item: Notification, response: "once" | "always" | "reject") => {
    if (item.type !== "permission" || !item.session) return
    if (responding[item.requestID]) return
    setResponding(item.requestID, true)
    permission.respond({
      sessionID: item.session,
      permissionID: item.requestID,
      response,
      directory: item.directory,
    })
    window.setTimeout(() => {
      if (responding[item.requestID]) setResponding(item.requestID, false)
    }, 4_000)
  }

  const share = async (item: Notification) => {
    if ((item.type !== "permission" && item.type !== "question") || !item.session) return
    const client = ops()
    if (!client) return
    try {
      const result = await client.approvals.create({
        sessionID: item.session,
        requestID: item.requestID,
        kind: item.type,
        ttlSeconds: 900,
        sessionTitle: item.title,
        detail: item.detail,
        ...(item.type === "permission" ? { action: item.detail } : { question: item.detail }),
      })
      await navigator.clipboard.writeText(result.link.url)
      showToast({
        title: language.t("ops.attention.inbox.linkCopied"),
        description: result.link.url,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("ops.attention.inbox.linkFailed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return
    if (event.altKey && /^[1-5]$/.test(event.key)) {
      event.preventDefault()
      changeFilter(FILTERS[Number(event.key) - 1].id)
      return
    }
    if (event.key === "ArrowDown") {
      event.preventDefault()
      move(1)
      return
    }
    if (event.key === "ArrowUp") {
      event.preventDefault()
      move(-1)
      return
    }
    if (event.key === "Enter") {
      event.preventDefault()
      open(activeItem())
      return
    }
    const selected = activeItem()
    if (!selected || selected.type !== "permission" || event.metaKey || event.ctrlKey || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === "a") {
      event.preventDefault()
      respond(selected, "once")
      return
    }
    if (key === "s") {
      event.preventDefault()
      respond(selected, "always")
      return
    }
    if (key === "d") {
      event.preventDefault()
      respond(selected, "reject")
    }
  }

  return (
    <DialogV2 size="large" class="needs-you-dialog" containerClass="!h-[min(calc(100vh_-_96px),560px)]">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("ops.attention.inbox.title")}
          description={language.t("ops.attention.inbox.description")}
        />
      </DialogHeader>
      <DialogBody class="min-h-0">
        <div class="flex shrink-0 flex-wrap gap-1 px-4 pb-2" role="tablist" aria-label={language.t("ops.attention.inbox.title")}>
          <For each={FILTERS}>
            {(entry) => (
              <button
                type="button"
                role="tab"
                aria-selected={filter() === entry.id}
                data-active={filter() === entry.id ? "" : undefined}
                class="flex h-6 items-center gap-1.5 rounded-[5px] px-2 text-[11px] font-[440] tracking-[-0.04px] text-v2-text-text-muted outline-none transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover data-[active]:bg-v2-background-bg-layer-03 data-[active]:font-[530] data-[active]:text-v2-text-text-base"
                onClick={() => changeFilter(entry.id)}
              >
                {language.t(filterKey(entry.label))}
                <span class="text-v2-text-text-faint">{counts()[entry.id]}</span>
              </button>
            )}
          </For>
        </div>
        <ScrollView class="min-h-0 flex-1">
          <div
            ref={(element) => {
              listRef = element
            }}
            class="flex flex-col gap-1 px-3 pb-3"
            role="listbox"
            tabindex="0"
            onKeyDown={handleKeyDown}
          >
            <Show
              when={filtered().length > 0}
              fallback={
                <div class="px-3 py-10 text-center text-[12px] font-[440] text-v2-text-text-faint">
                  {language.t("ops.attention.inbox.empty")}
                </div>
              }
            >
              <For each={filtered()}>
                {(item, index) => (
                  <InboxRow
                    item={item}
                    active={activeItem() === item}
                    responding={responding}
                    language={language}
                    sessionTitle={sessionTitleOf(item)}
                    onActive={() => setActive(index())}
                    onOpen={() => open(item)}
                    onShare={() => void share(item)}
                    onRespond={(response) => respond(item, response)}
                  />
                )}
              </For>
            </Show>
          </div>
        </ScrollView>
      </DialogBody>
      <DialogFooter>
        <div class="flex w-full items-center justify-between gap-4 text-[11px] font-[440] text-v2-text-text-faint">
          <span>
            {language.t("ops.attention.inbox.count", {
              count: String(filtered().length),
            })}
          </span>
          <span>{language.t("ops.attention.find.hint")}</span>
        </div>
      </DialogFooter>
    </DialogV2>
  )
}

function InboxRow(props: {
  item: Notification
  active: boolean
  responding: Record<string, boolean | undefined>
  language: ReturnType<typeof useLanguage>
  sessionTitle: string
  onActive: () => void
  onOpen: () => void
  onShare: () => void
  onRespond: (response: "once" | "always" | "reject") => void
}) {
  const kind = () => kindOf(props.item)
  const detail = () => detailOf(props.item, props.language)
  const project = () => directoryName(props.item.directory)
  const permissionItem = () => (props.item.type === "permission" ? props.item : undefined)

  return (
    <div
      role="option"
      aria-selected={props.active}
      data-active={props.active ? "" : undefined}
      class="group flex min-w-0 flex-col gap-1.5 rounded-[6px] px-2.5 py-2 transition-colors hover:bg-v2-background-bg-layer-01 data-[active]:bg-v2-background-bg-layer-02"
      onMouseMove={(event) => {
        if (event.movementX === 0 && event.movementY === 0) return
        props.onActive()
      }}
    >
      <button
        type="button"
        class="flex min-w-0 flex-col gap-1 text-left outline-none"
        onClick={props.onOpen}
        onFocus={props.onActive}
      >
        <span class="flex min-w-0 items-center gap-2">
          <span class="flex h-5 shrink-0 items-center gap-1 rounded-[4px] bg-v2-background-bg-layer-03 px-1.5 text-[10px] font-[530] uppercase tracking-[0.04px] text-v2-text-text-muted">
            <IconV2 name={kindIcon(kind())} size="small" class="text-v2-icon-icon-muted" />
            {props.language.t(kindKey(kind()))}
          </span>
          <span class="min-w-0 flex-1 truncate text-[12px] font-[440] leading-4 text-v2-text-text-base">
            {props.sessionTitle}
          </span>
          <span class="max-w-28 shrink-0 truncate text-[10px] font-[440] text-v2-text-text-faint">{project()}</span>
          <span class="shrink-0 text-[10px] font-[440] text-v2-text-text-faint">
            {age(props.item.time, props.language)}
          </span>
        </span>
        <span class="line-clamp-2 break-words text-[12px] font-[440] leading-4 text-v2-text-text-muted">
          {detail()}
        </span>
      </button>
      <div class="flex flex-wrap items-center gap-1.5 pl-0">
        <Show
          when={permissionItem()}
          fallback={
            <ButtonV2 size="small" variant="ghost-muted" onClick={props.onOpen}>
              {props.language.t(actionKey(kind()))}
            </ButtonV2>
          }
        >
          {(item) => (
            <div class="flex flex-wrap items-center gap-1.5">
              <ButtonV2
                size="small"
                variant="ghost-muted"
                disabled={props.responding[item().requestID]}
                onClick={() => props.onRespond("once")}
              >
                {props.language.t("ui.permission.allowOnce")}
              </ButtonV2>
              <ButtonV2
                size="small"
                variant="ghost-muted"
                disabled={props.responding[item().requestID]}
                onClick={() => props.onRespond("always")}
              >
                {props.language.t("ops.attention.permission.allowSession")}
              </ButtonV2>
              <ButtonV2
                size="small"
                variant="ghost-muted"
                disabled={props.responding[item().requestID]}
                onClick={() => props.onRespond("reject")}
              >
                {props.language.t("ui.permission.deny")}
              </ButtonV2>
            </div>
          )}
        </Show>
        <Show when={props.item.type === "permission" || props.item.type === "question"}>
          <ButtonV2 size="small" variant="ghost-muted" onClick={props.onShare}>
            {props.language.t("ops.attention.action.sendToPhone")}
          </ButtonV2>
        </Show>
        <ButtonV2 size="small" variant="ghost-muted" onClick={props.onOpen}>
          {props.language.t("ops.attention.action.openSession")}
        </ButtonV2>
      </div>
    </div>
  )
}

function kindOf(item: Notification): InboxKind {
  if (item.type === "turn-complete") return "review"
  return item.type
}

function kindKey(kind: InboxKind) {
  if (kind === "permission") return "ops.attention.kind.permission" as const
  if (kind === "question") return "ops.attention.kind.question" as const
  if (kind === "error") return "ops.attention.kind.error" as const
  return "ops.attention.kind.review" as const
}

function kindIcon(kind: InboxKind) {
  if (kind === "permission") return "status" as const
  if (kind === "question") return "message" as const
  if (kind === "error") return "outline-xmark" as const
  return "review" as const
}

function actionKey(kind: InboxKind) {
  if (kind === "question") return "ops.attention.action.openQuestion" as const
  if (kind === "review") return "ops.attention.action.review" as const
  return "ops.attention.action.openSession" as const
}

function filterKey(label: "all" | "permissions" | "questions" | "errors" | "reviews") {
  if (label === "permissions") return "ops.attention.filter.permissions" as const
  if (label === "questions") return "ops.attention.filter.questions" as const
  if (label === "errors") return "ops.attention.filter.errors" as const
  if (label === "reviews") return "ops.attention.filter.reviews" as const
  return "ops.attention.filter.all" as const
}

function detailOf(item: Notification, language: ReturnType<typeof useLanguage>) {
  if (item.type === "permission" || item.type === "question") return item.detail
  if (item.type === "turn-complete") return language.t("ops.attention.review.detail")
  if (item.type !== "error") return language.t("ops.attention.error.detailFallback")
  const error = item.error
  if (!error) return language.t("ops.attention.error.detailFallback")
  if (typeof error === "string") return error
  const data = error.data as { message?: unknown } | undefined
  if (typeof data?.message === "string" && data.message) return data.message
  if ("name" in error && typeof error.name === "string") return error.name
  return language.t("ops.attention.error.detailFallback")
}
function sessionTitleOf(item: Notification) {
  // Every live notification carries its session title when it is recorded.
  // Older persisted entries may not, and the titlebar renders this dialog
  // outside the directory-scoped SDK provider, so fall back to the id rather
  // than reaching for a sync store that may not exist in this subtree.
  if ("title" in item && item.title) return item.title
  const id = item.session === "global" ? undefined : item.session
  if (!id) return item.directory ? directoryName(item.directory) : "—"
  return id
}

function directoryName(directory: string | undefined) {
  if (!directory) return "—"
  return directory.split(/[\\/]/).filter(Boolean).pop() ?? directory
}

function age(time: number, language: ReturnType<typeof useLanguage>) {
  const minutes = Math.floor((Date.now() - time) / 60_000)
  if (minutes < 1) return language.t("ops.attention.relative.justNow")
  if (minutes < 60) return language.t("ops.attention.relative.minutes", { count: String(minutes) })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return language.t("ops.attention.relative.hours", { count: String(hours) })
  return language.t("ops.attention.relative.days", { count: String(Math.floor(hours / 24)) })
}

function focusQuestionDock(attempt = 0) {
  requestAnimationFrame(() => {
    const dock = document.querySelector<HTMLElement>('[data-component="session-question-dock"]')
    const target = dock?.querySelector<HTMLElement>('[data-slot="question-option"], button')
    if (target) {
      target.focus()
      return
    }
    if (attempt < 180) focusQuestionDock(attempt + 1)
  })
}
