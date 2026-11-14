import { execFile } from "node:child_process"
import { detectCompositor, type LinuxCompositor } from "./wayland"
import { createKWinClient, type KWinClient, type KWinRunner } from "./kwin"
import { detectSessionType, type LinuxSessionType } from "../daemon/wayland"

// Desktop 2: a first-class virtual desktop the agent can use without moving
// the user's current desktop. The module is deliberately explicit about what
// each platform can actually do:
//
// - X11: wmctrl lists, switches, creates (by growing the desktop count), and
//   moves windows. Focusing a window on another desktop switches the visible
//   desktop, so background focus is refused.
// - KDE Wayland: org.kde.KWin scripting lists/creates/switches desktops and
//   moves windows. Activating a window on another desktop also switches it.
// - GNOME Wayland: no supported virtual-desktop API without a shell extension.
//   Every operation returns `desktop_unsupported`, never a silent wmctrl call
//   against XWayland.
//
// `runOnDesktop` only runs a non-current desktop when a driver reports
// backgroundAction support. No driver here claims it, so the call fails closed
// with a descriptive error instead of pretending.

export type DesktopDriverKind = "x11-wmctrl" | "x11-xdotool" | "kwin-scripting" | "gnome-wayland" | "unsupported"

export type DesktopErrorCode =
  | "desktop_unsupported"
  | "desktop_not_installed"
  | "desktop_invalid_request"
  | "desktop_operation_failed"
  | "desktop_not_verified"
  | "desktop_background_action_unsupported"

export interface DesktopError {
  readonly code: DesktopErrorCode
  readonly message: string
}

export interface DesktopOperation<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: DesktopError
}

export interface DesktopInfo {
  readonly id: string
  readonly index: number
  readonly name: string
  readonly current: boolean
}

export interface DesktopCapabilities {
  readonly kind: DesktopDriverKind
  readonly backend?: string
  readonly list: boolean
  readonly create: boolean
  readonly switch: boolean
  readonly moveWindow: boolean
  readonly focus: boolean
  readonly current: boolean
  // True only when a driver can act on a window on a non-current desktop
  // without changing which desktop the user is looking at.
  readonly backgroundAction: boolean
  readonly reasons: readonly string[]
}

export interface DesktopToolPresence {
  readonly wmctrl: boolean
  readonly xdotool: boolean
}

export interface DesktopSelectionInput {
  readonly session: LinuxSessionType
  readonly compositor: LinuxCompositor
  readonly tools: DesktopToolPresence
  readonly kwinScripting?: boolean
}

export interface DesktopSelection {
  readonly kind: DesktopDriverKind
  readonly available: boolean
  readonly reason: string
}

export type DesktopRunner = KWinRunner

export interface DesktopSessionOptions {
  readonly runner?: DesktopRunner
  readonly env?: Record<string, string | undefined>
  readonly session?: LinuxSessionType
  readonly compositor?: LinuxCompositor
  readonly driver?: DesktopDriver
  readonly kwin?: KWinClient
}

export interface DesktopDriver {
  readonly kind: DesktopDriverKind
  capabilities(): DesktopCapabilities
  list(): Promise<DesktopOperation<DesktopInfo[]>>
  create(name: string): Promise<DesktopOperation<DesktopInfo>>
  switch(id: string): Promise<DesktopOperation<DesktopInfo>>
  moveWindow(windowId: string, desktopId: string): Promise<DesktopOperation<void>>
  focus(id: string): Promise<DesktopOperation<DesktopInfo>>
  current(): Promise<DesktopOperation<DesktopInfo>>
}

export interface DesktopRunResult<T> {
  readonly desktop: DesktopInfo
  readonly current: DesktopInfo
  readonly switched: boolean
  readonly value: T
}

const NAME_LIMIT = 64

