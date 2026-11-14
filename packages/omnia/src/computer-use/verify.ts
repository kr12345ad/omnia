import { createHash } from "node:crypto"
import { readFile, stat } from "node:fs/promises"

// Generic post-action verification. The contract is the same one the desktop
// reliability program uses: a result is "verified" only when a read-back
// performed after the action confirms it. A missing read-back is
// "not_verified"; a platform that cannot perform the read-back at all is
// "unsupported". Neither is ever a pass.

export type VerifyStatus = "verified" | "not_verified" | "unsupported"

export interface ActionEvidence {
  readonly kind: string
  readonly value?: unknown
  readonly description?: string
}

export interface VerificationResult {
  readonly status: VerifyStatus
  readonly reason: string
  readonly evidence: readonly ActionEvidence[]
}

export interface VerifyActionInput<T> {
  readonly action: string
  // Omit when the platform cannot read the target back. That returns
  // "unsupported" instead of inventing a result.
  readonly read?: () => Promise<T | undefined>
  readonly expect?: (value: T) => boolean
  readonly describe?: (value: T) => string
  readonly evidenceKind?: string
  readonly unsupportedReason?: string
}

function verified(reason: string, evidence: readonly ActionEvidence[]): VerificationResult {
  return { status: "verified", reason, evidence }
}

function notVerified(reason: string, evidence: readonly ActionEvidence[] = []): VerificationResult {
  return { status: "not_verified", reason, evidence }
}

function unsupported(reason: string): VerificationResult {
  return { status: "unsupported", reason, evidence: [] }
}

export async function verifyAction<T>(input: VerifyActionInput<T>): Promise<VerificationResult> {
  if (input.read === undefined || input.expect === undefined) {
    return unsupported(input.unsupportedReason ?? `${input.action} cannot be read back on this platform.`)
  }
  const read = input.read
  const expect = input.expect
  let actual: T | undefined
  try {
    actual = await read()
  } catch (error) {
    return notVerified(`${input.action} verification read failed: ${error instanceof Error ? error.message : String(error)}`, [
      { kind: "read-error", value: error instanceof Error ? error.message : String(error) },
    ])
  }
  if (actual === undefined) {
    return notVerified(`${input.action} could not be read back; no observation is not evidence of success.`)
  }
  const evidence: ActionEvidence = {
    kind: input.evidenceKind ?? "readback",
    value: actual,
    ...(input.describe === undefined ? {} : { description: input.describe(actual) }),
  }
  if (expect(actual)) {
    return verified(`${input.action} was confirmed by a post-action read-back.`, [evidence])
  }
  return notVerified(
    `${input.action} was not confirmed by the read-back${input.describe === undefined ? "." : `: ${input.describe(actual)}`}`,
    [evidence],
  )
}

export interface WindowIdentity {
  readonly id?: string
  readonly title: string
  readonly app?: string
}

// A focus action is confirmed only when the active window's title contains the
// title the request named (case-insensitive). The window the action claimed to
// focus is evidence of what was attempted, never proof.
export function verifyWindowFocus(input: {
  readonly expected: string
  readonly read: () => Promise<WindowIdentity | undefined>
  readonly action?: string
}): Promise<VerificationResult> {
  const expected = input.expected.trim().toLowerCase()
  if (expected.length === 0) {
    return Promise.resolve(notVerified("A focus verification needs the title the request named."))
  }
  return verifyAction<WindowIdentity>({
    action: input.action ?? "focus_window",
    read: input.read,
    evidenceKind: "active-window",
    describe: (window) => `${window.app === undefined ? "window" : window.app} — ${window.title}`,
    expect: (window) => {
      const title = window.title.toLowerCase()
      if (title.includes(expected)) return true
      return window.app !== undefined && window.app.toLowerCase().includes(expected)
    },
    unsupportedReason: "The active window cannot be read on this platform; focus cannot be verified.",
  })
}

export function verifyFieldValue(input: {
  readonly expected: string
  readonly read: () => Promise<string | undefined>
  readonly action?: string
  readonly mode?: "equals" | "contains"
}): Promise<VerificationResult> {
  const mode = input.mode ?? "equals"
  return verifyAction<string>({
    action: input.action ?? "field value",
    read: input.read,
    evidenceKind: "field-value",
    describe: (value) => `read "${value}"`,
    expect: (value) => (mode === "contains" ? value.includes(input.expected) : value === input.expected),
    unsupportedReason: "The field value cannot be read back on this platform.",
  })
}

export interface FileStatExpectation {
  readonly exists?: boolean
  readonly size?: number
  readonly mtimeMs?: number
  readonly sha256?: string
}

