# Mobile platform events

`src/main.tsx` installs these bridges before rendering the Solid app. They are
no-ops on web.

## Back button

`installBackButton()` turns the Android hardware back button into a cancellable
window event.

```ts
window.addEventListener("omnia:back", (event) => {
  if (!drawerOpen()) return
  event.preventDefault()
  closeDrawer()
})
```

- Event name: `omnia:back`
- Target: `window`
- Cancelable: yes
- Detail: `{ source: "hardware" }`
- If any listener calls `preventDefault()`, the app stays open. If none does,
  the app closes with `App.exitApp()`.
- Listeners run in registration order. When several overlays can be open at
  once, register one handler that closes the topmost one, or check local state
  before preventing the default.
- `onBack(handler)` in `src/back.ts` registers a handler and returns its
  cleanup function.

Wiring order to preserve: voice overlay, model sheet, settings, drawer, chat.
Only the topmost open surface should prevent the default.

## App lifecycle and keep-alive

`installLifecycle()` dispatches `omnia:app-state` on `window`:

- Detail: `{ active: boolean }`
- Informational only. Pause/resume never tears down the WebRTC transport, so an
  in-flight turn can finish and resume does not need to re-pair.
- System bar style is re-applied on resume.

There is intentionally no ForegroundService, no persistent notification, and no
polling loop. The keep-alive is app-level:

- The WebRTC transport singleton (owned by `createMobileApp` in `src/state.ts`)
  is app-scoped. Screen navigation, voice/model overlays, home-button
  backgrounding, and screen lock must not close it. The only disconnect paths
  are explicit unlink, auth rejection, and one-time claim expiry.
- While paused this module starts no timer and holds no wake lock. The pending
  event long-poll in the state owner is the liveness signal; WebRTC keep-alives
  the peer connection itself. Battery cost while backgrounded is ~0.
- On resume `installLifecycle()` also dispatches `omnia:app-resume` on
  `window` with detail `{ backgroundedMs: number }`. The state owner must
  refresh sessions/messages/status on it instead of reconnecting: the channel
  is still open, so redialing would drop an in-flight turn for nothing.

```ts
window.addEventListener("omnia:app-resume", () => {
  void refreshSessions()
  void refreshMessages()
})
```

## Deep links

The manifest accepts relay-per-QR pairing links (no cloud default):

- `https://<relay>/pair/*`
- `omnia://pair/*`

`installDeepLinks()` dispatches `omnia:deep-link` on `window`:

- Detail: `{ url: string, source: "launch" | "open" }`
- `source: "launch"` is sent once for the cold-start URL (after the first frame,
  so an `onMount` listener can catch it).
- `source: "open"` is sent for a link that arrives while the app is running.

For code that wants the launch URL directly, call `getInitialUrl()` from
`src/platform/deep-links.ts`. It is one-shot: the first caller gets the launch
URL, later callers get `undefined`. If both APIs are used, dedupe on the URL.

## Local network

`ensureLocalNetwork()` in `src/capacitor.ts` is the JS side of the
`LocalNetwork` plugin. It returns `true` on web and on Android versions that do
not define `android.permission.ACCESS_LOCAL_NETWORK`; on Android 17 it requests
the runtime grant before signaling opens the LAN socket.