export function selectDesktopDriver(input: DesktopSelectionInput): DesktopSelection {
  if (input.session === "wayland") {
    if (input.compositor === "kwin") {
      if (input.kwinScripting === true) {
        return { kind: "kwin-scripting", available: true, reason: "KWin scripting exposes virtual desktops and window desktop assignment." }
      }
      return {
        kind: "unsupported",
        available: false,
        reason: "KWin is the compositor but org.kde.KWin scripting is unavailable; virtual desktops cannot be managed.",
      }
    }
    if (input.compositor === "gnome") {
      return {
        kind: "gnome-wayland",
        available: false,
        reason: "GNOME Wayland has no supported virtual-desktop API without a shell extension or a portal that exposes desktop control.",
      }
    }
    return {
      kind: "unsupported",
      available: false,
      reason: "This Wayland compositor exposes no supported virtual-desktop API. X11 tools such as wmctrl only see XWayland and are not used.",
    }
  }
  if (input.session === "x11") {
    if (input.tools.wmctrl) {
      return { kind: "x11-wmctrl", available: true, reason: "wmctrl provides EWMH virtual-desktop listing and control on X11." }
    }
    if (input.tools.xdotool) {
      return {
        kind: "x11-xdotool",
        available: true,
        reason: "xdotool provides X11 virtual-desktop counting, switching, and window desktop assignment; desktop names are not exposed.",
      }
    }
    return {
      kind: "unsupported",
      available: false,
      reason: "X11 virtual desktops require wmctrl or xdotool, and neither is installed.",
    }
  }
  return { kind: "unsupported", available: false, reason: "The Linux session type is unknown, so no desktop driver can be selected." }
}

export function desktopCapabilitiesFor(selection: DesktopSelection): DesktopCapabilities {
  const baseReasons = [selection.reason]
  if (selection.kind === "x11-wmctrl") {
    return {
      kind: selection.kind,
      backend: "wmctrl",
      list: true,
      create: true,
      switch: true,
      moveWindow: true,
      focus: true,
      current: true,
      backgroundAction: false,
      reasons: [
        ...baseReasons,
        "Switching or focusing a desktop changes the user's visible desktop. Background actions are refused rather than hidden.",
        "Creating a desktop grows the EWMH desktop count; the window manager may name it automatically.",
      ],
    }
  }
  if (selection.kind === "x11-xdotool") {
    return {
      kind: selection.kind,
      backend: "xdotool",
      list: true,
      create: true,
      switch: true,
      moveWindow: true,
      focus: true,
      current: true,
      backgroundAction: false,
      reasons: [
        ...baseReasons,
        "xdotool exposes desktop counts and indexes, not desktop names.",
        "Switching or focusing a desktop changes the user's visible desktop. Background actions are refused rather than hidden.",
      ],
    }
  }
  if (selection.kind === "kwin-scripting") {
    return {
      kind: selection.kind,
      backend: "org.kde.KWin scripting",
      list: true,
      create: true,
      switch: true,
      moveWindow: true,
      focus: true,
      current: true,
      backgroundAction: false,
      reasons: [
        ...baseReasons,
        "KWin activates a window on its own desktop and therefore changes the visible desktop; background focus is refused.",
        "Window desktop assignment uses the scripting API and is verified by re-reading the window's desktops.",
      ],
    }
  }
  if (selection.kind === "gnome-wayland") {
    return {
      kind: selection.kind,
      backend: "none",
      list: false,
      create: false,
      switch: false,
      moveWindow: false,
      focus: false,
      current: false,
      backgroundAction: false,
      reasons: baseReasons,
    }
  }
  return {
    kind: "unsupported",
    backend: "none",
    list: false,
    create: false,
    switch: false,
    moveWindow: false,
    focus: false,
    current: false,
    backgroundAction: false,
    reasons: baseReasons,
  }
}

function failure<T>(code: DesktopErrorCode, message: string): DesktopOperation<T> {
  return { ok: false, error: { code, message } }
}

function invalidDesktopName(name: string): string | undefined {
  const trimmed = name.trim()
  if (trimmed.length === 0) return "A desktop name is required."
  if (trimmed.length > NAME_LIMIT) return `A desktop name must be at most ${NAME_LIMIT} characters.`
  if (/[\u0000-\u001f]/.test(trimmed)) return "A desktop name cannot contain control characters."
  return undefined
}

function desktopIdOf(id: string): string | undefined {
  const trimmed = id.trim()
  if (trimmed.length === 0 || trimmed.length > 128) return undefined
  if (/[\s\u0000-\u001f]/.test(trimmed)) return undefined
  return trimmed
}

