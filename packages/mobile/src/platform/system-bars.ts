import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core"

const media = window.matchMedia?.("(prefers-color-scheme: dark)")

function dark() {
  const theme = document.documentElement.dataset.theme
  if (theme === "dark") return true
  if (theme === "light") return false
  return media?.matches === true
}

/**
 * Keep the status and navigation bar icons legible for the current app theme.
 * SystemBars intentionally has no background-color API; the page background
 * shows through the transparent bars.
 */
export function syncSystemBars() {
  if (!Capacitor.isNativePlatform()) return
  const style = dark() ? SystemBarsStyle.Dark : SystemBarsStyle.Light
  void SystemBars.setStyle({ style }).catch(() => undefined)
}

let installed = false

export function installSystemBars() {
  if (installed || !Capacitor.isNativePlatform()) return
  installed = true
  syncSystemBars()

  // `applyTheme` writes data-theme on the root element. Watching the attribute
  // keeps the native bars in sync without changing the state module.
  const observer = new MutationObserver(syncSystemBars)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
  media?.addEventListener("change", syncSystemBars)
}
