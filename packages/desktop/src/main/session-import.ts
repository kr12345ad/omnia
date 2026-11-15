import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { readdir, readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { DatabaseSync, SQLInputValue } from "node:sqlite"

// Brings session history from another install into this one. Sources are read,
// never written: OpenCode SQLite databases (`opencode*.db`), OpenCode JSON
// storage trees (`storage/session/info`, message and part JSON), single
// exported session files, Codex CLI rollouts (`~/.codex/sessions/**`), Claude
// Code transcripts (`~/.claude/projects/**/*.jsonl`) and ChatGPT export
// conversations (`conversations.json`). Everything is inserted into the Omnia
// database with `INSERT OR IGNORE`, so importing twice adds only what is
// missing and an interrupted import resumes on the next run.
// See docs/session-import.md for the user-facing description.

export type ImportKind = "opencode" | "codex" | "claude" | "chatgpt"

export type ImportFormat =
  | "opencode-sqlite"
  | "opencode-sqlite-v2"
  | "opencode-json-storage"
  | "opencode-json-session"
  | "codex-rollout"
  | "claude-transcript"
  | "chatgpt-export"

export interface ImportSessionPreview {
  /** Stable selection id within its source. */
  readonly id: string
  readonly sessionId: string
  readonly title: string
  readonly created: number | null
  readonly updated: number | null
  readonly messages: number
}

export interface ImportSource {
  /** Stable identity derived from kind, format and path. */
  readonly id: string
  readonly kind: ImportKind
  readonly format: ImportFormat
  readonly path: string
  readonly bytes: number
  readonly sessions: number
  readonly messages: number
  readonly oldest: number | null
  readonly newest: number | null
  readonly items: ImportSessionPreview[]
  /** Non-fatal reasons some files were ignored (unknown JSON, unreadable rows). */
  readonly notes: string[]
}

export interface ImportScanResult {
  readonly sources: ImportSource[]
  /** True when entry, depth, time or session-preview limits stopped the walk. */
  readonly truncated: boolean
  /** Directory entries examined. */
  readonly scanned: number
  /** Candidate files skipped because their shape was not an importable session. */
  readonly skipped: number
  readonly errors: string[]
}

export interface ScanOptions {
  /** Extra directories to scan instead of the default home + XDG roots. */
  readonly roots?: string[]
  readonly maxEntries?: number
  readonly maxDepth?: number
  readonly maxMs?: number
  /** Skip this database path (normally the Omnia database itself). */
  readonly excludePath?: string
}

export interface ImportedSessionRef {
  readonly id: string
  readonly directory: string
  readonly title: string
}

export interface ImportReport {
  readonly source: string
  readonly kind: ImportKind
  readonly importedSessions: number
  readonly importedMessages: number
  readonly importedParts: number
  readonly skippedSessions: number
  readonly skippedParts: number
  /** Every selected session, including ones that were already present. */
  readonly sessions: ImportedSessionRef[]
  readonly errors: string[]
}

export interface ImportRunInput {
  readonly kind: ImportKind
  readonly path: string
  readonly format?: ImportFormat
  /** Import only these source session ids. Omit to import every session. */
  readonly sessionIds?: string[]
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

function randomBase62(length: number): string {
  let result = ""
  while (result.length < length) {
    for (const byte of randomBytes(length - result.length)) {
      if (byte < 248) result += BASE62[byte % 62]
      if (result.length === length) break
    }
  }
  return result
}

export function mintId(prefix: "ses" | "msg" | "prt" | "prj"): string {
  return `${prefix}_${randomBase62(26)}`
}

// Portable importers use content-derived ids so a rerun after the ledger is
// lost still lands on the same primary keys and `INSERT OR IGNORE` stays a
// no-op. Codex keeps random ids for compatibility with existing imports.
function stableId(prefix: "ses" | "msg" | "prt" | "prj", value: string): string {
  const digest = createHash("sha256").update(value).digest()
  let result = ""
  while (result.length < 26) {
    for (const byte of digest) {
      result += BASE62[byte % 62]
      if (result.length === 26) break
    }
  }
  return `${prefix}_${result}`
}

function sourceIdentity(kind: ImportKind, format: ImportFormat, path: string): string {
  return `src_${createHash("sha256").update(`${kind}:${format}:${path}`).digest("hex").slice(0, 20)}`
}

function sessionRef(id: string, directory: string | null | undefined, title: string | null | undefined): ImportedSessionRef {
  return { id, directory: directory ?? "", title: title ?? "" }
}

async function storedSessionRef(destDbPath: string, id: string): Promise<ImportedSessionRef | undefined> {
  const { DatabaseSync } = await import("node:sqlite")
  let db
  try {
    db = new DatabaseSync(destDbPath, { readOnly: true })
  } catch {
    return
  }
  try {
    const row = db.prepare("SELECT id, directory, title FROM session WHERE id = ?").get(id) as
      | { id: unknown; directory: unknown; title: unknown }
      | undefined
    if (row === undefined) return
    return sessionRef(String(row.id), typeof row.directory === "string" ? row.directory : "", typeof row.title === "string" ? row.title : "")
  } catch {
    return
  } finally {
    db.close()
  }
}

async function updateStoredSessionTitle(destDbPath: string, id: string, title: string): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite")
  let db
  try {
    db = new DatabaseSync(destDbPath)
  } catch {
    return
  }
  try {
    db.exec("PRAGMA busy_timeout = 5000")
    db.prepare("UPDATE session SET title = ? WHERE id = ?").run(title, id)
  } catch {
    // Title repair is best-effort; the import itself already succeeded.
  } finally {
    db.close()
  }
}

function codexMetaTitle(title: string): boolean {
  const value = title.trim()
  return value.length === 0 || /^current selected model id\s*:/i.test(value) || value.startsWith("<")
}

function toSql(value: unknown): SQLInputValue {
  if (value === null || value === undefined) return null
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value
  if (typeof value === "boolean") return value ? 1 : 0
  if (value instanceof Uint8Array || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return value as SQLInputValue
  }
  return JSON.stringify(value)
}

const DEFAULT_SCAN_ENTRIES = 200_000
const DEFAULT_SCAN_DEPTH = 14
const DEFAULT_SCAN_MS = 15_000
const MAX_JSON_BYTES = 50 * 1024 * 1024
const MAX_PREVIEW_SESSIONS = 5_000
const PREVIEW_CONCURRENCY = 4
const WALK_BATCH = 24

// Directories that are either regenerable, enormous, or private to another
// tool. Anything in this list is never descended into, so a checkout with a
// multi-gigabyte node_modules or a package cache cannot stall the scan.
const SKIPPED_DIRECTORIES = new Set(
  [
    "node_modules",
    "bower_components",
    "jspm_packages",
    ".git",
    ".hg",
    ".svn",
    "dist",
    "build",
    "out",
    "target",
    ".next",
    ".nuxt",
    ".turbo",
    ".parcel-cache",
    ".vite",
    ".cache",
    "cache",
    "caches",
    "cachestorage",
    ".npm",
    ".yarn",
    ".pnpm-store",
    ".bun",
    ".deno",
    ".gradle",
    ".m2",
    ".cargo",
    ".rustup",
    ".nvm",
    ".pyenv",
    ".venv",
    "venv",
    "__pycache__",
    "site-packages",
    "pods",
    "deriveddata",
    "trash",
    ".trash",
    "tmp",
    "temp",
    "logs",
    "coverage",
    ".nyc_output",
    "library",
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
  ].map((name) => name.toLowerCase()),
)

const SYSTEM_ROOTS = [
  "/proc",
  "/sys",
  "/dev",
  "/run",
  "/snap",
  "/usr",
  "/var",
  "/etc",
  "/boot",
  "/lib",
  "/lib64",
  "/bin",
  "/sbin",
  "/opt",
]

function isWithin(parent: string, child: string): boolean {
  const value = relative(resolve(parent), resolve(child))
  return value === "" || (!value.startsWith(`..${sep}`) && value !== ".." && !isAbsolute(value))
}

function defaultScanRoots(): string[] {
  const home = homedir()
  const candidates = [
    home,
    process.env.XDG_DATA_HOME,
    process.env.XDG_CONFIG_HOME,
    process.env.CODEX_HOME,
    process.env.CLAUDE_CONFIG_DIR,
    process.env.APPDATA,
    process.env.LOCALAPPDATA,
    join(home, "Downloads"),
    join(home, "Documents"),
    join(home, "Desktop"),
  ].filter((path): path is string => typeof path === "string" && path.length > 0 && existsSync(path))
  const roots = [...new Set(candidates.map((path) => resolve(path)))]
  // Walking `~` already covers Downloads/Documents/Desktop and the XDG roots
  // when they live under the home directory. Nested roots only duplicate work.
  return roots.filter(
    (path) =>
      !SYSTEM_ROOTS.some((root) => isWithin(root, path)) &&
      !roots.some((other) => other !== path && isWithin(other, path)),
  )
}

// Known tool directories are scanned before the general home tree so a large
// home folder cannot exhaust the entry budget before reaching them.
function priorityScanRoots(): string[] {
  const home = homedir()
  const data = process.env.XDG_DATA_HOME || join(home, ".local", "share")
  const config = process.env.XDG_CONFIG_HOME || join(home, ".config")
  return [
    join(data, "opencode"),
    join(config, "opencode"),
    process.env.CODEX_HOME || join(home, ".codex"),
    process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
    join(home, "Downloads"),
    join(home, "Documents"),
    join(home, "Desktop"),
  ].filter((path) => existsSync(path))
}

function storageRootOf(path: string): string | undefined {
  const parent = dirname(resolve(path))
  const grandparent = dirname(parent)
  if (basename(path) !== "info" || basename(parent) !== "session" || basename(grandparent) !== "storage") return
  return grandparent
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function optionalEpoch(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  return null
}

// OpenCode SQLite timestamps are already milliseconds. Never reinterpret small
// synthetic values as seconds: the source schema is authoritative.
function sqliteTime(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value))
  return optionalEpoch(value) ?? undefined
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await fn(items[index]!, index)
    }
  })
  await Promise.all(workers)
  return results
}

interface WalkResult {
  readonly dbFiles: string[]
  readonly storageRoots: string[]
  readonly jsonFiles: string[]
  readonly codexFiles: string[]
  readonly claudeFiles: string[]
  readonly chatGptFiles: string[]
  readonly scanned: number
  readonly truncated: boolean
}

async function walkSystem(roots: readonly string[], options: ScanOptions): Promise<WalkResult> {
  const maxEntries = options.maxEntries ?? DEFAULT_SCAN_ENTRIES
  const maxDepth = options.maxDepth ?? DEFAULT_SCAN_DEPTH
  const deadline = Date.now() + (options.maxMs ?? DEFAULT_SCAN_MS)
  const exclude = options.excludePath === undefined ? undefined : resolve(options.excludePath)
  const visited = new Set<string>()
  const dbFiles: string[] = []
  const storageRoots = new Set<string>()
  const jsonFiles: string[] = []
  const codexFiles: string[] = []
  const claudeFiles: string[] = []
  const chatGptFiles: string[] = []
  let scanned = 0
  let truncated = false
  let frontier = roots.map((path) => ({ path, depth: 0 }))

  while (frontier.length > 0) {
    if (Date.now() > deadline) {
      truncated = true
      break
    }
    if (scanned >= maxEntries) {
      truncated = true
      break
    }
    const batch = frontier.splice(0, WALK_BATCH)
    const next = await Promise.all(
      batch.map(async (entry) => {
        if (entry.depth > maxDepth) {
          truncated = true
          return []
        }
        if (scanned >= maxEntries) {
          truncated = true
          return []
        }
        const resolved = resolve(entry.path)
        if (visited.has(resolved)) return []
        visited.add(resolved)
        const storageRoot = storageRootOf(resolved)
        if (storageRoot !== undefined) {
          storageRoots.add(storageRoot)
          return []
        }
        let entries
        try {
          entries = await readdir(resolved, { withFileTypes: true })
        } catch {
          return []
        }
        const childDirectories: { path: string; depth: number }[] = []
        for (const child of entries) {
          if (scanned >= maxEntries) {
            truncated = true
            break
          }
          scanned += 1
          const full = join(resolved, child.name)
          if (child.isDirectory()) {
            if (SKIPPED_DIRECTORIES.has(child.name.toLowerCase())) continue
            if (child.name.toLowerCase() === "storage" && (await directoryExists(join(full, "session", "info")))) {
              storageRoots.add(full)
              continue
            }
            childDirectories.push({ path: full, depth: entry.depth + 1 })
            continue
          }
          if (!child.isFile()) continue
          if (exclude !== undefined && resolve(full) === exclude) continue
          if (/^opencode.*\.db$/i.test(child.name)) {
            dbFiles.push(full)
            continue
          }
          if (/^conversations.*\.json$/i.test(child.name)) {
            chatGptFiles.push(full)
            continue
          }
          if (/^rollout-.*\.jsonl$/i.test(child.name)) {
            codexFiles.push(full)
            continue
          }
          if (child.name.endsWith(".jsonl") && /(^|[\\/])\.claude([\\/]|$)/.test(resolved)) {
            claudeFiles.push(full)
            continue
          }
          if (
            /^session\.json$/i.test(child.name) ||
            /^ses_[\w.-]+\.json$/i.test(child.name) ||
            /\.session\.json$/i.test(child.name)
          ) {
            jsonFiles.push(full)
          }
        }
        const directories = new Map(
          entries.filter((child) => child.isDirectory()).map((child) => [child.name.toLowerCase(), join(resolved, child.name)]),
        )
        const sessionDirectory = directories.get("session")
        const messageDirectory = directories.get("message")
        const partDirectory = directories.get("part")
        if (sessionDirectory !== undefined && messageDirectory !== undefined && partDirectory !== undefined) {
          const sessionEntries = await readdir(sessionDirectory, { withFileTypes: true }).catch(() => [])
          if (
            sessionEntries.some(
              (child) =>
                (child.isDirectory() && child.name.toLowerCase() !== "info") ||
                (child.isFile() && child.name.endsWith(".json")),
            )
          ) {
            // v2 stores `session/<projectID>/<sessionID>.json`, `message/<sessionID>`,
            // and `part/<messageID>`. Keep walking `project`/`storage` because a
            // migrated data root can still contain a project-local v1 tree.
            storageRoots.add(resolved)
            return childDirectories.filter(
              (child) => !["session", "message", "part", "session_diff"].includes(basename(child.path).toLowerCase()),
            )
          }
        }
        return childDirectories
      }),
    )
    frontier = [...frontier, ...next.flat()]
  }

  const insideStorage = (path: string) => [...storageRoots].some((root) => isWithin(root, path))
  return {
    dbFiles: [...new Set(dbFiles)],
    storageRoots: [...storageRoots],
    jsonFiles: [...new Set(jsonFiles)].filter((path) => !insideStorage(path)),
    codexFiles: [...new Set(codexFiles)],
    claudeFiles: [...new Set(claudeFiles)],
    chatGptFiles: [...new Set(chatGptFiles)],
    scanned,
    truncated,
  }
}

interface PreviewResult {
  readonly source: ImportSource
  readonly truncated: boolean
  readonly skipped: number
}

function previewSource(
  source: {
    kind: ImportKind
    format: ImportFormat
    path: string
  },
  items: ImportSessionPreview[],
  bytes: number,
  notes: string[],
  truncated: boolean,
  skipped: number,
): PreviewResult {
  const sorted = items.toSorted(
    (a, b) => (b.updated ?? b.created ?? 0) - (a.updated ?? a.created ?? 0),
  )
  const times = sorted.flatMap((item) => [item.created, item.updated]).filter((time): time is number => time !== null)
  return {
    source: {
      id: sourceIdentity(source.kind, source.format, source.path),
      kind: source.kind,
      format: source.format,
      path: source.path,
      bytes,
      sessions: sorted.length,
      messages: sorted.reduce((sum, item) => sum + item.messages, 0),
      oldest: times.length > 0 ? Math.min(...times) : null,
      newest: times.length > 0 ? Math.max(...times) : null,
      items: sorted,
      notes,
    },
    truncated,
    skipped,
  }
}

