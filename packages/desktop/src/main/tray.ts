import { app, Menu, Tray, nativeImage } from "electron"
import type { BrowserWindow } from "electron"
import { nativeT } from "./native-translations"
import { trayMenuTemplate } from "./tray-menu"
import { appIconPath, getLastFocusedWindow, restoreMainWindows } from "./windows"

type TrayDeps = {
  newSession: (win: BrowserWindow) => void
  quit: () => void
}

export type TrayController = {
  refresh: () => void
  destroy: () => void
}

const trayIconSize = process.platform === "linux" ? 22 : 18

/**
 * A tray icon is the only way back to a windowless app once closing the last
 * window no longer quits it. Returning undefined means the process must keep
 * the old quit-on-close behavior instead of running with no visible surface.
 */
export function createTray(deps: TrayDeps): TrayController | undefined {
  const icon = trayIcon()
  if (!icon) return undefined

  let tray: Tray | undefined
  try {
    const created = new Tray(icon)
    tray = created
    const refresh = () => {
      created.setToolTip(nativeT("desktop.menu.app"))
      created.setContextMenu(
        Menu.buildFromTemplate(
          trayMenuTemplate({
            translate: (key) => nativeT(key),
            show: () => {
              showMainWindow()
            },
            newSession: () => {
              newSession(deps)
            },
            quit: () => {
              deps.quit()
            },
          }),
        ),
      )
    }
    refresh()
    created.on("click", () => {
      showMainWindow()
    })
    return {
      refresh,
      destroy: () => created.destroy(),
    }
  } catch {
    tray?.destroy()
    return undefined
  }
}

function trayIcon() {
  const image = nativeImage.createFromPath(appIconPath())
  if (image.isEmpty()) return undefined
  const icon = image.resize({ width: trayIconSize, height: trayIconSize, quality: "best" })
  return icon.isEmpty() ? undefined : icon
}

function showMainWindow() {
  const existing = getLastFocusedWindow()
  if (existing) {
    focus(existing)
    return { win: existing, created: false }
  }
  const created = restoreMainWindows()[0]
  return created ? { win: created, created: true } : undefined
}

function focus(win: BrowserWindow) {
  // A hidden macOS app keeps its windows ordered out until the app is shown.
  if (process.platform === "darwin") app.show()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function newSession(deps: TrayDeps) {
  const shown = showMainWindow()
  if (!shown) return
  // A window created for this action has no renderer listener yet, and a
  // reloading one would drop the command, so deliver it after the document
  // finishes loading.
  if (shown.created || shown.win.webContents.isLoadingMainFrame()) {
    shown.win.webContents.once("did-finish-load", () => deps.newSession(shown.win))
    return
  }
  deps.newSession(shown.win)
}
