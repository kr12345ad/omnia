import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomBytes } from "node:crypto"
import type { Bounds } from "../protocol"

// KWin scripting bridge. The public org.kde.KWin DBus object exposes window
// information but no stable, enumerable window list on every Plasma version;
// the supported scripting API has the list but no return channel. This module
// runs a short KWin script that calls back into a temporary session-bus service
// owned by a Python/Gio helper, so list/focus/desktop operations get a real
// result instead of parsing journal output.
//
// Everything is best-effort and explicit: a missing KWin, a missing python3-gi,
// or a denied script load returns an error code. No method silently pretends
// the operation happened.

export interface KWinRunnerResult {
  readonly stdout: string
  readonly stderr: string
}

export type KWinRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
  env?: Record<string, string>,
) => Promise<KWinRunnerResult>

export interface KWinWindowInfo {
  readonly id: string
  readonly title: string
  readonly app: string
  readonly pid?: number
  readonly desktopIds: readonly string[]
  readonly active: boolean
  readonly minimized: boolean
  readonly bounds?: Bounds
}

export interface KWinDesktopInfo {
  readonly id: string
  readonly name: string
  readonly current: boolean
}

export interface KWinResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: string
}

const KWIN_BRIDGE_INTERFACE = "org.omnia.KWinBridge"

const KWIN_SCRIPT_RUNNER = `
import json
import sys

from gi.repository import Gio, GLib

XML = """<node>
  <interface name="org.omnia.KWinBridge">
    <method name="Result">
      <arg type="s" direction="in"/>
    </method>
  </interface>
</node>"""


def emit(payload):
    print(json.dumps(payload), flush=True)


def main():
    if len(sys.argv) < 3:
        emit({"ok": False, "error": "missing KWin bridge arguments"})
        return 1
    token = sys.argv[1]
    script_path = sys.argv[2]
    timeout_ms = int(sys.argv[3]) if len(sys.argv) > 3 else 10000
    bus_name = "org.omnia.KWinBridge.t%s" % token
    try:
        conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception as error:
        emit({"ok": False, "error": "cannot connect to the session bus: %s" % error})
        return 1
    try:
        conn.call_sync(
            "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
            GLib.Variant("(su)", (bus_name, 0)), GLib.VariantType("(u)"), Gio.DBusCallFlags.NONE, 5000, None,
        )
        node = Gio.DBusNodeInfo.new_for_xml(XML)
        state = {"done": False, "payload": None}
        loop = GLib.MainLoop()

        def on_call(connection, sender, path, iface, method, params, invocation):
            if method != "Result":
                invocation.return_value(None)
                return
            raw = params.unpack()[0]
            state["payload"] = raw
            state["done"] = True
            invocation.return_value(None)
            loop.quit()

        conn.register_object("/", node.interfaces[0], on_call, None, None)
    except Exception as error:
        emit({"ok": False, "error": "cannot register the KWin bridge: %s" % error})
        return 1

    def kwin_call(path, iface, method, params, reply_type):
        return conn.call_sync(
            "org.kde.KWin", path, iface, method, params, GLib.VariantType(reply_type),
            Gio.DBusCallFlags.NONE, 5000, None,
        )

    loaded = None
    plugin = "omnia_%s" % token
    last_error = None
    for scripting_iface in ("org.kde.kwin.Scripting", "org.kde.KWin.Scripting"):
        try:
            reply = kwin_call(
                "/Scripting", scripting_iface, "loadScript",
                GLib.Variant("(ss)", (script_path, plugin)), "(i)",
            )
            loaded = (int(reply.unpack()[0]), scripting_iface)
            break
        except Exception as error:
            last_error = error
    if loaded is None:
        emit({"ok": False, "error": "KWin scripting is unavailable: %s" % last_error})
        return 1
    script_id, scripting_iface = loaded
    script_path_dbus = "/Scripting/Script%d" % script_id
    try:
        ran = False
        for script_iface in ("org.kde.kwin.Script", "org.kde.KWin.Script"):
            try:
                kwin_call(script_path_dbus, script_iface, "run", GLib.Variant("()", ()), "()")
                ran = True
                break
            except Exception as error:
                last_error = error
        if not ran:
            emit({"ok": False, "error": "KWin script could not run: %s" % last_error})
            return 1

        def timeout():
            if not state["done"]:
                loop.quit()
            return False

        GLib.timeout_add(timeout_ms, timeout)
        loop.run()
        if not state["done"]:
            emit({"ok": False, "error": "KWin script did not call back within %dms" % timeout_ms})
            return 1
        try:
            payload = json.loads(state["payload"])
        except Exception as error:
            emit({"ok": False, "error": "KWin script returned invalid JSON: %s" % error})
            return 1
        emit({"ok": True, "payload": payload})
        return 0
    finally:
        try:
            kwin_call("/Scripting", scripting_iface, "unloadScript", GLib.Variant("(s)", (plugin,)), "()")
        except Exception:
            pass


sys.exit(main())
`

