import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { attachmentSizeError } from "../state"
import { isAutoModel } from "../api"
import { onBack } from "../back"
import { Spinner } from "../components/ui"
import { ChatDrawer } from "./chat/drawer"
import { ChatHeader } from "./chat/header"
import { Composer, type DraftAttachment } from "./chat/composer"
import { friendlyError } from "./chat/errors"
import { MessageView } from "./chat/message"
import type { ChatScreenProps } from "./types"

type RetryAction =
  | { kind: "send"; text: string; sessionID?: string; files?: File[] }
  | { kind: "load" }
  | { kind: "new" }

export function ChatScreen(props: ChatScreenProps) {
  const [drawerOpen, setDrawerOpen] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const [attachments, setAttachments] = createSignal<DraftAttachment[]>([])
  const [scrolled, setScrolled] = createSignal(false)
  const [localError, setLocalError] = createSignal<string>()
  const [dismissed, setDismissed] = createSignal<string>()
  const [retryAction, setRetryAction] = createSignal<RetryAction>()

  let scrollEl: HTMLElement | undefined
  let contentEl: HTMLDivElement | undefined
  let stick = true
  let resizeObserver: ResizeObserver | undefined
  let attachmentID = 0

  const scrollToEnd = (force = false) => {
    if (!scrollEl) return
    if (!force && !stick) return
    scrollEl.scrollTop = scrollEl.scrollHeight
  }

  const jumpToBottom = () => {
    stick = true
    requestAnimationFrame(() => scrollToEnd(true))
  }

  const handleScroll = () => {
    if (!scrollEl) return
    const distance = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight
    stick = distance < 80
    setScrolled(scrollEl.scrollTop > 2)
  }

  const title = createMemo(() => {
    const sessionID = props.app.store.sessionID
    if (!sessionID) return "Omnia"
    return props.app.store.sessions.find((session) => session.id === sessionID)?.title || "Omnia"
  })

  const loading = () => props.app.store.loadingMessages
  const empty = () => !loading() && props.app.store.messages.length === 0

  const modelName = createMemo(() => {
    const selected = props.app.store.model
    if (!selected) return "Select model"
    if (isAutoModel(selected)) return "Auto"
    const match = props.app.store.models.find(
      (model) => model.providerID === selected.providerID && model.modelID === selected.modelID,
    )
    return match?.modelName || selected.modelID || "Select model"
  })

  const showThinking = createMemo(() => {
    if (!props.app.store.streaming) return false
    const messages = props.app.store.messages
    if (messages.length === 0) return false
    const last = messages[messages.length - 1]
    if (last.info.role === "user") return true
    const hasText = last.parts.some(
      (part) => part.type === "text" && !part.ignored && !part.synthetic && part.text.trim(),
    )
    if (hasText) return false
    const running = last.parts.some(
      (part) => part.type === "tool" && (part.state.status === "running" || part.state.status === "pending"),
    )
    return !running
  })

  const contentVersion = createMemo(() => {
    const messages = props.app.store.messages
    const last = messages[messages.length - 1]
    if (!last) return 0
    return last.parts.reduce((total, part) => {
      if (part.type === "text" || part.type === "reasoning") return total + part.text.length
      if (part.type === "tool") {
        const state = part.state
        return total + state.status.length + ("output" in state ? state.output.length : 0)
      }
      if (part.type === "file") return total + (part.filename?.length ?? part.mime.length)
      return total
    }, 0)
  })

  const error = createMemo(() => {
    const raw = localError() ?? props.app.store.error
    if (!raw) return
    const current = friendlyError(raw)
    if (dismissed() === current) return
    return current
  })

  const dismissError = () => {
    const current = error()
    if (current) setDismissed(current)
    setLocalError(undefined)
    setRetryAction(undefined)
  }

  const retry = () => {
    const action = retryAction()
    setDismissed(undefined)
    setLocalError(undefined)

    if (action?.kind === "send") {
      const sessionID = action.sessionID
      if (sessionID && props.app.store.sessionID !== sessionID) {
        void props.app.selectSession(sessionID).then(() => {
          if (props.app.store.error || props.app.store.sessionID !== sessionID) {
            setRetryAction({ kind: "load" })
            return
          }
          dispatchSend(action.text, action.files ?? [], false)
        })
        return
      }
      dispatchSend(action.text, action.files ?? [], false)
      return
    }

    if (action?.kind === "new") {
      startSession()
      return
    }

    setRetryAction({ kind: "load" })
    const sessionID = props.app.store.sessionID
    if (sessionID) {
      stick = true
      void props.app.selectSession(sessionID).then(() => {
        if (props.app.store.error) setRetryAction({ kind: "load" })
        else setRetryAction(undefined)
      })
      return
    }
    void props.app.refreshSessions().then(() => {
      if (props.app.store.error) setRetryAction({ kind: "load" })
      else setRetryAction(undefined)
    })
  }

  const startSession = () => {
    const previous = draft()
    const previousAttachments = attachments()
    setDrawerOpen(false)
    setDraft("")
    setAttachments([])
    setDismissed(undefined)
    setLocalError(undefined)
    setRetryAction(undefined)
    jumpToBottom()

    if (!props.app.store.directory) {
      setDraft((current) => current || previous)
      restoreAttachments(previousAttachments.map((attachment) => attachment.file))
      setLocalError("The desktop has no project open.")
      setRetryAction({ kind: "new" })
      return
    }

    void props.app
      .newSession()
      .then(() => {
        if (props.app.store.error) setRetryAction({ kind: "load" })
        else setRetryAction(undefined)
      })
      .catch((cause) => {
        setDraft((current) => current || previous)
        restoreAttachments(previousAttachments.map((attachment) => attachment.file))
        setLocalError(friendlyError(cause))
        setRetryAction({ kind: "new" })
      })
  }

  const selectSession = (sessionID: string) => {
    setDrawerOpen(false)
    setDismissed(undefined)
    setLocalError(undefined)
    setRetryAction(undefined)
    stick = true
    setScrolled(false)
    void props.app.selectSession(sessionID).then(() => {
      if (props.app.store.error) setRetryAction({ kind: "load" })
    })
  }

  const openDrawer = () => setDrawerOpen(true)

  const attach = (files: File[]) => {
    const problem = attachmentSizeError(files)
    if (problem) {
      setLocalError(problem)
      return
    }
    setLocalError(undefined)
    setAttachments((current) => [
      ...current,
      ...files.map((file) => ({ id: `attachment-${Date.now()}-${attachmentID++}`, file })),
    ])
  }

  const removeAttachment = (id: string) => {
    setAttachments((current) => current.filter((attachment) => attachment.id !== id))
  }

  const restoreAttachments = (files?: File[]) => {
    if (!files?.length) return
    setAttachments((current) =>
      current.length > 0
        ? current
        : files.map((file, index) => ({ id: `attachment-${Date.now()}-${index}`, file })),
    )
  }

  const dispatchSend = (text: string, files: File[], restoreDraft: boolean) => {
    const value = text.trim()
    if (!value && files.length === 0) return

    const restore = () => {
      if (!restoreDraft) return
      setDraft((current) => current || value)
      restoreAttachments(files)
    }

    void (async () => {
      try {
        if (!props.app.store.sessionID) {
          if (!props.app.store.directory) {
            restore()
            setLocalError("The desktop has no project open.")
            setRetryAction({ kind: "send", text: value, files })
            return
          }
          await props.app.newSession()
          if (props.app.store.error) {
            restore()
            setRetryAction({ kind: "load" })
            return
          }
        }

        const sessionID = props.app.store.sessionID
        if (!sessionID) {
          restore()
          setLocalError("The desktop has no project open.")
          setRetryAction({ kind: "send", text: value, files })
          return
        }

        await props.app.send(value, files)
        if (props.app.store.error) {
          restore()
          setRetryAction({ kind: "send", text: value, sessionID, files })
          return
        }
        setRetryAction(undefined)
      } catch (cause) {
        restore()
        setLocalError(friendlyError(cause))
        setRetryAction({ kind: "send", text: value, files, sessionID: props.app.store.sessionID })
      }
    })()
  }

  const send = (text: string) => {
    const value = text.trim()
    const files = attachments().map((attachment) => attachment.file)
    if (!value && files.length === 0) return
    setDraft("")
    setAttachments([])
    setDismissed(undefined)
    setLocalError(undefined)
    setRetryAction(undefined)
    jumpToBottom()
    dispatchSend(value, files, true)
  }

  const runAction = (text: string) => {
    jumpToBottom()
    dispatchSend(text, [], false)
  }

  createEffect(() => {
    props.app.store.sessionID
    stick = true
    setScrolled(false)
    requestAnimationFrame(() => scrollToEnd(true))
  })

  createEffect(() => {
    props.app.store.messages.length
    props.app.store.streaming
    contentVersion()
    if (stick) requestAnimationFrame(() => scrollToEnd())
  })

  onMount(() => {
    if (contentEl && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        if (stick) scrollToEnd()
      })
      resizeObserver.observe(contentEl)
      if (scrollEl) resizeObserver.observe(scrollEl)
    }
  })

  onMount(() => {
    const removeBackHandler = onBack((event) => {
      if (!drawerOpen()) return
      event.preventDefault()
      setDrawerOpen(false)
    })
    onCleanup(removeBackHandler)
  })

  onCleanup(() => resizeObserver?.disconnect())

  return (
    <div class="m-app chat-screen">
      <style>{chatCss}</style>

      <ChatHeader
        title={title()}
        scrolled={scrolled()}
        onMenu={openDrawer}
        onModels={() => props.onOpenModels()}
        onNewSession={startSession}
      />

      <main
        class="m-scroll chat-scroll"
        ref={(element) => (scrollEl = element)}
        onScroll={handleScroll}
      >
        <div
          class="m-content chat-scroll-content"
          data-state={empty() ? "empty" : loading() ? "loading" : "thread"}
          ref={(element) => (contentEl = element)}
        >
          <Show
            when={!loading()}
            fallback={
              <div class="chat-loading">
                <Spinner />
                <span>Loading conversation</span>
              </div>
            }
          >
            <Show
              when={props.app.store.messages.length > 0}
              fallback={
                <div class="chat-empty">
                  <h1 class="chat-empty-title">What can I help with?</h1>
                </div>
              }
            >
              <div class="m-chat chat-thread">
                <For each={props.app.store.messages}>
                  {(message) => <MessageView message={message} onAction={runAction} />}
                </For>
                <Show when={showThinking()}>
                  <div class="chat-thinking" role="status">
                    <span class="chat-thinking-spinner" />
                    <span>Thinking</span>
                  </div>
                </Show>
              </div>
            </Show>
          </Show>
        </div>
      </main>

      <Composer
        value={draft()}
        onChange={(value) => setDraft(value)}
        onSend={send}
        attachments={attachments()}
        onAttach={attach}
        onRemoveAttachment={removeAttachment}
        onAbort={() => void props.app.abort()}
        onOpenVoice={() => props.onOpenVoice()}
        onOpenModels={() => props.onOpenModels()}
        modelName={modelName()}
        streaming={props.app.store.streaming}
        empty={empty()}
        error={error()}
        onRetry={retry}
        onDismissError={dismissError}
      />

      <ChatDrawer
        open={drawerOpen()}
        sessions={props.app.store.sessions}
        currentID={props.app.store.sessionID}
        loading={props.app.store.loadingSessions}
        onClose={() => setDrawerOpen(false)}
        onSelect={selectSession}
        onNew={startSession}
        onSettings={() => {
          setDrawerOpen(false)
          props.onOpenSettings()
        }}
      />
    </div>
  )
}

