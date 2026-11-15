import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { SelectV2 } from "@opencode-ai/ui/v2/select-v2"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { useLanguage } from "@/context/language"
import { useNotification, type AttentionNotification, type Notification } from "@/context/notification"
import { useOpsClient } from "@/context/ops"
import { usePermission } from "@/context/permission"
import { useServer } from "@/context/server"
import { useServerSDK } from "@/context/server-sdk"
import { useServerSync } from "@/context/server-sync"
import { requestMessageScroll } from "@/pages/session/message-scroll-request"
import {
  filterInbox,
  groupInbox,
  inboxCounts,
  inboxKey,
  isBlocking,
  projectName,
  type InboxFilter,
  type InboxProjectGroup,
} from "@/utils/attention-inbox"
import { sessionHref } from "@/utils/session-route"
import { showToast } from "@/utils/toast"

const FILTERS: { id: InboxFilter; key: string }[] = [
  { id: "all", key: "ops.attention.filter.all" },
  { id: "permission", key: "ops.attention.filter.permissions" },
  { id: "question", key: "ops.attention.filter.questions" },
  { id: "error", key: "ops.attention.filter.errors" },
  { id: "completed", key: "ops.attention.filter.completed" },
]

type NeedsYouInboxProps = {
  variant?: "dialog" | "page"
  onNavigate?: () => void
}

