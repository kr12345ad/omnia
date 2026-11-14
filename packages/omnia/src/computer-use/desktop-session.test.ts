import { describe, expect, test } from "bun:test"
import {
  createDesktop,
  createDesktopDriver,
  desktopCapabilities,
  desktopCapabilitiesFor,
  listDesktops,
  moveWindowToDesktop,
  parseWmctrlDesktops,
  parseWmctrlWindows,
  runOnDesktop,
  selectDesktopDriver,
  switchDesktop,
  type DesktopDriver,
  type DesktopInfo,
  type DesktopOperation,
} from "./desktop-session"

const desktops: DesktopInfo[] = [
  { id: "0", index: 0, name: "Main", current: true },
  { id: "1", index: 1, name: "Agent", current: false },
]

function fakeDriver(overrides: Partial<DesktopDriver> = {}): DesktopDriver {
  const driver: DesktopDriver = {
    kind: "x11-wmctrl",
    capabilities: () =>
      desktopCapabilitiesFor({ kind: "x11-wmctrl", available: true, reason: "test" }),
    list: async () => ({ ok: true, value: desktops }),
    create: async (name) => ({ ok: true, value: { id: "2", index: 2, name, current: false } }),
    switch: async (id) => {
      const target = desktops.find((desktop) => desktop.id === id)
      return target === undefined
        ? { ok: false, error: { code: "desktop_invalid_request", message: "missing" } }
        : { ok: true, value: { ...target, current: true } }
    },
    moveWindow: async () => ({ ok: true, value: undefined }),
    focus: async (id) => {
      const target = desktops.find((desktop) => desktop.id === id)
      return target === undefined
        ? { ok: false, error: { code: "desktop_invalid_request", message: "missing" } }
        : { ok: true, value: { ...target, current: true } }
    },
    current: async () => ({ ok: true, value: desktops[0]! }),
    ...overrides,
  }
  return driver
}

describe("desktop driver selection", () => {
  test("selects wmctrl on X11 and KWin scripting on KDE Wayland", () => {
    expect(
      selectDesktopDriver({
        session: "x11",
        compositor: "kwin",
        tools: { wmctrl: true, xdotool: true },
      }),
    ).toMatchObject({ kind: "x11-wmctrl", available: true })
    expect(
      selectDesktopDriver({
        session: "wayland",
        compositor: "kwin",
        tools: { wmctrl: false, xdotool: false },
        kwinScripting: true,
      }),
    ).toMatchObject({ kind: "kwin-scripting", available: true })
  })

  test("uses xdotool when wmctrl is absent and refuses X11 tools on Wayland", () => {
    expect(
      selectDesktopDriver({
        session: "x11",
        compositor: "kwin",
        tools: { wmctrl: false, xdotool: true },
      }),
    ).toMatchObject({ kind: "x11-xdotool", available: true })
    expect(
      selectDesktopDriver({
        session: "x11",
        compositor: "kwin",
        tools: { wmctrl: false, xdotool: false },
      }),
    ).toMatchObject({ kind: "unsupported", available: false })
    expect(
      selectDesktopDriver({
        session: "wayland",
        compositor: "gnome",
        tools: { wmctrl: true, xdotool: true },
      }),
    ).toMatchObject({ kind: "gnome-wayland", available: false })
    expect(
      selectDesktopDriver({
        session: "wayland",
        compositor: "sway",
        tools: { wmctrl: true, xdotool: true },
      }),
    ).toMatchObject({ kind: "unsupported", available: false })
  })

  test("never claims background action support", () => {
    for (const selection of [
      selectDesktopDriver({ session: "x11", compositor: "kwin", tools: { wmctrl: true, xdotool: true } }),
      selectDesktopDriver({
        session: "wayland",
        compositor: "kwin",
        tools: { wmctrl: false, xdotool: false },
        kwinScripting: true,
      }),
    ]) {
      expect(desktopCapabilitiesFor(selection).backgroundAction).toBe(false)
    }
  })
})

describe("wmctrl desktop parsing", () => {
  test("parses current marker and the last (name) column", () => {
    const output = [
      "0  * DG: 3840x1080  VP: 0,0  WA: 0,0 3840,1080  N/A  Main Workspace",
      "1  - DG: 3840x1080  VP: 0,0  WA: 0,0 3840,1080  N/A  Agent",
    ].join("\n")
    expect(parseWmctrlDesktops(output)).toEqual([
      { id: "0", index: 0, name: "Main Workspace", current: true },
      { id: "1", index: 1, name: "Agent", current: false },
    ])
  })

  test("names unnamed desktops from their index", () => {
    expect(parseWmctrlDesktops("2  - DG: 800x600  VP: 0,0  WA: 0,0 800,600  N/A")).toEqual([
      { id: "2", index: 2, name: "Desktop 3", current: false },
    ])
  })

  test("ignores malformed lines", () => {
    expect(parseWmctrlDesktops("not a desktop\n\n")).toEqual([])
  })

  test("parses window desktop assignments for move verification", () => {
    expect(
      parseWmctrlWindows(
        ["0x01a00007  1 host LibreOffice Calc — budget.ods", "0x01a00008 -1 host Sticky", "nonsense"].join("\n"),
      ),
    ).toEqual([
      { id: "0x01a00007", desktop: 1, title: "LibreOffice Calc — budget.ods" },
      { id: "0x01a00008", desktop: -1, title: "Sticky" },
    ])
  })
})