function desktopIndex(id: string): number | undefined {
  if (!/^\d+$/.test(id.trim())) return undefined
  const value = Number(id)
  return Number.isInteger(value) && value >= 0 ? value : undefined
}

function windowIdOf(id: string): string | undefined {
  const trimmed = id.trim().replace(/^(?:x11|kwin):/, "")
  if (/^0x[0-9a-f]+$/i.test(trimmed)) return trimmed.toLowerCase()
  if (/^\d+$/.test(trimmed)) return trimmed
  if (/^\{?[0-9a-f-]{8,}\}?$/i.test(trimmed)) return trimmed
  return undefined
}

export function parseWmctrlDesktops(stdout: string): DesktopInfo[] {
  return stdout
    .split("\n")
    .flatMap((line): DesktopInfo[] => {
      const trimmed = line.trim()
      if (trimmed.length === 0) return []
      const match = trimmed.match(/^(\d+)\s+([*-])\s+(.*)$/)
      if (match === null) return []
      const index = Number(match[1])
      if (!Number.isInteger(index) || index < 0) return []
      // wmctrl pads the name after the geometry columns; split on two or more
      // spaces so a single-space desktop name is not truncated.
      const columns = (match[3] ?? "").split(/\s{2,}/)
      const last = (columns[columns.length - 1] ?? "").trim()
      const name = last === "N/A" ? "" : last
      return [
        {
          id: String(index),
          index,
          name: name.length > 0 ? name : `Desktop ${index + 1}`,
          current: match[2] === "*",
        },
      ]
    })
}

export interface WmctrlWindowDesktop {
  readonly id: string
  readonly desktop: number
  readonly title: string
}

export function parseWmctrlWindows(stdout: string): WmctrlWindowDesktop[] {
  return stdout
    .split("\n")
    .flatMap((line): WmctrlWindowDesktop[] => {
      const match = line.trim().match(/^(0x[0-9a-f]+)\s+(-?\d+)\s+\S+\s*(.*)$/i)
      if (match === null) return []
      const desktop = Number(match[2])
      if (!Number.isInteger(desktop)) return []
      return [
        {
          id: (match[1] ?? "").toLowerCase(),
          desktop,
          title: (match[3] ?? "").trim(),
        },
      ]
    })
}

function withCurrent(desktops: readonly DesktopInfo[], id: string): DesktopInfo | undefined {
  return desktops.find((desktop) => desktop.id === id)
}

class X11WmctrlDriver implements DesktopDriver {
  readonly kind = "x11-wmctrl" as const
  private readonly runner: DesktopRunner
  private readonly env: Record<string, string> | undefined

  constructor(runner: DesktopRunner, env?: Record<string, string | undefined>) {
    this.runner = runner
    this.env = env as Record<string, string> | undefined
  }

  capabilities(): DesktopCapabilities {
    return desktopCapabilitiesFor(selectDesktopDriver({ session: "x11", compositor: "other", tools: { wmctrl: true, xdotool: false } }))
  }

  private async run(args: readonly string[]): Promise<DesktopOperation<string>> {
    const result = await this.runner("wmctrl", args, 5000, this.env).catch(() => undefined)
    if (result === undefined) return failure("desktop_not_installed", "wmctrl could not be run.")
    return { ok: true, value: result.stdout }
  }

  async list(): Promise<DesktopOperation<DesktopInfo[]>> {
    const output = await this.run(["-d"])
    if (!output.ok) return failure(output.error?.code ?? "desktop_operation_failed", output.error?.message ?? "wmctrl failed.")
    const desktops = parseWmctrlDesktops(output.value ?? "")
    if (desktops.length === 0) return failure("desktop_operation_failed", "wmctrl reported no virtual desktops.")
    return { ok: true, value: desktops }
  }

