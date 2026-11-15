import { describe, expect, test } from "bun:test"
import { shouldQuitOnWindowAllClosed } from "./lifecycle"

describe("window-all-closed lifecycle", () => {
  test("keeps running with a tray on every platform", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(shouldQuitOnWindowAllClosed({ platform, trayAvailable: true })).toBe(false)
    }
  })

  test("keeps macOS running without a tray because the dock remains", () => {
    expect(shouldQuitOnWindowAllClosed({ platform: "darwin", trayAvailable: false })).toBe(false)
  })

  test("quits on windowed platforms when the tray could not be created", () => {
    expect(shouldQuitOnWindowAllClosed({ platform: "win32", trayAvailable: false })).toBe(true)
    expect(shouldQuitOnWindowAllClosed({ platform: "linux", trayAvailable: false })).toBe(true)
  })
})
