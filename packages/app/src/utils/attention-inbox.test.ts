import { describe, expect, test } from "bun:test"
import type { Notification } from "@/context/notification"
import {
  attentionGate,
  filterInbox,
  groupInbox,
  inboxCounts,
  sortInbox,
  withoutInternalSessions,
} from "./attention-inbox"
import { isInternalSessionTree, sessionVisibility, type InternalSessionNode } from "./internal-session"

const base = {
  directory: "/work/app",
  session: "ses_1",
  title: "Fix login",
  time: 1_000,
  viewed: false,
}

const permission = (patch: Partial<Notification> = {}): Notification =>
  ({
    ...base,
    type: "permission",
    requestID: "per_1",
    detail: "bash",
    patterns: ["git status"],
    ...patch,
  }) as Notification

const question = (patch: Partial<Notification> = {}): Notification =>
  ({
    ...base,
    type: "question",
    requestID: "que_1",
    detail: "Which branch?",
    options: ["main", "release"],
    questionCount: 1,
    ...patch,
  }) as Notification

const notice = (patch: Partial<Notification> = {}): Notification =>
  ({
    ...base,
    type: "turn-complete",
    time: 2_000,
    ...patch,
  }) as Notification

const error = (patch: Partial<Notification> = {}): Notification =>
  ({
    ...base,
    type: "error",
    time: 3_000,
    error: { name: "APIError", data: { message: "Rate limited", isRetryable: false } },
    ...patch,
  }) as Notification

const lookup = (sessions: InternalSessionNode[]) => {
  const map = new Map(sessions.map((item) => [item.id, item]))
  return (id: string) => map.get(id)
}

describe("attentionGate", () => {
  test("waits for an unknown session and drops an internal one", () => {
    expect(attentionGate("visible")).toBe("show")
    expect(attentionGate("unknown")).toBe("wait")
    expect(attentionGate("internal")).toBe("drop")
  })

  test("a permission that arrives before the session loads never becomes a row", () => {
    const sessions = new Map<string, InternalSessionNode>()
    const visibility = () => sessionVisibility("ses_refine", lookup([...sessions.values()]))
    let rows: Notification[] = []
    const pending = [{ sessionID: "ses_refine" }]

    // permission.asked arrives first: no metadata, so nothing is appended.
    expect(visibility()).toBe("unknown")
    expect(attentionGate(visibility())).toBe("wait")
    expect(rows).toHaveLength(0)

    // session.updated then reveals the internal refinement marker.
    sessions.set("ses_refine", { id: "ses_refine", metadata: { omnia: { recipeRefine: true } } })
    expect(attentionGate(visibility())).toBe("drop")
    rows = withoutInternalSessions(rows, (id) =>
      id ? isInternalSessionTree(id, lookup([...sessions.values()])) : false,
    )
    expect(rows).toHaveLength(0)
    expect(pending.filter((entry) => attentionGate(visibility()) !== "drop")).toHaveLength(0)
  })

  test("a row appended before metadata arrives is removed when the session turns internal", () => {
    const sessions = new Map<string, InternalSessionNode>([
      ["ses_refine", { id: "ses_refine", metadata: { omnia: { recipeRefine: true } } }],
      ["ses_child", { id: "ses_child", parentID: "ses_refine" }],
    ])
    const rows = [
      permission({ session: "ses_refine", requestID: "per_1" }),
      permission({ session: "ses_child", requestID: "per_2" }),
      permission({ session: "ses_visible", requestID: "per_3" }),
    ]
    const visible = withoutInternalSessions(rows, (id) =>
      id ? isInternalSessionTree(id, lookup([...sessions.values()])) : false,
    )
    expect(visible.map((item) => item.session)).toEqual(["ses_visible"])
  })
})

describe("sortInbox", () => {
  test("blocking requests lead oldest first, notices follow newest first", () => {
    const items = [
      notice({ time: 5_000 }),
      permission({ time: 3_000, requestID: "per_new" }),
      error({ time: 4_000 }),
      question({ time: 1_000, requestID: "que_old" }),
    ]
    expect(sortInbox(items).map((item) => item.time)).toEqual([1_000, 3_000, 5_000, 4_000])
  })
})

describe("filterInbox", () => {
  const items = [
    permission({ requestID: "per_1", title: "Fix login", detail: "bash", patterns: ["git status"] }),
    question({ requestID: "que_1", session: "ses_2", title: "Plan release", detail: "Which branch?" }),
    error({
      session: "ses_2",
      title: "Plan release",
      error: { name: "APIError", data: { message: "Rate limited", isRetryable: false } },
    }),
    notice({ session: "ses_2", title: "Plan release", time: 4_000 }),
  ]

  test("filters by kind and counts each kind", () => {
    expect(inboxCounts(items)).toEqual({ all: 4, permission: 1, question: 1, error: 1, completed: 1 })
    expect(filterInbox(items, { filter: "question", query: "" }).map((item) => item.type)).toEqual(["question"])
    expect(filterInbox(items, { filter: "completed", query: "" }).map((item) => item.type)).toEqual(["turn-complete"])
  })

  test("searches titles, details, patterns, and error messages", () => {
    expect(filterInbox(items, { filter: "all", query: "login" })).toHaveLength(1)
    expect(filterInbox(items, { filter: "all", query: "git status" })).toHaveLength(1)
    expect(filterInbox(items, { filter: "all", query: "rate limited" })).toHaveLength(1)
    expect(filterInbox(items, { filter: "all", query: "branch" })).toHaveLength(1)
  })

  test("scopes by project and session", () => {
    expect(filterInbox(items, { filter: "all", query: "", session: "ses_2" })).toHaveLength(3)
    expect(filterInbox(items, { filter: "all", query: "", directory: "/work/app", session: "ses_1" })).toHaveLength(1)
  })
})

describe("groupInbox", () => {
  test("groups by project, then session, preserving inbox order", () => {
    const groups = groupInbox([
      permission({ directory: "/work/app", session: "ses_1" }),
      question({ directory: "/work/app", session: "ses_2" }),
      notice({ directory: "/work/other", session: "ses_3", title: "Ship it" }),
    ])
    expect(groups.map((group) => group.name)).toEqual(["app", "other"])
    expect(groups[0].sessions.map((session) => session.sessionID)).toEqual(["ses_1", "ses_2"])
    expect(groups[1].sessions[0].title).toBe("Ship it")
  })
})
