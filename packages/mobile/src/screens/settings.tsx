import { For, Match, Show, Switch, createEffect, onCleanup, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { Icon, type IconName } from "@/components/icons"
import { IconButton, Row, Section, Sheet, Toggle } from "@/components/ui"
import { friendlyError } from "@/errors"
import { readStoredPairing } from "@/state"
import { pairingLink } from "@/transport"
import type { SettingsScreenProps } from "./types"
import { copyText } from "./settings/clipboard"
import {
  SILENCE_SECONDS,
  VOICE_LANGUAGES,
  readApprovals,
  readFinishedTurns,
  readProgressSound,
  readSilenceSeconds,
  readVoiceLanguage,
  secondsLabel,
  voiceLanguageLabel,
  writeApprovals,
  writeFinishedTurns,
  writeProgressSound,
  writeSilenceSeconds,
  writeVoiceLanguage,
} from "./settings/preferences"

// Keep in sync with package.json.
const VERSION = "0.1.0"

const LICENSES = [
  { name: "SolidJS", license: "MIT License" },
  { name: "Capacitor", license: "MIT License" },
  { name: "jsQR", license: "Apache License 2.0" },
  { name: "Inter", license: "SIL Open Font License 1.1" },
]

// Keep secondary row copy on one 12px line so the 52px row rhythm holds.
const ROW_SUBLABEL: JSX.CSSProperties = {
  "font-size": "12px",
  "line-height": "1.3",
  "white-space": "nowrap",
  overflow: "hidden",
  "text-overflow": "ellipsis",
}

type SettingsSheet = "unlink" | "language" | "silence" | "licenses" | "diagnostics"

type LocalState = {
  sheet?: SettingsSheet
  scrolled: boolean
  voiceLanguage: string
  silenceSeconds: number
  progressSound: boolean
  approvals: boolean
  finished: boolean
  copied: "" | "pairing" | "diagnostics"
  connectionNotice?: string
  notificationNotice?: string
  diagnosticsNotice?: string
  reconnecting: boolean
  permission: NotificationPermission | "unsupported"
  lastSeen?: number
}

export function SettingsScreen(props: SettingsScreenProps) {
  const [local, setLocal] = createStore<LocalState>({
    scrolled: false,
    voiceLanguage: readVoiceLanguage(),
    silenceSeconds: readSilenceSeconds(),
    progressSound: readProgressSound(),
    approvals: readApprovals(),
    finished: readFinishedTurns(),
    copied: "",
    reconnecting: false,
    permission: readNotificationPermission(),
    lastSeen: props.app.store.status === "ready" ? Date.now() : undefined,
  })

  let copyTimer: number | undefined
  onCleanup(() => window.clearTimeout(copyTimer))

  createEffect(() => {
    if (props.app.store.status === "ready") {
      setLocal("lastSeen", Date.now())
      setLocal("connectionNotice", undefined)
    }
  })

  const connected = () => props.app.store.status === "ready"
  const status = () => props.app.store.status
  const pairing = () => props.app.store.pairing ?? readStoredPairing()
  const diagnosticHost = () => {
    const value = pairing()
    if (!value) return "Not paired"
    if (value.kind === "remote" || value.kind === "claim") {
      try {
        return new URL(value.link).host
      } catch {
        return "Your desktop"
      }
    }
    return hostFromURL(value.url)
  }
  const desktopLabel = () => {
    const value = pairing()
    if (!value) return "Not paired"
    if (value.kind === "lan" || value.kind === "claim") return "Your desktop"
    const host = diagnosticHost()
    return isLoopbackHost(host) ? "Your desktop" : host
  }
  const sessionCount = () => props.app.store.sessions.length
  const sessionLabel = () => `${sessionCount()} ${sessionCount() === 1 ? "session" : "sessions"}`
  const connectionLabel = () =>
    connected() ? "Connected over WebRTC" : status() === "connecting" ? "Connecting over WebRTC" : "Disconnected"
  const profileSubtitle = () =>
    connected()
      ? "Connected to your desktop"
      : status() === "connecting"
        ? "Connecting to your desktop"
        : "Not connected"
  const connectionNotice = () =>
    local.connectionNotice ??
    (props.app.store.status === "error" && props.app.store.error
      ? connectionErrorMessage(props.app.store.error)
      : undefined)
  const reconnectBusy = () => local.reconnecting || props.app.store.status === "connecting"

  const lastSeenLabel = () => {
    if (!connected() || !local.lastSeen) return "Not available"
    return `Today at ${new Date(local.lastSeen).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
  }

  const selectedModel = () => {
    const selected = props.app.store.model
    if (!selected) return { name: "Not selected", provider: undefined }
    const match = props.app.store.models.find(
      (model) => model.providerID === selected.providerID && model.modelID === selected.modelID,
    )
    return { name: match?.modelName || selected.modelID, provider: match?.providerName }
  }

  const diagnostics = () =>
    [
      `Omnia Mobile ${VERSION}`,
      "Transport: WebRTC",
      `Host: ${diagnosticHost()}`,
      `Status: ${connected() ? "Connected" : "Disconnected"}`,
      `Sessions: ${sessionCount()}`,
      ...(props.app.store.directory ? [`Project: ${props.app.store.directory}`] : []),
    ].join("\n")

  const flashCopied = (target: "pairing" | "diagnostics") => {
    setLocal("copied", target)
    window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => setLocal("copied", ""), 1600)
  }

  const copyPairingLink = async () => {
    const value = pairing()
    if (!value) {
      setLocal("connectionNotice", "This phone is not paired with a desktop.")
      return
    }
    if (value.kind === "claim") {
      setLocal("connectionNotice", "This pairing used a one-time code. Ask the desktop for a new code.")
      return
    }
    try {
      // The transport owns the canonical link: a production relay link for
      // remote pairings, or the LAN omnia:// payload for local pairings.
      await copyText(pairingLink(value))
      setLocal("connectionNotice", undefined)
      flashCopied("pairing")
    } catch {
      setLocal("connectionNotice", "Could not copy the pairing link.")
    }
  }

  const copyDiagnostics = async () => {
    try {
      await copyText(diagnostics())
      setLocal("diagnosticsNotice", undefined)
      flashCopied("diagnostics")
    } catch {
      setLocal("diagnosticsNotice", "Could not copy diagnostics.")
    }
  }

  const reconnect = async () => {
    if (reconnectBusy()) return
    setLocal("reconnecting", true)
    setLocal("connectionNotice", undefined)
    try {
      await props.app.reconnect()
    } catch (error) {
      setLocal("connectionNotice", connectionErrorMessage(error))
    } finally {
      setLocal("reconnecting", false)
    }
  }

  const openNotificationSettings = async () => {
    if (local.permission !== "default") return
    setLocal("notificationNotice", undefined)
    if (typeof Notification.requestPermission !== "function") {
      setLocal("permission", "unsupported")
      return
    }
    try {
      setLocal("permission", await Notification.requestPermission())
    } catch {
      setLocal("notificationNotice", "Notifications could not be enabled. You can enable them in your device settings.")
    }
  }

  const openSheet = (sheet: SettingsSheet) => {
    setLocal("sheet", sheet)
    setLocal("copied", "")
    setLocal("diagnosticsNotice", undefined)
  }

  const unlink = () => {
    setLocal("sheet", undefined)
    props.app.disconnect()
    props.onBack()
  }

  const selectLanguage = (value: string) => {
    setLocal("voiceLanguage", value)
    writeVoiceLanguage(value)
    setLocal("sheet", undefined)
  }

  const selectSilence = (value: number) => {
    setLocal("silenceSeconds", value)
    writeSilenceSeconds(value)
    setLocal("sheet", undefined)
  }

  const setProgressSound = (value: boolean) => {
    setLocal("progressSound", value)
    writeProgressSound(value)
  }

  const setApprovals = (value: boolean) => {
    setLocal("approvals", value)
    writeApprovals(value)
  }

  const setFinished = (value: boolean) => {
    setLocal("finished", value)
    writeFinishedTurns(value)
  }

  const themeCheck = (theme: "system" | "light" | "dark") =>
    props.app.store.theme === theme ? (
      <span
        role="img"
        aria-label="Selected"
        style={{ display: "grid", "place-items": "center", color: "var(--m-text)" }}
      >
        <Icon name="check" size={18} />
      </span>
    ) : undefined

  const sheetTitle = () => {
    if (local.sheet === "unlink") return "Unlink this phone?"
    if (local.sheet === "language") return "Input language"
    if (local.sheet === "silence") return "Silence timeout"
    if (local.sheet === "licenses") return "Licenses"
    if (local.sheet === "diagnostics") return "Diagnostics"
    return "Settings"
  }

  return (
    <div class="m-app">
      <header class="m-header" data-scrolled={local.scrolled ? "true" : "false"}>
        <IconButton icon="chevronLeft" label="Back" onClick={props.onBack} />
        <div class="m-header-center">
          <span class="m-title">Settings</span>
        </div>
      </header>

      <div class="m-scroll" onScroll={(event) => setLocal("scrolled", event.currentTarget.scrollTop > 0)}>
        <div class="m-content" style={{ "padding-bottom": "calc(28px + var(--m-safe-bottom))" }}>
          <Section title="Account">
            <StaticRow
              leading={
                <span
                  aria-hidden="true"
                  style={{ position: "relative", width: "36px", height: "36px", "flex-shrink": "0" }}
                >
                  <span
                    style={{
                      display: "grid",
                      "place-items": "center",
                      width: "36px",
                      height: "36px",
                      "border-radius": "999px",
                      background: "var(--m-bg-elevated)",
                      color: "var(--m-text-secondary)",
                      "font-size": "13px",
                      "font-weight": "600",
                      "letter-spacing": "0.02em",
                    }}
                  >
                    LW
                  </span>
                  <span
                    style={{
                      position: "absolute",
                      right: "0",
                      bottom: "0",
                      width: "10px",
                      height: "10px",
                      "border-radius": "999px",
                      background: connected() ? "var(--m-success)" : "var(--m-border-strong)",
                      "box-shadow": "0 0 0 2px var(--m-bg)",
                    }}
                  />
                </span>
              }
              label="Local workspace"
              sublabel={profileSubtitle()}
            />
            <StaticRow icon="compose" label="Sessions" value={sessionLabel()} />
            <StaticRow icon="sparkle" label="Model" value={selectedModel().name} sublabel={selectedModel().provider} />
          </Section>

          <Section title="Paired devices">
            <StaticRow icon="devices" label="Desktop" value={desktopLabel()} />
            <StaticRow icon="wifi" label="Status" value={connectionLabel()} valueStyle={{ "max-width": "58%" }} />
            <StaticRow icon="clock" label="Last seen" value={lastSeenLabel()} />
            <Row icon="unlink" label="Unlink this phone" danger onClick={() => openSheet("unlink")} />
          </Section>
          <p class="m-help" style={{ margin: "8px 0 0" }}>
            Sessions, messages, and files stay on your desktop. Unlinking only removes this phone's pairing.
          </p>

          <Section title="Connection">
            <StaticRow icon="wifi" label="Transport" value="WebRTC" sublabel="Peer-to-peer connection" />
            <StaticRow icon="globe" label="Host" value={desktopLabel()} />
            <Row
              icon="refresh"
              label="Reconnect"
              value={reconnectBusy() ? "Connecting" : pairing() ? undefined : "Not paired"}
              chevron={!reconnectBusy()}
              onClick={reconnectBusy() ? undefined : () => void reconnect()}
            />
            <Row
              icon="copy"
              label="Copy pairing link"
              value={local.copied === "pairing" ? "Copied" : pairing() ? undefined : "Not paired"}
              onClick={() => void copyPairingLink()}
            />
          </Section>
          <Show when={connectionNotice()}>
            <p role="status" class="m-help" style={{ margin: "8px 0 0" }}>
              {connectionNotice()}
            </p>
          </Show>

          <Section title="Appearance">
            <Row
              icon="settings"
              label="System"
              onClick={() => props.app.setTheme("system")}
              trailing={themeCheck("system")}
            />
            <Row icon="sun" label="Light" onClick={() => props.app.setTheme("light")} trailing={themeCheck("light")} />
            <Row icon="moon" label="Dark" onClick={() => props.app.setTheme("dark")} trailing={themeCheck("dark")} />
          </Section>

          <Section title="Voice">
            <Row
              icon="globe"
              label="Language"
              value={voiceLanguageLabel(local.voiceLanguage)}
              chevron
              onClick={() => openSheet("language")}
            />
            <Row
              icon="clock"
              label="Silence"
              value={secondsLabel(local.silenceSeconds)}
              chevron
              onClick={() => openSheet("silence")}
            />
            <ToggleRow
              icon="mic"
              label="Progress sound"
              checked={local.progressSound}
              onChange={setProgressSound}
              toggleLabel="Progress sound"
            />
          </Section>

          <Section title="Notifications">
            <ToggleRow
              icon="checkCircle"
              label="Approvals"
              checked={local.approvals}
              onChange={setApprovals}
              toggleLabel="Approvals"
            />
            <ToggleRow
              icon="bell"
              label="Finished turns"
              checked={local.finished}
              onChange={setFinished}
              toggleLabel="Finished turns"
            />
            <Show when={local.permission === "default"}>
              <Row
                icon="bell"
                label="Open system settings"
                value="Not set"
                chevron
                onClick={() => void openNotificationSettings()}
              />
            </Show>
          </Section>
          <Show when={local.permission === "granted"}>
            <p class="m-help" style={{ margin: "8px 0 0" }}>
              Notifications are allowed.
            </p>
          </Show>
          <Show when={local.permission === "denied"}>
            <p class="m-help" style={{ margin: "8px 0 0" }}>
              Notifications are blocked in system settings. These preferences stay on this phone.
            </p>
          </Show>
          <Show when={local.permission === "unsupported"}>
            <p class="m-help" style={{ margin: "8px 0 0" }}>
              Notifications are not available in this WebView. These preferences stay on this phone.
            </p>
          </Show>
          <Show when={local.notificationNotice}>
            <p role="status" class="m-help" style={{ margin: "8px 0 0" }}>
              {local.notificationNotice}
            </p>
          </Show>

          <Section title="About">
            <StaticRow icon="info" label="Version" value={VERSION} />
            <Row icon="file" label="Licenses" chevron onClick={() => openSheet("licenses")} />
            <Row icon="terminal" label="Diagnostics" chevron onClick={() => openSheet("diagnostics")} />
            <StaticRow icon="shield" label="Privacy" />
          </Section>
          <p class="m-help" style={{ margin: "8px 0 0" }}>
            Pairing uses a one-time Omnia link. Sessions, messages, and files stay on your desktop.
          </p>
        </div>
      </div>

      <Sheet
        open={local.sheet !== undefined}
        title={sheetTitle()}
        onClose={() => setLocal("sheet", undefined)}
        action={
          local.sheet === "unlink" ? (
            <button
              type="button"
              onClick={unlink}
              style={{
                border: "0",
                background: "transparent",
                color: "var(--m-danger)",
                "font-size": "16px",
                "font-weight": "600",
                display: "flex",
                "align-items": "center",
                "min-height": "44px",
                padding: "10px 8px",
              }}
            >
              Unlink
            </button>
          ) : undefined
        }
      >
        <Switch>
          <Match when={local.sheet === "unlink"}>
            <div style={{ padding: "4px 16px 24px" }}>
              <p class="m-help" style={{ margin: "0 0 14px" }}>
                This phone will forget its pairing with your desktop. Sessions, messages, and files stay on your
                desktop.
              </p>
              <p class="m-help" style={{ margin: "0" }}>
                You can pair this phone again from the desktop at any time.
              </p>
            </div>
          </Match>

          <Match when={local.sheet === "language"}>
            <div class="m-list">
              <For each={VOICE_LANGUAGES}>
                {(language) => (
                  <Row
                    label={language.label}
                    onClick={() => selectLanguage(language.value)}
                    trailing={
                      local.voiceLanguage === language.value ? (
                        <span
                          role="img"
                          aria-label="Selected"
                          style={{ display: "grid", "place-items": "center", color: "var(--m-text)" }}
                        >
                          <Icon name="check" size={18} />
                        </span>
                      ) : undefined
                    }
                  />
                )}
              </For>
            </div>
            <p class="m-help" style={{ margin: "10px 16px 24px" }}>
              Used for voice input on this phone.
            </p>
          </Match>

          <Match when={local.sheet === "silence"}>
            <div class="m-list">
              <For each={SILENCE_SECONDS}>
                {(seconds) => (
                  <Row
                    label={secondsLabel(seconds)}
                    onClick={() => selectSilence(seconds)}
                    trailing={
                      local.silenceSeconds === seconds ? (
                        <span
                          role="img"
                          aria-label="Selected"
                          style={{ display: "grid", "place-items": "center", color: "var(--m-text)" }}
                        >
                          <Icon name="check" size={18} />
                        </span>
                      ) : undefined
                    }
                  />
                )}
              </For>
            </div>
            <p class="m-help" style={{ margin: "10px 16px 24px" }}>
              How long to wait after you stop speaking before sending.
            </p>
          </Match>

          <Match when={local.sheet === "licenses"}>
            <div style={{ padding: "4px 16px 24px" }}>
              <p class="m-help" style={{ margin: "0 0 14px" }}>
                Omnia Mobile is built with open-source software.
              </p>
              <div class="m-card m-stack">
                <For each={LICENSES}>
                  {(entry) => (
                    <div class="m-inline" style={{ "justify-content": "space-between", gap: "12px" }}>
                      <span style={{ "font-size": "15px" }}>{entry.name}</span>
                      <span class="m-small m-muted" style={{ "text-align": "right" }}>
                        {entry.license}
                      </span>
                    </div>
                  )}
                </For>
              </div>
              <p class="m-help" style={{ margin: "14px 0 0" }}>
                Omnia is provided as is, without warranty of any kind.
              </p>
            </div>
          </Match>

          <Match when={local.sheet === "diagnostics"}>
            <div style={{ padding: "0 0 24px" }}>
              <div class="m-list">
                <StaticRow icon="wifi" label="Transport" value="WebRTC" />
                <StaticRow icon="devices" label="Host" value={diagnosticHost()} />
                <StaticRow icon="compose" label="Sessions" value={sessionLabel()} />
                <Show when={props.app.store.directory}>
                  <StaticRow icon="folder" label="Project" value={projectName(props.app.store.directory)} />
                </Show>
                <StaticRow icon="checkCircle" label="State" value={connected() ? "Connected" : "Disconnected"} />
              </div>
              <div style={{ padding: "16px 16px 0" }}>
                <div class="m-code">{diagnostics()}</div>
              </div>
              <div class="m-list" style={{ "margin-top": "12px" }}>
                <Row
                  icon="copy"
                  label="Copy diagnostics"
                  value={local.copied === "diagnostics" ? "Copied" : undefined}
                  onClick={() => void copyDiagnostics()}
                />
              </div>
              <Show when={local.diagnosticsNotice}>
                <p role="status" class="m-help" style={{ margin: "8px 16px 0" }}>
                  {local.diagnosticsNotice}
                </p>
              </Show>
            </div>
          </Match>
        </Switch>
      </Sheet>
    </div>
  )
}

function StaticRow(props: {
  icon?: IconName
  leading?: JSX.Element
  label: string
  value?: string
  valueStyle?: JSX.CSSProperties
  sublabel?: string
}) {
  return (
    <div class="m-row">
      {props.leading ?? (
        <Show when={props.icon}>
          {(icon) => (
            <span class="m-row-icon">
              <Icon name={icon()} size={18} />
            </span>
          )}
        </Show>
      )}
      <span class="m-row-label">
        <span style={{ display: "block" }}>{props.label}</span>
        <Show when={props.sublabel}>
          <span class="m-row-sublabel" style={ROW_SUBLABEL}>
            {props.sublabel}
          </span>
        </Show>
      </span>
      <Show when={props.value}>
        <span class="m-row-value" style={props.valueStyle}>
          {props.value}
        </span>
      </Show>
    </div>
  )
}

function ToggleRow(props: {
  icon: IconName
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  toggleLabel: string
}) {
  // The whole row toggles for pointer users; keyboard and screen-reader users
  // get the single tab stop on the inner switch. The Toggle stops propagation
  // so a direct press flips the value exactly once.
  const flip = () => props.onChange(!props.checked)
  return (
    <div class="m-row" data-clickable="true" onClick={flip}>
      <span class="m-row-icon">
        <Icon name={props.icon} size={18} />
      </span>
      <span class="m-row-label">
        <span style={{ display: "block" }}>{props.label}</span>
      </span>
      <Toggle checked={props.checked} onChange={props.onChange} label={props.toggleLabel} />
    </div>
  )
}

function readNotificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported"
  if (typeof Notification.requestPermission !== "function") return "unsupported"
  return Notification.permission
}

function connectionErrorMessage(error: unknown) {
  const message = friendlyError(error)
  if (/pair the phone again/i.test(message)) return "Pair the phone again."
  return message
}

function isLoopbackHost(host: string) {
  return /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(host)
}

function hostFromURL(url?: string) {
  if (!url) return "Not paired"
  try {
    return new URL(url).host
  } catch {
    return "Your desktop"
  }
}

function projectName(directory?: string) {
  if (!directory) return ""
  const parts = directory.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? directory
}
