import { For, Show, createEffect, createMemo, createSignal } from "solid-js"
import { useParams } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { DialogBody, DialogHeader, DialogTitleGroup, DialogV2 } from "@opencode-ai/ui/v2/dialog-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { useLanguage } from "@/context/language"
import { useSync } from "@/context/sync"
import { budgetStatus, useOpsSettings } from "./ops-settings"
import "./session-ops.css"
import "./session-budget.css"

const PRESETS = [1, 5, 10, 25]

export function SessionBudgetChip() {
  const params = useParams<{ id?: string }>()
  const sync = useSync()
  const language = useLanguage()
  const ops = useOpsSettings()
  const dialog = useDialog()

  const sessionID = createMemo(() => (params.id ? params.id : undefined))
  const cost = createMemo(() => {
    const id = sessionID()
    if (!id) return 0
    return (sync().session?.get?.(id) ?? sync().data.session?.find((item) => item.id === id))?.cost ?? 0
  })
  const budget = createMemo(() => ops.budgetFor(sessionID()))
  const status = createMemo(() => budgetStatus(cost(), budget()))
  const percent = createMemo(() => {
    const limit = budget()
    if (limit === null || limit <= 0) return 0
    return Math.min(100, Math.max(0, (cost() / limit) * 100))
  })
  const label = createMemo(() =>
    budget() === null ? language.t("ops.settings.budget.set") : language.t("ops.settings.budget.edit"),
  )
  const usd = createMemo(
    () =>
      new Intl.NumberFormat(language.intl(), {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 2,
      }),
  )

  const open = () => {
    dialog.show(() => <DialogSessionBudget sessionID={sessionID()} />)
  }

  return (
    <Show when={sessionID()}>
      <button
        type="button"
        data-slot="session-budget-pill"
        class="session-ops-pill session-ops-budget"
        data-status={status()}
        onClick={open}
        aria-label={label()}
        aria-haspopup="dialog"
        title={label()}
      >
        <IconV2 name="currency-circle-dollar" size="small" class="shrink-0" />
        <span class="session-ops-budget-copy">
          <span class="session-ops-budget-amount">{usd().format(cost())}</span>
          <Show when={budget() !== null}>
            <span class="session-ops-budget-limit">/ {usd().format(budget() ?? 0)}</span>
          </Show>
        </span>
        <span class="session-ops-budget-track" aria-hidden="true">
          <span class="session-ops-budget-fill" style={{ width: `${percent()}%` }} />
        </span>
      </button>
    </Show>
  )
}

