import { App } from "@capacitor/app"
import { Capacitor } from "@capacitor/core"
import { syncSystemBars } from "./system-bars"

/**
 * App-level keep-alive contract (deliberately no ForegroundService).
 *
 * The WebRTC transport singleton owned by `createMobileApp` (src/state.ts) is
 * app-scoped: it is created once at the App root and never tied to a screen
 * lifecycle. Navigating between chat/settings/voice/model-picker,
 * backgrounding to home, or locking the screen MUST NOT close the channel.
 * Screen overlays only stop their own hardware (voice stops mic capture, setup
 * stops the camera preview); they never touch the transport.
 *
 * What stays alive while paused:
 *
 * - The `RTCPeerConnection` and its data channel. No owned file calls
 *   `transport.close()` on hide; the only `disconnect()` call sites are the
 *   explicit unlink row in settings and the pair-again action after an auth
 *   failure.
 * - The event long-poll in the state owner. Its pending long-poll response is
 *   itself the liveness signal, so this module runs no polling loop, holds no
 *   wake lock, and starts no timer. Battery cost while backgrounded is ~0.
 *
 * Pause behavior: record the backgrounding time and do nothing else. A JS
 * interval heartbeat is intentionally absent: paused WebViews throttle timers,
 * and WebRTC already keep-alives the peer connection at the protocol level. If
 * the state owner wants a wire-level no-op it can send one on resume, not on a
 * timer.
 *
 * Resume behavior: `omnia:app-resume` fires with `{ backgroundedMs }`. The
 * state owner must refresh sessions/messages/status on it instead of
 * reconnecting. The channel is still open, so a reconnect would needlessly drop
 * an in-flight turn and force a full ICE renegotiation.
 *
 * A real disconnect happens only on:
 *
 * - explicit unlink (settings "Unlink this phone", which clears the pairing),
 * - auth rejection (the desktop refused the credential), or
 * - a one-time claim pairing expiring (it cannot be replayed).
 *
 * `omnia:app-state` detail is `{ active: boolean }`. It is informational only:
 * the WebRTC transport deliberately stays connected while the app is paused so
 * an in-flight turn can finish and a resume does not need to re-pair.
 */
export const APP_STATE_EVENT = "omnia:app-state"

/**
 * Fired once when the app returns to the foreground. Detail is
 * `{ backgroundedMs: number }`: how long the app was paused. The state owner
 * should treat this as "refresh, don't reconnect".
 */
export const APP_RESUME_EVENT = "omnia:app-resume"

export type AppStateDetail = {
  active: boolean
}

export type AppResumeDetail = {
  backgroundedMs: number
}

let installed = false
let backgroundedAt: number | undefined

export function installLifecycle() {
  if (installed || !Capacitor.isNativePlatform()) return
  installed = true

  void App.addListener("appStateChange", ({ isActive }) => {
    window.dispatchEvent(new CustomEvent<AppStateDetail>(APP_STATE_EVENT, { detail: { active: isActive } }))
    if (isActive) {
      const pausedFor = backgroundedAt === undefined ? 0 : Date.now() - backgroundedAt
      backgroundedAt = undefined
      syncSystemBars()
      // The transport survived the pause untouched; ask the state owner to
      // refresh on top of the live channel rather than redial it.
      window.dispatchEvent(
        new CustomEvent<AppResumeDetail>(APP_RESUME_EVENT, { detail: { backgroundedMs: pausedFor } }),
      )
      return
    }
    backgroundedAt = Date.now()
  }).catch(() => undefined)
}
