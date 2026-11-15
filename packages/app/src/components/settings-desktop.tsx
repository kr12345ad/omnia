import { For, Show, createResource, createSignal } from "solid-js"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { useLanguage } from "@/context/language"
import { useOpsClient } from "@/context/ops"
import { showToast } from "@/utils/toast"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"

export function SettingsDesktop() {
  const language = useLanguage()
  const client = useOpsClient()
  const [refresh, setRefresh] = createSignal(0)
  const [busy, setBusy] = createSignal(false)
  const [state] = createResource(
    () => [client(), refresh()] as const,
    async ([ops]) => {
      if (!ops) return undefined
      try {
        return (await ops.desktops.get()).state
      } catch (error) {
        // Desktop management is an optional control-plane capability; an older
        // server must degrade to the default state instead of crashing settings.
        showToast({
          variant: "error",
          title: language.t("ops.desktop.failed"),
          description: error instanceof Error ? error.message : String(error),
        })
        return undefined
      }
    },
  )

  const desktops = () => state()?.desktops ?? []
  const desktop2 = () => desktops().find((desktop) => desktop.index === 1) ?? desktops().find((desktop) => /desktop\s*2/i.test(desktop.name))
  const current = () => state()?.current
  const can = (key: "create" | "switch") => state()?.capabilities[key] === true

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await work()
      setRefresh((value) => value + 1)
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("ops.desktop.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setBusy(false)
    }
  }

  const create = () => {
    const ops = client()
    if (ops) void run(() => ops.desktops.create("Desktop 2"))
  }
  const switchTo = (id: string) => {
    const ops = client()
    if (ops) void run(() => ops.desktops.switch(id))
  }

  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("ops.desktop.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          layout="stacked"
          title={language.t("ops.desktop.title")}
          description={language.t("ops.desktop.description")}
        >
          <div class="flex flex-wrap items-center gap-2">
            <Show when={state()}>
              {(value) => (
                <span class="text-[11px] font-[440] text-v2-text-text-muted">
                  {value().capabilities.kind === "unsupported"
                    ? language.t("ops.desktop.unavailable", { reason: value().capabilities.reasons[0] ?? "" })
                    : language.t("ops.desktop.current", { name: current()?.name ?? "Desktop 1" })}
                </span>
              )}
            </Show>
            <ButtonV2 variant="neutral" size="small" disabled={busy() || !can("create")} onClick={create}>
              {language.t("ops.desktop.create")}
            </ButtonV2>
            <Show when={desktop2()}>
              {(desktop) => (
                <ButtonV2
                  variant="neutral"
                  size="small"
                  disabled={busy() || !can("switch") || desktop().current}
                  onClick={() => switchTo(desktop().id)}
                >
                  {language.t("ops.desktop.switch")}
                </ButtonV2>
              )}
            </Show>
            <Show when={current() && desktop2() && current()?.id === desktop2()?.id}>
              <ButtonV2
                variant="ghost"
                size="small"
                disabled={busy() || !can("switch")}
                onClick={() => {
                  const first = desktops().find((desktop) => !desktop.current)
                  if (first) switchTo(first.id)
                }}
              >
                {language.t("ops.desktop.return")}
              </ButtonV2>
            </Show>
            <ButtonV2 variant="ghost" size="small" onClick={() => setRefresh((value) => value + 1)}>
              {language.t("ops.desktop.refresh")}
            </ButtonV2>
          </div>
        </SettingsRowV2>

        <Show when={state()?.wayland}>
          {(report) => (
            <SettingsRowV2
              layout="stacked"
              title="Wayland capabilities"
              description={`${report().session} · ${report().compositor}`}
            >
              <div class="flex flex-wrap gap-1">
                <For each={report().capabilities}>
                  {(entry) => (
                    <span
                      class="rounded-full border border-v2-border-border-muted px-2 py-1 text-[10px] font-[530]"
                      classList={{
                        "text-v2-state-fg-success": entry.status === "available",
                        "text-v2-state-fg-danger": entry.status === "unavailable",
                        "text-v2-text-text-muted": entry.status !== "available" && entry.status !== "unavailable",
                      }}
                      title={entry.detail}
                    >
                      {entry.id}: {entry.status}
                    </span>
                  )}
                </For>
              </div>
            </SettingsRowV2>
          )}
        </Show>
      </SettingsListV2>
    </div>
  )
}