function DialogSessionBudget(props: { sessionID?: string }) {
  const language = useLanguage()
  const sync = useSync()
  const ops = useOpsSettings()
  const dialog = useDialog()
  const [value, setValue] = createSignal("")
  const cost = createMemo(() => {
    const id = props.sessionID
    if (!id) return 0
    return (sync().session.get?.(id) ?? sync().data.session?.find((item) => item.id === id))?.cost ?? 0
  })
  const budget = createMemo(() => ops.budgetFor(props.sessionID))
  // The custom field starts from the current cap. Leaving it blank with a
  // “No limit” placeholder while a cap is active reads as if no cap were set.
  createEffect(() => {
    const limit = budget()
    setValue(limit === null ? "" : String(limit))
  })
  const status = createMemo(() => budgetStatus(cost(), budget()))
  const percent = createMemo(() => {
    const limit = budget()
    if (limit === null || limit <= 0) return 0
    return Math.min(100, Math.max(0, (cost() / limit) * 100))
  })
  const remaining = createMemo(() => {
    const limit = budget()
    if (limit === null) return null
    return Math.max(0, limit - cost())
  })
  const usd = createMemo(
    () =>
      new Intl.NumberFormat(language.intl(), {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 2,
      }),
  )
  const usage = createMemo(() =>
    language.t("ops.settings.budget.usage", {
      cost: usd().format(cost()),
      budget: usd().format(budget() ?? 0),
      percent: String(Math.round(percent())),
    }),
  )
  const statusCopy = createMemo(() => {
    const state = status()
    if (state === "blocked") return language.t("ops.settings.budget.blockedTitle")
    if (state === "warning") {
      return language.t("ops.settings.budget.warningTitle", { percent: String(Math.round(percent())) })
    }
    if (state === "untracked") return language.t("ops.settings.budget.placeholder")
    return undefined
  })

  const apply = (next: number | null) => {
    if (props.sessionID) ops.setSessionBudget(props.sessionID, next)
    else ops.setDefaultBudget(next)
    dialog.close()
  }

  const submitCustom = () => {
    const parsed = Number(value())
    apply(Number.isFinite(parsed) && parsed > 0 ? parsed : null)
  }

  return (
    <DialogV2 size="normal" fit class="session-budget-dialog" containerClass="session-budget-dialog-shell">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("ops.settings.budget.edit")}
          description={language.t("ops.settings.budget.session")}
        />
      </DialogHeader>
      <DialogBody class="session-budget-body">
        <section class="session-budget-hero" data-status={status()}>
          <div class="session-budget-hero-head">
            <div class="session-budget-hero-main">
              <span class="session-budget-hero-eyebrow">{language.t("ops.settings.budget.spent")}</span>
              <span class="session-budget-hero-value">{usd().format(cost())}</span>
              <span class="session-budget-hero-caption">
                {budget() === null
                  ? language.t("ops.settings.budget.usageUnset", { cost: usd().format(cost()) })
                  : usage()}
              </span>
            </div>
            <Show when={budget() !== null}>
              <span class="session-budget-hero-badge" data-status={status()}>
                <span class="session-budget-hero-dot" aria-hidden="true" />
                {Math.round(percent())}%
              </span>
            </Show>
          </div>
          <div
            class="session-budget-hero-track"
            data-status={status()}
            role={budget() === null ? undefined : "progressbar"}
            aria-label={budget() === null ? undefined : language.t("ops.settings.budget.session")}
            aria-valuemin={budget() === null ? undefined : 0}
            aria-valuemax={budget() === null ? undefined : (budget() ?? 0)}
            aria-valuenow={budget() === null ? undefined : Math.min(cost(), budget() ?? 0)}
            aria-valuetext={budget() === null ? undefined : usage()}
          >
            <span class="session-budget-hero-fill" style={{ width: `${percent()}%` }} />
            <span class="session-budget-hero-threshold" aria-hidden="true" />
          </div>
          <div class="session-budget-hero-foot">
            <span class="session-budget-hero-state" data-status={status()}>
              {statusCopy()}
            </span>
            <Show when={remaining() !== null}>
              <span class="session-budget-hero-remaining" aria-hidden="true">
                <span class="session-budget-hero-remaining-sign">−</span>
                {usd().format(remaining() ?? 0)}
              </span>
            </Show>
          </div>
        </section>

        <section class="session-budget-section">
          <span class="session-budget-section-title">{language.t("ops.settings.budget.presets")}</span>
          <div class="session-budget-presets" role="group" aria-label={language.t("ops.settings.budget.set")}>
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
        </section>

        <form
          class="session-budget-custom"
          onSubmit={(event) => {
            event.preventDefault()
            submitCustom()
          }}
        >
          <label class="session-budget-custom-field">
            <span class="session-budget-custom-label">{language.t("ops.settings.budget.custom")}</span>
            <TextInputV2
              class="session-budget-input"
              type="number"
              appearance="base"
              min="0"
              step="0.01"
              value={value()}
              onInput={(event) => setValue(event.currentTarget.value)}
              placeholder={language.t("ops.settings.budget.placeholder")}
              aria-label={language.t("ops.settings.budget.session")}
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

        <div class="session-budget-note">
          <IconV2 name="help" size="small" class="session-budget-note-icon shrink-0" />
          <p class="session-budget-note-copy">{language.t("ops.settings.budget.sessionNote")}</p>
        </div>
      </DialogBody>
    </DialogV2>
  )
}