  async create(name: string): Promise<DesktopOperation<DesktopInfo>> {
    const invalid = invalidDesktopName(name)
    if (invalid !== undefined) return failure("desktop_invalid_request", invalid)
    const before = await this.list()
    if (!before.ok) return failure(before.error?.code ?? "desktop_operation_failed", before.error?.message ?? "wmctrl could not list desktops.")
    const count = before.value?.length ?? 0
    const grown = await this.run(["-n", String(count + 1)])
    if (!grown.ok) return failure(grown.error?.code ?? "desktop_operation_failed", grown.error?.message ?? "wmctrl could not create a desktop.")
    const after = await this.list()
    if (!after.ok) return failure(after.error?.code ?? "desktop_operation_failed", after.error?.message ?? "wmctrl could not verify the new desktop.")
    const added = after.value?.filter((desktop) => !before.value?.some((existing) => existing.id === desktop.id)) ?? []
    if (added.length !== 1) {
      return failure("desktop_not_verified", `wmctrl did not report exactly one new desktop (saw ${added.length}); the requested name "${name}" is not applied by wmctrl.`)
    }
    return { ok: true, value: added[0]! }
  }

  async switch(id: string): Promise<DesktopOperation<DesktopInfo>> {
    const index = desktopIndex(id)
    if (index === undefined) return failure("desktop_invalid_request", `Invalid virtual desktop id "${id}".`)
    const switched = await this.run(["-s", String(index)])
    if (!switched.ok) return failure(switched.error?.code ?? "desktop_operation_failed", switched.error?.message ?? "wmctrl could not switch desktops.")
    const after = await this.list()
    if (!after.ok) return failure(after.error?.code ?? "desktop_operation_failed", after.error?.message ?? "wmctrl could not verify the switch.")
    const target = withCurrent(after.value ?? [], id)
    if (target === undefined || target.current !== true) {
      return failure("desktop_not_verified", `wmctrl did not report desktop ${id} as current after the switch.`)
    }
    return { ok: true, value: target }
  }

  async moveWindow(windowId: string, desktopId: string): Promise<DesktopOperation<void>> {
    const index = desktopIndex(desktopId)
    if (index === undefined) return failure("desktop_invalid_request", `Invalid virtual desktop id "${desktopId}".`)
    const window = windowIdOf(windowId)
    if (window === undefined) {
      return failure("desktop_invalid_request", "Moving a window needs an X11 window id (0x...) or numeric id, not a title.")
    }
    const moved = await this.run(["-i", "-r", window, "-t", String(index)])
    if (!moved.ok) return failure(moved.error?.code ?? "desktop_operation_failed", moved.error?.message ?? "wmctrl could not move the window.")
    const listed = await this.run(["-l"])
    if (!listed.ok) return failure(listed.error?.code ?? "desktop_operation_failed", listed.error?.message ?? "wmctrl could not verify the window move.")
    const observed = parseWmctrlWindows(listed.value ?? "").find((candidate) => candidate.id === window)
    if (observed === undefined) {
      return failure("desktop_not_verified", `wmctrl did not list window ${window} after the move.`)
    }
    if (observed.desktop !== index) {
      return failure(
        "desktop_not_verified",
        `wmctrl reports window ${window} on desktop ${observed.desktop}, not ${index}.`,
      )
    }
    return { ok: true, value: undefined }
  }

  focus(id: string): Promise<DesktopOperation<DesktopInfo>> {
    return this.switch(id)
  }

  async current(): Promise<DesktopOperation<DesktopInfo>> {
    const desktops = await this.list()
    if (!desktops.ok) return failure(desktops.error?.code ?? "desktop_operation_failed", desktops.error?.message ?? "wmctrl could not list desktops.")
    const currentDesktop = desktops.value?.find((desktop) => desktop.current)
    if (currentDesktop === undefined) return failure("desktop_not_verified", "wmctrl did not mark any desktop as current.")
    return { ok: true, value: currentDesktop }
  }
}

class X11XdotoolDriver implements DesktopDriver {
  readonly kind = "x11-xdotool" as const
  private readonly runner: DesktopRunner
  private readonly env: Record<string, string> | undefined

  constructor(runner: DesktopRunner, env?: Record<string, string | undefined>) {
    this.runner = runner
    this.env = env as Record<string, string> | undefined
  }

  capabilities(): DesktopCapabilities {
    return desktopCapabilitiesFor(selectDesktopDriver({ session: "x11", compositor: "other", tools: { wmctrl: false, xdotool: true } }))
  }

