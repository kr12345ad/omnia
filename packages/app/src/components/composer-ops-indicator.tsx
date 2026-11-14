import { Show, createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { Icon } from "@opencode-ai/ui/v2/icon"
import { useLanguage } from "@/context/language"
import { useOpsSettings } from "./ops-settings"
import { useSessionRecipes } from "./session-recipes"

// The composer only carries the state that changes what a send will do. Budget
// lives in the titlebar where it is always visible without adding text above
// the prompt.
export function ComposerOpsIndicator() {
  const params = useParams<{ id?: string }>()
  const language = useLanguage()
  const ops = useOpsSettings()
  const sessionRecipes = useSessionRecipes()
  const recipe = createMemo(() => sessionRecipes.binding(params.id))

  return (
    <Show when={ops.state.localOnly || recipe()}>
      <div data-slot="composer-ops-indicator" class="flex min-w-0 items-center gap-2 px-1">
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
        <Show when={recipe()}>
          {(value) => (
            <span
              data-slot="composer-recipe"
              class="inline-flex min-w-0 items-center gap-1 rounded-full bg-v2-background-bg-layer-01 px-2 py-0.5 text-[11px] font-[530] text-v2-text-text-base"
              title={language.t("ops.recipes.indicatorHint", { name: value().name })}
            >
              <Icon name="fork-knife" size="small" class="shrink-0 text-v2-icon-icon-muted" />
              <span class="truncate">{value().name}</span>
            </span>
          )}
        </Show>
      </div>
    </Show>
  )
}
