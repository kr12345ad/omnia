import { For, Show, createEffect, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { Switch } from "@opencode-ai/ui/switch"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"
import { SettingsDesktop } from "./settings-desktop"
import type {
  ComputerUseAccessibilityStatus,
  ComputerUseModelState,
  ComputerUseModelStatus,
  ComputerUseRuntimeStatus,
  ComputerUseSettings,
  ComputerUseStatus,
} from "@/computer-use"

const ACTIVE_STATES: ReadonlySet<ComputerUseModelState> = new Set(["DOWNLOADING", "STARTING", "LOADING", "UNLOADING"])

interface CuaDriverStatus {
  readonly available?: boolean
  readonly backend?: string
}

const STATE_LABEL = {
  NOT_INSTALLED: "settings.computerUse.state.notInstalled",
  DOWNLOADING: "settings.computerUse.state.downloading",
  INSTALLED: "settings.computerUse.state.installed",
  STARTING: "settings.computerUse.state.starting",
  READY: "settings.computerUse.state.ready",
  LOADING: "settings.computerUse.state.loading",
  UNLOADING: "settings.computerUse.state.unloading",
  FAILED: "settings.computerUse.state.failed",
  DISABLED: "settings.computerUse.state.disabled",
} as const

const ACCESSIBILITY_LABEL = {
  granted: "settings.computerUse.accessibility.granted",
  denied: "settings.computerUse.accessibility.denied",
  unsigned: "settings.computerUse.accessibility.unsigned",
  mismatch: "settings.computerUse.accessibility.mismatch",
  unknown: "settings.computerUse.accessibility.unknown",
  unsupported: "settings.computerUse.accessibility.unsupported",
} as const

type StatusTone = "active" | "muted" | "danger"

function formatSize(bytes: number | undefined): string | undefined {
  if (bytes === undefined || bytes <= 0) return undefined
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

function StatusPill(props: { tone: StatusTone; label: string }) {
  return (
    <span
      class="inline-flex items-center gap-1.5 rounded-full bg-v2-background-bg-layer-01 px-2 py-1 text-[11px] font-[530]"
      classList={{
        "text-v2-state-fg-success": props.tone === "active",
        "text-v2-text-text-muted": props.tone === "muted",
        "text-v2-state-fg-danger": props.tone === "danger",
      }}
    >
      <span
        class="h-1.5 w-1.5 shrink-0 rounded-full"
        classList={{
          "bg-v2-state-fg-success": props.tone === "active",
          "bg-v2-text-text-muted": props.tone === "muted",
          "bg-v2-state-fg-danger": props.tone === "danger",
        }}
      />
      {props.label}
    </span>
  )
}

function accessibilityTone(state: ComputerUseAccessibilityStatus["state"]): StatusTone {
  if (state === "granted" || state === "unsupported") return "active"
  if (state === "denied" || state === "unknown") return "muted"
  return "danger"
}

export const SettingsComputerUse = () => {
  const language = useLanguage()
  const platform = usePlatform()
  const api = platform.computerUse
  const cuaDriver = (): CuaDriverStatus | undefined =>
    (store.status as (ComputerUseStatus & { cua?: CuaDriverStatus }) | undefined)?.cua
  const [store, setStore] = createStore({
    models: [] as ComputerUseModelStatus[],
    runtimes: [] as ComputerUseRuntimeStatus[],
    status: undefined as ComputerUseStatus | undefined,
    settings: undefined as ComputerUseSettings | undefined,
    accessibility: undefined as ComputerUseAccessibilityStatus | undefined,
    error: "",
    loading: true,
    busy: "",
  })
  let poll: ReturnType<typeof setInterval> | undefined

  const refresh = async () => {
    if (!api) return
    try {
      const [models, runtimes, status, settings, accessibility] = await Promise.all([
        api.models(),
        api.runtimes(),
        api.status(),
        api.settings(),
        api.accessibility?.().catch(() => undefined),
      ])
      setStore({ models, runtimes, status, settings, accessibility, error: "", loading: false })
    } catch (error) {
      setStore("error", error instanceof Error ? error.message : String(error))
      setStore("loading", false)
    }
  }

  createEffect(() => {
    const active =
      store.models.some((entry) => ACTIVE_STATES.has(entry.state)) ||
      store.runtimes.some((entry) => ACTIVE_STATES.has(entry.state))
    if (active && poll === undefined) poll = setInterval(() => void refresh(), 1500)
    if (!active && poll !== undefined) {
      clearInterval(poll)
      poll = undefined
    }
  })

  onMount(() => void refresh())

  onCleanup(() => {
    if (poll !== undefined) clearInterval(poll)
  })

  const run = async (id: string, action: () => Promise<unknown>) => {
    setStore("busy", id)
    try {
      await action()
      await refresh()
    } catch (error) {
      setStore("error", error instanceof Error ? error.message : String(error))
    } finally {
      setStore("busy", "")
    }
  }

  const download = (entry: ComputerUseModelStatus) =>
    run(entry.model.id, async () => {
      if (!api) return
      if (store.settings?.allowDownloads !== true) {
        const settings = await api.updateSettings({ allowDownloads: true })
        setStore("settings", settings)
      }
      await api.download(entry.model.id)
    })

  const toggleDownloads = async (value: boolean) => {
    if (!api) return
    try {
      setStore("settings", await api.updateSettings({ allowDownloads: value }))
    } catch (error) {
      setStore("error", error instanceof Error ? error.message : String(error))
    }
  }

  const downloadRuntime = (entry: ComputerUseRuntimeStatus) =>
    run(entry.runtime.id, async () => {
      if (!api) return
      if (store.settings?.allowDownloads !== true) {
        const settings = await api.updateSettings({ allowDownloads: true })
        setStore("settings", settings)
      }
      await api.downloadRuntime(entry.runtime.id)
    })

  const driverAvailable = () => cuaDriver()?.available === true
  const accessibility = () => store.accessibility
  const fixAccessibility = () =>
    run("accessibility", async () => {
      if (!api) return
      const next = await api.requestAccessibility()
      setStore("accessibility", next)
      // An unsigned build can never hold the grant, so sending the user to
      // System Settings would be a dead end. The updated reason explains the
      // signing step instead.
      if (next.state === "granted" || next.state === "unsupported" || next.state === "unsigned") return
      await api.openAccessibilitySettings()
    })

  return (
    <>
      <div class="settings-v2-tab-header">
        <div class="flex items-start justify-between gap-4">
          <div class="flex flex-col gap-1">
            <h2 class="settings-v2-tab-title">{language.t("settings.computerUse.title")}</h2>
            <p class="text-[13px] font-[440] text-v2-text-text-muted">
              {language.t("settings.computerUse.description")}
            </p>
          </div>
          <Show when={api}>
            <Button variant="secondary" size="small" icon="reset" onClick={() => void refresh()}>
              {language.t("settings.computerUse.refresh")}
            </Button>
          </Show>
        </div>
      </div>
      <div class="settings-v2-tab-body">
        <Show when={!api}>
          <div class="text-[13px] font-[440] text-v2-text-text-muted">
            {language.t("settings.computers.unavailable")}
          </div>
        </Show>

        <Show when={api}>
          <Show when={store.loading}>
            <div class="text-[13px] font-[440] text-v2-text-text-muted">
              {language.t("settings.computerUse.loading")}
            </div>
          </Show>

          <Show when={!store.loading}>
            <section class="settings-v2-section">
              <h3 class="settings-v2-section-title">{language.t("settings.computerUse.driver.section")}</h3>
              <SettingsListV2>
                <SettingsRowV2
                  title={language.t("settings.computerUse.driver.title")}
                  description={
                    cuaDriver()?.backend
                      ? language.t("settings.computerUse.driver.descriptionBackend", {
                          backend: cuaDriver()!.backend!,
                        })
                      : language.t("settings.computerUse.driver.description")
                  }
                >
                  <StatusPill
                    tone={driverAvailable() ? "active" : "muted"}
                    label={
                      driverAvailable()
                        ? language.t("settings.computerUse.driver.active")
                        : language.t("settings.computerUse.driver.unavailable")
                    }
                  />
                </SettingsRowV2>

                <Show when={accessibility()}>
                  {(permission) => (
                    <SettingsRowV2
                      title={language.t("settings.computerUse.accessibility.title")}
                      description={permission().reason ?? language.t("settings.computerUse.accessibility.description")}
                    >
                      <div class="flex items-center gap-2">
                        <StatusPill
                          tone={accessibilityTone(permission().state)}
                          label={language.t(
                            ACCESSIBILITY_LABEL[permission().state] ??
                              "settings.computerUse.accessibility.unknown",
                          )}
                        />
                        <Show
                          when={
                            permission().state !== "granted" &&
                            permission().state !== "unsupported" &&
                            permission().state !== "unsigned"
                          }
                        >
                          <Button
                            variant="secondary"
                            size="small"
                            disabled={store.busy === "accessibility"}
                            onClick={() => void fixAccessibility()}
                          >
                            {language.t("settings.computerUse.accessibility.fix")}
                          </Button>
                        </Show>
                      </div>
                    </SettingsRowV2>
                  )}
                </Show>

                <SettingsRowV2
                  title={language.t("settings.computerUse.runtime.title")}
                  description={language.t("settings.computerUse.runtime.description")}
                >
                  <span class="text-[13px] font-[440] text-v2-text-text-muted">
                    <Show
                      when={store.status?.localRuntime.available}
                      fallback={language.t("settings.computerUse.runtime.unavailable")}
                    >
                      {language.t("settings.computerUse.runtime.ready", {
                        backend: store.status?.localRuntime.backend ?? "cpu",
                      })}
                    </Show>
                  </span>
                </SettingsRowV2>

                <SettingsRowV2
                  title={language.t("settings.computerUse.downloads")}
                  description={language.t("settings.computerUse.downloads.description")}
                >
                  <Switch
                    checked={store.settings?.allowDownloads === true}
                    onChange={(value) => void toggleDownloads(value)}
                  />
                </SettingsRowV2>
              </SettingsListV2>
            </section>

            <SettingsDesktop />

            <section class="settings-v2-section">
              <h3 class="settings-v2-section-title">{language.t("settings.computerUse.localModels.title")}</h3>
              <p class="text-[13px] font-[440] leading-5 text-v2-text-text-muted">
                {language.t("settings.computerUse.localModels.description")}
              </p>

              <Show when={store.runtimes.length > 0}>
                <div class="flex flex-col gap-2">
                  <span class="text-[13px] font-[530] text-v2-text-text-base">
                    {language.t("settings.computerUse.runtimes.title")}
                  </span>
                  <For each={store.runtimes}>
                    {(entry) => {
                      const active = () => ACTIVE_STATES.has(entry.state)
                      const busy = () => store.busy === entry.runtime.id
                      return (
                        <div class="flex items-center justify-between gap-4 rounded-lg bg-v2-background-bg-layer-01 p-4">
                          <div class="flex min-w-0 flex-col gap-1">
                            <div class="flex flex-wrap items-center gap-2">
                              <span class="text-[13px] font-[530] text-v2-text-text-base">
                                {entry.runtime.displayName}
                              </span>
                              <Show when={entry.bundled}>
                                <span class="rounded-sm bg-v2-background-bg-base px-1.5 py-0.5 text-[11px] font-[530] text-v2-text-text-muted">
                                  {language.t("settings.computerUse.runtime.included")}
                                </span>
                              </Show>
                              <Show when={entry.installed && !entry.bundled}>
                                <span class="rounded-sm bg-v2-background-bg-base px-1.5 py-0.5 text-[11px] font-[530] text-v2-text-text-muted">
                                  {language.t("settings.computerUse.runtime.installed")}
                                </span>
                              </Show>
                              <Show when={!entry.installed}>
                                <span class="text-[11px] font-[530] text-v2-text-text-muted">
                                  {formatSize(entry.bytes) ?? ""}
                                </span>
                              </Show>
                            </div>
                            <span class="text-[13px] font-[440] leading-5 text-v2-text-text-muted">
                              {entry.runtime.description}
                            </span>
                            <Show when={entry.state === "DOWNLOADING"}>
                              <div class="h-1 w-full overflow-hidden rounded-full bg-v2-background-bg-base">
                                <div
                                  class="h-full rounded-full transition-[width]"
                                  style={{
                                    width: `${Math.round((entry.progress ?? 0) * 100)}%`,
                                    background: "var(--icon-interactive-base)",
                                  }}
                                />
                              </div>
                            </Show>
                            <Show when={entry.reason}>
                              <span class="text-[13px] font-[440] text-v2-state-fg-danger">{entry.reason}</span>
                            </Show>
                          </div>
                          <div class="flex shrink-0 items-center gap-2">
                            <Show when={!entry.installed}>
                              <Button
                                variant="secondary"
                                size="small"
                                icon="download"
                                disabled={busy() || active()}
                                onClick={() => void downloadRuntime(entry)}
                              >
                                {language.t("settings.computerUse.download")}
                              </Button>
                            </Show>
                            <Show when={entry.installed && !entry.bundled}>
                              <Button
                                variant="ghost"
                                size="small"
                                disabled={busy() || active()}
                                onClick={() =>
                                  api && void run(entry.runtime.id, () => api.removeRuntime(entry.runtime.id))
                                }
                              >
                                {language.t("settings.computerUse.delete")}
                              </Button>
                            </Show>
                          </div>
                        </div>
                      )
                    }}
                  </For>
                </div>
              </Show>

              <Show when={store.models.length === 0}>
                <div class="text-[13px] font-[440] text-v2-text-text-muted">
                  {language.t("settings.computerUse.empty")}
                </div>
              </Show>

              <Show when={store.models.length > 0}>
                <div class="flex flex-col gap-2">
                  <span class="text-[13px] font-[530] text-v2-text-text-base">
                    {language.t("settings.computerUse.models.title")}
                  </span>
                  <For each={store.models}>
                    {(entry) => {
                      const active = () => ACTIVE_STATES.has(entry.state)
                      const busy = () => store.busy === entry.model.id
                      return (
                        <div class="flex flex-col gap-3 rounded-lg bg-v2-background-bg-layer-01 p-4">
                          <div class="flex items-start justify-between gap-3">
                            <div class="flex min-w-0 flex-col gap-1">
                              <div class="flex flex-wrap items-center gap-2">
                                <span class="truncate text-[13px] font-[530] text-v2-text-text-base">
                                  {entry.model.displayName}
                                </span>
                                <Show when={entry.model.recommended}>
                                  <span class="rounded-sm bg-v2-background-bg-base px-1.5 py-0.5 text-[11px] font-[530] text-v2-text-text-muted">
                                    {language.t("settings.computerUse.recommended")}
                                  </span>
                                </Show>
                              </div>
                              <span class="truncate text-[13px] font-[440] text-v2-text-text-muted">
                                {[
                                  entry.model.provider,
                                  entry.model.quantization,
                                  formatSize(entry.model.modelSizeBytes),
                                  entry.runtimeBackend,
                                ]
                                  .filter((value): value is string => typeof value === "string" && value.length > 0)
                                  .join(" · ")}
                              </span>
                            </div>
                            <span class="shrink-0 text-[11px] font-[530] text-v2-text-text-muted">
                              {language.t(STATE_LABEL[entry.state])}
                            </span>
                          </div>

                          <Show when={entry.state === "DOWNLOADING"}>
                            <div class="h-1 w-full overflow-hidden rounded-full bg-v2-background-bg-base">
                              <div
                                class="h-full rounded-full transition-[width]"
                                style={{
                                  width: `${Math.round((entry.progress ?? 0) * 100)}%`,
                                  background: "var(--icon-interactive-base)",
                                }}
                              />
                            </div>
                          </Show>

                          <Show when={entry.reason}>
                            <div class="text-[13px] font-[440] text-v2-state-fg-danger">{entry.reason}</div>
                          </Show>

                          <div class="flex flex-wrap items-center gap-2">
                            <Show when={!entry.installed}>
                              <Button
                                variant="secondary"
                                size="small"
                                icon="download"
                                disabled={busy() || active()}
                                onClick={() => void download(entry)}
                              >
                                {language.t("settings.computerUse.download")}
                              </Button>
                            </Show>
                            <Show when={entry.installed && !entry.loaded}>
                              <Button
                                variant="secondary"
                                size="small"
                                disabled={busy() || active()}
                                onClick={() => api && void run(entry.model.id, () => api.load(entry.model.id))}
                              >
                                {language.t("settings.computerUse.load")}
                              </Button>
                            </Show>
                            <Show when={entry.loaded}>
                              <Button
                                variant="secondary"
                                size="small"
                                disabled={busy() || active()}
                                onClick={() => api && void run(entry.model.id, () => api.unload(entry.model.id))}
                              >
                                {language.t("settings.computerUse.unload")}
                              </Button>
                            </Show>
                            <Show when={entry.installed}>
                              <Button
                                variant="ghost"
                                size="small"
                                disabled={busy() || active()}
                                onClick={() => api && void run(entry.model.id, () => api.remove(entry.model.id))}
                              >
                                {language.t("settings.computerUse.delete")}
                              </Button>
                            </Show>
                          </div>
                        </div>
                      )
                    }}
                  </For>
                </div>
              </Show>

              <p class="text-[13px] font-[440] leading-5 text-v2-text-text-muted">
                {language.t("settings.computerUse.note")}
              </p>
            </section>
          </Show>

          <Show when={store.error}>
            <div class="rounded-lg bg-v2-background-bg-layer-01 p-3 text-[13px] font-[440] text-v2-state-fg-danger">
              {store.error}
            </div>
          </Show>
        </Show>
      </div>
    </>
  )
}
