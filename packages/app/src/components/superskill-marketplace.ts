import type { OpsScope } from "@/utils/ops-client"
import type { Superskill, SuperskillBridge, SuperskillMethod, SuperskillSummary } from "@/superskills"
import {
  isPlainData,
  isRecord,
  packIssue,
  PACK_ITEM_ID,
  PACK_MAX_ITEMS,
  PACK_SCOPE,
  parsePackJSON,
  readLine,
  readName,
  readPackEnvelope,
  readStringArray,
  readText,
  readUnknownFields,
  hasSecret,
  redactLocalText,
  redactSecrets,
  safePackName,
  uniqueByName,
  unsafeLabel,
  uniqueExportName,
  byteLength,
  type PackEnvelope,
  type PackIssue,
  type PackMeta,
  type PackResult,
} from "./marketplace-pack"

export const SUPERSKILL_PACK_FORMAT = "omnia.superskill-pack/v1" as const

// Mirrors the scopes the server accepts for superskills. The renderer cannot
// import server code, so the list is repeated here and checked at import time.
export const SUPERSKILL_SCOPES: readonly OpsScope[] = [
  "SCREEN_READ",
  "UI_READ",
  "UI_CONTROL",
  "KEYBOARD",
  "POINTER",
  "CLIPBOARD_READ",
  "CLIPBOARD_WRITE",
  "FILES_READ",
  "FILES_WRITE",
  "FILES_DELETE",
  "PROCESS_READ",
  "PROCESS_EXECUTE",
  "NETWORK",
  "BROWSER",
  "SECRETS",
]
const SCOPE_SET = new Set<string>(SUPERSKILL_SCOPES)
const SUPERSKILL_ID = /^[a-z0-9][a-z0-9-]{1,63}$/
const METHOD_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const FORBIDDEN_ITEM_KEYS = new Set(["bridge", "command", "url", "env"])
const ITEM_KEYS = ["id", "name", "description", "instructions", "scopes", "methods"] as const

export interface SuperskillPackMethod {
  name: string
  description: string
  parameters?: Record<string, unknown>
  scopes?: string[]
}

export interface SuperskillPackItem {
  id: string
  name: string
  description: string
  instructions: string
  scopes: string[]
  methods: SuperskillPackMethod[]
}

export interface SuperskillPack extends PackMeta {
  format: typeof SUPERSKILL_PACK_FORMAT
  superskills: SuperskillPackItem[]
}

export interface SuperskillPackPlanItem {
  item: SuperskillPackItem
  status: "new" | "duplicate"
  duplicateBy?: "id" | "name"
}

export interface SuperskillPackPlan {
  items: SuperskillPackPlanItem[]
  installable: SuperskillPackItem[]
}

export interface SuperskillPackExportOptions {
  name: string
  description: string
  author: string
  id?: string
  version?: string
  now?: number
}

export type BridgeResult =
  | { ok: true; bridge: SuperskillBridge }
  | { ok: false; reason: "command" | "url" | "https" }

export function parseSuperskillPack(value: unknown): PackResult<SuperskillPack> {
  const envelope = readPackEnvelope(value, SUPERSKILL_PACK_FORMAT, "superskills")
  if (!envelope.ok) return envelope
  return superskillPackFromEnvelope(envelope.pack)
}

function superskillPackFromEnvelope(envelope: PackEnvelope): PackResult<SuperskillPack> {
  const issues: PackIssue[] = []
  envelope.permissions.scopes.forEach((scope, index) => {
    if (!SCOPE_SET.has(scope)) issues.push(packIssue("unsupported-scope", `permissions.scopes[${index}]`, scope))
  })
  const declared = new Set(envelope.permissions.scopes)
  const items = envelope.items.flatMap((raw, index) => {
    const item = readSuperskillItem(raw, `superskills[${index}]`, declared, issues)
    return item ? [item] : []
  })
  uniqueByName(items, "superskills", issues)
  if (issues.length > 0) return { ok: false, issues }
  const { items: _items, ...meta } = envelope
  return {
    ok: true,
    pack: { ...meta, format: SUPERSKILL_PACK_FORMAT, superskills: items },
  }
}

