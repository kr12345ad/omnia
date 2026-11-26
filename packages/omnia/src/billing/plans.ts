// Everything is free. There are no paid plans, no meters that refuse, and no
// Stripe relationship: every capability is allowed for every profile.
//
// The shape of this module is kept so existing importers keep working:
// `Capability`, `PLANS`, `failsClosed`, `planFor`, `planTier`, `isPlanId` and
// `scopesFor` are all still exported with compatible signatures. The legacy
// plan ids ("pro", "business", "enterprise") still resolve, and every one of
// them carries the same unlimited matrix as "free".
import type { OmniaScope } from "../server/permissions.js"

export type PlanId = "free" | "pro" | "business" | "enterprise"

export type Metered = "hard" | "soft"

/**
 * What a `limit` is denominated in.
 *
 * Kept for compatibility with stored snapshots and the entitlement payload
 * shape. Every rule now uses an unlimited soft allowance, so the period no
 * longer gates anything.
 */
export type MeteringPeriod = "day" | "month"

export type Capability =
  | "local_computer"
  | "remote_computer"
  | "input_freeze"
  | "remote_shell"
  | "clipboard"
  | "browser_automation"
  | "credential_vault"
  | "vault_login"
  | "cloud_vision"
  | "scheduled_runs"
  | "live_view"
  | "api_access"
  | "webhooks"
  | "subagents"
  | "audit_export"
  | "rbac"
  | "sso"
  | "self_hosted"
  | "custom_specialists"
  | "chat_channels"

export interface CapabilityRule {
  /** Always "soft" now: nothing is ever refused once its limit is spent. */
  readonly metering: Metered
  /** Always Infinity: fair use with no ceiling. */
  readonly limit: number
  readonly period: MeteringPeriod
  /** No plan bounds a session any more; always absent. */
  readonly sessionMinutes?: number
}

export interface Plan {
  readonly id: PlanId
  readonly monthlyUsd: number
  readonly computers: number
  readonly capabilities: Readonly<Record<Capability, CapabilityRule>>
}

const UNLIMITED: CapabilityRule = { metering: "soft", limit: Number.POSITIVE_INFINITY, period: "month" }

/** The one matrix every plan shares: everything allowed, nothing capped. */
const FREE_MATRIX: Readonly<Record<Capability, CapabilityRule>> = {
  local_computer: UNLIMITED,
  remote_computer: UNLIMITED,
  input_freeze: UNLIMITED,
  remote_shell: UNLIMITED,
  clipboard: UNLIMITED,
  browser_automation: UNLIMITED,
  credential_vault: UNLIMITED,
  vault_login: UNLIMITED,
  cloud_vision: UNLIMITED,
  scheduled_runs: UNLIMITED,
  live_view: UNLIMITED,
  api_access: UNLIMITED,
  webhooks: UNLIMITED,
  subagents: UNLIMITED,
  audit_export: UNLIMITED,
  rbac: UNLIMITED,
  sso: UNLIMITED,
  self_hosted: UNLIMITED,
  custom_specialists: UNLIMITED,
  chat_channels: UNLIMITED,
}

function freePlan(id: PlanId): Plan {
  return { id, monthlyUsd: 0, computers: Number.POSITIVE_INFINITY, capabilities: FREE_MATRIX }
}

/**
 * Every tier resolves to the same free and unlimited plan. The legacy ids are
 * kept so stored subscriptions, remembered plans and other packages' imports
 * keep resolving instead of falling back or failing.
 */
export const PLANS: Readonly<Record<PlanId, Plan>> = {
  free: freePlan("free"),
  pro: freePlan("pro"),
  business: freePlan("business"),
  enterprise: freePlan("enterprise"),
}

/**
 * No tier is more generous than another any more; every plan ranks the same.
 * Kept so resolution order stays deterministic.
 */
const PLAN_TIER: Readonly<Record<PlanId, number>> = { free: 0, pro: 0, business: 0, enterprise: 0 }

export function planTier(plan: Plan): number {
  return PLAN_TIER[plan.id]
}

/** Own-property check, so an inherited name like "constructor" is not a plan. */
export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && Object.hasOwn(PLAN_TIER, value)
}

export function planFor(value: unknown): Plan {
  return isPlanId(value) ? PLANS[value] : PLANS.free
}

/**
 * Nothing fails closed any more. Every capability is allowed even when the
 * billing store cannot be read, because there is nothing to protect.
 */
export function failsClosed(_capability: Capability, _plan: PlanId = "free"): boolean {
  return false
}

/** Scopes a capability implies, so enforcement can reuse the permission model. */
export function scopesFor(capability: Capability): readonly OmniaScope[] {
  switch (capability) {
    case "credential_vault":
    case "vault_login":
      return ["SECRETS"]
    case "remote_shell":
      return ["FILES_WRITE"]
    case "clipboard":
      return ["FILES_READ"]
    default:
      return []
  }
}
