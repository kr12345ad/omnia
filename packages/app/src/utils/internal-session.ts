import { isInternalSessionMetadata } from "@opencode-ai/core/session/visibility"

export type InternalSessionNode = {
  id: string
  parentID?: string
  metadata?: unknown
}

export type SessionVisibility = "visible" | "internal" | "unknown"

/**
 * Resolves whether a session belongs to the user's visible session tree.
 *
 * The walk covers the whole parent chain because Omnia creates internal root
 * sessions (recipe refinement) that can spawn ordinary-looking children. A
 * descendant is never visible when an ancestor is internal.
 *
 * `unknown` means a node in the chain has not loaded yet. Callers must not
 * surface user-facing attention for an unknown session: the missing node may be
 * an internal refinement session whose metadata simply arrived late.
 */
export function sessionVisibility(
  sessionID: string | undefined,
  session: (id: string) => InternalSessionNode | undefined,
): SessionVisibility {
  if (!sessionID) return "visible"
  const seen = new Set<string>()
  let id: string | undefined = sessionID
  while (id) {
    if (seen.has(id)) return "unknown"
    seen.add(id)
    const info = session(id)
    if (!info) return "unknown"
    if (isInternalSessionMetadata(info.metadata)) return "internal"
    id = info.parentID
  }
  return "visible"
}

export function isInternalSessionTree(
  sessionID: string | undefined,
  session: (id: string) => InternalSessionNode | undefined,
) {
  return sessionVisibility(sessionID, session) === "internal"
}

/**
 * IDs that must stay out of root lists: internal sessions plus every descendant
 * reachable from the supplied snapshot. A snapshot is enough here because a
 * root list only contains roots; the descendant walk keeps the same rule when a
 * caller hands in a wider list (tabs, inbox rows, request trees).
 */
export function internalSessionIDs(sessions: Iterable<InternalSessionNode>): Set<string> {
  const children = new Map<string, string[]>()
  const hidden = new Set<string>()
  for (const session of sessions) {
    if (isInternalSessionMetadata(session.metadata)) hidden.add(session.id)
    if (!session.parentID) continue
    const list = children.get(session.parentID)
    if (list) list.push(session.id)
    if (!list) children.set(session.parentID, [session.id])
  }
  const queue = [...hidden]
  for (const id of queue) {
    for (const child of children.get(id) ?? []) {
      if (hidden.has(child)) continue
      hidden.add(child)
      queue.push(child)
    }
  }
  return hidden
}
