import { describe, expect, test } from "bun:test"
import {
  allSessionKeys,
  filterScan,
  selectedRuns,
  selectedSessionCount,
  sessionKey,
  sourceSelectionState,
  toggleKeys,
  type ImportScan,
} from "./import-sessions-domain"

const scan: ImportScan = {
  truncated: false,
  scanned: 12,
  skipped: 0,
  errors: [],
  sources: [
    {
      id: "src_one",
      kind: "opencode",
      format: "opencode-sqlite",
      path: "/home/me/.local/share/opencode/opencode.db",
      bytes: 10,
      sessions: 2,
      messages: 7,
      oldest: 1,
      newest: 2,
      notes: [],
      items: [
        {
          id: "ses_one",
          sessionId: "ses_one",
          title: "Fix the login bug",
          created: 1,
          updated: 2,
          messages: 5,
        },
        {
          id: "ses_two",
          sessionId: "ses_two",
          title: "Plan the trip",
          created: 3,
          updated: 4,
          messages: 2,
        },
      ],
    },
    {
      id: "src_two",
      kind: "claude",
      format: "claude-transcript",
      path: "/home/me/.claude/projects/app/session.jsonl",
      bytes: 20,
      sessions: 1,
      messages: 2,
      oldest: 5,
      newest: 6,
      notes: [],
      items: [
        {
          id: "claude-1",
          sessionId: "claude-1",
          title: "Refactor auth",
          created: 5,
          updated: 6,
          messages: 2,
        },
      ],
    },
  ],
}

describe("import session picker helpers", () => {
  test("selects and clears complete source groups", () => {
    const all = new Set(allSessionKeys(scan))
    expect(all.size).toBe(3)
    expect(sourceSelectionState(scan.sources[0], all)).toBe("all")
    expect(sourceSelectionState(scan.sources[1], new Set())).toBe("none")
    const partial = toggleKeys(all, [sessionKey("src_two", "claude-1")], false)
    expect(sourceSelectionState(scan.sources[1], partial)).toBe("none")
    expect(sourceSelectionState(scan.sources[0], partial)).toBe("all")
  })

  test("filters sessions by title, id and source path without changing selection", () => {
    const byTitle = filterScan(scan, "trip")
    expect(byTitle.sources).toHaveLength(1)
    expect(byTitle.sources[0].items.map((item) => item.id)).toEqual(["ses_two"])
    const byID = filterScan(scan, "claude-1")
    expect(byID.sources[0].id).toBe("src_two")
    const byPath = filterScan(scan, ".claude")
    expect(byPath.sources[0].id).toBe("src_two")
  })

  test("returns one run per source with only checked session ids", () => {
    const selected = new Set([sessionKey("src_one", "ses_two"), sessionKey("src_two", "claude-1")])
    expect(selectedSessionCount(scan, selected)).toBe(2)
    expect(selectedRuns(scan, selected)).toEqual([
      {
        kind: "opencode",
        path: "/home/me/.local/share/opencode/opencode.db",
        format: "opencode-sqlite",
        sessionIds: ["ses_two"],
      },
      {
        kind: "claude",
        path: "/home/me/.claude/projects/app/session.jsonl",
        format: "claude-transcript",
        sessionIds: ["claude-1"],
      },
    ])
  })

  test("an unselected source is never sent to the importer", () => {
    const selected = new Set([sessionKey("src_two", "claude-1")])
    expect(selectedRuns(scan, selected).map((run) => run.path)).toEqual(["/home/me/.claude/projects/app/session.jsonl"])
  })
})
