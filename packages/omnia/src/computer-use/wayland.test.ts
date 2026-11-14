import { describe, expect, test } from "bun:test"
import {
  buildLinuxDesktopCapabilityReport,
  describeCapability,
  detectCompositor,
  type LinuxProbeResult,
} from "./wayland"
import { captureWithPortal, parsePortalScreenshotOutput } from "./wayland-portal"

function probe(overrides: Partial<LinuxProbeResult> = {}): LinuxProbeResult {
  return {
    session: "wayland",
    compositor: "kwin",
    desktop: "KDE",
    tools: { grim: false, spectacle: false, ydotool: false, wtype: false, wmctrl: false, xdotool: false, ffmpeg: false },
    portals: { screenshot: true, remoteDesktop: true, inputCapture: true },
    kwinScripting: true,
    atspi: true,
    ...overrides,
  }
}

describe("compositor detection", () => {
  test("identifies KDE, GNOME, Sway, Hyprland, and unknown sessions", () => {
    expect(detectCompositor({ XDG_CURRENT_DESKTOP: "KDE" })).toBe("kwin")
    expect(detectCompositor({ XDG_CURRENT_DESKTOP: "plasma" })).toBe("kwin")
    expect(detectCompositor({ KDE_FULL_SESSION: "true" })).toBe("kwin")
    expect(detectCompositor({ XDG_CURRENT_DESKTOP: "GNOME" })).toBe("gnome")
    expect(detectCompositor({ XDG_CURRENT_DESKTOP: "sway", SWAYSOCK: "/run/user/1000/sway.sock" })).toBe("sway")
    expect(detectCompositor({ HYPRLAND_INSTANCE_SIGNATURE: "abc" })).toBe("hyprland")
    expect(detectCompositor({ XDG_CURRENT_DESKTOP: "X-Cinnamon" })).toBe("other")
    expect(detectCompositor({})).toBe("unknown")
  })
})

describe("Linux desktop capability report", () => {
  test("prefers the portal for capture and reports KWin focus/desktops", () => {
    const report = buildLinuxDesktopCapabilityReport(probe())
    expect(report.capture.status).toBe("available")
    expect(report.capture.backend).toBe("portal-screenshot")
    expect(report.capture.detail).toContain("portal-screenshot")
    expect(report.pointer.status).toBe("degraded")
    expect(report.pointer.backend).toBe("portal-remote-desktop")
    expect(report.keyboard.status).toBe("degraded")
    expect(report.keyboard.backend).toBe("portal-remote-desktop")
    expect(report.windowFocus.status).toBe("available")
    expect(report.windowFocus.backend).toBe("kwin-scripting")
    expect(report.virtualDesktops.status).toBe("available")
    expect(report.virtualDesktops.backend).toBe("kwin-scripting")
  })

  test("reports an active portal input session as available", () => {
    const report = buildLinuxDesktopCapabilityReport(
      probe({ portalInputActive: true, tools: { ...probe().tools, ydotool: false } }),
    )
    expect(report.pointer).toMatchObject({ status: "available", backend: "portal-remote-desktop" })
    expect(report.keyboard).toMatchObject({ status: "available", backend: "portal-remote-desktop" })
  })

  test("does not claim capture when only ffmpeg exists on Wayland", () => {
    const report = buildLinuxDesktopCapabilityReport(
      probe({
        portals: { screenshot: false, remoteDesktop: false, inputCapture: false },
        tools: { grim: false, spectacle: false, ydotool: false, wtype: false, wmctrl: false, xdotool: false, ffmpeg: true },
      }),
    )
    expect(report.capture.status).toBe("unavailable")
    expect(report.capture.reason).toContain("XWayland")
    expect(report.notes.some((note) => note.includes("x11grab"))).toBe(true)
  })

  test("GNOME Wayland refuses virtual desktops and does not borrow wmctrl", () => {
    const report = buildLinuxDesktopCapabilityReport(
      probe({
        compositor: "gnome",
        kwinScripting: false,
        portals: { screenshot: false, remoteDesktop: false, inputCapture: false },
        tools: { grim: true, spectacle: false, ydotool: false, wtype: true, wmctrl: true, xdotool: true, ffmpeg: true },
      }),
    )
    expect(report.capture).toMatchObject({ status: "available", backend: "grim" })
    expect(report.virtualDesktops.status).toBe("unavailable")
    expect(report.virtualDesktops.reason).toContain("GNOME Wayland")
    expect(report.windowFocus.status).toBe("degraded")
    expect(report.pointer.status).toBe("unavailable")
    expect(report.keyboard).toMatchObject({ status: "degraded", backend: "wtype" })
  })

  test("X11 uses wmctrl desktops and xprop-verified focus", () => {
    const report = buildLinuxDesktopCapabilityReport(
      probe({
        session: "x11",
        compositor: "other",
        portals: { screenshot: false, remoteDesktop: false, inputCapture: false },
        kwinScripting: false,
        tools: { grim: false, spectacle: false, ydotool: false, wtype: false, wmctrl: true, xdotool: false, ffmpeg: true },
      }),
    )
    expect(report.capture).toMatchObject({ status: "available", backend: "ffmpeg" })
    expect(report.pointer.status).toBe("available")
    expect(report.keyboard.status).toBe("available")
    expect(report.windowFocus.backend).toBe("x11-ewmh")
    expect(report.virtualDesktops).toMatchObject({ status: "available", backend: "wmctrl" })
  })

  test("describes the backend next to the verdict", () => {
    const report = buildLinuxDesktopCapabilityReport(probe())
    expect(describeCapability(report.capture)).toStartWith("available (portal-screenshot)")
  })
})

describe("Screenshot portal helper", () => {
  test("parses a successful capture result", async () => {
    const captured = await captureWithPortal({
      path: "/tmp/example.png",
      runner: async () => ({
        stdout: '{"ok":true,"path":"/tmp/example.png","uri":"file:///tmp/example.png"}\n',
        stderr: "",
      }),
    })
    expect(captured).toEqual({
      ok: true,
      backend: "portal-screenshot",
      path: "/tmp/example.png",
      uri: "file:///tmp/example.png",
    })
  })

  test("surfaces a denial instead of inventing a path", () => {
    expect(
      parsePortalScreenshotOutput('{"ok":false,"error":"Screenshot portal response code 1 (permission denied or cancelled)"}'),
    ).toEqual({
      ok: false,
      backend: "portal-screenshot",
      error: "Screenshot portal response code 1 (permission denied or cancelled)",
    })
    expect(parsePortalScreenshotOutput("not json")).toMatchObject({ ok: false })
  })
})
