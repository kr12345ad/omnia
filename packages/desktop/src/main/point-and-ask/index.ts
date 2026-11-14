import { BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen } from "electron"
import type { Display, Event, Input, MouseInputEvent, NativeImage } from "electron"
import type { DesktopCapturerSource } from "electron"
import { write as writeLog } from "../logging"
import {
  DEFAULT_POINT_AND_ASK_SHORTCUT,
  POINT_AND_ASK_CHANNELS,
  normalizePointAndAskElement,
  type PointAndAskCaptureResult,
  type PointAndAskElement,
  type PointAndAskElementProvider,
  type PointAndAskPayload,
  type PointAndAskPoint,
  type PointAndAskRect,
} from "./types"

export {
  DEFAULT_POINT_AND_ASK_SHORTCUT,
  POINT_AND_ASK_CHANNELS,
  isPointAndAskPayload,
  normalizePointAndAskElement,
  validatePointAndAskPayload,
} from "./types"
export type {
  PointAndAskCaptureResult,
  PointAndAskElement,
  PointAndAskElementProvider,
  PointAndAskErrorCode,
  PointAndAskPayload,
  PointAndAskPoint,
  PointAndAskProviderInput,
  PointAndAskRect,
} from "./types"

export type PointAndAskControllerOptions = {
  /** Electron accelerator; defaults to Alt+Shift+P. */
  readonly shortcut?: string
  /**
   * Accessibility provider supplied by integration. When omitted, Point & Ask
   * still captures the screen and point, but no element metadata.
   */
  readonly provider?: PointAndAskElementProvider
  /** Register the shortcut immediately. Call again once the app is ready. */
  readonly registerShortcut?: boolean
  /** Longest edge of the captured PNG, preserving aspect ratio. */
  readonly screenshotMaxDimension?: number
  /**
   * Permission hook supplied by integration. Point & Ask reads the screen, so
   * the existing SCREEN_READ gate should decide before Electron captures it.
   */
  readonly authorize?: (input: {
    readonly displayId: string
    readonly width: number
    readonly height: number
  }) => boolean | Promise<boolean>
  /** Where shortcut captures are announced. Defaults to every app window. */
  readonly emitCaptured?: (payload: PointAndAskPayload) => void
  /** Shortcut failures have no renderer promise to reject; report them here. */
  readonly onError?: (error: { readonly code: Extract<PointAndAskCaptureResult, { ok: false }>["code"]; readonly message: string }) => void
  readonly now?: () => number
}

export type PointAndAskController = {
  registerShortcut(accelerator?: string): boolean
  unregisterShortcut(): void
  isShortcutRegistered(): boolean
  capture(): Promise<PointAndAskCaptureResult>
  cancel(): void
  isActive(): boolean
  dispose(): void
}

type Session = {
  readonly settle: (result: PointAndAskCaptureResult) => void
  readonly window: BrowserWindow
}

type ScreenshotFailure = Extract<ScreenshotResult, { ok: false }>

type ScreenshotResult =
  | { readonly ok: true; readonly base64: string }
  | {
      readonly ok: false
      readonly code: "screenshot_blocked" | "screenshot_empty" | "screenshot_unavailable" | "unknown"
      readonly message: string
    }

type PendingAction = { readonly type: "capture"; readonly point: PointAndAskPoint } | { readonly type: "cancel" }

const DEFAULT_MAX_DIMENSION = 2560
const SCREENSHOT_TIMEOUT_MS = 15_000
const PROVIDER_TIMEOUT_MS = 2_500
const BLUR_GRACE_MS = 250
const POINTER_FALLBACK_MS = 800

