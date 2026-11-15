import { afterEach, describe, expect, test } from "bun:test"
import { createDesktopNativeBundle, DESKTOP_NATIVE_ENGLISH } from "@opencode-ai/app/i18n/desktop-native"
import { nativeT, setNativeTranslations } from "./native-translations"

const english = createDesktopNativeBundle("en", (key) => DESKTOP_NATIVE_ENGLISH[key])

afterEach(() => {
  setNativeTranslations(english)
})

describe("native translations", () => {
  test("falls back to the shipped English copy when a bundle lacks a key", () => {
    setNativeTranslations({
      locale: "de",
      messages: { ...english.messages, "desktop.tray.show": undefined } as unknown as typeof english.messages,
    })

    expect(nativeT("desktop.tray.show")).toBe("Show Omnia")
  })
})
