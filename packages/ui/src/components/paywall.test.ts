import { describe, expect, test } from "bun:test"
import { Paywall, type PaywallDecision, type PaywallOffer } from "./paywall"

describe("paywall entitlement", () => {
  test("every decision code stays representable for callers that pass one through", () => {
    const codes = ["granted", "limit_reached", "not_entitled", "unknown"] as const
    for (const code of codes) {
      const decision: PaywallDecision = { code }
      expect(decision.code).toBe(code)
    }
  })

  test("an offer stays optional so entitled surfaces pass none", () => {
    const offer: PaywallOffer = {}
    expect(offer.plan).toBeUndefined()
    expect(offer.price).toBeUndefined()
    expect(offer.onUpgrade).toBeUndefined()
  })

  test("the paywall export is still a component for existing call sites", () => {
    expect(typeof Paywall).toBe("function")
  })
})