function previewOpencodeV2(db: DatabaseSync, path: string): PreviewResult | undefined {
  try {
    const columns = columnNames(db, "session_v2")
    if (!columns.includes("id")) return undefined
    const title = columns.includes("title") ? "title" : "NULL AS title"
    const created = columns.includes("time_created") ? "time_created" : "NULL AS time_created"
    const updated = columns.includes("time_updated") ? "time_updated" : "NULL AS time_updated"
    const order = columns.includes("time_created") ? "time_created DESC" : "id"
    const rows = db
      .prepare(
        `SELECT id, ${title}, ${created}, ${updated} FROM session_v2 ORDER BY ${order} LIMIT ${MAX_PREVIEW_SESSIONS + 1}`,
      )
      .all() as Record<string, unknown>[]
    const truncated = rows.length > MAX_PREVIEW_SESSIONS
    const counts = new Map<string, number>()
    for (const row of db
      .prepare("SELECT session_id, COUNT(*) AS n FROM session_message GROUP BY session_id")
      .all() as Record<string, unknown>[]) {
      counts.set(String(row.session_id), Number(row.n ?? 0))
    }
    const items = rows.slice(0, MAX_PREVIEW_SESSIONS).flatMap((row) => {
      if (typeof row.id !== "string" || row.id.length === 0) return []
      return [
        {
          id: row.id,
          sessionId: row.id,
          title: typeof row.title === "string" ? row.title : "",
          created: sqliteTime(row.time_created) ?? null,
          updated: sqliteTime(row.time_updated) ?? null,
          messages: counts.get(row.id) ?? 0,
        },
      ]
    })
    if (items.length === 0) return undefined
    const notes = truncated ? [`Only the first ${MAX_PREVIEW_SESSIONS} sessions were listed.`] : []
    return previewSource(
      { kind: "opencode", format: "opencode-sqlite-v2", path },
      items,
      statSync(path).size,
      notes,
      truncated,
      0,
    )
  } catch {
    return undefined
  }
}

export async function previewOpencodeDb(path: string): Promise<PreviewResult | undefined> {
  const { DatabaseSync } = await import("node:sqlite")
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true })
  } catch {
    return undefined
  }
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    )
    if (tables.has("session_v2") && tables.has("session_message") && columnNames(db, "session_v2").includes("id")) {
      const count = Number(db.prepare("SELECT COUNT(*) AS n FROM session_v2").get()?.n ?? 0)
      if (count > 0) return previewOpencodeV2(db, path)
    }
    if (!tables.has("session")) return undefined
    const columns = columnNames(db, "session")
    if (!columns.includes("id")) return undefined
    if (!columns.includes("title") && !columns.includes("time_created") && !columns.includes("directory")) return undefined
    const messageTable = tables.has("message") ? "message" : tables.has("session_message") ? "session_message" : undefined
    if (messageTable === undefined) return undefined
    const title = columns.includes("title") ? "title" : "NULL AS title"
    const created = columns.includes("time_created") ? "time_created" : "NULL AS time_created"
    const updated = columns.includes("time_updated") ? "time_updated" : "NULL AS time_updated"
    const order = columns.includes("time_created") ? "time_created DESC" : "id"
    const rows = db
      .prepare(`SELECT id, ${title}, ${created}, ${updated} FROM session ORDER BY ${order} LIMIT ${MAX_PREVIEW_SESSIONS + 1}`)
      .all() as Record<string, unknown>[]
    const truncated = rows.length > MAX_PREVIEW_SESSIONS
    const counts = new Map<string, number>()
    for (const row of db
      .prepare(`SELECT session_id, COUNT(*) AS n FROM "${messageTable}" GROUP BY session_id`)
      .all() as Record<string, unknown>[]) {
      counts.set(String(row.session_id), Number(row.n ?? 0))
    }
    const items = rows.slice(0, MAX_PREVIEW_SESSIONS).flatMap((row) => {
      if (typeof row.id !== "string" || row.id.length === 0) return []
      const sessionID = row.id
      return [
        {
          id: sessionID,
          sessionId: sessionID,
          title: typeof row.title === "string" ? row.title : "",
          created: optionalEpoch(row.time_created),
          updated: optionalEpoch(row.time_updated),
          messages: counts.get(sessionID) ?? 0,
        },
      ]
    })
    if (items.length === 0) return undefined
    const notes: string[] = []
    if (truncated) notes.push(`Only the first ${MAX_PREVIEW_SESSIONS} sessions were listed.`)
    return previewSource(
      { kind: "opencode", format: "opencode-sqlite", path },
      items,
      statSync(path).size,
      notes,
      truncated,
      0,
    )
  } catch {
    return undefined
  } finally {
    db.close()
  }
}

async function countJsonMessages(directory: string): Promise<number> {
  try {
    return (await readdir(directory)).filter((name) => name.endsWith(".json")).length
  } catch {
    return 0
  }
}

async function jsonMigratedSessionFiles(root: string): Promise<string[]> {
  const sessionDirectory = join(root, "session")
  let entries
  try {
    entries = await readdir(sessionDirectory, { withFileTypes: true })
  } catch {
    return []
  }
  const files: string[] = []
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".json")) {
      files.push(join(sessionDirectory, entry.name))
      continue
    }
    if (!entry.isDirectory() || entry.name.toLowerCase() === "info") continue
    const projectDirectory = join(sessionDirectory, entry.name)
    const names = await readdir(projectDirectory).catch(() => [])
    files.push(...names.filter((name) => name.endsWith(".json")).map((name) => join(projectDirectory, name)))
  }
  return files.toSorted()
}

async function previewJsonSessionFiles(
  root: string,
  files: readonly string[],
  messageDirectory: (sessionID: string) => string,
): Promise<PreviewResult | undefined> {
  const truncated = files.length > MAX_PREVIEW_SESSIONS
  const taken = files.slice(0, MAX_PREVIEW_SESSIONS)
  let skipped = 0
  let bytes = 0
  const items = (
    await mapLimit(taken, 8, async (file): Promise<ImportSessionPreview | undefined> => {
      let value: unknown
      let modified: number | null = null
      try {
        const fileInfo = await stat(file)
        bytes += fileInfo.size
        modified = Math.round(fileInfo.mtimeMs)
        if (fileInfo.size > MAX_JSON_BYTES) return undefined
        value = JSON.parse(await readFile(file, "utf8")) as unknown
      } catch {
        return undefined
      }
      const info = jsonSessionInfo(value)
      if (info === undefined) {
        skipped += 1
        return undefined
      }
      const messages = await countJsonMessages(messageDirectory(info.id))
      const times = jsonSessionTimes(info.value)
      const created = times.created ?? modified
      return {
        id: info.id,
        sessionId: info.id,
        title: jsonSessionTitle(info.value),
        created,
        updated: times.updated ?? created,
        messages,
      }
    })
  ).filter((item): item is ImportSessionPreview => item !== undefined)
  if (items.length === 0) return undefined
  const notes: string[] = []
  if (skipped > 0) notes.push(`${skipped} JSON file(s) in the session index did not look like OpenCode sessions.`)
  if (truncated) notes.push(`Only the first ${MAX_PREVIEW_SESSIONS} sessions were listed.`)
  return previewSource({ kind: "opencode", format: "opencode-json-storage", path: root }, items, bytes, notes, truncated, skipped)
}

async function previewOpencodeJsonStorage(root: string): Promise<PreviewResult | undefined> {
  const v1 = await readdir(join(root, "session", "info")).catch(() => undefined)
  if (v1 !== undefined) {
    return previewJsonSessionFiles(
      root,
      v1.filter((name) => name.endsWith(".json")).toSorted().map((name) => join(root, "session", "info", name)),
      (sessionID) => join(root, "session", "message", sessionID),
    )
  }
  if (
    (await directoryExists(join(root, "session"))) &&
    (await directoryExists(join(root, "message"))) &&
    (await directoryExists(join(root, "part")))
  ) {
    return previewJsonSessionFiles(
      root,
      await jsonMigratedSessionFiles(root),
      (sessionID) => join(root, "message", sessionID),
    )
  }
  return undefined
}

async function previewOpencodeJsonSessionFile(path: string): Promise<PreviewResult | undefined> {
  let info
  let value: unknown
  try {
    info = await stat(path)
    if (info.size > MAX_JSON_BYTES) return undefined
    value = JSON.parse(await readFile(path, "utf8")) as unknown
  } catch {
    return undefined
  }
  const parsed = parseOpencodeSessionDocument(value, Math.round(info.mtimeMs))
  if (parsed.sessions.length === 0) return undefined
  const items = parsed.sessions.slice(0, MAX_PREVIEW_SESSIONS).map((session) => ({
    id: session.id,
    sessionId: session.id,
    title: jsonSessionTitle(session.info),
    created: session.created,
    updated: session.updated,
    messages: session.messages.length,
  }))
  const truncated = parsed.sessions.length > MAX_PREVIEW_SESSIONS
  return previewSource(
    { kind: "opencode", format: "opencode-json-session", path },
    items,
    info.size,
    parsed.notes,
    truncated,
    parsed.skipped,
  )
}

async function previewCodexFile(path: string): Promise<PreviewResult | undefined> {
  let info
  let text: string | undefined
  try {
    info = await stat(path)
    if (info.size <= MAX_TRANSCRIPT_BYTES) text = await readFile(path, "utf8")
  } catch {
    return undefined
  }
  const parsed = text === undefined ? undefined : parseCodexRollout(text, Math.round(info.mtimeMs))
  const messages = parsed?.messages ?? []
  if (parsed !== undefined && messages.length === 0) return undefined
  const times = messages.map((message) => message.time)
  const notes = text === undefined ? [`${path} is larger than 50 MB; it may not import.`] : []
  return previewSource(
    { kind: "codex", format: "codex-rollout", path },
    [
      {
        id: parsed?.id ?? basename(path, ".jsonl"),
        sessionId: parsed?.id ?? basename(path, ".jsonl"),
        title: codexTitle(messages, info.mtimeMs),
        created: times.length > 0 ? Math.min(...times) : Math.round(info.mtimeMs),
        updated: times.length > 0 ? Math.max(...times) : Math.round(info.mtimeMs),
        messages: messages.filter((message) => message.text.length > 0).length,
      },
    ],
    info.size,
    notes,
    false,
    0,
  )
}

async function previewClaudeFile(path: string): Promise<PreviewResult | undefined> {
  let info
  let text: string | undefined
  try {
    info = await stat(path)
    if (info.size <= MAX_TRANSCRIPT_BYTES) text = await readFile(path, "utf8")
  } catch {
    return undefined
  }
  const parsed = text === undefined ? undefined : parseClaudeTranscript(text, Math.round(info.mtimeMs))
  if (parsed !== undefined && parsed.messages.length === 0) return undefined
  const times = parsed?.messages.map((message) => message.time) ?? []
  const firstUser = parsed?.messages.find((message) => message.role === "user" && message.text.length > 0)?.text
  const notes = text === undefined ? [`${path} is larger than 50 MB; it may not import.`] : []
  return previewSource(
    { kind: "claude", format: "claude-transcript", path },
    [
      {
        id: parsed?.id ?? basename(path, ".jsonl"),
        sessionId: parsed?.id ?? basename(path, ".jsonl"),
        title: parsed?.title ?? titleOf(firstUser, ""),
        created: times.length > 0 ? Math.min(...times) : Math.round(info.mtimeMs),
        updated: times.length > 0 ? Math.max(...times) : Math.round(info.mtimeMs),
        messages: parsed?.messages.length ?? 0,
      },
    ],
    info.size,
    notes,
    false,
    0,
  )
}

async function previewChatGptFile(path: string): Promise<PreviewResult | undefined> {
  let info
  let value: unknown
  try {
    info = await stat(path)
    if (info.size > 200 * 1024 * 1024) return undefined
    value = JSON.parse(await readFile(path, "utf8")) as unknown
  } catch {
    return undefined
  }
  const conversations = parseChatGptConversations(value, Math.round(info.mtimeMs), dirname(path))
  if (conversations.length === 0) return undefined
  const items = conversations.map((conversation, index) => ({
    id: conversation.id ?? `conversation-${index}`,
    sessionId: conversation.id ?? `conversation-${index}`,
    title: conversation.title ?? titleOf(conversation.messages.find((message) => message.role === "user")?.text, ""),
    created: conversation.created,
    updated: conversation.updated,
    messages: conversation.messages.length,
  }))
  return previewSource({ kind: "chatgpt", format: "chatgpt-export", path }, items, info.size, [], false, 0)
}

async function previewPath(candidate: {
  kind: ImportKind
  format: ImportFormat
  path: string
}): Promise<PreviewResult | undefined> {
  switch (candidate.format) {
    case "opencode-sqlite":
      return previewOpencodeDb(candidate.path)
    case "opencode-json-storage":
      return previewOpencodeJsonStorage(candidate.path)
    case "opencode-json-session":
      return previewOpencodeJsonSessionFile(candidate.path)
    case "codex-rollout":
      return previewCodexFile(candidate.path)
    case "claude-transcript":
      return previewClaudeFile(candidate.path)
    case "chatgpt-export":
      return previewChatGptFile(candidate.path)
  }
}

export async function scanImportSources(options: ScanOptions = {}): Promise<ImportScanResult> {
  const started = Date.now()
  const maxMs = options.maxMs ?? DEFAULT_SCAN_MS
  const walks: WalkResult[] = []
  let budgetExhausted = false
  if (options.roots !== undefined) {
    walks.push(await walkSystem(options.roots.map((path) => resolve(path)), options))
  } else {
    const priority = await walkSystem(priorityScanRoots(), {
      ...options,
      maxEntries: Math.min(options.maxEntries ?? DEFAULT_SCAN_ENTRIES, 25_000),
      maxMs: Math.min(maxMs, 5_000),
    })
    walks.push(priority)
    const remainingEntries = (options.maxEntries ?? DEFAULT_SCAN_ENTRIES) - priority.scanned
    const remainingMs = maxMs - (Date.now() - started)
    if (remainingEntries > 0 && remainingMs > 0) {
      walks.push(
        await walkSystem(defaultScanRoots(), {
          ...options,
          maxEntries: remainingEntries,
          maxMs: remainingMs,
        }),
      )
    } else {
      budgetExhausted = true
    }
  }
  const storageRoots = new Set(walks.flatMap((walk) => walk.storageRoots))
  const insideStorage = (path: string) => [...storageRoots].some((root) => isWithin(root, path))
  const candidates = [
    ...walks.flatMap((walk) =>
      walk.dbFiles.map((path) => ({ kind: "opencode" as const, format: "opencode-sqlite" as const, path })),
    ),
    ...[...storageRoots].map((path) => ({
      kind: "opencode" as const,
      format: "opencode-json-storage" as const,
      path,
    })),
    ...walks.flatMap((walk) =>
      walk.jsonFiles
        .filter((path) => !insideStorage(path))
        .map((path) => ({ kind: "opencode" as const, format: "opencode-json-session" as const, path })),
    ),
    ...walks.flatMap((walk) =>
      walk.codexFiles.map((path) => ({ kind: "codex" as const, format: "codex-rollout" as const, path })),
    ),
    ...walks.flatMap((walk) =>
      walk.claudeFiles.map((path) => ({ kind: "claude" as const, format: "claude-transcript" as const, path })),
    ),
    ...walks.flatMap((walk) =>
      walk.chatGptFiles.map((path) => ({ kind: "chatgpt" as const, format: "chatgpt-export" as const, path })),
    ),
  ]
    .filter((candidate) => {
      if (options.excludePath === undefined) return true
      return resolve(candidate.path) !== resolve(options.excludePath)
    })
    .filter(
      (candidate, index, list) =>
        list.findIndex((entry) => entry.kind === candidate.kind && entry.format === candidate.format && entry.path === candidate.path) === index,
    )
  const previews = await mapLimit(candidates, PREVIEW_CONCURRENCY, (candidate) => previewPath(candidate))
  const found = previews.filter((preview): preview is PreviewResult => preview !== undefined)
  const scanned = walks.reduce((sum, walk) => sum + walk.scanned, 0)
  return {
    sources: found
      .map((preview) => preview.source)
      .toSorted((a, b) => (b.newest ?? 0) - (a.newest ?? 0)),
    truncated:
      budgetExhausted ||
      walks.some((walk) => walk.truncated) ||
      found.some((preview) => preview.truncated) ||
      (options.roots === undefined && scanned >= (options.maxEntries ?? DEFAULT_SCAN_ENTRIES)),
    scanned,
    skipped: found.reduce((sum, preview) => sum + preview.skipped, 0) + (candidates.length - found.length),
    errors: [],
  }
}

