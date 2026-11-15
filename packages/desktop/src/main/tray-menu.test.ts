import { describe, expect, test } from "bun:test"
import { DESKTOP_NATIVE_ENGLISH } from "@opencode-ai/app/i18n/desktop-native"
import { TRAY_LABEL_KEYS, trayMenuTemplate } from "./tray-menu"

describe("tray menu", () => {
  test("uses native labels for every action", () => {
    const template = trayMenuTemplate({
      translate: (key) => DESKTOP_NATIVE_ENGLISH[key],
      show: () => undefined,
      newSession: () => undefined,
      quit: () => undefined,
    })

    expect(template.map((item) => item.label)).toEqual([
      "Show Omnia",
      "New Session",
      undefined,
      "Quit Omnia",
    ])
    expect(template[2]?.type).toBe("separator")
  })

  test("wires each label to its action", () => {
    const calls: string[] = []
    const template = trayMenuTemplate({
      translate: (key) => DESKTOP_NATIVE_ENGLISH[key],
      show: () => calls.push("show"),
      newSession: () => calls.push("new-session"),
      quit: () => calls.push("quit"),
    })

    for (const item of template) item.click?.(undefined as never, undefined as never, undefined as never)
    expect(calls).toEqual(["show", "new-session", "quit"])
  })

  test("every label key exists in the shipped English bundle", () => {
    for (const key of Object.values(TRAY_LABEL_KEYS)) {
      expect(DESKTOP_NATIVE_ENGLISH[key]).toBeTruthy()
    }
  })
})