export function parseSuperskillPackJSON(text: unknown): PackResult<SuperskillPack> {
  const envelope = parsePackJSON(text, SUPERSKILL_PACK_FORMAT, "superskills")
  if (!envelope.ok) return envelope
  return superskillPackFromEnvelope(envelope.pack)
}

export function planSuperskillPackImport(
  pack: SuperskillPack,
  existing: readonly SuperskillSummary[],
): SuperskillPackPlan {
  const ids = new Set(existing.map((skill) => skill.id))
  const names = new Set(existing.map((skill) => skill.name.trim().toLowerCase()))
  const items = pack.superskills.map((item) => {
    const duplicateBy = ids.has(item.id)
      ? ("id" as const)
      : names.has(item.name.trim().toLowerCase())
        ? ("name" as const)
        : undefined
    return {
      item,
      status: duplicateBy ? ("duplicate" as const) : ("new" as const),
      ...(duplicateBy ? { duplicateBy } : {}),
    }
  })
  return {
    items,
    installable: items.flatMap((item) => (item.status === "new" ? [item.item] : [])),
  }
}

/**
 * Build a local superskill from a pack item and a bridge the user typed. Packs
 * never carry commands, URLs, or environment values, so installation cannot
 * execute anything on its own. The skill starts disabled.
 */
export function buildSuperskillFromPack(
  pack: SuperskillPack,
  item: SuperskillPackItem,
  input: unknown,
): { ok: true; skill: Superskill } | { ok: false; reason: "command" | "url" | "https" } {
  const bridge = buildSuperskillBridge(input)
  if (!bridge.ok) return bridge
  return {
    ok: true,
    skill: {
      id: item.id,
      name: item.name,
      description: item.description,
      instructions: item.instructions,
      enabled: false,
      version: pack.version,
      author: pack.author,
      ...(item.scopes.length > 0 ? { scopes: item.scopes } : {}),
      bridge: bridge.bridge,
      methods: item.methods.map((method) => ({
        name: method.name,
        description: method.description,
        ...(method.parameters ? { parameters: method.parameters } : {}),
        ...(method.scopes && method.scopes.length > 0 ? { scopes: method.scopes } : {}),
      })),
    },
  }
}

export function buildSuperskillBridge(input: unknown): BridgeResult {
  if (!isRecord(input)) return { ok: false, reason: "command" }
  if (input.type === "http") {
    if (typeof input.url !== "string") return { ok: false, reason: "url" }
    const value = input.url.trim()
    if (value.length === 0 || value.length > 2000) return { ok: false, reason: "url" }
    const url = parseURL(value)
    if (!url || url.protocol !== "https:" || url.username || url.password) return { ok: false, reason: "https" }
    return { ok: true, bridge: { type: "http", url: value, timeoutMs: 30000 } }
  }
  if (typeof input.command !== "string") return { ok: false, reason: "command" }
  const command = input.command.trim()
  if (command.length === 0 || command.length > 500 || /[\u0000-\u001f\u007f]/.test(command)) {
    return { ok: false, reason: "command" }
  }
  return { ok: true, bridge: { type: "stdio", command, timeoutMs: 30000 } }
}

/**
 * Build a portable superskill pack. Bridge commands, URLs, environment values,
 * and anything that could execute on another machine are dropped. Instructions
 * and method descriptions travel after local-path redaction.
 */
