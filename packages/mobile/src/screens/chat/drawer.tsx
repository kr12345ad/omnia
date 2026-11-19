import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"
import type { SessionSummary } from "../../api"
import { Icon } from "../../components/icons"
import { Spinner } from "../../components/ui"

const groups = ["Today", "Yesterday", "Previous 7 days", "Older"] as const
type Group = (typeof groups)[number]

export function ChatDrawer(props: {
  open: boolean
  sessions: SessionSummary[]
  currentID?: string
  loading: boolean
  onClose: () => void
  onSelect: (sessionID: string) => void
  onNew: () => void
  onSettings: () => void
}) {
  const [query, setQuery] = createSignal("")

  createEffect(() => {
    if (!props.open) setQuery("")
  })

  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && props.open) props.onClose()
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  const filtered = createMemo(() => {
    const value = query().trim().toLowerCase()
    return props.sessions
      .filter((session) => !value || session.title.toLowerCase().includes(value))
      .slice()
      .sort((a, b) => b.updated - a.updated)
  })

  const grouped = createMemo(() => {
    const buckets = new Map<Group, SessionSummary[]>()
    for (const session of filtered()) {
      const group = bucketFor(session.updated)
      const list = buckets.get(group)
      if (list) list.push(session)
      else buckets.set(group, [session])
    }
    return groups.flatMap((label) => {
      const items = buckets.get(label)
      return items ? [{ label, items }] : []
    })
  })

  return (
    <Portal>
      <Show when={props.open}>
        <div class="chat-drawer-overlay" role="presentation" onClick={() => props.onClose()}>
          <aside
            class="chat-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Sessions"
            onClick={(event) => event.stopPropagation()}
          >
            <div class="chat-drawer-head">
              <span class="chat-drawer-brand">Omnia</span>
              <button
                type="button"
                class="m-icon-button chat-drawer-close"
                aria-label="Close sessions"
                title="Close sessions"
                onClick={() => props.onClose()}
              >
                <Icon name="close" size={20} />
              </button>
            </div>

            <div class="chat-drawer-body">
              <button type="button" class="chat-drawer-new" onClick={() => props.onNew()}>
                <span class="chat-drawer-new-icon">
                  <Icon name="compose" size={20} />
                </span>
                <span>New session</span>
              </button>

              <div class="m-search chat-drawer-search">
                <Icon name="search" size={18} />
                <input
                  type="text"
                  inputmode="search"
                  placeholder="Search sessions"
                  aria-label="Search sessions"
                  autocomplete="off"
                  autocapitalize="none"
                  spellcheck={false}
                  value={query()}
                  onInput={(event) => setQuery(event.currentTarget.value)}
                />
                <Show when={query()}>
                  <button
                    type="button"
                    class="chat-search-clear"
                    aria-label="Clear search"
                    title="Clear search"
                    onClick={() => setQuery("")}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </Show>
              </div>

              <div class="chat-drawer-list">
                <Show
                  when={props.loading && props.sessions.length === 0}
                  fallback={
                    <Show
                      when={grouped().length > 0}
                      fallback={
                        <div class="chat-drawer-empty">
                          {props.sessions.length === 0 ? "No sessions yet" : "No sessions found"}
                        </div>
                      }
                    >
                      <For each={grouped()}>
                        {(group) => (
                          <>
                            <div class="m-section chat-drawer-section">{group.label}</div>
                            <For each={group.items}>
                              {(session) => (
                                <button
                                  type="button"
                                  class="chat-drawer-session"
                                  data-active={session.id === props.currentID ? "true" : undefined}
                                  aria-current={session.id === props.currentID ? "true" : undefined}
                                  title={session.title}
                                  onClick={() => props.onSelect(session.id)}
                                >
                                  <span class="chat-drawer-session-title">{session.title}</span>
                                </button>
                              )}
                            </For>
                          </>
                        )}
                      </For>
                    </Show>
                  }
                >
                  <div class="chat-drawer-loading">
                    <Spinner />
                    <span>Loading sessions</span>
                  </div>
                </Show>
              </div>

              <div class="chat-drawer-foot">
                <button type="button" class="chat-drawer-settings" onClick={() => props.onSettings()}>
                  <span class="chat-drawer-settings-icon">
                    <Icon name="settings" size={19} />
                  </span>
                  <span class="chat-drawer-settings-label">Settings</span>
                  <span class="m-row-chevron">
                    <Icon name="chevronRight" size={17} />
                  </span>
                </button>
              </div>
            </div>
          </aside>
        </div>
      </Show>
    </Portal>
  )
}

function bucketFor(updated: number): Group {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const yesterday = today - 86_400_000
  if (updated >= today) return "Today"
  if (updated >= yesterday) return "Yesterday"
  if (updated >= today - 6 * 86_400_000) return "Previous 7 days"
  return "Older"
}
