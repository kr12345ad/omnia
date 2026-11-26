import type { Accessor } from "solid-js"
import type { PaywallDecision, PaywallOffer } from "@opencode-ai/ui/paywall"

// The renderer's one view of what the signed-in account may do.
//
// Every feature is entitled: there is no billing gate in the UI. The snapshot
// below keeps the shape existing surfaces program against, but every answer is
// "granted" and there is nothing to offer, check out, or manage. Enforcement,
// if any, is the server's job.

/** What the account may do: everything. */
export interface EntitlementCapability {
  readonly allowed: boolean
  readonly code: PaywallDecision["code"] | "unknown"
  readonly used: number
  readonly limit: number | undefined
  readonly metering?: "hard" | "soft"
  readonly period?: "day" | "month"
  readonly resetsAt?: number
  readonly sessionMinutes?: number
}

/** What the account is: unknown, and entitled regardless. */
export interface Entitlement {
  readonly billingConfigured: boolean
  readonly plan: string | undefined
  readonly monthlyUsd: number
  readonly computers: number | undefined
  readonly computersUsed?: number
  readonly profile?: { readonly login: string; readonly avatarUrl?: string }
  readonly offers?: readonly { readonly id: "pro" | "business"; readonly monthlyUsd: number; readonly computers?: number }[]
  readonly capabilities: Readonly<Record<string, EntitlementCapability>>
}

export interface EntitlementSnapshot {
  /** What the account can be charged for: unread, because there is nothing to charge. */
  readonly account: Accessor<Entitlement | undefined>
  /** Refreshes the shared account snapshot. */
  readonly reload: () => Promise<void>
  /** Existing-copy reason when billing cannot be offered. */
  readonly accountNotice: Accessor<"unconfigured" | "unreachable" | undefined>
  /** What to offer next to a refusal: nothing is offered. */
  readonly offer: Accessor<PaywallOffer | undefined>
  /** Reads the metered decision for one capability: always granted. */
  readonly check: (capability: string) => Promise<PaywallDecision | undefined>
  /** The last answer for one capability: always granted. */
  readonly decision: (capability: string) => PaywallDecision | undefined
  /** Whether the user closed this capability's notice. */
  readonly dismissed: (capability: string) => boolean
  /** Closes a capability's notice for the rest of the window. */
  readonly dismiss: (capability: string) => void
}

const GRANTED: PaywallDecision = { code: "granted" }

export function useEntitlement(): EntitlementSnapshot {
  return {
    account: () => undefined,
    reload: () => Promise.resolve(),
    accountNotice: () => undefined,
    offer: () => undefined,
    check: () => Promise.resolve(GRANTED),
    decision: () => GRANTED,
    dismissed: () => false,
    dismiss: () => undefined,
  }
}

/** The decision for one capability: always granted. */
export function useEntitlementDecision(_capability: string): Accessor<PaywallDecision | undefined> {
  return () => GRANTED
}

/**
 * Starts checkout for the plan a menu names.
 *
 * Removed: there is nothing to buy. Kept as a no-op so existing call sites
 * keep typechecking while they are migrated away.
 */
export function checkoutPlan(
  _platform: unknown,
  _language: unknown,
  _plan: "pro" | "business",
): Promise<boolean> {
  return Promise.resolve(false)
}

/**
 * Opens the billing portal for the current subscriber.
 *
 * Removed: there is nothing to manage. Kept as a no-op so existing call
 * sites keep typechecking while they are migrated away.
 */
export function openBillingPortal(_platform: unknown, _language: unknown): Promise<boolean> {
  return Promise.resolve(false)
}