export const chatCss = `
.chat-title-chevron {
  display: grid;
  place-items: center;
  margin-left: 1px;
  color: var(--m-muted);
}

.chat-header button:focus-visible,
.chat-composer button:focus-visible,
.chat-suggestion:focus-visible,
.chat-reasoning-toggle:focus-visible,
.chat-copy-icon:focus-visible,
.chat-copy-text:focus-visible,
.chat-file:focus-visible,
.chat-attachment-remove:focus-visible,
.chat-attach-option:focus-visible,
.chat-error-retry:focus-visible,
.chat-error-dismiss:focus-visible,
.chat-drawer button:focus-visible,
.chat-search-clear:focus-visible {
  outline: 2px solid var(--m-link);
  outline-offset: 2px;
}

.chat-scroll-content {
  min-height: 100%;
}

.chat-scroll-content[data-state="empty"],
.chat-scroll-content[data-state="loading"] {
  display: flex;
  flex-direction: column;
}

.chat-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 24px 96px;
  text-align: center;
}

.chat-empty-title {
  margin: 0;
  color: var(--m-text);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.3px;
  line-height: 1.3;
  text-wrap: balance;
}

.chat-loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 48px 24px;
  color: var(--m-muted);
  font-size: 15px;
}

.chat-thinking {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0 4px;
  color: var(--m-muted);
  font-size: 15px;
  line-height: 1.4;
}

.chat-thinking-spinner {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  border: 1.5px solid var(--m-border-strong);
  border-top-color: var(--m-text-secondary);
  border-radius: 999px;
  animation: m-spin 0.7s linear infinite;
}

.chat-copy-icon {
  border: 0;
  background: transparent;
  color: var(--m-muted);
  transition:
    background 0.14s var(--m-ease),
    color 0.14s var(--m-ease);
}

.chat-copy-icon:active {
  background: var(--m-bg-press);
}

.chat-copy-icon[data-copied="true"],
.chat-copy-text[data-copied="true"] {
  color: var(--m-text);
}

.chat-copy-icon[data-failed="true"],
.chat-copy-text[data-failed="true"] {
  color: var(--m-text-secondary);
}

.chat-copy-text {
  position: relative;
  min-width: 52px;
  padding: 5px 6px;
  border: 0;
  text-align: center;
  border-radius: 6px;
  background: transparent;
  color: var(--m-muted);
  font-size: 12px;
  line-height: 1;
  transition:
    background 0.14s var(--m-ease),
    color 0.14s var(--m-ease);
}

.chat-copy-text::after {
  content: "";
  position: absolute;
  inset: -11px -8px;
  border-radius: 8px;
}

.chat-copy-text:active {
  background: var(--m-bg-press);
}

.chat-assistant .m-message-actions {
  margin-top: 2px;
  margin-left: -8px;
}

.chat-user-bubble {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.chat-user-text {
  white-space: pre-wrap;
}

.chat-files {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 2px 0 4px;
}

.m-bubble .chat-files {
  margin: 0;
}

.chat-file {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  max-width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg-elevated);
  color: var(--m-text);
  text-align: left;
  text-decoration: none;
}

.chat-file:active {
  background: var(--m-bg-press);
}

.chat-file-icon {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 7px;
  background: var(--m-bg);
  color: var(--m-text-secondary);
}

.chat-file-body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.chat-file-name {
  max-width: 220px;
  overflow: hidden;
  color: var(--m-text);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-file-meta {
  max-width: 220px;
  overflow: hidden;
  color: var(--m-text-tertiary);
  font-size: 12px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.m-bubble .chat-file {
  background: var(--m-bg);
}

.m-bubble .chat-file-icon {
  background: var(--m-bg-elevated);
}

.chat-markdown p {
  text-wrap: pretty;
}

.chat-markdown > :first-child {
  margin-top: 0;
}

.chat-markdown > :last-child {
  margin-bottom: 0;
}

.chat-markdown h4,
.chat-markdown h5,
.chat-markdown h6 {
  margin: 18px 0 6px;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
}

.chat-markdown hr {
  margin: 18px 0;
  border: 0;
  border-top: 1px solid var(--m-border);
}

.chat-code {
  margin: 12px 0;
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg-elevated);
  overflow: hidden;
}

.chat-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 4px 6px 4px 12px;
  border-bottom: 1px solid var(--m-border);
}

.chat-code-lang {
  min-width: 0;
  overflow: hidden;
  color: var(--m-muted);
  font-family: var(--m-mono);
  font-size: 11px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-code pre {
  margin: 0;
  padding: 12px 14px;
  border-radius: 0;
  background: transparent;
}

.chat-code pre code {
  font-size: 13px;
  line-height: 1.5;
}

.chat-model-pill-row {
  display: flex;
  justify-content: center;
  width: 100%;
  max-width: var(--m-content-max);
  margin: 0 auto;
  padding: 0 0 8px;
}

.chat-model-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--m-border);
  border-radius: var(--m-r-pill);
  background: var(--m-bg-elevated);
  color: var(--m-text-secondary);
  font-size: 13px;
  font-weight: 500;
}

.chat-model-pill-label {
  max-width: 40ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-suggestions-wrap {
  position: relative;
  width: 100%;
  max-width: var(--m-content-max);
  margin: 0 auto;
}

.chat-suggestions {
  display: flex;
  gap: 8px;
  width: 100%;
  padding: 2px 32px 10px 6px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  scroll-padding-right: 32px;
  scroll-snap-type: x proximity;
  -webkit-mask-image: linear-gradient(to right, black calc(100% - 20px), transparent);
  mask-image: linear-gradient(to right, black calc(100% - 20px), transparent);
}

.chat-suggestions::-webkit-scrollbar {
  display: none;
}

.chat-suggestion {
  scroll-snap-align: start;
}

.chat-attach-anchor {
  position: relative;
  display: flex;
  align-items: flex-end;
  flex-shrink: 0;
}

.chat-attach-input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
}

.chat-attach-backdrop {
  position: fixed;
  inset: 0;
  z-index: 30;
  background: transparent;
}

.chat-attach-menu {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 0;
  z-index: 31;
  display: flex;
  flex-direction: column;
  min-width: 204px;
  padding: 6px;
  border: 1px solid var(--m-border);
  border-radius: 14px;
  background: var(--m-bg);
  box-shadow: var(--m-shadow);
}

.chat-attach-option {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 48px;
  padding: 0 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--m-text);
  font-size: 16px;
  text-align: left;
}

.chat-attach-option:active {
  background: var(--m-bg-press);
}

.chat-attach-option-icon {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  color: var(--m-text-secondary);
}

.chat-attach-option-label {
  flex: 1;
}

.chat-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
  max-width: var(--m-content-max);
  max-height: 148px;
  margin: 0 auto 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.chat-attachment {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  max-width: 100%;
  padding: 4px 4px 4px 10px;
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg-elevated);
}

.chat-attachment-icon {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 7px;
  background: var(--m-bg);
  color: var(--m-text-secondary);
}

.chat-attachment-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.chat-attachment-name {
  max-width: 220px;
  overflow: hidden;
  color: var(--m-text);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-attachment-size {
  color: var(--m-text-tertiary);
  font-size: 12px;
  line-height: 1.35;
}

.chat-attachment-remove {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--m-muted);
}

.chat-attachment-remove:active {
  background: var(--m-bg-press);
}

.chat-file-thumb {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border-radius: 7px;
  background: var(--m-bg);
  object-fit: cover;
}

.chat-composer {
  min-height: 52px;
}

.chat-composer-input {
  overflow-y: auto;
  scrollbar-width: none;
}

.chat-composer-input::-webkit-scrollbar {
  display: none;
}

.chat-composer-plus,
.chat-composer-mic {
  flex-shrink: 0;
  color: var(--m-text);
}

.chat-composer-mic {
  color: var(--m-text-secondary);
}

.chat-error {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  max-width: var(--m-content-max);
  margin: 0 auto 8px;
  padding: 8px 8px 8px 12px;
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg);
  color: var(--m-text-secondary);
  font-size: 13px;
  line-height: 1.4;
}

.chat-error-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  color: var(--m-muted);
}

.chat-error-text {
  display: -webkit-box;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.chat-error-retry {
  display: flex;
  align-items: center;
  min-height: 44px;
  flex-shrink: 0;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--m-text);
  font-size: 13px;
  font-weight: 600;
}

.chat-error-retry:active {
  background: var(--m-bg-press);
}

.chat-error-dismiss {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--m-muted);
}

.chat-error-dismiss:active {
  background: var(--m-bg-press);
}

.chat-drawer-overlay {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--m-overlay);
  animation: m-fade-in 0.18s ease;
}

.chat-drawer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  width: min(86vw, 340px);
  padding: calc(8px + var(--m-safe-top)) 0 calc(8px + var(--m-safe-bottom));
  border-right: 1px solid var(--m-border);
  background: var(--m-bg);
  animation: chat-drawer-in 0.22s var(--m-ease);
}

.chat-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 8px 6px 16px;
}

.chat-drawer-brand {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.2px;
}

.chat-drawer-close {
  color: var(--m-muted);
}

.chat-drawer-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  padding: 0 8px;
}

.chat-drawer-new {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  margin: 4px 0 12px;
  padding: 0 12px;
  border: 0;
  border-radius: 12px;
  background: var(--m-bg-elevated);
  color: var(--m-text);
  font-size: 16px;
  font-weight: 500;
  text-align: left;
}

.chat-drawer-new:active {
  background: var(--m-bg-press);
}

.chat-drawer-new-icon {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
}

.chat-drawer .m-search {
  margin: 0 0 8px;
}

.chat-search-clear {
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

.chat-search-clear::after {
  content: "";
  position: absolute;
  inset: -8px;
  border-radius: 999px;
}

.chat-search-clear:active {
  background: var(--m-bg-press);
}

.chat-drawer-list {
  flex: 1;
  min-height: 0;
  padding-bottom: 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
}

.chat-drawer-list::-webkit-scrollbar {
  display: none;
}

.chat-drawer .m-section {
  padding: 14px 10px 6px;
}

.chat-drawer-section:first-child {
  padding-top: 4px;
}

.chat-drawer-session {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 44px;
  padding: 9px 10px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--m-text);
  font-size: 15px;
  text-align: left;
}

.chat-drawer-session:active {
  background: var(--m-bg-press);
}

.chat-drawer-session[data-active="true"] {
  background: var(--m-bg-elevated);
  font-weight: 500;
}

.chat-drawer-session-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-drawer-empty {
  padding: 24px 10px;
  color: var(--m-text-secondary);
  font-size: 14px;
}

.chat-drawer-loading {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 16px 10px;
  color: var(--m-text-secondary);
  font-size: 14px;
}

.chat-drawer-foot {
  padding-top: 8px;
  border-top: 1px solid var(--m-border);
}

.chat-drawer-settings {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 0 10px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--m-text);
  font-size: 16px;
  text-align: left;
}

.chat-drawer-settings:active {
  background: var(--m-bg-press);
}

.chat-drawer-settings-icon {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  color: var(--m-text-secondary);
}

.chat-drawer-settings-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-reasoning {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin: 2px 0 4px;
  overflow: hidden;
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg-elevated);
  overflow-wrap: anywhere;
}

.chat-reasoning-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  min-height: 44px;
  padding: 8px 8px 8px 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--m-text-secondary);
  font-size: 13px;
  line-height: 1.4;
  text-align: left;
  overflow-wrap: anywhere;
}

.chat-reasoning-toggle:active {
  background: var(--m-bg-press);
}

.chat-reasoning-label {
  flex-shrink: 0;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.chat-reasoning-preview {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--m-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-reasoning-chevron {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  color: var(--m-faint);
  transition: transform 0.18s var(--m-ease);
}

.chat-reasoning-chevron[data-open="true"] {
  transform: rotate(90deg);
}

.chat-reasoning-body {
  min-width: 0;
  max-width: 100%;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--m-border);
  color: var(--m-text-secondary);
  font-size: 13px;
  line-height: 1.55;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.chat-reasoning-body .chat-markdown {
  color: inherit;
  font-size: inherit;
  line-height: inherit;
}

.chat-reasoning-body pre,
.chat-reasoning-body code {
  font-size: 12px;
}

.m-chat,
.m-assistant,
.chat-thread {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}

.m-assistant {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.m-row-user {
  min-width: 0;
  max-width: 100%;
}

.m-bubble,
.chat-user-bubble {
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.chat-user-text {
  display: block;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.chat-markdown {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.chat-markdown p,
.chat-markdown li,
.chat-markdown blockquote,
.chat-markdown h1,
.chat-markdown h2,
.chat-markdown h3 {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.chat-markdown a {
  overflow-wrap: anywhere;
  word-break: break-all;
}

.chat-markdown code {
  overflow-wrap: anywhere;
  word-break: break-word;
  white-space: pre-wrap;
}

.chat-markdown pre {
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
  overflow-wrap: normal;
  word-break: normal;
}

.chat-markdown pre code {
  overflow-wrap: normal;
  word-break: normal;
  white-space: pre;
}

.chat-table-wrap {
  max-width: 100%;
  min-width: 0;
  margin: 12px 0;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg-elevated);
  -webkit-overflow-scrolling: touch;
}

.chat-table-wrap table {
  width: 100%;
  min-width: 320px;
  border-collapse: collapse;
  font-size: 13px;
  line-height: 1.45;
}

.chat-table-wrap th,
.chat-table-wrap td {
  min-width: 0;
  padding: 8px 10px;
  border-bottom: 1px solid var(--m-border);
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.chat-table-wrap tr:last-child th,
.chat-table-wrap tr:last-child td {
  border-bottom: 0;
}

.chat-table-wrap th {
  color: var(--m-text-secondary);
  font-weight: 600;
}

.chat-code {
  max-width: 100%;
  min-width: 0;
}

.chat-code pre {
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
}

.chat-code pre code {
  overflow-wrap: normal;
  word-break: normal;
  white-space: pre;
}

.chat-files,
.chat-file,
.m-tool-detail,
.m-tool-detail-text {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.chat-openui {
  overflow-wrap: anywhere;
}

.chat-openui img {
  max-width: 100%;
  height: auto;
}

.chat-openui pre {
  max-width: 100%;
  overflow-x: auto;
}

.chat-openui a {
  overflow-wrap: anywhere;
  word-break: break-all;
}

.m-header-center {
  min-width: 0;
}

.m-title-button {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}

.m-composer-input {
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

@keyframes chat-drawer-in {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(0);
  }
}
`
