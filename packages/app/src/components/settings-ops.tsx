import { For, Show, createMemo, createSignal } from "solid-js"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { Switch } from "@opencode-ai/ui/v2/switch-v2"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { useLanguage } from "@/context/language"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"
import { useOpsSettings } from "./ops-settings"
import { SettingsLeases } from "./settings-leases"
import { SettingsWatches } from "./settings-watches"
import "./session-ops.css"

const PRESETS = [1, 5, 10, 25]

export function SettingsOpsSection() {
  const language = useLanguage()
  const ops = useOpsSettings()
  const [budgetText, setBudgetText] = createSignal(ops.state.defaultBudgetUsd?.toString() ?? "")
  const budget = () => ops.state.defaultBudgetUsd
  const usd = createMemo(
    () =>
      new Intl.NumberFormat(language.intl(), {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 2,
      }),
  )

  const commitBudget = () => {
    const value = budgetText().trim()
    ops.setDefaultBudget(value === "" ? null : Number(value))
    setBudgetText(ops.state.defaultBudgetUsd?.toString() ?? "")
  }

  const apply = (next: number | null) => {
    ops.setDefaultBudget(next)
    setBudgetText(ops.state.defaultBudgetUsd?.toString() ?? "")
  }

  return (
    <>
      <div class="settings-v2-section">
        <h3 class="settings-v2-section-title">{language.t("ops.settings.section.title")}</h3>
        <SettingsListV2>
          <SettingsRowV2
            title={language.t("ops.settings.localOnly.title")}
            description={language.t("ops.settings.localOnly.description")}
          >
            <div data-action="settings-local-only">
              <Switch checked={ops.state.localOnly} onChange={(checked) => ops.setLocalOnly(checked)} />
            </div>
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("ops.settings.autoRecipes.title")}
            description={language.t("ops.settings.autoRecipes.description")}
          >
            <div data-action="settings-auto-recipes">
              <Switch checked={ops.state.autoRecipes} onChange={(checked) => ops.setAutoRecipes(checked)} />
            </div>
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("ops.settings.budget.title")}
            description={language.t("ops.settings.budget.description")}
          >
            <div class="settings-budget" data-status={budget() === null ? "untracked" : "ok"}>
              <div class="settings-budget-summary">
                <div class="settings-budget-summary-copy">
                  <span class="settings-budget-summary-value" data-empty={budget() === null ? "" : undefined}>
                    {budget() === null ? language.t("ops.settings.budget.placeholder") : usd().format(budget() ?? 0)}
                  </span>
                </div>
                <Show when={budget() !== null}>
                  <span class="settings-budget-badge">
                    <span class="settings-budget-badge-dot" aria-hidden="true" />
                    {language.t("common.default")}
                  </span>
                </Show>
              </div>

              <div class="settings-budget-presets" role="group" aria-label={language.t("ops.settings.budget.set")}>
                <For each={PRESETS}>
                  {(amount) => (
                    <button
                      type="button"
                      class="session-budget-preset"
                      aria-pressed={budget() === amount}
                      onClick={() => apply(amount)}
                    >
                      <Show when={budget() === amount}>
                        <IconV2 name="check" size="small" class="session-budget-preset-check" />
                      </Show>
                      {usd().format(amount)}
                    </button>
                  )}
                </For>
              </div>

              <form
                class="session-budget-custom"
                onSubmit={(event) => {
                  event.preventDefault()
                  commitBudget()
                }}
              >
                <label class="session-budget-custom-field">
                  <span class="session-budget-custom-label">{language.t("ops.settings.budget.custom")}</span>
                  <TextInputV2
                    data-action="settings-default-budget"
                    class="session-budget-input"
                    type="number"
                    appearance="base"
                    min="0"
                    step="0.01"
                    value={budgetText()}
                    onInput={(event) => setBudgetText(event.currentTarget.value)}
                    onBlur={commitBudget}
                    placeholder={language.t("ops.settings.budget.placeholder")}
                    aria-label={language.t("ops.settings.budget.title")}
                    leadingIcon={
                      <span class="session-budget-currency" aria-hidden="true">
                        $
                      </span>
                    }
                    numeric
                  />
                </label>
                <ButtonV2 type="submit" variant="contrast" size="normal" class="session-budget-save">
                  {language.t("ops.settings.budget.set")}
                </ButtonV2>
              </form>

              <Show when={budget() !== null}>
                <div class="session-budget-remove-row">
                  <ButtonV2 variant="ghost" size="small" class="session-budget-remove" onClick={() => apply(null)}>
                    <IconV2 name="outline-reset" size="small" class="shrink-0" />
                    {language.t("common.reset")}
                  </ButtonV2>
                </div>
              </Show>
            </div>
          </SettingsRowV2>
        </SettingsListV2>
      </div>
      <SettingsLeases />
      <SettingsWatches />
    </>
  )
}