  private async run(args: readonly string[]): Promise<string | undefined> {
    const result = await this.runner("xdotool", args, 5000, this.env).catch(() => undefined)
    return result?.stdout
  }

  private async count(): Promise<number | undefined> {
    const output = await this.run([ "get_num_desktops" ])
    if (output === undefined) return undefined
    const value = Number(output.trim())
    return Number.isInteger(value) && value > 0 ? value : undefined
  }

  async list(): Promise<DesktopOperation<DesktopInfo[]>> {
    const [count, currentOutput] = await Promise.all([this.count(), this.run(["get_desktop"])])
    if (count === undefined) return failure("desktop_operation_failed", "xdotool did not report a desktop count.")
    const current = currentOutput === undefined ? undefined : Number(currentOutput.trim())
    return {
      ok: true,
      value: Array.from({ length: count }, (_, index) => ({
        id: String(index),
        index,
        name: `Desktop ${index + 1}`,
        current: current === index,
      })),
    }
  }

  async create(name: string): Promise<DesktopOperation<DesktopInfo>> {
    const invalid = invalidDesktopName(name)
    if (invalid !== undefined) return failure("desktop_invalid_request", invalid)
    const current = await this.count()
    if (current === undefined) return failure("desktop_operation_failed", "xdotool did not report a desktop count.")
    const changed = await this.run(["set_num_desktops", String(current + 1)])
    if (changed === undefined) return failure("desktop_operation_failed", "xdotool could not create a desktop.")
    const after = await this.list()
    if (!after.ok) return failure(after.error?.code ?? "desktop_operation_failed", after.error?.message ?? "xdotool could not verify the new desktop.")
    const added = after.value?.find((desktop) => desktop.index === current)
    if (added === undefined) return failure("desktop_not_verified", "xdotool did not report a new desktop after the count change.")
    return { ok: true, value: added }
  }

  async switch(id: string): Promise<DesktopOperation<DesktopInfo>> {
    const index = desktopIndex(id)
    if (index === undefined) return failure("desktop_invalid_request", `Invalid virtual desktop id "${id}".`)
    const switched = await this.run(["set_desktop", String(index)])
    if (switched === undefined) return failure("desktop_operation_failed", "xdotool could not switch desktops.")
    const after = await this.list()
    if (!after.ok) return failure(after.error?.code ?? "desktop_operation_failed", after.error?.message ?? "xdotool could not verify the switch.")
    const target = after.value?.find((desktop) => desktop.index === index)
    if (target === undefined || target.current !== true) {
      return failure("desktop_not_verified", `xdotool did not report desktop ${id} as current after the switch.`)
    }
    return { ok: true, value: target }
  }

  async moveWindow(windowId: string, desktopId: string): Promise<DesktopOperation<void>> {
    const index = desktopIndex(desktopId)
    if (index === undefined) return failure("desktop_invalid_request", `Invalid virtual desktop id "${desktopId}".`)
    const window = windowIdOf(windowId)
    if (window === undefined) {
      return failure("desktop_invalid_request", "xdotool window desktop assignment needs an X11 window id.")
    }
    const numeric = /^0x[0-9a-f]+$/i.test(window) ? String(Number.parseInt(window, 16)) : window
    if (!/^\d+$/.test(numeric)) {
      return failure("desktop_invalid_request", "xdotool window desktop assignment needs a numeric X11 window id.")
    }
    const moved = await this.run(["set_desktop_for_window", numeric, String(index)])
    if (moved === undefined) return failure("desktop_operation_failed", "xdotool could not move the window.")
    const observed = await this.run(["get_desktop_for_window", numeric])
    const actual = observed === undefined ? undefined : Number(observed.trim())
    if (actual !== index) {
      return failure(
        "desktop_not_verified",
        `xdotool reports window ${numeric} on desktop ${actual === undefined ? "unknown" : actual}, not ${index}.`,
      )
    }
    return { ok: true, value: undefined }
  }

  focus(id: string): Promise<DesktopOperation<DesktopInfo>> {
    return this.switch(id)
  }

