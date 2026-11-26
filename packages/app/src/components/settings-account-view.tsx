import { Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { useEntitlement } from "@/context/entitlement"
import { CostDashboard } from "./cost-dashboard"
import { SettingsRuns } from "./settings-runs"

// The Account tab: identity and the account's own lists.
//
// Informational and ungated like SettingsUsage: nothing here refuses anything.
// Purchase actions and allowance bars were removed with billing - every feature
// is entitled, so the tab keeps the account identity, the scheduled runs, and
// the cost dashboard, and nothing else.
export const SettingsAccount = () => {
  const language = useLanguage()
  const entitlement = useEntitlement()

  // The keys this surface needs beyond what SettingsUsage pinned. `t` resolves
  // to undefined for a missing key rather than the key, so unfinished copy
  // falls back instead of rendering raw identifiers.
  const t = (key: string, params?: Record<string, string>) =>
    language.t(key as Parameters<typeof language.t>[0], params) as string | undefined

  const account = () => entitlement.account()

  return (
    <>
      <div class="settings-v2-tab-header">
        <div class="flex items-start justify-between gap-4">
          <div class="flex flex-col gap-1">
            <h2 class="settings-v2-tab-title">{t("desktop.menu.account")}</h2>
          </div>
        </div>
        <Show when={account()?.profile?.login}>
          {(login) => <p class="text-[12px] font-[440] text-v2-text-text-muted">{login()}</p>}
        </Show>
      </div>
      <div class="settings-v2-tab-body">
        <SettingsRuns />
        <CostDashboard />
      </div>
    </>
  )
}
