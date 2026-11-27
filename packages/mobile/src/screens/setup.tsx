import { For, Show, createSignal, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import jsQR from "jsqr"
import { ensureLocalNetwork } from "../capacitor"
import { Button, Spinner } from "../components/ui"
import { onDeepLink } from "../platform/deep-links"
import { parsePairingPayload, pairingLink, type Pairing } from "../transport"
import type { AppScreenProps } from "./types"

type SetupMode = "idle" | "scanning" | "manual"

type SetupState = {
  mode: SetupMode
  opening: boolean
  checking: boolean
  manual: string
  error: string | undefined
  manualError: string | undefined
}

const MAX_SCAN_EDGE = 720
const COMPUTERS_KEY = "omnia.mobile.computers"
const MAX_COMPUTERS = 5

type StoredComputer = {
  id: string
  label: string
  link: string
  lastConnected: number
}

export function SetupScreen(props: AppScreenProps) {
  const [ui, setUI] = createStore<SetupState>({
    mode: "idle",
    opening: false,
    checking: false,
    manual: "",
    error: undefined,
    manualError: undefined,
  })
  const [computers, setComputers] = createSignal<StoredComputer[]>(loadComputers())

  let video: HTMLVideoElement | undefined
  let stream: MediaStream | undefined
  let frame: number | undefined
  let lastFrame = 0
  let scanID = 0
  let disposed = false

  const busy = () => props.app.store.status === "connecting"
  const working = () => busy() || ui.opening || ui.checking

  const stopCamera = () => {
    scanID += 1
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    stream?.getTracks().forEach((track) => track.stop())
    stream = undefined
    if (video) {
      video.srcObject = null
      video = undefined
    }
    setUI("opening", false)
    if (ui.mode === "scanning") setUI("mode", "idle")
  }

  const rememberPairing = (pairing: Pairing) => {
    if (pairing.kind === "claim") return
    const id = computerId(pairing)
    if (!id) return
    const entry: StoredComputer = {
      id,
      label: labelFor(pairing),
      link: pairingLink(pairing),
      lastConnected: Date.now(),
    }
    setComputers((prev) => {
      const next = [entry, ...prev.filter((item) => item.id !== id)].slice(0, MAX_COMPUTERS)
      saveComputers(next)
      return next
    })
  }

  const connect = async (raw: string, source: "scan" | "manual" | "saved") => {
    const pairing = parsePairingPayload(raw)
    if (!pairing) {
      const message = "That link is not valid."
      if (source === "manual") setUI("manualError", message)
      else setUI("error", message)
      return
    }
    setUI("error", undefined)
    setUI("manualError", undefined)
    if (pairing.kind === "lan") {
      setUI("checking", true)
      const allowed = await ensureLocalNetwork()
      setUI("checking", false)
      if (!allowed) {
        setUI("error", "Local network access is off.")
        return
      }
    }
    setUI("mode", "idle")
    try {
      await props.app.connect(pairing)
      rememberPairing(pairing)
    } catch {
      // The app store carries the connection error; shown below as one line.
    }
  }

  const stopDeepLinks = onDeepLink((detail) => {
    if (working()) return
    // Only pairing links reach the setup flow. Other app links (OAuth
    // callbacks, shared content) arrive here too and must not surface as
    // pairing errors.
    if (parsePairingPayload(detail.url) === undefined) return
    setUI("manual", detail.url)
    void connect(detail.url, "manual")
  })
  onCleanup(stopDeepLinks)

  const startScan = async () => {
    if (working()) return
    setUI("error", undefined)
    setUI("manualError", undefined)
    if (!navigator.mediaDevices?.getUserMedia) {
      setUI("error", "Camera is not available. Paste the link instead.")
      return
    }
    const id = ++scanID
    setUI("opening", true)
    let next: MediaStream
    try {
      next = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      })
    } catch (error) {
      if (id !== scanID || disposed) return
      setUI("opening", false)
      setUI("error", cameraMessage(error))
      return
    }
    if (id !== scanID || disposed) {
      next.getTracks().forEach((track) => track.stop())
      return
    }
    if (document.hidden) {
      next.getTracks().forEach((track) => track.stop())
      setUI("opening", false)
      return
    }
    if (next.getVideoTracks().length === 0) {
      next.getTracks().forEach((track) => track.stop())
      setUI("opening", false)
      setUI("error", "No camera found. Paste the link instead.")
      return
    }
    stream = next
    lastFrame = 0
    setUI("opening", false)
    setUI("mode", "scanning")
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (id !== scanID || disposed) return
    const element = video
    if (!element) {
      setUI("error", "Camera did not start. Paste the link instead.")
      stopCamera()
      return
    }
    element.srcObject = next
    const playing = await element.play().then(
      () => true,
      () => false,
    )
    if (id !== scanID || disposed) return
    if (!playing) {
      setUI("error", "Camera did not start. Paste the link instead.")
      stopCamera()
      return
    }
    const canvas = document.createElement("canvas")
    const context = canvas.getContext("2d", { willReadFrequently: true })
    if (!context) {
      setUI("error", "Camera did not start. Paste the link instead.")
      stopCamera()
      return
    }
    const tick = (now: number) => {
      if (id !== scanID || disposed) return
      frame = requestAnimationFrame(tick)
      if (now - lastFrame < 120) return
      lastFrame = now
      const current = video
      if (!current || current.readyState < 2 || current.videoWidth === 0) return
      const scale = Math.min(1, MAX_SCAN_EDGE / Math.max(current.videoWidth, current.videoHeight))
      canvas.width = Math.max(1, Math.round(current.videoWidth * scale))
      canvas.height = Math.max(1, Math.round(current.videoHeight * scale))
      context.drawImage(current, 0, 0, canvas.width, canvas.height)
      const image = context.getImageData(0, 0, canvas.width, canvas.height)
      const code = jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" })
      if (!code?.data) return
      stopCamera()
      void connect(code.data, "scan")
    }
    frame = requestAnimationFrame(tick)
  }

  const submitManual = () => {
    const value = ui.manual.trim()
    if (!value || working()) return
    void connect(value, "manual")
  }

  const openManual = () => {
    if (working()) return
    setUI("mode", "manual")
    setUI("error", undefined)
    setUI("manualError", undefined)
  }

  const closeManual = () => {
    if (working()) return
    setUI("mode", "idle")
    setUI("manualError", undefined)
  }

  const reconnectSaved = (computer: StoredComputer) => {
    if (working()) return
    setUI("error", undefined)
    setUI("manualError", undefined)
    const pairing = parsePairingPayload(computer.link)
    if (!pairing) {
      forgetComputer(computer.id)
      setUI("error", "That saved desktop is no longer valid.")
      return
    }
    void connect(computer.link, "saved")
  }

  const forgetComputer = (id: string) => {
    setComputers((prev) => {
      const next = prev.filter((item) => item.id !== id)
      saveComputers(next)
      return next
    })
  }

  const onVisibilityChange = () => {
    if (document.hidden && stream) stopCamera()
  }
  document.addEventListener("visibilitychange", onVisibilityChange)
  window.addEventListener("pagehide", stopCamera)
  onCleanup(() => {
    document.removeEventListener("visibilitychange", onVisibilityChange)
    window.removeEventListener("pagehide", stopCamera)
    disposed = true
    stopCamera()
  })

  const storeError = () => {
    const message = props.app.store.error
    if (!message) return undefined
    return connectionMessage(message)
  }

  return (
    <div class="m-app">
      <div class="m-scroll">
        <div
          class="m-content"
          style={{
            display: "flex",
            "flex-direction": "column",
            "align-items": "center",
            "text-align": "center",
            "min-height": "100%",
            "max-width": "360px",
            margin: "0 auto",
            "padding-top": "calc(48px + var(--m-safe-top))",
            "padding-bottom": "calc(24px + var(--m-safe-bottom))",
          }}
        >
          <div style={{ display: "flex", "align-items": "center", gap: "10px", "min-height": "44px" }}>
            <OmniaMark size={36} />
            <span style={{ "font-size": "19px", "font-weight": "600", "letter-spacing": "-0.2px" }}>Omnia</span>
          </div>
          <p style={{ margin: "12px 0 0", "font-size": "15px", color: "var(--m-text-secondary)" }}>
            Pair with your desktop
          </p>

          <div style={{ width: "100%", "margin-top": "28px" }} aria-busy={working()}>
            <Show when={ui.mode === "scanning"}>
              <div
                style={{
                  position: "relative",
                  width: "100%",
                  "aspect-ratio": "1 / 1",
                  "max-height": "48dvh",
                  "border-radius": "16px",
                  overflow: "hidden",
                  background: "black",
                }}
              >
                <video
                  ref={(element) => {
                    video = element
                    if (stream) {
                      element.srcObject = stream
                      void element.play().catch(() => undefined)
                    }
                  }}
                  aria-label="Camera preview for the pairing code"
                  autoplay
                  playsinline
                  muted
                  style={{ display: "block", width: "100%", height: "100%", "object-fit": "cover" }}
                />
                <div
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    inset: "15%",
                    border: "2px solid rgba(255, 255, 255, 0.92)",
                    "border-radius": "16px",
                  }}
                />
              </div>
              <button
                type="button"
                disabled={working()}
                onClick={stopCamera}
                aria-label="Cancel scanning"
                style={{
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "center",
                  width: "100%",
                  "min-height": "44px",
                  padding: "0 12px",
                  border: "0",
                  background: "transparent",
                  color: "var(--m-text-secondary)",
                  "font-size": "15px",
                  "font-weight": "500",
                }}
              >
                Cancel
              </button>
            </Show>

            <Show when={ui.mode !== "scanning"}>
              <Show
                when={ui.mode === "manual"}
                fallback={
                  <div style={{ display: "flex", "flex-direction": "column", gap: "4px", width: "100%" }}>
                    <Button variant="primary" disabled={working()} onClick={() => void startScan()}>
                      <Show when={working()} fallback="Scan QR code">
                        <Spinner />
                        <span>{ui.checking ? "Checking" : ui.opening ? "Opening camera" : "Connecting"}</span>
                      </Show>
                    </Button>
                    <button
                      type="button"
                      disabled={working()}
                      onClick={openManual}
                      aria-label="Paste pairing link"
                      style={{
                        display: "flex",
                        "align-items": "center",
                        "justify-content": "center",
                        width: "100%",
                        "min-height": "44px",
                        padding: "0 12px",
                        border: "0",
                        background: "transparent",
                        color: "var(--m-link)",
                        "font-size": "15px",
                        "font-weight": "500",
                      }}
                    >
                      Paste link
                    </button>
                  </div>
                }
              >
                <div style={{ display: "flex", "flex-direction": "column", gap: "8px", width: "100%" }}>
                  <label
                    for="omnia-pairing-link"
                    class="m-small"
                    style={{ color: "var(--m-text-secondary)", "font-weight": "500" }}
                  >
                    Pairing link
                  </label>
                  <input
                    id="omnia-pairing-link"
                    type="text"
                    inputmode="url"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck={false}
                    placeholder="Paste the link"
                    value={ui.manual}
                    disabled={working()}
                    onInput={(event) => {
                      setUI("manual", event.currentTarget.value)
                      setUI("manualError", undefined)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") submitManual()
                    }}
                    style={{
                      width: "100%",
                      height: "48px",
                      padding: "0 14px",
                      border: "1px solid var(--m-border)",
                      "border-radius": "12px",
                      background: "var(--m-bg-elevated)",
                      color: "var(--m-text)",
                      "font-size": "16px",
                      outline: "none",
                    }}
                  />
                  <Show when={ui.manualError}>
                    {(message) => (
                      <p role="alert" class="m-small" style={{ margin: "0", color: "var(--m-danger)" }}>
                        {message()}
                      </p>
                    )}
                  </Show>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      type="button"
                      class="m-primary"
                      disabled={working() || ui.manual.trim().length === 0}
                      onClick={submitManual}
                      aria-label="Connect with pasted link"
                      style={{ flex: "1", width: "auto", height: "46px", "font-size": "15px" }}
                    >
                      <Show when={working()} fallback="Connect">
                        <Spinner />
                        <span>Connecting</span>
                      </Show>
                    </button>
                    <button
                      type="button"
                      class="m-secondary"
                      disabled={working()}
                      onClick={closeManual}
                      aria-label="Cancel pasting link"
                      style={{
                        flex: "0 0 auto",
                        width: "auto",
                        height: "46px",
                        padding: "0 18px",
                        "font-size": "15px",
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </Show>
            </Show>
          </div>

          <Show when={ui.error ?? storeError()}>
            {(message) => (
              <p role="alert" class="m-small" style={{ margin: "12px 0 0", color: "var(--m-danger)" }}>
                {message()}
              </p>
            )}
          </Show>

          <Show when={ui.mode === "idle" && computers().length > 0}>
            <div style={{ width: "100%", "margin-top": "28px", "text-align": "left" }}>
              <div
                class="m-small"
                style={{ "margin-bottom": "8px", color: "var(--m-text-secondary)", "font-weight": "500" }}
              >
                Recent desktops
              </div>
              <ul style={{ margin: "0", padding: "0", "list-style": "none", display: "flex", "flex-direction": "column", gap: "8px" }}>
                <For each={computers()}>
                  {(computer) => (
                    <li style={{ display: "flex", gap: "8px", "align-items": "stretch" }}>
                      <button
                        type="button"
                        disabled={working()}
                        onClick={() => reconnectSaved(computer)}
                        aria-label={`Reconnect to ${computer.label}`}
                        style={{
                          flex: "1",
                          "min-width": "0",
                          "min-height": "44px",
                          padding: "10px 12px",
                          border: "1px solid var(--m-border)",
                          "border-radius": "12px",
                          background: "var(--m-bg-elevated)",
                          color: "var(--m-text)",
                          "text-align": "left",
                        }}
                      >
                        <span style={{ display: "block", "font-size": "15px", "font-weight": "500" }}>
                          {computer.label}
                        </span>
                        <span class="m-small" style={{ display: "block", color: "var(--m-text-secondary)" }}>
                          {formatLastConnected(computer.lastConnected)}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={working()}
                        onClick={() => forgetComputer(computer.id)}
                        aria-label={`Forget ${computer.label}`}
                        style={{
                          flex: "0 0 auto",
                          "min-width": "44px",
                          "min-height": "44px",
                          padding: "0 12px",
                          border: "0",
                          background: "transparent",
                          color: "var(--m-text-secondary)",
                          "font-size": "14px",
                          "font-weight": "500",
                        }}
                      >
                        Forget
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </div>
          </Show>
        </div>
      </div>
    </div>
  )
}

function OmniaMark(props: { size?: number }) {
  const size = () => props.size ?? 40
  return (
    <span
      aria-hidden="true"
      style={{
        display: "grid",
        "place-items": "center",
        width: `${size()}px`,
        height: `${size()}px`,
        "flex-shrink": "0",
        "border-radius": `${Math.round(size() * 0.29)}px`,
        background: "var(--m-accent)",
        color: "var(--m-accent-text)",
      }}
    >
      <svg width={size() * 0.54} height={size() * 0.54} viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="7.25" stroke="currentColor" stroke-width="1.8" />
        <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
      </svg>
    </span>
  )
}

// Remembered desktops live under omnia.mobile.computers. A sibling owner may
// add typed accessors later; read the key directly and never throw so either
// shape keeps working.
function loadComputers(): StoredComputer[] {
  try {
    if (typeof localStorage === "undefined") return []
    const raw = localStorage.getItem(COMPUTERS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const valid = parsed.filter((entry): entry is StoredComputer => {
      if (typeof entry !== "object" || entry === null) return false
      const candidate = entry as Record<string, unknown>
      if (typeof candidate.id !== "string" || typeof candidate.link !== "string") return false
      if (typeof candidate.label !== "string" || typeof candidate.lastConnected !== "number") return false
      return parsePairingPayload(candidate.link) !== undefined
    })
    valid.sort((a, b) => b.lastConnected - a.lastConnected)
    return valid.slice(0, MAX_COMPUTERS)
  } catch {
    return []
  }
}

function saveComputers(list: StoredComputer[]) {
  try {
    localStorage.setItem(COMPUTERS_KEY, JSON.stringify(list.slice(0, MAX_COMPUTERS)))
  } catch {
    // Storage may be unavailable; pairing still works for this session.
  }
}

function computerId(pairing: Pairing): string | undefined {
  if (pairing.kind === "lan") return `lan:${pairing.url}`
  if (pairing.kind === "remote") return `remote:${pairing.id}`
  return undefined
}

function labelFor(pairing: Pairing): string {
  if (pairing.kind === "lan") {
    try {
      const host = new URL(pairing.url).hostname
      if (host) return host
    } catch {
      // Fall through to the generic label.
    }
  }
  if (pairing.kind === "remote") return `Desktop ${pairing.id.slice(-4)}`
  return "Desktop"
}

function formatLastConnected(timestamp: number): string {
  const delta = Date.now() - timestamp
  if (delta < 60_000) return "Last connected just now"
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) return `Last connected ${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Last connected ${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `Last connected ${days}d ago`
  return `Last connected ${new Date(timestamp).toLocaleDateString()}`
}

function connectionMessage(error: string): string {
  if (/local network|permission|denied|not allowed/i.test(error)) return "Local network access is off."
  if (/pair|token|expired|unauthori[sz]ed|forbidden|401|403|404|invalid (link|code|token)/i.test(error)) {
    return "That link expired. Make a new code."
  }
  return "Could not connect. Try again."
}

function cameraMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "Camera access was denied. Paste the link instead."
    }
    if (error.name === "NotFoundError" || error.name === "OverconstrainedError") {
      return "No camera found. Paste the link instead."
    }
  }
  return "Camera did not start. Paste the link instead."
}
