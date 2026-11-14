import { createMemo } from "solid-js"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { SessionRetry } from "@opencode-ai/session-ui/session-retry"
import { useLanguage } from "@/context/language"
import { useLocal } from "@/context/local"
import { useParams } from "@solidjs/router"
import { ModelSelectorPopoverV2 } from "./dialog-select-model"
import { useTurnRecovery } from "./session-turn-recovery"

export function SessionRetryRow(props: { status: SessionStatus; show?: boolean; userMessageID: string }) {
  const language = useLanguage()
  const local = useLocal()
  const params = useParams()
  const details = createMemo(() =>
    [
      language.t("ops.settings.recovery.details.session", { id: params.id ?? language.t("common.unknown") }),
      language.t("ops.settings.recovery.details.message", { id: props.userMessageID }),
      language.t("ops.settings.recovery.details.attempt", {
        attempt: String(props.status.type === "retry" ? props.status.attempt : language.t("common.unknown")),
      }),
      language.t("ops.settings.recovery.details.model", {
        provider: local.model.current()?.provider.name ?? language.t("common.unknown"),
        model: local.model.current()?.name ?? language.t("common.unknown"),
      }),
      "",
      props.status.type === "retry" ? props.status.message : "",
    ].join("\n"),
  )
  const recovery = useTurnRecovery({ userMessageID: () => props.userMessageID, details })
  const modelKey = () => {
    const model = local.model.current()
    return model ? { providerID: model.provider.id, modelID: model.id } : undefined
  }
  let beforeSwitch: { providerID: string; modelID: string } | undefined

  return (
    <SessionRetry
      status={props.status}
      show={props.show}
      actions={
        <div data-slot="session-retry-actions" class="flex flex-wrap items-center gap-2">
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
      }
    />
  )
}