export async function detectImportSources(omniaDbPath?: string): Promise<ImportSource[]> {
  return (await scanImportSources({ excludePath: omniaDbPath })).sources
}

export interface CodexMessage {
  readonly role: "user" | "assistant"
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: { readonly name: string; readonly args: string; readonly result: string }[]
  readonly time: number
}

export interface ParsedCodexRollout {
  readonly id: string | undefined
  readonly cwd: string | undefined
  readonly model: string | undefined
  readonly messages: CodexMessage[]
}

function toEpochMs(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  return fallback
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((entry) => {
        if (typeof entry === "string") return entry
        if (typeof entry === "object" && entry !== null) {
          const text = (entry as { text?: unknown }).text
          return typeof text === "string" ? text : ""
        }
        return ""
      })
      .join("")
  }
  return ""
}

// Codex CLI rollout transcripts: one JSON object per line, {type, timestamp,
// payload}. Tolerates unknown shapes and version skew: only session_meta,
// response_item (message/reasoning/function_call[_output]) and event_msg
// (user_message/agent_message) are read, everything else is skipped.
export function parseCodexRollout(text: string, fallbackTime: number): ParsedCodexRollout {
  let id: string | undefined
  let cwd: string | undefined
  let model: string | undefined
  const outputs = new Map<string, string>()
  const messages: CodexMessage[] = []
  let sawResponseItems = false
  const eventFallback: CodexMessage[] = []
  const lines = text.split("\n")
  // First pass: header fields and tool outputs (outputs routinely arrive far
  // from their calls, so pairing needs the full file, not streaming order).
  for (const line of lines) {
    if (line.trim().length === 0 || line.length > 1024 * 1024) continue
    let record: { type?: unknown; payload?: unknown }
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof record !== "object" || record === null) continue
    const payload = (typeof record.payload === "object" && record.payload !== null ? record.payload : {}) as Record<
      string,
      unknown
    >
    if (record.type === "session_meta") {
      if (typeof payload.id === "string") id = payload.id
      if (typeof payload.cwd === "string") cwd = payload.cwd
      if (typeof payload.model === "string") model = payload.model
    } else if (record.type === "turn_context") {
      if (cwd === undefined && typeof payload.cwd === "string") cwd = payload.cwd
    } else if (record.type === "response_item") {
      sawResponseItems = true
      const kind = payload.type
      if (kind === "function_call_output" || kind === "custom_tool_call_output") {
        const callId = typeof payload.call_id === "string" ? payload.call_id : ""
        if (callId.length > 0) outputs.set(callId, textOf(payload.output ?? payload.result ?? ""))
      }
    }
  }
  // Second pass: messages in file order, with outputs already paired.
  for (const line of lines) {
    if (line.trim().length === 0 || line.length > 1024 * 1024) continue
    let record: { type?: unknown; timestamp?: unknown; payload?: unknown }
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof record !== "object" || record === null) continue
    const time = toEpochMs(record.timestamp, fallbackTime)
    const payload = (typeof record.payload === "object" && record.payload !== null ? record.payload : {}) as Record<
      string,
      unknown
    >
    switch (record.type) {
      case "response_item": {
        const kind = payload.type
        if (kind === "message") {
          const role = payload.role === "assistant" ? "assistant" : "user"
          const text = textOf(payload.content)
          if (text.length > 0) messages.push({ role, text, reasoning: "", toolCalls: [], time })
        } else if (kind === "reasoning") {
          const text = textOf(payload.content ?? payload.summary ?? payload.text)
          if (text.length > 0) messages.push({ role: "assistant", text: "", reasoning: text, toolCalls: [], time })
        } else if (kind === "function_call" || kind === "custom_tool_call") {
          const name = typeof payload.name === "string" ? payload.name : "tool"
          const callId = typeof payload.call_id === "string" ? payload.call_id : typeof payload.id === "string" ? payload.id : ""
          const args = payload.arguments ?? payload.input ?? ""
          messages.push({
            role: "assistant",
            text: "",
            reasoning: "",
            toolCalls: [{ name, args: typeof args === "string" ? args : JSON.stringify(args), result: outputs.get(callId) ?? "" }],
            time,
          })
        }
        break
      }
      case "event_msg": {
        const kind = payload.type
        if (kind === "user_message" || kind === "agent_message") {
          const text = typeof payload.message === "string" ? payload.message : textOf(payload.message)
          if (text.length > 0) {
            eventFallback.push({ role: kind === "user_message" ? "user" : "assistant", text, reasoning: "", toolCalls: [], time })
          }
        }
        break
      }
      default:
        break
    }
  }
  return { id, cwd, model, messages: sawResponseItems ? messages : eventFallback }
}

export interface TranscriptAttachment {
  readonly mime: string
  readonly filename: string
  readonly dataUrl: string
}

export interface TranscriptMessage {
  readonly role: "user" | "assistant"
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: { readonly name: string; readonly args: string; readonly result: string }[]
  readonly attachments: TranscriptAttachment[]
  readonly time: number
}

export interface ParsedTranscript {
  readonly id: string | undefined
  readonly cwd: string | undefined
  readonly model: string | undefined
  readonly title: string | undefined
  readonly messages: TranscriptMessage[]
}

function transcriptMessage(message: {
  role: "user" | "assistant"
  text: string
  reasoning?: string
  toolCalls?: { name: string; args: string; result: string }[]
  attachments?: TranscriptAttachment[]
  time: number
}): TranscriptMessage {
  return {
    role: message.role,
    text: message.text,
    reasoning: message.reasoning ?? "",
    toolCalls: message.toolCalls ?? [],
    attachments: message.attachments ?? [],
    time: message.time,
  }
}

function textFromBlocks(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return textOf(content)
  return content
    .flatMap((block) => {
      if (typeof block === "string") return [block]
      if (typeof block !== "object" || block === null) return []
      const entry = block as { type?: unknown; text?: unknown }
      if (entry.type === "tool_result" || entry.type === "tool_use") return []
      return typeof entry.text === "string" ? [entry.text] : []
    })
    .join("")
}

function imageAttachment(block: unknown): TranscriptAttachment | undefined {
  if (typeof block !== "object" || block === null) return
  const entry = block as { type?: unknown; source?: unknown; mime_type?: unknown; filename?: unknown }
  const source =
    typeof entry.source === "object" && entry.source !== null ? (entry.source as Record<string, unknown>) : undefined
  const mime =
    typeof entry.mime_type === "string"
      ? entry.mime_type
      : typeof source?.media_type === "string"
        ? source.media_type
        : undefined
  const data = typeof source?.data === "string" ? source.data : undefined
  if (entry.type !== "image" || !mime || !data) return
  return {
    mime,
    filename: typeof entry.filename === "string" ? entry.filename : `image.${mime.split("/")[1] ?? "png"}`,
    dataUrl: `data:${mime};base64,${data}`,
  }
}

// Claude Code writes one JSON object per line to `~/.claude/projects/<project>
// /<session>.jsonl`. User and assistant turns use the Anthropic message shape:
// assistant content blocks carry text, thinking and tool_use; tool results
// arrive later as user blocks with `tool_result`. Sidechains are subagent
// transcripts and permission records are pending approvals, so both are
// deliberately skipped.
export function parseClaudeTranscript(text: string, fallbackTime: number): ParsedTranscript {
  const toolResults = new Map<string, string>()
  const lines = text.split("\n")
  for (const line of lines) {
    if (line.trim().length === 0 || line.length > 1024 * 1024) continue
    let record: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== "object" || parsed === null) continue
      record = parsed as Record<string, unknown>
    } catch {
      continue
    }
    const message =
      typeof record.message === "object" && record.message !== null
        ? (record.message as Record<string, unknown>)
        : undefined
    const content = message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (typeof block !== "object" || block === null) continue
      const entry = block as { type?: unknown; tool_use_id?: unknown; content?: unknown; is_error?: unknown }
      if (entry.type !== "tool_result" || typeof entry.tool_use_id !== "string") continue
      toolResults.set(entry.tool_use_id, textOf(entry.content))
    }
  }

  let id: string | undefined
  let cwd: string | undefined
  let model: string | undefined
  let title: string | undefined
  const messages: TranscriptMessage[] = []
  for (const line of lines) {
    if (line.trim().length === 0 || line.length > 1024 * 1024) continue
    let record: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== "object" || parsed === null) continue
      record = parsed as Record<string, unknown>
    } catch {
      continue
    }
    const type = typeof record.type === "string" ? record.type : ""
    // Pending approvals, queued operations and subagent sidechains are state,
    // not history. Credentials never live in transcripts; skipping these
    // records also keeps any approval prompt text out of Omnia.
    if (record.isSidechain === true) continue
    if (
      ["summary", "system", "permission", "approval", "file-history-snapshot", "queue-operation", "progress"].includes(
        type,
      )
    ) {
      if (type === "summary" && typeof record.summary === "string") title = record.summary
      continue
    }
    if (typeof record.sessionId === "string") id = record.sessionId
    if (typeof record.cwd === "string") cwd = record.cwd
    const message =
      typeof record.message === "object" && record.message !== null
        ? (record.message as Record<string, unknown>)
        : undefined
    if (!message) continue
    if (typeof message.model === "string") model = message.model
    const role = message.role === "assistant" ? "assistant" : message.role === "user" ? "user" : undefined
    if (!role) continue
    const time = toEpochMs(record.timestamp ?? message.timestamp, fallbackTime)
    const content = message.content
    const attachments = Array.isArray(content)
      ? content.flatMap((block) => {
          const attachment = imageAttachment(block)
          return attachment ? [attachment] : []
        })
      : []
    if (role === "user") {
      const text = textFromBlocks(content)
      if (text.trim().length === 0 && attachments.length === 0) continue
      messages.push(transcriptMessage({ role, text, attachments, time }))
      continue
    }
    const text: string[] = []
    const reasoning: string[] = []
    const toolCalls: { name: string; args: string; result: string }[] = []
    if (Array.isArray(content)) {
      for (const block of content) {
        if (typeof block !== "object" || block === null) continue
        const entry = block as {
          type?: unknown
          text?: unknown
          thinking?: unknown
          id?: unknown
          name?: unknown
          input?: unknown
        }
        if (entry.type === "text" && typeof entry.text === "string") text.push(entry.text)
        if (entry.type === "thinking" && typeof entry.thinking === "string") reasoning.push(entry.thinking)
        if (entry.type === "tool_use") {
          const callID = typeof entry.id === "string" ? entry.id : ""
          toolCalls.push({
            name: typeof entry.name === "string" ? entry.name : "tool",
            args: typeof entry.input === "string" ? entry.input : JSON.stringify(entry.input ?? {}),
            result: toolResults.get(callID) ?? "",
          })
        }
      }
    } else if (typeof content === "string") {
      text.push(content)
    }
    const body = text.join("")
    if (body.trim().length === 0 && reasoning.length === 0 && toolCalls.length === 0 && attachments.length === 0) continue
    messages.push(
      transcriptMessage({
        role,
        text: body,
        reasoning: reasoning.join("\n"),
        toolCalls,
        attachments,
        time,
      }),
    )
  }
  return { id, cwd, model, title, messages }
}

const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024

interface ChatGptNode {
  readonly id?: unknown
  readonly parent?: unknown
  readonly children?: unknown
  readonly message?: unknown
}

interface ChatGptConversation {
  readonly id: string | undefined
  readonly title: string | undefined
  readonly created: number
  readonly updated: number
  readonly model: string | undefined
  readonly messages: TranscriptMessage[]
}

function chatGptAssetFile(pointer: string, base: string): { mime: string; filename: string; dataUrl: string } | undefined {
  const id = pointer.replace(/^file-service:\/\//, "").replace(/^file:\/\//, "")
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..")) return
  for (const candidate of [join(base, id), join(base, "..", id), join(base, "files", id)]) {
    let data
    try {
      data = readFileSync(candidate)
    } catch {
      continue
    }
    if (data.byteLength > 20 * 1024 * 1024) continue
    const extension = basename(candidate).split(".").pop()?.toLowerCase()
    const mime =
      extension === "png"
        ? "image/png"
        : extension === "jpg" || extension === "jpeg"
          ? "image/jpeg"
          : extension === "webp"
            ? "image/webp"
            : extension === "gif"
              ? "image/gif"
              : "application/octet-stream"
    return { mime, filename: basename(candidate), dataUrl: `data:${mime};base64,${data.toString("base64")}` }
  }
}

function chatGptAttachment(block: unknown, base: string): TranscriptAttachment | undefined {
  if (typeof block !== "object" || block === null) return
  const entry = block as { content_type?: unknown; asset_pointer?: unknown; name?: unknown; mime_type?: unknown }
  if (entry.content_type !== "image_asset_pointer" || typeof entry.asset_pointer !== "string") return
  const file = chatGptAssetFile(entry.asset_pointer, base)
  if (!file) return
  return {
    mime: typeof entry.mime_type === "string" ? entry.mime_type : file.mime,
    filename: typeof entry.name === "string" ? entry.name : file.filename,
    dataUrl: file.dataUrl,
  }
}

function chatGptContent(message: Record<string, unknown>, base: string) {
  const content = typeof message.content === "object" && message.content !== null ? message.content : undefined
  if (content === undefined) return { text: "", attachments: [] as TranscriptAttachment[] }
  const record = content as { content_type?: unknown; parts?: unknown; text?: unknown }
  const parts = Array.isArray(record.parts) ? record.parts : typeof record.text === "string" ? [record.text] : []
  const text = parts
    .flatMap((part) => {
      if (typeof part === "string") return [part]
      if (typeof part !== "object" || part === null) return []
      const entry = part as { content_type?: unknown; text?: unknown }
      return entry.content_type === "image_asset_pointer" || typeof entry.text !== "string" ? [] : [entry.text]
    })
    .join("")
  const attachments = parts.flatMap((part) => {
    const attachment = chatGptAttachment(part, base)
    return attachment ? [attachment] : []
  })
  const metadata =
    typeof message.metadata === "object" && message.metadata !== null
      ? (message.metadata as { attachments?: unknown })
      : undefined
  const listed = Array.isArray(metadata?.attachments)
    ? metadata.attachments.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return []
        const item = entry as { id?: unknown; name?: unknown; mime_type?: unknown }
        if (typeof item.id !== "string") return []
        const file = chatGptAssetFile(`file-service://${item.id}`, base)
        if (!file) return []
        return [
          {
            mime: typeof item.mime_type === "string" ? item.mime_type : file.mime,
            filename: typeof item.name === "string" ? item.name : file.filename,
            dataUrl: file.dataUrl,
          },
        ]
      })
    : []
  return { text, attachments: [...attachments, ...listed].filter((item, index, all) => all.findIndex((entry) => entry.dataUrl === item.dataUrl) === index) }
}

