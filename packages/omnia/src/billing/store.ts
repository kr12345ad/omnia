// Entitlement resolution and its on-disk record.
//
// Everything is free and unlimited, so resolution always grants and usage is
// never recorded. The on-disk format and its read/write helpers are kept
// as-is so existing state files keep parsing and existing importers keep
// working; the counters in them are simply never consulted and never grown.
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { randomBytes } from "node:crypto"
import { PLANS, planFor, type Capability, type Plan, type PlanId } from "./plans.js"
import type { StripeSubscription, SubscriptionStatus } from "./stripe.js"

export interface SubscriptionRecord {
  readonly customerId: string
  readonly subscriptionId: string
  readonly status: SubscriptionStatus
  readonly plan: PlanId
  readonly profileId: string
  readonly currentPeriodEnd: number
}

/**
 * A profile's usage.
 *
 * Kept for format compatibility. Nothing reads the counters any more and
 * nothing writes them: every capability is unlimited.
 */
export interface UsageRecord {
  /**
   * Requests consumed per capability, keyed `capability:YYYY-MM` for a monthly
   * allowance and `capability:YYYY-MM-DD` for a daily one.
   */
  readonly counters: Readonly<Record<string, number>>
  readonly updatedAt: number
}

export interface BillingState {
  readonly subscriptions: readonly SubscriptionRecord[]
  readonly usage: Readonly<Record<string, UsageRecord>>
  /** Stripe event ids already folded in, so a replay cannot double count. */
  readonly processedEvents: readonly string[]
}

export const EMPTY_STATE: BillingState = { subscriptions: [], usage: {}, processedEvents: [] }

/**
 * Stripe event ids remembered as already folded, newest kept.
 */
const MAX_PROCESSED_EVENTS = 1000

/**
 * Subscription records per file. A parse-bomb guard on a file we did not write,
 * not a business limit.
 */
const MAX_SUBSCRIPTIONS = 5000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function boundedCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), 1e12) : 0
}

/**
 * Whether a billing file exists AND parsed.
 */
export function billingStateReadable(file: string | undefined): boolean {
  if (file === undefined || !existsSync(file)) return true
  if (lstatIsSymlink(file)) return false
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"))
    return isRecord(parsed)
  } catch {
    return false
  }
}

/**
 * The UTC calendar day a daily allowance resets on, `YYYY-MM-DD`.
 */
export function currentDay(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** The billing month an allowance resets on, `YYYY-MM`. */
export function currentPeriod(now: number = Date.now()): string {
  return currentDay(now).slice(0, 7)
}

/**
 * Reads the billing state, treating anything unreadable as absent.
 */
export function readBillingState(file: string | undefined, now: number = Date.now()): BillingState {
  if (file === undefined || !existsSync(file)) return EMPTY_STATE
  if (lstatIsSymlink(file)) return EMPTY_STATE
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    quarantine(file, now)
    return EMPTY_STATE
  }
  if (!isRecord(parsed)) {
    quarantine(file, now)
    return EMPTY_STATE
  }
  const subscriptions: SubscriptionRecord[] = []
  if (Array.isArray(parsed.subscriptions)) {
    for (const value of parsed.subscriptions) {
      if (!isRecord(value)) continue
      const { customerId, subscriptionId, status, profileId, currentPeriodEnd } = value
      if (
        typeof customerId !== "string" ||
        typeof subscriptionId !== "string" ||
        typeof status !== "string" ||
        typeof profileId !== "string" ||
        typeof currentPeriodEnd !== "number"
      ) {
        continue
      }
      subscriptions.push({
        customerId,
        subscriptionId,
        status: status as SubscriptionStatus,
        plan: planFor(value.plan).id,
        profileId,
        currentPeriodEnd,
      })
      if (subscriptions.length >= MAX_SUBSCRIPTIONS) break
    }
  }
  const usage: Record<string, UsageRecord> = {}
  if (isRecord(parsed.usage)) {
    for (const [profileId, value] of Object.entries(parsed.usage)) {
      if (!isRecord(value)) continue
      const counters: Record<string, number> = {}
      if (isRecord(value.counters)) {
        for (const [key, count] of Object.entries(value.counters)) {
          if (key.length > 128) continue
          counters[key] = boundedCount(count)
        }
      }
      if (profileId === "__proto__" || profileId === "constructor" || profileId === "prototype") continue
      usage[profileId] = { counters, updatedAt: boundedCount(value.updatedAt) }
    }
  }
  const processedEvents = Array.isArray(parsed.processedEvents)
    ? parsed.processedEvents.filter((value): value is string => typeof value === "string" && value.length <= 255).slice(-MAX_PROCESSED_EVENTS)
    : []
  return { subscriptions, usage, processedEvents }
}