  async current(): Promise<DesktopOperation<DesktopInfo>> {
    const desktops = await this.list()
    if (!desktops.ok) return failure(desktops.error?.code ?? "desktop_operation_failed", desktops.error?.message ?? "xdotool could not list desktops.")
    const currentDesktop = desktops.value?.find((desktop) => desktop.current)
    if (currentDesktop === undefined) return failure("desktop_not_verified", "xdotool did not report a current desktop.")
    return { ok: true, value: currentDesktop }
  }
}

class KWinDesktopDriver implements DesktopDriver {
  readonly kind = "kwin-scripting" as const
  private readonly client: KWinClient

  constructor(client: KWinClient) {
    this.client = client
  }

  capabilities(): DesktopCapabilities {
    return desktopCapabilitiesFor(selectDesktopDriver({ session: "wayland", compositor: "kwin", tools: { wmctrl: false, xdotool: false }, kwinScripting: true }))
  }

  async list(): Promise<DesktopOperation<DesktopInfo[]>> {
    const result = await this.client.listDesktops()
    if (!result.ok || result.value === undefined) {
      return failure("desktop_operation_failed", result.error ?? "KWin did not return a desktop list.")
    }
    return {
      ok: true,
      value: result.value.map((desktop, index) => ({
        id: desktop.id,
        index,
        name: desktop.name.length > 0 ? desktop.name : `Desktop ${index + 1}`,
        current: desktop.current,
      })),
    }
  }

  async create(name: string): Promise<DesktopOperation<DesktopInfo>> {
    const invalid = invalidDesktopName(name)
    if (invalid !== undefined) return failure("desktop_invalid_request", invalid)
    const before = await this.list()
    if (!before.ok) return failure(before.error?.code ?? "desktop_operation_failed", before.error?.message ?? "KWin could not list desktops.")
    const result = await this.client.createDesktop(name.trim())
    if (!result.ok) return failure("desktop_operation_failed", result.error ?? "KWin could not create a desktop.")
    const after = await this.list()
    if (!after.ok) return failure(after.error?.code ?? "desktop_operation_failed", after.error?.message ?? "KWin could not verify the new desktop.")
    const added = after.value?.filter((desktop) => !before.value?.some((existing) => existing.id === desktop.id)) ?? []
    if (added.length !== 1) {
      return failure("desktop_not_verified", `KWin did not report exactly one new virtual desktop (saw ${added.length}).`)
    }
    return { ok: true, value: added[0]! }
  }

  async switch(id: string): Promise<DesktopOperation<DesktopInfo>> {
    const targetId = desktopIdOf(id)
    if (targetId === undefined) return failure("desktop_invalid_request", `Invalid KWin virtual desktop id "${id}".`)
    const result = await this.client.switchDesktop(targetId)
    if (!result.ok) return failure("desktop_operation_failed", result.error ?? "KWin could not switch desktops.")
    const after = await this.list()
    if (!after.ok) return failure(after.error?.code ?? "desktop_operation_failed", after.error?.message ?? "KWin could not verify the switch.")
    const target = withCurrent(after.value ?? [], targetId)
    if (target === undefined || target.current !== true) {
      return failure("desktop_not_verified", `KWin did not report desktop ${targetId} as current after the switch.`)
    }
    return { ok: true, value: target }
  }

  async moveWindow(windowId: string, desktopId: string): Promise<DesktopOperation<void>> {
    const targetId = desktopIdOf(desktopId)
    if (targetId === undefined) return failure("desktop_invalid_request", `Invalid KWin virtual desktop id "${desktopId}".`)
    const result = await this.client.moveWindowToDesktop(windowId, targetId)
    if (!result.ok) return failure("desktop_operation_failed", result.error ?? "KWin could not move the window.")
    const moved = result.value
    if (moved === undefined || !moved.desktopIds.includes(targetId)) {
      return failure("desktop_not_verified", `KWin did not report window ${windowId} on desktop ${targetId} after the move.`)
    }
    return { ok: true, value: undefined }
  }

  focus(id: string): Promise<DesktopOperation<DesktopInfo>> {
    return this.switch(id)
  }

