import { Show, createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { Icon } from "@opencode-ai/ui/v2/icon"
import { useLanguage } from "@/context/language"
import { showToast } from "@/utils/toast"
import { useOpsSettings } from "./ops-settings"
import { useRecipes } from "./recipes"
import { useSessionRecipes } from "./session-recipes"
import { useSettingsDialog } from "./settings-dialog"

// The composer only carries the state that changes what a send will do. Budget
// lives in the titlebar where it is always visible without adding text above
// the prompt. The recipe chip is inside the input footer so the working style
// in effect is visible exactly where the next message is written.
export function ComposerOpsIndicator() {
  const params = useParams<{ id?: string }>()
  const language = useLanguage()
  const ops = useOpsSettings()
  const recipes = useRecipes()
  const sessionRecipes = useSessionRecipes()
  const openRecipes = useSettingsDialog("recipes")
  const recipe = createMemo(() => sessionRecipes.binding(params.id))
  // A recipe can only be loaded into a real session; a draft has nowhere to
  // attach its system prompt yet, so the picker stays out of the draft footer.
  const hasRecipes = createMemo(() => !!params.id && recipes.list().length > 0)

  const clear = (name: string) => {
    const id = params.id
    if (!id) return
    sessionRecipes.clear(id)
    showToast({ title: language.t("ops.recipes.cleared", { name }) })
  }

  return (
    <Show when={ops.state.localOnly || recipe() || hasRecipes()}>
      <div data-slot="composer-ops-indicator" class="flex min-w-0 items-center gap-2">
        <Show when={ops.state.localOnly}>
          <span
            data-slot="composer-local-only"
            class="inline-flex items-center gap-1 rounded-full bg-v2-background-bg-layer-01 px-2 py-0.5 text-[11px] font-[530] text-v2-text-text-base"
            title={language.t("ops.settings.localOnly.indicatorHint")}
          >
            <span class="size-1.5 rounded-full bg-v2-state-fg-success" />
            {language.t("ops.settings.localOnly.indicator")}
          </span>
        </Show>
        <Show
          when={recipe()}
          fallback={
            <Show when={hasRecipes()}>
              <button
                type="button"
                data-slot="composer-recipe-add"
                class="inline-flex min-w-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-[530] text-v2-text-text-muted outline-none transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover"
                title={language.t("ops.recipes.composer.addHint")}
                onClick={openRecipes}
              >
                <Icon name="fork-knife" size="small" class="shrink-0 text-v2-icon-icon-muted" />
                <span class="truncate">{language.t("ops.recipes.composer.add")}</span>
              </button>
            </Show>
          }
        >
          {(value) => (
            <span
              data-slot="composer-recipe"
              class="inline-flex min-w-0 items-center gap-1 rounded-full bg-v2-background-bg-layer-01 px-2 py-0.5 text-[11px] font-[530] text-v2-text-text-base"
            >
              <button
                type="button"
                class="inline-flex min-w-0 items-center gap-1 rounded-full outline-none transition-colors hover:text-v2-text-text-base focus-visible:ring-1 focus-visible:ring-v2-border-border-strong"
                title={language.t("ops.recipes.indicatorHint", { name: value().name })}
                onClick={openRecipes}
              >
                <Icon name="fork-knife" size="small" class="shrink-0 text-v2-icon-icon-muted" />
                <span class="min-w-0 truncate">{value().name}</span>
              </button>
              <button
                type="button"
                data-slot="composer-recipe-remove"
                class="flex size-4 shrink-0 items-center justify-center rounded-full text-v2-icon-icon-muted outline-none transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-icon-icon-base focus-visible:bg-v2-overlay-simple-overlay-hover"
                aria-label={language.t("ops.recipes.removeFromSession")}
                title={language.t("ops.recipes.composer.turnOff")}
                onClick={() => clear(value().name)}
              >
                <Icon name="xmark-small" size="small" />
              </button>
            </span>
          )}
        </Show>
      </div>
    </Show>
  )
}
