import { execFile } from "node:child_process"
import { detectSessionType, type LinuxSessionType } from "../daemon/wayland"

// Structured, honest capability reporting for Linux desktops. The UI must be
// able to say what actually works on this session instead of inferring it from
// the platform name: a Wayland session with no screenshot portal, grim, or
// input daemon is not the same machine as a KDE Wayland session with KWin
// scripting and ydotool installed.

export type LinuxCompositor = "kwin" | "gnome" | "sway" | "hyprland" | "other" | "unknown"

export type CapabilityStatus = "available" | "degraded" | "unavailable"

export interface CapabilityEntry {
  readonly status: CapabilityStatus
  readonly backend?: string
  readonly reason: string
  // Human-readable one-line detail for status surfaces. Includes the backend
  // when one was selected so a UI can render it without re-reading `backend`.
  readonly detail: string
  // The commands/interfaces this verdict was derived from. Keeping the probe
  // list makes a stale report auditable instead of a bare boolean.
  readonly checked: readonly string[]
}

export interface LinuxDesktopCapabilityReport {
  readonly platform: "linux"
  readonly session: LinuxSessionType
  readonly compositor: LinuxCompositor
  readonly desktop: string | undefined
  readonly capture: CapabilityEntry
  readonly pointer: CapabilityEntry
  readonly keyboard: CapabilityEntry
  readonly windowFocus: CapabilityEntry
  readonly windowEnumeration: CapabilityEntry
  readonly virtualDesktops: CapabilityEntry
  readonly accessibility: CapabilityEntry
  readonly notes: readonly string[]
}

export interface LinuxToolPresence {
  readonly grim: boolean
  readonly spectacle: boolean
  readonly ydotool: boolean
  readonly wtype: boolean
  readonly wmctrl: boolean
  readonly xdotool: boolean
  readonly ffmpeg: boolean
}

export interface LinuxPortalPresence {
  readonly screenshot: boolean
  readonly remoteDesktop: boolean
  readonly inputCapture: boolean
}

export interface LinuxProbeResult {
  readonly session: LinuxSessionType
  readonly compositor: LinuxCompositor
  readonly desktop?: string
  readonly tools: LinuxToolPresence
  readonly portals: LinuxPortalPresence
  readonly kwinScripting: boolean
  readonly atspi: boolean
  readonly portalInputActive?: boolean
}

export interface CapabilityProbeRunnerResult {
  readonly stdout: string
  readonly stderr: string
}

export type CapabilityProbeRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
  env?: Record<string, string>,
) => Promise<CapabilityProbeRunnerResult>

export function defaultCapabilityProbeRunner(
  file: string,
  args: readonly string[],
  timeoutMs: number,
  env?: Record<string, string>,
): Promise<CapabilityProbeRunnerResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        if (error) reject(error)
        else resolve({ stdout: String(stdout), stderr: String(stderr) })
      },
    )
  })
}

const PROBE_TIMEOUT_MS = 3000

export function detectCompositor(env: Record<string, string | undefined> = process.env): LinuxCompositor {
  const desktop = env.XDG_CURRENT_DESKTOP?.toLowerCase() ?? ""
  const sessionDesktop = env.XDG_SESSION_DESKTOP?.toLowerCase() ?? ""
  if (desktop.includes("kde") || desktop.includes("plasma") || sessionDesktop.includes("kde")) return "kwin"
  if (env.KDE_FULL_SESSION === "true") return "kwin"
  if (desktop.includes("gnome") || sessionDesktop.includes("gnome")) return "gnome"
  if (env.SWAYSOCK !== undefined && env.SWAYSOCK.length > 0) return "sway"
  if (env.HYPRLAND_INSTANCE_SIGNATURE !== undefined) return "hyprland"
  if (desktop.length > 0) return "other"
  return "unknown"
}

function entry(
  status: CapabilityStatus,
  reason: string,
  checked: readonly string[],
  backend?: string,
): CapabilityEntry {
  return {
    status,
    ...(backend === undefined ? {} : { backend }),
    reason,
    detail: backend === undefined ? reason : `${backend}: ${reason}`,
    checked,
  }
}

