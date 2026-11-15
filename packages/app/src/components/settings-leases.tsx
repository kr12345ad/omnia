import { For, Show, createMemo, createResource, createSignal } from "solid-js"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { SelectV2 } from "@opencode-ai/ui/v2/select-v2"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { useLanguage } from "@/context/language"
import { useOpsClient } from "@/context/ops"
import { showToast } from "@/utils/toast"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"
import type { OpsScope } from "@/utils/ops-client"

const SCOPES: OpsScope[] = [
  "UI_READ",
  "UI_CONTROL",
  "KEYBOARD",
  "POINTER",
  "SCREEN_READ",
  "CLIPBOARD_READ",
  "CLIPBOARD_WRITE",
  "FILES_READ",
  "FILES_WRITE",
  "FILES_DELETE",
  "PROCESS_READ",
  "PROCESS_EXECUTE",
  "NETWORK",
  "BROWSER",
]

const TTL_OPTIONS = [
  { id: "300", label: "5 minutes" },
  { id: "900", label: "15 minutes" },
  { id: "3600", label: "1 hour" },
  { id: "14400", label: "4 hours" },
]

export function SettingsLeases() {
  const language = useLanguage()
  const client = useOpsClient()
  const [refresh, setRefresh] = createSignal(0)
  const [scopes, setScopes] = createSignal<OpsScope[]>(["UI_READ", "UI_CONTROL", "KEYBOARD", "POINTER"])
  const [ttl, setTtl] = createSignal("900")
  const [app, setApp] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [leases] = createResource(
    () => [client(), refresh()] as const,
    async ([ops]) => {
      if (!ops) return []
      try {
        return (await ops.leases.list({ includeInactive: true })).leases
      } catch (error) {
        // Lease listing is optional. Keep the settings page usable against a
        // control plane that does not implement /v1/ops yet.
        showToast({
          variant: "error",
          title: language.t("ops.leases.error"),
          description: error instanceof Error ? error.message : String(error),
        })
        return []
      }
    },
  )

  const active = createMemo(() => (leases() ?? []).filter((lease) => lease.revokedAt === undefined && lease.expiresAt > Date.now()))
  const toggle = (scope: OpsScope) =>
    setScopes((current) => (current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]))

  const create = async () => {
    const ops = client()
    if (!ops || scopes().length === 0) return
    setBusy(true)
    try {
      await ops.leases.create({
        scopes: scopes(),
        ttlSeconds: Number(ttl()),
        ...(app().trim() ? { app: app().trim() } : {}),
        createdBy: "desktop",
      })
      setApp("")
      setRefresh((value) => value + 1)
    } catch (error) {
      showToast({ variant: "error", title: language.t("ops.leases.error"), description: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (id: string) => {
    const ops = client()
    if (!ops) return
    setBusy(true)
    try {
      await ops.leases.revoke(id)
      setRefresh((value) => value + 1)
    } catch (error) {
      showToast({ variant: "error", title: language.t("ops.leases.error"), description: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("ops.leases.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          layout="stacked"
          title={language.t("ops.leases.create.title")}
          description={language.t("ops.leases.create.description")}
        >
          <div class="flex w-full flex-col gap-2">
            <div class="flex flex-wrap gap-1">
              <For each={SCOPES}>
                {(scope) => (
                  <button
                    type="button"
                    class="rounded-full border border-v2-border-border-muted px-2 py-1 text-[11px] font-[530] text-v2-text-text-muted"
                    classList={{ "bg-v2-background-bg-accent text-v2-text-text-contrast": scopes().includes(scope) }}
                    aria-pressed={scopes().includes(scope)}
                    onClick={() => toggle(scope)}
                  >
                    {scope}
                  </button>
                )}
              </For>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <div class="w-[140px]">
                <SelectV2
                  options={TTL_OPTIONS}
                  current={TTL_OPTIONS.find((option) => option.id === ttl()) ?? TTL_OPTIONS[0]}
                  value={(option) => option.id}
                  label={(option) => option.label}
                  onSelect={(option) => option && setTtl(option.id)}
                />
              </div>
              <div class="min-w-[160px] flex-1">
                <TextInputV2
                  appearance="base"
                  value={app()}
                  placeholder={language.t("ops.leases.create.appPlaceholder")}
                  onInput={(event) => setApp(event.currentTarget.value)}
                />
              </div>
              <ButtonV2 variant="neutral" size="normal" disabled={busy() || scopes().length === 0} onClick={() => void create()}>
                {language.t("ops.leases.create.action")}
              </ButtonV2>
            </div>
          </div>
        </SettingsRowV2>

        <Show when={active().length > 0} fallback={<SettingsRowV2 title={language.t("ops.leases.empty")} description={language.t("ops.leases.emptyDescription")}><span /></SettingsRowV2>}>
          <For each={active()}>
            {(lease) => (
              <SettingsRowV2
                title={lease.scopes.join(" · ")}
                description={language.t("ops.leases.expires", { time: new Date(lease.expiresAt).toLocaleTimeString() })}
              >
                <ButtonV2 variant="danger" size="small" disabled={busy()} onClick={() => void revoke(lease.id)}>
                  {language.t("ops.leases.revoke")}
                </ButtonV2>
              </SettingsRowV2>
            )}
          </For>
        </Show>
      </SettingsListV2>
    </div>
  )
}
