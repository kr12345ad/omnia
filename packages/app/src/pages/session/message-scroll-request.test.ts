import { expect, test } from "bun:test"
import { registerMessageScroll, requestMessageScroll } from "./message-scroll-request"

test("routes a request to the mounted session and reports when it was handled", () => {
  const seen: string[] = []
  const unregister = registerMessageScroll((sessionID, messageID) => {
    seen.push(`${sessionID}:${messageID}`)
    return sessionID === "ses_a"
  })

  expect(requestMessageScroll("ses_b", "msg_1")).toBe(false)
  expect(requestMessageScroll("ses_a", "msg_1")).toBe(true)
  expect(seen).toEqual(["ses_b:msg_1", "ses_a:msg_1"])

  unregister()
  expect(requestMessageScroll("ses_a", "msg_1")).toBe(false)
})