// ChatGPT's export is one array of conversations with a `mapping` tree. The
// visible conversation is the chain from the root to `current_node`; messages
// from edited branches are not part of the conversation the user saw.
export function parseChatGptConversations(
  value: unknown,
  fallbackTime: number,
  baseDirectory = "",
): ChatGptConversation[] {
  const list = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null && Array.isArray((value as { conversations?: unknown }).conversations)
      ? ((value as { conversations: unknown[] }).conversations ?? [])
      : []
  return list.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return []
    const conversation = entry as Record<string, unknown>
    const mapping =
      typeof conversation.mapping === "object" && conversation.mapping !== null
        ? (conversation.mapping as Record<string, ChatGptNode>)
        : undefined
    if (mapping === undefined) return []
    const chain: ChatGptNode[] = []
    const currentNode = typeof conversation.current_node === "string" ? conversation.current_node : undefined
    if (currentNode !== undefined) {
      const seen = new Set<string>()
      let cursor: string | undefined = currentNode
      while (cursor && mapping[cursor] && !seen.has(cursor)) {
        seen.add(cursor)
        chain.push(mapping[cursor])
        const parent: unknown = mapping[cursor].parent
        cursor = typeof parent === "string" ? parent : undefined
      }
      chain.reverse()
    }
    const nodes =
      chain.length > 0
        ? chain
        : Object.values(mapping).toSorted(
            (a, b) =>
              toEpochMs(
                typeof a.message === "object" && a.message !== null
                  ? (a.message as { create_time?: unknown }).create_time
                  : undefined,
                fallbackTime,
              ) -
              toEpochMs(
                typeof b.message === "object" && b.message !== null
                  ? (b.message as { create_time?: unknown }).create_time
                  : undefined,
                fallbackTime,
              ),
          )
    const messages: TranscriptMessage[] = []
    for (const node of nodes) {
      if (typeof node.message !== "object" || node.message === null) continue
      const message = node.message as Record<string, unknown>
      const author =
        typeof message.author === "object" && message.author !== null
          ? (message.author as { role?: unknown })
          : undefined
      if (author?.role !== "user" && author?.role !== "assistant") continue
      const content = chatGptContent(message, baseDirectory)
      if (content.text.trim().length === 0 && content.attachments.length === 0) continue
      messages.push(
        transcriptMessage({
          role: author.role,
          text: content.text,
          attachments: content.attachments,
          time: toEpochMs(message.create_time ?? conversation.update_time, fallbackTime),
        }),
      )
    }
    if (messages.length === 0) return []
    const last = messages[messages.length - 1]
    const model = Object.values(mapping)
      .reverse()
      .flatMap((node) => {
        if (typeof node.message !== "object" || node.message === null) return []
        const message = node.message as Record<string, unknown>
        const meta =
          typeof message.metadata === "object" && message.metadata !== null
            ? (message.metadata as { model_slug?: unknown })
            : undefined
        return typeof meta?.model_slug === "string" ? [meta.model_slug] : []
      })
      .find((value): value is string => !!value)
    const times = messages.map((message) => message.time)
    return [
      {
        id: typeof conversation.conversation_id === "string" ? conversation.conversation_id : typeof conversation.id === "string" ? conversation.id : undefined,
        title: typeof conversation.title === "string" ? conversation.title : undefined,
        created: times.length > 0 ? Math.min(...times) : toEpochMs(conversation.create_time, fallbackTime),
        updated: toEpochMs(conversation.update_time, last.time),
        model,
        messages,
      },
    ]
  })
}

export interface ImportLedger {
  readonly version: 1
  readonly opencode: Record<string, { importedAt: number; sessions: number; messages: number }>
  readonly codex: Record<string, { sessionId: string; importedAt: number; messages: number }>
  readonly claude: Record<string, { sessionId: string; importedAt: number; messages: number }>
  readonly chatgpt: Record<string, { importedAt: number; sessions: number; messages: number }>
}

const LEDGER_NAME = "session-import.json"

export function ledgerPath(userDataPath: string): string {
  return join(userDataPath, LEDGER_NAME)
}

export function readLedger(userDataPath: string): ImportLedger {
  try {
    const parsed = JSON.parse(readFileSync(ledgerPath(userDataPath), "utf8"))
    if (typeof parsed === "object" && parsed !== null) {
      return {
        version: 1,
        opencode: typeof parsed.opencode === "object" && parsed.opencode !== null ? parsed.opencode : {},
        codex: typeof parsed.codex === "object" && parsed.codex !== null ? parsed.codex : {},
        claude: typeof parsed.claude === "object" && parsed.claude !== null ? parsed.claude : {},
        chatgpt: typeof parsed.chatgpt === "object" && parsed.chatgpt !== null ? parsed.chatgpt : {},
      }
    }
  } catch {
    // Missing or corrupt ledger imports everything the ids do not already cover.
  }
  return { version: 1, opencode: {}, codex: {}, claude: {}, chatgpt: {} }
}

function writeLedger(userDataPath: string, ledger: ImportLedger): void {
  mkdirSync(userDataPath, { recursive: true })
  writeFileSync(ledgerPath(userDataPath), JSON.stringify(ledger, null, 2), { mode: 0o600 })
}

interface JsonSessionInfo {
  readonly id: string
  readonly value: Record<string, unknown>
}

interface ParsedJsonPart {
  readonly id: string
  readonly data: Record<string, unknown>
}

interface ParsedJsonMessage {
  readonly id: string
  readonly info: Record<string, unknown>
  readonly created: number
  readonly parts: ParsedJsonPart[]
  readonly skippedParts: number
}

interface ParsedJsonSession {
  readonly id: string
  readonly info: Record<string, unknown>
  readonly created: number
  readonly updated: number
  readonly messages: ParsedJsonMessage[]
  readonly project?: Record<string, unknown>
}

interface ParsedJsonSource {
  readonly sessions: ParsedJsonSession[]
  readonly notes: string[]
  readonly skipped: number
  readonly skippedParts: number
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return
  return value as Record<string, unknown>
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function finiteValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function jsonSessionInfo(value: unknown): JsonSessionInfo | undefined {
  const info = asObject(value)
  if (!info) return
  const id = stringValue(info.id) ?? stringValue(info.sessionID)
  if (id === undefined || !id.startsWith("ses")) return
  const shaped =
    typeof info.title === "string" ||
    typeof info.directory === "string" ||
    asObject(info.time) !== undefined
  if (!shaped) return
  return { id, value: info }
}

function jsonSessionTitle(info: Record<string, unknown>): string {
  const title = stringValue(info.title)
  return title === undefined ? "" : title.trim()
}

function jsonSessionTimes(info: Record<string, unknown>): { created: number | null; updated: number | null } {
  const time = asObject(info.time)
  return {
    created: optionalEpoch(time?.created ?? info.time_created ?? info.created),
    updated: optionalEpoch(time?.updated ?? info.time_updated ?? info.updated),
  }
}

function jsonPartTime(value: unknown, fallback: number): { start: number; end: number } | undefined {
  const time = asObject(value)
  if (!time) return
  const start = optionalEpoch(time.start) ?? fallback
  const end = optionalEpoch(time.end) ?? start
  return { start: Math.max(0, Math.round(start)), end: Math.max(start, Math.round(end)) }
}

function jsonPartData(part: Record<string, unknown>, messageID: string, index: number, fallback: number): Record<string, unknown> | undefined {
  const type = stringValue(part.type)
  if (type === "text") {
    if (typeof part.text !== "string") return
    const time = jsonPartTime(part.time, fallback)
    const metadata = asObject(part.metadata)
    return {
      type: "text",
      text: part.text,
      ...(typeof part.synthetic === "boolean" ? { synthetic: part.synthetic } : {}),
      ...(typeof part.ignored === "boolean" ? { ignored: part.ignored } : {}),
      ...(time === undefined ? {} : { time }),
      ...(metadata === undefined ? {} : { metadata }),
    }
  }
  if (type === "reasoning") {
    if (typeof part.text !== "string") return
    const metadata = asObject(part.metadata)
    return {
      type: "reasoning",
      text: part.text,
      time: jsonPartTime(part.time, fallback) ?? { start: fallback, end: fallback },
      ...(metadata === undefined ? {} : { metadata }),
    }
  }
  if (type === "file") {
    const mime = stringValue(part.mime)
    const url = stringValue(part.url)
    if (mime === undefined || url === undefined || url.length === 0) return
    return {
      type: "file",
      mime,
      url,
      ...(typeof part.filename === "string" ? { filename: part.filename } : {}),
    }
  }
  if (type !== "tool") return
  const tool = stringValue(part.tool) ?? stringValue(part.name)
  const state = asObject(part.state)
  if (tool === undefined || state === undefined) return
  const input = asObject(state.input) ?? {}
  const metadata = asObject(state.metadata) ?? {}
  if (state.status !== "completed" && state.status !== "error") return
  const time = jsonPartTime(state.time, fallback) ?? { start: fallback, end: fallback }
  const callID =
    stringValue(part.callID) ??
    stableId("prt", `${messageID}:call:${index}`).replace("prt_", "call_")
  const partMetadata = asObject(part.metadata)
  return {
    type: "tool",
    tool,
    callID,
    state:
      state.status === "completed"
        ? {
            status: "completed",
            input,
            output: typeof state.output === "string" ? state.output : "",
            title: stringValue(state.title) ?? tool,
            metadata,
            time,
          }
        : {
            status: "error",
            input,
            error: typeof state.error === "string" ? state.error : JSON.stringify(state.error ?? ""),
            metadata,
            time,
          },
    ...(partMetadata === undefined ? {} : { metadata: partMetadata }),
  }
}

function parseJsonPart(
  value: unknown,
  messageID: string,
  index: number,
  fallback: number,
): ParsedJsonPart | undefined {
  const part = asObject(value)
  if (!part) return
  const data = jsonPartData(part, messageID, index, fallback)
  if (!data) return
  return {
    id: stringValue(part.id) ?? stableId("prt", `${messageID}:part:${index}`),
    data,
  }
}

function parseJsonParts(
  value: unknown,
  messageID: string,
  fallback: number,
): { parts: ParsedJsonPart[]; skipped: number } {
  if (!Array.isArray(value)) return { parts: [], skipped: 0 }
  let skipped = 0
  const parts = value.flatMap((entry, index) => {
    const part = parseJsonPart(entry, messageID, index, fallback)
    if (part === undefined) {
      skipped += 1
      return []
    }
    return [part]
  })
  return { parts, skipped }
}

function parseJsonMessage(
  value: unknown,
  sessionID: string,
  index: number,
  fallback: number,
): { message: ParsedJsonMessage; rawParts: unknown; skipped: number } | undefined {
  const entry = asObject(value)
  if (!entry) return
  const info =
    asObject(entry.info) ??
    (entry.role === "user" || entry.role === "assistant" ? entry : asObject(entry.message))
  if (!info || (info.role !== "user" && info.role !== "assistant")) return
  const id = stringValue(info.id) ?? stableId("msg", `${sessionID}:${index}`)
  const time = asObject(info.time)
  const created = optionalEpoch(time?.created ?? info.time_created) ?? fallback
  return {
    message: {
      id,
      info,
      created,
      parts: [],
      skippedParts: 0,
    },
    rawParts: entry.info === undefined ? (entry.parts ?? info.parts) : entry.parts,
    skipped: 0,
  }
}

function applyJsonMessageParts(
  message: ParsedJsonMessage,
  rawParts: unknown,
): ParsedJsonMessage {
  const parsed = parseJsonParts(rawParts, message.id, message.created)
  return { ...message, parts: parsed.parts, skippedParts: parsed.skipped }
}

function jsonMessageText(message: ParsedJsonMessage): string {
  return message.parts.flatMap((part) => (part.data.type === "text" ? [String(part.data.text ?? "")] : [])).join("")
}

function parseOpencodeSessionDocument(value: unknown, fallbackTime: number): ParsedJsonSource {
  const documents = collectJsonSessions(value)
  if (documents.length === 0) {
    return {
      sessions: [],
      notes: ["This file does not contain a recognizable OpenCode session export."],
      skipped: 1,
      skippedParts: 0,
    }
  }
  let skipped = 0
  let skippedParts = 0
  const sessions = documents.flatMap((document) => {
    const times = jsonSessionTimes(document.info.value)
    const messages = document.messages.flatMap((raw, index) => {
      const parsed = parseJsonMessage(raw, document.info.id, index, times.created ?? fallbackTime)
      if (parsed === undefined) {
        skipped += 1
        return []
      }
      const message = applyJsonMessageParts(parsed.message, parsed.rawParts)
      skippedParts += message.skippedParts
      return [message]
    })
    const messageTimes = messages.map((message) => message.created)
    const created = times.created ?? (messageTimes.length > 0 ? Math.min(...messageTimes) : fallbackTime)
    const updated = times.updated ?? (messageTimes.length > 0 ? Math.max(...messageTimes) : created)
    return [
      {
        id: document.info.id,
        info: document.info.value,
        created,
        updated,
        messages,
      },
    ]
  })
  const notes = skipped > 0 ? [`${skipped} message(s) had an unrecognized shape and were skipped.`] : []
  return { sessions, notes, skipped, skippedParts }
}

function collectJsonSessions(value: unknown): { info: JsonSessionInfo; messages: unknown[] }[] {
  if (Array.isArray(value)) return value.flatMap((entry) => collectJsonSessions(entry))
  const object = asObject(value)
  if (!object) return []
  if (Array.isArray(object.sessions)) return object.sessions.flatMap((entry) => collectJsonSessions(entry))
  const info = jsonSessionInfo(asObject(object.info) ?? asObject(object.session) ?? object)
  if (info === undefined) return []
  const messages = Array.isArray(object.messages)
    ? object.messages
    : Array.isArray(info.value.messages)
      ? info.value.messages
      : []
  return [{ info, messages }]
}

async function readJsonValue(path: string): Promise<unknown | undefined> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > MAX_JSON_BYTES) return
    return JSON.parse(await readFile(path, "utf8")) as unknown
  } catch {
    return undefined
  }
}

async function readJsonSessionLayout(
  info: JsonSessionInfo,
  project: Record<string, unknown> | undefined,
  fallback: number,
  messageDirectory: string,
  partDirectory: (messageID: string) => string,
): Promise<ParsedJsonSession> {
  let names: string[] = []
  try {
    names = (await readdir(messageDirectory)).filter((name) => name.endsWith(".json")).toSorted()
  } catch {
    names = []
  }
  const messages = (
    await mapLimit(names, 8, async (name, index) => {
      const value = await readJsonValue(join(messageDirectory, name))
      const parsed = parseJsonMessage(value, info.id, index, fallback)
      if (parsed === undefined) return undefined
      const directory = partDirectory(parsed.message.id)
      let partNames: string[] = []
      try {
        partNames = (await readdir(directory)).filter((entry) => entry.endsWith(".json")).toSorted()
      } catch {
        partNames = []
      }
      const parts = (
        await mapLimit(partNames, 8, async (partName, partIndex) => {
          const partValue = await readJsonValue(join(directory, partName))
          return parseJsonPart(partValue, parsed.message.id, partIndex, parsed.message.created)
        })
      ).filter((part): part is ParsedJsonPart => part !== undefined)
      return { ...parsed.message, parts, skippedParts: Math.max(0, partNames.length - parts.length) }
    })
  ).filter((message): message is ParsedJsonMessage => message !== undefined)
  messages.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))
  const times = jsonSessionTimes(info.value)
  const messageTimes = messages.map((message) => message.created)
  const created = times.created ?? (messageTimes.length > 0 ? Math.min(...messageTimes) : fallback)
  const updated = times.updated ?? (messageTimes.length > 0 ? Math.max(...messageTimes) : created)
  return {
    id: info.id,
    info: info.value,
    created,
    updated,
    messages,
    project,
  }
}

async function readJsonStorageSession(
  root: string,
  info: JsonSessionInfo,
  project: Record<string, unknown> | undefined,
  fallback: number,
): Promise<ParsedJsonSession> {
  return readJsonSessionLayout(
    info,
    project,
    fallback,
    join(root, "session", "message", info.id),
    (messageID) => join(root, "session", "part", info.id, messageID),
  )
}

function readJsonProjectFiles(path: string): Promise<Map<string, Record<string, unknown>>> {
  return readdir(join(path, "project")).then(
    async (names) => {
      const projects = new Map<string, Record<string, unknown>>()
      for (const name of names.filter((entry) => entry.endsWith(".json"))) {
        const value = await readJsonValue(join(path, "project", name))
        const project = asObject(value)
        const id = stringValue(project?.id)
        if (id !== undefined) projects.set(id, project!)
      }
      return projects
    },
    () => new Map<string, Record<string, unknown>>(),
  )
}

async function readJsonMigrated(path: string, sessionIds?: readonly string[]): Promise<ParsedJsonSource> {
  const files = await jsonMigratedSessionFiles(path)
  const projects = await readJsonProjectFiles(path)
  let skipped = 0
  const notes: string[] = []
  let skippedParts = 0
  const sessions = (
    await mapLimit(files, 8, async (file) => {
      const value = await readJsonValue(file)
      const info = jsonSessionInfo(value)
      if (info === undefined) {
        skipped += 1
        return undefined
      }
      if (sessionIds !== undefined && !sessionIds.includes(info.id)) return undefined
      const fallback = optionalEpoch((await stat(file).catch(() => undefined))?.mtimeMs) ?? Date.now()
      const projectID = stringValue(info.value.projectID)
      const session = await readJsonSessionLayout(
        info,
        projectID === undefined ? undefined : projects.get(projectID),
        fallback,
        join(path, "message", info.id),
        (messageID) => join(path, "part", messageID),
      )
      skippedParts += session.messages.reduce((sum, message) => sum + message.skippedParts, 0)
      return session
    })
  ).filter((session): session is ParsedJsonSession => session !== undefined)
  if (skipped > 0) notes.push(`${skipped} session file(s) did not look like OpenCode sessions.`)
  return { sessions, notes, skipped, skippedParts }
}

