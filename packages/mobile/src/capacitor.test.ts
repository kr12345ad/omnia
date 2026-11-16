import { describe, expect, test } from "bun:test"
import { ensureLocalNetwork } from "./capacitor"

describe("ensureLocalNetwork", () => {
  test("is a no-op on web", async () => {
    expect(await ensureLocalNetwork()).toBe(true)
  })
})
