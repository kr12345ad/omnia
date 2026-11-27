import { plugin } from "bun"
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import type { MenuItemConstructorOptions } from "electron"
import {
  createDesktopNativeBundle,
  DESKTOP_NATIVE_ENGLISH,
  type DesktopNativeKey,
} from "@opencode-ai/app/i18n/desktop-native"
import { fakeElectron as sharedElectron } from "../../test-support/electron"

// Keep the shared menu and native translations real; substitute the Electron
// boundary and browser opener so choosing a menu item cannot launch anything.
type Item = MenuItemConstructorOptions
const installed: Item[][] = []
const trigger = mock((_id: string) => undefined)
// The shared substitution supplies every other Electron member, so a module
// that binds this registration still finds app paths, safe storage, and the
// handler record. Only the menu surface is this suite's.
const electron = {
  ...sharedElectron,
  app: { ...sharedElectron.app, isPackaged: false },
  Menu: {
    buildFromTemplate: (template: Item[]) => ({ template }),
    setApplicationMenu: (menu: { template: Item[] }) => installed.push(menu.template),
  },
}
plugin({
  name: "omnia-menu-electron",
  setup(build) {
    build.module("electron", () => ({ exports: { ...electron, default: electron }, loader: "object" }))
  },
})
mock.module("./windows", () => ({
  openExternalURL: () => undefined,
  createMainWindow: () => undefined,
  updateTitlebar: () => undefined,
}))

const { createMenu } = await import("./menu")
const { setNativeTranslations } = await import("./native-translations")
const deps = { trigger, checkForUpdates: () => undefined, relaunch: () => undefined }
const platform = process.platform
const english = createDesktopNativeBundle("en", (key) => DESKTOP_NATIVE_ENGLISH[key])
const copy = (key: DesktopNativeKey) => DESKTOP_NATIVE_ENGLISH[key]

function submenu(item: Item | undefined): Item[] {
  return Array.isArray(item?.submenu) ? item.submenu : []
}

function entries(item: Item): Item[] {
  return [item, ...submenu(item).flatMap(entries)]
}

function render(os = "darwin") {
  Object.defineProperty(process, "platform", { value: os, configurable: true })
  createMenu(deps)
  const template = installed.at(-1)
  if (!template) throw new Error("No menu installed")
  return template
}

function click(item: Item | undefined) {
  if (!item?.click) throw new Error("Missing menu action")
  item.click(undefined as never, undefined as never, undefined as never)
}

beforeEach(() => {
  installed.length = 0
  trigger.mockClear()
  setNativeTranslations(english)
})
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform, configurable: true })
})

describe("no Account navigation", () => {
  test("omits the Account entry and its command on every platform", () => {
    for (const os of ["darwin", "win32", "linux"]) {
      trigger.mockClear()
      const template = render(os)
      const labels = template.flatMap(entries).map((item) => item.label)
      expect(labels).not.toContain("Account")
      for (const item of template.flatMap(entries)) {
        if (item.click === undefined) continue
        click(item)
      }
      expect(trigger.mock.calls.map((call) => call[0])).not.toContain("settings.account")
    }
  })

  test("ignores a translated Account label instead of rendering it", () => {
    setNativeTranslations({ locale: "de", messages: { ...english.messages, "desktop.menu.account": "Konto" } })
    for (const os of ["darwin", "win32", "linux"]) {
      const labels = render(os)
        .flatMap(entries)
        .map((item) => item.label)
      expect(labels).not.toContain("Konto")
    }
  })

  test("installs navigation immediately, with billing actions and notices owned by the Settings page", () => {
    const labels = render()
      .flatMap(entries)
      .map((item) => item.label)
    expect(installed).toHaveLength(1)
    for (const key of [
      "desktop.menu.upgradePro",
      "desktop.menu.upgradeBusiness",
      "desktop.menu.manageBilling",
      "desktop.billing.signedOut",
      "desktop.billing.notConfigured",
      "desktop.billing.unreachable",
    ] as const) {
      // Removed billing copy resolves to undefined; it cannot appear in a
      // menu either way, so only present labels are asserted absent.
      const label = copy(key)
      if (label === undefined) continue
      expect(labels).not.toContain(label)
    }
  })

  test("keeps the ordinary Settings command and platform accelerator", () => {
    for (const [os, accelerator] of [
      ["darwin", "Cmd+,"],
      ["win32", "Ctrl+,"],
      ["linux", "Ctrl+,"],
    ]) {
      trigger.mockClear()
      const template = render(os)
      const settings = template.flatMap(entries).find((item) => item.label === copy("desktop.menu.settings"))
      expect(settings?.accelerator).toBe(accelerator)
      click(settings)
      expect(trigger.mock.calls).toEqual([["settings.open"]])
    }
  })

  test("builds a Windows template with valid labels and no Command accelerators", () => {
    const template = render("win32")
    for (const item of template.flatMap(entries)) {
      if (item.type === "separator" || item.role !== undefined) continue
      expect(typeof item.label === "string" && item.label.length > 0).toBe(true)
    }
    expect(template.length).toBeGreaterThan(1)
    expect(JSON.stringify(template)).not.toContain("Cmd+")
  })
})