describe("desktop operations through an injected driver", () => {
  test("lists and validates names and ids before driver calls", async () => {
    const driver = fakeDriver()
    expect(await listDesktops({ driver })).toMatchObject({ ok: true })
    expect(await createDesktop("", { driver })).toMatchObject({
      ok: false,
      error: { code: "desktop_invalid_request" },
    })
    expect(await createDesktop("x".repeat(65), { driver })).toMatchObject({
      ok: false,
      error: { code: "desktop_invalid_request" },
    })
    expect(await switchDesktop("agent", { driver })).toMatchObject({
      ok: false,
      error: { code: "desktop_invalid_request" },
    })
    expect(await moveWindowToDesktop("budget.ods", "1", { driver })).toMatchObject({
      ok: false,
      error: { code: "desktop_invalid_request" },
    })
  })

  test("reports capability flags from the driver", async () => {
    const capabilities = await desktopCapabilities({ driver: fakeDriver() })
    expect(capabilities.list).toBe(true)
    expect(capabilities.moveWindow).toBe(true)
    expect(capabilities.backgroundAction).toBe(false)
  })

  test("runs on the current desktop and fails closed on another one", async () => {
    const driver = fakeDriver()
    let ran = 0
    const current = await runOnDesktop(
      {
        desktop: "0",
        run: async () => {
          ran += 1
          return "ok"
        },
      },
      { driver },
    )
    expect(current).toMatchObject({ ok: true, value: { switched: false, value: "ok" } })
    expect(ran).toBe(1)
    const other = await runOnDesktop(
      {
        desktop: "1",
        run: async () => {
          ran += 1
          return "wrong"
        },
      },
      { driver },
    )
    expect(other).toMatchObject({
      ok: false,
      error: { code: "desktop_background_action_unsupported" },
    })
    expect(ran).toBe(1)
  })

  test("reports an unknown desktop instead of switching anywhere", async () => {
    const result = await runOnDesktop({ desktop: "9", run: async () => "no" }, { driver: fakeDriver() })
    expect(result).toMatchObject({ ok: false, error: { code: "desktop_invalid_request" } })
  })
})

describe("default driver selection is honest about this host", () => {
  test("creates a driver whose capability flags match its kind", async () => {
    const driver = await createDesktopDriver({ session: "wayland", compositor: "gnome", runner: async () => ({ stdout: "", stderr: "" }) })
    const capabilities = driver.capabilities()
    expect(capabilities.kind).toBe("gnome-wayland")
    expect(capabilities.list).toBe(false)
    const result: DesktopOperation<DesktopInfo[]> = await listDesktops({ driver })
    expect(result).toMatchObject({ ok: false, error: { code: "desktop_unsupported" } })
  })

  test("KWin lists UUID-addressed desktops and windows through scripting", async () => {
    const runner = async (file: string, args: readonly string[]) => {
      if (file === "gdbus") return { stdout: "interface org.kde.kwin.Scripting", stderr: "" }
      if (file === "python3" && String(args[1]).includes("import gi;")) return { stdout: "", stderr: "" }
      return {
        stdout: JSON.stringify({
          ok: true,
          payload: {
            currentId: "desk-b",
            desktops: [
              { id: "desk-a", name: "Main" },
              { id: "desk-b", name: "Agent" },
            ],
            windows: [
              { id: "{window-1}", title: "budget.ods", app: "soffice", desktopIds: ["desk-a"], active: false, minimized: false },
            ],
          },
        }),
        stderr: "",
      }
    }
    const driver = await createDesktopDriver({ session: "wayland", compositor: "kwin", runner })
    expect(driver.capabilities()).toMatchObject({
      kind: "kwin-scripting",
      create: true,
      moveWindow: true,
      backgroundAction: false,
    })
    expect(await driver.list()).toMatchObject({
      ok: true,
      value: [
        { id: "desk-a", index: 0, name: "Main", current: false },
        { id: "desk-b", index: 1, name: "Agent", current: true },
      ],
    })
    expect(await driver.current()).toMatchObject({ ok: true, value: { id: "desk-b", current: true } })
  })

  test("xdotool-only X11 lists, switches, and creates desktops", async () => {
    let count = 2
    let current = 0
    const runner = async (file: string, args: readonly string[]) => {
      if (file === "which") {
        if (args[0] === "xdotool") return { stdout: "/usr/bin/xdotool\n", stderr: "" }
        throw new Error("not found")
      }
      if (file !== "xdotool") throw new Error("unexpected tool")
      const command = args[0]
      if (command === "get_num_desktops") return { stdout: `${count}\n`, stderr: "" }
      if (command === "get_desktop") return { stdout: `${current}\n`, stderr: "" }
      if (command === "set_num_desktops") {
        count = Number(args[1])
        return { stdout: "", stderr: "" }
      }
      if (command === "set_desktop") {
        current = Number(args[1])
        return { stdout: "", stderr: "" }
      }
      if (command === "set_desktop_for_window") return { stdout: "", stderr: "" }
      if (command === "get_desktop_for_window") return { stdout: `${current}\n`, stderr: "" }
      throw new Error(`unexpected xdotool command ${command}`)
    }
    const driver = await createDesktopDriver({ session: "x11", compositor: "other", runner })
    expect(driver.capabilities()).toMatchObject({ kind: "x11-xdotool", create: true, backgroundAction: false })
    expect(await driver.list()).toMatchObject({
      ok: true,
      value: [
        { id: "0", name: "Desktop 1", current: true },
        { id: "1", name: "Desktop 2", current: false },
      ],
    })
    expect(await driver.switch("1")).toMatchObject({ ok: true, value: { id: "1", current: true } })
    expect(await driver.create("Agent")).toMatchObject({ ok: true, value: { index: 2 } })
    expect(await driver.moveWindow("0x1", "1")).toMatchObject({ ok: true })
    expect(await driver.moveWindow("x11:0x1", "1")).toMatchObject({ ok: true })
  })
})