export function buildSuperskillPack(
  skills: readonly Superskill[],
  options: SuperskillPackExportOptions,
): SuperskillPack {
  const now = options.now ?? Date.now()
  const used = new Set<string>()
  const names = new Set<string>()
  const items = skills.slice(0, PACK_MAX_ITEMS).map((skill, index) => {
    const scopes = (skill.scopes ?? []).filter((scope): scope is OpsScope => SCOPE_SET.has(scope))
    return {
      id: exportSkillID(skill, index, used),
      name: uniqueExportName(unsafeLabel(skill.name) ? skill.id : skill.name, names),
      description: (redactSecrets(redactLocalText(skill.description)) ?? skill.name).slice(0, 300),
      instructions: (redactSecrets(redactLocalText(skill.instructions)) ?? "").slice(0, 8000),
      scopes,
      methods: skill.methods.slice(0, 16).flatMap((method) => {
        const name = METHOD_NAME.test(method.name) ? method.name : undefined
        if (!name) return []
        const methodScopes = (method.scopes ?? []).filter((scope): scope is OpsScope => SCOPE_SET.has(scope))
        const parameters =
          method.parameters &&
          isPlainData(method.parameters) &&
          !hasSecret(method.parameters) &&
          byteLength(JSON.stringify(method.parameters)) <= 16 * 1024
            ? method.parameters
            : undefined
        return [
          {
            name,
            description: (redactSecrets(redactLocalText(method.description)) ?? name).slice(0, 300),
            ...(parameters ? { parameters } : {}),
            ...(methodScopes.length > 0 ? { scopes: methodScopes } : {}),
          },
        ]
      }),
    } satisfies SuperskillPackItem
  })
  const id = options.id ?? `user.${now.toString(36)}`
  return {
    format: SUPERSKILL_PACK_FORMAT,
    id,
    name: safePackName(options.name, id),
    description: options.description,
    author: options.author,
    version: options.version ?? "1.0.0",
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    permissions: {
      scopes: [
        ...new Set(
          items.flatMap((item) => [
            ...item.scopes,
            ...item.methods.flatMap((method) => method.scopes ?? []),
          ]),
        ),
      ],
    },
    superskills: items,
  }
}

function readSuperskillItem(
  value: unknown,
  path: string,
  declared: ReadonlySet<string>,
  issues: PackIssue[],
): SuperskillPackItem | undefined {
  if (!isRecord(value)) {
    issues.push(packIssue("not-object", path))
    return
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_ITEM_KEYS.has(key)) issues.push(packIssue("bridge-not-allowed", `${path}.${key}`))
  }
  readUnknownFields(value, path, ITEM_KEYS, issues)
  const id = readItemSlug(value.id, `${path}.id`, issues)
  const name = readName(value.name, `${path}.name`, issues)
  const description = readLine(value.description, `${path}.description`, 300, issues)
  const instructions = readText(value.instructions, `${path}.instructions`, 8000, issues) ?? ""
  const scopes = readItemScopes(value.scopes, `${path}.scopes`, declared, issues)
  const methods = readMethods(value.methods, `${path}.methods`, declared, issues)
  if (!id || !name || !description) return
  return { id, name, description, instructions, scopes, methods }
}

function readItemSlug(value: unknown, path: string, issues: PackIssue[]): string | undefined {
  if (typeof value !== "string" || !SUPERSKILL_ID.test(value)) {
    issues.push(packIssue(typeof value === "string" ? "invalid-field" : "missing-field", path))
    return
  }
  return value
}

function readItemScopes(
  value: unknown,
  path: string,
  declared: ReadonlySet<string>,
  issues: PackIssue[],
): string[] {
  const scopes = readStringArray(value, path, 16, 64, issues, PACK_SCOPE) ?? []
  return scopes.filter((scope, index) => {
    if (!SCOPE_SET.has(scope)) {
      issues.push(packIssue("unsupported-scope", `${path}[${index}]`, scope))
      return false
    }
    if (!declared.has(scope)) {
      issues.push(packIssue("scope-not-declared", `${path}[${index}]`, scope))
      return false
    }
    return true
  })
}

