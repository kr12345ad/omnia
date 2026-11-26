import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { AUTO_MODEL, isAutoModel, type ModelChoice } from "../api"
import { Icon } from "../components/icons"
import { Sheet } from "../components/ui"
import { friendlyError } from "./chat/errors"
import type { ModelPickerProps } from "./types"

export function ModelPicker(props: ModelPickerProps) {
  const [query, setQuery] = createSignal("")
  const [localError, setLocalError] = createSignal<string>()

  createEffect(() => {
    if (props.open) {
      setQuery("")
      setLocalError(undefined)
    }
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
    if (!value) return props.app.store.models
    return props.app.store.models.filter(
      (model) =>
        model.modelName.toLowerCase().includes(value) ||
        model.modelID.toLowerCase().includes(value) ||
        model.providerName.toLowerCase().includes(value),
    )
  })

  const grouped = createMemo(() => {
    const groups = new Map<string, ModelChoice[]>()
    for (const model of filtered()) {
      const label = model.providerName || "Models"
      const list = groups.get(label)
      if (list) list.push(model)
      else groups.set(label, [model])
    }
    return [...groups.entries()].map(([label, models]) => ({ label, models }))
  })

  const selected = (model: ModelChoice) =>
    props.app.store.model?.providerID === model.providerID && props.app.store.model?.modelID === model.modelID

  // Auto names no catalog model, so it gets its own pinned row. Selecting it
  // stores the shared `auto` wire value; the router picks the model per task.
  const autoActive = () => isAutoModel(props.app.store.model)
  const showAuto = () => {
    const value = query().trim().toLowerCase()
    return value === "" || "auto".includes(value)
  }
  const chooseAuto = () => {
    try {
      props.app.setModel({ ...AUTO_MODEL })
      rememberRecentModel({ ...AUTO_MODEL })
      setLocalError(undefined)
      props.onClose()
    } catch (cause) {
      setLocalError(friendlyError(cause))
    }
  }

  const selectedFallback = createMemo(() => {
    const model = props.app.store.model
    if (!model || isAutoModel(model)) return
    const known = props.app.store.models.some(
      (entry) => entry.providerID === model.providerID && entry.modelID === model.modelID,
    )
    if (known) return
    return {
      providerID: model.providerID,
      providerName: "Selected",
      modelID: model.modelID,
      modelName: model.modelID,
    }
  })

  const choose = (model: ModelChoice) => {
    try {
      props.app.setModel({ providerID: model.providerID, modelID: model.modelID })
      rememberRecentModel({ providerID: model.providerID, modelID: model.modelID })
      setLocalError(undefined)
      props.onClose()
    } catch (cause) {
      setLocalError(friendlyError(cause))
    }
  }

  const recents = createMemo(() => {
    if (query().trim()) return []
    const known = new Map(
      props.app.store.models.map((model) => [`${model.providerID}\n${model.modelID}`, model]),
    )
    const out: ModelChoice[] = []
    // A remembered Auto choice is not in the catalog, so it gets its own
    // recent entry rather than matching the known map.
    if (!autoActive() && readRecentModels().some((ref) => isAutoModel(ref))) {
      out.push({
        providerID: AUTO_MODEL.providerID,
        providerName: "",
        modelID: AUTO_MODEL.modelID,
        modelName: "Auto",
      })
    }
    for (const ref of readRecentModels()) {
      const match = known.get(`${ref.providerID}\n${ref.modelID}`)
      if (match && !selected(match)) out.push(match)
      if (out.length >= 5) break
    }
    return out
  })

  return (
    <>
      <style>{modelCss}</style>
      <Sheet open={props.open} title="Model" onClose={props.onClose}>
        <div class="chat-model-search-wrap">
          <div class="m-search chat-model-search">
            <Icon name="search" size={18} />
            <input
              type="text"
              inputmode="search"
              placeholder="Search models"
              aria-label="Search models"
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              value={query()}
              onInput={(event) => setQuery(event.currentTarget.value)}
            />
            <Show when={query()}>
              <button
                type="button"
                class="chat-model-clear"
                aria-label="Clear search"
                title="Clear search"
                onClick={() => setQuery("")}
              >
                <Icon name="close" size={14} />
              </button>
            </Show>
          </div>
        </div>

        <Show when={localError()}>
          <div class="chat-model-error" role="alert">
            {localError()}
          </div>
        </Show>

        <Show when={showAuto()}>
          <section class="chat-model-group">
            <div class="m-list">
              <button
                type="button"
                class="m-row chat-model-row"
                aria-current={autoActive() ? "true" : undefined}
                onClick={chooseAuto}
              >
                <span class="m-row-label">Auto — pick the right model per task</span>
                <Show when={autoActive()}>
                  <span class="chat-model-check">
                    <Icon name="check" size={20} />
                  </span>
                </Show>
              </button>
            </div>
          </section>
        </Show>

        <Show when={selectedFallback()}>
          {(model) => (
            <section class="chat-model-group">
              <div class="m-section">Selected</div>
              <div class="m-list">
                <button
                  type="button"
                  class="m-row chat-model-row"
                  aria-current="true"
                  onClick={() => choose(model())}
                >
                  <span class="m-row-label">{model().modelName}</span>
                  <span class="chat-model-check">
                    <Icon name="check" size={20} />
                  </span>
                </button>
              </div>
            </section>
          )}
        </Show>

        <Show when={recents().length > 0}>
          <section class="chat-model-group">
            <div class="m-section">Recent</div>
            <div class="m-list">
              <For each={recents()}>
                {(model) => (
                  <button
                    type="button"
                    class="m-row chat-model-row"
                    onClick={() => choose(model)}
                  >
                    <span class="m-row-icon">
                      <Icon name="clock" size={18} />
                    </span>
                    <span class="m-row-label">{model.modelName}</span>
                  </button>
                )}
              </For>
            </div>
          </section>
        </Show>

        <Show
          when={grouped().length > 0}
          fallback={
            <Show
              when={props.app.store.models.length > 0}
              fallback={
                <div class="m-empty chat-model-empty">
                  <div class="m-empty-title">No models</div>
                  <div class="m-empty-description">No models reported by the desktop</div>
                </div>
              }
            >
              <div class="m-empty chat-model-empty">
                <div class="m-empty-title">No matches</div>
                <div class="m-empty-description">Try a different search.</div>
              </div>
            </Show>
          }
        >
          <For each={grouped()}>
            {(group) => (
              <section class="chat-model-group">
                <div class="m-section">{group.label}</div>
                <div class="m-list">
                  <For each={group.models}>
                    {(model) => (
                      <button
                        type="button"
                        class="m-row chat-model-row"
                        aria-current={selected(model) ? "true" : undefined}
                        onClick={() => choose(model)}
                      >
                        <span class="m-row-label">{model.modelName}</span>
                        <Show when={selected(model)}>
                          <span class="chat-model-check">
                            <Icon name="check" size={20} />
                          </span>
                        </Show>
                      </button>
                    )}
                  </For>
                </div>
              </section>
            )}
          </For>
        </Show>
      </Sheet>
    </>
  )
}

