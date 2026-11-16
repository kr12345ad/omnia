import { App } from "@capacitor/app"
import { Capacitor } from "@capacitor/core"

/**
 * Android hardware back is dispatched as a cancellable window event. A listener
 * that handles the press calls `event.preventDefault()`; if no listener does,
 * the app closes. The event does not bubble so a handler cannot accidentally
 * handle a press twice while walking up the DOM.
 */
export const BACK_EVENT = "omnia:back"

export type BackEventDetail = {
  source: "hardware"
}

/**
 * Register a back handler. The returned function removes it.
 *
 * Handlers run in registration order. When more than one overlay can be open,
 * the parent should either register one handler that closes the topmost overlay
 * or check its own state before preventing the default.
 */
export function onBack(handler: (event: CustomEvent<BackEventDetail>) => void) {
  const listener = (event: Event) => handler(event as CustomEvent<BackEventDetail>)
  window.addEventListener(BACK_EVENT, listener)
  return () => window.removeEventListener(BACK_EVENT, listener)
}

let installed = false

/**
 * Install the native back-button bridge once. On web this is a no-op, so the
 * browser keeps its normal back behavior.
 */
export function installBackButton() {
  if (installed || !Capacitor.isNativePlatform()) return
  installed = true

  void App.addListener("backButton", () => {
    const event = new CustomEvent<BackEventDetail>(BACK_EVENT, {
      cancelable: true,
      detail: { source: "hardware" },
    })
    if (!window.dispatchEvent(event)) return
    void App.exitApp().catch(() => undefined)
  }).catch(() => undefined)
}
