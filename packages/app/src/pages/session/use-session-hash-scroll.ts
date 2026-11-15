import type { UserMessage } from "@opencode-ai/sdk/v2"
import { useLocation, useNavigate } from "@solidjs/router"
import { createEffect, createMemo, onCleanup, onMount } from "solid-js"
import { messageIdFromHash } from "./message-id-from-hash"
import { registerMessageScroll } from "./message-scroll-request"

export const useSessionHashScroll = (input: {
  sessionKey: () => string
  sessionID: () => string | undefined
  messagesReady: () => boolean
  visibleUserMessages: () => UserMessage[]
  historyMore: () => boolean
  historyLoading: () => boolean
  loadMore: (sessionID: string) => Promise<void>
  currentMessageId: () => string | undefined
  pendingMessage: () => string | undefined
  setPendingMessage: (value: string | undefined) => void
  setActiveMessage: (message: UserMessage | undefined) => void
  autoScroll: { pause: () => void; forceScrollToBottom: () => void }
  scroller: () => HTMLDivElement | undefined
  anchor: (id: string) => string
  revealMessage?: (id: string) => void
  scheduleScrollState: (el: HTMLDivElement) => void
  consumePendingMessage: (key: string) => string | undefined
}) => {
  const visibleUserMessages = createMemo(() => input.visibleUserMessages())
  const messageById = createMemo(() => new Map(visibleUserMessages().map((m) => [m.id, m])))
  let pendingKey = ""
  let clearing = false

  const location = useLocation()
  const navigate = useNavigate()

  const frames = new Set<number>()
  const queue = (fn: () => void) => {
    const id = requestAnimationFrame(() => {
      frames.delete(id)
      fn()
    })
    frames.add(id)
  }
  const cancel = () => {
    for (const id of frames) cancelAnimationFrame(id)
    frames.clear()
  }

  // A browser smooth scroll started by an earlier hash jump keeps interpolating
  // until something writes an explicit position. Cancelling before every new
  // owner writes keeps one animation from easing underneath another.
  const cancelNativeScroll = () => {
    const root = input.scroller()
    if (!root) return
    root.scrollTo({ top: root.scrollTop, behavior: "instant" })
  }

  const clearMessageHash = () => {
    cancel()
    cancelNativeScroll()
    input.consumePendingMessage(input.sessionKey())
    if (input.pendingMessage()) input.setPendingMessage(undefined)
    if (!location.hash) return
    clearing = true
    navigate(location.pathname + location.search, { replace: true })
  }

  const updateHash = (id: string) => {
    const hash = `#${input.anchor(id)}`
    if (location.hash === hash) return
    clearing = false
    navigate(location.pathname + location.search + hash, {
      replace: true,
    })
  }

  const scrollToElement = (el: HTMLElement, behavior: ScrollBehavior) => {
    const root = input.scroller()
    if (!root) return false

    const a = el.getBoundingClientRect()
    const b = root.getBoundingClientRect()
    const sticky = root.querySelector("[data-session-title]")
    const inset = sticky instanceof HTMLElement ? sticky.offsetHeight : 0
    const top = Math.max(0, a.top - b.top + root.scrollTop - inset)
    cancelNativeScroll()
    root.scrollTo({ top, behavior })
    return true
  }

  const seek = (id: string, behavior: ScrollBehavior, left = 4): boolean => {
    input.revealMessage?.(id)
    const el = document.getElementById(input.anchor(id))
    if (el) return scrollToElement(el, behavior)
    if (left <= 0) return false
    queue(() => {
      seek(id, behavior, left - 1)
    })
    return false
  }

  const scrollToMessage = (message: UserMessage, behavior: ScrollBehavior = "smooth") => {
    cancel()
    cancelNativeScroll()
    if (input.currentMessageId() !== message.id) input.setActiveMessage(message)
    input.revealMessage?.(message.id)

    if (seek(message.id, behavior)) {
      updateHash(message.id)
      return
    }

    updateHash(message.id)
  }

  const applyHash = (behavior: ScrollBehavior) => {
    const hash = location.hash.slice(1)
    if (!hash) {
      input.autoScroll.forceScrollToBottom()
      const el = input.scroller()
      if (el) input.scheduleScrollState(el)
      return
    }

    const messageId = messageIdFromHash(hash)
    if (messageId) {
      input.autoScroll.pause()
      const msg = messageById().get(messageId)
      if (msg) {
        scrollToMessage(msg, behavior)
        return
      }
      return
    }

    const target = document.getElementById(hash)
    if (target) {
      input.autoScroll.pause()
      scrollToElement(target, behavior)
      return
    }

    input.autoScroll.forceScrollToBottom()
    const el = input.scroller()
    if (el) input.scheduleScrollState(el)
  }

  createEffect(() => {
    const hash = location.hash
    if (!hash) clearing = false
    if (!input.sessionID() || !input.messagesReady()) return
    cancel()
    queue(() => applyHash("auto"))
  })

  createEffect(() => {
    if (!input.sessionID() || !input.messagesReady()) return

    visibleUserMessages()

    let targetId = input.pendingMessage()
    if (!targetId) {
      const key = input.sessionKey()
      if (pendingKey !== key) {
        pendingKey = key
        const next = input.consumePendingMessage(key)
        if (next) {
          input.setPendingMessage(next)
          targetId = next
        }
      }
    }

    if (!targetId && !clearing) targetId = messageIdFromHash(location.hash)
    if (!targetId) return

    const pending = input.pendingMessage() === targetId
    const msg = messageById().get(targetId)
    if (!msg) return

    if (pending) input.setPendingMessage(undefined)
    if (input.currentMessageId() === targetId && !pending) return

    input.autoScroll.pause()
    cancel()
    queue(() => scrollToMessage(msg, "auto"))
  })

  createEffect(() => {
    const sessionID = input.sessionID()
    if (!sessionID || !input.messagesReady()) return

    visibleUserMessages()

    let targetId = input.pendingMessage()
    if (!targetId && !clearing) targetId = messageIdFromHash(location.hash)
    if (!targetId) return
    if (messageById().has(targetId)) return
    if (!input.historyMore() || input.historyLoading()) return

    void input.loadMore(sessionID)
  })

  onMount(() => {
    if (typeof window !== "undefined" && "scrollRestoration" in window.history) {
      window.history.scrollRestoration = "manual"
    }
  })

  onCleanup(cancel)

  // Actions outside the timeline (jump-to-message, Find Anything) ask the
  // mounted session to scroll instead of racing it with their own
  // `scrollIntoView`. The request also works when the message hash is already
  // current, which plain hash navigation cannot re-trigger.
  onCleanup(
    registerMessageScroll((sessionID, messageID) => {
      if (sessionID !== input.sessionID() || !input.messagesReady()) return false
      const message = messageById().get(messageID)
      if (!message) return false
      input.autoScroll.pause()
      scrollToMessage(message, "auto")
      return true
    }),
  )

  // A hash or pending message can name a message that no longer exists (deleted
  // or reverted). Without this, the session opens at the top with follow
  // disabled and never recovers, and the history loader walks every remaining
  // page looking for it. Wait a few frames for virtualization to reveal a real
  // target, then abandon the stale one and return to the latest turn.
  let missing:
    | { token: string; frame: number | undefined; attempts: number }
    | undefined
  const stopMissingCheck = () => {
    if (missing?.frame !== undefined) cancelAnimationFrame(missing.frame)
    missing = undefined
  }
  createEffect(() => {
    const sessionID = input.sessionID()
    const key = input.sessionKey()
    const ready = input.messagesReady()
    const more = input.historyMore()
    const loading = input.historyLoading()
    visibleUserMessages()
    const targetId = input.pendingMessage() ?? (clearing ? undefined : messageIdFromHash(location.hash))

    stopMissingCheck()
    if (!sessionID || !ready || more || loading || !targetId) return
    if (messageById().has(targetId)) return

    const state = { token: `${key}\0${targetId}`, frame: undefined as number | undefined, attempts: 0 }
    missing = state
    const check = () => {
      state.frame = undefined
      if (missing !== state) return
      if (!input.messagesReady() || input.historyMore() || input.historyLoading()) return
      if (messageById().has(targetId) || document.getElementById(input.anchor(targetId))) {
        missing = undefined
        return
      }
      if (state.attempts++ < 20) {
        state.frame = requestAnimationFrame(check)
        return
      }
      missing = undefined
      input.setPendingMessage(undefined)
      clearMessageHash()
      input.autoScroll.forceScrollToBottom()
      const el = input.scroller()
      if (el) input.scheduleScrollState(el)
    }
    state.frame = requestAnimationFrame(check)
  })
  onCleanup(stopMissingCheck)

  return {
    clearMessageHash,
    scrollToMessage,
    applyHash,
  }
}