// The overlay is a self-contained data URL so Point & Ask does not depend on
// the renderer build or on a second HTML entry. It draws only the halo/crosshair
// language, never text: copy stays in the app's i18n layer.
const OVERLAY_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Omnia</title>
<style>
  :root { color-scheme: dark; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    cursor: crosshair;
    user-select: none;
    -webkit-user-select: none;
  }
  .edge {
    position: fixed;
    inset: 0;
    pointer-events: none;
    border: 1px solid rgba(147, 197, 253, 0.55);
    box-shadow:
      inset 0 0 0 1px rgba(59, 130, 246, 0.18),
      inset 0 0 46px rgba(37, 99, 235, 0.22),
      inset 0 0 120px rgba(37, 99, 235, 0.1);
    animation: breathe 3.6s ease-in-out infinite;
  }
  .corner {
    position: fixed;
    width: 34px;
    height: 34px;
    pointer-events: none;
    border-color: rgba(191, 219, 254, 0.85);
    filter: drop-shadow(0 0 8px rgba(59, 130, 246, 0.7));
  }
  .corner.tl { top: 14px; left: 14px; border-top: 2px solid; border-left: 2px solid; border-radius: 6px 0 0 0; }
  .corner.tr { top: 14px; right: 14px; border-top: 2px solid; border-right: 2px solid; border-radius: 0 6px 0 0; }
  .corner.bl { bottom: 14px; left: 14px; border-bottom: 2px solid; border-left: 2px solid; border-radius: 0 0 0 6px; }
  .corner.br { bottom: 14px; right: 14px; border-bottom: 2px solid; border-right: 2px solid; border-radius: 0 0 6px 0; }
  .crosshair {
    position: fixed;
    left: 50%;
    top: 50%;
    width: 18px;
    height: 18px;
    margin: -9px 0 0 -9px;
    pointer-events: none;
    opacity: 0.001;
    border: 1px solid rgba(147, 197, 253, 0.8);
    border-radius: 50%;
    box-shadow: 0 0 0 1px rgba(2, 6, 23, 0.45), 0 0 14px rgba(59, 130, 246, 0.65);
  }
  @keyframes breathe {
    0%, 100% { opacity: 0.72; }
    50% { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .edge { animation: none; opacity: 0.85; }
  }
</style>
</head>
<body>
  <div class="edge"></div>
  <div class="corner tl"></div>
  <div class="corner tr"></div>
  <div class="corner bl"></div>
  <div class="corner br"></div>
  <div class="crosshair"></div>
  <script>
    window.addEventListener("contextmenu", (event) => event.preventDefault())
    window.addEventListener("dragstart", (event) => event.preventDefault())
  </script>
</body>
</html>`

const OVERLAY_URL = `data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`

export function createPointAndAskController(options: PointAndAskControllerOptions = {}): PointAndAskController {
  const now = options.now ?? Date.now
  const maxDimension = Math.max(320, options.screenshotMaxDimension ?? DEFAULT_MAX_DIMENSION)
  let accelerator = options.shortcut ?? DEFAULT_POINT_AND_ASK_SHORTCUT
  let registered = false
  let disposed = false
  let starting = false
  let cancelRequested = false
  let session: Session | undefined

  const announce = (payload: PointAndAskPayload) => {
    if (options.emitCaptured) {
      options.emitCaptured(payload)
      return
    }
    for (const target of BrowserWindow.getAllWindows()) {
      if (target.isDestroyed()) continue
      target.webContents.send(POINT_AND_ASK_CHANNELS.captured, payload)
    }
  }

  const registerShortcut = (next?: string): boolean => {
    if (disposed) return false
    if (next !== undefined && next !== accelerator) {
      unregisterShortcut()
      accelerator = next
    }
    if (registered) return true
    try {
      registered = globalShortcut.register(accelerator, () => {
        void captureFromShortcut()
      })
    } catch (error) {
      writeLog("point-and-ask", "failed to register shortcut", { accelerator, error }, "warn")
      registered = false
    }
    if (!registered) writeLog("point-and-ask", "shortcut is unavailable", { accelerator }, "warn")
    return registered
  }

  const unregisterShortcut = () => {
    if (!registered) return
    registered = false
    globalShortcut.unregister(accelerator)
  }

  const captureFromShortcut = async () => {
    const result = await capture()
    if (!result.ok) {
      writeLog("point-and-ask", "shortcut capture did not complete", { code: result.code }, "warn")
      options.onError?.({ code: result.code, message: result.message })
      return
    }
    announce(result.payload)
  }

  const capture = async (): Promise<PointAndAskCaptureResult> => {
    if (disposed) return failure("unsupported", "Point & Ask has been disposed.")
    if (session || starting) return failure("busy", "Another Point & Ask capture is already running.")
    starting = true
    cancelRequested = false
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    if (options.authorize !== undefined) {
      let allowed = false
      try {
        allowed = await options.authorize({
          displayId: String(display.id),
          width: display.size.width,
          height: display.size.height,
        })
      } catch (error) {
        writeLog("point-and-ask", "screen capture authorization failed", { error }, "warn")
      }
      if (!allowed) {
        starting = false
        return failure("forbidden", "Screen capture is not permitted for this session.")
      }
    }
    if (cancelRequested) {
      starting = false
      return failure("cancelled", "The capture was cancelled before the screenshot.")
    }
    const screenshot = await grabScreenshot(display, maxDimension).catch((error: unknown) => {
      return { ok: false as const, code: "unknown" as const, message: errorMessage(error) }
    })
    starting = false
    if (cancelRequested) return failure("cancelled", "The capture was cancelled before the overlay opened.")
    if (!screenshot.ok) return { ok: false, code: screenshot.code, message: screenshot.message }
    return openOverlay(display, screenshot.base64).catch((error: unknown) => {
      return failure("overlay_failed", `The pointing overlay could not be opened: ${errorMessage(error)}`)
    })
  }

  const openOverlay = (display: Display, screenshotPngBase64: string) =>
    new Promise<PointAndAskCaptureResult>((resolve) => {
      if (disposed) {
        resolve(failure("unsupported", "Point & Ask has been disposed."))
        return
      }

      const overlay = new BrowserWindow({
        ...display.bounds,
        show: false,
        transparent: true,
        frame: false,
        hasShadow: false,
        skipTaskbar: true,
        focusable: true,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        acceptFirstMouse: true,
        title: "Omnia",
        backgroundColor: "#00000000",
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false,
        },
      })

      let settled = false
      let finishing = false
      let shownAt = Number.POSITIVE_INFINITY
      let pending: PendingAction | undefined
      let pointerFallback: ReturnType<typeof setTimeout> | undefined

      const onDisplayChange = () => {
        if (finishing || settled) return
        settle(failure("display_changed", "The display configuration changed while the overlay was open."))
      }

      const clearPointerFallback = () => {
        if (pointerFallback === undefined) return
        clearTimeout(pointerFallback)
        pointerFallback = undefined
      }

      const settle = (result: PointAndAskCaptureResult) => {
        if (settled) return
        settled = true
        finishing = true
        pending = undefined
        clearPointerFallback()
        screen.removeListener("display-added", onDisplayChange)
        screen.removeListener("display-removed", onDisplayChange)
        screen.removeListener("display-metrics-changed", onDisplayChange)
        if (!overlay.isDestroyed()) overlay.destroy()
        if (session?.window === overlay) session = undefined
        resolve(result)
      }

      const show = () => {
        if (settled || overlay.isDestroyed() || overlay.isVisible()) return
        shownAt = now()
        overlay.setBounds(display.bounds)
        overlay.show()
        overlay.focus()
      }

      const resolveElement = async (point: PointAndAskPoint): Promise<PointAndAskElement | undefined> => {
        const provider = options.provider
        if (provider === undefined) return undefined
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const timeout = new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), PROVIDER_TIMEOUT_MS)
            timer.unref?.()
          })
          const resolved = await Promise.race([
            provider.resolve({
              point,
              display: {
                id: String(display.id),
                bounds: { ...display.bounds },
                scaleFactor: display.scaleFactor,
              },
            }),
            timeout,
          ])
          return normalizePointAndAskElement(resolved)
        } catch (error) {
          writeLog("point-and-ask", "accessibility provider failed", { error }, "warn")
          return undefined
        } finally {
          if (timer !== undefined) clearTimeout(timer)
        }
      }

      const commit = async (point: PointAndAskPoint) => {
        const capturedAt = now()
        // The pointer release has already been swallowed by the overlay, so it
        // is safe to hide before the provider reads the accessibility tree.
        if (!overlay.isDestroyed()) overlay.hide()
        const element = await resolveElement(point)
        settle({
          ok: true,
          payload: {
            displayId: String(display.id),
            point,
            ...(element?.rect === undefined ? {} : { rect: element.rect }),
            ...(element?.appName === undefined ? {} : { appName: element.appName }),
            ...(element?.windowTitle === undefined ? {} : { windowTitle: element.windowTitle }),
            ...(element?.role === undefined ? {} : { role: element.role }),
            ...(element?.name === undefined ? {} : { name: element.name }),
            ...(element?.value === undefined ? {} : { value: element.value }),
            screenshotPngBase64,
            capturedAt,
          },
        })
      }

      const finishPointer = () => {
        const action = pending
        pending = undefined
        clearPointerFallback()
        if (action === undefined) return
        finishing = true
        if (action.type === "cancel") {
          settle(failure("cancelled", "Capture cancelled by pointer."))
          return
        }
        void commit(action.point)
      }

      const queuePointer = (action: PendingAction) => {
        if (pending !== undefined) return
        pending = action
        pointerFallback = setTimeout(finishPointer, POINTER_FALLBACK_MS)
        pointerFallback.unref?.()
      }

      overlay.setMenuBarVisibility(false)
      overlay.setBounds(display.bounds)
      overlay.setAlwaysOnTop(true, "screen-saver")
      overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      overlay.setSkipTaskbar(true)
      // The overlay must receive the click to learn the point. It swallows the
      // whole press/release pair in before-mouse-event, so the click is never
      // forwarded or synthesized into the app underneath.
      overlay.setIgnoreMouseEvents(false)

      overlay.webContents.on("before-input-event", (event: Event, input: Input) => {
        if (input.type !== "keyDown" || input.key !== "Escape") return
        event.preventDefault()
        settle(failure("cancelled", "Escape pressed."))
      })

      overlay.webContents.on("before-mouse-event", (event: Event, mouse: MouseInputEvent) => {
        if (mouse.type === "mouseDown") {
          event.preventDefault()
          queuePointer(
            mouse.button === "left"
              ? { type: "capture", point: clickPoint(mouse, display.bounds) }
              : { type: "cancel" },
          )
          return
        }
        if (mouse.type === "mouseUp" && pending !== undefined) {
          event.preventDefault()
          finishPointer()
        }
      })

      overlay.on("blur", () => {
        // Some window managers blur a freshly mapped transparent window while
        // it is still being activated; only a blur after the grace period means
        // the user moved on. Hiding the overlay during commit also blurs it,
        // which must not turn a captured point into a focus-loss failure.
        if (finishing || settled) return
        if (now() - shownAt < BLUR_GRACE_MS) return
        settle(failure("focus_lost", "The overlay lost focus."))
      })

      overlay.on("closed", () => {
        if (settled) return
        settled = true
        pending = undefined
        clearPointerFallback()
        screen.removeListener("display-added", onDisplayChange)
        screen.removeListener("display-removed", onDisplayChange)
        screen.removeListener("display-metrics-changed", onDisplayChange)
        if (session?.window === overlay) session = undefined
        resolve(failure("cancelled", "The overlay window closed."))
      })

      overlay.webContents.once("did-fail-load", (_event, code, description) => {
        settle(failure("overlay_failed", `The overlay page failed to load (${code}: ${description}).`))
      })

      screen.on("display-added", onDisplayChange)
      screen.on("display-removed", onDisplayChange)
      screen.on("display-metrics-changed", onDisplayChange)

      session = { settle, window: overlay }
      overlay.once("ready-to-show", show)
      void overlay
        .loadURL(OVERLAY_URL)
        .then(show)
        .catch((error) => {
          settle(failure("overlay_failed", `The overlay page failed to load: ${errorMessage(error)}`))
        })
    })

  const cancel = () => {
    cancelRequested = true
    session?.settle(failure("cancelled", "Capture cancelled."))
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    cancelRequested = true
    session?.settle(failure("cancelled", "Point & Ask is shutting down."))
    unregisterShortcut()
  }

  if (options.registerShortcut !== false) registerShortcut()

  return {
    registerShortcut,
    unregisterShortcut,
    isShortcutRegistered: () => registered,
    capture,
    cancel,
    isActive: () => session !== undefined || starting,
    dispose,
  }
}

/**
 * Registers the minimal IPC surface the preload exposes. Integration calls this
 * once after creating the controller; the returned function removes both
 * handlers so a development reload can register again.
 */
export function registerPointAndAskIpc(controller: PointAndAskController): () => void {
  ipcMain.handle(POINT_AND_ASK_CHANNELS.capture, () => controller.capture())
  ipcMain.handle(POINT_AND_ASK_CHANNELS.cancel, () => controller.cancel())
  return () => {
    ipcMain.removeHandler(POINT_AND_ASK_CHANNELS.capture)
    ipcMain.removeHandler(POINT_AND_ASK_CHANNELS.cancel)
  }
}

function clickPoint(mouse: MouseInputEvent, bounds: PointAndAskRect): PointAndAskPoint {
  const x = mouse.globalX ?? bounds.x + mouse.x
  const y = mouse.globalY ?? bounds.y + mouse.y
  return {
    x: clamp(Math.round(x), bounds.x, bounds.x + bounds.width),
    y: clamp(Math.round(y), bounds.y, bounds.y + bounds.height),
  }
}

async function grabScreenshot(display: Display, maxDimension: number): Promise<ScreenshotResult> {
  if (display.size.width <= 0 || display.size.height <= 0) {
    return screenshotFailure(
      "screenshot_unavailable",
      `The display reported an empty size (${display.size.width}x${display.size.height}).`,
    )
  }

  const scaleFactor = display.scaleFactor > 0 ? display.scaleFactor : 1
  const pixelWidth = Math.max(1, Math.round(display.size.width * scaleFactor))
  const pixelHeight = Math.max(1, Math.round(display.size.height * scaleFactor))
  const captureScale = Math.min(1, maxDimension / Math.max(pixelWidth, pixelHeight))
  let sources: DesktopCapturerSource[]
  try {
    sources = await getSourcesWithTimeout({
      types: ["screen"],
      thumbnailSize: {
        width: Math.max(1, Math.round(pixelWidth * captureScale)),
        height: Math.max(1, Math.round(pixelHeight * captureScale)),
      },
      fetchWindowIcons: false,
    })
  } catch (error) {
    return screenshotFailure("screenshot_unavailable", errorMessage(error))
  }

  const source =
    sources.find((candidate) => candidate.display_id === String(display.id)) ??
    (sources.length === 1 ? sources[0] : undefined)
  if (source === undefined) {
    return screenshotFailure("screenshot_unavailable", `No desktop capture source matched display ${display.id}.`)
  }

  const image = source.thumbnail
  if (image.isEmpty()) {
    return screenshotFailure(
      "screenshot_empty",
      isWayland()
        ? "Electron returned an empty screen thumbnail. The Wayland portal denied or did not complete the capture."
        : "Electron returned an empty screen thumbnail.",
    )
  }

  // A Wayland portal can answer with a fully transparent or black frame when
  // permission was denied. Returning it as a successful screenshot would show
  // the user a black image and hide the real failure. Check the fitted image so
  // the pixel scan is bounded by the IPC payload size.
  const fitted = fitImage(image, maxDimension)
  if (isWayland() && isBlankImage(fitted)) {
    return screenshotFailure(
      "screenshot_blocked",
      "Electron returned a blank screen frame. The Wayland compositor or PipeWire portal blocked the capture.",
    )
  }

  const png = fitted.toPNG()
  if (png.length === 0) return screenshotFailure("screenshot_empty", "The screenshot PNG was empty.")
  return { ok: true, base64: png.toString("base64") }
}

async function getSourcesWithTimeout(options: {
  types: ("screen" | "window")[]
  thumbnailSize: { width: number; height: number }
  fetchWindowIcons: boolean
}): Promise<DesktopCapturerSource[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out waiting for a desktop capture source.")), SCREENSHOT_TIMEOUT_MS)
    timer.unref?.()
  })
  try {
    return await Promise.race([desktopCapturer.getSources(options), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function fitImage(image: NativeImage, maxDimension: number): NativeImage {
  const size = image.getSize()
  const longest = Math.max(size.width, size.height)
  if (longest <= maxDimension) return image
  const ratio = maxDimension / longest
  return image.resize({
    width: Math.max(1, Math.round(size.width * ratio)),
    height: Math.max(1, Math.round(size.height * ratio)),
    quality: "good",
  })
}

function isBlankImage(image: NativeImage): boolean {
  const bitmap = image.toBitmap()
  if (bitmap.length < 4) return true
  const pixels = Math.floor(bitmap.length / 4)
  const stride = Math.max(1, Math.floor(pixels / 8192))
  for (let pixel = 0; pixel < pixels; pixel += stride) {
    const offset = pixel * 4
    const alpha = bitmap[offset + 3]
    // BGRA order; only luminance matters here.
    if (alpha !== 0 && bitmap[offset] + bitmap[offset + 1] + bitmap[offset + 2] > 12) return false
  }
  return true
}

function isWayland(): boolean {
  return (
    process.platform === "linux" &&
    (process.env.XDG_SESSION_TYPE === "wayland" || process.env.WAYLAND_DISPLAY !== undefined)
  )
}

function screenshotFailure(code: ScreenshotFailure["code"], detail: string): ScreenshotResult {
  const platform = isWayland()
    ? "Wayland capture is blocked. Allow screen sharing in the desktop portal, or use an X11 session."
    : "Check the screen-recording permission for Omnia and try again."
  return { ok: false, code, message: `${detail} ${platform}` }
}

function failure(code: Extract<PointAndAskCaptureResult, { ok: false }>["code"], message: string): PointAndAskCaptureResult {
  return { ok: false, code, message }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}
