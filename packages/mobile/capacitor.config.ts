import type { CapacitorConfig } from "@capacitor/cli"

// The renderer is the same bundle the desktop ships. `http` on localhost keeps
// the page in a secure context for camera/microphone while still allowing the
// LAN signaling request to the desktop's HTTP pairing endpoint.
const config: CapacitorConfig = {
  appId: "io.omnia.mobile.dev",
  appName: "Omnia",
  webDir: "www",
  server: {
    androidScheme: "http",
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
  },
  plugins: {
    // The app draws edge to edge and pads with safe-area insets. `native`
    // handles the WebView < 140 safe-area bug; the hint prevents a launch jump
    // because index.html already uses viewport-fit=cover.
    SystemBars: {
      insetsHandling: "native",
      initialViewportFitValueHint: "cover",
      style: "DEFAULT",
    },
  },
}

export default config