export function NeedsYouInbox(props: NeedsYouInboxProps) {
  const language = useLanguage()
  const notification = useNotification()
  const permission = usePermission()
  const ops = useOpsClient()
  const server = useServer()
  const sdk = useServerSDK()
  const sync = useServerSync()
  const navigate = useNavigate()
  const compact = () => (props.variant ?? "page") === "dialog"

  const [filter, setFilter] = createSignal<InboxFilter>("all")
  const [query, setQuery] = createSignal("")
  const [project, setProject] = createSignal<string | undefined>()
  const [session, setSession] = createSignal<string | undefined>()
  const [active, setActive] = createSignal(0)
  const [now, setNow] = createSignal(Date.now())
  const [responding, setResponding] = createStore<Record<string, boolean | undefined>>({})
  let listRef: HTMLDivElement | undefined
  let searchRef: HTMLDivElement | undefined

  const items = createMemo(() => notification.inbox.list())
  const scoped = createMemo(() =>
    filterInbox(items(), { filter: "all", query: query(), directory: project(), session: session() }),
  )
  const counts = createMemo(() => inboxCounts(scoped()))
  const filtered = createMemo(() =>
    filterInbox(items(), { filter: filter(), query: query(), directory: project(), session: session() }),
  )
  const groups = createMemo(() => groupInbox(filtered()))
  const flat = createMemo(() =>
    compact() ? filtered() : groups().flatMap((group) => group.sessions.flatMap((entry) => entry.items)),
  )
  const activeItem = createMemo(() => flat()[active()])
  const activeKey = createMemo(() => {
    const item = activeItem()
    return item ? inboxKey(item) : undefined
  })
  const projects = createMemo(() => [...new Set(items().flatMap((item) => (item.directory ? [item.directory] : [])))])
  const sessions = createMemo(() => [
    ...new Set(
      items()
        .filter((item) => !project() || item.directory === project())
        .flatMap((item) => (item.session && item.session !== "global" ? [item.session] : [])),
    ),
  ])
  const sessionLabels = createMemo(
    () =>
      new Map(
        items().flatMap((item) =>
          item.session && item.session !== "global" ? [[item.session, sessionTitleOf(item)] as const] : [],
        ),
      ),
  )

  createEffect(
    on([filter, query, project, session], () => {
      setActive(0)
    }),
  )
  createEffect(() => {
    const count = flat().length
    if (active() < count) return
    setActive(Math.max(0, count - 1))
  })

  onMount(() => {
    void notification.inbox.reconcile()
    requestAnimationFrame(() => listRef?.focus())
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    onCleanup(() => clearInterval(timer))
  })

  const scrollActive = () => {
    requestAnimationFrame(() => {
      listRef?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" })
    })
  }

  const move = (delta: -1 | 1) => {
    const count = flat().length
    if (count === 0) return
    setActive((index) => (index + delta + count) % count)
    scrollActive()
  }

  const changeFilter = (next: InboxFilter) => {
    setFilter(next)
    requestAnimationFrame(() => listRef?.focus())
  }

  const markViewed = (item: Notification) => {
    if (item.session && item.session !== "global") notification.session.markViewed(item.session)
    else if (item.directory) notification.project.markViewed(item.directory)
  }

  const open = async (item: Notification | undefined) => {
    if (!item) return
    markViewed(item)
    props.onNavigate?.()
    if (!item.session || item.session === "global") {
      if (item.directory) navigate(`/${base64Encode(item.directory)}`)
      return
    }
    try {
      // A persisted row can outlive its session. Verify before opening a tab
      // that would only render "session cannot be found".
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
    if (item.type === "question") focusQuestionDock()
  }

  const jump = (item: Notification | undefined) => {
    if (!item?.session || (item.type !== "permission" && item.type !== "question") || !item.messageID) return
    markViewed(item)
    const handled = requestMessageScroll(item.session, item.messageID)
    props.onNavigate?.()
    if (handled) return
    navigate(`${sessionHref(server.key, item.session)}#message-${item.messageID}`)
  }

  const finishResponse = (requestID: string) => {
    window.setTimeout(() => {
      if (responding[requestID]) setResponding(requestID, false)
    }, 4_000)
  }

  const respond = (item: AttentionNotification, response: "once" | "always" | "reject") => {
    if (item.type !== "permission" || !item.session || responding[item.requestID]) return
    setResponding(item.requestID, true)
    permission.respond({
      sessionID: item.session,
      permissionID: item.requestID,
      response,
      directory: item.directory,
    })
    finishResponse(item.requestID)
  }

  const answer = (item: AttentionNotification, option: string) => {
    if (item.type !== "question" || !item.session || item.questionCount !== 1 || responding[item.requestID]) return
    setResponding(item.requestID, true)
    void sdk()
      .api.question.reply({ sessionID: item.session, requestID: item.requestID, answers: [[option]] })
      .catch((error) => {
        setResponding(item.requestID, false)
        showToast({
          variant: "error",
          title: language.t("common.requestFailed"),
          description: error instanceof Error ? error.message : String(error),
        })
      })
    finishResponse(item.requestID)
  }

  const rejectQuestion = (item: AttentionNotification) => {
    if (item.type !== "question" || !item.session || responding[item.requestID]) return
    setResponding(item.requestID, true)
    void sdk()
      .api.question.reject({ sessionID: item.session, requestID: item.requestID })
      .catch((error) => {
        setResponding(item.requestID, false)
        showToast({
          variant: "error",
          title: language.t("common.requestFailed"),
          description: error instanceof Error ? error.message : String(error),
        })
      })
    finishResponse(item.requestID)
  }

  const share = async (item: AttentionNotification) => {
    if (!item.session) return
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
        ...(item.type === "permission"
          ? { action: [item.detail, ...(item.patterns ?? [])].filter(Boolean).join(" · ") }
          : { question: item.detail }),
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
    if (event.altKey) {
      const digit = /^[1-5]$/.test(event.key)
        ? Number(event.key)
        : /^Digit[1-5]$/.test(event.code)
          ? Number(event.code.slice(-1))
          : undefined
      if (digit !== undefined) {
        event.preventDefault()
        changeFilter(FILTERS[digit - 1].id)
        return
      }
    }
    if (event.key === "/") {
      event.preventDefault()
      searchRef?.querySelector("input")?.focus()
      return
    }
    if (event.key === "ArrowDown" || event.key === "j") {
      event.preventDefault()
      move(1)
      return
    }
    if (event.key === "ArrowUp" || event.key === "k") {
      event.preventDefault()
      move(-1)
      return
    }
    if (event.key === "Enter") {
      event.preventDefault()
      void open(activeItem())
      return
    }
    const selected = activeItem()
    if (!selected || event.metaKey || event.ctrlKey || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === "r" && !isBlocking(selected)) {
      event.preventDefault()
      notification.inbox.markRead(selected)
      return
    }
    if (selected.type === "permission") {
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
      return
    }
    if (selected.type !== "question") return
    if (key === "x") {
      event.preventDefault()
      rejectQuestion(selected)
      return
    }
    if (!/^[1-9]$/.test(key)) return
    const option = selected.options?.[Number(key) - 1]
    if (!option) return
    event.preventDefault()
    answer(selected, option)
  }

  const renderRow = (item: Notification) => (
    <NeedsYouRow
      item={item}
      compact={compact()}
      now={now()}
      active={activeKey() === inboxKey(item)}
      responding={responding}
      language={language}
      sessionTitle={sessionTitleOf(item)}
      onActivate={() => setActive(flat().findIndex((entry) => entry === item))}
      onOpen={() => void open(item)}
      onJump={() => jump(item)}
      onRespond={(response) => {
        if (item.type === "permission" || item.type === "question") respond(item, response)
      }}
      onAnswer={(option) => {
        if (item.type === "permission" || item.type === "question") answer(item, option)
      }}
      onReject={() => {
        if (item.type === "permission" || item.type === "question") rejectQuestion(item)
      }}
      onShare={() => {
        if (item.type === "permission" || item.type === "question") void share(item)
      }}
      onMarkRead={() => notification.inbox.markRead(item)}
    />
  )

  const renderGroups = (list: InboxProjectGroup[]) => (
    <For each={list}>
      {(projectGroup) => (
        <section class="flex flex-col gap-1" role="presentation">
          <div role="presentation" class="flex min-w-0 items-center gap-2 px-2 pb-1 pt-3 text-[12px] font-[530] text-v2-text-text-faint">
            <span class="min-w-0 truncate">{projectGroup.name}</span>
            <span class="tabular-nums">{projectGroup.items.length}</span>
          </div>
          <For each={projectGroup.sessions}>
            {(sessionGroup) => (
              <div class="flex flex-col gap-1" role="presentation">
                <div role="presentation" class="flex min-w-0 items-center gap-2 px-2 pt-1 text-[13px] font-[440] text-v2-text-text-muted">
                  <span class="min-w-0 truncate">{sessionGroup.title}</span>
                  <span class="tabular-nums text-v2-text-text-faint">{sessionGroup.items.length}</span>
                </div>
                <For each={sessionGroup.items}>{(item) => renderRow(item)}</For>
              </div>
            )}
          </For>
        </section>
      )}
    </For>
  )

  const renderList = () => (
    <div
      ref={(element) => {
        listRef = element
      }}
      data-slot="needs-you-list"
      class="flex flex-col gap-1 px-2 pb-3 outline-none [scrollbar-width:none] focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)] [&::-webkit-scrollbar]:hidden"
      classList={{
        "min-h-0 flex-1 overflow-y-auto": compact(),
      }}
      role="list"
      aria-label={language.t("ops.attention.inbox.title")}
      tabindex="0"
      onKeyDown={handleKeyDown}
    >
      <Show
        when={filtered().length > 0}
        fallback={
          <NeedsYouEmpty
            filtered={items().length > 0 && (filter() !== "all" || query().length > 0 || !!project() || !!session())}
            language={language}
          />
        }
      >
        <Show when={compact()} fallback={renderGroups(groups())}>
          <For each={filtered()}>{(item) => renderRow(item)}</For>
        </Show>
      </Show>
    </div>
  )

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex shrink-0 flex-col gap-2 px-4 pb-2">
        <div class="flex flex-wrap items-center gap-2">
          <div
            ref={(element) => {
              searchRef = element
            }}
            class="min-w-40 flex-1"
          >
            <TextInputV2
              class="!w-full"
              value={query()}
              placeholder={language.t("ops.attention.inbox.searchPlaceholder")}
              leadingIcon={<IconV2 name="magnifying-glass" size="small" />}
              showClearButton={query().length > 0}
              onClearClick={() => setQuery("")}
              onInput={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault()
                  if (query()) {
                    setQuery("")
                    return
                  }
                  listRef?.focus()
                  return
                }
                if (event.key === "ArrowDown" || event.key === "Enter") {
                  event.preventDefault()
                  listRef?.focus()
                  if (event.key === "Enter") void open(activeItem())
                }
              }}
              aria-label={language.t("ops.attention.inbox.searchPlaceholder")}
            />
          </div>
          <Show when={!compact()}>
            <SelectV2
              class="!w-36 shrink-0"
              options={projects()}
              current={project()}
              value={(value) => value}
              label={projectName}
              placeholder={language.t("ops.attention.inbox.allProjects")}
              onSelect={(value) => {
                setProject(value ?? undefined)
                setSession(undefined)
              }}
              aria-label={language.t("ops.attention.inbox.projectFilter")}
            />
            <SelectV2
              class="!w-40 shrink-0"
              options={sessions()}
              current={session()}
              value={(value) => value}
              label={(value) => sessionLabels().get(value) ?? value}
              placeholder={language.t("ops.attention.inbox.allSessions")}
              onSelect={(value) => setSession(value ?? undefined)}
              aria-label={language.t("ops.attention.inbox.sessionFilter")}
            />
          </Show>
        </div>
        <div
          class="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={language.t("ops.attention.inbox.title")}
        >
          <For each={FILTERS}>
            {(entry) => (
              <button
                type="button"
                aria-pressed={filter() === entry.id}
                data-active={filter() === entry.id ? "" : undefined}
                class="flex h-7 items-center gap-1.5 rounded-[5px] px-2 text-[12px] font-[440] text-v2-text-text-muted outline-none transition-colors duration-150 ease-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)] data-[active]:bg-v2-background-bg-layer-02 data-[active]:font-[530] data-[active]:text-v2-text-text-base motion-reduce:transition-none"
                onClick={() => changeFilter(entry.id)}
              >
                {language.t(entry.key)}
                <span class="tabular-nums text-v2-text-text-faint">{counts()[entry.id]}</span>
              </button>
            )}
          </For>
          <Show when={!compact()}>
            <span class="ms-auto hidden pe-2 text-[12px] text-v2-text-text-faint md:inline">
              {language.t("ops.attention.inbox.hintPage")}
            </span>
          </Show>
        </div>
      </div>
      {renderList()}
    </div>
  )
}

