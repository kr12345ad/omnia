import { createEffect, For, onMount, Show } from "solid-js"
import { Icon } from "../../components/icons"

const suggestions = ["Explain this codebase", "Fix a failing test", "Review my changes"]

export function Composer(props: {
  value: string
  onChange: (value: string) => void
  onSend: (text: string) => void
  onAbort: () => void
  onOpenVoice: () => void
  onNewSession: () => void
  streaming: boolean
  empty: boolean
  error?: string
  onRetry: () => void
  onDismissError: () => void
}) {
  let input: HTMLTextAreaElement | undefined

  const resize = () => {
    if (!input) return
    input.style.height = "0px"
    input.style.height = `${Math.min(input.scrollHeight, 132)}px`
  }

  createEffect(() => {
    props.value
    resize()
  })

  onMount(resize)

  const submit = () => {
    if (props.streaming) return
    const value = props.value.trim()
    if (!value) return
    props.onSend(value)
  }

  const choose = (value: string) => {
    props.onChange(value)
    requestAnimationFrame(() => {
      input?.focus()
      input?.setSelectionRange(value.length, value.length)
    })
  }

  return (
    <div class="m-composer-wrap">
      <Show when={props.empty}>
        <div class="chat-suggestions-wrap">
          <div class="chat-suggestions">
            <For each={suggestions}>
              {(suggestion) => (
                <button type="button" class="m-chip chat-suggestion" onClick={() => choose(suggestion)}>
                  {suggestion}
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>

      <Show when={props.error}>
        <div class="chat-error" role="alert">
          <span class="chat-error-icon">
            <Icon name="info" size={16} />
          </span>
          <span class="chat-error-text">{props.error}</span>
          <button type="button" class="chat-error-retry" onClick={() => props.onRetry()}>
            Retry
          </button>
          <button
            type="button"
            class="chat-error-dismiss"
            aria-label="Dismiss error"
            title="Dismiss error"
            onClick={() => props.onDismissError()}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </Show>

      <div class="m-composer-row chat-composer-row">
        <div class="m-composer chat-composer">
          <button
            type="button"
            class="m-icon-button chat-composer-plus"
            aria-label="Start a new session"
            title="Start a new session"
            onClick={() => props.onNewSession()}
          >
            <Icon name="plus" size={22} />
          </button>

          <textarea
            ref={(element) => (input = element)}
            class="m-composer-input chat-composer-input"
            rows={1}
            placeholder="Message"
            aria-label="Message"
            enterkeyhint="send"
            value={props.value}
            onInput={(event) => {
              props.onChange(event.currentTarget.value)
              resize()
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
              if (props.streaming) return
              event.preventDefault()
              submit()
            }}
          />

          <button
            type="button"
            class="m-icon-button chat-composer-mic"
            aria-label="Voice input"
            title="Voice input"
            onClick={() => props.onOpenVoice()}
          >
            <Icon name="mic" size={20} />
          </button>
        </div>

        <Show
          when={props.streaming}
          fallback={
            <button
              type="button"
              class="m-send"
              data-ready={props.value.trim() ? "true" : "false"}
              aria-label="Send message"
              title="Send message"
              disabled={!props.value.trim()}
              onClick={submit}
            >
              <Icon name="send" size={20} />
            </button>
          }
        >
          <button
            type="button"
            class="m-send"
            aria-label="Stop response"
            title="Stop response"
            onClick={() => props.onAbort()}
          >
            <Icon name="stop" size={18} />
          </button>
        </Show>
      </div>
    </div>
  )
}
