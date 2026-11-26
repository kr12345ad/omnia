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
  const details = createMemo(() => {
    const auto = local.model.isAuto?.() === true
    const current = local.model.current()
    return [
      language.t("ops.settings.recovery.details.session", { id: params.id ?? language.t("common.unknown") }),
      language.t("ops.settings.recovery.details.message", { id: props.userMessageID }),
      language.t("ops.settings.recovery.details.attempt", {
        attempt: String(props.status.type === "retry" ? props.status.attempt : language.t("common.unknown")),
      }),
      language.t("ops.settings.recovery.details.model", {
        provider: auto ? language.t("model.auto.name") : (current?.provider.name ?? language.t("common.unknown")),
        model: auto ? "auto" : (current?.name ?? language.t("common.unknown")),
      }),
      "",
      props.status.type === "retry" ? props.status.message : "",
    ].join("\n")
  })
  const recovery = useTurnRecovery({ userMessageID: () => props.userMessageID, details })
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
              <ButtonV2 {...triggerProps} size="small" variant="outline">
                {language.t("ops.settings.recovery.switchModel")}
              </ButtonV2>
            )}
            onSelect={(model) => void recovery.retry(model)}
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