const modelCss = `
.chat-model-search-wrap {
  position: sticky;
  top: 0;
  z-index: 2;
  padding-top: 4px;
  background: var(--m-bg);
}

.chat-model-search {
  margin: 0 16px 8px;
}

.chat-model-clear {
  position: relative;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--m-muted);
}

.chat-model-clear::after {
  content: "";
  position: absolute;
  inset: -8px;
  border-radius: 999px;
}

.chat-model-clear:active {
  background: var(--m-bg-press);
}

.chat-model-error {
  margin: 0 16px 8px;
  padding: 8px 10px;
  border: 1px solid var(--m-border);
  border-radius: 10px;
  color: var(--m-text-secondary);
  font-size: 13px;
  line-height: 1.4;
}

.chat-model-group + .chat-model-group .m-section {
  padding-top: 32px;
}

.chat-model-group:last-child {
  padding-bottom: calc(16px + var(--m-safe-bottom));
}

.chat-model-row {
  gap: 12px;
}

.chat-model-row:focus-visible,
.chat-model-clear:focus-visible {
  outline: 2px solid var(--m-link);
  outline-offset: -2px;
}

.chat-model-row .m-row-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-model-check {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  color: var(--m-text);
}

.chat-model-empty {
  padding: 48px 24px;
}
`

const RECENT_MODELS_KEY = "omnia.mobile.recent-models"
const RECENT_MODELS_MAX = 6

function readRecentModels(): { providerID: string; modelID: string }[] {
  try {
    const raw = localStorage.getItem(RECENT_MODELS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (entry): entry is { providerID: string; modelID: string } =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as { providerID?: unknown }).providerID === "string" &&
          typeof (entry as { modelID?: unknown }).modelID === "string",
      )
      .slice(0, RECENT_MODELS_MAX)
  } catch {
    return []
  }
}

function rememberRecentModel(ref: { providerID: string; modelID: string }) {
  try {
    const next = [
      ref,
      ...readRecentModels().filter(
        (entry) => entry.providerID !== ref.providerID || entry.modelID !== ref.modelID,
      ),
    ].slice(0, RECENT_MODELS_MAX)
    localStorage.setItem(RECENT_MODELS_KEY, JSON.stringify(next))
  } catch {
    return
  }
}
