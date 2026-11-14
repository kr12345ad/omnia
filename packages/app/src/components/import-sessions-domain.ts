export interface ImportSession {
  readonly id: string
  readonly sessionId: string
  readonly title: string
  readonly created: number | null
  readonly updated: number | null
  readonly messages: number
}

export type ImportFormat =
  | "opencode-sqlite"
  | "opencode-sqlite-v2"
  | "opencode-json-storage"
  | "opencode-json-session"
  | "codex-rollout"
  | "claude-transcript"
  | "chatgpt-export"

export interface ImportSource {
  readonly id: string
  readonly kind: "opencode" | "codex" | "claude" | "chatgpt"
  readonly format: ImportFormat
  readonly path: string
  readonly bytes: number
  readonly sessions: number
  readonly messages: number
  readonly oldest: number | null
  readonly newest: number | null
  readonly items: ImportSession[]
  readonly notes: string[]
}

export interface ImportScan {
  readonly sources: ImportSource[]
  readonly truncated: boolean
  readonly scanned: number
  readonly skipped: number
  readonly errors: string[]
}

export interface ImportSourceRun {
  readonly kind: ImportSource["kind"]
  readonly path: string
  readonly format: ImportFormat
  readonly sessionIds: string[]
}

export function sessionKey(sourceID: string, sessionID: string): string {
  return `${sourceID}\u0000${sessionID}`
}

export function sourceKeys(source: ImportSource): string[] {
  return source.items.map((item) => sessionKey(source.id, item.id))
}

export function allSessionKeys(scan: ImportScan): string[] {
  return scan.sources.flatMap((source) => sourceKeys(source))
}

export function toggleKeys(selected: ReadonlySet<string>, keys: readonly string[], checked: boolean): Set<string> {
  const next = new Set(selected)
  for (const key of keys) {
    if (checked) next.add(key)
    else next.delete(key)
  }
  return next
}

export function sourceSelectionState(
  source: ImportSource,
  selected: ReadonlySet<string>,
): "none" | "some" | "all" {
  const keys = sourceKeys(source)
  const count = keys.filter((key) => selected.has(key)).length
  if (count === 0) return "none"
  return count === keys.length ? "all" : "some"
}

export function selectedSessionCount(scan: ImportScan, selected: ReadonlySet<string>): number {
  return scan.sources.reduce(
    (sum, source) => sum + source.items.filter((item) => selected.has(sessionKey(source.id, item.id))).length,
    0,
  )
}

// A source with no selected sessions is never sent to the importer, so clicking
// Import cannot auto-import sessions the user left unchecked.
export function selectedRuns(scan: ImportScan, selected: ReadonlySet<string>): ImportSourceRun[] {
  return scan.sources.flatMap((source) => {
    const sessionIds = source.items
      .filter((item) => selected.has(sessionKey(source.id, item.id)))
      .map((item) => item.id)
    if (sessionIds.length === 0) return []
    return [{ kind: source.kind, path: source.path, format: source.format, sessionIds }]
  })
}

export function filterScan(scan: ImportScan, query: string): ImportScan {
  const value = query.trim().toLowerCase()
  if (value.length === 0) return scan
  return {
    ...scan,
    sources: scan.sources.flatMap((source) => {
      const matchesSource =
        source.path.toLowerCase().includes(value) ||
        source.format.toLowerCase().includes(value) ||
        source.kind.toLowerCase().includes(value)
      if (matchesSource) return [source]
      const items = source.items.filter(
        (item) =>
          item.title.toLowerCase().includes(value) ||
          item.sessionId.toLowerCase().includes(value),
      )
      return items.length === 0 ? [] : [{ ...source, items }]
    }),
  }
}