function NeedsYouRow(props: {
  item: Notification
  compact: boolean
  now: number
  active: boolean
  responding: Record<string, boolean | undefined>
  language: ReturnType<typeof useLanguage>
  sessionTitle: string
  onActivate: () => void
  onOpen: () => void
  onJump: () => void
  onRespond: (response: "once" | "always" | "reject") => void
  onAnswer: (option: string) => void
  onReject: () => void
  onShare: () => void
  onMarkRead: () => void
}) {
  const blocking = () => isBlocking(props.item)
  const attention = () => (blocking() ? (props.item as AttentionNotification) : undefined)
  const permission = () => (props.item.type === "permission" ? props.item : undefined)
  const question = () => (props.item.type === "question" ? props.item : undefined)
  const busy = () => {
    const item = attention()
    return item ? !!props.responding[item.requestID] : false
  }
  const detail = () => detailOf(props.item, props.language)
  const age = () => ageLabel(props.item, props.now, props.language)
  const id = () => `needs-you-${inboxKey(props.item).replace(/[^a-zA-Z0-9_-]/g, "-")}`

  return (
    <div
      id={id()}
      role="listitem"
      aria-current={props.active ? "true" : undefined}
      data-active={props.active ? "" : undefined}
      data-slot="needs-you-row"
      class="group flex min-w-0 flex-col gap-2 rounded-[6px] px-2 py-2 transition-colors duration-150 ease-out hover:bg-v2-overlay-simple-overlay-hover data-[active]:bg-v2-background-bg-layer-02 data-[active]:[box-shadow:inset_0_0_0_0.5px_var(--v2-border-border-muted)] motion-reduce:transition-none"
      onMouseMove={(event) => {
        if (event.movementX === 0 && event.movementY === 0) return
        props.onActivate()
      }}
    >
      <button
        type="button"
        class="flex min-w-0 flex-col gap-1 text-start outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)]"
        onClick={props.onOpen}
        onFocus={props.onActivate}
      >
        <span class="flex min-w-0 items-center gap-2">
          <span class="flex shrink-0 items-center gap-1.5 text-[12px] font-[530] text-v2-text-text-muted">
            <IconV2 name={kindIcon(props.item)} />
            {kindLabel(props.item, props.language)}
          </span>
          <Show when={props.compact}>
            <span class="min-w-0 flex-1 truncate text-[13px] font-[440] leading-5 text-v2-text-text-base">
              {props.sessionTitle}
            </span>
            <span class="max-w-32 shrink-0 truncate text-[12px] text-v2-text-text-faint">
              {projectName(props.item.directory)}
            </span>
          </Show>
          <span class="ms-auto shrink-0 text-[12px] tabular-nums text-v2-text-text-faint">{age()}</span>
        </span>
        <span class="line-clamp-1 break-words text-[12px] font-[440] leading-4 text-v2-text-text-muted">
          {detail()}
        </span>
        <Show when={question() && (question()?.questionCount ?? 1) > 1}>
          <span class="text-[12px] leading-4 text-v2-text-text-faint">
            {props.language.t("ops.attention.inbox.questionMultiple", {
              count: String(question()?.questionCount ?? 1),
            })}
          </span>
        </Show>
      </button>
      <div class="flex flex-wrap items-center gap-1.5">
        <Show
          when={permission()}
          fallback={
            <Show
              when={question()}
              fallback={
                <>
                  <ButtonV2 size="small" variant="ghost-muted" onClick={props.onOpen}>
                    {props.language.t(
                      props.item.session && props.item.session !== "global"
                        ? "ops.attention.action.openSession"
                        : "ops.attention.action.openProject",
                    )}
                  </ButtonV2>
                  <Show when={!blocking()}>
                    <ButtonV2 size="small" variant="ghost-muted" onClick={props.onMarkRead}>
                      {props.language.t("ops.attention.inbox.markRead")}
                    </ButtonV2>
                  </Show>
                </>
              }
            >
              {(item) => (
                <>
                  <Show
                    when={item().questionCount === 1 && item().options?.length}
                    fallback={
                      <ButtonV2 size="small" variant="ghost-muted" onClick={props.onOpen}>
                        {props.language.t("ops.attention.action.openQuestion")}
                      </ButtonV2>
                    }
                  >
                    <For each={item().options}>
                      {(option, index) => (
                        <ButtonV2
                          size="small"
                          variant="ghost-muted"
                          class="max-w-56 truncate"
                          disabled={busy()}
                          onClick={() => props.onAnswer(option)}
                          aria-label={props.language.t("ops.attention.inbox.answerOption", {
                            option,
                            index: String(index() + 1),
                          })}
                        >
                          {option}
                        </ButtonV2>
                      )}
                    </For>
                  </Show>
                  <ButtonV2 size="small" variant="ghost-muted" disabled={busy()} onClick={props.onReject}>
                    {props.language.t("ops.attention.action.rejectQuestion")}
                  </ButtonV2>
                </>
              )}
            </Show>
          }
        >
          {(item) => (
            <>
              <ButtonV2 size="small" variant="ghost-muted" disabled={busy()} onClick={() => props.onRespond("once")}>
                {props.language.t("ui.permission.allowOnce")}
              </ButtonV2>
              <ButtonV2 size="small" variant="ghost-muted" disabled={busy()} onClick={() => props.onRespond("always")}>
                {props.language.t("ops.attention.permission.allowSession")}
              </ButtonV2>
              <ButtonV2 size="small" variant="ghost-muted" disabled={busy()} onClick={() => props.onRespond("reject")}>
                {props.language.t("ui.permission.deny")}
              </ButtonV2>
            </>
          )}
        </Show>
        <Show when={blocking()}>
          <ButtonV2 size="small" variant="ghost-muted" onClick={props.onOpen}>
            {props.language.t("ops.attention.action.openSession")}
          </ButtonV2>
          <Show when={attention()?.messageID}>
            <ButtonV2 size="small" variant="ghost-muted" onClick={props.onJump}>
              {props.language.t("ops.attention.inbox.jumpToMessage")}
            </ButtonV2>
          </Show>
          <ButtonV2 size="small" variant="ghost-muted" onClick={props.onShare}>
            {props.language.t("ops.attention.action.sendToPhone")}
          </ButtonV2>
        </Show>
      </div>
    </div>
  )
}

