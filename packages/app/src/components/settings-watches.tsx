import { For, Show, createResource, createSignal } from "solid-js"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { SelectV2 } from "@opencode-ai/ui/v2/select-v2"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { useLanguage } from "@/context/language"
import { useOpsClient } from "@/context/ops"
import { showToast } from "@/utils/toast"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"
import type { OpsWatchKind } from "@/utils/ops-client"

const KINDS = [
  { id: "file" as const, label: "File" },
  { id: "url" as const, label: "URL" },
  { id: "interval" as const, label: "Interval" },
]

export function SettingsWatches() {
  const language = useLanguage()
  const client = useOpsClient()
  const [refresh, setRefresh] = createSignal(0)
  const [kind, setKind] = createSignal<OpsWatchKind>("file")
  const [target, setTarget] = createSignal("")
  const [label, setLabel] = createSignal("")
  const [interval, setInterval] = createSignal("300")
  const [busy, setBusy] = createSignal(false)
  const [watches] = createResource(
    () => [client(), refresh()] as const,
    async ([ops]) => {
      if (!ops) return []
      try {
        return (await ops.watches.list()).watches
      } catch (error) {
        // Watch tasks are an optional control-plane feature. A server that
        // predates /v1/ops/watches must not take the whole settings page (and
        // the renderer error boundary) down with it.
        showToast({
          variant: "error",
          title: language.t("ops.watches.error"),
          description: error instanceof Error ? error.message : String(error),
        })
        return []
      }
    },
  )

  const create = async () => {
    const ops = client()
    if (!ops) return
    if (kind() !== "interval" && target().trim().length === 0) return
    setBusy(true)
    try {
      await ops.watches.create({
        kind: kind(),
        ...(target().trim() ? { target: target().trim() } : {}),
        ...(label().trim() ? { label: label().trim() } : {}),
        intervalSeconds: Math.max(15, Number(interval()) || 300),
        createdBy: "desktop",
      })
      setTarget("")
      setLabel("")
      setRefresh((value) => value + 1)
    } catch (error) {
      showToast({ variant: "error", title: language.t("ops.watches.error"), description: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    const ops = client()
    if (!ops) return
    setBusy(true)
    try {
      await ops.watches.remove(id)
      setRefresh((value) => value + 1)
    } catch (error) {
      showToast({ variant: "error", title: language.t("ops.watches.error"), description: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("ops.watches.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          layout="stacked"
          title={language.t("ops.watches.create.title")}
          description={language.t("ops.watches.create.description")}
        >
          <div class="flex w-full flex-col gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <SelectV2
                options={KINDS}
                current={KINDS.find((option) => option.id === kind()) ?? KINDS[0]}
                value={(option) => option.id}
                label={(option) => option.label}
                onSelect={(option) => option && setKind(option.id)}
              />
              <div class="min-w-[180px] flex-1">
                <TextInputV2
                  appearance="base"
                  value={target()}
                  placeholder={language.t(
                    kind() === "file"
                      ? "ops.watches.create.filePlaceholder"
                      : kind() === "url"
                        ? "ops.watches.create.urlPlaceholder"
                        : "ops.watches.create.intervalPlaceholder",
                  )}
                  onInput={(event) => setTarget(event.currentTarget.value)}
                />
              </div>
              <div class="w-[110px]">
                <TextInputV2
                  appearance="base"
                  type="number"
                  min="15"
                  value={interval()}
                  onInput={(event) => setInterval(event.currentTarget.value)}
                />
              </div>
              <ButtonV2 variant="neutral" size="normal" disabled={busy()} onClick={() => void create()}>
                {language.t("ops.watches.create.action")}
              </ButtonV2>
            </div>
            <TextInputV2
              appearance="base"
              value={label()}
              placeholder={language.t("ops.watches.create.labelPlaceholder")}
              onInput={(event) => setLabel(event.currentTarget.value)}
            />
          </div>
        </SettingsRowV2>

        <Show when={(watches() ?? []).length > 0} fallback={<SettingsRowV2 title={language.t("ops.watches.empty")} description={language.t("ops.watches.emptyDescription")}><span /></SettingsRowV2>}>
          <For each={watches()}>
            {(watch) => (
              <SettingsRowV2
                title={watch.label ?? watch.target}
                description={`${watch.kind} · ${language.t("ops.watches.every", { seconds: watch.intervalSeconds })}${watch.lastStatus ? ` · ${watch.lastStatus}` : ""}`}
              >
                <ButtonV2 variant="danger" size="small" disabled={busy()} onClick={() => void remove(watch.id)}>
                  {language.t("ops.watches.remove")}
                </ButtonV2>
              </SettingsRowV2>
            )}
          </For>
        </Show>
      </SettingsListV2>
    </div>
  )
}