const KWIN_SCRIPT_PRELUDE = `
function omniaId(w) {
  try { if (w.internalId !== undefined && w.internalId !== null) return String(w.internalId); } catch (e) {}
  try { if (w.windowId !== undefined && w.windowId !== null) return String(w.windowId); } catch (e) {}
  return "";
}
function omniaList() {
  try { if (typeof workspace.windowList === "function") return workspace.windowList(); } catch (e) {}
  try { if (typeof workspace.clientList === "function") return workspace.clientList(); } catch (e) {}
  return [];
}
function omniaApp(w) {
  try { if (w.resourceClass) return String(w.resourceClass); } catch (e) {}
  try { if (w.resourceName) return String(w.resourceName); } catch (e) {}
  return "";
}
function omniaBounds(w) {
  try {
    var g = w.frameGeometry;
    if (!g) return null;
    return { x: g.x, y: g.y, width: g.width, height: g.height };
  } catch (e) { return null; }
}
function omniaDesktops(w) {
  try {
    var ds = w.desktops || [];
    return ds.map(function (d) { return String(d.id); });
  } catch (e) { return []; }
}
function omniaInfo(w) {
  var bounds = omniaBounds(w);
  var result = {
    id: omniaId(w),
    title: String(w.caption || ""),
    app: omniaApp(w),
    desktopIds: omniaDesktops(w),
    active: false,
    minimized: false
  };
  try { result.active = workspace.activeWindow === w; } catch (e) {}
  try { result.minimized = w.minimized === true; } catch (e) {}
  try { if (w.pid !== undefined) result.pid = w.pid; } catch (e) {}
  if (bounds) result.bounds = bounds;
  return result;
}
function omniaSend(payload) {
  callDBus("__BUS__", "/", "__IFACE__", "Result", JSON.stringify(payload));
}
`

export function buildKWinScript(input: { token: string; body: string }): string {
  return `${KWIN_SCRIPT_PRELUDE.replace("__BUS__", `org.omnia.KWinBridge.t${input.token}`).replace(
    "__IFACE__",
    KWIN_BRIDGE_INTERFACE,
  )}\n${input.body}\n`
}

function windowListBody(action: string): string {
  return `var wins = omniaList().filter(function (w) { try { return w.normalWindow !== false; } catch (e) { return true; } });
var active = null;
try { active = workspace.activeWindow ? omniaId(workspace.activeWindow) : null; } catch (e) {}
omniaSend({ token: "${"__TOKEN__"}", ok: true, action: "${action}", activeId: active, windows: wins.map(omniaInfo) });`
}

function desktopListBody(action: string): string {
  return `var desktops = [];
try { desktops = workspace.desktops || []; } catch (e) {}
var current = null;
try { current = workspace.currentDesktop ? String(workspace.currentDesktop.id) : null; } catch (e) {}
omniaSend({ token: "__TOKEN__", ok: true, action: "${action}", currentId: current, desktops: desktops.map(function (d) { return { id: String(d.id), name: String(d.name || "") }; }) });`
}

function findWindowBody(action: string, match: { id?: string; title?: string; app?: string }, then: string): string {
  const target = JSON.stringify({
    ...(match.id === undefined ? {} : { id: match.id }),
    ...(match.title === undefined ? {} : { title: match.title }),
    ...(match.app === undefined ? {} : { app: match.app }),
  })
  return `var target = ${target};
var wins = omniaList();
function matches(w) {
  if (target.id !== undefined && omniaId(w) === target.id) return true;
  if (target.id !== undefined) return false;
  var title = String(w.caption || "").toLowerCase();
  var app = omniaApp(w).toLowerCase();
  if (target.title !== undefined && target.title.length > 0) return title === target.title || title.indexOf(target.title.toLowerCase()) >= 0;
  if (target.app !== undefined && target.app.length > 0) return app.indexOf(target.app.toLowerCase()) >= 0;
  return false;
}
var win = null;
for (var i = 0; i < wins.length; i++) { if (matches(wins[i])) { win = wins[i]; break; } }
if (!win) {
  omniaSend({ token: "__TOKEN__", ok: false, action: "${action}", error: "no KWin window matched the target" });
} else {
  ${then}
}`
}