  async current(): Promise<DesktopOperation<DesktopInfo>> {
    const desktops = await this.list()
    if (!desktops.ok) return failure(desktops.error?.code ?? "desktop_operation_failed", desktops.error?.message ?? "KWin could not list desktops.")
    const currentDesktop = desktops.value?.find((desktop) => desktop.current)
    if (currentDesktop === undefined) return failure("desktop_not_verified", "KWin did not mark any virtual desktop as current.")
    return { ok: true, value: currentDesktop }
  }
}

class UnsupportedDesktopDriver implements DesktopDriver {
  readonly kind: DesktopDriverKind
  private readonly selection: DesktopSelection

  constructor(selection: DesktopSelection) {
    this.kind = selection.kind
    this.selection = selection
  }

  capabilities(): DesktopCapabilities {
    return desktopCapabilitiesFor(this.selection)
  }

  list(): Promise<DesktopOperation<DesktopInfo[]>> {
    return Promise.resolve(failure("desktop_unsupported", this.selection.reason))
  }

  create(): Promise<DesktopOperation<DesktopInfo>> {
    return Promise.resolve(failure("desktop_unsupported", this.selection.reason))
  }

  switch(): Promise<DesktopOperation<DesktopInfo>> {
    return Promise.resolve(failure("desktop_unsupported", this.selection.reason))
  }

  moveWindow(): Promise<DesktopOperation<void>> {
    return Promise.resolve(failure("desktop_unsupported", this.selection.reason))
  }

  focus(): Promise<DesktopOperation<DesktopInfo>> {
    return Promise.resolve(failure("desktop_unsupported", this.selection.reason))
  }

  current(): Promise<DesktopOperation<DesktopInfo>> {
    return Promise.resolve(failure("desktop_unsupported", this.selection.reason))
  }
}

async function toolPresent(runner: DesktopRunner, tool: string, env?: Record<string, string>): Promise<boolean> {
  return runner("which", [tool], 3000, env).then(
    (result) => result.stdout.trim().length > 0,
    () => false,
  )
}

export async function createDesktopDriver(options: DesktopSessionOptions = {}): Promise<DesktopDriver> {
  if (options.driver !== undefined) return options.driver
  const env = options.env ?? process.env
  const session = options.session ?? detectSessionType(env)
  const compositor = options.compositor ?? detectCompositor(env)
  const runner: DesktopRunner =
    options.runner ??
    ((file, args, timeoutMs, runnerEnv) =>
      new Promise((resolve, reject) => {
        execFile(
          file,
          [...args],
          { timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, ...(runnerEnv ?? {}) } },
          (error, stdout, stderr) => {
            if (error) reject(error)
            else resolve({ stdout: String(stdout), stderr: String(stderr) })
          },
        )
      }))
  const kwin =
    options.kwin ??
    (compositor === "kwin"
      ? createKWinClient({ runner, env: env as Record<string, string | undefined> })
      : undefined)
  const kwinScripting = kwin === undefined ? false : await kwin.available().catch(() => false)
  const selection = selectDesktopDriver({
    session,
    compositor,
    tools: {
      wmctrl: session === "x11" ? await toolPresent(runner, "wmctrl", env as Record<string, string>) : false,
      xdotool: session === "x11" ? await toolPresent(runner, "xdotool", env as Record<string, string>) : false,
    },
    ...(kwinScripting ? { kwinScripting } : {}),
  })
  if (selection.kind === "x11-wmctrl") return new X11WmctrlDriver(runner, env)
  if (selection.kind === "x11-xdotool") return new X11XdotoolDriver(runner, env)
  if (selection.kind === "kwin-scripting" && kwin !== undefined) return new KWinDesktopDriver(kwin)
  return new UnsupportedDesktopDriver(selection)
}

async function driverFor(options: DesktopSessionOptions | undefined): Promise<DesktopDriver> {
  return createDesktopDriver(options ?? {})
}

export async function desktopCapabilities(options: DesktopSessionOptions = {}): Promise<DesktopCapabilities> {
  const driver = await driverFor(options)
  return driver.capabilities()
}

export async function listDesktops(options?: DesktopSessionOptions): Promise<DesktopOperation<DesktopInfo[]>> {
  return (await driverFor(options)).list()
}

