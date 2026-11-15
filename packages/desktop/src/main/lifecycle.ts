/**
 * Closing the last window must not end the process while a tray icon can bring
 * it back: the sidecar owns scheduled agent runs and only lives as long as this
 * process. macOS already keeps apps alive after their windows close, so its
 * dock icon remains the way back in even when the tray could not be created.
 */
export function shouldQuitOnWindowAllClosed(input: { platform: NodeJS.Platform; trayAvailable: boolean }) {
  if (input.platform === "darwin") return false
  return !input.trayAvailable
}
