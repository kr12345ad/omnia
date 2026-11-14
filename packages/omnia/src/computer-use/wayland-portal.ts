import { createJsonLineHelper, type PersistentHelper } from "../daemon/persistent-helper"

// Wayland portal clients. Two capabilities are covered:
//
// - org.freedesktop.portal.Screenshot: a one-shot capture. The portal owns the
//   compositor permission prompt and returns a file URI; we copy that into our
//   own 0600 file so the caller gets the same path contract as grim/spectacle.
// - org.freedesktop.portal.RemoteDesktop: a consent-bound input session using
//   the NotifyPointer*/NotifyKeyboard* methods. The session must be started
//   explicitly; no path in this module silently substitutes XTest under
//   Wayland.
//
// The DBus work is done by short Python/Gio helpers. They need python3-gi,
// which is already a runtime dependency of the AT-SPI helper on Fedora and is
// checked before use; no root access and no system service are required.

export type WaylandPortalRunnerResult = { readonly stdout: string; readonly stderr: string }

export type WaylandPortalRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
  env?: Record<string, string>,
) => Promise<WaylandPortalRunnerResult>

export interface WaylandPortalScreenshotResult {
  readonly ok: boolean
  readonly path?: string
  readonly uri?: string
  readonly backend: "portal-screenshot"
  readonly error?: string
}

export interface WaylandPortalInputOptions {
  readonly interpreter?: string
  readonly env?: Readonly<Record<string, string>>
}

export interface WaylandPortalInputSession {
  readonly active: boolean
  start(): Promise<{ ok: boolean; session?: string; error?: string }>
  moveTo(x: number, y: number): Promise<{ ok: boolean; error?: string }>
  moveBy(dx: number, dy: number): Promise<{ ok: boolean; error?: string }>
  button(button: "left" | "right" | "middle", pressed: boolean): Promise<{ ok: boolean; error?: string }>
  type(text: string): Promise<{ ok: boolean; error?: string }>
  key(keys: string): Promise<{ ok: boolean; error?: string }>
  scroll(direction: "up" | "down" | "left" | "right", steps: number): Promise<{ ok: boolean; error?: string }>
  dispose(): Promise<void>
}

const SCREENSHOT_TIMEOUT_MS = 65_000
const START_TIMEOUT_MS = 125_000
const INPUT_TIMEOUT_MS = 15_000

// The portal returns the request handle before the compositor answers; the
// path is deterministic from our unique bus name and handle token, so the
// signal is subscribed before the call instead of racing the response.
export const PORTAL_SCREENSHOT_SCRIPT = `
import json
import os
import shutil
import sys

from gi.repository import Gio, GLib

PORTAL = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
IFACE = "org.freedesktop.portal.Screenshot"
REQUEST_IFACE = "org.freedesktop.portal.Request"


def fail(message):
    print(json.dumps({"ok": False, "error": str(message)}), flush=True)
    sys.exit(1)


def unique_name(conn):
    return conn.get_unique_name()[1:].replace(".", "_")


def main():
    if len(sys.argv) < 3:
        fail("missing screenshot destination")
    destination = sys.argv[1]
    interactive = sys.argv[2] == "1"
    try:
        conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception as error:
        fail("cannot connect to the session bus: %s" % error)
    token = "omnia_shot_%d" % os.getpid()
    request_path = "/org/freedesktop/portal/desktop/request/%s/%s" % (unique_name(conn), token)
    state = {"done": False, "response": None, "results": None}

    def on_response(connection, sender, path, iface, signal, params):
        response, results = params.unpack()
        state["response"] = response
        state["results"] = results
        state["done"] = True
        loop.quit()

    loop = GLib.MainLoop()
    subscription = conn.signal_subscribe(
        PORTAL, REQUEST_IFACE, "Response", request_path, None, Gio.DBusSignalFlags.NONE, on_response
    )
    options = {
        "handle_token": GLib.Variant("s", token),
        "interactive": GLib.Variant("b", interactive),
    }
    try:
        reply = conn.call_sync(
            PORTAL, PATH, IFACE, "Screenshot",
            GLib.Variant("(sa{sv})", ("", options)),
            GLib.VariantType("(o)"), Gio.DBusCallFlags.NONE, 5000, None,
        )
        handle = reply.unpack()[0]
        if handle != request_path:
            # The spec allows the portal to choose the path only when it cannot
            # derive it; subscribing to the returned path here would race a very
            # fast response. Report the mismatch instead of guessing.
            conn.signal_unsubscribe(subscription)
            fail("portal returned an unexpected request handle %s" % handle)
    except Exception as error:
        conn.signal_unsubscribe(subscription)
        fail("Screenshot portal call failed: %s" % error)

    def timeout():
        if not state["done"]:
            loop.quit()
        return False

    GLib.timeout_add_seconds(60, timeout)
    loop.run()
    conn.signal_unsubscribe(subscription)
    if not state["done"]:
        fail("timed out waiting for the Screenshot portal response")
    if state["response"] != 0:
        fail("Screenshot portal response code %s (permission denied or cancelled)" % state["response"])
    results = state["results"] or {}
    uri = results.get("uri")
    if isinstance(uri, GLib.Variant):
        uri = uri.unpack()
    if not uri:
        fail("Screenshot portal returned no file URI")
    local = GLib.filename_from_uri(str(uri))[0]
    if not local or not os.path.exists(local):
        fail("Screenshot portal file does not exist: %s" % local)
    try:
        shutil.copyfile(local, destination)
        os.chmod(destination, 0o600)
    except Exception as error:
        fail("could not copy the portal screenshot: %s" % error)
    print(json.dumps({"ok": True, "path": destination, "uri": str(uri)}), flush=True)


main()
`

