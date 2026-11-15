export function clampScrollTop(element: HTMLElement, target: number): number {
  return Math.max(0, Math.min(target, element.scrollHeight - element.clientHeight))
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return true
  if (typeof window.matchMedia !== "function") return true
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

export interface SmoothScrollOptions {
  reducedMotion?: () => boolean
  /** Called before every scrollTop write so the caller can tag it as layout-owned. */
  onWrite?: (top: number) => void
  /** Called when an animation reaches its target. `cancel` does not call it. */
  onSettled?: () => void
}

export interface SmoothScroll {
  to(target: number, options?: { duration?: number }): void
  toEnd(options?: { duration?: number }): void
  cancel(): void
  animating(): boolean
}

// Auto-follow during streaming is a stream of small scroll adjustments.
// Exponential smoothing eases a fixed fraction of the remaining distance each
// frame, so the view glides continuously with the content instead of stepping
// or restarting an animation on every resize.
export function createSmoothScroll(
  getElement: () => HTMLElement | null,
  options?: SmoothScrollOptions,
): SmoothScroll {
  const reducedMotion = options?.reducedMotion ?? prefersReducedMotion
  let frame: number | undefined
  let last = 0
  let target = 0
  let followEnd = false

  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }

  const settle = () => {
    cancel()
    options?.onSettled?.()
  }

  const write = (element: HTMLElement, top: number) => {
    options?.onWrite?.(top)
    element.scrollTop = top
  }

  // The bottom moves while content streams. Re-clamp every frame so a target
  // computed before a resize can never point past the current range: writing
  // an out-of-range value clamps at the bottom, leaves a non-zero distance,
  // and makes the animation write forever.
  const currentTarget = (element: HTMLElement) =>
    followEnd ? clampScrollTop(element, element.scrollHeight - element.clientHeight) : clampScrollTop(element, target)

  const step = (now: number) => {
    const element = getElement()
    if (element === null) {
      settle()
      return
    }
    if (reducedMotion()) {
      write(element, currentTarget(element))
      settle()
      return
    }

    const dt = Math.min(64, Math.max(1, now - last))
    last = now
    const next = currentTarget(element)
    const distance = next - element.scrollTop
    if (Math.abs(distance) < 0.5) {
      if (distance !== 0) write(element, next)
      settle()
      return
    }
    write(element, element.scrollTop + distance * (1 - Math.exp(-dt / 90)))
    frame = requestAnimationFrame(step)
  }

  const start = () => {
    const element = getElement()
    if (element === null) {
      settle()
      return
    }
    const next = currentTarget(element)
    if (Math.abs(element.scrollTop - next) < 1 || reducedMotion()) {
      write(element, next)
      settle()
      return
    }
    last = performance.now()
    frame = requestAnimationFrame(step)
  }

  const to = (next: number) => {
    cancel()
    followEnd = false
    target = next
    start()
  }

  const toEnd = () => {
    cancel()
    followEnd = true
    start()
  }

  return { to, toEnd, cancel, animating: () => frame !== undefined }
}
