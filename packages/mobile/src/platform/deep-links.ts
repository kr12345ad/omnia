import { App } from "@capacitor/app"
import { Capacitor } from "@capacitor/core"

/**
 * Fired for a link that opens the app while it is already running, and once
 * for the link that launched it. `getInitialUrl()` is the one-shot alternative
 * for code that wants the cold-start URL directly.
 */
export const DEEP_LINK_EVENT = "omnia:deep-link"

export type DeepLinkDetail = {
  url: string
  source: "launch" | "open"
}

let initialPromise: Promise<string | undefined> | undefined
let launchUrl: string | undefined
let initialConsumed = false
let initialAnnounced = false
let launchGuardUntil = 0
let installed = false

function readInitial() {
  if (!Capacitor.isNativePlatform()) return Promise.resolve(undefined)
  initialPromise ??= App.getLaunchUrl().then(
    (result) => {
      launchUrl = result?.url
      return launchUrl
    },
    () => undefined,
  )
  return initialPromise
}

/**
 * Read the URL that launched the app. Only the first caller gets a value so a
 * cold start is handled once; later callers get undefined. On web this always
 * returns undefined.
 */
export async function getInitialUrl() {
  const url = await readInitial()
  if (!url || initialConsumed || initialAnnounced) return
  initialConsumed = true
  initialAnnounced = true
  launchGuardUntil = Date.now() + 5000
  return url
}

export function onDeepLink(handler: (detail: DeepLinkDetail) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<DeepLinkDetail>).detail)
  window.addEventListener(DEEP_LINK_EVENT, listener)
  return () => window.removeEventListener(DEEP_LINK_EVENT, listener)
}

/**
 * Install the native URL listener once. The App plugin replays the launch
 * intent through `appUrlOpen`, so the launch URL is guarded briefly to avoid
 * dispatching it twice.
 */
export function installDeepLinks() {
  if (installed || !Capacitor.isNativePlatform()) return
  installed = true

  void (async () => {
    const url = await readInitial()
    if (url) launchGuardUntil = Date.now() + 5000

    await App.addListener("appUrlOpen", ({ url: opened }) => {
      if (!opened) return
      if (opened === launchUrl && Date.now() < launchGuardUntil) {
        launchGuardUntil = 0
        return
      }
      window.dispatchEvent(new CustomEvent<DeepLinkDetail>(DEEP_LINK_EVENT, { detail: { url: opened, source: "open" } }))
    }).catch(() => undefined)

    if (!url || initialAnnounced) return
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (initialAnnounced) return
    initialAnnounced = true
    window.dispatchEvent(new CustomEvent<DeepLinkDetail>(DEEP_LINK_EVENT, { detail: { url, source: "launch" } }))
  })()
}