// Pure assembly of the report, so the selection rules can be tested without a
// desktop. Calls that depend on a live session (a consent-bound portal input
// session) arrive as `portalInputActive`.
export function buildLinuxDesktopCapabilityReport(input: LinuxProbeResult): LinuxDesktopCapabilityReport {
  const wayland = input.session === "wayland"
  const x11 = input.session === "x11"
  const tools = input.tools
  const portals = input.portals
  const notes: string[] = []
  const checkedTools = ["grim", "spectacle", "ydotool", "wtype", "wmctrl", "xdotool", "ffmpeg"].filter(
    (name) => tools[name as keyof LinuxToolPresence],
  )
  const checked = ["which", "gdbus introspect org.freedesktop.portal.Desktop", "gdbus introspect org.kde.KWin /Scripting", "python3 -c import pyatspi"]

  const capture: CapabilityEntry = wayland
    ? portals.screenshot
      ? entry("available", "Screen capture goes through org.freedesktop.portal.Screenshot; the desktop may ask the user to confirm.", checked, "portal-screenshot")
      : tools.grim
        ? entry("available", "Screen capture uses grim output capture.", checked, "grim")
        : tools.spectacle
          ? entry("available", "Screen capture uses Spectacle background capture.", checked, "spectacle")
          : entry(
              "unavailable",
              "No Wayland capture backend: the Screenshot portal is not exported and grim/spectacle are not installed. X11 grab tools (ffmpeg x11grab) are not used under Wayland because they only see XWayland.",
              checked,
            )
    : x11
      ? tools.spectacle || tools.grim || tools.ffmpeg
        ? entry(
            "available",
            "Screen capture uses the first installed X11-compatible backend (spectacle/grim/ffmpeg).",
            checked,
            tools.spectacle ? "spectacle" : tools.grim ? "grim" : "ffmpeg",
          )
        : entry("unavailable", "No screen capture backend is installed (spectacle, grim, or ffmpeg).", checked)
      : entry("unavailable", "The session type is unknown, so no capture backend can be selected.", checked)

  const pointer: CapabilityEntry = wayland
    ? input.portalInputActive
      ? entry("available", "Pointer input is delivered through an active RemoteDesktop portal session.", checked, "portal-remote-desktop")
      : portals.remoteDesktop
        ? entry(
            "degraded",
            "The RemoteDesktop portal is available but a session is not active; the first pointer action must obtain user consent. ydotool is not required.",
            checked,
            "portal-remote-desktop",
          )
        : tools.ydotool
          ? entry("available", "Pointer input uses ydotool and its daemon.", checked, "ydotool")
          : entry(
              "unavailable",
              "No Wayland pointer backend: the RemoteDesktop portal is unavailable and ydotool is not installed. X11 XTest is never used under Wayland.",
              checked,
            )
    : x11
      ? entry("available", "Pointer input uses XTest through the accessibility helper or the X11 driver.", checked, "xtest")
      : entry("unavailable", "The session type is unknown, so pointer input cannot be selected.", checked)

  const keyboard: CapabilityEntry = wayland
    ? input.portalInputActive
      ? entry("available", "Keyboard input is delivered through an active RemoteDesktop portal session.", checked, "portal-remote-desktop")
      : portals.remoteDesktop
        ? entry(
            "degraded",
            "The RemoteDesktop portal can deliver keyboard input after a one-time user consent; absent consent, AT-SPI key events remain the fallback.",
            checked,
            "portal-remote-desktop",
          )
        : tools.ydotool
          ? entry("available", "Keyboard input uses ydotool and its daemon.", checked, "ydotool")
          : tools.wtype
            ? entry("degraded", "Text input uses wtype; wtype cannot express every named hotkey.", checked, "wtype")
            : input.atspi
              ? entry("degraded", "Keyboard input falls back to AT-SPI key events; toolkits that ignore synthetic events will not receive text.", checked, "at-spi")
              : entry(
                  "unavailable",
                  "No Wayland keyboard backend: install ydotool or wtype, enable accessibility, or grant a RemoteDesktop portal session.",
                  checked,
                )
    : x11
      ? entry("available", "Keyboard input uses XTest.", checked, "xtest")
      : entry("unavailable", "The session type is unknown, so keyboard input cannot be selected.", checked)

  const windowFocus: CapabilityEntry = wayland
    ? input.compositor === "kwin" && input.kwinScripting
      ? entry("available", "Window focus is requested through KWin's org.kde.KWin scripting DBus interface and verified against the active window.", checked, "kwin-scripting")
      : input.atspi
        ? entry(
            "degraded",
            "AT-SPI can activate a toolkit window but cannot prove the compositor moved focus. Use KWin scripting for verified focus.",
            checked,
            "at-spi",
          )
        : entry("unavailable", "Neither KWin scripting nor AT-SPI is available, so window focus cannot be requested.", checked)
    : x11
      ? entry("available", "Window focus uses _NET_ACTIVE_WINDOW and is verified by the window manager.", checked, "x11-ewmh")
      : entry("unavailable", "The session type is unknown, so window focus cannot be selected.", checked)

  const windowEnumeration: CapabilityEntry = wayland
    ? input.compositor === "kwin" && input.kwinScripting
      ? entry("available", "Window enumeration uses KWin's windowList, with AT-SPI as a secondary source.", checked, "kwin-scripting")
      : input.atspi
        ? entry("degraded", "Window enumeration relies on AT-SPI; native clients that do not register are invisible.", checked, "at-spi")
        : entry("unavailable", "No Wayland window enumeration source is available.", checked)
    : x11
      ? entry("available", "Window enumeration uses the X11 client list and AT-SPI.", checked, "x11-ewmh")
      : entry("unavailable", "The session type is unknown, so window enumeration cannot be selected.", checked)

  const virtualDesktops: CapabilityEntry = wayland
    ? input.compositor === "kwin" && input.kwinScripting
      ? entry("available", "Virtual desktops use KWin's workspace.desktops API through org.kde.KWin scripting.", checked, "kwin-scripting")
      : input.compositor === "gnome"
        ? entry(
            "unavailable",
            "GNOME Wayland exposes no supported virtual-desktop API without a shell extension or portal with that capability; refuse instead of switching the user's desktop.",
            checked,
          )
        : entry(
            "unavailable",
            "This compositor exposes no supported virtual-desktop API. Install a compositor-specific bridge instead of falling back to X11 wmctrl.",
            checked,
          )
    : x11
      ? tools.wmctrl
        ? entry("available", "Virtual desktops use wmctrl's EWMH desktop support.", checked, "wmctrl")
        : entry("unavailable", "Virtual desktop management on X11 requires wmctrl, which is not installed.", checked)
      : entry("unavailable", "The session type is unknown, so virtual desktops cannot be selected.", checked)

  const accessibility: CapabilityEntry = input.atspi
    ? entry("available", "AT-SPI exposes the accessibility tree and semantic actions.", checked, "at-spi")
    : entry("unavailable", "pyatspi is not available; snapshots and semantic actions are unavailable.", checked)

  if (wayland && tools.ffmpeg) notes.push("ffmpeg is installed but x11grab is not a Wayland capture path; it only captures XWayland.")
  if (wayland && input.compositor === "gnome") notes.push("GNOME Wayland virtual desktops are intentionally unsupported; the agent must not move the user's desktop.")
  if (wayland && tools.ydotool) notes.push("ydotool requires its daemon to be running and access to /dev/uinput.")
  if (input.portalInputActive) notes.push("A RemoteDesktop portal session is active; input is injected through the compositor, not XTest.")
  if (checkedTools.length === 0) notes.push("No optional Wayland helper tools were found on PATH.")

  return {
    platform: "linux",
    session: input.session,
    compositor: input.compositor,
    desktop: input.desktop,
    capture,
    pointer,
    keyboard,
    windowFocus,
    windowEnumeration,
    virtualDesktops,
    accessibility,
    notes,
  }
}

