import { createEffect, onCleanup, Show, Suspense, type ParentProps } from "solid-js"
import { createStore } from "solid-js/store"
import { ResizeHandle } from "@opencode-ai/ui/resize-handle"
import { BrowserPanel } from "@/components/browser-panel"
import { DebugBar } from "@/components/debug-bar"
import { TabsInfoPopup } from "@/components/help-button"
import { ShellSidebar } from "@/components/shell-sidebar"
import { Titlebar, type TitlebarUpdate } from "@/components/titlebar"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { setV2Toast, ToastRegion } from "@/utils/toast"

const SIDEBAR_MIN_WIDTH = 240
const SIDEBAR_MAX_WIDTH = 520

// The dev-only performance bar. It starts hidden (the shell is what a developer
// is looking at, not the numbers) and `VITE_DISABLE_DEBUG_BAR=1` removes the
// affordance entirely, the same switch the legacy layout honours.
export default function NewLayout(props: ParentProps) {
  const platform = usePlatform()
  const layout = useLayout()
  const [state, setState] = createStore({ debugTools: false, sidebarResizing: false })
  const debugBar = import.meta.env.DEV && import.meta.env.VITE_DISABLE_DEBUG_BAR !== "1"

  createEffect(() => setV2Toast(true))

  // The width transition is for the collapse toggle, not for a drag: while the
  // pointer is down the column must follow the pointer, not ease toward it.
  let stopSidebarResize: (() => void) | undefined
  onCleanup(() => stopSidebarResize?.())
  const startSidebarResize = () => {
    stopSidebarResize?.()
    setState("sidebarResizing", true)
    const stop = () => {
      stopSidebarResize = undefined
      setState("sidebarResizing", false)
      window.removeEventListener("mouseup", stop)
      window.removeEventListener("pointerup", stop)
      window.removeEventListener("pointercancel", stop)
    }
    stopSidebarResize = stop
    window.addEventListener("mouseup", stop)
    window.addEventListener("pointerup", stop)
    window.addEventListener("pointercancel", stop)
  }
  const sidebarMax = () => Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, window.innerWidth - 420))

  const update: TitlebarUpdate = {
    version: () => {
      const state = platform.updater?.state()
      if (state?.status !== "ready") return
      return state.version
    },
    installing: () => platform.updater?.state().status === "installing",
    install: () => void platform.updater?.install(),
  }

  return (
    <div
      class="relative bg-v2-background-bg-deep flex-1 min-h-0 min-w-0 flex flex-col select-none [&_input]:select-text [&_textarea]:select-text [&_[contenteditable]]:select-text"
      style={{
        "padding-top": "env(safe-area-inset-top, 0px)",
        "padding-bottom": "env(safe-area-inset-bottom, 0px)",
      }}
    >
      <Titlebar
        update={update}
        debugTools={
          debugBar ? { visible: state.debugTools, toggle: () => setState("debugTools", (value) => !value) } : undefined
        }
      />
      <div
        class="relative flex-1 min-h-0 min-w-0 flex flex-row"
        data-sidebar-resizing={state.sidebarResizing ? "" : undefined}
      >
        <ShellSidebar />
        <Show when={!layout.sidebar.collapsed()}>
          <div
            class="absolute inset-y-0 z-30 w-0 overflow-visible"
            style={{ "inset-inline-start": `${layout.sidebar.shellWidth()}px` }}
            onPointerDown={startSidebarResize}
          >
            <ResizeHandle
              direction="horizontal"
              size={layout.sidebar.shellWidth()}
              min={SIDEBAR_MIN_WIDTH}
              max={sidebarMax()}
              onResize={(width) => layout.sidebar.resizeShell(width)}
            />
          </div>
        </Show>
        <main class="flex-1 min-h-0 min-w-0 overflow-x-hidden overflow-y-auto flex flex-col items-stretch contain-strict">
          <Suspense>{props.children}</Suspense>
        </main>
        <BrowserPanel />
      </div>
      {debugBar && state.debugTools && <DebugBar inline />}
      <TabsInfoPopup />
      <ToastRegion v2 />
    </div>
  )
}