function readMethods(
  value: unknown,
  path: string,
  declared: ReadonlySet<string>,
  issues: PackIssue[],
): SuperskillPackMethod[] {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push(packIssue("missing-field", path))
    return []
  }
  if (value.length > 16) {
    issues.push(packIssue("invalid-field", path))
    return []
  }
  const names = new Set<string>()
  return value.flatMap((raw, index) => {
    const methodPath = `${path}[${index}]`
    if (!isRecord(raw)) {
      issues.push(packIssue("not-object", methodPath))
      return []
    }
    readUnknownFields(raw, methodPath, ["name", "description", "parameters", "scopes"], issues)
    const name = readLine(raw.name, `${methodPath}.name`, 64, issues)
    if (!name || !METHOD_NAME.test(name)) {
      if (name) issues.push(packIssue("invalid-field", `${methodPath}.name`))
      return []
    }
    if (names.has(name)) {
      issues.push(packIssue("duplicate-name", methodPath, name))
      return []
    }
    names.add(name)
    const description = readLine(raw.description, `${methodPath}.description`, 300, issues)
    const parameters = readParameters(raw.parameters, `${methodPath}.parameters`, issues)
    const scopes = readItemScopes(raw.scopes, `${methodPath}.scopes`, declared, issues)
    if (!description) return []
    return [
      {
        name,
        description,
        ...(parameters ? { parameters } : {}),
        ...(scopes.length > 0 ? { scopes } : {}),
      },
    ]
  })
}

function readParameters(
  value: unknown,
  path: string,
  issues: PackIssue[],
): Record<string, unknown> | undefined {
  if (value === undefined) return
  if (!isRecord(value) || !isPlainData(value)) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  if (byteLength(JSON.stringify(value)) > 16 * 1024) {
    issues.push(packIssue("invalid-field", path))
    return
  }
  return value
}

function exportSkillID(skill: Superskill, index: number, used: Set<string>): string {
  const base = skill.id
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
  const id = base.length >= 2 ? base : `skill-${index + 1}`
  const unique = used.has(id) ? `${id.slice(0, 56)}-${index + 1}` : id
  used.add(unique)
  return PACK_ITEM_ID.test(unique) ? unique : `skill-${index + 1}`
}

function parseURL(value: string): URL | undefined {
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

const COMMUNITY_RAW: readonly unknown[] = [
  {
    format: SUPERSKILL_PACK_FORMAT,
    id: "community.browser-notes",
    name: "Browser notes",
    description: "Capture page text and outlines without leaving the session.",
    author: "Omnia",
    version: "1.0.0",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    permissions: { scopes: ["BROWSER", "FILES_READ"] },
    superskills: [
      {
        id: "browser-notes",
        name: "Browser notes",
        description: "Capture the visible page as a short note.",
        instructions:
          "Use this skill when the user asks what is on the current page. Capture the visible text first, then summarize it in the user's words. Never submit forms or follow links without asking.",
        scopes: ["BROWSER"],
        methods: [
          {
            name: "capture",
            description: "Return the visible page text.",
            parameters: { type: "object", properties: {} },
          },
          {
            name: "outline",
            description: "Return the headings and links on the page.",
            parameters: { type: "object", properties: {} },
          },
        ],
      },
      {
        id: "file-digest",
        name: "File digest",
        description: "Summarize a text file before it enters context.",
        instructions:
          "Use this skill before reading a long text file. Return the headings, the first lines of each section, and the line count. Read only the path the user named.",
        scopes: ["FILES_READ"],
        methods: [
          {
            name: "digest",
            description: "Return headings and the first lines of a file.",
            parameters: {
              type: "object",
              properties: { path: { type: "string", description: "File to read" } },
              required: ["path"],
            },
          },
        ],
      },
    ],
  },
]

export const COMMUNITY_SUPERSKILL_PACKS: readonly SuperskillPack[] = COMMUNITY_RAW.flatMap((raw) => {
  const parsed = parseSuperskillPack(raw)
  return parsed.ok ? [parsed.pack] : []
})
