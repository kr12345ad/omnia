// Append-only JSONL journal for every gate decision. One line per decision,
// mode 0600, rotated by size. The event body is the already-redacted
// AuditEvent from security/audit, plus the decision's lease/origin/mode
// context and an integrity fingerprint so a scrubbed line is detectable.
//
// Default location is ~/.local/share/omnia/journal/events.jsonl. A write
// failure is fail-open by default (the action proceeds and the failure is
// counted); OMNIA_JOURNAL_STRICT=1 turns it into fail-closed by returning
// false from append so the permission gate can deny the action.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { contentFingerprint } from "../security/audit"
import type { AuditEvent } from "../security/types"
import type { GateMode, GateOrigin } from "./gate"

export interface JournalExtras {
  readonly leaseId?: string
  readonly origin: GateOrigin
  readonly mode: GateMode
  readonly sessionId?: string
  readonly computerId?: string
  readonly turnId?: string
}

export interface JournalRecord extends AuditEvent {
  readonly leaseId: string | null
  readonly origin: GateOrigin
  readonly mode: GateMode
  readonly sessionId?: string
  readonly computerId?: string
  readonly turnId?: string
  readonly fingerprint: string
}

export interface JournalWriter {
  append(event: AuditEvent, extras: JournalExtras): boolean
  readonly path: string
  readonly writeFailures: number
}

export function defaultJournalFile(): string {
  return join(homedir(), ".local", "share", "omnia", "journal", "events.jsonl")
}

export function createJournalWriter(options: {
  readonly file?: string
  readonly maxBytes?: number
  readonly keep?: number
  readonly now?: () => number
} = {}): JournalWriter {
  const file = options.file ?? process.env.OMNIA_JOURNAL_FILE ?? defaultJournalFile()
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024
  const keep = Math.max(1, options.keep ?? 5)
  let writeFailures = 0
  const strict = process.env.OMNIA_JOURNAL_STRICT === "1"

  // Rotation happens before the append so every file stays below maxBytes
  // except the newest one. events.jsonl -> events.1.jsonl, .1 -> .2, and the
  // file beyond `keep` is deleted.
  const rotate = () => {
    const size = existsSync(file) ? statSync(file).size : 0
    if (size < maxBytes) return
    for (let index = keep - 1; index >= 1; index -= 1) {
      const from = `${file.replace(/\.jsonl$/, "")}.${index}.jsonl`
      const to = `${file.replace(/\.jsonl$/, "")}.${index + 1}.jsonl`
      if (existsSync(from)) renameSync(from, to)
    }
    renameSync(file, file.replace(/\.jsonl$/, ".1.jsonl"))
    rmSync(`${file.replace(/\.jsonl$/, "")}.${keep + 1}.jsonl`, { force: true })
  }

  return {
    path: file,
    get writeFailures() {
      return writeFailures
    },
    append(event, extras) {
      const record = {
        ...event,
        leaseId: extras.leaseId ?? null,
        origin: extras.origin,
        mode: extras.mode,
        ...(extras.sessionId === undefined ? {} : { sessionId: extras.sessionId }),
        ...(extras.computerId === undefined ? {} : { computerId: extras.computerId }),
        ...(extras.turnId === undefined ? {} : { turnId: extras.turnId }),
      }
      const fingerprint = contentFingerprint(JSON.stringify(record))
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
        rotate()
        appendFileSync(file, `${JSON.stringify({ ...record, fingerprint })}\n`, { mode: 0o600 })
        return true
      } catch {
        writeFailures += 1
        return !strict
      }
    },
  }
}

export function readJournal(file: string): JournalRecord[] {
  if (!existsSync(file)) return []
  const text = readFileSync(file, "utf8")
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .flatMap((line): JournalRecord[] => {
      try {
        const parsed: unknown = JSON.parse(line)
        if (typeof parsed !== "object" || parsed === null) return []
        return [parsed as JournalRecord]
      } catch {
        return []
      }
    })
}
