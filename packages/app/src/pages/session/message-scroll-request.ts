/**
 * A single destination for "scroll to this message" actions that originate
 * outside the timeline (jump-to-message, Find Anything).
 *
 * Those surfaces used to call `scrollIntoView({ behavior: "smooth" })` and then
 * navigate to the message hash. The hash effect owns the same viewport and
 * starts a second scroll, so the two writers raced and the viewport could stop
 * short or snap back. Routing the action through the mounted session instead
 * keeps one owner for the write.
 */
export type MessageScrollHandler = (sessionID: string, messageID: string) => boolean

const handlers = new Set<MessageScrollHandler>()

export function registerMessageScroll(handler: MessageScrollHandler) {
  handlers.add(handler)
  return () => {
    handlers.delete(handler)
  }
}

/**
 * Returns true when a mounted session handled the request (including updating
 * the URL hash). A false result means the caller should fall back to normal
 * hash navigation, which also covers sessions that are not mounted yet.
 */
export function requestMessageScroll(sessionID: string, messageID: string) {
  for (const handler of handlers) {
    if (handler(sessionID, messageID)) return true
  }
  return false
}
