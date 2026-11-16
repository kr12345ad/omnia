import { For, Show, onCleanup, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import jsQR from "jsqr"
import { ensureLocalNetwork } from "../capacitor"
import { Icon, type IconName } from "../components/icons"
import { Button, Spinner } from "../components/ui"
import { onDeepLink } from "../platform/deep-links"
import { parsePairingPayload } from "../transport"
import type { AppScreenProps } from "./types"

type SetupMode = "idle" | "scanning" | "manual"

type SetupNotice = {
  title: string
  message: string
  quiet?: boolean
}

type SetupState = {
  mode: SetupMode
  opening: boolean
  checking: boolean
  attemptedConnect: boolean
  manual: string
  notice: SetupNotice | undefined
  manualError: string | undefined
}

const MAX_SCAN_EDGE = 720

const steps: { icon: IconName; title: string; detail: string }[] = [
  {
    icon: "devices",
    title: "Open Omnia on your desktop",
    detail: "Keep it awake. Omnia connects over your local network or the internet.",
  },
  {
    icon: "link",
    title: "Choose Connect phone",
    detail: "The desktop shows a one-time QR code.",
  },
  {
    icon: "search",
    title: "Scan the code with this phone",
    detail: "You only need to pair once.",
  },
]

export function SetupScreen(props: AppScreenProps) {
  const [ui, setUI] = createStore<SetupState>({
    mode: "idle",
    opening: false,
    checking: false,
    attemptedConnect: false,
    manual: "",
    notice: undefined,
    manualError: undefined,
  })

  let video: HTMLVideoElement | undefined
  let stream: MediaStream | undefined
  let frame: number | undefined
  let lastFrame = 0
  let scanID = 0
  let disposed = false

  const busy = () => props.app.store.status === "connecting"
  const working = () => busy() || ui.opening || ui.checking
  const reconnecting = () =>
    props.app.store.connectionState === "reconnecting" ||
    (busy() && !ui.attemptedConnect && props.app.store.pairing !== undefined)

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

  const connect = async (raw: string, source: "scan" | "manual") => {
    const pairing = parsePairingPayload(raw)
    if (!pairing) {
      if (source === "manual") {
        setUI("mode", "manual")
        setUI("manualError", "That doesn't look like a pairing link. Paste the full link from Omnia on your desktop.")
        return
      }
      setUI("notice", {
        title: "Invalid code",
        message: "That code is not an Omnia pairing code. Try the code shown on your desktop.",
      })
      return
    }
    setUI("notice", undefined)
    setUI("manualError", undefined)
    if (pairing.kind === "lan") {
      setUI("checking", true)
      const allowed = await ensureLocalNetwork()
      setUI("checking", false)
      if (!allowed) {
        setUI("notice", {
          title: "Local network",
          message: "Local network access is required to reach your desktop. Allow it in system settings and try again.",
          quiet: true,
        })
        return
      }
    }
    setUI("mode", "idle")
    setUI("attemptedConnect", true)
    try {
      await props.app.connect(pairing)
    } catch {
      // The app store carries the connection error for this screen.
    }
  }

  // The public /pair/<id> page hands the app a deep link. Open the same path as
  // a pasted link so a scan-free handoff still validates and reports expiry.
  const stopDeepLinks = onDeepLink((detail) => {
    if (working()) return
    setUI("manual", detail.url)
    void connect(detail.url, "manual")
  })
  onCleanup(stopDeepLinks)

  const startScan = async () => {
    if (working()) return
    setUI("notice", undefined)
    setUI("manualError", undefined)
    if (!navigator.mediaDevices?.getUserMedia) {
      setUI("notice", {
        title: "Camera",
        message: "Camera access is not available here. Paste the pairing link from your desktop instead.",
      })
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
      setUI("notice", { title: "Camera", message: cameraMessage(error) })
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
      setUI("notice", {
        title: "Camera",
        message: "No camera is available on this phone. Paste the pairing link from your desktop instead.",
      })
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
      setUI("notice", {
        title: "Camera",
        message: "The camera preview could not start. Paste the pairing link from your desktop instead.",
      })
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
      setUI("notice", {
        title: "Camera",
        message: "The camera preview could not start. Paste the pairing link from your desktop instead.",
      })
      stopCamera()
      return
    }
    const canvas = document.createElement("canvas")
    const context = canvas.getContext("2d", { willReadFrequently: true })
    if (!context) {
      setUI("notice", {
        title: "Camera",
        message: "This browser could not read the camera image. Paste the pairing link from your desktop instead.",
      })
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
    setUI("notice", undefined)
    setUI("manualError", undefined)
  }

  const closeManual = () => {
    if (working()) return
    setUI("mode", "idle")
    setUI("manualError", undefined)
  }

  const useDifferentDesktop = () => {
    stopCamera()
    props.app.disconnect()
    setUI({
      mode: "idle",
      checking: false,
      attemptedConnect: false,
      manual: "",
      notice: undefined,
      manualError: undefined,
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

  return (
    <div class="m-app">
      <div class="m-scroll">
        <div
          class="m-content"
          style={{
            display: "flex",
            "flex-direction": "column",
            "min-height": "100%",
            "padding-top": "calc(14px + var(--m-safe-top))",
            "padding-bottom": "calc(24px + var(--m-safe-bottom))",
          }}
        >
          <header style={{ display: "flex", "align-items": "center", gap: "10px", "min-height": "44px" }}>
            <OmniaMark size={32} />
            <span style={{ "font-size": "17px", "font-weight": "600", "letter-spacing": "-0.2px" }}>Omnia</span>
          </header>

          <main style={{ display: "flex", "flex-direction": "column", flex: "1", "min-width": "0" }}>
            <section style={{ "padding-top": "32px" }}>
              <div
                class="m-section"
                style={{ padding: "0", "margin-bottom": "10px", color: "var(--m-text-secondary)" }}
              >
                {reconnecting() ? "Reconnecting" : "Setup"}
              </div>
              <h1
                style={{
                  margin: "0",
                  "font-size": "22px",
                  "line-height": "1.25",
                  "letter-spacing": "-0.4px",
                  "font-weight": "600",
                  "max-width": "22ch",
                }}
              >
                {reconnecting() ? "Reconnecting to your desktop" : "Pair with your desktop"}
              </h1>
              <p
                style={{
                  margin: "14px 0 0",
                  "max-width": "34ch",
                  "font-size": "16px",
                  "line-height": "1.55",
                  "text-wrap": "pretty",
                  color: "var(--m-text-secondary)",
                }}
              >
                {reconnecting()
                  ? "This uses the pairing saved on this phone. Keep Omnia open on your desktop."
                  : "Your sessions run on your desktop. Pair this phone to continue them over your local network or a secure Omnia link."}
              </p>
            </section>

            <Show when={!reconnecting()}>
              <Show when={props.app.store.error}>
                {(message) => (
                  <ErrorBlock
                    title="Could not connect"
                    message={connectionMessage(message())}
                    action={
                      <Show when={props.app.store.status === "error"}>
                        <button
                          type="button"
                          disabled={working()}
                          onClick={useDifferentDesktop}
                          style={{
                            "align-self": "flex-start",
                            "min-height": "44px",
                            margin: "2px 0 0",
                            padding: "0",
                            border: "0",
                            background: "transparent",
                            color: "var(--m-link)",
                            "font-size": "14px",
                            "font-weight": "500",
                          }}
                        >
                          Use a different desktop
                        </button>
                      </Show>
                    }
                  />
                )}
              </Show>
            </Show>

            <Show
              when={reconnecting()}
              fallback={
                <div
                  aria-busy={working()}
                  style={{ display: "flex", "flex-direction": "column", gap: "4px", "margin-top": "28px" }}
                >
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
                        aria-describedby="setup-scan-hint"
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
                    <p
                      id="setup-scan-hint"
                      role="status"
                      class="m-small"
                      style={{
                        margin: "8px 0 0",
                        color: "var(--m-text-secondary)",
                        "text-align": "center",
                        "line-height": "1.4",
                      }}
                    >
                      Align the code inside the frame
                    </p>
                    <button
                      type="button"
                      disabled={working()}
                      onClick={stopCamera}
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
                        <>
                          <Button variant="primary" disabled={working()} onClick={() => void startScan()}>
                            <Show when={working()} fallback={<Icon name="search" size={18} />}>
                              <Spinner />
                            </Show>
                            <span>
                              {ui.checking
                                ? "Checking access"
                                : ui.opening
                                  ? "Opening camera"
                                  : busy()
                                    ? "Connecting"
                                    : "Scan QR code"}
                            </span>
                          </Button>
                          <button
                            type="button"
                            disabled={working()}
                            onClick={openManual}
                            style={{
                              display: "flex",
                              "align-items": "center",
                              "justify-content": "center",
                              gap: "8px",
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
                            <Icon name="link" size={17} />
                            Paste pairing link
                          </button>
                        </>
                      }
                    >
                      <div style={{ display: "flex", "flex-direction": "column", gap: "8px", "padding-top": "2px" }}>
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
                          placeholder="Paste the pairing link from your desktop"
                          value={ui.manual}
                          disabled={working()}
                          onInput={(event) => {
                            setUI("manual", event.currentTarget.value)
                            setUI("manualError", undefined)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") submitManual()
                          }}
                          onFocus={(event) => {
                            event.currentTarget.style.borderColor = "var(--m-border-strong)"
                          }}
                          onBlur={(event) => {
                            event.currentTarget.style.borderColor = "var(--m-border)"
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
                            <p
                              role="alert"
                              class="m-small"
                              style={{ margin: "0", color: "var(--m-danger)", "line-height": "1.4" }}
                            >
                              {message()}
                            </p>
                          )}
                        </Show>
                        <div style={{ display: "flex", gap: "8px", "margin-top": "2px" }}>
                          <button
                            type="button"
                            class="m-primary"
                            disabled={working() || ui.manual.trim().length === 0}
                            onClick={submitManual}
                            style={{
                              flex: "1",
                              width: "auto",
                              height: "46px",
                              "border-radius": "14px",
                              "font-size": "15px",
                            }}
                          >
                            <Show when={working()} fallback="Connect">
                              <Spinner />
                              <span>{ui.checking ? "Checking access" : "Connecting"}</span>
                            </Show>
                          </button>
                          <button
                            type="button"
                            class="m-secondary"
                            disabled={working()}
                            onClick={closeManual}
                            style={{
                              flex: "0 0 auto",
                              width: "auto",
                              height: "46px",
                              padding: "0 18px",
                              "border-radius": "14px",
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
              }
            >
              <div style={{ display: "flex", "flex-direction": "column", gap: "10px", "margin-top": "28px" }}>
                <div
                  role="status"
                  style={{ display: "flex", "align-items": "center", gap: "10px", "font-size": "16px" }}
                >
                  <Spinner />
                  <span>Restoring the saved connection</span>
                </div>
                <button
                  type="button"
                  disabled={ui.checking || ui.opening}
                  onClick={useDifferentDesktop}
                  style={{
                    "align-self": "flex-start",
                    "min-height": "44px",
                    padding: "0",
                    border: "0",
                    background: "transparent",
                    color: "var(--m-link)",
                    "font-size": "14px",
                    "font-weight": "500",
                  }}
                >
                  Use a different desktop
                </button>
              </div>
            </Show>

            <Show when={busy() && !reconnecting()}>
              <p
                role="status"
                class="m-small"
                style={{
                  margin: "10px 0 0",
                  color: "var(--m-text-secondary)",
                  "text-align": "center",
                  "line-height": "1.4",
                }}
              >
                Keep this screen open while Omnia connects.
              </p>
            </Show>

            <Show when={!reconnecting()}>
              <Show when={ui.notice}>
                {(notice) =>
                  notice().quiet ? (
                    <p
                      role="status"
                      class="m-small"
                      style={{
                        margin: "12px 0 0",
                        color: "var(--m-text-secondary)",
                        "line-height": "1.45",
                      }}
                    >
                      {notice().message}
                    </p>
                  ) : (
                    <ErrorBlock title={notice().title} message={notice().message} />
                  )
                }
              </Show>
            </Show>

            <Show when={!reconnecting()}>
              <section
                aria-labelledby="setup-how-it-works"
                style={{
                  "margin-top": "32px",
                  "padding-top": "20px",
                  "border-top": "1px solid var(--m-border)",
                }}
              >
                <div
                  id="setup-how-it-works"
                  class="m-section"
                  style={{ padding: "0", "margin-bottom": "4px", color: "var(--m-text-secondary)" }}
                >
                  How it works
                </div>
                <ol style={{ margin: "0", padding: "0", "list-style": "none" }}>
                  <For each={steps}>
                    {(step, index) => (
                      <li
                        style={{
                          display: "flex",
                          "align-items": "flex-start",
                          gap: "12px",
                          padding: "10px 0",
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            display: "grid",
                            "place-items": "center",
                            width: "30px",
                            height: "30px",
                            "flex-shrink": "0",
                            "border-radius": "6px",
                            background: "var(--m-bg-elevated)",
                            color: "var(--m-text-secondary)",
                          }}
                        >
                          <Icon name={step.icon} size={17} />
                        </span>
                        <span style={{ flex: "1", "min-width": "0" }}>
                          <span style={{ display: "block", "font-size": "15px", "line-height": "1.35" }}>
                            {step.title}
                          </span>
                          <span
                            class="m-small"
                            style={{
                              display: "block",
                              "margin-top": "2px",
                              color: "var(--m-text-secondary)",
                              "line-height": "1.4",
                            }}
                          >
                            {step.detail}
                          </span>
                        </span>
                        <span
                          aria-hidden="true"
                          class="m-tiny m-muted"
                          style={{ "padding-top": "4px", "font-variant-numeric": "tabular-nums" }}
                        >
                          {String(index() + 1).padStart(2, "0")}
                        </span>
                      </li>
                    )}
                  </For>
                </ol>
              </section>
            </Show>

            <footer
              style={{
                display: "flex",
                "align-items": "flex-start",
                gap: "8px",
                "margin-top": "auto",
                "padding-top": "32px",
                color: "var(--m-text-secondary)",
              }}
            >
              <span style={{ "flex-shrink": "0", "padding-top": "2px" }}>
                <Icon name="shield" size={14} />
              </span>
              <p class="m-small" style={{ margin: "0", "line-height": "1.5" }}>
                Sessions and files stay on your desktop.
              </p>
            </footer>
          </main>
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

function ErrorBlock(props: { title: string; message: string; action?: JSX.Element }) {
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        "flex-direction": "column",
        gap: "6px",
        "margin-top": "20px",
        padding: "12px 14px",
        border: "1px solid var(--m-border)",
        "border-radius": "16px",
        background: "var(--m-bg-elevated)",
      }}
    >
      <div style={{ display: "flex", "align-items": "center", gap: "8px", "font-size": "14px", "font-weight": "600" }}>
        <span style={{ display: "grid", "place-items": "center", color: "var(--m-danger)" }}>
          <Icon name="info" size={16} />
        </span>
        <span>{props.title}</span>
      </div>
      <div
        class="m-small"
        style={{ color: "var(--m-text-secondary)", "line-height": "1.45", "overflow-wrap": "anywhere" }}
      >
        {props.message}
      </div>
      {props.action}
    </div>
  )
}

function connectionMessage(error: string) {
  if (/local network|permission|denied|not allowed/i.test(error)) {
    return "Local network access is required to reach your desktop. Allow it in system settings and try again."
  }
  if (/timed? out|timeout/i.test(error)) {
    return "Your desktop did not respond. Make sure Omnia is open and try again."
  }
  if (/pair|token|expired|unauthori[sz]ed|forbidden|401|403|404|invalid (link|code|token)/i.test(error)) {
    return "That pairing link is no longer valid. Generate a new code on your desktop."
  }
  if (/fetch|network|transport|connect|webrtc|signal|ice|peer|socket|reach/i.test(error)) {
    return "Could not reach your desktop. Make sure Omnia is open and this phone can reach it."
  }
  return "Could not connect to your desktop. Check that Omnia is open and try again."
}

function cameraMessage(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "Camera access was denied. Allow camera access for Omnia in your phone settings, or paste the pairing link instead."
    }
    if (error.name === "NotFoundError" || error.name === "OverconstrainedError") {
      return "No camera is available on this phone. Paste the pairing link from your desktop instead."
    }
  }
  return "The camera could not be started. Paste the pairing link from your desktop instead."
}