function NeedsYouEmpty(props: { filtered: boolean; language: ReturnType<typeof useLanguage> }) {
  return (
    <div class="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-16 text-center" role="status">
      <span class="flex size-9 items-center justify-center rounded-full bg-v2-background-bg-layer-02 text-v2-icon-icon-muted">
        <IconV2 name={props.filtered ? "magnifying-glass" : "check"} />
      </span>
      <span class="text-[13px] font-[530] text-v2-text-text-base">
        {props.language.t(props.filtered ? "ops.attention.inbox.emptyFiltered" : "ops.attention.inbox.empty")}
      </span>
      <span class="max-w-64 text-[12px] leading-4 text-v2-text-text-faint">
        {props.language.t(
          props.filtered ? "ops.attention.inbox.emptyFilteredDescription" : "ops.attention.inbox.emptyDescription",
        )}
      </span>
    </div>
  )
}

function kindLabel(item: Notification, language: ReturnType<typeof useLanguage>) {
  if (item.type === "permission") return language.t("ops.attention.kind.permission")
  if (item.type === "question") return language.t("ops.attention.kind.question")
  if (item.type === "error") return language.t("ops.attention.kind.error")
  return language.t("ops.attention.kind.completed")
}

function kindIcon(item: Notification) {
  if (item.type === "permission") return "status" as const
  if (item.type === "question") return "message" as const
  if (item.type === "error") return "outline-xmark" as const
  return "review" as const
}

