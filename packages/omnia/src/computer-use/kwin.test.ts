import { describe, expect, test } from "bun:test"
import {
  buildKWinScript,
  createKWinClient,
  kwinListDesktopsScript,
  kwinListWindowsScript,
  kwinScriptAction,
  parseKWinDesktopList,
  parseKWinWindowList,
  type KWinRunner,
} from "./kwin"

describe("KWin script construction", () => {
  test("embeds the callback bus and token without leaving placeholders", () => {
    const script = kwinListWindowsScript("abc123")
    expect(script).toContain("org.omnia.KWinBridge.tabc123")
    expect(script).toContain('token: "abc123"')
    expect(script).not.toContain("__TOKEN__")
    expect(script).not.toContain("__BUS__")
    expect(script).toContain("workspace.windowList")
  })

  test("desktop script reads workspace.desktops and currentDesktop", () => {
    const script = kwinListDesktopsScript("token")
    expect(script).toContain("workspace.desktops")
    expect(script).toContain("workspace.currentDesktop")
    expect(script).toContain('token: "token"')
  })

  test("rejects malformed builder input by refusing to invent a bus", () => {
    expect(buildKWinScript({ token: "t", body: "omniaSend({ token: \"__TOKEN__\", ok: true })" })).toContain(
      "org.omnia.KWinBridge.tt",
    )
  })
})

describe("KWin payload parsing", () => {
  test("keeps valid windows and drops records without ids or geometry", () => {
    const windows = parseKWinWindowList({
      activeId: "b",
      windows: [
        {
          id: "a",
          title: "LibreOffice Calc — budget.ods",
          app: "soffice",
          pid: 42,
          desktopIds: ["1", "2"],
          active: false,
          minimized: true,
          bounds: { x: 10, y: 20, width: 800, height: 600 },
        },
        { id: "", title: "no id" },
        { id: "b", title: "Terminal", app: "konsole", desktopIds: ["2"], active: true, minimized: false },
      ],
    })
    expect(windows).toEqual([
      {
        id: "a",
        title: "LibreOffice Calc — budget.ods",
        app: "soffice",
        pid: 42,
        desktopIds: ["1", "2"],
        active: false,
        minimized: true,
        bounds: { x: 10, y: 20, width: 800, height: 600 },
      },
      {
        id: "b",
        title: "Terminal",
        app: "konsole",
        desktopIds: ["2"],
        active: true,
        minimized: false,
      },
    ])
  })

  test("parses desktops and marks the current one", () => {
    expect(
      parseKWinDesktopList({
        currentId: "2",
        desktops: [
          { id: "1", name: "Main" },
          { id: "2", name: "Agent" },
        ],
      }),
    ).toEqual([
      { id: "1", name: "Main", current: false },
      { id: "2", name: "Agent", current: true },
    ])
  })

  test("carries a window action result or the refusal reason", () => {
    expect(
      kwinScriptAction({ ok: true, window: { id: "a", title: "T", app: "app" } }),
    ).toMatchObject({ ok: true, window: { id: "a", title: "T", app: "app" } })
    expect(kwinScriptAction({ ok: false, error: "no KWin window matched the target" })).toEqual({
      ok: false,
      error: "no KWin window matched the target",
    })
  })
})

function kwinRunner(overrides: Partial<Record<"gdbus" | "python" | "script", string>> = {}): KWinRunner {
  return async (file, args) => {
    if (file === "gdbus") {
      return {
        stdout:
          overrides.gdbus ??
          'node /Scripting { interface org.kde.kwin.Scripting { methods: loadScript(...) } }',
        stderr: "",
      }
    }
    if (file === "python3" && args[0] === "-c" && String(args[1]).includes("import gi;")) {
      return { stdout: "", stderr: "" }
    }
    return { stdout: overrides.script ?? '{"ok":true,"payload":{}}', stderr: "" }
  }
}

describe("KWin client", () => {
  test("lists windows and desktops through the script bridge", async () => {
    const client = createKWinClient({
      runner: kwinRunner({
        script: JSON.stringify({
          ok: true,
          payload: {
            windows: [{ id: "a", title: "Terminal", app: "konsole", desktopIds: [1], active: true }],
            currentId: 1,
            desktops: [{ id: 1, name: "Main" }],
          },
        }),
      }),
    })
    expect(await client.available()).toBe(true)
    expect(await client.listWindows()).toMatchObject({ ok: true, value: [{ id: "a", active: true }] })
    expect(await client.listDesktops()).toMatchObject({ ok: true, value: [{ id: "1", current: true }] })
    expect(await client.activeWindowId()).toBe("a")
  })

  test("reports a script failure instead of an empty window list", async () => {
    const client = createKWinClient({
      runner: kwinRunner({ script: '{"ok":false,"error":"KWin scripting is unavailable"}' }),
    })
    expect(await client.listWindows()).toEqual({ ok: false, error: "KWin scripting is unavailable" })
  })

  test("reports unavailable when the DBus interface or python-gi is missing", async () => {
    const noDBus = createKWinClient({
      runner: async (file) =>
        file === "gdbus" ? Promise.reject(new Error("no bus")) : Promise.resolve({ stdout: "", stderr: "" }),
    })
    expect(await noDBus.available()).toBe(false)
    const noGi = createKWinClient({
      runner: async (file, args) => {
        if (file === "gdbus") return { stdout: "org.kde.kwin.Scripting", stderr: "" }
        if (file === "python3" && String(args[1]).includes("import gi;")) throw new Error("no gi")
        return { stdout: "", stderr: "" }
      },
    })
    expect(await noGi.available()).toBe(false)
  })
})
