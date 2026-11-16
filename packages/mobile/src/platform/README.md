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

## App lifecycle

`installLifecycle()` dispatches `omnia:app-state` on `window`:

- Detail: `{ active: boolean }`
- Informational only. Pause/resume never tears down the WebRTC transport, so an
  in-flight turn can finish and resume does not need to re-pair.
- System bar style is re-applied on resume.

## Deep links

The manifest accepts:

- `https://omnia.openfoodpantry.org/pair/*`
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