export interface LinuxCapabilityProbeOptions {
  readonly env?: Record<string, string | undefined>
  readonly runner?: CapabilityProbeRunner
  readonly session?: LinuxSessionType
  readonly compositor?: LinuxCompositor
  readonly timeoutMs?: number
  readonly portalInputActive?: boolean
}

export async function probeLinuxDesktopCapabilities(
  options: LinuxCapabilityProbeOptions = {},
): Promise<LinuxDesktopCapabilityReport> {
  const env = options.env ?? process.env
  const runner = options.runner ?? defaultCapabilityProbeRunner
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS
  const run = (file: string, args: readonly string[]) =>
    runner(file, args, timeoutMs, env as Record<string, string>).then(
      (result) => result.stdout,
      () => undefined,
    )
  const which = (tool: string) =>
    run("which", [tool]).then((output) => output !== undefined && output.trim().length > 0)
  const [grim, spectacle, ydotool, wtype, wmctrl, xdotool, ffmpeg] = await Promise.all([
    which("grim"),
    which("spectacle"),
    which("ydotool"),
    which("wtype"),
    which("wmctrl"),
    which("xdotool"),
    which("ffmpeg"),
  ])
  const portalOutput = await run("gdbus", [
    "introspect",
    "--session",
    "--dest",
    "org.freedesktop.portal.Desktop",
    "--object-path",
    "/org/freedesktop/portal/desktop",
  ])
  const kwinOutput = await run("gdbus", [
    "introspect",
    "--session",
    "--dest",
    "org.kde.KWin",
    "--object-path",
    "/Scripting",
  ])
  const atspi = await run("python3", ["-c", "import pyatspi"]).then((output) => output !== undefined)
  const session = options.session ?? detectSessionType(env)
  const compositor = options.compositor ?? detectCompositor(env)
  return buildLinuxDesktopCapabilityReport({
    session,
    compositor,
    ...(env.XDG_CURRENT_DESKTOP === undefined ? {} : { desktop: env.XDG_CURRENT_DESKTOP }),
    tools: { grim, spectacle, ydotool, wtype, wmctrl, xdotool, ffmpeg },
    portals: {
      screenshot: portalOutput !== undefined && portalOutput.includes("org.freedesktop.portal.Screenshot"),
      remoteDesktop:
        portalOutput !== undefined && portalOutput.includes("org.freedesktop.portal.RemoteDesktop"),
      inputCapture: portalOutput !== undefined && portalOutput.includes("org.freedesktop.portal.InputCapture"),
    },
    kwinScripting: kwinOutput !== undefined && /org\.kde\.kwin\.Scripting|org\.kde\.KWin\.Scripting|org\.kde\.kwin\.Script/i.test(kwinOutput),
    atspi,
    ...(options.portalInputActive === undefined ? {} : { portalInputActive: options.portalInputActive }),
  })
}

// One-line descriptions used by status surfaces. They name the backend so a
// user can tell "screenshot works through the portal" from "screenshot uses
// grim" without reading the whole report.
export function describeCapability(entry: CapabilityEntry): string {
  return entry.backend === undefined ? entry.reason : `${entry.status} (${entry.backend}): ${entry.reason}`
}
