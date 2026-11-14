import {
  createDesktop,
  currentDesktop,
  desktopCapabilities,
  focusDesktop,
  listDesktops,
  moveWindowToDesktop,
  runOnDesktop,
  switchDesktop,
} from "@opencode-ai/omnia/computer-use/desktop-session"
import type {
  DesktopCapabilities,
  DesktopDriverKind,
  DesktopInfo,
  DesktopOperation,
  DesktopRunResult,
} from "@opencode-ai/omnia/computer-use/desktop-session"

// Desktop 2 surface for the desktop main process. The operations live in the
// Omnia package so the server, a remote runtime, and Electron all use the same
// platform drivers and the same fail-closed rules. This module only re-exports
// them with names the main process can import without reaching into a deep
// module path.
export const DesktopSession = {
  listDesktops,
  createDesktop,
  switchDesktop,
  moveWindowToDesktop,
  focusDesktop,
  currentDesktop,
  runOnDesktop,
  desktopCapabilities,
}

export type {
  DesktopCapabilities,
  DesktopDriverKind,
  DesktopInfo,
  DesktopOperation,
  DesktopRunResult,
}
