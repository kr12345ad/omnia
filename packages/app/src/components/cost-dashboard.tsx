import { For, Show, createMemo, type Component } from "solid-js"
import { useLanguage } from "@/context/language"
import { useModels } from "@/context/models"
import { useServerSync } from "@/context/server-sync"
import { summarizeUsageFromMessages, type UsageBucket, type UsageSummary } from "@/utils/cost-dashboard"
import { modelKey, type ModelRef } from "@/utils/model-routing"
import { isLocalProvider } from "./ops-settings"
import "./settings-v2/settings-v2.css"

export const CostDashboard: Component = () => {
  const language = useLanguage()
  const models = useModels()
  const sync = useServerSync()

  const catalog = createMemo(
    () =>
      new Map(
        models.list().map((item) => {
          const key = modelKey({ providerID: item.provider.id, modelID: item.id })
          return [key, { label: `${item.provider.name} · ${item.name}`, local: isLocalProvider(item.provider) }] as const
        }),
      ),
  )

  const summary = createMemo<UsageSummary>(() =>
    summarizeUsageFromMessages({
      messages: sync().session.data.message,
      sessions: Object.values(sync().session.data.info).flatMap((session) =>
        session ? [{ id: session.id, title: session.title }] : [],
      ),
      isLocal: (model) => catalog().get(modelKey(model))?.local === true,
      now: Date.now(),
    }),
  )

  const usd = createMemo(
    () =>
      new Intl.NumberFormat(language.intl(), {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      }),
  )
  const count = createMemo(
    () => new Intl.NumberFormat(language.intl(), { notation: "compact", maximumFractionDigits: 1 }),
  )
  const percent = createMemo(
    () => new Intl.NumberFormat(language.intl(), { style: "percent", maximumFractionDigits: 0 }),
  )
  const dayFormat = createMemo(
    () => new Intl.DateTimeFormat(language.intl(), { month: "short", day: "numeric" }),
  )
  const dayLabel = (day: number) => dayFormat().format(new Date(day))

  const modelLabel = (model: ModelRef) => catalog().get(modelKey(model))?.label ?? modelKey(model)
  const meta = (bucket: UsageBucket) =>
    language.t("settings.usage.cost.meta", {
      tokens: count().format(bucket.tokens),
      turns: String(bucket.turns),
    })
  const tokensValue = (tokens: number) =>
    language.t("settings.usage.cost.tokensValue", { tokens: count().format(tokens) })

  const stats = createMemo(() => [
    { label: language.t("settings.usage.cost.today"), bucket: summary().today },
    { label: language.t("settings.usage.cost.week"), bucket: summary().week },
    { label: language.t("settings.usage.cost.month"), bucket: summary().month },
  ])

  return (
    <div class="settings-v2-section" data-component="cost-dashboard">
      <div class="flex flex-col gap-1">
        <h3 class="settings-v2-section-title">{language.t("settings.usage.cost.title")}</h3>
        <p class="text-[13px] font-[440] text-v2-text-text-muted">
          {language.t("settings.usage.cost.description")}
        </p>
      </div>

      <Show
        when={summary().hasData}
        fallback={
          <div class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-4 py-6 text-[13px] font-[440] text-v2-text-text-muted">
            {language.t("settings.usage.cost.empty")}
          </div>
        }
      >
        <div class="flex flex-col gap-4">
          <div class="grid gap-2 sm:grid-cols-3">
            <For each={stats()}>
              {(stat) => (
                <div class="flex flex-col gap-1 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                  <span class="text-[11px] font-[440] text-v2-text-text-muted">{stat.label}</span>
                  <span class="tabular-nums text-[18px] font-[530] leading-6 text-v2-text-text-base">
                    {usd().format(stat.bucket.cost)}
                  </span>
                  <span class="text-[11px] font-[440] text-v2-text-text-muted">{meta(stat.bucket)}</span>
                </div>
              )}
            </For>
          </div>

          <div class="flex flex-col gap-4 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-4">
            <div class="flex flex-wrap items-end justify-between gap-4">
              <div class="flex flex-col gap-1">
                <span class="text-[11px] font-[440] text-v2-text-text-muted">
                  {language.t("settings.usage.cost.all")}
                </span>
                <span class="tabular-nums text-[28px] font-[530] leading-8 text-v2-text-text-base">
                  {usd().format(summary().total.cost)}
                </span>
                <span class="text-[11px] font-[440] text-v2-text-text-muted">{meta(summary().total)}</span>
              </div>
              <div class="flex flex-col items-end gap-1 text-end">
                <span class="text-[11px] font-[440] text-v2-text-text-muted">
                  {language.t("settings.usage.cost.localShare")}
                </span>
                <span class="tabular-nums text-[13px] font-[530] text-v2-text-text-base">
                  {percent().format(summary().local.share)}
                </span>
              </div>
            </div>

            <div class="flex h-2 overflow-hidden rounded-xs bg-v2-background-bg-layer-04" aria-hidden="true">
              <div class="h-full bg-v2-background-bg-accent" style={{ width: `${summary().local.share * 100}%` }} />
              <div class="h-full bg-v2-icon-icon-muted" style={{ width: `${summary().cloud.share * 100}%` }} />
            </div>

            <div class="flex flex-wrap justify-between gap-x-6 gap-y-1 text-[11px] font-[440] text-v2-text-text-muted">
              <span>
                {language.t("settings.usage.cost.localValue", {
                  cost: usd().format(summary().local.cost),
                  tokens: count().format(summary().local.tokens),
                })}
              </span>
              <span>
                {language.t("settings.usage.cost.cloudValue", {
                  cost: usd().format(summary().cloud.cost),
                  tokens: count().format(summary().cloud.tokens),
                })}
              </span>
            </div>
          </div>

          <div class="grid gap-4 lg:grid-cols-2">
            <div class="flex flex-col gap-3">
              <h4 class="text-[13px] font-[530] text-v2-text-text-base">
                {language.t("settings.usage.cost.models")}
              </h4>              <div class="flex flex-col rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-4">
                <For each={summary().models}>
                  {(item) => (
                    <div class="flex flex-col gap-2 border-b border-v2-border-border-muted py-3 last:border-none">
                      <div class="flex items-start justify-between gap-4">
                        <div class="flex min-w-0 flex-col gap-1">
                          <span class="truncate text-[13px] font-[440] text-v2-text-text-base">
                            {modelLabel(item.model)}
                          </span>
                          <span class="text-[11px] font-[440] text-v2-text-text-muted">
                            {item.local
                              ? language.t("settings.usage.cost.local")
                              : language.t("settings.usage.cost.cloud")}
                          </span>
                        </div>
                        <div class="flex shrink-0 flex-col items-end gap-1 text-end">
                          <span class="tabular-nums text-[13px] font-[530] text-v2-text-text-base">
                            {usd().format(item.cost)}
                          </span>
                          <span class="text-[11px] font-[440] text-v2-text-text-muted">
                            {tokensValue(item.tokens)}
                          </span>
                        </div>
                      </div>
                      <div class="h-1 overflow-hidden rounded-xs bg-v2-background-bg-layer-04" aria-hidden="true">
                        <div class="h-full bg-v2-icon-icon-muted" style={{ width: `${item.share * 100}%` }} />
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </div>

            <div class="flex flex-col gap-3">
              <h4 class="text-[13px] font-[530] text-v2-text-text-base">
                {language.t("settings.usage.cost.sessions")}
              </h4>
              <div class="flex flex-col rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-4">
                <For each={summary().sessions.slice(0, 8)}>
                  {(item) => (
                    <div class="flex flex-col gap-1 border-b border-v2-border-border-muted py-3 last:border-none">
                      <div class="flex items-start justify-between gap-4">
                        <span class="min-w-0 truncate text-[13px] font-[440] text-v2-text-text-base">
                          {item.title}
                        </span>
                        <span class="shrink-0 tabular-nums text-[13px] font-[530] text-v2-text-text-base">
                          {usd().format(item.cost)}
                        </span>
                      </div>
                      <div class="flex items-center justify-between gap-4">
                        <span class="min-w-0 truncate text-[11px] font-[440] text-v2-text-text-muted">
                          {modelLabel(item.model)}
                        </span>
                        <span class="shrink-0 text-[11px] font-[440] text-v2-text-text-muted">
                          {tokensValue(item.tokens)}
                        </span>
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </div>

          <div class="flex flex-col gap-3">
            <h4 class="text-[13px] font-[530] text-v2-text-text-base">
              {language.t("settings.usage.cost.days")}
            </h4>
            <div class="flex flex-col rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-4">
              <For each={summary().days}>
                {(item) => (
                  <div class="flex flex-col gap-2 border-b border-v2-border-border-muted py-3 last:border-none">
                    <div class="flex items-start justify-between gap-4">
                      <div class="flex min-w-0 flex-col gap-1">
                        <span class="truncate text-[13px] font-[440] text-v2-text-text-base">
                          {dayLabel(item.day)}
                        </span>
                        <span class="text-[11px] font-[440] text-v2-text-text-muted">{meta(item)}</span>
                      </div>
                      <div class="flex shrink-0 flex-col items-end gap-1 text-end">
                        <span class="tabular-nums text-[13px] font-[530] text-v2-text-text-base">
                          {usd().format(item.cost)}
                        </span>
                        <span class="text-[11px] font-[440] text-v2-text-text-muted">
                          {tokensValue(item.tokens)}
                        </span>
                      </div>
                    </div>
                    <div class="h-1 overflow-hidden rounded-xs bg-v2-background-bg-layer-04" aria-hidden="true">
                      <div class="h-full bg-v2-icon-icon-muted" style={{ width: `${item.share * 100}%` }} />
                    </div>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>
      </Show>
    </div>
  )
}
