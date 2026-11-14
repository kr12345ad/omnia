import { describe, expect, test } from "bun:test"
import { approvalTokenFromLocation } from "./approve-route"

describe("approval page location", () => {
  test("reads a token from the mobile approval path", () => {
    expect(approvalTokenFromLocation({ pathname: "/approve/abc.def", search: "" })).toBe("abc.def")
    expect(approvalTokenFromLocation({ pathname: "/approvals/abc.def/", search: "" })).toBe("abc.def")
  })

  test("reads a token from the query string", () => {
    expect(approvalTokenFromLocation({ pathname: "/", search: "?token=abc.def" })).toBe("abc.def")
  })

  test("ignores unrelated paths and malformed escapes", () => {
    expect(approvalTokenFromLocation({ pathname: "/settings", search: "" })).toBeUndefined()
    expect(approvalTokenFromLocation({ pathname: "/approve/%E0%A4%A", search: "" })).toBeUndefined()
    expect(approvalTokenFromLocation({ pathname: "/approve/", search: "" })).toBeUndefined()
  })
})
