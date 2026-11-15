import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { useLocation, useNavigate, useParams } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { DialogBody, DialogFooter, DialogHeader, DialogTitleGroup, DialogV2 } from "@opencode-ai/ui/v2/dialog-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { useServer } from "@/context/server"
import { useSync } from "@/context/sync"
import { sessionHref } from "@/utils/session-route"
import { requestMessageScroll } from "@/pages/session/message-scroll-request"
import { buildActionIndex, type ActionIndexEntry, type ActionIndexKind } from "./action-index"

const FILTERS = ["all", "prompts", "replies", "tools", "receipts"] as const
type Filter = (typeof FILTERS)[number]

const GROUPS: { kind: ActionIndexKind; label: "prompts" | "replies" | "tools" | "receipts" }[] = [
  { kind: "prompt", label: "prompts" },
  { kind: "receipt", label: "receipts" },
  { kind: "reply", label: "replies" },
  { kind: "tool", label: "tools" },
]

/**
 * The wider search surface behind Mod+Alt+G. Prompts, assistant replies, tool
 * calls and receipt summaries are indexed from the sessions already loaded in
 * this directory; selecting a result opens the session and jumps to the user
 * message the result belongs to.
 */
export function DialogFindAnything() {
  const dialog = useDialog()
  const language = useLanguage()
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams()
  const server = useServer()
  const sync = useSync()
  const notification = useNotification()
  const [query, setQuery] = createSignal("")
  const [filter, setFilter] = createSignal<Filter>("all")
  const [active, setActive] = createSignal(0)
  let resultsRef: HTMLDivElement | undefined

  const index = createMemo(() => {
    const messages = sync().data.message
    const decisions = Object.fromEntries(
      Object.keys(messages).map((sessionID) => [sessionID, notification.inbox.decisions(sessionID)]),
    )
    const sessionTitles = Object.fromEntries(
      Object.keys(messages).map((sessionID) => [sessionID, sync().session.get(sessionID)?.title]),
    )
    return buildActionIndex({
      messages,
      parts: sync().data.part,
      decisions,
      sessionTitles,
    })
  })

  const counts = createMemo(() => {
    const next: Record<Filter, number> = {
      all: index().length,
      prompts: 0,
      replies: 0,
      tools: 0,
      receipts: 0,
    }
    index().forEach((entry) => {
      if (entry.kind === "prompt") next.prompts += 1
      if (entry.kind === "reply") next.replies += 1
      if (entry.kind === "tool") next.tools += 1
      if (entry.kind === "receipt") next.receipts += 1
    })
    return next
  })

  const filtered = createMemo(() => {
    const needle = query().trim().toLowerCase()
    const tokens = needle.split(/\s+/).filter(Boolean)
    const selected = filter()
    const matches = index().filter((entry) => {
      if (selected !== "all" && !filterMatches(entry, selected)) return false
      if (tokens.length === 0) return true
      const haystack = [entry.text, entry.parentText, entry.detail, entry.tool, entry.sessionTitle]
        .filter((value): value is string => typeof value === "string")
        .join(" ")
        .toLowerCase()
      return tokens.every((token) => haystack.includes(token))
    })
    // An empty search is a recent-work view, not a dump of every loaded part.
    return matches.slice(0, tokens.length > 0 ? 400 : 80)
  })

  const groups = createMemo(() => {
    let offset = 0
    return GROUPS.flatMap((group) => {
      const entries = filtered().filter((entry) => entry.kind === group.kind)
      if (entries.length === 0) return []
      const result = { ...group, entries, offset }
      offset += entries.length
      return [result]
    })
  })

  const activeEntry = createMemo(() => filtered()[active()])

  createEffect(
    on([query, filter], () => {
      setActive(0)
    }),
  )

  const move = (delta: -1 | 1) => {
    const count = filtered().length
    if (count === 0) return
    setActive((index) => (index + delta + count) % count)
    requestAnimationFrame(() => {
      resultsRef?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" })
    })
  }

  const select = (entry: ActionIndexEntry | undefined) => {
    if (!entry) return
    dialog.close()
    const hash = `#message-${entry.parentMessageID}`
    if (entry.sessionID === params.id) {
      if (params.id && requestMessageScroll(params.id, entry.parentMessageID)) return
      navigate(`${location.pathname}${location.search}${hash}`, { replace: true })
      return
    }
    navigate(`${sessionHref(server.key, entry.sessionID)}${hash}`)
  }

  const handleKeyDown = (event: KeyboardEvent) => {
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
      select(activeEntry())
      return
    }
    if (event.key === "Escape") {
      event.preventDefault()
      dialog.close()
    }
  }

  return (
    <DialogV2 size="large">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("ops.attention.find.title")}
          description={language.t("ops.attention.find.description")}
        />
      </DialogHeader>
      <DialogBody class="min-h-0 gap-0">
        <div class="flex shrink-0 flex-col gap-2 px-4 pb-2">
          <TextInputV2
            autofocus
            appearance="large"
            autocomplete="off"
            spellcheck={false}
            value={query()}
            placeholder={language.t("ops.attention.find.placeholder")}
            leadingIcon={<IconV2 name="magnifying-glass" size="small" />}
            showClearButton={query().length > 0}
            onClearClick={() => setQuery("")}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
          />
          <div class="flex flex-wrap gap-1" role="tablist" aria-label={language.t("ops.attention.find.title")}>
            <For each={FILTERS}>
              {(item) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter() === item}
                  data-active={filter() === item ? "" : undefined}
                  class="flex h-6 items-center gap-1.5 rounded-[5px] px-2 text-[11px] font-[440] tracking-[-0.04px] text-v2-text-text-muted outline-none transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover data-[active]:bg-v2-background-bg-layer-03 data-[active]:font-[530] data-[active]:text-v2-text-text-base"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setFilter(item)}
                >
                  {language.t(filterLabel(item))}
                  <span class="text-v2-text-text-faint">{counts()[item]}</span>
                </button>
              )}
            </For>
          </div>
        </div>
        <ScrollView
          class="min-h-0 flex-1"
          viewportRef={(element) => {
            resultsRef = element
          }}
        >
          <div class="flex flex-col gap-3 px-3 pb-3" role="listbox">
            <Show
              when={filtered().length > 0}
              fallback={
                <div class="px-3 py-8 text-center text-[12px] font-[440] text-v2-text-text-faint">
                  {language.t("ops.attention.find.empty")}
                </div>
              }
            >
              <For each={groups()}>
                {(group) => (
                  <div class="flex flex-col gap-0.5" data-slot="find-anything-group">
                    <div class="px-2 pb-1 pt-1 text-[11px] font-[530] tracking-[-0.04px] text-v2-text-text-faint">
                      {language.t(groupLabel(group.label))}
                    </div>
                    <For each={group.entries}>
                      {(entry, index) => (
                        <FindRow
                          entry={entry}
                          active={activeEntry()?.id === entry.id}
                          language={language}
                          onActive={() => setActive(group.offset + index())}
                          onSelect={() => select(entry)}
                        />
                      )}
                    </For>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </ScrollView>
      </DialogBody>
      <DialogFooter>
        <div class="flex w-full items-center justify-between gap-4 text-[11px] font-[440] text-v2-text-text-faint">
          <span>
            {language.t("ops.attention.find.resultCount", {
              count: String(filtered().length),
            })}
          </span>
          <span>{language.t("ops.attention.find.hint")}</span>
        </div>
      </DialogFooter>
    </DialogV2>
  )
}