function detailOf(item: Notification, language: ReturnType<typeof useLanguage>) {
  if (item.type === "permission" || item.type === "question") return item.detail
  if (item.type === "turn-complete") return language.t("ops.attention.review.detail")
  if (item.type !== "error") return language.t("ops.attention.error.detailFallback")
  if (!item.error) return language.t("ops.attention.error.detailFallback")
  if (typeof item.error === "string") return item.error
  const data = item.error.data as { message?: unknown } | undefined
  if (typeof data?.message === "string" && data.message) return data.message
  if ("name" in item.error && typeof item.error.name === "string") return item.error.name
  return language.t("ops.attention.error.detailFallback")
}

function sessionTitleOf(item: Notification) {
  if (item.title) return item.title
  if (item.session && item.session !== "global") return item.session
  return projectName(item.directory)
}

function ageLabel(item: Notification, now: number, language: ReturnType<typeof useLanguage>) {
  const minutes = Math.max(0, Math.floor((now - item.time) / 60_000))
  const blocking = isBlocking(item)
  if (minutes < 1) {
    return language.t(blocking ? "ops.attention.age.waitingNow" : "ops.attention.relative.justNow")
  }
  if (minutes < 60) {
    return language.t(blocking ? "ops.attention.age.waitingMinutes" : "ops.attention.relative.minutes", {
      count: String(minutes),
    })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return language.t(blocking ? "ops.attention.age.waitingHours" : "ops.attention.relative.hours", {
      count: String(hours),
    })
  }
  return language.t(blocking ? "ops.attention.age.waitingDays" : "ops.attention.relative.days", {
    count: String(Math.floor(hours / 24)),
  })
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
