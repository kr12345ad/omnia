import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  untrack,
} from "solid-js"
import type { ToolPart } from "@opencode-ai/sdk/v2/client"
import { Icon } from "@/components/icons"
import {
  isToolRunning,
  toolDisplay,
  toolGroupLabel,
  toolInputText,
  toolPreview,
  toolResultText,
  toolStatusLabel,
} from "./tool-labels"

export function ToolGroup(props: { tools: ToolPart[] }) {
  const [open, setOpen] = createSignal(false)
  const [openRows, setOpenRows] = createSignal<ReadonlySet<string>>(new Set())
  const listID = createUniqueId()
  const running = createMemo(() => props.tools.filter((part) => isToolRunning(part.state.status)).length)
  const label = createMemo(() => toolGroupLabel(props.tools))

  // A session switch or a compacted tool run can replace the parts under us.
  // Drop row expansion state for IDs that no longer exist.
  createEffect(() => {
    const ids = new Set(props.tools.map((part) => part.id))
    const current = untrack(openRows)
    const next = new Set([...current].filter((id) => ids.has(id)))
    if (next.size !== current.size) setOpenRows(next)
  })

  const toggleRow = (id: string) => {
    const next = new Set(openRows())
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setOpenRows(next)
  }

  return (
    <Show when={props.tools.length > 0}>
      <div class="m-tool-group">
        <button
          type="button"
          class="m-tool-line"
          data-active={running() > 0 ? "true" : undefined}
          aria-expanded={open()}
          aria-controls={open() ? listID : undefined}
          onClick={() => setOpen((value) => !value)}
        >
          <Show when={running() > 0}>
            <Spinner size={14} />
          </Show>
          <span class="m-tool-line-title">{label()}</span>
          <span class="m-tool-chevron" data-open={open() ? "true" : undefined}>
            <Icon name="chevronRight" size={18} />
          </span>
        </button>
        <Show when={open()}>
          <div class="m-tool-list" id={listID}>
            <For each={props.tools}>
              {(part) => {
                const display = createMemo(() => toolDisplay(part))
                const preview = createMemo(
                  () => toolPreview(part) || display().detail || toolStatusLabel(part.state.status),
                )
                const input = createMemo(() => toolInputText(part))
                const result = createMemo(() => toolResultText(part))
                const rowOpen = () => openRows().has(part.id)
                const detailID = `${listID}-${part.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`

                return (
                  <>
                    <button
                      type="button"
                      class="m-tool-item"
                      data-status={part.state.status}
                      aria-expanded={rowOpen()}
                      aria-controls={rowOpen() ? detailID : undefined}
                      onClick={() => toggleRow(part.id)}
                    >
                      <span class="m-tool-item-icon">
                        <Icon name={display().icon} size={15} />
                      </span>
                      <span class="m-tool-item-body">
                        <span class="m-tool-item-title">{display().title}</span>
                        <span class="m-tool-item-detail">{preview()}</span>
                      </span>
                      <span class="m-tool-item-status" role="img" aria-label={toolStatusLabel(part.state.status)}>
                        <Switch>
                          <Match when={part.state.status === "completed"}>
                            <Icon name="check" size={16} />
                          </Match>
                          <Match when={part.state.status === "error"}>
                            <Icon name="close" size={16} />
                          </Match>
                          <Match when={isToolRunning(part.state.status)}>
                            <Spinner size={14} />
                          </Match>
                        </Switch>
                      </span>
                    </button>
                    <Show when={rowOpen()}>
                      <div
                        class="m-tool-detail"
                        id={detailID}
                        role="region"
                        aria-label={`${display().title} details`}
                        tabIndex={0}
                      >
                        <Show when={input()}>
                          <div class="m-tool-detail-label">Input</div>
                          <div class="m-tool-detail-text">{input()}</div>
                        </Show>
                        <Show when={result()}>
                          <div class="m-tool-detail-label">{part.state.status === "error" ? "Error" : "Output"}</div>
                          <div class="m-tool-detail-text">{result()}</div>
                        </Show>
                        <Show when={!input() && !result()}>
                          <div class="m-tool-detail-empty">No details available.</div>
                        </Show>
                      </div>
                    </Show>
                  </>
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  )
}

function Spinner(props: { size: number }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: `${props.size}px`,
        height: `${props.size}px`,
        "border-radius": "999px",
        border: "1.5px solid var(--m-border-strong)",
        "border-top-color": "currentColor",
        display: "inline-block",
        "flex-shrink": 0,
        animation: "m-spin 0.7s linear infinite",
      }}
    />
  )
}
