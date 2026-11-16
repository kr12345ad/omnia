import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  Match,
  on,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js"
import { createStore } from "solid-js/store"
import { useLocation, useNavigate } from "@solidjs/router"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Icon } from "@opencode-ai/ui/icon"
import { Button } from "@opencode-ai/ui/button"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { IconButtonV2 } from "@opencode-ai/ui/v2/icon-button-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { KeybindV2 } from "@opencode-ai/ui/v2/keybind-v2"
import { TooltipV2 } from "@opencode-ai/ui/v2/tooltip-v2"
import { useDialog } from "@opencode-ai/ui/context/dialog"

import { LayoutRoute, useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useSettings } from "@/context/settings"
import { WindowsAppMenu } from "./windows-app-menu"
import { ModeToggle } from "./mode-toggle"
import { GitHubAuthButton } from "./github-auth"
import { applyPath, backPath, forwardPath } from "./titlebar-history"
import { TitlebarTabStrip } from "@/components/titlebar-tab-strip"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createMediaQuery } from "@solid-primitives/media"
import { readSessionTabsRemovedDetail, SESSION_TABS_REMOVED_EVENT } from "@/components/titlebar-session-events"
import { useGlobal } from "@/context/global"
import { useNotification } from "@/context/notification"
import { DialogNeedsYou } from "@/components/needs-you-dialog"
import { DialogConnectPhone } from "@/components/dialog-connect-phone"
import { ServerConnection, useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { tabKey, useTabs, type DraftTab } from "@/context/tabs"
import type { PromptSession } from "@/context/prompt"
import "./titlebar.css"
import { newTabTooltipKeybind } from "./command-tooltip-keybind"
import { normalizeSessionInfo } from "@/utils/session"
import { resolveSessionMode, type SessionMode } from "@/utils/session-mode"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { isInternalSessionMetadata } from "@opencode-ai/core/session/visibility"

const legacyTitlebarHeight = 40
const v2TitlebarHeight = 36
const minTitlebarZoom = 0.25
const windowsControlsBaseWidth = 138 // 3 native Windows caption buttons at 46px each.
const macTrafficLightsBaseWidth = 72

export type TitlebarUpdate = {
  version: () => string | undefined
  installing: () => boolean
  install: () => void
}

export function useTitlebarRightMount() {
  const language = useLanguage()
  const [mount, setMount] = createSignal<HTMLElement | null>(null)
  const sync = () => setMount(document.getElementById("opencode-titlebar-right"))
  onMount(sync)
  createEffect(on(language.direction, sync, { defer: true }))
  return mount
}

export function Titlebar(props: { update?: TitlebarUpdate; debugTools?: { visible: boolean; toggle: () => void } }) {
  const layout = useLayout()
  const platform = usePlatform()
  const command = useCommand()
  const language = useLanguage()
  const settings = useSettings()
  const server = useServer()
  const navigate = useNavigate()
  const location = useLocation()
  const tabs = useTabs()
  const sync = useServerSync()
  const notification = useNotification()
  const dialog = useDialog()
  const useV2Titlebar = createMemo(() => settings.general.newLayoutDesigns())
  const mobile = createMediaQuery("(max-width: 767px)")
  const bottom = createMemo(() => useV2Titlebar() && mobile() && settings.general.mobileTitlebarPosition() === "bottom")

  const mac = createMemo(() => platform.platform === "desktop" && platform.os === "macos")
  const windows = createMemo(() => platform.platform === "desktop" && platform.os === "windows")
  const linux = createMemo(() => platform.platform === "desktop" && platform.os === "linux")
  const web = createMemo(() => platform.platform === "web")
  const macTrafficLights = createMemo(() => mac() && !platform.windowFullscreen?.())
  const zoom = () => platform.webviewZoom?.() ?? 1
  const titlebarZoom = () => (windows() ? Math.max(zoom(), minTitlebarZoom) : zoom())
  const counterZoom = () => (windows() && titlebarZoom() < 1 ? 1 / titlebarZoom() : 1)
  const minHeight = () => {
    const height = useV2Titlebar() ? v2TitlebarHeight : legacyTitlebarHeight
    if (mac()) return `${height / zoom()}px`
    if (windows()) return `${height / Math.min(titlebarZoom(), 1)}px`
    return undefined
  }
  const windowsControlsWidth = () => `${windowsControlsBaseWidth / Math.max(titlebarZoom(), 1)}px`

  const [history, setHistory] = createStore({
    stack: [] as string[],
    index: 0,
    action: undefined as "back" | "forward" | undefined,
  })

  const path = () => `${location.pathname}${location.search}${location.hash}`
  // A session or draft shows its fixed mode; home shows the next-session toggle.
  // Agent/Code is chosen at creation. A draft stays editable until its first
  // message is sent; a real session is locked to the mode it was created with.
  const activeMode = createMemo<{ mode: SessionMode; fixed: boolean; draftID?: string }>(() => {
    const route = layout.route()
    if (route.type === "draft") {
      const draft = tabs.store.find(
        (tab): tab is DraftTab => tab.type === "draft" && tab.draftID === route.draftID,
      )
      return { mode: draft?.mode ?? settings.general.mode(), fixed: false, draftID: route.draftID }
    }
    if (route.type !== "session") return { mode: settings.general.mode(), fixed: false }
    return {
      mode: resolveSessionMode({
        stored: settings.general.sessionModes.get(route.sessionId),
        metadata: sync().session.get(route.sessionId)?.metadata,
      }),
      fixed: true,
    }
  })

  const selectMode = (mode: SessionMode) => {
    const state = activeMode()
    if (state.fixed) return
    settings.general.setMode(mode)
    if (state.draftID !== undefined) tabs.updateDraft(state.draftID, { mode })
  }

  createEffect(() => {
    const current = path()

    untrack(() => {
      const next = applyPath(history, current)
      if (next === history) return
      setHistory(next)
    })
  })

  const canBack = createMemo(() => history.index > 0)
  const canForward = createMemo(() => history.index < history.stack.length - 1)
  const hasProjects = createMemo(() => layout.projects.list().length > 0)
  const nav = createMemo(() => (useV2Titlebar() ? settings.general.showNavigation() : true))
  const updateState = createMemo<TitlebarUpdatePillState>(() => {
    const installing = props.update?.installing() ?? false
    const version = props.update?.version()
    return {
      visible: version !== undefined || installing,
      installing,
      label: language.t("titlebar.update"),
      ariaLabel: language.t("toast.update.action.installRestart"),
      title: version ? language.t("titlebar.updateVersion", { version }) : undefined,
      onInstall: () => props.update?.install(),
    }
  })
  const v2RightState = createMemo<TitlebarV2RightState>(() => ({
    update: updateState(),
  }))

  const back = () => {
    const next = backPath(history)
    if (!next) return
    setHistory(next.state)
    navigate(next.to)
  }

  const forward = () => {
    const next = forwardPath(history)
    if (!next) return
    setHistory(next.state)
    navigate(next.to)
  }

  command.register(() => [
    {
      id: "common.goBack",
      title: language.t("common.goBack"),
      category: language.t("command.category.view"),
      keybind: "mod+[",
      onSelect: back,
    },
    {
      id: "common.goForward",
      title: language.t("common.goForward"),
      category: language.t("command.category.view"),
      keybind: "mod+]",
      onSelect: forward,
    },
  ])

  command.register("attention", () => [
    {
      id: "attention.next",
      title: language.t("command.needsYou.next"),
      category: language.t("command.category.view"),
      keybind: "mod+shift+u",
      disabled: notification.inbox.count() === 0,
      onSelect: () => {
        const next = notification.inbox.list()[0]
        if (!next?.directory) return
        if (!next.session || next.session === "global") {
          navigate(`/${base64Encode(next.directory)}`)
          return
        }
        notification.session.markViewed(next.session)
        navigate(`/${base64Encode(next.directory)}/session/${next.session}`)
      },
    },
    {
      id: "attention.open",
      title: language.t("ops.attention.inbox.open"),
      category: language.t("command.category.view"),
      onSelect: () => {
        dialog.show(() => <DialogNeedsYou />)
      },
    },
    {
      id: "mobile.connect",
      title: language.t("mobile.connect.title"),
      category: language.t("command.category.view"),
      onSelect: () => {
        if (settings.general.newLayoutDesigns()) {
          tabs.openMobileTab()
          return
        }
        dialog.show(() => <DialogConnectPhone />)
      },
    },
  ])

  return (
    <header
      data-slot={useV2Titlebar() ? "titlebar-v2" : undefined}
      classList={{
        "shrink-0 relative flex flex-row": true,
        "h-9 bg-v2-background-bg-deep overflow-visible": useV2Titlebar(),
        "h-10 bg-background-base overflow-hidden": !useV2Titlebar(),
        "order-last": bottom(),
      }}
      style={{
        "min-height": minHeight(),
        // Keep native macOS traffic lights clear even when the desktop window is narrow.
        "padding-left": macTrafficLights() ? `${macTrafficLightsBaseWidth / zoom()}px` : 0,
        width: windows() ? `env(titlebar-area-width, calc(100vw - ${windowsControlsWidth()}))` : undefined,
        "max-width": windows() ? `env(titlebar-area-width, calc(100vw - ${windowsControlsWidth()}))` : undefined,
        // Native Windows caption controls remain on the physical right in both writing directions.
        "margin-right": windows() ? "auto" : undefined,
      }}
      data-tauri-drag-region
    >
      <Switch>
        <Match when={useV2Titlebar()}>
          {(_) => {
            const layout = useLayout()
            const global = useGlobal()

            const tabsStore = tabs.store
            const tabsStoreActions = tabs
            const [session] = createResource(
              () => {
                const route = layout.route()
                if (route.type !== "session") return undefined
                const conn = global.servers
                  .list()
                  .find((item) => ServerConnection.key(item) === (route.server ?? server.key))
                return conn ? { route, sdk: global.ensureServerCtx(conn).sdk } : undefined
              },
              ({ route, sdk }) =>
                sdk.api.session
                  .get({ sessionID: route.sessionId })
                  .then(normalizeSessionInfo)
                  .catch(() => {}),
            )

            const matchRoute = (route: LayoutRoute) => {
              if (route.type === "home") return
              if (route.type === "mobile") {
                return tabsStore.find((item) => item.type === "mobile")
              }
              if (route.type === "draft") {
                return tabsStore.find((item) => item.type === "draft" && item.draftID === route.draftID)
              }
              if (route.type === "session") {
                const main = tabsStore.find(
                  (item) =>
                    item.type === "session" && item.server === route.server && item.sessionId === route.sessionId,
                )
                if (main) return main
                const s = session()
                if (s?.parentID) {
                  const parentID = s.parentID
                  const parent = tabsStore.find(
                    (item) => item.type === "session" && item.server === route.server && item.sessionId === parentID,
                  )
                  if (parent) return parent
                }
              }
            }

            const currentTab = () => matchRoute(layout.route())

            createEffect(() => {
              const route = layout.route()
              if (!tabs.ready()) return
              const tab = currentTab()
              if (tab) {
                tabs.remember(tab)
                return
              }

              if (route.type === "mobile") {
                tabsStoreActions.addMobileTab()
                return
              }

              if (route.type === "session") {
                const s = session()
                if (!s) return
                // Internal background sessions (and their children) never get
                // a tab, even when a stale link points at one.
                if (isInternalSessionMetadata(s.metadata) || sync().session.isInternalTree(s.id)) return
                const sessionId = s.parentID ?? s.id
                if (sync().session.isInternalTree(sessionId)) return
                const next = { server: route.server ?? server.key, sessionId }
                tabsStoreActions.addSessionTab(next)
              }
            })

            makeEventListener(window, SESSION_TABS_REMOVED_EVENT, (event) => {
              const detail = readSessionTabsRemovedDetail(event)
              if (!detail) return
              tabsStoreActions.removeSessions(detail)
            })

            createEffect(() => {
              const internal = tabs.store.filter(
                (tab): tab is Extract<typeof tab, { type: "session" }> =>
                  tab.type === "session" && tab.server === server.key && sync().session.isInternalTree(tab.sessionId),
              )
              if (internal.length === 0) return
              tabsStoreActions.removeSessions({
                server: server.key,
                directory: tabs.info[tabKey(internal[0])]?.directory ?? "",
                sessionIDs: internal.map((tab) => tab.sessionId),
              })
            })

            const openNewTab = () => {
              const route = layout.route()
              const activeSession = session()
              if (route.type === "session" && activeSession) {
                const sessionTab = {
                  type: "session" as const,
                  server: route.server ?? server.key,
                  sessionId: activeSession.id,
                }
                const model = tabs.stateValue<PromptSession>(sessionTab, "prompt")?.model.current()
                tabs.newDraft(
                  { server: sessionTab.server, directory: activeSession.directory, mode: activeMode().mode },
                  "",
                  model,
                )
                return
              }

              const activeTab = currentTab()
              if (activeTab?.type === "draft") {
                const model = tabs.stateValue<PromptSession>(activeTab, "prompt")?.model.current()
                tabs.newDraft({ server: activeTab.server, directory: activeTab.directory, mode: activeTab.mode }, "", model)
                return
              }

              if (route.type === "home") {
                const selection = layout.home.selection()
                const conn = global.servers.list().find((item) => ServerConnection.key(item) === selection.server)
                const project = conn
                  ? global
                      .ensureServerCtx(conn)
                      .projects.list()
                      .find((item) => item.worktree === selection.directory)
                  : undefined
                if (conn && project) {
                  tabs.newDraft({ server: ServerConnection.key(conn), directory: project.worktree }, "")
                  return
                }
              }

              const current = layout.projects.list()[0]
              if (current) {
                tabs.newDraft({ server: server.key, directory: current.worktree }, "")
                return
              }

              const fallback = global.servers.list().flatMap((conn) => {
                const project = global.ensureServerCtx(conn).projects.list()[0]
                return project ? [{ server: ServerConnection.key(conn), project }] : []
              })[0]
              if (!fallback) return

              tabs.newDraft({ server: fallback.server, directory: fallback.project.worktree }, "")
            }

            // The channel tag is gone from this shell, so the performance bar is
            // reached from the palette (or its keybind) instead of a chip.
            command.register("titlebar-debug", () => {
              if (!props.debugTools) return []
              return [
                {
                  id: "debug.tools",
                  title: language.t("debugBar.ariaLabel"),
                  category: language.t("command.category.view"),
                  keybind: "mod+shift+d",
                  onSelect: () => props.debugTools?.toggle(),
                },
              ]
            })

            command.register("tabs", () => {
              const current = currentTab()

              return [
                {
                  id: "tab.new",
                  category: "tab",
                  title: language.t("command.session.new"),
                  keybind: "mod+t,mod+n",
                  hidden: true,
                  onSelect: openNewTab,
                },
                current && {
                  id: "tab.close",
                  category: "tab",
                  title: language.t("command.tab.close"),
                  keybind: "mod+w",
                  hidden: true,
                  onSelect: () => {
                    tabsStoreActions.closeTab(tabsStore.findIndex((tab) => current === tab))
                  },
                },
                {
                  id: "tab.reopenClosed",
                  category: language.t("command.category.file"),
                  title: language.t("command.tab.reopenClosed"),
                  keybind: "mod+shift+t",
                  onSelect: () => tabsStoreActions.reopenClosedTab(),
                },
              ].filter((v) => v !== undefined)
            })

            const [tabsAreOverflowing, setTabsAreOverflowing] = createSignal(false)

            return (
              <div
                class="h-full flex-1 overflow-hidden flex flex-row items-center gap-1.5 px-2 md:pr-3"
                classList={{
                  "pt-2": !bottom(),
                  "pb-2": bottom(),
                  "md:pl-2": macTrafficLights(),
                  // 12px keeps the left cluster on the sidebar's own grid: the
                  // reveal button below is one 32px square of the rail's column.
                  "md:pl-3": !macTrafficLights(),
                }}
              >
                {/* The reveal control for the conversation column owns the
                    window's top-left corner, so it never moves between the
                    expanded column and the rail. macOS is the exception: the
                    traffic lights already own that corner, so the column carries
                    its own toggle as its first row (shell-sidebar.tsx). The
                    channel tag that used to sit here is gone from this shell;
                    the palette command above still reaches the developer
                    tools. */}
                <Show when={!mobile() && !mac()}>
                  <TooltipV2 placement="bottom" value={language.t("sidebar.menu.toggle")} class="shrink-0">
                    {/* One square of the sidebar's grid: 32px at x=12 in both
                        states, its icon centred on the same 16px column as
                        every row and the account avatar. */}
                    <IconButtonV2
                      type="button"
                      variant="ghost-muted"
                      size="large"
                      class="!w-8 shrink-0"
                      icon={<IconV2 name="sidebar-right" />}
                      onClick={() => layout.sidebar.toggleCollapsed()}
                      aria-label={language.t("sidebar.menu.toggle")}
                      aria-expanded={!layout.sidebar.collapsed()}
                      aria-controls="shell-sidebar-sessions"
                    />
                  </TooltipV2>
                </Show>
                <Show when={windows() || linux() || mac()}>
                  <WindowsAppMenu command={command} platform={platform} variant="v2" />
                </Show>
                <ModeToggle mode={activeMode().mode} fixed={activeMode().fixed} onSelect={selectMode} />
                <Show when={platform.platform === "desktop" && platform.browserPanel !== undefined}>
                  <TooltipV2 placement="bottom" value={language.t("browser.panel.toggle")} class="shrink-0">
                    <IconButtonV2
                      type="button"
                      variant="ghost-muted"
                      size="large"
                      class="!w-9 shrink-0"
                      icon={<IconV2 name="monitor" />}
                      state={settings.general.browserPanelOpen() ? "pressed" : undefined}
                      onClick={() => settings.general.setBrowserPanelOpen(!settings.general.browserPanelOpen())}
                      aria-label={language.t("browser.panel.toggle")}
                      aria-pressed={settings.general.browserPanelOpen()}
                    />
                  </TooltipV2>
                </Show>
                <TitlebarTabStrip
                  tabs={tabsStore}
                  currentTab={currentTab}
                  forceTruncate={tabsAreOverflowing()}
                  onOverflowChange={setTabsAreOverflowing}
                  onNavigate={(tab, el) => {
                    tabs.select(tab)
                    el?.scrollIntoView({ behavior: "instant" })
                  }}
                  onClose={(tab) => {
                    const index = tabsStore.findIndex((item) => tabKey(item) === tabKey(tab))
                    if (index !== -1) tabsStoreActions.closeTab(index)
                  }}
                  onReorder={(keys) => tabsStoreActions.reorder(keys)}
                />
                <TooltipV2
                  placement="bottom"
                  value={
                    <>
                      {language.t("command.session.new")}
                      <KeybindV2 keys={newTabTooltipKeybind(command)} variant="neutral" />
                    </>
                  }
                >
                  <IconButtonV2
                    type="button"
                    variant="ghost-muted"
                    size="large"
                    class="shrink-0"
                    icon={<IconV2 name="plus" />}
                    onClick={openNewTab}
                    aria-label={language.t("command.session.new")}
                  />
                </TooltipV2>
                <div class="flex-1" />
                <TitlebarV2Right state={v2RightState()} />
              </div>
            )
          }}
        </Match>
        <Match when>
          <div
            class="grid h-full min-h-full w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center"
            style={{ zoom: counterZoom() }}
          >
            <div
              classList={{
                "flex items-center min-w-0": true,
                "pl-2": !macTrafficLights(),
              }}
            >
              <Show when={windows() || linux()}>
                <WindowsAppMenu command={command} platform={platform} />
                <ModeToggle mode={activeMode().mode} fixed={activeMode().fixed} onSelect={selectMode} />
              </Show>
              <div class="flex items-center gap-1 shrink-0">
                <div class="flex items-center shrink-0">
                  <div class="flex items-center shrink-0">
                    <Show when={hasProjects() && nav()}>
                      <div class="flex items-center gap-0 transition-transform">
                        <Tooltip placement="bottom" value={language.t("common.goBack")} openDelay={800}>
                          <Button
                            variant="ghost"
                            icon="chevron-left"
                            class="titlebar-icon w-6 h-6 p-0 box-border"
                            disabled={!canBack()}
                            onClick={back}
                            aria-label={language.t("common.goBack")}
                          />
                        </Tooltip>
                        <Tooltip placement="bottom" value={language.t("common.goForward")} openDelay={800}>
                          <Button
                            variant="ghost"
                            icon="chevron-right"
                            class="titlebar-icon w-6 h-6 p-0 box-border"
                            disabled={!canForward()}
                            onClick={forward}
                            aria-label={language.t("common.goForward")}
                          />
                        </Tooltip>
                      </div>
                    </Show>
                    <div id="opencode-titlebar-left" class="flex items-center gap-3 min-w-0 px-2" />
                  </div>
                </div>
                <Show when={!mac()}>
                  <ChannelIndicator debugTools={props.debugTools} />
                </Show>
              </div>
            </div>

            <div class="min-w-0 flex items-center justify-center pointer-events-none">
              <div
                id="opencode-titlebar-center"
                class="pointer-events-auto min-w-0 flex justify-center w-fit max-w-full"
              />
            </div>

            <div
              data-slot="titlebar-right"
              classList={{
                "ml-auto flex min-w-6 shrink-0 items-center justify-end gap-1.5": true,
                "pr-2": !windows(),
              }}
              data-tauri-drag-region
            >
              <div id="opencode-titlebar-right" class="flex shrink-0 items-center justify-end gap-1" />
              {/* Keep the account last among app controls; native Windows
                  caption buttons remain outside this row. */}
              <GitHubAuthButton />
              <Show when={windows()}>
                <div class="shrink-0" style={{ width: windowsControlsWidth() }} />
              </Show>
            </div>
          </div>
        </Match>
      </Switch>
    </header>
  )
}

type TitlebarUpdatePillState = {
  visible: boolean
  installing: boolean
  label: string
  ariaLabel: string
  title?: string
  onInstall: () => void
}

type TitlebarV2RightState = {
  update: TitlebarUpdatePillState
}

function MobileConnectButton() {
  const language = useLanguage()
  const platform = usePlatform()
  const settings = useSettings()
  const tabs = useTabs()
  const dialog = useDialog()
  if (!platform.webrtcPairing) return null

  const open = () => {
    if (settings.general.newLayoutDesigns()) {
      tabs.openMobileTab()
      return
    }
    dialog.show(() => <DialogConnectPhone />)
  }

  return (
    <TooltipV2 placement="bottom" value={language.t("mobile.connect.title")}>
      <button
        type="button"
        class="relative flex size-7 shrink-0 items-center justify-center rounded-md text-v2-icon-icon-muted outline-none transition-colors duration-150 ease-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-icon-icon-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)] motion-reduce:transition-none"
        aria-label={language.t("mobile.connect.title")}
        onClick={open}
      >
        <IconV2 name="phone" size="small" />
      </button>
    </TooltipV2>
  )
}

function NeedsYouButton() {
  const language = useLanguage()
  const notification = useNotification()
  const dialog = useDialog()
  const items = createMemo(() => notification.inbox.list())

  return (
    <Show when={items().length > 0}>
      <TooltipV2 placement="bottom" value={language.t("notification.needsYou.title", { count: items().length })}>
        <button
          type="button"
          class="relative flex size-7 shrink-0 items-center justify-center rounded-md text-v2-icon-icon-muted outline-none transition-colors duration-150 ease-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-icon-icon-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)] motion-reduce:transition-none"
          aria-label={language.t("ops.attention.inbox.openCount", { count: String(items().length) })}
          aria-haspopup="dialog"
          onClick={() => dialog.show(() => <DialogNeedsYou />)}
        >
          <IconV2 name="ph-info" size="small" />
          <span class="absolute -end-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-v2-icon-icon-accent px-1 text-[10px] font-[600] leading-none tabular-nums text-v2-text-text-contrast">
            {items().length > 99 ? "99+" : items().length}
          </span>
        </button>
      </TooltipV2>
    </Show>
  )
}

function TitlebarV2Right(props: { state: TitlebarV2RightState }) {
  return (
    <div
      data-slot="titlebar-v2-right"
      class="relative z-20 ml-auto flex min-w-6 shrink-0 items-center justify-end gap-1.5 overflow-visible"
    >
      <MobileConnectButton />
      <NeedsYouButton />
      <Show when={props.state.update.visible}>
        <TitlebarUpdateIconButton state={props.state.update} />
      </Show>
      {/* Session-header actions mount to the left of the account so the avatar
          remains the right anchor even while those actions appear. */}
      <div id="opencode-titlebar-right" class="flex shrink-0 items-center justify-end gap-0" />
      <GitHubAuthButton />
    </div>
  )
}

function TitlebarUpdateIconButton(props: { state: TitlebarUpdatePillState }) {
  return (
    <div class="group relative h-5 w-5 shrink-0 rounded-full bg-v2-background-bg-deep transition-[width] duration-150 ease-out hover:z-30 hover:w-[68px] focus-within:z-30 focus-within:w-[68px] motion-reduce:transition-none">
      <button
        type="button"
        class="absolute right-0 top-0 z-10 flex h-5 w-5 items-center justify-end overflow-hidden rounded-full bg-v2-icon-icon-accent/20 text-v2-icon-icon-accent transition-[width,background-color] duration-150 ease-out group-hover:w-[68px] group-hover:bg-[color-mix(in_srgb,var(--v2-icon-icon-accent)_20%,var(--v2-background-bg-deep))] group-focus-within:w-[68px] group-focus-within:bg-[color-mix(in_srgb,var(--v2-icon-icon-accent)_20%,var(--v2-background-bg-deep))] focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
        onClick={props.state.onInstall}
        disabled={props.state.installing}
        aria-busy={props.state.installing}
        aria-label={props.state.ariaLabel}
      >
        <span class="shrink-0 ml-[8px] mr-px text-[11px] text-v2-text-text-accent [font-weight:530] opacity-0 translate-x-2 motion-safe:transition-all duration-150 ease-out group-hover:opacity-100 group-hover:translate-x-0 group-focus-within:opacity-100 group-focus-within:translate-x-0 motion-reduce:translate-x-0">
          {props.state.label}
        </span>
        <span class="flex size-5 shrink-0 items-center justify-center">
          <Show
            when={!props.state.installing}
            fallback={<span data-slot="titlebar-update-loader" aria-hidden="true" />}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 11V3M3.5 7.63128L7 11L10.5 7.63128" stroke="currentColor" />
            </svg>
          </Show>
        </span>
      </button>
    </div>
  )
}

function ChannelIndicator(props: { debugTools?: { visible: boolean; toggle: () => void } }) {
  const channel = import.meta.env.VITE_OPENCODE_CHANNEL
  if (channel === "dev" && props.debugTools) {
    return (
      <button
        type="button"
        class="bg-icon-interactive-base text-[#FFF] font-medium px-2 rounded-sm uppercase font-mono cursor-pointer"
        onClick={props.debugTools.toggle}
        aria-label="Toggle debug tools"
        aria-pressed={props.debugTools.visible}
      >
        DEV
      </button>
    )
  }

  return (
    <>
      {channel !== undefined && ["beta", "dev"].includes(channel) && (
        <div class="bg-icon-interactive-base text-[#FFF] font-medium px-2 rounded-sm uppercase font-mono">
          {channel.toUpperCase()}
        </div>
      )}
    </>
  )
}
