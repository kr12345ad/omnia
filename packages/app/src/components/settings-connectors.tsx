import { createSignal, Match, Show, Switch, onMount } from "solid-js"
import { Button } from "@opencode-ai/ui/button"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"
import { usePlatform, type GoogleConnectionStatus } from "@/context/platform"
import { SettingsChatChannels } from "./settings-chat-channels"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"

const GOOGLE_CLIENT_ID_KEY = "omnia.google.clientId"

/**
 * Connectors: third-party connections managed on this machine. Everything
 * stays local — OAuth runs in the desktop process and tokens never leave the
 * keychain. Agent-side powers (reading mail, answering chats) are roadmap;
 * this tab is connection management only.
 */
export function SettingsConnectors() {
  return (
    <div class="flex flex-col gap-6">
      <GoogleConnector />
      <GoogleChatConnector />
    </div>
  )
}

function GoogleConnector() {
  const language = useLanguage()
  const platform = usePlatform()
  const api = () => platform.connections?.google
  const [clientId, setClientId] = createSignal(readClientId())
  const [status, setStatus] = createSignal<GoogleConnectionStatus>({ connected: false })
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")

  const refresh = async () => {
    if (!api()) return
    try {
      setStatus(await api()!.status())
    } catch {
      // Offline or unreachable bridge; keep the last known status.
    }
  }

  onMount(() => void refresh())

  const connect = async () => {
    if (!api() || busy()) return
    const id = clientId().trim()
    if (!id) {
      setError(language.t("settings.connectors.google.clientIdPlaceholder"))
      return
    }
    try {
      localStorage.setItem(GOOGLE_CLIENT_ID_KEY, id)
    } catch {
      // Private browsing etc: the id just won't persist.
    }
    setBusy(true)
    setError("")
    try {
      await api()!.start({ clientId: id })
      setStatus(await api()!.poll({ timeoutMs: 300_000 }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const disconnect = async () => {
    if (!api() || busy()) return
    setBusy(true)
    setError("")
    try {
      setStatus(await api()!.disconnect())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section class="settings-v2-section" data-component="settings-connectors-google">
      <div class="flex flex-col gap-1">
        <h3 class="settings-v2-section-title flex items-center gap-2">
          <Icon name="google" size="small" class="shrink-0 text-v2-icon-icon-muted" />
          {language.t("settings.connectors.google.title")}
        </h3>
        <p class="text-[13px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {language.t("settings.connectors.google.purpose")}
        </p>
      </div>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("settings.connectors.google.clientId")}
          description={
            <input
              class="mt-1 h-9 w-full rounded-md border-[0.5px] border-v2-border-border-base bg-v2-background-bg-deep px-3 text-[13px] text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
              autocomplete="off"
              spellcheck={false}
              placeholder={language.t("settings.connectors.google.clientIdPlaceholder")}
              value={clientId()}
              disabled={busy()}
              onInput={(event) => setClientId(event.currentTarget.value)}
            />
          }
        >
          <div class="flex shrink-0 items-center gap-1">
            <Switch>
              <Match when={!api()}>
                <span class="text-[12px] text-v2-text-text-muted">
                  {language.t("settings.connectors.unavailable")}
                </span>
              </Match>
              <Match when={status().connected}>
                <Button variant="ghost" size="small" disabled={busy()} onClick={() => void disconnect()}>
                  {language.t("common.disconnect")}
                </Button>
              </Match>
              <Match when={true}>
                <Button variant="secondary" size="small" disabled={busy()} onClick={() => void connect()}>
                  {language.t("common.connect")}
                </Button>
              </Match>
            </Switch>
          </div>
        </SettingsRowV2>
        <Show when={status().connected}>
          <div class="px-1 text-[12px] text-v2-text-text-muted">
            {language.t("settings.connectors.connectedAs", { handle: status().handle ?? "" })}
          </div>
        </Show>
        <Show when={busy() && !status().connected}>
          <div class="px-1 text-[12px] text-v2-text-text-muted">
            {language.t("settings.connectors.google.waiting")}
          </div>
        </Show>
        <Show when={error()}>
          <div class="px-1 text-[12px] text-v2-state-fg-danger">{error()}</div>
        </Show>
      </SettingsListV2>
    </section>
  )
}

function GoogleChatConnector() {
  const language = useLanguage()
  return (
    <section class="settings-v2-section" data-component="settings-connectors-google-chat">
      <div class="flex flex-col gap-1">
        <h3 class="settings-v2-section-title flex items-center gap-2">
          <Icon name="comment" size="small" class="shrink-0 text-v2-icon-icon-muted" />
          {language.t("settings.connectors.googleChat.title")}
        </h3>
        <p class="text-[13px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {language.t("settings.connectors.googleChat.description")}
        </p>
      </div>
      <SettingsChatChannels embedded />
    </section>
  )
}

function readClientId(): string {
  try {
    return localStorage.getItem(GOOGLE_CLIENT_ID_KEY) ?? ""
  } catch {
    return ""
  }
}