function windowOperationScript(
  token: string,
  action: "activate" | "minimize" | "restore" | "close",
  id: string,
): string {
  const body = findWindowBody(
    action,
    { id },
    `try {
      if ("${action}" === "activate") { workspace.activeWindow = win; }
      else if ("${action}" === "minimize") { win.minimized = true; }
      else if ("${action}" === "restore") { win.minimized = false; }
      else if ("${action}" === "close") { win.closeWindow(); }
      omniaSend({ token: "__TOKEN__", ok: true, action: "${action}", window: omniaInfo(win) });
    } catch (error) {
      omniaSend({ token: "__TOKEN__", ok: false, action: "${action}", error: String(error) });
    }`,
  )
  return buildKWinScript({ token, body }).replaceAll("__TOKEN__", token)
}

export function kwinListWindowsScript(token: string): string {
  return buildKWinScript({ token, body: windowListBody("listWindows") }).replaceAll("__TOKEN__", token)
}

export function kwinListDesktopsScript(token: string): string {
  return buildKWinScript({ token, body: desktopListBody("listDesktops") }).replaceAll("__TOKEN__", token)
}

export function kwinCreateDesktopScript(token: string, name: string): string {
  const body = `try {
    var existing = [];
    try { existing = workspace.desktops || []; } catch (e) {}
    if (typeof workspace.createDesktop === "function") {
      try { workspace.createDesktop(existing.length, ${JSON.stringify(name)}); }
      catch (error) { try { workspace.createDesktop(${JSON.stringify(name)}, ""); } catch (older) { workspace.createDesktop(${JSON.stringify(name)}); } }
    } else {
      throw new Error("workspace.createDesktop is unavailable");
    }
  } catch (error) {
    omniaSend({ token: "__TOKEN__", ok: false, action: "createDesktop", error: String(error) });
  }
  ${desktopListBody("createDesktop")}`
  return buildKWinScript({ token, body }).replaceAll("__TOKEN__", token)
}

export function kwinSwitchDesktopScript(token: string, id: string): string {
  const targetId = JSON.stringify(id)
  const body = `var target = null;
try {
  var desktops = workspace.desktops || [];
  for (var i = 0; i < desktops.length; i++) { if (String(desktops[i].id) === ${targetId}) { target = desktops[i]; break; } }
} catch (e) {}
if (!target) {
  omniaSend({ token: "__TOKEN__", ok: false, action: "switchDesktop", error: "no such KWin virtual desktop: ${id.replace(/"/g, '\\"')}" });
} else {
  try {
    try { workspace.currentDesktop = target; }
    catch (error) { workspace.setCurrentDesktop(target.id !== undefined ? target.id : target); }
    ${desktopListBody("switchDesktop")}
  } catch (error) {
    omniaSend({ token: "__TOKEN__", ok: false, action: "switchDesktop", error: String(error) });
  }
}`
  return buildKWinScript({ token, body }).replaceAll("__TOKEN__", token)
}

export function kwinMoveWindowToDesktopScript(token: string, windowId: string, desktopId: string): string {
  const targetId = JSON.stringify(desktopId)
  const body = `var targetDesktop = null;
try {
  var desktops = workspace.desktops || [];
  for (var i = 0; i < desktops.length; i++) { if (String(desktops[i].id) === ${targetId}) { targetDesktop = desktops[i]; break; } }
} catch (e) {}
if (!targetDesktop) {
  omniaSend({ token: "__TOKEN__", ok: false, action: "moveWindowToDesktop", error: "no such KWin virtual desktop: ${desktopId.replace(/"/g, '\\"')}" });
} else {
  ${findWindowBody("moveWindowToDesktop", { id: windowId }, `try {
      win.desktops = [targetDesktop];
      omniaSend({ token: "__TOKEN__", ok: true, action: "moveWindowToDesktop", window: omniaInfo(win) });
    } catch (error) {
      omniaSend({ token: "__TOKEN__", ok: false, action: "moveWindowToDesktop", error: String(error) });
    }`)}
}`
  return buildKWinScript({ token, body }).replaceAll("__TOKEN__", token)
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : ""
}

