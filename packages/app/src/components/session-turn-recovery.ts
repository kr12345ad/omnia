import { useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { useLocal } from "@/context/local"
import { usePlatform } from "@/context/platform"
import { useSDK } from "@/context/sdk"
import { useServerSync } from "@/context/server-sync"
import { useSync } from "@/context/sync"
import { sendFollowupDraft } from "@/components/prompt-input/submit"
import { isLocalProvider, sendGate, useOpsSettings } from "@/components/ops-settings"
import { extractPromptFromParts } from "@/utils/prompt"
import { showToast } from "@/utils/toast"

type RetryModel = { providerID: string; modelID: string; variant?: string | null }

// A failed turn is retried by staging a revert at its user message and sending
// that message again. The server cleans up the failed assistant rows when the
// new prompt is admitted. The composer draft and context are never read or
// cleared here, so anything typed after the failure survives.
export function useTurnRecovery(input: { userMessageID: () => string | undefined; details: () => string }) {
  const params = useParams()
  const sdk = useSDK()
  const sync = useSync()
  const serverSync = useServerSync()
  const local = useLocal()
  const language = useLanguage()
  const platform = usePlatform()
  const ops = useOpsSettings()

  const waitIdle = async (sessionID: string) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (!sync().data.session_working(sessionID)) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return !sync().data.session_working(sessionID)
  }

  const retry = async (model?: RetryModel) => {
    const sessionID = params.id
    const userMessageID = input.userMessageID()
    if (!sessionID || !userMessageID) return false
    const userMessage = (sync().data.message[sessionID] ?? []).find((message) => message.id === userMessageID)
    if (!userMessage || userMessage.role !== "user") return false
    const selected = model ?? {
      providerID: userMessage.model.providerID,
      modelID: userMessage.model.modelID,
    }
    const cost = sync().session.get(sessionID)?.cost ?? 0
    const gate = sendGate({
      localOnly: ops.state.localOnly,
      provider: { id: selected.providerID },
      cost,
      budget: ops.budgetFor(sessionID),
    })
    if (gate === "local-only") {
      showToast({
        variant: "error",
        title: language.t("ops.settings.localOnly.blockedTitle"),
        description: language.t("ops.settings.localOnly.blockedDescription", { provider: selected.providerID }),
      })
      return false
    }
    if (gate === "budget") {
      showToast({
        variant: "error",
        title: language.t("ops.settings.budget.blockedTitle"),
        description: language.t("ops.settings.budget.blockedDescription", {
          cost: cost.toFixed(2),
          budget: (ops.budgetFor(sessionID) ?? 0).toFixed(2),
        }),
      })
      return false
    }

    const working = sync().data.session_working(sessionID)
    if (working) {
      await sdk()
        .api.session.interrupt({ sessionID })
        .catch(() => undefined)
      if (!(await waitIdle(sessionID))) {
        showToast({ title: language.t("ops.settings.recovery.busy.title"), description: language.t("ops.settings.recovery.busy.description") })
        return false
      }
    }

    const parts = sync().data.part[userMessageID] ?? []
    const prompt = extractPromptFromParts(parts, {
      directory: sdk().directory,
      attachmentName: language.t("common.attachment"),
    })
    try {
      await sdk().api.session.revert.stage({ sessionID, messageID: userMessageID })
      const sent = await sendFollowupDraft({
        api: sdk().api.session,
        sync: sync(),
        serverSync: serverSync(),
        draft: {
          sessionID,
          sessionDirectory: sdk().directory,
          prompt,
          context: [],
          agent: userMessage.agent || local.agent.current()?.name || "build",
          model: { providerID: selected.providerID, modelID: selected.modelID },
          variant: selected.variant ?? undefined,
        },
        optimisticBusy: true,
      })
      if (!sent) return false
      return true
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("ops.settings.recovery.failed.title"),
        description: error instanceof Error ? error.message : String(error),
      })
      return false
    }
  }

  const copy = async () => {
    const text = input.details()
    try {
      await navigator.clipboard.writeText(text)
      showToast({ title: language.t("ops.settings.recovery.copied.title") })
    } catch {
      showToast({ variant: "error", title: language.t("ops.settings.recovery.copyFailed.title") })
    }
  }

  const openLogs = async () => {
    const exportLogs = platform.exportDebugLogs
    if (!exportLogs) {
      showToast({ title: language.t("ops.settings.recovery.noLogs.title"), description: language.t("ops.settings.recovery.noLogs.description") })
      return
    }
    const path = await exportLogs().catch(() => undefined)
    if (!path) {
      showToast({ variant: "error", title: language.t("ops.settings.recovery.logsFailed.title") })
      return
    }
    showToast({ title: language.t("ops.settings.recovery.logs.title"), description: path })
  }

  return {
    retry,
    copy,
    openLogs,
    currentModel: () => {
      const model = local.model.current()
      if (!model) return
      return {
        providerID: model.provider.id,
        modelID: model.id,
        variant: local.model.variant.current() ?? undefined,
      }
    },
    localOnly: () => ops.state.localOnly && !isLocalProvider({ id: local.model.current()?.provider.id ?? "" }),
  }
}
