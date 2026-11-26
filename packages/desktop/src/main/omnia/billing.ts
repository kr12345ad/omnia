// The desktop side of billing entitlement reads.
//
// Entitlements are the bundled server's answer, never a local guess. The plan
// id comes from GET /v1/billing/entitlement, the one call that can answer it.
// There is no renderer bridge here: the billing UI was removed, so checkout,
// portal, and upgrade helpers have no caller and stay out of the bundle.

import { isPlanId, type PlanId } from "@opencode-ai/omnia/billing/plans"
import type { DecisionCode } from "@opencode-ai/omnia/billing/store"
import { controlPlaneAuth, controlPlaneRequest } from "./control-plane"
import { readSessionProfileId } from "./auth-session"

export interface BillingCapabilityState {
  readonly allowed: boolean
  readonly code: DecisionCode
  readonly used: number
  /**
   * null is unlimited, not zero.
   *
   * A plan's fair-use allowances are `Infinity`, which JSON cannot express, so
   * the server sends null for them. Reading that null as 0 reported "nothing
   * left" for the one case that has no ceiling at all, which is how an
   * unlimited allowance ends up displayed as a spent one.
   */
  readonly limit: number | null
  readonly metering?: "hard" | "soft"
  readonly period?: "day" | "month"
  readonly resetsAt?: number
  readonly sessionMinutes?: number
}

export interface BillingEntitlement {
  /** Server-supplied plan so the caller never hardcodes one. */
  readonly plan: PlanId
  /** null is unlimited, for the same reason `limit` is. */
  readonly computers: number | null
  readonly capabilities: Readonly<Record<string, BillingCapabilityState>>
  readonly billingConfigured: boolean
  readonly monthlyUsd: number
  readonly computersUsed?: number
  readonly profile?: { readonly login: string; readonly avatarUrl?: string }
}

export async function readBillingEntitlement(): Promise<BillingEntitlement> {
  const { json } = await billingRequest("GET", "/v1/billing/entitlement")
  return {
    // An unrecognised plan id must not be rendered as if it were a plan: fall
    // back the same way the server's own resolver does.
    plan: isPlanId(json.plan) ? json.plan : "free",
    computers: typeof json.computers === "number" ? json.computers : null,
    capabilities: capabilityStates(json.capabilities),
    billingConfigured: json.billingConfigured === true,
    // Carried so the caller can show what the plan costs instead of hardcoding it.
    monthlyUsd: typeof json.monthlyUsd === "number" ? json.monthlyUsd : 0,
    ...(typeof json.computersUsed === "number" ? { computersUsed: json.computersUsed } : {}),
    ...(isRecord(json.profile) && typeof json.profile.login === "string" ? {
      profile: { login: json.profile.login, ...(typeof json.profile.avatarUrl === "string" ? { avatarUrl: json.profile.avatarUrl } : {}) },
    } : {}),
  }
}

/**
 * The profile the server bills, sent on every route.
 *
 * Entitlements are per profile and the server does not infer the profile from
 * the client token, so a call made without it is answered as signed out.
 */
function profileHeaders(): Record<string, string> {
  const profileId = readSessionProfileId()
  return profileId === undefined ? {} : { "x-omnia-profile": profileId }
}

function billingRequest(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  accept?: (status: number, ok: boolean) => boolean,
) {
  return controlPlaneRequest(path, method, { body, headers: profileHeaders(), accept })
}

function capabilityStates(value: unknown): Readonly<Record<string, BillingCapabilityState>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).map(([capability, state]) => [capability, capabilityState(state)]))
}

function capabilityState(value: unknown): BillingCapabilityState {
  const state = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  return {
    allowed: state.allowed === true,
    code: decisionCode(state.code),
    used: typeof state.used === "number" ? state.used : 0,
    // Anything that is not a finite number is left as null - unlimited - rather
    // than becoming a 0, because a 0 is a refusal the UI would then have to
    // explain and an absent ceiling has nothing to refuse.
    limit: typeof state.limit === "number" && Number.isFinite(state.limit) ? state.limit : null,
    ...(state.metering === "hard" || state.metering === "soft" ? { metering: state.metering } : {}),
    ...(state.period === "day" || state.period === "month" ? { period: state.period } : {}),
    ...(typeof state.resetsAt === "number" && Number.isFinite(state.resetsAt) ? { resetsAt: state.resetsAt } : {}),
    ...(typeof state.sessionMinutes === "number" && Number.isFinite(state.sessionMinutes) ? { sessionMinutes: state.sessionMinutes } : {}),
  }
}

function decisionCode(value: unknown): DecisionCode {
  return value === "granted" || value === "limit_reached" || value === "not_entitled" ? value : "unknown"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