export async function createDesktop(name: string, options?: DesktopSessionOptions): Promise<DesktopOperation<DesktopInfo>> {
  const invalid = invalidDesktopName(name)
  if (invalid !== undefined) return failure("desktop_invalid_request", invalid)
  return (await driverFor(options)).create(name)
}

export async function switchDesktop(id: string, options?: DesktopSessionOptions): Promise<DesktopOperation<DesktopInfo>> {
  if (desktopIdOf(id) === undefined) {
    return failure("desktop_invalid_request", `Invalid virtual desktop id "${id}".`)
  }
  return (await driverFor(options)).switch(id)
}

export async function moveWindowToDesktop(
  windowId: string,
  desktopId: string,
  options?: DesktopSessionOptions,
): Promise<DesktopOperation<void>> {
  if (desktopIdOf(desktopId) === undefined) {
    return failure("desktop_invalid_request", `Invalid virtual desktop id "${desktopId}".`)
  }
  // Window identity is an X11 id (0x.../decimal) or a KWin internal UUID. A
  // title is not an id and must not reach a driver that would guess at it.
  // `x11:`/`kwin:` backend refs are accepted as a convenience.
  const window = windowIdOf(windowId)
  if (window === undefined) {
    return failure(
      "desktop_invalid_request",
      "Moving a window needs a window id (X11 0x.../numeric or KWin UUID), not a title.",
    )
  }
  return (await driverFor(options)).moveWindow(window, desktopId)
}

export async function focusDesktop(id: string, options?: DesktopSessionOptions): Promise<DesktopOperation<DesktopInfo>> {
  if (desktopIdOf(id) === undefined) {
    return failure("desktop_invalid_request", `Invalid virtual desktop id "${id}".`)
  }
  return (await driverFor(options)).focus(id)
}

export async function currentDesktop(options?: DesktopSessionOptions): Promise<DesktopOperation<DesktopInfo>> {
  return (await driverFor(options)).current()
}

// Run one caller-provided action on a selected desktop. On a current desktop
// this is a straight pass-through. On a non-current desktop every shipped
// driver reports backgroundAction:false, so the call fails closed with an
// error that names the limitation instead of switching the user's desktop
// behind their back.
export async function runOnDesktop<T>(
  input: { readonly desktop: string; readonly run: () => Promise<T> },
  options: DesktopSessionOptions = {},
): Promise<DesktopOperation<DesktopRunResult<T>>> {
  const driver = await driverFor(options)
  const listed = await driver.list()
  if (!listed.ok || listed.value === undefined) {
    return failure(listed.error?.code ?? "desktop_operation_failed", listed.error?.message ?? "The virtual desktop list could not be read.")
  }
  const target = listed.value.find((desktop) => desktop.id === input.desktop)
  const current = await driver.current()
  if (!current.ok || current.value === undefined) {
    return failure("desktop_not_verified", current.error?.message ?? "The current desktop could not be read.")
  }
  if (target === undefined) {
    return failure("desktop_invalid_request", `No virtual desktop with id "${input.desktop}" exists.`)
  }
  if (target.id === current.value.id) {
    const value = await input.run()
    return { ok: true, value: { desktop: target, current: current.value, switched: false, value } }
  }
  const capabilities = driver.capabilities()
  if (!capabilities.backgroundAction) {
    return failure(
      "desktop_background_action_unsupported",
      `Running an action on desktop "${target.name}" (${target.id}) while the user stays on "${current.value.name}" (${current.value.id}) is not supported by ${capabilities.kind}. The action was refused instead of switching the user's desktop.`,
    )
  }
  const switched = await driver.switch(target.id)
  if (!switched.ok) return failure(switched.error?.code ?? "desktop_operation_failed", switched.error?.message ?? "Switching desktops failed.")
  const value = await input.run()
  const restored = await driver.switch(current.value.id)
  if (!restored.ok) {
    return failure(
      "desktop_not_verified",
      `The action ran, but the original desktop could not be restored: ${restored.error?.message ?? "unknown error"}.`,
    )
  }
  return { ok: true, value: { desktop: target, current: current.value, switched: true, value } }
}