// Persistent RemoteDesktop helper. Kept as a JSON-line process so a single
// consent prompt covers a sequence of actions; each action is a separate
// request, and a failed consent is reported as a failed request rather than
// silently falling back to another input mechanism.
export const PORTAL_REMOTE_DESKTOP_SCRIPT = `
import json
import os
import sys

from gi.repository import Gio, GLib

PORTAL = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
IFACE = "org.freedesktop.portal.RemoteDesktop"
REQUEST_IFACE = "org.freedesktop.portal.Request"
SESSION_IFACE = "org.freedesktop.portal.Session"
POINTER = 1
KEYBOARD = 2

KEYSYMS = {
    "return": 0xFF0D, "enter": 0xFF0D, "tab": 0xFF09, "escape": 0xFF1B, "esc": 0xFF1B,
    "backspace": 0xFF08, "delete": 0xFFFF, "insert": 0xFF63, "home": 0xFF50,
    "end": 0xFF57, "pageup": 0xFF55, "page_up": 0xFF55, "pagedown": 0xFF56,
    "page_down": 0xFF56, "left": 0xFF51, "up": 0xFF52, "right": 0xFF53, "down": 0xFF54,
    "space": 0x020, "f1": 0xFFBE, "f2": 0xFFBF, "f3": 0xFFC0, "f4": 0xFFC1,
    "f5": 0xFFC2, "f6": 0xFFC3, "f7": 0xFFC4, "f8": 0xFFC5, "f9": 0xFFC6,
    "f10": 0xFFC7, "f11": 0xFFC8, "f12": 0xFFC9,
}

MODIFIERS = {
    "ctrl": 0xFFE3, "control": 0xFFE3, "alt": 0xFFE9, "option": 0xFFE9,
    "shift": 0xFFE1, "super": 0xFFEB, "meta": 0xFFEB, "cmd": 0xFFEB, "win": 0xFFEB,
}

SHIFTED = {
    "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7",
    "*": "8", "(": "9", ")": "0", "_": "minus", "+": "equal", "{": "bracketleft",
    "}": "bracketright", "|": "backslash", ":": "semicolon", '"': "apostrophe",
    "<": "comma", ">": "period", "?": "slash", "~": "grave",
}

PUNCTUATION = {
    "minus": 0x2D, "equal": 0x3D, "bracketleft": 0x5B, "bracketright": 0x5D,
    "backslash": 0x5C, "semicolon": 0x3B, "apostrophe": 0x27, "comma": 0x2C,
    "period": 0x2E, "slash": 0x2F, "grave": 0x60,
}

SHIFT = 0xFFE1


def emit(payload):
    print(json.dumps(payload), flush=True)


def unique_name(conn):
    return conn.get_unique_name()[1:].replace(".", "_")


def request(conn, method, params, iface=IFACE):
    token = "omnia_rd_%d_%d" % (os.getpid(), request.counter)
    request.counter += 1
    path = "/org/freedesktop/portal/desktop/request/%s/%s" % (unique_name(conn), token)
    state = {"done": False, "response": None, "results": None}

    def on_response(connection, sender, object_path, iface_name, signal, args):
        response, results = args.unpack()
        state["response"] = response
        state["results"] = results
        state["done"] = True
        loop.quit()

    loop = GLib.MainLoop()
    subscription = conn.signal_subscribe(
        PORTAL, REQUEST_IFACE, "Response", path, None, Gio.DBusSignalFlags.NONE, on_response
    )
    try:
        if method == "CreateSession":
            options = dict(params)
            options["handle_token"] = GLib.Variant("s", token)
            options["session_handle_token"] = GLib.Variant("s", token)
            call_params = GLib.Variant("(a{sv})", (options,))
        else:
            call_params = params
        reply = conn.call_sync(PORTAL, PATH, iface, method, call_params, GLib.VariantType("(o)"), Gio.DBusCallFlags.NONE, 5000, None)
        handle = reply.unpack()[0]
        if handle != path:
            conn.signal_unsubscribe(subscription)
            return (None, "portal returned an unexpected request handle %s" % handle)
    except Exception as error:
        conn.signal_unsubscribe(subscription)
        return (None, "%s failed: %s" % (method, error))

    def timeout():
        if not state["done"]:
            loop.quit()
        return False

    GLib.timeout_add_seconds(120, timeout)
    loop.run()
    conn.signal_unsubscribe(subscription)
    if not state["done"]:
        return (None, "%s timed out waiting for the portal response" % method)
    if state["response"] != 0:
        return (None, "%s was denied or cancelled (response %s)" % (method, state["response"]))
    return (state["results"] or {}, None)


request.counter = 0


def session_call(conn, session, method, params):
    return conn.call_sync(
        PORTAL, PATH, IFACE, method, params, GLib.VariantType("()"), Gio.DBusCallFlags.NONE, 5000, None
    )


def keysym_for(char):
    if char in SHIFTED:
        return (PUNCTUATION.get(SHIFTED[char], ord(SHIFTED[char]) if len(SHIFTED[char]) == 1 else 0), True)
    if char == " ":
        return (0x20, False)
    if "A" <= char <= "Z":
        return (ord(char.lower()), True)
    if 0x20 <= ord(char) <= 0x7E:
        return (ord(char), False)
    return (0x01000000 + ord(char), False)


def tap_keysym(conn, session, keysym):
    session_call(conn, session, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, keysym, 1)))
    session_call(conn, session, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, keysym, 0)))


def key_plan(raw):
    parts = [part.strip().lower() for part in str(raw or "").split("+")]
    parts = [part for part in parts if part]
    if not parts:
        raise RuntimeError("no keys requested")
    held = []
    taps = []
    for part in parts:
        if part in MODIFIERS:
            held.append(MODIFIERS[part])
            continue
        if part in KEYSYMS:
            taps.append((KEYSYMS[part], False))
            continue
        if len(part) == 1:
            keysym, shifted = keysym_for(part)
            taps.append((keysym, shifted))
            continue
        raise RuntimeError("unknown key %s" % part)
    return held, taps


class State:
    conn = None
    session = None
    stream = 0


def start(params):
    try:
        conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception as error:
        return (None, "cannot connect to the session bus: %s" % error)
    results, error = request(conn, "CreateSession", {})
    if error:
        return (None, error)
    session = results.get("session_handle")
    if isinstance(session, GLib.Variant):
        session = session.unpack()
    if not session:
        return (None, "portal returned no session handle")
    select, error = request(
        conn, "SelectDevices",
        GLib.Variant("(oa{sv})", (session, {
            "types": GLib.Variant("u", POINTER | KEYBOARD),
            "multiple": GLib.Variant("b", False),
        })),
    )
    if error:
        return (None, error)
    # Absolute pointer motion needs a stream id. ScreenCast shares the session
    # handle created above; SelectSources is best-effort because a compositor
    # may allow relative pointer input without granting a screen stream.
    request(
        conn, "SelectSources",
        GLib.Variant("(oa{sv})", (session, {
            "types": GLib.Variant("u", 1),
            "multiple": GLib.Variant("b", False),
            "cursor_mode": GLib.Variant("u", 2),
        })),
        "org.freedesktop.portal.ScreenCast",
    )
    started, error = request(
        conn, "Start",
        GLib.Variant("(osa{sv})", (session, "", {
            "handle_token": GLib.Variant("s", "omnia_rd_start_%d" % os.getpid()),
        })),
    )
    if error:
        return (None, error)
    streams = started.get("streams") or []
    stream = 0
    if streams:
        first = streams[0]
        if isinstance(first, (list, tuple)) and first:
            stream = int(first[0])
    State.conn = conn
    State.session = str(session)
    State.stream = stream
    return ({"session": State.session, "stream": stream, "devices": started.get("devices", 0)}, None)


def handle(command, params):
    if command == "start":
        return start(params)
    if State.conn is None or State.session is None:
        return (None, "no RemoteDesktop session is active; call start first")
    conn = State.conn
    session = State.session
    try:
        if command == "motion-abs":
            session_call(conn, session, "NotifyPointerMotionAbsolute", GLib.Variant("(oa{sv}udd)", (session, {}, State.stream, float(params.get("x", 0)), float(params.get("y", 0)))))
        elif command == "motion-rel":
            session_call(conn, session, "NotifyPointerMotion", GLib.Variant("(oa{sv}dd)", (session, {}, float(params.get("dx", 0)), float(params.get("dy", 0)))))
        elif command == "button":
            codes = {"left": 0x110, "right": 0x111, "middle": 0x112}
            code = codes.get(str(params.get("button", "left")), 0x110)
            state = 1 if params.get("pressed") else 0
            session_call(conn, session, "NotifyPointerButton", GLib.Variant("(oa{sv}iu)", (session, {}, code, state)))
        elif command == "keysym":
            tap_keysym(conn, session, int(params.get("keysym", 0)))
        elif command == "type":
            for char in str(params.get("text", "")):
                keysym, shifted = keysym_for(char)
                if shifted:
                    session_call(conn, session, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, SHIFT, 1)))
                tap_keysym(conn, session, keysym)
                if shifted:
                    session_call(conn, session, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, SHIFT, 0)))
        elif command == "key":
            held, taps = key_plan(params.get("keys", ""))
            for keysym in held:
                session_call(conn, session, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, keysym, 1)))
            for keysym, shifted in taps:
                if shifted:
                    session_call(conn, session, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, SHIFT, 1)))
                tap_keysym(conn, session, keysym)
                if shifted:
                    session_call(conn, session, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, SHIFT, 0)))
            for keysym in reversed(held):
                session_call(conn, session, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, keysym, 0)))
        elif command == "scroll":
            direction = str(params.get("direction", "down"))
            steps = int(params.get("steps", 1))
            axis = 0 if direction in ("up", "down") else 1
            amount = steps if direction in ("down", "right") else -steps
            session_call(conn, session, "NotifyPointerAxisDiscrete", GLib.Variant("(oa{sv}ui)", (session, {}, axis, amount)))
        elif command == "stop":
            conn.call_sync(PORTAL, session, SESSION_IFACE, "Close", GLib.Variant("()", ()), GLib.VariantType("()"), Gio.DBusCallFlags.NONE, 5000, None)
            State.session = None
        else:
            return (None, "unknown portal command %s" % command)
    except Exception as error:
        return (None, "%s failed: %s" % (command, error))
    return ({"ok": True}, None)


def main():
    emit({"ready": True, "ok": True})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except Exception:
            continue
        if message.get("command") == "quit":
            break
        request_id = message.get("id")
        command = str(message.get("command", ""))
        params = message.get("params") or {}
        payload, error = handle(command, params)
        if error:
            emit({"id": request_id, "ok": False, "error": error})
        else:
            emit({"id": request_id, "ok": True, **(payload or {})})
    if State.session is not None and State.conn is not None:
        try:
            State.conn.call_sync(
                PORTAL, State.session, SESSION_IFACE, "Close",
                GLib.Variant("()", ()), GLib.VariantType("()"),
                Gio.DBusCallFlags.NONE, 5000, None,
            )
        except Exception:
            pass


main()
`

