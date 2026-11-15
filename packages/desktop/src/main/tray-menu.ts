import type { MenuItemConstructorOptions } from "electron"
import type { DesktopNativeKey } from "@opencode-ai/app/i18n/desktop-native"

export const TRAY_LABEL_KEYS = {
  show: "desktop.tray.show",
  newSession: "desktop.menu.newSession",
  quit: "desktop.tray.quit",
} as const satisfies Record<string, DesktopNativeKey>

type TrayMenuInput = {
  translate: (key: DesktopNativeKey) => string
  show: () => void
  newSession: () => void
  quit: () => void
}

export function trayMenuTemplate(input: TrayMenuInput): MenuItemConstructorOptions[] {
  return [
    { label: input.translate(TRAY_LABEL_KEYS.show), click: input.show },
    { label: input.translate(TRAY_LABEL_KEYS.newSession), click: input.newSession },
    { type: "separator" },
    { label: input.translate(TRAY_LABEL_KEYS.quit), click: input.quit },
  ]
}