async function readJsonStorage(path: string, sessionIds?: readonly string[]): Promise<ParsedJsonSource> {
  const infoDirectory = join(path, "session", "info")
  let names: string[]
  try {
    names = (await readdir(infoDirectory)).filter((name) => name.endsWith(".json")).toSorted()
  } catch {
    return { sessions: [], notes: [`No OpenCode session index found in ${path}.`], skipped: 0, skippedParts: 0 }
  }
  const projects = new Map<string, Record<string, unknown>>()
  try {
    for (const name of (await readdir(join(path, "project"))).filter((entry) => entry.endsWith(".json"))) {
      const value = await readJsonValue(join(path, "project", name))
      const project = asObject(value)
      const id = stringValue(project?.id)
      if (id !== undefined) projects.set(id, project!)
    }
  } catch {
    // A storage tree without project files still has usable session records.
  }
  let skipped = 0
  const notes: string[] = []
  let skippedParts = 0
  const sessions = (
    await mapLimit(names, 8, async (name) => {
      const file = join(infoDirectory, name)
      const value = await readJsonValue(file)
      const info = jsonSessionInfo(value)
      if (info === undefined) {
        skipped += 1
        return undefined
      }
      if (sessionIds !== undefined && !sessionIds.includes(info.id)) return undefined
      const fallback = optionalEpoch((await stat(file).catch(() => undefined))?.mtimeMs) ?? Date.now()
      const projectID = stringValue(info.value.projectID)
      const session = await readJsonStorageSession(
        path,
        info,
        projectID === undefined ? undefined : projects.get(projectID),
        fallback,
      )
      skippedParts += session.messages.reduce((sum, message) => sum + message.skippedParts, 0)
      return session
    })
  ).filter((session): session is ParsedJsonSession => session !== undefined)
  if (skipped > 0) notes.push(`${skipped} session index file(s) did not look like OpenCode sessions.`)
  return { sessions, notes, skipped, skippedParts }
}

async function readJsonSessionSource(path: string, sessionIds?: readonly string[]): Promise<ParsedJsonSource> {
  const info = await stat(path).catch(() => undefined)
  if (info === undefined) {
    return { sessions: [], notes: [`cannot read ${path}`], skipped: 0, skippedParts: 0 }
  }
  if (info.isDirectory()) {
    if (await directoryExists(join(path, "session", "info"))) return readJsonStorage(path, sessionIds)
    if (
      (await directoryExists(join(path, "session"))) &&
      (await directoryExists(join(path, "message"))) &&
      (await directoryExists(join(path, "part")))
    ) {
      return readJsonMigrated(path, sessionIds)
    }
    return readJsonStorage(path, sessionIds)
  }
  const value = await readJsonValue(path)
  if (value === undefined) {
    return { sessions: [], notes: [`${path} is not readable JSON`], skipped: 1, skippedParts: 0 }
  }
  return parseOpencodeSessionDocument(value, Math.round(info.mtimeMs))
}

function jsonModel(value: unknown): { id: string; providerID: string; variant?: string } | undefined {
  const model = asObject(value)
  if (!model) return
  const id = stringValue(model.id) ?? stringValue(model.modelID)
  const providerID = stringValue(model.providerID)
  if (id === undefined || providerID === undefined) return
  return { id, providerID, ...(typeof model.variant === "string" ? { variant: model.variant } : {}) }
}

function jsonTokens(value: unknown) {
  const tokens = asObject(value) ?? {}
  const cache = asObject(tokens.cache) ?? {}
  return {
    input: finiteValue(tokens.input) ?? 0,
    output: finiteValue(tokens.output) ?? 0,
    reasoning: finiteValue(tokens.reasoning) ?? 0,
    cache: {
      read: finiteValue(cache.read) ?? 0,
      write: finiteValue(cache.write) ?? 0,
    },
  }
}

function jsonMessageData(
  message: ParsedJsonMessage,
  session: ParsedJsonSession,
  cwd: string,
  fallbackModel: { id: string; providerID: string } | undefined,
  previousId: string | undefined,
): { data: Record<string, unknown>; time: number } | undefined {
  const info = message.info
  const time = asObject(info.time)
  const created = optionalEpoch(time?.created ?? info.time_created) ?? message.created
  if (info.role === "user") {
    const model = jsonModel(info.model) ?? fallbackModel ?? { id: "unknown", providerID: "opencode" }
    return {
      time: created,
      data: {
        role: "user",
        time: { created },
        agent: stringValue(info.agent) ?? "build",
        model: { providerID: model.providerID, modelID: model.id },
      },
    }
  }
  if (info.role !== "assistant") return
  const completed = optionalEpoch(time?.completed)
  const path = asObject(info.path)
  return {
    time: created,
    data: {
      role: "assistant",
      time: { created, ...(completed === null ? {} : { completed }) },
      parentID: stringValue(info.parentID) ?? previousId ?? message.id,
      modelID: stringValue(info.modelID) ?? fallbackModel?.id ?? "unknown",
      providerID: stringValue(info.providerID) ?? fallbackModel?.providerID ?? "opencode",
      mode: stringValue(info.mode) ?? "code",
      agent: stringValue(info.agent) ?? "build",
      path: { cwd: stringValue(path?.cwd) ?? cwd, root: stringValue(path?.root) ?? cwd },
      cost: finiteValue(info.cost) ?? 0,
      tokens: jsonTokens(info.tokens),
      ...(typeof info.summary === "boolean" ? { summary: info.summary } : {}),
      ...(stringValue(info.variant) === undefined ? {} : { variant: info.variant }),
      ...(stringValue(info.finish) === undefined ? {} : { finish: info.finish }),
    },
  }
}

function jsonSessionDisplayTitle(session: ParsedJsonSession): string {
  const firstUser = session.messages.find((message) => message.info.role === "user")
  return (
    jsonSessionTitle(session.info) ||
    titleOf(firstUser === undefined ? undefined : jsonMessageText(firstUser), `OpenCode session ${session.id.slice(-8)}`)
  )
}

function jsonSessionRow(
  session: ParsedJsonSession,
  projectID: string,
  sourcePath: string,
): Record<string, unknown> {
  const info = session.info
  const cwd = stringValue(info.directory) ?? homedir()
  const model = jsonModel(info.model)
  const tokens = jsonTokens(info.tokens)
  const metadata = asObject(info.metadata) ?? {}
  const summary = asObject(info.summary)
  const share = asObject(info.share)
  return {
    id: session.id,
    project_id: projectID,
    parent_id: stringValue(info.parentID),
    slug: stringValue(info.slug) ?? `imported-${session.id.slice(-12)}`,
    directory: cwd,
    path: stringValue(info.path),
    title: jsonSessionDisplayTitle(session),
    version: stringValue(info.version) ?? "1",
    share_url: stringValue(share?.url),
    summary_additions: finiteValue(summary?.additions),
    summary_deletions: finiteValue(summary?.deletions),
    summary_files: finiteValue(summary?.files),
    summary_diffs: Array.isArray(summary?.diffs) ? summary.diffs : undefined,
    metadata: { ...metadata, importedFrom: "opencode-json", sourceFile: sourcePath },
    cost: finiteValue(info.cost) ?? 0,
    tokens_input: tokens.input,
    tokens_output: tokens.output,
    tokens_reasoning: tokens.reasoning,
    tokens_cache_read: tokens.cache.read,
    tokens_cache_write: tokens.cache.write,
    agent: stringValue(info.agent) ?? "build",
    model,
    time_created: session.created,
    time_updated: session.updated,
    permission: asObject(info.permission),
  }
}

function jsonProjectRow(
  id: string,
  session: ParsedJsonSession,
  directory: string,
): Record<string, unknown> {
  const project = session.project ?? {}
  const time = asObject(project.time)
  const created = optionalEpoch(time?.created ?? time?.initialized) ?? session.created
  return {
    id,
    worktree: stringValue(project.worktree) ?? directory,
    vcs: stringValue(project.vcs),
    name: stringValue(project.name),
    sandboxes: "[]",
    time_created: created,
    time_updated: optionalEpoch(time?.updated ?? time?.initialized) ?? created,
    time_initialized: optionalEpoch(time?.initialized),
  }
}

