import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { ImportSessionsDialog } from "./import-sessions-dialog"

const bridgeAvailable = () =>
  typeof window.api?.importSourcesDetect === "function" && typeof window.api?.importSessionsRun === "function"

/**
 * Settings entry point for importing previous OpenCode, Codex, Claude and
 * ChatGPT sessions. The scan itself is system-wide and can be slow, so it runs
 * only after the user opens the picker.
 */
export const SettingsSessions = () => {
  const language = useLanguage()
  const dialog = useDialog()

  const open = () => {
    if (!bridgeAvailable()) return
    void dialog.push(() => <ImportSessionsDialog />)
  }

  return (
    <>
      <div class="settings-v2-tab-header">
        <div class="flex items-start justify-between gap-4">
          <div class="flex flex-col gap-1">
            <h2 class="settings-v2-tab-title">{language.t("settings.sessions.title")}</h2>
            <p class="text-[13px] font-[440] text-v2-text-text-muted">{language.t("ops.import.dialog.hint")}</p>
          </div>
          <Button variant="secondary" size="small" onClick={open} disabled={!bridgeAvailable()}>
            {language.t("ops.import.dialog.scan")}
          </Button>
        </div>
      </div>
      <div class="settings-v2-tab-body">
        <Show when={!bridgeAvailable()}>
          <div class="text-[13px] font-[440] text-v2-text-text-muted">
            {language.t("settings.sessions.unavailable")}
          </div>
        </Show>

        <Show when={bridgeAvailable()}>
          <div class="flex max-w-2xl flex-col gap-3">
            <div class="flex flex-wrap items-center gap-2">
              <Button size="small" variant="secondary" onClick={open}>
                {language.t("ops.import.dialog.scan")}
              </Button>
              <span class="text-[11px] font-[440] text-v2-text-text-muted">
                {language.t("ops.import.dialog.scanNote")}
              </span>
            </div>
          </div>
        </Show>
      </div>
    </>
  )
}
