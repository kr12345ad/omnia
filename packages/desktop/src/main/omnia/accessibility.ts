import { app, shell, systemPreferences } from "electron"
import { Cua } from "@opencode-ai/omnia"
import type { ComputerUseAccessibilityStatus } from "@opencode-ai/app/computer-use"

// Electron's own check and the helper's check can disagree. The helper is the
// process that actually reads the AX tree, so its answer decides whether
// snapshots work; Electron's answer only explains a disagreement.
function stateFor(
  trusted: boolean,
  systemTrusted: boolean,
  issue: Cua.DarwinAccessibilityIssue,
): ComputerUseAccessibilityStatus["state"] {
  if (trusted) return "granted"
  if (issue === "helper_unavailable" || issue === "unknown") return "unknown"
  if (systemTrusted) return "mismatch"
  if (issue === "unsigned_app" || issue === "adhoc_app") return "unsigned"
  return "denied"
}

export async function readAccessibilityPermission(): Promise<ComputerUseAccessibilityStatus> {
  if (process.platform !== "darwin") {
    return {
      state: "unsupported",
      trusted: false,
      promptable: false,
      reason: "Accessibility permission is only required on macOS.",
    }
  }
  const appPath = app.getPath("exe")
  const systemTrusted = systemPreferences.isTrustedAccessibilityClient(false)
  const helper = Cua.resolveDarwinAxHelperPath()
  if (helper === undefined) {
    return {
      state: "unknown",
      trusted: systemTrusted,
      promptable: false,
      appPath,
      reason:
        "The macOS Accessibility helper is not installed yet. Quit and reopen Omnia; if it still fails, reinstall the app.",
    }
  }
  const status = await Cua.readDarwinAccessibilityStatus({ helper, appPath })
  const issue = Cua.darwinAccessibilityIssue(status)
  const state = stateFor(status.trusted, systemTrusted, issue)
  const reason =
    state === "granted"
      ? "Accessibility access is granted for this app."
      : state === "mismatch"
        ? "Omnia is enabled in Accessibility, but the accessibility helper is still denied. Quit Omnia, remove the stale Omnia entry from System Settings > Privacy & Security > Accessibility, reopen the app, and enable it again."
        : Cua.darwinAccessibilityMessage(status)
  return {
    state,
    trusted: status.trusted,
    promptable:
      state === "denied" && status.app?.signed === true && status.app.valid === true && status.app.adhoc !== true,
    appPath,
    helperPath: helper,
    ...(status.app?.identifier === undefined ? {} : { identifier: status.app.identifier }),
    ...(status.app === undefined ? {} : { signed: status.app.signed, adhoc: status.app.adhoc === true }),
    reason,
  }
}

// Called only from an explicit user action. A build that cannot hold a grant
// is never prompted, because the dialog would reappear forever without ever
// making AX calls succeed.
export async function requestAccessibilityPermission(): Promise<ComputerUseAccessibilityStatus> {
  const before = await readAccessibilityPermission()
  if (before.state === "granted" || before.state === "unsupported" || !before.promptable) return before
  systemPreferences.isTrustedAccessibilityClient(true)
  return readAccessibilityPermission()
}

export async function openAccessibilitySettings(): Promise<boolean> {
  if (process.platform !== "darwin") return false
  await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
  return true
}