function FindRow(props: {
  entry: ActionIndexEntry
  active: boolean
  language: ReturnType<typeof useLanguage>
  onActive: () => void
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={props.active}
      data-active={props.active ? "" : undefined}
      class="group flex min-w-0 flex-col gap-1 rounded-[6px] px-2 py-1.5 text-left outline-none transition-colors hover:bg-v2-background-bg-layer-01 focus-visible:bg-v2-background-bg-layer-01 data-[active]:bg-v2-background-bg-layer-02"
      onMouseMove={(event) => {
        if (event.movementX === 0 && event.movementY === 0) return
        props.onActive()
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onSelect}
    >
      <span class="flex min-w-0 items-center gap-2">
        <IconV2
          name={kindIcon(props.entry)}
          size="small"
          class="shrink-0 text-v2-icon-icon-muted group-data-[active]:text-v2-icon-icon-base"
        />
        <span class="min-w-0 flex-1 truncate text-[12px] font-[440] leading-4 text-v2-text-text-base">
          {props.entry.snippet}
        </span>
        <Show when={props.entry.error}>
          <span class="shrink-0 text-[10px] font-[530] text-v2-state-fg-danger">
            {props.language.t("ops.attention.find.tool.error")}
          </span>
        </Show>
        <Show when={props.entry.sessionTitle && props.entry.sessionID}>
          <span class="max-w-32 shrink-0 truncate text-[10px] font-[440] text-v2-text-text-faint">
            {props.entry.sessionTitle}
          </span>
        </Show>
        <span class="shrink-0 text-[10px] font-[440] text-v2-text-text-faint">{timeLabel(props.entry.time)}</span>
      </span>
      <Show when={props.entry.kind !== "prompt" && props.entry.parentText}>
        <span class="truncate pl-6 text-[11px] font-[440] leading-4 text-v2-text-text-faint">
          {props.language.t("ops.attention.find.parent", { text: props.entry.parentText })}
        </span>
      </Show>
      <Show when={props.entry.kind === "receipt" && props.entry.fileCount !== undefined}>
        <span class="truncate pl-6 text-[10px] font-[440] leading-4 text-v2-text-text-faint">
          {props.language.t("ops.attention.find.receiptDetail", {
            files: String(props.entry.fileCount ?? 0),
            actions: String(props.entry.toolCount ?? 0),
          })}
        </span>
      </Show>
      <Show when={props.entry.detail}>
        <span class="truncate pl-6 text-[10px] font-[440] leading-4 text-v2-text-text-faint">
          {props.entry.detail}
        </span>
      </Show>
    </button>
  )
}

function filterMatches(entry: ActionIndexEntry, filter: Exclude<Filter, "all">) {
  if (filter === "prompts") return entry.kind === "prompt"
  if (filter === "replies") return entry.kind === "reply"
  if (filter === "tools") return entry.kind === "tool"
  return entry.kind === "receipt"
}

function filterLabel(filter: Filter) {
  if (filter === "prompts") return "ops.attention.find.filter.prompts" as const
  if (filter === "replies") return "ops.attention.find.filter.replies" as const
  if (filter === "tools") return "ops.attention.find.filter.tools" as const
  if (filter === "receipts") return "ops.attention.find.filter.receipts" as const
  return "ops.attention.find.filter.all" as const
}

function groupLabel(label: "prompts" | "replies" | "tools" | "receipts") {
  if (label === "prompts") return "ops.attention.find.group.prompts" as const
  if (label === "replies") return "ops.attention.find.group.replies" as const
  if (label === "tools") return "ops.attention.find.group.tools" as const
  return "ops.attention.find.group.receipts" as const
}

function kindIcon(entry: ActionIndexEntry) {
  if (entry.kind === "prompt") return "message" as const
  if (entry.kind === "receipt") return "status" as const
  if (entry.kind === "reply") return "message" as const
  if (entry.toolKind === "shell") return "monitor" as const
  if (entry.toolKind === "edit") return "edit" as const
  if (entry.toolKind === "browser") return "monitor" as const
  if (entry.toolKind === "computer") return "status" as const
  return "settings-gear" as const
}

function timeLabel(time: number) {
  return new Date(time).toLocaleTimeString(undefined, { timeStyle: "short" })
}
