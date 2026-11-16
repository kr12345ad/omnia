import { App } from "@capacitor/app"
import { Capacitor } from "@capacitor/core"
import { syncSystemBars } from "./system-bars"

/**
 * `omnia:app-state` detail is `{ active: boolean }`. It is informational only:
 * the WebRTC transport deliberately stays connected while the app is paused so
 * an in-flight turn can finish and a resume does not need to re-pair.
 */
export const APP_STATE_EVENT = "omnia:app-state"

export type AppStateDetail = {
  active: boolean
}

let installed = false

export function installLifecycle() {
  if (installed || !Capacitor.isNativePlatform()) return
  installed = true

  void App.addListener("appStateChange", ({ isActive }) => {
    window.dispatchEvent(new CustomEvent<AppStateDetail>(APP_STATE_EVENT, { detail: { active: isActive } }))
    if (isActive) syncSystemBars()
  }).catch(() => undefined)
}