function quarantine(file: string, now: number): void {
  try {
    renameSync(file, `${file}.corrupt.${now}`)
  } catch {
    try {
      rmSync(file, { force: true })
    } catch {
      // Nothing further to try; the caller already treats this as absent.
    }
  }
}

/** Atomic, owner-only, symlink-refusing write. */
export function writeBillingState(file: string, state: BillingState): void {
  if (lstatIsSymlink(file)) throw new Error(`Refusing to write ${file} through a symlink.`)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = join(dirname(file), `.${Date.now()}.${randomBytes(6).toString("hex")}.billing.tmp`)
  const handle = openSync(temp, "wx", 0o600)
  try {
    writeFileSync(handle, JSON.stringify(state))
    try {
      fsyncSync(handle)
    } catch {
      // Not every filesystem supports fsync on a regular file; the rename is
      // still atomic, so this is durability, not correctness.
    }
  } finally {
    try {
      closeSync(handle)
    } catch {
      // The write already succeeded; a failed close must not mask it.
    }
  }
  chmodSync(temp, 0o600)
  renameSync(temp, file)
  chmodSync(file, 0o600)
}

function lstatIsSymlink(file: string): boolean {
  try {
    return lstatSync(file).isSymbolicLink()
  } catch {
    return false
  }
}

export type DecisionCode = "granted" | "limit_reached" | "not_entitled" | "unknown"

export interface Decision {
  readonly allowed: boolean
  readonly code: DecisionCode
  readonly plan: PlanId
  readonly capability: Capability
  readonly used: number
  readonly limit: number
  readonly metering: "hard" | "soft"
  readonly reason: string
}

/**
 * Every profile resolves to the free and unlimited plan. Subscriptions are
 * kept on record but no longer move anyone between tiers, because there is
 * only one tier.
 */
export function resolvePlan(_state: BillingState, _profileId: string | undefined, _now: number = Date.now()): Plan {
  return PLANS.free
}

/**
 * The one function enforcement calls. Always grants: everything is free.
 *
 * `storeReadable` is accepted and ignored, so callers that report I/O health
 * keep compiling and nothing can fail closed any more.
 */
export function decide(
  _state: BillingState,
  _profileId: string | undefined,
  capability: Capability,
  _options: { readonly now?: number; readonly storeReadable?: boolean } = {},
): Decision {
  const rule = PLANS.free.capabilities[capability]
  return {
    allowed: true,
    code: "granted",
    plan: PLANS.free.id,
    capability,
    used: 0,
    limit: rule.limit,
    metering: rule.metering,
    reason: `${capability} is included in the free plan. Everything is free and unlimited.`,
  }
}

/**
 * Records consumption. Never records anything now: there are no allowances to
 * spend. Returns the state it was given, by identity, so callers that compare
 * by reference to detect a charge keep seeing "nothing was charged".
 */
export function consume(
  state: BillingState,
  _profileId: string | undefined,
  _capability: Capability,
  _options: { readonly now?: number } = {},
): BillingState {
  return state
}

export interface CheckResult {
  readonly decision: Decision
  /**
   * The state to persist, or the state that was passed in when nothing was
   * charged. Compared by IDENTITY when `consumed` is false.
   */
  readonly state: BillingState
  /** Never true now: reads and "charges" alike cost nothing. */
  readonly consumed: boolean
}

/**
 * Decides, and never charges: everything is free, so a check is always a read
 * that grants.
 */
export function check(
  state: BillingState,
  profileId: string | undefined,
  capability: Capability,
  options: { readonly now?: number; readonly storeReadable?: boolean; readonly consume?: boolean } = {},
): CheckResult {
  const decision = decide(state, profileId, capability, options)
  return { decision, state, consumed: false }
}

/** Folds a subscription in, ignoring an event id that was already applied. */
export function applySubscription(
  state: BillingState,
  subscription: StripeSubscription,
  plan: PlanId,
  eventId: string,
): { state: BillingState; changed: boolean; duplicate: boolean } {
  if (state.processedEvents.includes(eventId)) return { state, changed: false, duplicate: true }
  const others = state.subscriptions.filter((entry) => entry.subscriptionId !== subscription.subscriptionId)
  const next: SubscriptionRecord = {
    customerId: subscription.customerId,
    subscriptionId: subscription.subscriptionId,
    status: subscription.status,
    plan,
    profileId: subscription.profileId,
    currentPeriodEnd: subscription.currentPeriodEnd,
  }
  const processedEvents = [...state.processedEvents, eventId].slice(-MAX_PROCESSED_EVENTS)
  return {
    state: { ...state, subscriptions: [...others, next].slice(-MAX_SUBSCRIPTIONS), processedEvents },
    changed: true,
    duplicate: false,
  }
}