function boundsOf(value: unknown): Bounds | undefined {
  const recordValue = record(value)
  if (recordValue === undefined) return undefined
  const x = number(recordValue.x)
  const y = number(recordValue.y)
  const width = number(recordValue.width)
  const height = number(recordValue.height)
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
  if (width <= 0 || height <= 0) return undefined
  return { x, y, width, height }
}

export function parseKWinWindowList(payload: unknown): KWinWindowInfo[] {
  const root = record(payload)
  if (root === undefined || !Array.isArray(root.windows)) return []
  return root.windows.flatMap((entry): KWinWindowInfo[] => {
    const window = record(entry)
    if (window === undefined) return []
    const id = text(window.id)
    if (id.length === 0) return []
    const desktopIds = Array.isArray(window.desktopIds)
      ? window.desktopIds.flatMap((desktop) => {
          const value = text(desktop)
          return value.length === 0 ? [] : [value]
        })
      : []
    const pid = number(window.pid)
    const bounds = boundsOf(window.bounds)
    return [
      {
        id,
        title: text(window.title),
        app: text(window.app),
        ...(pid === undefined ? {} : { pid }),
        desktopIds,
        active: window.active === true,
        minimized: window.minimized === true,
        ...(bounds === undefined ? {} : { bounds }),
      },
    ]
  })
}

export function parseKWinDesktopList(payload: unknown): KWinDesktopInfo[] {
  const root = record(payload)
  if (root === undefined || !Array.isArray(root.desktops)) return []
  const current = text(root.currentId)
  return root.desktops.flatMap((entry): KWinDesktopInfo[] => {
    const desktop = record(entry)
    if (desktop === undefined) return []
    const id = text(desktop.id)
    if (id.length === 0) return []
    return [{ id, name: text(desktop.name), current: current.length > 0 && current === id }]
  })
}

export function kwinScriptAction(payload: unknown): { ok: boolean; error?: string; window?: KWinWindowInfo } {
  const root = record(payload)
  if (root === undefined) return { ok: false, error: "KWin script returned no result." }
  const windows = parseKWinWindowList({ windows: root.window === undefined ? [] : [root.window] })
  return {
    ok: root.ok === true,
    ...(typeof root.error === "string" ? { error: root.error } : {}),
    ...(windows[0] === undefined ? {} : { window: windows[0] }),
  }
}

interface KWinRunnerOutput {
  readonly ok: boolean
  readonly payload?: unknown
  readonly error?: string
}

export interface KWinClientOptions {
  readonly runner: KWinRunner
  readonly env?: Record<string, string | undefined>
  readonly timeoutMs?: number
}

export class KWinClient {
  private readonly runner: KWinRunner
  private readonly env: Record<string, string> | undefined
  private readonly timeoutMs: number
  private availability: boolean | undefined

