// Durable watches: file, URL, and interval triggers. A watch only observes; it
// never runs an agent, a shell, or a browser. File paths are canonicalized to a
// real regular file, URLs must be http(s) and are fetched with a timeout, and
// the change hash is persisted so a poll emits at most one event per observed
// change.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { createHash, randomUUID } from "node:crypto"
import type { EventBus } from "../events"

export const WATCH_LIMITS = {
  maxWatches: 200,
  minIntervalSeconds: 1,
  maxIntervalSeconds: 86_400,
  defaultIntervalSeconds: 60,
  urlTimeoutMs: 5_000,
  maxBodyChars: 1_000_000,
} as const

export type WatchKind = "file" | "url" | "interval"

export interface Watch {
  readonly id: string
  readonly kind: WatchKind
  readonly target: string
  readonly label?: string
  readonly intervalSeconds: number
  readonly sessionId?: string
  readonly createdBy: string
  readonly createdAt: number
  readonly enabled: boolean
  readonly nextCheckAt: number
  readonly lastCheckedAt?: number
  readonly lastTriggeredAt?: number
  readonly lastHash?: string
  readonly lastStatus?: string
  readonly lastError?: string
}

export interface WatchCreateInput {
  readonly kind: WatchKind
  readonly target?: string
  readonly label?: string
  readonly intervalSeconds?: number
  readonly sessionId?: string
  readonly createdBy?: string
  readonly enabled?: boolean
}

export interface WatchTrigger {
  readonly watch: Watch
  readonly at: number
  readonly previous: string | null
  readonly current: string
  readonly reason: "changed" | "interval"
}

interface WatchFile {
  readonly version: 1
  readonly watches: readonly Watch[]
}

export class WatchError extends Error {
  readonly code = "watch_error"

  constructor(message: string) {
    super(message)
    this.name = "WatchError"
  }
}

