import { Component, createEffect, createMemo, createSignal, Show, startTransition } from "solid-js"
import { Dialog } from "@opencode-ai/ui/v2/dialog-v2"
import { TabsV2 } from "@opencode-ai/ui/v2/tabs-v2"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { SettingsGeneralV2 } from "./general"
import { SettingsAccount } from "../settings-account"
import { SettingsKeybinds } from "../settings-keybinds"
import { SettingsProvidersV2 } from "./providers"
import { SettingsModelsV2 } from "./models"
import "./settings-v2.css"
import { SettingsServersV2 } from "./servers"
import { SettingsSuperskills } from "../settings-superskills"
import { SettingsMcpMarketplace } from "../settings-mcp-marketplace"
import { SettingsMemory } from "../settings-memory"
import { SettingsComputers } from "../settings-computers"
import { SettingsChatChannels } from "../settings-chat-channels"
import { SettingsComputerUse } from "../settings-computer-use"
import { SettingsSessions } from "../settings-sessions"
import { SettingsRecipes } from "../settings-recipes"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useLayout } from "@/context/layout"
import { useTabs } from "@/context/tabs"
import { useServerSync } from "@/context/server-sync"
import { useEnterprise } from "@/context/enterprise"

export const DialogSettings: Component<{
  sessionID?: string
  defaultValue?: string
}> = (props) => {
  const language = useLanguage()
  const platform = usePlatform()
  const dialog = useDialog()
  const layout = useLayout()
  const tabs = useTabs()
  const serverSync = useServerSync()
  const [tab, setTab] = createSignal(props.defaultValue ?? "general")
  let root: HTMLDivElement | undefined
  // Each tab shares the same scroll container. Without this reset, opening a
  // short tab after scrolling General leaves its header above the viewport.
  // Scope the reset to this dialog: another layered dialog may own panels too.
  createEffect(() => {
    tab()
    if (typeof requestAnimationFrame !== "function") return
    requestAnimationFrame(() => {
      root?.querySelectorAll<HTMLElement>(".settings-v2-panel").forEach((panel) => {
        panel.scrollTop = 0
        panel.scrollLeft = 0
      })
    })
  })
  // A managed client only offers the surfaces its distribution enables.
  const enterprise = useEnterprise()
  const visible = (value: string) => {
    if (value === "chat-channels") return enterprise.granted("chatChannels")
    if (value === "superskills") return enterprise.feature("superskills")
    if (value === "marketplace") return enterprise.feature("mcpMarketplace")
    if (value === "memory") return enterprise.feature("memory")
    if (value === "computer-use" || value === "computers")
      return enterprise.feature("computerUse") && enterprise.permission("computer") !== "deny"
    return true
  }
  const activeTab = () => (visible(tab()) ? tab() : "general")
  const appName = () =>
    enterprise.branding()?.productName ?? language.t("app.name.desktop")
  const directory = createMemo(() => {
    const route = layout.route()
    if (route.type === "dir-new-sesssion") return route.dir
    if (route.type === "draft") {
      const draft = tabs.store.find((item) => item.type === "draft" && item.draftID === route.draftID)
      return draft?.type === "draft" ? draft.directory : undefined
    }
    if (route.type === "session") return serverSync().session.get(route.sessionId)?.directory
    return undefined
  })

  const showProviders = () => {
    void dialog.show(() => <DialogSettings sessionID={props.sessionID} defaultValue="providers" />)
  }

  return (
    <Dialog size="x-large" variant="settings" class="settings-v2-dialog">
      <TabsV2
        ref={root}
        orientation="vertical"
        variant="settings"
        value={activeTab()}
        onChange={(value) => void startTransition(() => setTab(value))}
        class="settings-v2"
      >
        <TabsV2.List>
          <div class="flex flex-col justify-between h-full w-full">
            <div class="flex flex-col gap-3 w-full">
              <div class="flex flex-col gap-3">
                <div class="flex flex-col gap-1.5">
                  <TabsV2.SectionTitle>{language.t("settings.section.desktop")}</TabsV2.SectionTitle>
                  <div class="flex flex-col gap-1.5 w-full">
                    <TabsV2.Trigger value="general">
                      <Icon name="sliders" />
                      {language.t("settings.tab.general")}
                    </TabsV2.Trigger>
                    <TabsV2.Trigger value="account">
                      <Icon name="shield" />
                      {language.t("desktop.menu.account")}
                    </TabsV2.Trigger>
                    <Show when={visible("chat-channels")}>
                      <TabsV2.Trigger value="chat-channels">
                        <Icon name="comment" />
                        {language.t("settings.chatChannels.title")}
                      </TabsV2.Trigger>
                    </Show>
                    <TabsV2.Trigger value="shortcuts">
                      <Icon name="keyboard" />
                      {language.t("settings.tab.shortcuts")}
                    </TabsV2.Trigger>
                    <TabsV2.Trigger value="sessions">
                      <Icon name="folder" />
                      {language.t("ops.import.tab")}
                    </TabsV2.Trigger>
                    <TabsV2.Trigger value="recipes">
                      <Icon name="fork-knife" />
                      {language.t("ops.recipes.title")}
                    </TabsV2.Trigger>
                  </div>
                </div>

                <div class="flex flex-col gap-1.5">
                  <TabsV2.SectionTitle>{language.t("settings.section.computer")}</TabsV2.SectionTitle>
                  <div class="flex flex-col gap-1.5 w-full">
                    <Show when={visible("superskills")}>
                      <TabsV2.Trigger value="superskills">
                        <Icon name="mcp" />
                        {language.t("settings.superskills.title")}
                      </TabsV2.Trigger>
                    </Show>
                    <Show when={visible("marketplace")}>
                      <TabsV2.Trigger value="marketplace">
                        <Icon name="mcp" />
                        {language.t("settings.mcpMarketplace.title")}
                      </TabsV2.Trigger>
                    </Show>
                    <Show when={visible("memory")}>
                      <TabsV2.Trigger value="memory">
                        <Icon name="brain" />
                        {language.t("settings.memory.title")}
                      </TabsV2.Trigger>
                    </Show>
                    <Show when={visible("computer-use")}>
                      <TabsV2.Trigger value="computer-use">
                        <Icon name="glasses" />
                        {language.t("settings.computerUse.title")}
                      </TabsV2.Trigger>
                    </Show>
                    <Show when={visible("computers")}>
                      <TabsV2.Trigger value="computers">
                        <Icon name="window-cursor" />
                        {language.t("settings.computers.title")}
                      </TabsV2.Trigger>
                    </Show>
                  </div>
                </div>

                <div class="flex flex-col gap-1.5">
                  <TabsV2.SectionTitle>{language.t("settings.section.server")}</TabsV2.SectionTitle>
                  <div class="flex flex-col gap-1.5 w-full">
                    <TabsV2.Trigger value="servers">
                      <Icon name="server" />
                      {language.t("status.popover.tab.servers")}
                    </TabsV2.Trigger>
                    <TabsV2.Trigger value="providers">
                      <Icon name="providers" />
                      {language.t("settings.providers.title")}
                    </TabsV2.Trigger>
                    <TabsV2.Trigger value="models">
                      <Icon name="models" />
                      {language.t("settings.models.title")}
                    </TabsV2.Trigger>
                  </div>
                </div>
              </div>
            </div>
            <div class="settings-v2-nav-footer">
              <span>{appName()}</span>
              <span>v{platform.version?.replace(/\.0(?=-|$)/, "")}</span>
            </div>
          </div>
        </TabsV2.List>
        <TabsV2.Content value="general" class="settings-v2-panel">
          <SettingsGeneralV2 sessionID={props.sessionID} />
        </TabsV2.Content>
        <TabsV2.Content value="account" class="settings-v2-panel">
          <SettingsAccount />
        </TabsV2.Content>
        <TabsV2.Content value="chat-channels" class="settings-v2-panel">
          <SettingsChatChannels />
        </TabsV2.Content>
        <TabsV2.Content value="shortcuts" class="settings-v2-panel">
          <SettingsKeybinds v2 />
        </TabsV2.Content>
        <TabsV2.Content value="sessions" class="settings-v2-panel">
          <SettingsSessions />
        </TabsV2.Content>
        <TabsV2.Content value="recipes" class="settings-v2-panel">
          <div class="settings-v2-tab-body">
            <SettingsRecipes sessionID={props.sessionID} />
          </div>
        </TabsV2.Content>
        <TabsV2.Content value="servers" class="settings-v2-panel">
          <SettingsServersV2 />
        </TabsV2.Content>
        <TabsV2.Content value="providers" class="settings-v2-panel">
          <SettingsProvidersV2 directory={directory} onBack={showProviders} />
        </TabsV2.Content>
        <TabsV2.Content value="models" class="settings-v2-panel">
          <SettingsModelsV2 />
        </TabsV2.Content>
        <TabsV2.Content value="superskills" class="settings-v2-panel">
          <SettingsSuperskills />
        </TabsV2.Content>
        <TabsV2.Content value="marketplace" class="settings-v2-panel">
          <SettingsMcpMarketplace directory={directory()} />
        </TabsV2.Content>
        <TabsV2.Content value="memory" class="settings-v2-panel">
          <SettingsMemory />
        </TabsV2.Content>
        <TabsV2.Content value="computer-use" class="settings-v2-panel">
          <SettingsComputerUse />
        </TabsV2.Content>
        <TabsV2.Content value="computers" class="settings-v2-panel">
          <SettingsComputers />
        </TabsV2.Content>
      </TabsV2>
    </Dialog>
  )
}
