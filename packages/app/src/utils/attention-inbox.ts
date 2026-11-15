import type { Notification } from "@/context/notification"
import type { SessionVisibility } from "@/utils/internal-session"

export type InboxFilter = "all" | "permission" | "question" | "error" | "completed"

export type InboxSessionGroup = {
  sessionID: string
  title: string
  directory?: string
  items: Notification[]
}

export type InboxProjectGroup = {
  directory?: string
  name: string
  items: Notification[]
  sessions: InboxSessionGroup[]
}

export type InboxFilterOptions = {
  filter: InboxFilter
  query: string
  directory?: string
  session?: string
}

export function isBlocking(notification: Notification) {
  return notification.type === "permission" || notification.type === "question"
}

export function inboxKind(notification: Notification): Exclude<InboxFilter, "all"> {
  if (notification.type === "turn-complete") return "completed"
  return notification.type
}

export function attentionGate(visibility: SessionVisibility) {
  if (visibility === "internal") return "drop" as const
  if (visibility === "visible") return "show" as const
  return "wait" as const
}

/**
 * Actionable requests lead, oldest first: the request that has waited longest
 * is the one most likely to be blocking someone, and FIFO prevents starvation.
 * Notices follow newest first, because a fresh completion or error is the one
 * the user still has context for. Blocking rows stay visible until the server
 * resolves them, even after they have been viewed.
 */
export function sortInbox(items: Notification[]) {
  return [...items].sort((left, right) => {
    const leftBlocking = isBlocking(left)
    const rightBlocking = isBlocking(right)
    if (leftBlocking !== rightBlocking) return leftBlocking ? -1 : 1
    if (leftBlocking) return left.time - right.time
    return right.time - left.time
  })
}

export function inboxCounts(items: Notification[]): Record<InboxFilter, number> {
  const counts: Record<InboxFilter, number> = {
    all: items.length,
    permission: 0,
    question: 0,
    error: 0,
    completed: 0,
  }
  items.forEach((item) => {
    counts[inboxKind(item)] += 1
  })
  return counts
}

export function inboxSearchText(item: Notification) {
  const parts = [item.title ?? "", item.session ?? "", item.directory ?? ""]
  if (item.type === "permission" || item.type === "question") {
    parts.push(item.detail)
    if (item.patterns?.length) parts.push(...item.patterns)
    if (item.options?.length) parts.push(...item.options)
  }
  if (item.type === "error") {
    const error = item.error
    if (typeof error === "string") parts.push(error)
    if (error && typeof error === "object") {
      const data = error.data as { message?: unknown } | undefined
      if (typeof data?.message === "string") parts.push(data.message)
      if ("name" in error && typeof error.name === "string") parts.push(error.name)
    }
  }
  return parts.join("\n").toLowerCase()
}

export function filterInbox(items: Notification[], options: InboxFilterOptions) {
  const needle = options.query.trim().toLowerCase()
  return items.filter((item) => {
    if (options.filter !== "all" && inboxKind(item) !== options.filter) return false
    if (options.directory && item.directory !== options.directory) return false
    if (options.session && item.session !== options.session) return false
    if (!needle) return true
    return inboxSearchText(item).includes(needle)
  })
}

export function groupInbox(items: Notification[]): InboxProjectGroup[] {
  // The input is already sorted, so first encounter is each group's most
  // urgent item. Groups and sessions therefore keep the same priority order as
  // the flat inbox even though rows are grouped for reading.
  const projects = new Map<string, InboxProjectGroup>()
  for (const item of items) {
    const key = item.directory ?? ""
    let project = projects.get(key)
    if (!project) {
      project = {
        directory: item.directory,
        name: projectName(item.directory),
        items: [],
        sessions: [],
      }
      projects.set(key, project)
    }
    project.items.push(item)

    const sessionID = item.session ?? "global"
    let session = project.sessions.find((entry) => entry.sessionID === sessionID)
    if (!session) {
      session = {
        sessionID,
        title: item.title ?? sessionID,
        directory: item.directory,
        items: [],
      }
      project.sessions.push(session)
    }
    session.items.push(item)
  }
  return [...projects.values()]
}

export function withoutInternalSessions(items: Notification[], isInternal: (sessionID: string | undefined) => boolean) {
  return items.filter((item) => !item.session || !isInternal(item.session))
}

export function projectName(directory: string | undefined) {
  if (!directory) return "—"
  return directory.split(/[\\/]/).filter(Boolean).pop() ?? directory
}

export function inboxKey(item: Notification) {
  if (item.type === "permission" || item.type === "question") return `${item.type}:${item.requestID}`
  return `${item.type}:${item.session ?? "global"}:${item.time}`
}