export function defaultWatchesFile(): string {
  return join(homedir(), ".local", "share", "omnia", "watches.json")
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export class WatchStore {
  readonly file: string
  private readonly now: () => number
  private readonly events: EventBus | undefined
  private polling = false

  constructor(options: { file?: string; now?: () => number; events?: EventBus } = {}) {
    this.file = options.file ?? process.env.OMNIA_WATCHES_FILE ?? defaultWatchesFile()
    this.now = options.now ?? Date.now
    this.events = options.events
  }

  list(): Watch[] {
    const parsed = this.read()
    return [...(parsed?.watches ?? [])].sort((left, right) => left.createdAt - right.createdAt)
  }

  create(input: WatchCreateInput): Watch {
    const kind = input.kind
    if (kind !== "file" && kind !== "url" && kind !== "interval") throw new WatchError("A watch kind must be file, url, or interval.")
    const intervalSeconds = input.intervalSeconds ?? WATCH_LIMITS.defaultIntervalSeconds
    if (
      !Number.isInteger(intervalSeconds) ||
      intervalSeconds < WATCH_LIMITS.minIntervalSeconds ||
      intervalSeconds > WATCH_LIMITS.maxIntervalSeconds
    ) {
      throw new WatchError(`A watch interval must be between ${WATCH_LIMITS.minIntervalSeconds} and ${WATCH_LIMITS.maxIntervalSeconds} seconds.`)
    }
    const target = this.normalizeTarget(kind, input.target)
    const existing = this.read() ?? { version: 1 as const, watches: [] }
    if (existing.watches.length >= WATCH_LIMITS.maxWatches) throw new WatchError(`At most ${WATCH_LIMITS.maxWatches} watches can exist.`)
    const now = this.now()
    const watch: Watch = {
      id: `watch_${now.toString(36)}_${randomUUID()}`,
      kind,
      target,
      ...(input.label === undefined || input.label.trim().length === 0 ? {} : { label: input.label.trim().slice(0, 200) }),
      intervalSeconds,
      ...(input.sessionId === undefined || input.sessionId.length === 0 ? {} : { sessionId: input.sessionId }),
      createdBy: input.createdBy?.trim() || "operator",
      createdAt: now,
      enabled: input.enabled !== false,
      nextCheckAt: now + intervalSeconds * 1000,
      // A file baseline is captured at create time so a change made before the
      // first poll is still a change, not silently adopted as the baseline.
      ...(kind === "file" ? { lastHash: hash(readFileSync(target).toString("base64")) } : {}),
    }
    this.write({ version: 1, watches: [...existing.watches, watch] })
    return watch
  }

  remove(id: string): boolean {
    const parsed = this.read()
    if (parsed === undefined) return false
    const watches = parsed.watches.filter((watch) => watch.id !== id)
    if (watches.length === parsed.watches.length) return false
    this.write({ version: 1, watches })
    return true
  }

  // Polls only watches whose interval elapsed. A first observation establishes
  // the baseline hash and does not trigger; later observations trigger once per
  // distinct hash. Interval watches trigger once per interval by definition.
  async poll(): Promise<WatchTrigger[]> {
    if (this.polling) return []
    this.polling = true
    try {
      const parsed = this.read()
      if (parsed === undefined) return []
      const now = this.now()
      const updated = new Map<string, Watch>()
      const triggers: WatchTrigger[] = []
      for (const watch of parsed.watches) {
        if (!watch.enabled || watch.nextCheckAt > now) continue
        const outcome = await this.check(watch, now)
        updated.set(watch.id, outcome.watch)
        if (outcome.trigger !== undefined) {
          triggers.push(outcome.trigger)
          this.events?.emit("watch.triggered", {
            ...(watch.sessionId === undefined ? {} : { sessionId: watch.sessionId }),
            data: {
              watchId: watch.id,
              kind: watch.kind,
              target: watch.target,
              reason: outcome.trigger.reason,
              previous: outcome.trigger.previous,
              current: outcome.trigger.current,
              at: outcome.trigger.at,
            },
          })
        }
      }
      if (updated.size > 0) {
        this.write({
          version: 1,
          watches: parsed.watches.map((watch) => updated.get(watch.id) ?? watch),
        })
      }
      return triggers
    } finally {
      this.polling = false
    }
  }

  private async check(watch: Watch, now: number): Promise<{ watch: Watch; trigger?: WatchTrigger }> {
    const base = {
      ...watch,
      lastCheckedAt: now,
      nextCheckAt: now + watch.intervalSeconds * 1000,
    }
    if (watch.kind === "interval") {
      const trigger: WatchTrigger = { watch: base, at: now, previous: watch.lastHash ?? null, current: now.toString(36), reason: "interval" }
      return {
        watch: { ...base, lastTriggeredAt: now, lastHash: trigger.current, lastStatus: "triggered" },
        trigger,
      }
    }
    const value = watch.kind === "file" ? this.readFile(watch.target) : await this.readUrl(watch.target)
    if (value.error !== undefined) {
      return { watch: { ...base, lastStatus: "error", lastError: value.error } }
    }
    const current = hash(value.value)
    const changed = watch.lastHash !== undefined && watch.lastHash !== current
    if (!changed) {
      return { watch: { ...base, lastHash: current, lastStatus: "unchanged" } }
    }
    const trigger: WatchTrigger = { watch: base, at: now, previous: watch.lastHash ?? null, current, reason: "changed" }
    return {
      watch: { ...base, lastHash: current, lastTriggeredAt: now, lastStatus: "triggered" },
      trigger,
    }
  }

  private readFile(path: string): { value: string; error?: string } {
    if (!existsSync(path)) return { value: "", error: "The watched file no longer exists." }
    try {
      return { value: readFileSync(path).toString("base64") }
    } catch (error) {
      return { value: "", error: error instanceof Error ? error.message : "The watched file could not be read." }
    }
  }

  private async readUrl(url: string): Promise<{ value: string; error?: string }> {
    try {
      const response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(WATCH_LIMITS.urlTimeoutMs),
        headers: { "user-agent": "omnia-watch/1" },
      })
      if (!response.ok) return { value: "", error: `The watched URL answered ${response.status}.` }
      const text = await response.text()
      return { value: text.slice(0, WATCH_LIMITS.maxBodyChars) }
    } catch (error) {
      return { value: "", error: error instanceof Error ? error.message : "The watched URL could not be reached." }
    }
  }

  private normalizeTarget(kind: WatchKind, target: string | undefined): string {
    if (kind === "interval") return target?.trim() || "interval"
    if (target === undefined || target.trim().length === 0) throw new WatchError("A watch needs a target.")
    if (kind === "file") {
      let canonical: string
      try {
        canonical = realpathSync(target)
      } catch {
        throw new WatchError("The watched file does not exist or cannot be resolved.")
      }
      const stat = statSync(canonical)
      if (!stat.isFile()) throw new WatchError("A file watch must target a regular file.")
      return canonical
    }
    let url: URL
    try {
      url = new URL(target)
    } catch {
      throw new WatchError("The watched URL is not valid.")
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new WatchError("A URL watch must use http or https.")
    if (url.username.length > 0 || url.password.length > 0) throw new WatchError("A URL watch must not embed credentials.")
    return url.toString()
  }

  private read(): WatchFile | undefined {
    const stat = lstatSync(this.file, { throwIfNoEntry: false })
    if (stat === undefined || !stat.isFile() || stat.isSymbolicLink()) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8"))
    } catch {
      return undefined
    }    if (typeof parsed !== "object" || parsed === null || (parsed as { version?: unknown }).version !== 1) return undefined
    const watches = (parsed as { watches?: unknown }).watches
    if (!Array.isArray(watches)) return undefined
    return { version: 1, watches: watches.filter(isWatch) }
  }

  private write(file: WatchFile): void {
    if (lstatSync(this.file, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
      throw new WatchError(`Refusing to write ${this.file} through a symlink.`)
    }
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const temporary = join(dirname(this.file), `.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`)
    try {
      writeFileSync(temporary, JSON.stringify(file, null, 2), { mode: 0o600, flag: "wx" })
      chmodSync(temporary, 0o600)
      renameSync(temporary, this.file)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
}

function isWatch(value: unknown): value is Watch {
  if (typeof value !== "object" || value === null) return false
  const watch = value as Record<string, unknown>
  return (
    typeof watch.id === "string" &&
    (watch.kind === "file" || watch.kind === "url" || watch.kind === "interval") &&
    typeof watch.target === "string" &&
    typeof watch.intervalSeconds === "number" &&
    Number.isFinite(watch.intervalSeconds) &&
    typeof watch.createdAt === "number" &&
    Number.isFinite(watch.createdAt) &&
    typeof watch.enabled === "boolean" &&
    typeof watch.nextCheckAt === "number"
  )
}
