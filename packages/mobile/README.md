# Omnia Mobile

The phone is a renderer, not a second agent. Sessions, tools, files, permissions, and the scheduler stay on the paired desktop. The app talks to that desktop over a WebRTC data channel, with the same HTTP/SSE/WebSocket semantics as the desktop renderer.

## Stack

- SolidJS + Vite, wrapped by Capacitor Android.
- WebRTC data channel with QR pairing. LAN pairing uses a short-lived signaling token; remote pairing uses a relay URL supplied by the desktop QR (`relay-per-QR`). There is no cloud relay default.
- On-device voice transcription with the bundled Whistle/Cactus WASM. No cloud STT.
- Design contract: `DESIGN.md`; QA notes: `DESIGN_QA.md`.

## Build

```bash
cd packages/mobile
bun install
bun run build
bun run copy
bunx cap sync android
cd android
JAVA_HOME=$HOME/android-dev/jdk21/Contents/Home \
ANDROID_HOME=$HOME/Library/Android/sdk \
./gradlew assembleDebug
```

The debug APK is `android/app/build/outputs/apk/debug/app-debug.apk`.

## Pair

1. Open Omnia on the desktop.
2. Choose **Connect phone** in the titlebar.
3. Scan the QR with the phone, or paste the pairing link.
4. Allow camera and local-network access when Android asks.

The pairing is stored on the phone. Reopening the app reconnects to the same desktop without showing the QR setup screen. If the desktop restarts and rotates its pairing token, unlink and pair again.

## Relay pairing

The relay endpoints live in `packages/omnia/src/server/pair-relay.ts`. Remote pairing links always name their own relay (`https://<relay>/pair/...` or `omnia://pair/remote?id=<id>&relay=<relay>`); the phone has no cloud default and falls back to the LAN QR. See `docs/pair-relay.md` for the contract.

## Settings

Mobile-only settings: local workspace/account, paired devices and unlink, WebRTC connection/reconnect/copy link, appearance, voice preferences, notifications, licenses, diagnostics, and privacy. Desktop provider keys and computer-use permissions stay on the desktop.

## Known limitations

- The production relay is in-memory; multi-instance deployments need sticky routing or a shared store.
- Android 17 local-network access is a runtime permission; denying it blocks LAN signaling until enabled in system settings.
- Markdown rendering is intentionally lightweight (no tables or images).
- The voice model is bundled (~16 MB) and runs locally; first load may take a moment on slower phones.