export async function importOpencodeJson(
  destDbPath: string,
  sourcePath: string,
  userDataPath: string,
  sessionIds?: readonly string[],
): Promise<ImportReport> {
  const { DatabaseSync } = await import("node:sqlite")
  if (!existsSync(destDbPath)) throw new Error(`Omnia database not found: ${destDbPath}`)
  const dest = new DatabaseSync(destDbPath)
  let importedSessions = 0
  let importedMessages = 0
  let importedParts = 0
  let skippedSessions = 0
  let skippedParts = 0
  let sessionRefs: ImportedSessionRef[] = []
  const errors: string[] = []
  try {
    dest.exec("PRAGMA busy_timeout = 5000")
    const source = await readJsonSessionSource(sourcePath, sessionIds)
    errors.push(...source.notes)
    skippedSessions = source.skipped
    const selected =
      sessionIds === undefined ? source.sessions : source.sessions.filter((session) => sessionIds.includes(session.id))
    sessionRefs = selected.map((session) =>
      sessionRef(session.id, stringValue(session.info.directory) ?? homedir(), jsonSessionDisplayTitle(session)),
    )
    skippedParts = selected.reduce(
      (sum, session) => sum + session.messages.reduce((count, message) => count + message.skippedParts, 0),
      0,
    )
    if (selected.length === 0) {
      if (sessionIds !== undefined && sessionIds.length > 0) {
        errors.push(`None of the selected sessions were found in ${sourcePath}.`)
      } else if (source.sessions.length === 0) {
        errors.push(`No importable OpenCode sessions were found in ${sourcePath}.`)
      }
      return {
        source: sourcePath,
        kind: "opencode",
        importedSessions,
        importedMessages,
        importedParts,
        skippedSessions,
        skippedParts,
        sessions: [],
        errors,
      }
    }
    const destinationTables = tableNames(dest)
    if (!destinationTables.has("session") || !destinationTables.has("message") || !destinationTables.has("part")) {
      throw new Error("Omnia database is missing the session tables")
    }
    const columnCache = new Map<string, string[]>()
    const columns = (table: string) => {
      const cached = columnCache.get(table)
      if (cached !== undefined) return cached
      const found = columnNames(dest, table)
      columnCache.set(table, found)
      return found
    }
    const statements = new Map<string, { run: (...params: SQLInputValue[]) => { changes: number | bigint } }>()
    const insertRow = (table: string, row: Record<string, unknown>): boolean => {
      const names = columns(table).filter((name) => name !== "rowid" && name in row)
      if (names.length === 0) return false
      const key = `${table}:${names.join(",")}`
      let statement = statements.get(key)
      if (statement === undefined) {
        statement = dest.prepare(
          `INSERT OR IGNORE INTO "${table}" (${names.map((name) => `"${name}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
        )
        statements.set(key, statement)
      }
      return Number(statement.run(...names.map((name) => toSql(row[name]))).changes) > 0
    }
    const messageSession = dest.prepare("SELECT session_id FROM message WHERE id = ?")
    for (const session of selected) {
      try {
        const directory = stringValue(session.info.directory) ?? homedir()
        const projectID = stringValue(session.info.projectID) ?? stableId("prj", directory)
        if (dest.prepare("SELECT 1 AS present FROM project WHERE id = ?").get(projectID) === undefined) {
          insertRow("project", jsonProjectRow(projectID, session, directory))
          insertRow("project_directory", {
            project_id: projectID,
            directory,
            type: "root",
            time_created: session.created,
          })
        }
        ensureProjectDirectory(dest, projectID, directory, session.created)
        dest.exec("BEGIN IMMEDIATE")
        try {
          if (insertRow("session", jsonSessionRow(session, projectID, sourcePath))) importedSessions += 1
          else if (dest.prepare("SELECT 1 AS present FROM session WHERE id = ?").get(session.id) === undefined) {
            throw new Error(`session ${session.id} has no value for a required column`)
          }
          let previousId: string | undefined
          for (const message of session.messages) {
            const existing = messageSession.get(message.id) as { session_id: unknown } | undefined
            if (existing !== undefined && String(existing.session_id) !== session.id) {
              errors.push(`Message ${message.id} already belongs to another session; skipped.`)
              continue
            }
            const built = jsonMessageData(message, session, directory, jsonModel(session.info.model), previousId)
            if (built === undefined) continue
            const inserted = insertRow("message", {
              id: message.id,
              session_id: session.id,
              time_created: built.time,
              time_updated: built.time,
              data: built.data,
            })
            if (inserted) importedMessages += 1
            previousId = message.id
            for (const part of message.parts) {
              const insertedPart = insertRow("part", {
                id: part.id,
                message_id: message.id,
                session_id: session.id,
                time_created: built.time,
                time_updated: built.time,
                data: part.data,
              })
              if (insertedPart) importedParts += 1
            }
          }
          dest.exec("COMMIT")
        } catch (error) {
          try {
            dest.exec("ROLLBACK")
          } catch {
            // Already rolled back; the error below carries the cause.
          }
          throw error
        }
      } catch (error) {
        skippedSessions += 1
        errors.push(`${session.id}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    try {
      dest.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    } catch {
      // Not fatal: the next checkpoint finishes the same work.
    }
  } finally {
    dest.close()
  }
  const ledger = readLedger(userDataPath)
  const previous = ledger.opencode[sourcePath]
  writeLedger(userDataPath, {
    ...ledger,
    opencode: {
      ...ledger.opencode,
      [sourcePath]: {
        importedAt: Date.now(),
        sessions: (previous?.sessions ?? 0) + importedSessions,
        messages: (previous?.messages ?? 0) + importedMessages,
      },
    },
  })
  return {
    source: sourcePath,
    kind: "opencode",
    importedSessions,
    importedMessages,
    importedParts,
    skippedSessions,
    skippedParts,
    sessions: sessionRefs,
    errors,
  }
}

const SESSION_CHUNK = 50
const PAGE_ROWS = 2000
// Session history this installer knows how to carry over. `message` and `part`
// feed the timeline, `session_message` is the durable V2 history a continued
// session is resumed from, and `todo`/`session_share` carry state the session
// view reads back. Any other table with a `session_id` column is copied too, so
// a newer source schema does not silently lose a table this file predates.
const IMPORTED_SESSION_TABLES = ["message", "session_message", "todo", "part", "session_share"]
// `session_input` holds prompts an installation has admitted but not run yet.
// Importing another installation's pending prompts would re-run its unfinished
// work here, so it is deliberately not history.

function tableNames(db: DatabaseSync): Set<string> {
  return new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => String((row as { name: unknown }).name)),
  )
}

function columnNames(db: DatabaseSync, table: string): string[] {
  try {
    return db
      .prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`)
      .all()
      .map((row) => String((row as { name: unknown }).name))
  } catch {
    return []
  }
}

function sqliteJson(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

function v2Model(value: unknown): { id: string; providerID: string; variant?: string } | undefined {
  return jsonModel(sqliteJson(value))
}

function v2AgentName(value: unknown): string | undefined {
  if (typeof value === "string") return value
  const item = asObject(value)
  return stringValue(item?.name) ?? stringValue(item?.agent)
}

function v2PartTime(value: unknown, fallback: number): { start: number; end: number } {
  const time = asObject(value)
  const start = sqliteTime(time?.created ?? time?.ran ?? time?.start) ?? fallback
  const end = sqliteTime(time?.completed ?? time?.ran ?? time?.end) ?? start
  return { start: Math.max(0, Math.round(start)), end: Math.max(start, Math.round(end)) }
}

function v2FilePart(value: unknown): Record<string, unknown> | undefined {
  const file = asObject(value)
  if (!file) return
  const mime = stringValue(file.mime)
  const data = stringValue(file.data)
  const source = asObject(file.source)
  const url = stringValue(file.url) ?? (data !== undefined && mime !== undefined ? `data:${mime};base64,${data}` : stringValue(source?.uri))
  if (mime === undefined || url === undefined || url.length === 0) return
  return {
    type: "file",
    mime,
    url,
    ...(stringValue(file.filename) !== undefined
      ? { filename: file.filename }
      : stringValue(file.name) !== undefined
        ? { filename: file.name }
        : {}),
  }
}

function v2ContentParts(
  content: unknown,
  messageID: string,
  fallback: number,
): { parts: { id: string; data: Record<string, unknown> }[]; skipped: number } {
  if (!Array.isArray(content)) return { parts: [], skipped: 0 }
  let skipped = 0
  const parts = content.flatMap((entry, index) => {
    const item = asObject(entry)
    if (!item) {
      skipped += 1
      return []
    }
    const type = stringValue(item.type)
    if (type === "text") {
      const text = stringValue(item.text)
      if (text === undefined) {
        skipped += 1
        return []
      }
      return [
        {
          id: stableId("prt", `${messageID}:content:${index}`),
          data: {
            type: "text",
            text,
            ...(asObject(item.time) === undefined ? {} : { time: v2PartTime(item.time, fallback) }),
          },
        },
      ]
    }
    if (type === "reasoning") {
      const text = stringValue(item.text)
      if (text === undefined) {
        skipped += 1
        return []
      }
      return [
        {
          id: stableId("prt", `${messageID}:content:${index}`),
          data: {
            type: "reasoning",
            text,
            time: v2PartTime(item.time, fallback),
            ...(asObject(item.metadata) === undefined ? {} : { metadata: item.metadata }),
          },
        },
      ]
    }
    if (type === "file") {
      const part = v2FilePart(item)
      if (part === undefined) {
        skipped += 1
        return []
      }
      return [{ id: stableId("prt", `${messageID}:content:${index}`), data: part }]
    }
    if (type !== "tool") {
      skipped += 1
      return []
    }
    const tool = stringValue(item.name) ?? stringValue(item.tool) ?? "tool"
    const state = asObject(item.state)
    const status = stringValue(state?.status)
    if (state === undefined || (status !== "completed" && status !== "error")) {
      skipped += 1
      return []
    }
    const time = v2PartTime(state.time, fallback)
    const input = asObject(state.input) ?? {}
    const metadata = asObject(state.metadata) ?? {}
    const output = Array.isArray(state.content)
      ? state.content
          .flatMap((part) => {
            const text = asObject(part)?.text
            return typeof text === "string" ? [text] : []
          })
          .join("")
      : (stringValue(state.output) ?? "")
    const callID = stringValue(item.id) ?? stableId("prt", `${messageID}:call:${index}`).replace("prt_", "call_")
    return [
      {
        id: stableId("prt", `${messageID}:content:${index}`),
        data: {
          type: "tool",
          tool,
          callID,
          state:
            status === "completed"
              ? {
                  status: "completed",
                  input,
                  output,
                  title: stringValue(state.title) ?? tool,
                  metadata,
                  time,
                }
              : {
                  status: "error",
                  input,
                  error:
                    stringValue(state.error) ??
                    stringValue(asObject(state.error)?.message) ??
                    (output.length > 0 ? output : "tool failed"),
                  metadata,
                  time,
                },
          ...(asObject(item.metadata) === undefined ? {} : { metadata: item.metadata }),
        },
      },
    ]
  })
  return { parts, skipped }
}

function v2UserMessage(
  row: Record<string, unknown>,
  session: Record<string, unknown>,
  model: { id: string; providerID: string; variant?: string } | undefined,
  fallback: number,
): { data: Record<string, unknown>; parts: { id: string; data: Record<string, unknown> }[]; skipped: number; created: number; updated: number } {
  const info = asObject(sqliteJson(row.data)) ?? {}
  const time = asObject(info.time)
  const created = sqliteTime(time?.created ?? row.time_created) ?? fallback
  const updated = sqliteTime(row.time_updated) ?? created
  const text = stringValue(info.text) ?? ""
  const agents = Array.isArray(info.agents) ? info.agents : []
  const agent = agents.flatMap((entry) => {
    const name = v2AgentName(entry)
    return name === undefined ? [] : [name]
  })[0] ?? stringValue(session.agent) ?? "build"
  const files = Array.isArray(info.files) ? info.files : []
  let skipped = 0
  const parts: { id: string; data: Record<string, unknown> }[] = []
  if (text.length > 0) {
    parts.push({ id: stableId("prt", `${String(row.id)}:user:text`), data: { type: "text", text } })
  }
  files.forEach((entry, index) => {
    const part = v2FilePart(entry)
    if (part === undefined) {
      skipped += 1
      return
    }
    parts.push({ id: stableId("prt", `${String(row.id)}:user:file:${index}`), data: part })
  })
  agents.forEach((entry, index) => {
    const name = v2AgentName(entry)
    if (name === undefined) return
    parts.push({ id: stableId("prt", `${String(row.id)}:user:agent:${index}`), data: { type: "agent", name } })
  })
  return {
    created,
    updated,
    skipped,
    parts,
    data: {
      role: "user",
      time: { created },
      agent,
      model: {
        providerID: model?.providerID ?? "opencode",
        modelID: model?.id ?? "unknown",
        ...(model?.variant === undefined ? {} : { variant: model.variant }),
      },
      summary: { diffs: [] },
    },
  }
}

function v2AssistantMessage(
  row: Record<string, unknown>,
  session: Record<string, unknown>,
  model: { id: string; providerID: string; variant?: string } | undefined,
  parentID: string,
  fallback: number,
): { data: Record<string, unknown>; parts: { id: string; data: Record<string, unknown> }[]; skipped: number; created: number; updated: number } {
  const info = asObject(sqliteJson(row.data)) ?? {}
  const time = asObject(info.time)
  const created = sqliteTime(time?.created ?? row.time_created) ?? fallback
  const completed = sqliteTime(time?.completed)
  const updated = sqliteTime(row.time_updated) ?? completed ?? created
  const selected = v2Model(info.model) ?? model
  const cwd = stringValue(session.directory) ?? homedir()
  const { parts, skipped } = v2ContentParts(info.content, String(row.id), created)
  return {
    created,
    updated,
    skipped,
    parts,
    data: {
      role: "assistant",
      time: { created, ...(completed === null ? {} : { completed }) },
      parentID,
      modelID: selected?.id ?? "unknown",
      providerID: selected?.providerID ?? "opencode",
      mode: stringValue(session.agent) ?? "build",
      agent: stringValue(info.agent) ?? stringValue(session.agent) ?? "build",
      path: { cwd, root: cwd },
      cost: finiteValue(info.cost) ?? 0,
      tokens: jsonTokens(info.tokens),
      ...(selected?.variant === undefined ? {} : { variant: selected.variant }),
      ...(stringValue(info.finish) === undefined ? {} : { finish: info.finish }),
    },
  }
}

// Copies an OpenCode database into the Omnia database. Every insert is
// `INSERT OR IGNORE` on a primary key, so a rerun only adds what is missing and
// an interrupted import can be started again without duplicating history.
// Source rows are read through column intersection and copied verbatim; the
// source database is opened read-only and never modified.
async function hasOpencodeV2Sessions(sourcePath: string): Promise<boolean> {
  const { DatabaseSync } = await import("node:sqlite")
  let db
  try {
    db = new DatabaseSync(sourcePath, { readOnly: true })
  } catch {
    return false
  }
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    )
    if (!tables.has("session_v2") || !tables.has("session_message")) return false
    return Number(db.prepare("SELECT COUNT(*) AS n FROM session_v2").get()?.n ?? 0) > 0
  } catch {
    return false
  } finally {
    db.close()
  }
}

export async function importOpencodeDb(
  destDbPath: string,
  sourcePath: string,
  userDataPath: string,
  sessionIds?: readonly string[],
): Promise<ImportReport> {
  if (await hasOpencodeV2Sessions(sourcePath)) {
    return importOpencodeDbV2(destDbPath, sourcePath, userDataPath, sessionIds)
  }
  const { DatabaseSync } = await import("node:sqlite")
  if (!existsSync(destDbPath)) throw new Error(`Omnia database not found: ${destDbPath}`)
  if (resolve(destDbPath) === resolve(sourcePath)) throw new Error("Source and destination are the same database")
  const dest = new DatabaseSync(destDbPath)
  const source = new DatabaseSync(sourcePath, { readOnly: true })
  const errors: string[] = []
  let importedSessions = 0
  let importedMessages = 0
  let importedParts = 0
  let skippedSessions = 0
  let sessionRefs: ImportedSessionRef[] = []
  try {
    // The app keeps its own connection to this database while an import runs,
    // so wait for its writer instead of failing the whole import with SQLITE_BUSY.
    dest.exec("PRAGMA busy_timeout = 5000")
    const destinationTables = tableNames(dest)
    const sourceTables = tableNames(source)
    const sourceColumns = new Map<string, Set<string>>()
    const columnsIn = (table: string) => {
      const cached = sourceColumns.get(table)
      if (cached !== undefined) return cached
      const columns = new Set(columnNames(source, table))
      sourceColumns.set(table, columns)
      return columns
    }
    // Shapes are cached by column list, so every row of a table reuses one
    // prepared statement: preparing per row was the dominant cost on large histories.
    const statements = new Map<string, { run: (...params: SQLInputValue[]) => { changes: number | bigint } }>()
    const insertRow = (table: string, names: string[], values: Record<string, unknown>) => {
      const key = `${table}:${names.join(",")}`
      let statement = statements.get(key)
      if (statement === undefined) {
        statement = dest.prepare(
          `INSERT OR IGNORE INTO "${table}" (${names.map((name) => `"${name}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
        )
        statements.set(key, statement)
      }
      return Number(statement.run(...names.map((name) => toSql(values[name]))).changes) > 0
    }
    const sharedColumns = (table: string) => {
      if (!sourceTables.has(table) || !destinationTables.has(table)) return []
      const sourceNames = columnsIn(table)
      return columnNames(dest, table).filter((name) => sourceNames.has(name) && name !== "rowid")
    }
    const available = (source.prepare("SELECT * FROM session").all() as Record<string, unknown>[]).filter(
      (row): row is Record<string, unknown> & { id: string } => typeof row.id === "string",
    )
    const sessions =
      sessionIds === undefined ? available : available.filter((session) => sessionIds.includes(session.id))
    sessionRefs = sessions.map((session) =>
      sessionRef(session.id, stringValue(session.directory), stringValue(session.title)),
    )
    if (sessionIds !== undefined && sessions.length === 0) {
      errors.push(`None of the selected sessions were found in ${sourcePath}.`)
    }

    // Projects and their directories come first: sessions reference them, and a
    // session whose source project row is gone still needs a row to stay reachable.
    dest.exec("BEGIN IMMEDIATE")
    try {
      const projectIds = new Set(
        sessions.flatMap((session) => (typeof session.project_id === "string" ? [session.project_id] : [])),
      )
      const projectColumns = sharedColumns("project")
      const directoryColumns = sharedColumns("project_directory")
      for (const projectId of projectIds) {
        if (projectColumns.length > 0) {
          const row = sourceTables.has("project")
            ? (source.prepare("SELECT * FROM project WHERE id = ?").get(projectId) as
                | Record<string, unknown>
                | undefined)
            : undefined
          insertRow("project", projectColumns, row ?? placeholderProject(projectId, sessions))
        }
        if (directoryColumns.length === 0) continue
        for (const row of source
          .prepare("SELECT * FROM project_directory WHERE project_id = ?")
          .all(projectId) as Record<string, unknown>[]) {
          insertRow("project_directory", directoryColumns, row)
        }
      }
      dest.exec("COMMIT")
    } catch (error) {
      try {
        dest.exec("ROLLBACK")
      } catch {
        // Already rolled back or never began; the error below carries the cause.
      }
      throw error
    }
    for (const session of sessions) {
      const projectId = typeof session.project_id === "string" ? session.project_id : undefined
      const directory = typeof session.directory === "string" ? session.directory : undefined
      if (projectId && directory) ensureProjectDirectory(dest, projectId, directory, session.time_created)
    }

    // Databases created before the `session_v2` → `session` rename can keep a
    // foreign key from `session_message` to the old `session_v2` table. Mirror
    // each imported session there when the constraint still points at it, so a
    // session's durable history can be inserted instead of failing every row.
    const messageParent = (() => {
      try {
        const link = dest
          .prepare("PRAGMA foreign_key_list(session_message)")
          .all()
          .find((entry) => String((entry as { from: unknown }).from) === "session_id")
        return link === undefined ? "session" : String((link as { table: unknown }).table)
      } catch {
        return "session"
      }
    })()
    const mirrorColumns =
      messageParent !== "session" && destinationTables.has(messageParent)
        ? columnNames(dest, messageParent).filter((name) => name !== "rowid")
        : []

    // History tables beyond the three this file names explicitly, so a newer
    // source schema loses nothing just because a table was added there first.
    const historyTables = [
      ...IMPORTED_SESSION_TABLES,
      ...[...destinationTables]
        .filter(
          (table) =>
            table !== "session_input" &&
            !IMPORTED_SESSION_TABLES.includes(table) &&
            ["session", "project", "project_directory"].indexOf(table) === -1 &&
            columnNames(dest, table).includes("session_id") &&
            columnsIn(table).has("session_id"),
        )
        .sort(),
    ].filter((table) => sharedColumns(table).length > 0)

    // Sessions commit in bounded chunks: a two-gigabyte source would otherwise
    // hold one enormous write transaction (and its WAL) open for minutes, and a
    // failure partway through would throw away every chunk that had succeeded.
    for (let start = 0; start < sessions.length; start += SESSION_CHUNK) {
      const chunk = sessions.slice(start, start + SESSION_CHUNK)
      const ids = chunk.map((session) => session.id)
      dest.exec("BEGIN IMMEDIATE")
      try {
        const sessionColumns = sharedColumns("session")
        const heldSession = dest.prepare("SELECT 1 AS present FROM session WHERE id = ?")
        for (const session of chunk) {
          if (insertRow("session", sessionColumns, session)) {
            importedSessions += 1
            continue
          }
          // `INSERT OR IGNORE` also swallows a NOT NULL violation, which would
          // otherwise surface much later as a foreign key error on a child row.
          if (heldSession.get(session.id) === undefined) {
            throw new Error(`session ${session.id} has no value for a required column`)
          }
        }
        if (mirrorColumns.length > 0) {
          for (const session of chunk) {
            const names = mirrorColumns.filter((name) => name in session)
            if (names.length > 0) insertRow(messageParent, names, session)
          }
        }
        const placeholders = new Array(ids.length).fill("?").join(", ")
        // Attachments live in `blob`, which has no session_id of its own. Copy
        // only the content-addressed blobs referenced by the selected sessions'
        // `blob_ref` rows, before blob_ref is inserted and enforces its foreign key.
        const blobColumns = sharedColumns("blob")
        if (
          blobColumns.length > 0 &&
          sourceTables.has("blob_ref") &&
          destinationTables.has("blob_ref") &&
          columnsIn("blob").has("hash") &&
          columnsIn("blob_ref").has("hash")
        ) {
          const rows = source
            .prepare(
              `SELECT DISTINCT b.* FROM "blob" b INNER JOIN "blob_ref" r ON r.hash = b.hash WHERE r.session_id IN (${placeholders})`,
            )
            .all(...ids) as Record<string, unknown>[]
          for (const row of rows) insertRow("blob", blobColumns, row)
        }
        for (const table of historyTables) {
          const names = sharedColumns(table)
          // Pages are read by rowid rather than in one result: a chunk of
          // sessions can own a gigabyte of tool output, and materializing all of
          // it at once peaked the import over a gigabyte of memory.
          const page = source.prepare(
            `SELECT rowid AS import_rowid, ${names.map((name) => `"${name}"`).join(", ")} FROM "${table}" WHERE session_id IN (${placeholders}) AND rowid > ? ORDER BY rowid LIMIT ${PAGE_ROWS}`,
          )
          // A table naming its own failure is the difference between "the
          // import failed" and "the import failed on session_message".
          try {
            let cursor = 0
            while (true) {
              const rows = page.all(...ids, cursor) as Record<string, unknown>[]
              if (rows.length === 0) break
              for (const row of rows) {
                cursor = Number(row.import_rowid)
                try {
                  if (!insertRow(table, names, row)) continue
                } catch (error) {
                  throw new Error(
                    `${table} row ${String(row.id ?? row.message_id ?? row.session_id ?? "?")}: ${error instanceof Error ? error.message : String(error)}`,
                  )
                }
                if (table === "message") importedMessages += 1
                else if (table === "part") importedParts += 1
              }
              if (rows.length < PAGE_ROWS) break
            }
          } catch (error) {
            throw new Error(
              `${error instanceof Error ? error.message : String(error)} (${table}, sessions ${start}-${start + chunk.length})`,
            )
          }
        }
        dest.exec("COMMIT")
      } catch (error) {
        try {
          dest.exec("ROLLBACK")
        } catch {
          // Already rolled back or never began; the error below carries the cause.
        }
        // Rows committed by earlier chunks stay: they are valid history and a
        // rerun continues from the first missing row.
        throw error
      }
    }
    skippedSessions = sessions.length - importedSessions
    // A large import writes everything through the WAL; fold it back so the next
    // launch does not begin behind a multi-hundred-megabyte journal. A reader
    // holding the database (the app itself) only makes this a no-op.
    try {
      dest.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    } catch {
      // Not fatal: the next checkpoint finishes the same work.
    }
  } finally {
    source.close()
    dest.close()
  }
  const ledger = readLedger(userDataPath)
  const previous = ledger.opencode[sourcePath]
  writeLedger(userDataPath, {
    ...ledger,
    opencode: {
      ...ledger.opencode,
      [sourcePath]: {
        importedAt: Date.now(),
        sessions: (previous?.sessions ?? 0) + importedSessions,
        messages: (previous?.messages ?? 0) + importedMessages,
      },
    },
  })
  return {
    source: sourcePath,
    kind: "opencode",
    importedSessions,
    importedMessages,
    importedParts,
    skippedSessions,
    skippedParts: 0,
    sessions: sessionRefs,
    errors,
  }
}

// OpenCode 2.x keeps active history in `session_v2`/`session_message`. The app
// still renders the legacy `session`/`message`/`part` tables, so this maps the
// v2 rows into those shapes without touching the source database.
export async function importOpencodeDbV2(
  destDbPath: string,
  sourcePath: string,
  userDataPath: string,
  sessionIds?: readonly string[],
): Promise<ImportReport> {
  const { DatabaseSync } = await import("node:sqlite")
  if (!existsSync(destDbPath)) throw new Error(`Omnia database not found: ${destDbPath}`)
  if (resolve(destDbPath) === resolve(sourcePath)) throw new Error("Source and destination are the same database")
  const dest = new DatabaseSync(destDbPath)
  const source = new DatabaseSync(sourcePath, { readOnly: true })
  const errors: string[] = []
  let importedSessions = 0
  let importedMessages = 0
  let importedParts = 0
  let skippedSessions = 0
  let selectedSessions = 0
  let skippedParts = 0
  let sessionRefs: ImportedSessionRef[] = []
  try {
    dest.exec("PRAGMA busy_timeout = 5000")
    const destinationTables = tableNames(dest)
    const sourceTables = tableNames(source)
    if (!sourceTables.has("session_v2") || !sourceTables.has("session_message")) {
      throw new Error(`${sourcePath} is not an OpenCode v2 database`)
    }
    if (!destinationTables.has("session") || !destinationTables.has("message") || !destinationTables.has("part")) {
      throw new Error("Omnia database is missing the session tables")
    }
    const sharedColumns = (destinationTable: string, sourceTable = destinationTable) => {
      if (!destinationTables.has(destinationTable) || !sourceTables.has(sourceTable)) return []
      const sourceNames = new Set(columnNames(source, sourceTable))
      return columnNames(dest, destinationTable).filter((name) => sourceNames.has(name) && name !== "rowid")
    }
    const statements = new Map<string, { run: (...params: SQLInputValue[]) => { changes: number | bigint } }>()
    const insertRow = (table: string, names: string[], values: Record<string, unknown>) => {
      if (names.length === 0) return false
      const key = `${table}:${names.join(",")}`
      let statement = statements.get(key)
      if (statement === undefined) {
        statement = dest.prepare(
          `INSERT OR IGNORE INTO "${table}" (${names.map((name) => `"${name}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
        )
        statements.set(key, statement)
      }
      return Number(statement.run(...names.map((name) => toSql(values[name]))).changes) > 0
    }
    const allSessions = (source.prepare("SELECT * FROM session_v2").all() as Record<string, unknown>[]).filter(
      (row): row is Record<string, unknown> & { id: string } => typeof row.id === "string",
    )
    const sessions =
      sessionIds === undefined ? allSessions : allSessions.filter((session) => sessionIds.includes(session.id))
    selectedSessions = sessions.length
    sessionRefs = sessions.map((session) =>
      sessionRef(session.id, stringValue(session.directory), stringValue(session.title)),
    )
    if (sessionIds !== undefined && sessions.length === 0) {
      errors.push(`None of the selected sessions were found in ${sourcePath}.`)
    }
    const sessionColumns = sharedColumns("session", "session_v2")
    const projectColumns = sharedColumns("project")
    const directoryColumns = sharedColumns("project_directory")
    if (sessions.length > 0) {
      dest.exec("BEGIN IMMEDIATE")
      try {
        const projectIds = new Set(
          sessions.flatMap((session) => (typeof session.project_id === "string" ? [session.project_id] : [])),
        )
        for (const projectId of projectIds) {
          if (projectColumns.length > 0) {
            const row = sourceTables.has("project")
              ? (source.prepare("SELECT * FROM project WHERE id = ?").get(projectId) as
                  | Record<string, unknown>
                  | undefined)
              : undefined
            insertRow("project", projectColumns, row ?? placeholderProject(projectId, sessions))
          }
          if (directoryColumns.length === 0) continue
          for (const row of source
            .prepare("SELECT * FROM project_directory WHERE project_id = ?")
            .all(projectId) as Record<string, unknown>[]) {
            insertRow("project_directory", directoryColumns, row)
          }
        }
        dest.exec("COMMIT")
      } catch (error) {
        try {
          dest.exec("ROLLBACK")
        } catch {
          // Already rolled back; the error below carries the cause.
        }
        throw error
      }
    }
    for (const session of sessions) {
      const projectId = typeof session.project_id === "string" ? session.project_id : undefined
      const directory = typeof session.directory === "string" ? session.directory : undefined
      if (projectId && directory) ensureProjectDirectory(dest, projectId, directory, session.time_created)
    }
    const messageColumns = ["id", "session_id", "time_created", "time_updated", "data"].filter((name) =>
      columnNames(dest, "message").includes(name),
    )
    const partColumns = ["id", "message_id", "session_id", "time_created", "time_updated", "data"].filter((name) =>
      columnNames(dest, "part").includes(name),
    )
    const messageSession = dest.prepare("SELECT session_id FROM message WHERE id = ?")
    for (const session of sessions) {
      try {
        const fallback = sqliteTime(session.time_created) ?? Date.now()
        const model = v2Model(session.model)
        dest.exec("BEGIN IMMEDIATE")
        try {
          if (insertRow("session", sessionColumns, session)) importedSessions += 1
          else if (dest.prepare("SELECT 1 AS present FROM session WHERE id = ?").get(session.id) === undefined) {
            throw new Error(`session ${session.id} has no value for a required column`)
          }
          const rows = source
            .prepare("SELECT * FROM session_message WHERE session_id = ? ORDER BY seq, id")
            .all(session.id) as Record<string, unknown>[]
          let lastUserId: string | undefined
          for (const row of rows) {
            const id = stringValue(row.id)
            if (id === undefined) {
              skippedParts += 1
              continue
            }
            const type = stringValue(row.type)
            if (type !== "user" && type !== "assistant") {
              skippedParts += 1
              continue
            }
            const held = messageSession.get(id) as { session_id: unknown } | undefined
            if (held !== undefined && String(held.session_id) !== session.id) {
              errors.push(`Message ${id} already belongs to another session; skipped.`)
              skippedParts += 1
              continue
            }
            const built =
              type === "user"
                ? v2UserMessage(row, session, model, fallback)
                : v2AssistantMessage(row, session, model, lastUserId ?? id, fallback)
            const messageRow = {
              id,
              session_id: session.id,
              time_created: built.created,
              time_updated: built.updated,
              data: built.data,
            }
            if (insertRow("message", messageColumns, messageRow)) importedMessages += 1
            if (type === "user") lastUserId = id
            skippedParts += built.skipped
            for (const part of built.parts) {
              const partRow = {
                id: part.id,
                message_id: id,
                session_id: session.id,
                time_created: built.created,
                time_updated: built.updated,
                data: part.data,
              }
              if (insertRow("part", partColumns, partRow)) importedParts += 1
            }
          }
          dest.exec("COMMIT")
        } catch (error) {
          try {
            dest.exec("ROLLBACK")
          } catch {
            // Already rolled back; the error below carries the cause.
          }
          throw error
        }
      } catch (error) {
        skippedSessions += 1
        errors.push(`${session.id}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    skippedSessions = selectedSessions - importedSessions
    try {
      dest.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    } catch {
      // Not fatal: the next checkpoint finishes the same work.
    }
  } finally {
    source.close()
    dest.close()
  }
  const ledger = readLedger(userDataPath)
  const previous = ledger.opencode[sourcePath]
  writeLedger(userDataPath, {
    ...ledger,
    opencode: {
      ...ledger.opencode,
      [sourcePath]: {
        importedAt: Date.now(),
        sessions: (previous?.sessions ?? 0) + importedSessions,
        messages: (previous?.messages ?? 0) + importedMessages,
      },
    },
  })
  return {
    source: sourcePath,
    kind: "opencode",
    importedSessions,
    importedMessages,
    importedParts,
    skippedSessions,
    skippedParts,
    sessions: sessionRefs,
    errors,
  }
}

// A session is only reachable after a restart when its project is discoverable
// through project_directory. Source databases can carry a project row without
// any directory row (or omit projects entirely), which left imported sessions
// in `session` but absent from every project query. Always materialize both
// rows for the directory the session actually ran in.
function ensureProjectDirectory(
  dest: DatabaseSync,
  projectId: string,
  directory: string,
  at?: unknown,
) {
  const created = typeof at === "number" && Number.isFinite(at) ? at : Date.now()
  const projectColumns = columnNames(dest, "project")
  const project: Record<string, unknown> = {
    id: projectId,
    worktree: directory,
    vcs: null,
    name: null,
    sandboxes: "[]",
    time_created: created,
    time_updated: created,
  }
  const projectNames = projectColumns.filter((name) => name !== "rowid" && name in project)
  if (projectNames.length > 0) {
    dest
      .prepare(
        `INSERT OR IGNORE INTO "project" (${projectNames.map((name) => `"${name}"`).join(", ")}) VALUES (${projectNames.map(() => "?").join(", ")})`,
      )
      .run(...projectNames.map((name) => toSql(project[name])))
  }

  const directoryColumns = columnNames(dest, "project_directory")
  if (!directoryColumns.includes("project_id") || !directoryColumns.includes("directory")) return
  const entry: Record<string, unknown> = {
    project_id: projectId,
    directory,
    type: "root",
    strategy: null,
    time_created: created,
  }
  const directoryNames = directoryColumns.filter((name) => name !== "rowid" && name in entry)
  dest
    .prepare(
      `INSERT OR IGNORE INTO "project_directory" (${directoryNames.map((name) => `"${name}"`).join(", ")}) VALUES (${directoryNames.map(() => "?").join(", ")})`,
    )
    .run(...directoryNames.map((name) => toSql(entry[name])))
}

function placeholderProject(id: string, sessions: (Record<string, unknown> & { id: string })[]) {
  const directory = sessions.find(
    (session) => session.project_id === id && typeof session.directory === "string",
  )?.directory
  const now = Date.now()
  return {
    id,
    worktree: typeof directory === "string" && directory.length > 0 ? directory : homedir(),
    vcs: null,
    name: null,
    sandboxes: "[]",
    time_created: now,
    time_updated: now,
  }
}

// Codex stores tool arguments as a JSON string. Decode them when possible and
// fall back to keeping the raw text under one key, so the part still renders.
function toolInput(args: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(args)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return { arguments: parsed }
  } catch {
    return { arguments: args }
  }
}

function titleOf(firstUserText: string | undefined, fallback: string): string {
  if (firstUserText === undefined) return fallback
  const line = firstUserText.split("\n", 1)[0].trim()
  if (line.length === 0) return fallback
  return line.length > 80 ? `${line.slice(0, 77)}…` : line
}

// Codex prepends environment/model context as user-role messages. It is not a
// title, and using it made imported sessions look like "Current selected model
// ID: …" or "<multi_agent_role>…" in the sidebar. Remove leading XML context
// blocks, then keep whatever human text follows them.
function codexHumanText(text: string): string | undefined {
  let value = text.trim()
  while (true) {
    const match = value.match(/^<([a-z][\w-]*)>/i)
    if (match === null) break
    const close = value.indexOf(`</${match[1]}>`)
    if (close === -1) return
    value = value.slice(close + match[1].length + 3).trim()
  }
  if (value.length === 0) return
  if (/^current selected model id\s*:/i.test(value)) return
  if (/^# AGENTS\.md instructions/i.test(value)) return
  return value
}

function codexTitle(messages: readonly { role: "user" | "assistant"; text: string; time: number }[], fallbackTime: number): string {
  const first = messages.flatMap((message) => {
    if (message.role !== "user") return []
    const human = codexHumanText(message.text)
    return human === undefined ? [] : [human]
  })[0]
  const created = messages[0]?.time ?? fallbackTime
  return titleOf(first, `Codex session ${new Date(created).toLocaleDateString()}`)
}

export interface TranscriptImportInput {
  readonly kind: "codex" | "claude" | "chatgpt"
  readonly sourcePath: string
  readonly parsed: ParsedTranscript
  readonly sessionId: string
  readonly providerID: string
  readonly fallbackModel: string
  readonly slugPrefix: string
  readonly mode: "work" | "chat" | "code"
  readonly metadata: Record<string, unknown>
  readonly stable: boolean
  readonly projectId?: string
}

function attachmentsOf(message: TranscriptMessage) {
  return message.attachments.filter((attachment) => attachment.dataUrl.startsWith("data:"))
}

async function importTranscript(
  destDbPath: string,
  input: TranscriptImportInput,
): Promise<{ importedMessages: number; importedParts: number; sessionInserted: boolean }> {
  const { DatabaseSync } = await import("node:sqlite")
  if (!existsSync(destDbPath)) throw new Error(`Omnia database not found: ${destDbPath}`)
  const dest = new DatabaseSync(destDbPath)
  let importedMessages = 0
  let importedParts = 0
  let sessionInserted = false
  try {
    dest.exec("PRAGMA busy_timeout = 5000")
    const sessionColumns = columnNames(dest, "session")
    const messageColumns = columnNames(dest, "message")
    const partColumns = columnNames(dest, "part")
    const blobColumns = columnNames(dest, "blob")
    const blobRefColumns = columnNames(dest, "blob_ref")
    const cwd = input.parsed.cwd ?? dirname(input.sourcePath)
    let resolvedProject = input.projectId
    if (resolvedProject === undefined) {
      try {
        const match = dest.prepare("SELECT id FROM project WHERE worktree = ? LIMIT 1").get(cwd) as { id: string } | undefined
        resolvedProject = match?.id
      } catch {
        resolvedProject = undefined
      }
    }
    const now = Date.now()
    if (resolvedProject === undefined) {
      resolvedProject = input.stable ? stableId("prj", cwd) : mintId("prj")
      if (sessionColumns.includes("project_id")) {
        const names = ["id", "worktree", "time_created", "time_updated", "sandboxes"].filter((name) =>
          columnNames(dest, "project").includes(name),
        )
        dest
          .prepare(`INSERT OR IGNORE INTO project (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
          .run(
            ...names.map((name) =>
              toSql(name === "id" ? resolvedProject : name === "worktree" ? cwd : name === "sandboxes" ? "[]" : now),
            ),
          )
      }
    }
    const firstUser = input.parsed.messages.find((message) => message.role === "user" && message.text.length > 0)?.text
    ensureProjectDirectory(dest, resolvedProject, cwd, now)
    const created = input.parsed.messages[0]?.time ?? now
    const updated = input.parsed.messages[input.parsed.messages.length - 1]?.time ?? created
    // `session.model` is a JSON column holding the selected model, not a plain
    // model id: writing a bare string there makes the session list undecodable.
    const model = { id: input.parsed.model ?? input.fallbackModel, providerID: input.providerID }
    const sessionRow: Record<string, unknown> = {
      id: input.sessionId,
      project_id: resolvedProject,
      slug: `${input.slugPrefix}-${basename(input.sourcePath, ".jsonl").slice(-12)}`,
      directory: cwd,
      title:
        input.parsed.title !== undefined && input.parsed.title.length > 0
          ? input.parsed.title
          : titleOf(firstUser, `${input.slugPrefix} session ${new Date(created).toLocaleDateString()}`),
      version: "1",
      metadata: { mode: input.mode, importedFrom: input.kind, sourceFile: input.sourcePath, ...input.metadata },
      cost: 0,
      tokens_input: 0,
      tokens_output: 0,
      tokens_reasoning: 0,
      tokens_cache_read: 0,
      tokens_cache_write: 0,
      agent: "build",
      model,
      time_created: created,
      time_updated: updated,
    }
    const sessionNames = sessionColumns.filter((name) => name in sessionRow)
    dest.exec("BEGIN IMMEDIATE")
    try {
      sessionInserted =
        Number(
          dest
            .prepare(`INSERT OR IGNORE INTO session (${sessionNames.map((n) => `"${n}"`).join(", ")}) VALUES (${sessionNames.map(() => "?").join(", ")})`)
            .run(...sessionNames.map((name) => toSql(sessionRow[name]))).changes,
        ) > 0
      // Message rows must decode as `SessionV1.Info`: a user message needs an
      // agent and model, an assistant message needs its parent, model, mode,
      // path, cost and tokens. Rows missing those fields render as broken turns.
      let parentId: string | undefined
      let clock = created
      for (const [messageIndex, message] of input.parsed.messages.entries()) {
        clock = Math.max(clock + 1, message.time)
        const messageId = input.stable
          ? stableId("msg", `${input.sessionId}:${messageIndex}`)
          : mintId("msg")
        const isUser = message.role === "user"
        const messageRow: Record<string, unknown> = {
          id: messageId,
          session_id: input.sessionId,
          time_created: clock,
          time_updated: clock,
          data: {
            role: message.role,
            ...(isUser
              ? { agent: "build", model: { providerID: model.providerID, modelID: model.id } }
              : {
                  parentID: parentId ?? messageId,
                  mode: input.mode,
                  agent: "build",
                  modelID: model.id,
                  providerID: model.providerID,
                  path: { cwd, root: cwd },
                  cost: 0,
                  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                }),
            time: { created: clock, ...(isUser ? {} : { completed: clock }) },
          },
        }
        const messageNames = messageColumns.filter((name) => name in messageRow)
        dest
          .prepare(`INSERT OR IGNORE INTO message (${messageNames.map((n) => `"${n}"`).join(", ")}) VALUES (${messageNames.map(() => "?").join(", ")})`)
          .run(...messageNames.map((name) => toSql(messageRow[name])))
        parentId = messageId
        importedMessages += 1
        const parts: Record<string, unknown>[] = []
        if (message.reasoning.length > 0) {
          parts.push({ type: "reasoning", text: message.reasoning, time: { start: clock, end: clock } })
        }
        if (message.text.length > 0) {
          parts.push({ type: "text", text: message.text, time: { start: clock, end: clock } })
        }
        for (const attachment of attachmentsOf(message)) {
          parts.push({ type: "file", mime: attachment.mime, filename: attachment.filename, url: attachment.dataUrl })
        }
        for (const call of message.toolCalls) {
          parts.push({
            type: "tool",
            tool: call.name,
            callID: input.stable
              ? stableId("prt", `${input.sessionId}:${messageIndex}:${call.name}:${call.args}`).replace("prt_", "call_")
              : mintId("prt").replace("prt_", "call_"),
            // A completed tool part carries a record input, a title, metadata
            // and a start/end time; a bare argument string fails to decode.
            state: {
              status: "completed",
              input: toolInput(call.args),
              output: call.result,
              title: call.name,
              metadata: {},
              time: { start: clock, end: clock },
            },
          })
        }
        // Attachment bytes also land in the content-addressed blob tables when
        // this database has them, so a copied image survives a later cleanup of
        // the source file instead of only living in a data URL.
        let attachmentIndex = 0
        for (const attachment of attachmentsOf(message)) {
          const comma = attachment.dataUrl.indexOf(",")
          const base64 = comma === -1 ? "" : attachment.dataUrl.slice(comma + 1)
          if (!base64) continue
          const bytes = Buffer.from(base64, "base64")
          if (bytes.byteLength === 0) continue
          const hash = createHash("sha256").update(bytes).digest("hex")
          if (blobColumns.length > 0) {
            const names = ["hash", "mime", "bytes", "width", "height", "data", "time_created"].filter((name) =>
              blobColumns.includes(name),
            )
            dest
              .prepare(`INSERT OR IGNORE INTO blob (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
              .run(
                ...names.map((name) =>
                  toSql(
                    name === "hash"
                      ? hash
                      : name === "mime"
                        ? attachment.mime
                        : name === "bytes"
                          ? bytes.byteLength
                          : name === "data"
                            ? base64
                            : name === "time_created"
                              ? clock
                              : name === "width" || name === "height"
                                ? 0
                                : null,
                  ),
                ),
              )
          }
          if (blobRefColumns.length > 0) {
            const names = ["session_id", "message_id", "hash", "seq"].filter((name) => blobRefColumns.includes(name))
            dest
              .prepare(`INSERT OR IGNORE INTO blob_ref (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
              .run(
                ...names.map((name) =>
                  toSql(name === "session_id" ? input.sessionId : name === "message_id" ? messageId : name === "hash" ? hash : attachmentIndex),
                ),
              )
          }
          attachmentIndex += 1
        }
        for (const [partIndex, part] of parts.entries()) {
          const partId = input.stable
            ? stableId("prt", `${input.sessionId}:${messageIndex}:part:${partIndex}`)
            : mintId("prt")
          const partNames = ["id", "message_id", "session_id", "time_created", "time_updated", "data"].filter((name) =>
            partColumns.includes(name),
          )
          const values: Record<string, unknown> = {
            id: partId,
            message_id: messageId,
            session_id: input.sessionId,
            time_created: clock,
            time_updated: clock,
            data: part,
          }
          dest
            .prepare(`INSERT OR IGNORE INTO part (${partNames.map((n) => `"${n}"`).join(", ")}) VALUES (${partNames.map(() => "?").join(", ")})`)
            .run(...partNames.map((name) => toSql(values[name])))
          importedParts += 1
        }
      }
      dest.exec("COMMIT")
    } catch (error) {
      try {
        dest.exec("ROLLBACK")
      } catch {
        // Already rolled back; the error below carries the cause.
      }
      throw error
    }
  } finally {
    dest.close()
  }
  return { importedMessages, importedParts, sessionInserted }
}

export async function importCodexFile(
  destDbPath: string,
  filePath: string,
  userDataPath: string,
  projectId?: string,
  sessionIds?: readonly string[],
): Promise<ImportReport> {
  const errors: string[] = []
  const ledger = readLedger(userDataPath)
  if (ledger.codex[filePath] !== undefined) {
    const sessionId = ledger.codex[filePath].sessionId
    const existing = await storedSessionRef(destDbPath, sessionId)
    let resolved = existing
    if (existing !== undefined && codexMetaTitle(existing.title)) {
      try {
        const info = statSync(filePath)
        const parsed = parseCodexRollout(readFileSync(filePath, "utf8"), Math.round(info.mtimeMs))
        const title = codexTitle(parsed.messages, info.mtimeMs)
        if (title.length > 0 && title !== existing.title) {
          await updateStoredSessionTitle(destDbPath, sessionId, title)
          resolved = { ...existing, title }
        }
      } catch {
        // Keep the stored title when the source is unreadable.
      }
    }
    return {
      source: filePath,
      kind: "codex",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 1,
      skippedParts: 0,
      sessions: resolved === undefined ? [] : [resolved],
      errors,
    }
  }
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    return {
      source: filePath,
      kind: "codex",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors: [`cannot read ${filePath}`],
    }
  }
  if (stat.size > MAX_TRANSCRIPT_BYTES) {
    return {
      source: filePath,
      kind: "codex",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors: [`${filePath} is larger than 50 MB; split it before importing`],
    }
  }
  const codex = parseCodexRollout(readFileSync(filePath, "utf8"), Math.round(stat.mtimeMs))
  const previewId = codex.id ?? basename(filePath, ".jsonl")
  if (sessionIds !== undefined && !sessionIds.includes(previewId)) {
    return {
      source: filePath,
      kind: "codex",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors,
    }
  }
  if (codex.messages.length === 0) {
    return {
      source: filePath,
      kind: "codex",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 1,
      skippedParts: 0,
      sessions: [],
      errors: [`no importable messages in ${filePath}`],
    }
  }
  const title = codexTitle(codex.messages, stat.mtimeMs)
  const parsed: ParsedTranscript = {
    id: codex.id,
    cwd: codex.cwd,
    model: codex.model,
    title,
    messages: codex.messages.map((message) => transcriptMessage(message)),
  }
  const sessionId = mintId("ses")
  const { importedMessages, importedParts } = await importTranscript(destDbPath, {
    kind: "codex",
    sourcePath: filePath,
    parsed,
    sessionId,
    providerID: "codex",
    fallbackModel: "codex",
    slugPrefix: "codex",
    mode: "code",
    metadata: { codexId: codex.id ?? null },
    stable: false,
    projectId,
  })
  writeLedger(userDataPath, {
    ...ledger,
    codex: { ...ledger.codex, [filePath]: { sessionId, importedAt: Date.now(), messages: importedMessages } },
  })
  return {
    source: filePath,
    kind: "codex",
    importedSessions: 1,
    importedMessages,
    importedParts,
    skippedSessions: 0,
    skippedParts: 0,
    sessions: [sessionRef(sessionId, codex.cwd ?? dirname(filePath), title)],
    errors,
  }
}

export async function importClaudeFile(
  destDbPath: string,
  filePath: string,
  userDataPath: string,
  projectId?: string,
  sessionIds?: readonly string[],
): Promise<ImportReport> {
  const ledger = readLedger(userDataPath)
  if (ledger.claude[filePath] !== undefined) {
    const existing = await storedSessionRef(destDbPath, ledger.claude[filePath].sessionId)
    return {
      source: filePath,
      kind: "claude",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 1,
      skippedParts: 0,
      sessions: existing === undefined ? [] : [existing],
      errors: [],
    }
  }
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    return {
      source: filePath,
      kind: "claude",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors: [`cannot read ${filePath}`],
    }
  }
  if (stat.size > MAX_TRANSCRIPT_BYTES) {
    return {
      source: filePath,
      kind: "claude",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors: [`${filePath} is larger than 50 MB; split it before importing`],
    }
  }
  const parsed = parseClaudeTranscript(readFileSync(filePath, "utf8"), Math.round(stat.mtimeMs))
  const previewId = parsed.id ?? basename(filePath, ".jsonl")
  if (sessionIds !== undefined && !sessionIds.includes(previewId)) {
    return {
      source: filePath,
      kind: "claude",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors: [],
    }
  }
  if (parsed.messages.length === 0) {
    return {
      source: filePath,
      kind: "claude",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 1,
      skippedParts: 0,
      sessions: [],
      errors: [`no importable messages in ${filePath}`],
    }
  }
  const sessionId = stableId("ses", `claude:${parsed.id ?? filePath}`)
  const { importedMessages, importedParts } = await importTranscript(destDbPath, {
    kind: "claude",
    sourcePath: filePath,
    parsed,
    sessionId,
    providerID: "claude",
    fallbackModel: "claude",
    slugPrefix: "claude",
    mode: "code",
    metadata: { claudeId: parsed.id ?? null },
    stable: true,
    projectId,
  })
  writeLedger(userDataPath, {
    ...ledger,
    claude: { ...ledger.claude, [filePath]: { sessionId, importedAt: Date.now(), messages: importedMessages } },
  })
  const firstUser = parsed.messages.find((message) => message.role === "user" && message.text.length > 0)?.text
  const title =
    parsed.title !== undefined && parsed.title.length > 0
      ? parsed.title
      : titleOf(firstUser, `claude session ${new Date(parsed.messages[0]?.time ?? Date.now()).toLocaleDateString()}`)
  return {
    source: filePath,
    kind: "claude",
    importedSessions: 1,
    importedMessages,
    importedParts,
    skippedSessions: 0,
    skippedParts: 0,
    sessions: [sessionRef(sessionId, parsed.cwd ?? dirname(filePath), title)],
    errors: [],
  }
}

export async function importChatGptFile(
  destDbPath: string,
  filePath: string,
  userDataPath: string,
  projectId?: string,
  sessionIds?: readonly string[],
): Promise<ImportReport> {
  const ledger = readLedger(userDataPath)
  // A full bulk import stays once-only. A session-level selection bypasses the
  // file entry so conversations added since the last import can still be picked.
  if (sessionIds === undefined && ledger.chatgpt[filePath] !== undefined) {
    return {
      source: filePath,
      kind: "chatgpt",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 1,
      skippedParts: 0,
      sessions: [],
      errors: [],
    }
  }
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    return {
      source: filePath,
      kind: "chatgpt",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors: [`cannot read ${filePath}`],
    }
  }
  if (stat.size > 200 * 1024 * 1024) {
    return {
      source: filePath,
      kind: "chatgpt",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors: [`${filePath} is larger than 200 MB`],
    }
  }
  let value: unknown
  try {
    value = JSON.parse(readFileSync(filePath, "utf8"))
  } catch {
    return {
      source: filePath,
      kind: "chatgpt",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 0,
      skippedParts: 0,
      sessions: [],
      errors: [`${filePath} is not a ChatGPT conversations export`],
    }
  }
  const conversations = parseChatGptConversations(value, Math.round(stat.mtimeMs), dirname(filePath))
  if (conversations.length === 0) {
    return {
      source: filePath,
      kind: "chatgpt",
      importedSessions: 0,
      importedMessages: 0,
      importedParts: 0,
      skippedSessions: 1,
      skippedParts: 0,
      sessions: [],
      errors: [`no importable conversations in ${filePath}`],
    }
  }
  let importedSessions = 0
  let importedMessages = 0
  let importedParts = 0
  let skippedSessions = 0
  const sessionRefs: ImportedSessionRef[] = []
  const errors: string[] = []
  for (const [index, conversation] of conversations.entries()) {
    const previewId = conversation.id ?? `conversation-${index}`
    if (sessionIds !== undefined && !sessionIds.includes(previewId)) continue
    const parsed: ParsedTranscript = {
      id: conversation.id,
      cwd: undefined,
      model: conversation.model,
      title: conversation.title,
      messages: conversation.messages,
    }
    const sessionId = stableId("ses", `chatgpt:${conversation.id ?? `${filePath}:${index}`}`)
    try {
      const result = await importTranscript(destDbPath, {
        kind: "chatgpt",
        sourcePath: filePath,
        parsed,
        sessionId,
        providerID: "chatgpt",
        fallbackModel: "chatgpt",
        slugPrefix: "chatgpt",
        mode: "chat",
        metadata: { chatgptId: conversation.id ?? null },
        stable: true,
        projectId,
      })
      if (result.sessionInserted) importedSessions += 1
      else skippedSessions += 1
      importedMessages += result.importedMessages
      importedParts += result.importedParts
      const firstUser = conversation.messages.find((message) => message.role === "user")?.text
      const title =
        conversation.title ??
        titleOf(
          firstUser,
          `chatgpt session ${new Date(conversation.messages[0]?.time ?? stat!.mtimeMs).toLocaleDateString()}`,
        )
      sessionRefs.push(sessionRef(sessionId, dirname(filePath), title))
    } catch (error) {
      skippedSessions += 1
      errors.push(`${conversation.title ?? conversation.id ?? `conversation ${index}`}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (sessionIds !== undefined && importedSessions === 0 && skippedSessions === 0) {
    errors.push(`None of the selected conversations were found in ${filePath}.`)
  }
  if (errors.length === 0) {
    writeLedger(userDataPath, {
      ...ledger,
      chatgpt: {
        ...ledger.chatgpt,
        [filePath]: { importedAt: Date.now(), sessions: importedSessions, messages: importedMessages },
      },
    })
  }
  return {
    source: filePath,
    kind: "chatgpt",
    importedSessions,
    importedMessages,
    importedParts,
    skippedSessions,
    skippedParts: 0,
    sessions: sessionRefs,
    errors,
  }
}
