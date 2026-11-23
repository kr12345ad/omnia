import { createEffect, createSignal, For, onMount, Show } from "solid-js"
import { Icon } from "../../components/icons"

const suggestions = ["Explain this codebase", "Fix a failing test", "Review my changes"]

export type DraftAttachment = {
  id: string
  file: File
}

export function Composer(props: {
  value: string
  onChange: (value: string) => void
  onSend: (text: string) => void
  attachments: DraftAttachment[]
  onAttach: (files: File[]) => void
  onRemoveAttachment: (id: string) => void
  onAbort: () => void
  onOpenVoice: () => void
  onOpenModels: () => void
  modelName: string
  streaming: boolean
  empty: boolean
  error?: string
  onRetry: () => void
  onDismissError: () => void
}) {
  let input: HTMLTextAreaElement | undefined
  let fileInput: HTMLInputElement | undefined
  let cameraInput: HTMLInputElement | undefined
  const [attachOpen, setAttachOpen] = createSignal(false)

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

  const ready = () => props.value.trim().length > 0 || props.attachments.length > 0

  const submit = () => {
    if (props.streaming || !ready()) return
    props.onSend(props.value.trim())
  }

  const choose = (value: string) => {
    props.onChange(value)
    requestAnimationFrame(() => {
      input?.focus()
      input?.setSelectionRange(value.length, value.length)
    })
  }

  const pick = (event: Event) => {
    const picker = event.currentTarget
    if (!(picker instanceof HTMLInputElement)) return
    const files = Array.from(picker.files ?? [])
    picker.value = ""
    setAttachOpen(false)
    if (files.length > 0) props.onAttach(files)
  }

  const openCamera = () => {
    setAttachOpen(false)
    cameraInput?.click()
  }

  const openFiles = () => {
    setAttachOpen(false)
    fileInput?.click()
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

      <Show when={props.attachments.length > 0}>
        <div class="chat-attachments" aria-label="Attachments">
          <For each={props.attachments}>
            {(attachment) => {
              const name = () => attachment.file.name || "Attachment"
              return (
                <div class="chat-attachment">
                  <span class="chat-attachment-icon">
                    <Icon name="file" size={16} />
                  </span>
                  <span class="chat-attachment-text">
                    <span class="chat-attachment-name">{name()}</span>
                    <span class="chat-attachment-size">{formatSize(attachment.file.size)}</span>
                  </span>
                  <button
                    type="button"
                    class="chat-attachment-remove"
                    aria-label={`Remove ${name()}`}
                    title="Remove attachment"
                    onClick={() => props.onRemoveAttachment(attachment.id)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              )
            }}
          </For>
        </div>
      </Show>

      <div class="chat-model-pill-row">
        <button
          type="button"
          class="chat-model-pill"
          onClick={() => props.onOpenModels()}
          aria-label={`Model: ${props.modelName}. Change model`}
          title="Change model"
        >
          <Icon name="sparkle" size={14} />
          <span class="chat-model-pill-label">{props.modelName}</span>
          <Icon name="chevronDown" size={14} />
        </button>
      </div>

      <div class="m-composer-row chat-composer-row">
        <div class="m-composer chat-composer">
          <div class="chat-attach-anchor">
            <button
              type="button"
              class="m-icon-button chat-composer-plus"
              aria-label="Add attachment"
              title="Add attachment"
              aria-haspopup="menu"
              aria-expanded={attachOpen()}
              onClick={() => setAttachOpen((open) => !open)}
            >
              <Icon name="plus" size={22} />
            </button>

            <Show when={attachOpen()}>
              <div class="chat-attach-backdrop" role="presentation" onClick={() => setAttachOpen(false)} />
              <div class="chat-attach-menu" role="menu" aria-label="Add attachment">
                <button type="button" class="chat-attach-option" role="menuitem" onClick={openCamera}>
                  <span class="chat-attach-option-icon">
                    <CameraGlyph />
                  </span>
                  <span class="chat-attach-option-label">Take photo</span>
                </button>
                <button type="button" class="chat-attach-option" role="menuitem" onClick={openFiles}>
                  <span class="chat-attach-option-icon">
                    <Icon name="folder" size={20} />
                  </span>
                  <span class="chat-attach-option-label">Choose files</span>
                </button>
              </div>
            </Show>
          </div>

          <input ref={fileInput} type="file" multiple class="chat-attach-input" onChange={pick} />
          <input
            ref={cameraInput}
            type="file"
            accept="image/*"
            capture="environment"
            class="chat-attach-input"
            onChange={pick}
          />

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
              data-ready={ready() ? "true" : "false"}
              aria-label="Send message"
              title="Send message"
              disabled={!ready()}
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

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  const megabytes = bytes / (1024 * 1024)
  return `${megabytes >= 10 ? Math.round(megabytes) : megabytes.toFixed(1)} MB`
}

function CameraGlyph() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M4 8a2 2 0 0 1 2-2h1.5l1.2-1.8A1 1 0 0 1 9.5 4h5a1 1 0 0 1 .8.4L16.5 6H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z" />
      <circle cx="12" cy="12.5" r="3.2" />
    </svg>
  )
}