  constructor(options: KWinClientOptions) {
    this.runner = options.runner
    this.env = options.env as Record<string, string> | undefined
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  async available(): Promise<boolean> {
    if (this.availability !== undefined) return this.availability
    const output = await this.runner(
      "gdbus",
      ["introspect", "--session", "--dest", "org.kde.KWin", "--object-path", "/Scripting"],
      4000,
      this.env,
    )
      .then((result) => result.stdout, () => undefined)
    this.availability =
      output !== undefined &&
      /org\.kde\.kwin\.Scripting|org\.kde\.KWin\.Scripting|Scripting/i.test(output) &&
      (await this.pythonReady())
    return this.availability
  }

  private async pythonReady(): Promise<boolean> {
    return this.runner("python3", ["-c", "import gi; from gi.repository import Gio, GLib"], 4000, this.env).then(
      () => true,
      () => false,
    )
  }

  async listWindows(): Promise<KWinResult<KWinWindowInfo[]>> {
    const payload = await this.runScript((token) => kwinListWindowsScript(token))
    if (!payload.ok) return { ok: false, ...(payload.error === undefined ? {} : { error: payload.error }) }
    return { ok: true, value: parseKWinWindowList(payload.payload) }
  }

  async listDesktops(): Promise<KWinResult<KWinDesktopInfo[]>> {
    const payload = await this.runScript((token) => kwinListDesktopsScript(token))
    if (!payload.ok) return { ok: false, ...(payload.error === undefined ? {} : { error: payload.error }) }
    return { ok: true, value: parseKWinDesktopList(payload.payload) }
  }

  async activeWindowId(): Promise<string | undefined> {
    const windows = await this.listWindows()
    return windows.value?.find((window) => window.active)?.id
  }

  async activateWindow(match: { id?: string; title?: string; app?: string }): Promise<KWinResult<KWinWindowInfo>> {
    return this.windowAction(match, "activate")
  }

  async minimizeWindow(id: string): Promise<KWinResult<KWinWindowInfo>> {
    return this.windowAction({ id }, "minimize")
  }

  async restoreWindow(id: string): Promise<KWinResult<KWinWindowInfo>> {
    return this.windowAction({ id }, "restore")
  }

  async closeWindow(id: string): Promise<KWinResult<KWinWindowInfo>> {
    return this.windowAction({ id }, "close")
  }

  async createDesktop(name: string): Promise<KWinResult<KWinDesktopInfo[]>> {
    const payload = await this.runScript((token) => kwinCreateDesktopScript(token, name))
    if (!payload.ok) return { ok: false, ...(payload.error === undefined ? {} : { error: payload.error }) }
    return { ok: true, value: parseKWinDesktopList(payload.payload) }
  }

  async switchDesktop(id: string): Promise<KWinResult<KWinDesktopInfo[]>> {
    const payload = await this.runScript((token) => kwinSwitchDesktopScript(token, id))
    if (!payload.ok) return { ok: false, ...(payload.error === undefined ? {} : { error: payload.error }) }
    return { ok: true, value: parseKWinDesktopList(payload.payload) }
  }

  async moveWindowToDesktop(windowId: string, desktopId: string): Promise<KWinResult<KWinWindowInfo>> {
    const payload = await this.runScript((token) => kwinMoveWindowToDesktopScript(token, windowId, desktopId))
    if (!payload.ok) return { ok: false, ...(payload.error === undefined ? {} : { error: payload.error }) }
    return kwinScriptAction(payload.payload)
  }

  private async windowAction(
    match: { id?: string; title?: string; app?: string },
    action: "activate" | "minimize" | "restore" | "close",
  ): Promise<KWinResult<KWinWindowInfo>> {
    if (match.id === undefined && (match.title === undefined || match.title.length === 0) && (match.app === undefined || match.app.length === 0)) {
      return { ok: false, error: "A KWin window action needs an id, title, or app." }
    }
    const id = match.id
    const payload = await this.runScript((token) =>
      id === undefined
        ? buildKWinScript({ token, body: findWindowBody(action, match, windowActionBody(action)) }).replaceAll("__TOKEN__", token)
        : windowOperationScript(token, action, id),
    )
    if (!payload.ok) return { ok: false, ...(payload.error === undefined ? {} : { error: payload.error }) }
    return kwinScriptAction(payload.payload)
  }

  private async runScript(build: (token: string) => string): Promise<KWinRunnerOutput> {
    const token = randomBytes(8).toString("hex")
    const directory = await mkdtemp(join(tmpdir(), "omnia-kwin-"))
    const scriptPath = join(directory, "script.js")
    try {
      await writeFile(scriptPath, build(token), { mode: 0o600 })
      const result = await this.runner(
        "python3",
        ["-c", KWIN_SCRIPT_RUNNER, token, scriptPath, String(this.timeoutMs + 2000)],
        this.timeoutMs + 5000,
        this.env,
      )
      const line = result.stdout
        .trim()
        .split("\n")
        .filter((entry) => entry.trim().length > 0)
        .pop()
      if (line === undefined) return { ok: false, error: "The KWin bridge returned no result." }
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        return { ok: false, error: "The KWin bridge returned invalid JSON." }
      }
      const root = record(parsed)
      if (root === undefined) return { ok: false, error: "The KWin bridge returned an invalid result." }
      if (root.ok !== true) {
        return {
          ok: false,
          error: typeof root.error === "string" ? root.error : "The KWin script failed.",
        }
      }
      return { ok: true, payload: root.payload }
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

function windowActionBody(action: "activate" | "minimize" | "restore" | "close"): string {
  return `try {
      if ("${action}" === "activate") { workspace.activeWindow = win; }
      else if ("${action}" === "minimize") { win.minimized = true; }
      else if ("${action}" === "restore") { win.minimized = false; }
      else if ("${action}" === "close") { win.closeWindow(); }
      omniaSend({ token: "__TOKEN__", ok: true, action: "${action}", window: omniaInfo(win) });
    } catch (error) {
      omniaSend({ token: "__TOKEN__", ok: false, action: "${action}", error: String(error) });
    }`
}

export function createKWinClient(options: KWinClientOptions): KWinClient {
  return new KWinClient(options)
}
