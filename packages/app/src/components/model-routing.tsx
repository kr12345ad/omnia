import { For, createMemo, type Component } from "solid-js"
import { SelectV2 } from "@opencode-ai/ui/v2/select-v2"
import { Switch } from "@opencode-ai/ui/v2/switch-v2"
import { useLanguage } from "@/context/language"
import { useModels } from "@/context/models"
import { useSettings } from "@/context/settings"
import {
  modelKey,
  pickModelForTask,
  type AvailableModel,
  type ModelRef,
  type ModelRoutingTask,
} from "@/utils/model-routing"
import { isLocalProvider } from "./ops-settings"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"
import "./settings-v2/settings-v2.css"

type ModelOption = {
  value: string
  label: string
  providerName: string
  model?: ModelRef
}

const tasks: ModelRoutingTask[] = ["title", "summary", "code", "agent", "chat"]

export const ModelRouting: Component = () => {
  const language = useLanguage()
  const models = useModels()
  const settings = useSettings()

  const taskKeys: Record<ModelRoutingTask, Parameters<typeof language.t>[0]> = {
    title: "settings.models.routing.preview.titleTask",
    summary: "settings.models.routing.preview.summaryTask",
    code: "settings.models.routing.preview.codeTask",
    agent: "settings.models.routing.preview.agentTask",
    chat: "settings.models.routing.preview.chatTask",
  }

  const visible = createMemo(() =>
    models.list().filter((item) => models.visible({ providerID: item.provider.id, modelID: item.id })),
  )

  const available = createMemo<AvailableModel[]>(() =>
    visible().map((item) => ({
      providerID: item.provider.id,
      modelID: item.id,
      local: isLocalProvider(item.provider),
    })),
  )

  const options = createMemo<ModelOption[]>(() =>
    visible()
      .map((item) => ({
        value: modelKey({ providerID: item.provider.id, modelID: item.id }),
        label: `${item.provider.name} · ${item.name}`,
        providerName: item.provider.name,
        model: { providerID: item.provider.id, modelID: item.id },
      }))
      .sort((a, b) => a.providerName.localeCompare(b.providerName) || a.label.localeCompare(b.label)),
  )

  const autoLabel = () => language.t("settings.models.routing.auto")
  const automaticLabel = () => language.t("settings.models.routing.automatic")

  const withAuto = (label: string): ModelOption[] => [
    { value: "", label, providerName: "" },
    ...options(),
  ]

  const withMissing = (value: ModelRef | undefined, label: string) => {
    const list = withAuto(label)
    if (!value) return list
    const key = modelKey(value)
    if (list.some((option) => option.value === key)) return list
    return [
      ...list,
      {
        value: key,
        label: language.t("settings.models.routing.unavailable", { model: key }),
        providerName: "",
        model: value,
      },
    ]
  }

  const current = (value: ModelRef | undefined, label: string) => {
    const key = value ? modelKey(value) : ""
    return withMissing(value, label).find((option) => option.value === key) ?? withAuto(label)[0]
  }

  const modelLabel = (value: ModelRef) => {
    const key = modelKey(value)
    return options().find((option) => option.value === key)?.label ?? key
  }

  const previewLabel = (task: ModelRoutingTask) => {
    const result = pickModelForTask({ task, routing: settings.modelRouting.get(), available: available() })
    if (result.model) return modelLabel(result.model)
    if (result.reason === "local-only") return language.t("settings.models.routing.preview.localOnly")
    return language.t("settings.models.routing.preview.none")
  }

  return (
    <div class="settings-v2-section" data-component="model-routing">
      <div class="flex flex-col gap-1">
        <h3 class="settings-v2-section-title">{language.t("settings.models.routing.title")}</h3>
        <p class="text-[13px] font-[440] text-v2-text-text-muted">
          {language.t("settings.models.routing.description")}
        </p>
      </div>

      <SettingsListV2>
        <SettingsRowV2
          title={language.t("settings.models.routing.applyToSends.title")}
          description={language.t("settings.models.routing.applyToSends.description")}
        >
          <div data-action="settings-model-routing-apply-to-sends">
            <Switch
              checked={settings.modelRouting.applyToSends()}
              onChange={(checked) => settings.modelRouting.setApplyToSends(checked)}
            />
          </div>
        </SettingsRowV2>
        <SettingsRowV2
          title={language.t("settings.models.routing.default.title")}
          description={language.t("settings.models.routing.default.description")}
        >
          <SelectV2
            appearance="inline"
            class="max-w-[260px]"
            data-action="settings-model-routing-default"
            options={withMissing(settings.modelRouting.default(), automaticLabel())}
            current={current(settings.modelRouting.default(), automaticLabel())}
            placement="bottom-end"
            gutter={6}
            groupBy={(option) => option.providerName}
            value={(option) => option.value}
            label={(option) => option.label}
            valueClass="truncate"
            onSelect={(option) => settings.modelRouting.setDefault(option?.value ? option.model : undefined)}
          />
        </SettingsRowV2>
        <SettingsRowV2
          title={language.t("settings.models.routing.fast.title")}
          description={language.t("settings.models.routing.fast.description")}
        >
          <SelectV2
            appearance="inline"
            class="max-w-[260px]"
            data-action="settings-model-routing-fast"
            options={withMissing(settings.modelRouting.fast(), autoLabel())}
            current={current(settings.modelRouting.fast(), autoLabel())}
            placement="bottom-end"
            gutter={6}
            groupBy={(option) => option.providerName}
            value={(option) => option.value}
            label={(option) => option.label}
            valueClass="truncate"
            onSelect={(option) => settings.modelRouting.setFast(option?.value ? option.model : undefined)}
          />
        </SettingsRowV2>
        <SettingsRowV2
          title={language.t("settings.models.routing.strong.title")}
          description={language.t("settings.models.routing.strong.description")}
        >
          <SelectV2
            appearance="inline"
            class="max-w-[260px]"
            data-action="settings-model-routing-strong"
            options={withMissing(settings.modelRouting.strong(), autoLabel())}
            current={current(settings.modelRouting.strong(), autoLabel())}
            placement="bottom-end"
            gutter={6}
            groupBy={(option) => option.providerName}
            value={(option) => option.value}
            label={(option) => option.label}
            valueClass="truncate"
            onSelect={(option) => settings.modelRouting.setStrong(option?.value ? option.model : undefined)}
          />
        </SettingsRowV2>
        <SettingsRowV2
          title={language.t("settings.models.routing.localOnly.title")}
          description={language.t("settings.models.routing.localOnly.description")}
        >
          <div data-action="settings-model-routing-local-only">
            <Switch
              checked={settings.modelRouting.localOnlyUtility()}
              onChange={(checked) => settings.modelRouting.setLocalOnlyUtility(checked)}
            />
          </div>
        </SettingsRowV2>
      </SettingsListV2>

      <div class="flex flex-col gap-2">
        <div class="flex flex-col gap-1">
          <h4 class="text-[13px] font-[530] text-v2-text-text-base">
            {language.t("settings.models.routing.preview.title")}
          </h4>
          <p class="text-[11px] font-[440] text-v2-text-text-muted">
            {language.t("settings.models.routing.preview.description")}
          </p>
        </div>
        <div
          class="flex flex-col rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-4"
          data-component="model-routing-preview"
        >
          <For each={tasks}>
            {(task) => (
              <div class="flex items-center justify-between gap-4 border-b border-v2-border-border-muted py-2 last:border-none">
                <span class="text-[13px] font-[440] text-v2-text-text-muted">{language.t(taskKeys[task])}</span>
                <span class="min-w-0 flex-1 truncate text-end text-[13px] font-[440] text-v2-text-text-base">
                  {previewLabel(task)}
                </span>
              </div>
            )}
          </For>
        </div>
      </div>
    </div>
  )
}
