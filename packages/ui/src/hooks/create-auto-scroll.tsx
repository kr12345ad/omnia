import { createEffect, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { createEventListener } from "@solid-primitives/event-listener"
import { createResizeObserver } from "@solid-primitives/resize-observer"

export interface AutoScrollOptions {
  working: () => boolean
  /**
   * Whether this hook owns the bottom. A virtualized list that anchors its own
   * end has to answer `false`: two followers easing the same scrollTop towards
   * targets that drift apart is what makes the view bounce while content
   * streams. Tracking of user intent keeps running either way.
   */
  follow?: () => boolean
  onUserInteracted?: () => void
  overflowAnchor?: "none" | "auto" | "dynamic"
  bottomThreshold?: number
}

/**
 * Where a scroll event came from. A layout reflow (a width change rewrapping
 * rows) and a programmatic anchor write both move `scrollTop`, but neither is
 * the user leaving the bottom.
 */
export type ScrollSource = "user" | "programmatic" | "layout"

/** Resolve a scroll event's origin. Layout wins over an older gesture. */
export function resolveScrollSource(input: {
  programmatic: boolean
  layout: boolean
  lastInputAt: number
  now: number
  inputWindow?: number
}): ScrollSource {
  if (input.programmatic) return "programmatic"
  if (input.layout) return "layout"
  if (input.now - input.lastInputAt < (input.inputWindow ?? 300)) return "user"
  return "layout"
}

export type ScrollMove = "ignore" | "bottom" | "depart" | "hold"

/**
 * Decide what one scroll event means for bottom-following. Only a user scroll
 * can leave or reset the bottom; layout and programmatic moves are ignored so
 * a reflow cannot turn into a false "user scrolled away".
 */
export function classifyScroll(input: {
  source: ScrollSource
  previous: number | undefined
  next: number
  scrollable: boolean
  distanceFromBottom: number
  threshold: number
}): ScrollMove {
  if (input.source !== "user") return "ignore"
  if (!input.scrollable || input.distanceFromBottom < input.threshold) return "bottom"
  if (didScrollUp(input.previous, input.next)) return "depart"
  return "hold"
}

function reducedMotion(): boolean {
  if (typeof window === "undefined") return true
  if (typeof window.matchMedia !== "function") return true
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

/**
 * A scroll is the user leaving the bottom when it moves the viewport back up.
 * A single pixel is allowed for rounded layout values and scroll-event jitter.
 */
export function didScrollUp(previous: number | undefined, next: number) {
  return previous !== undefined && next < previous - 1
}

/** Whether a nested scrollable can still consume a wheel gesture in this direction. */
export function nestedConsumesWheel(
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
  deltaY: number,
) {
  if (deltaY < 0) return element.scrollTop > 0
  if (deltaY > 0) return element.scrollTop + element.clientHeight < element.scrollHeight - 1
  return false
}

export function createAutoScroll(options: AutoScrollOptions) {
  let settling = false
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let autoTimer: ReturnType<typeof setTimeout> | undefined
  let auto: { top: number; time: number } | undefined
  let followFrame: number | undefined
  let followLast = 0
  let lastScrollTop: number | undefined

  const threshold = () => options.bottomThreshold ?? 10

  const [store, setStore] = createStore({
    contentRef: undefined as HTMLElement | undefined,
    scrollRef: undefined as HTMLElement | undefined,
    userScrolled: false,
  })

  const following = () => options.follow?.() ?? true
  const active = () => following() && (options.working() || settling)

  const distanceFromBottom = (el: HTMLElement) => {
    return el.scrollHeight - el.clientHeight - el.scrollTop
  }

  const canScroll = (el: HTMLElement) => {
    return el.scrollHeight - el.clientHeight > 1
  }

  // Browsers can dispatch scroll events asynchronously. If new content arrives
  // between us calling `scrollTo()` and the subsequent `scroll` event firing,
  // the handler can see a non-zero `distanceFromBottom` and incorrectly assume
  // the user scrolled.
  // Record where we actually put the viewport, not where we meant to put it.
  // Streaming content grows between the write and the scroll event it produces,
  // so a target recorded up front stops matching the position the browser then
  // reports — the old reading made every auto scroll look like the user leaving
  // the bottom, which handed the anchor back to the browser mid-reply.
  const markAuto = (el: HTMLElement) => {
    auto = {
      top: el.scrollTop,
      time: Date.now(),
    }

    if (autoTimer) clearTimeout(autoTimer)
    autoTimer = setTimeout(() => {
      auto = undefined
      autoTimer = undefined
    }, 1500)
  }

  const isAuto = (el: HTMLElement) => {
    const a = auto
    if (!a) return false

    if (Date.now() - a.time > 1500) {
      auto = undefined
      return false
    }

    return Math.abs(el.scrollTop - a.top) < 2
  }

  const cancelFollow = () => {
    if (followFrame !== undefined) cancelAnimationFrame(followFrame)
    followFrame = undefined
  }

  // Follow the bottom with exponential smoothing instead of assigning the
  // position or restarting an animation per resize: each frame eases a fixed
  // fraction of the remaining distance, so streaming content produces one
  // continuous, genuinely fluid glide that never steps or snaps.
  const stepFollow = (now: number) => {
    const el = store.scrollRef
    if (!el) {
      cancelFollow()
      return
    }
    // A wheel, key, or scrollbar gesture may have stopped following between
    // frames; never keep writing over the user's position.
    if (store.userScrolled) {
      cancelFollow()
      return
    }
    const dt = Math.min(64, Math.max(1, now - followLast))
    followLast = now
    const target = Math.max(0, el.scrollHeight - el.clientHeight)
    const distance = target - el.scrollTop
    if (Math.abs(distance) < 0.5) {
      el.scrollTop = target
      markAuto(el)
      cancelFollow()
      return
    }
    el.scrollTop += distance * (1 - Math.exp(-dt / 90))
    markAuto(el)
    followFrame = requestAnimationFrame(stepFollow)
  }

  const startFollow = () => {
    if (followFrame !== undefined) return
    followLast = performance.now()
    followFrame = requestAnimationFrame(stepFollow)
  }

  const scrollToBottomNow = (_behavior: ScrollBehavior) => {
    const el = store.scrollRef
    if (!el) return
    // A virtualized list that anchors its own end (`follow: false`) must not
    // start a second eased writer: an RAF loop chasing a moving bottom runs for
    // the whole stream and swallows every user scroll event. Leave the jump to
    // the virtualizer/smooth-scroll owner and only cancel stale follow work.
    if (!following()) {
      cancelFollow()
      return
    }
    if (reducedMotion()) {
      cancelFollow()
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
      markAuto(el)
      return
    }
    startFollow()
  }

  const scrollToBottom = (force: boolean) => {
    if (!force && !active()) return

    if (force && store.userScrolled) setStore("userScrolled", false)

    const el = store.scrollRef
    if (!el) return

    if (!force && store.userScrolled) return

    const distance = distanceFromBottom(el)
    if (distance < 2) {
      markAuto(el)
      return
    }

    // For auto-following content we prefer immediate updates to avoid
    // visible "catch up" animations while content is still settling.
    scrollToBottomNow("auto")
  }

  const stop = () => {
    cancelFollow()
    const el = store.scrollRef
    if (!el) return
    if (!canScroll(el)) {
      if (store.userScrolled) setStore("userScrolled", false)
      return
    }
    if (store.userScrolled) return

    setStore("userScrolled", true)
    options.onUserInteracted?.()
  }

  // Input cancels writers immediately. Mark the viewport as user-owned only
  // when it has actually left the bottom; interacting at the bottom must not
  // disable following.
  const cancel = () => {
    cancelFollow()
    const el = store.scrollRef
    if (!el) return
    if (!canScroll(el) || distanceFromBottom(el) < threshold()) return
    if (store.userScrolled) return

    setStore("userScrolled", true)
    options.onUserInteracted?.()
  }

  const handleWheel = (e: WheelEvent) => {
    if (e.deltaY === 0) return
    // If the user is scrolling within a nested scrollable region (tool output,
    // code block, etc), don't treat it as leaving the "follow bottom" mode.
    // Those regions opt in via `data-scrollable`. Once the nested region has
    // reached its top the wheel chains to the transcript, so it must stop
    // following too.
    const el = store.scrollRef
    const target = e.target instanceof Element ? e.target : undefined
    const nested = target?.closest<HTMLElement>("[data-scrollable]")
    if (el && nested && nested !== el && nestedConsumesWheel(nested, e.deltaY)) {
      cancel()
      return
    }
    // A wheel in either direction must stop our eased writer before the
    // browser applies the gesture. A downward wheel at the bottom should not
    // mark the viewport as user-scrolled, so only an upward gesture departs.
    if (e.deltaY < 0) {
      stop()
      return
    }
    cancel()
  }

  const handleScroll = (source: ScrollSource = "user") => {
    const el = store.scrollRef
    if (!el) return

    const previous = lastScrollTop
    lastScrollTop = el.scrollTop
    const move = classifyScroll({
      source,
      previous,
      next: el.scrollTop,
      scrollable: canScroll(el),
      distanceFromBottom: distanceFromBottom(el),
      threshold: threshold(),
    })

    if (move === "ignore") return

    if (move === "bottom") {
      if (store.userScrolled) setStore("userScrolled", false)
      return
    }

    if (move === "depart") {
      stop()
      return
    }

    // A forward user scroll while following is already at the bottom; only
    // resume the eased writer when it is our own previous auto write.
    if (followFrame === undefined && !store.userScrolled && isAuto(el)) scrollToBottom(false)
  }

  const handleInteraction = () => {
    // Any pointer interaction cancels an in-flight writer. Content can still be
    // anchored while `follow` is false (a virtualized list owns the bottom);
    // selecting text must stop that too.
    cancel()
    if (!options.working() && !settling) return
    const selection = window.getSelection()
    if (selection && selection.toString().length > 0) {
      stop()
    }
  }

  const updateOverflowAnchor = (el: HTMLElement) => {
    const mode = options.overflowAnchor ?? "dynamic"

    if (mode === "none") {
      el.style.overflowAnchor = "none"
      return
    }

    if (mode === "auto") {
      el.style.overflowAnchor = "auto"
      return
    }

    el.style.overflowAnchor = store.userScrolled ? "auto" : "none"
  }

  createResizeObserver(
    () => store.contentRef,
    () => {
      const el = store.scrollRef
      // A reflow can make content taller or shorter; it is layout, not the
      // user returning to the bottom. Never clear their departure here.
      if (!el || !canScroll(el)) return
      if (!active()) return
      if (store.userScrolled) return
      // ResizeObserver fires after layout, before paint.
      // Keep the bottom locked in the same frame to avoid visible
      // "jump up then catch up" artifacts while streaming content.
      scrollToBottom(false)
    },
  )

  onCleanup(cancelFollow)

  createEffect(
    on(options.working, (working: boolean) => {
      settling = false
      if (settleTimer) clearTimeout(settleTimer)
      settleTimer = undefined

      if (working) {
        if (!store.userScrolled) scrollToBottom(true)
        return
      }

      settling = true
      settleTimer = setTimeout(() => {
        settling = false
      }, 300)
    }),
  )

  createEffect(() => {
    // Track `userScrolled` even before `scrollRef` is attached, so we can
    // update overflow anchoring once the element exists.
    store.userScrolled
    const el = store.scrollRef
    if (!el) return
    updateOverflowAnchor(el)
  })

  createEventListener(() => store.scrollRef, "wheel", handleWheel, { passive: true })

  onCleanup(() => {
    if (settleTimer) clearTimeout(settleTimer)
    if (autoTimer) clearTimeout(autoTimer)
  })

  return {
    scrollRef: (el: HTMLElement | undefined) => {
      if (el !== store.scrollRef) lastScrollTop = undefined
      setStore("scrollRef", el)
    },
    contentRef: (el: HTMLElement | undefined) => setStore("contentRef", el),
    handleScroll,
    handleInteraction,
    cancel,
    pause: stop,
    resume: () => {
      if (store.userScrolled) setStore("userScrolled", false)
      scrollToBottom(true)
    },
    scrollToBottom: () => scrollToBottom(false),
    forceScrollToBottom: () => scrollToBottom(true),
    userScrolled: () => store.userScrolled,
  }
}