function parseJsonObject(output: string): Record<string, unknown> | undefined {
  const line = output
    .trim()
    .split("\n")
    .filter((entry) => entry.trim().length > 0)
    .pop()
  if (line === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
  return parsed as Record<string, unknown>
}

export function parsePortalScreenshotOutput(stdout: string): WaylandPortalScreenshotResult {
  const parsed = parseJsonObject(stdout)
  if (parsed === undefined) {
    return { ok: false, backend: "portal-screenshot", error: "The Screenshot portal helper returned no JSON result." }
  }
  if (parsed.ok !== true) {
    return {
      ok: false,
      backend: "portal-screenshot",
      error: typeof parsed.error === "string" ? parsed.error : "The Screenshot portal helper failed.",
    }
  }
  return {
    ok: true,
    backend: "portal-screenshot",
    ...(typeof parsed.path === "string" ? { path: parsed.path } : {}),
    ...(typeof parsed.uri === "string" ? { uri: parsed.uri } : {}),
  }
}

export async function captureWithPortal(
  input: {
    readonly path: string
    readonly interactive?: boolean
    readonly env?: Record<string, string>
    readonly runner: WaylandPortalRunner
  },
): Promise<WaylandPortalScreenshotResult> {
  const result = await input
    .runner(
      "python3",
      ["-c", PORTAL_SCREENSHOT_SCRIPT, input.path, input.interactive === true ? "1" : "0"],
      SCREENSHOT_TIMEOUT_MS,
      input.env,
    )
    .catch((error: unknown) => ({
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    }))
  const parsed = parsePortalScreenshotOutput(result.stdout)
  if (!parsed.ok && parsed.error === undefined && result.stderr.length > 0) {
    return { ...parsed, error: result.stderr.trim().slice(0, 500) }
  }
  return parsed
}

// True when the portal DBus interface can be introspected. This is a probe,
// not a promise that a capture will be granted: the compositor can still deny
// the request and the error is surfaced verbatim.
export async function probePortalInterface(
  interfaceName: "org.freedesktop.portal.Screenshot" | "org.freedesktop.portal.RemoteDesktop",
  options: { readonly runner: WaylandPortalRunner; readonly env?: Record<string, string> },
): Promise<boolean> {
  const output = await options
    .runner(
      "gdbus",
      [
        "introspect",
        "--session",
        "--dest",
        "org.freedesktop.portal.Desktop",
        "--object-path",
        "/org/freedesktop/portal/desktop",
      ],
      4000,
      options.env,
    )
    .then(
      (result) => result.stdout,
      () => undefined,
    )
  return output !== undefined && output.includes(interfaceName)
}

export class WaylandPortalInput implements WaylandPortalInputSession {
  private readonly helper: PersistentHelper
  private started = false
  private disposed = false

  constructor(options: WaylandPortalInputOptions = {}) {
    this.helper = createJsonLineHelper({
      script: PORTAL_REMOTE_DESKTOP_SCRIPT,
      label: "The Wayland RemoteDesktop portal helper",
      ...(options.interpreter === undefined ? {} : { interpreter: options.interpreter }),
      ...(options.env === undefined ? {} : { env: options.env }),
      timeoutMs: INPUT_TIMEOUT_MS,
    })
  }

  get active(): boolean {
    return this.started && !this.disposed
  }

  private async call(
    command: string,
    params: Record<string, unknown> = {},
    timeoutMs = INPUT_TIMEOUT_MS,
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.disposed) return { ok: false, error: "The Wayland portal input session was disposed." }
    if (command !== "start" && !this.started) {
      return { ok: false, error: "No RemoteDesktop portal session is active; call start first." }
    }
    const readiness = await this.helper.ready
    if (!readiness.ok) {
      return { ok: false, error: readiness.error ?? "The Wayland portal helper is not available." }
    }
    try {
      const response = await this.helper.request(command, params, timeoutMs)
      return response.ok ? { ok: true } : { ok: false, error: response.error ?? "The portal rejected the input." }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "The Wayland portal helper failed." }
    }
  }

  async start(): Promise<{ ok: boolean; session?: string; error?: string }> {
    const response = await this.call("start", {}, START_TIMEOUT_MS)
    if (!response.ok) return { ok: false, ...(response.error === undefined ? {} : { error: response.error }) }
    this.started = true
    return { ok: true }
  }

  moveTo(x: number, y: number): Promise<{ ok: boolean; error?: string }> {
    return this.call("motion-abs", { x, y })
  }

  moveBy(dx: number, dy: number): Promise<{ ok: boolean; error?: string }> {
    return this.call("motion-rel", { dx, dy })
  }

  button(button: "left" | "right" | "middle", pressed: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.call("button", { button, pressed })
  }

  type(text: string): Promise<{ ok: boolean; error?: string }> {
    return this.call("type", { text })
  }

  key(keys: string): Promise<{ ok: boolean; error?: string }> {
    return this.call("key", { keys })
  }

  scroll(direction: "up" | "down" | "left" | "right", steps: number): Promise<{ ok: boolean; error?: string }> {
    return this.call("scroll", { direction, steps })
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.started = false
    await this.helper.dispose().catch(() => undefined)
  }
}
