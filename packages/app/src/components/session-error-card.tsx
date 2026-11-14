import { createMemo } from "solid-js"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { useLanguage } from "@/context/language"
import { useLocal } from "@/context/local"
import { useSessionKey } from "@/pages/session/session-layout"
import { ModelSelectorPopoverV2 } from "./dialog-select-model"
import { useTurnRecovery } from "./session-turn-recovery"

// Failed-turn recovery used by both the timeline error row and the retry card.
// Retry restages the failed user message without touching the composer draft.
export function SessionErrorCard(props: { error: string; userMessageID: string }) {
  const language = useLanguage()
  const local = useLocal()
  const { params } = useSessionKey()
  const details = createMemo(() =>
    [
      language.t("ops.settings.recovery.details.session", { id: params.id ?? language.t("common.unknown") }),
      language.t("ops.settings.recovery.details.message", { id: props.userMessageID }),
      language.t("ops.settings.recovery.details.model", {
        provider: local.model.current()?.provider.name ?? language.t("common.unknown"),
        model: local.model.current()?.name ?? language.t("common.unknown"),
      }),
      "",
      props.error,
    ].join("\n"),
  )
  const recovery = useTurnRecovery({ userMessageID: () => props.userMessageID, details })
  let beforeSwitch: { providerID: string; modelID: string } | undefined

  const modelKey = () => {
    const model = local.model.current()
    return model ? { providerID: model.provider.id, modelID: model.id } : undefined
  }

  return (
    <div data-slot="session-error-card" class="flex flex-col gap-3 rounded-md border border-v2-border-border-muted p-3">
      <div class="flex flex-col gap-1">
        <span class="text-[13px] font-[600] text-v2-state-fg-danger">{language.t("ops.settings.recovery.title")}</span>
        <span class="max-h-48 overflow-y-auto whitespace-pre-wrap text-[12px] font-[440] text-v2-text-text-base">
          {props.error}
        </span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <ButtonV2 size="small" variant="neutral" onClick={() => void recovery.retry()}>
          {language.t("ops.settings.recovery.retry")}
        </ButtonV2>
        <ModelSelectorPopoverV2
          model={local.model}
          trigger={(triggerProps) => (
            <ButtonV2
              {...triggerProps}
              size="small"
              variant="outline"
              onClick={(event: MouseEvent) => {
                beforeSwitch = modelKey()
                triggerProps.onClick?.(event)
              }}
            >
              {language.t("ops.settings.recovery.switchModel")}
            </ButtonV2>
          )}
          onClose={() => {
            const after = modelKey()
            if (!after) return
            if (beforeSwitch?.providerID === after.providerID && beforeSwitch.modelID === after.modelID) return
            void recovery.retry(after)
          }}
        />
        <ButtonV2 size="small" variant="ghost-muted" onClick={() => void recovery.copy()}>
          {language.t("ops.settings.recovery.copy")}
        </ButtonV2>
        <ButtonV2 size="small" variant="ghost-muted" onClick={() => void recovery.openLogs()}>
          {language.t("ops.settings.recovery.logs")}
        </ButtonV2>
      </div>
    </div>
  )
}