export interface FileStatReadback {
  readonly path: string
  readonly exists: boolean
  readonly size?: number
  readonly mtimeMs?: number
  readonly sha256?: string
}

export async function readFileStat(path: string, includeHash = false): Promise<FileStatReadback> {
  const info = await stat(path).catch(() => undefined)
  if (info === undefined) return { path, exists: false }
  const hash = includeHash ? createHash("sha256").update(await readFile(path)).digest("hex") : undefined
  return {
    path,
    exists: true,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ...(hash === undefined ? {} : { sha256: hash }),
  }
}

export function verifyFileStat(input: {
  readonly path: string
  readonly expectation: FileStatExpectation
  readonly action?: string
}): Promise<VerificationResult> {
  const includeHash = input.expectation.sha256 !== undefined
  return verifyAction<FileStatReadback>({
    action: input.action ?? `file ${input.path}`,
    read: () => readFileStat(input.path, includeHash),
    evidenceKind: "file-stat",
    describe: (value) =>
      value.exists
        ? `${value.path} exists (${value.size ?? "unknown"} bytes)`
        : `${value.path} does not exist`,
    expect: (value) => {
      if (input.expectation.exists !== undefined && value.exists !== input.expectation.exists) return false
      if (!value.exists) return input.expectation.exists === false
      if (input.expectation.size !== undefined && value.size !== input.expectation.size) return false
      if (input.expectation.mtimeMs !== undefined && value.mtimeMs !== input.expectation.mtimeMs) return false
      if (input.expectation.sha256 !== undefined && value.sha256 !== input.expectation.sha256) return false
      return true
    },
    unsupportedReason: `The file ${input.path} cannot be read on this platform.`,
  })
}

export type DbusPropertyRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
  env?: Record<string, string>,
) => Promise<{ readonly stdout: string; readonly stderr: string }>

export interface DbusPropertyReadback {
  readonly service: string
  readonly objectPath: string
  readonly interfaceName: string
  readonly property: string
  readonly value: string
}

// Parse the scalar out of `gdbus call` output for Properties.Get. Shapes seen:
//   (<'value'>,)  (true,)  (uint32 4,)  ('',)  (objectpath '/x',)
export function parseGVariantScalar(stdout: string): string | undefined {
  const trimmed = stdout.trim()
  if (trimmed.length === 0) return undefined
  const body = trimmed.replace(/^\(/, "").replace(/\)$/, "").trim()
  if (body.length === 0) return undefined
  if (/^(error|unknownmethod|no such)/i.test(body)) return undefined
  // gdbus wraps a variant value in angle brackets: (<'value'>,). Extract the
  // first quoted scalar regardless of the wrapper/type prefix.
  const quoted = body.match(/['"]([\s\S]*?)['"]/)
  if (quoted !== null) return quoted[1]
  const unwrapped =
    body.startsWith("<") && body.endsWith(">") ? body.slice(1, -1).trim() : body
  const typed = unwrapped.match(/^(?:uint32|uint64|int32|int64|uint16|int16|byte|boolean|objectpath|string|double)\s+(.+)$/i)
  if (typed !== null) return typed[1]?.trim().replace(/,$/, "")
  return unwrapped.split(",")[0]?.replace(/[<>]/g, "").trim()
}

export function verifyDbusProperty(input: {
  readonly service: string
  readonly objectPath: string
  readonly interfaceName: string
  readonly property: string
  readonly expected: string | ((value: string) => boolean)
  readonly runner: DbusPropertyRunner
  readonly systemBus?: boolean
  readonly action?: string
}): Promise<VerificationResult> {
  const bus = input.systemBus === true ? "--system" : "--session"
  return verifyAction<DbusPropertyReadback>({
    action: input.action ?? `DBus property ${input.interfaceName}.${input.property}`,
    read: async () => {
      const result = await input.runner(
        "gdbus",
        [
          "call",
          bus,
          "--dest",
          input.service,
          "--object-path",
          input.objectPath,
          "--method",
          "org.freedesktop.DBus.Properties.Get",
          input.interfaceName,
          input.property,
        ],
        5000,
      )
      const value = parseGVariantScalar(result.stdout)
      if (value === undefined) return undefined
      return {
        service: input.service,
        objectPath: input.objectPath,
        interfaceName: input.interfaceName,
        property: input.property,
        value,
      }
    },
    evidenceKind: "dbus-property",
    describe: (value) => `${value.interfaceName}.${value.property} = ${value.value}`,
    expect: (value) =>
      typeof input.expected === "string" ? value.value === input.expected : input.expected(value.value),
    unsupportedReason: `DBus property ${input.interfaceName}.${input.property} cannot be read on this platform.`,
  })
}
