import { describe, expect, test } from "bun:test"
import { rm } from "node:fs/promises"
import { detectSessionType } from "../daemon/wayland"
import { createLinuxBackend } from "../cua/backends/linux"
import { probeLinuxDesktopCapabilities } from "./wayland"
import { WaylandPortalInput } from "./wayland-portal"

// Wayland smoke/harness. The capability assertions are read-only and safe in a
// headless CI: no display is required, no pointer moves, no files are written.
// The capture trial is opt-in (OMNIA_WAYLAND_SMOKE=1) because the compositor
// may show a permission dialog. The input trial is separately armed with
// OMNIA_WAYLAND_SMOKE_INPUT=1 and only starts/ends a consented portal session
// without injecting an event.

const linux = process.platform === "linux"
const session = detectSessionType()
const wayland = session === "wayland"
const describeLinux = linux ? describe : describe.skip
const smokeCapture = wayland && process.env.OMNIA_WAYLAND_SMOKE === "1"
const smokeInput = wayland && process.env.OMNIA_WAYLAND_SMOKE_INPUT === "1"

describeLinux("Wayland capability smoke", () => {
  test("the report is internally consistent with the live session", async () => {
    const report = await probeLinuxDesktopCapabilities()
    expect(report.platform).toBe("linux")
    expect(report.session).toBe(session)
    if (report.capture.backend !== undefined) {
      expect(["portal-screenshot", "grim", "spectacle", "ffmpeg"]).toContain(report.capture.backend)
    }
    if (report.capture.status === "unavailable") expect(report.capture.backend).toBeUndefined()
    if (report.pointer.backend !== undefined) {
      expect(["portal-remote-desktop", "ydotool", "xtest"]).toContain(report.pointer.backend)
    }
    if (report.keyboard.backend !== undefined) {
      expect(["portal-remote-desktop", "ydotool", "wtype", "at-spi", "xtest"]).toContain(report.keyboard.backend)
    }
    if (report.windowFocus.backend !== undefined) {
      expect(["kwin-scripting", "at-spi", "x11-ewmh"]).toContain(report.windowFocus.backend)
    }
    if (report.session === "wayland" && report.compositor === "gnome") {
      // The current host is GNOME Wayland: virtual desktops must be refused,
      // not silently performed through wmctrl against XWayland.
      expect(report.virtualDesktops.status).toBe("unavailable")
    }
  })

  test.skipIf(!smokeCapture)("captures a real frame through the selected backend", async () => {
    const backend = createLinuxBackend({ session, accessibility: false })
    const path = `/tmp/omnia-wayland-smoke-${process.pid}.png`
    try {
      const captured = await backend.capture()
      expect(captured.ok).toBe(true)
      if (!captured.ok || captured.path === undefined) throw new Error(captured.error ?? "capture returned no path")
      const bytes = new Uint8Array(await Bun.file(captured.path).arrayBuffer())
      expect(bytes.slice(0, 8)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      expect(bytes.byteLength).toBeGreaterThan(100)
      await rm(captured.path, { force: true })
    } finally {
      await backend.dispose()
      await rm(path, { force: true })
    }
  })

  test.skipIf(!smokeInput)("opens and closes a RemoteDesktop portal session", async () => {
    const input = new WaylandPortalInput()
    try {
      const started = await input.start()
      expect(started.ok).toBe(true)
      expect(input.active).toBe(true)
    } finally {
      await input.dispose()
    }
  })

  test("reports why the live trials were skipped", () => {
    if (!wayland) {
      expect(session).not.toBe("wayland")
      return
    }
    if (!smokeCapture) expect(process.env.OMNIA_WAYLAND_SMOKE).not.toBe("1")
    if (!smokeInput) expect(process.env.OMNIA_WAYLAND_SMOKE_INPUT).not.toBe("1")
  })
})
