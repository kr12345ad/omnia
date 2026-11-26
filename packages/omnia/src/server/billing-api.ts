// Billing routes.
//
// Everything is free: there are no paid plans, no Stripe relationship, and no
// meters that refuse. This module keeps the route table shape so existing
// callers keep working:
//
//   - GET /v1/billing/entitlement returns a static free/unlimited snapshot.
//   - POST /v1/billing/check always grants, and never consumes anything.
//   - The Stripe webhook, checkout and portal routes are gone: they answer 404
//     because paid endpoints no longer exist.
//
// No secret is read here and no key is handled anywhere in this file.
import type { IncomingMessage, ServerResponse } from "node:http"
import type { ApiContext, ParsedRequest } from "./api.js"
import { bearerToken, readBodyBytes } from "./api.js"
import { PLANS, type Capability } from "../billing/plans.js"

/** Capabilities a check can be asked about. */
const CHECKABLE: ReadonlySet<string> = new Set(Object.keys(PLANS.free.capabilities))

function json(response: ServerResponse, status: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8")
  response.writeHead(status, { "content-type": "application/json", "content-length": String(body.byteLength) })
  response.end(body)
}

/**
 * The signed-in profile, when there is one. Entitlements are per profile, but
 * every profile resolves to the same free plan.
 */
function profileId(context: ApiContext, request: IncomingMessage, body: Record<string, unknown> = {}): string | undefined {
  const presented = bearerToken(request)
  const tokenProfile = presented === undefined ? undefined : context.auth.clientTokenProfile(presented)
  if (tokenProfile !== undefined && /^[0-9]{1,32}$/.test(String(tokenProfile.id))) return String(tokenProfile.id)
  const session = context.auth.status().profile
  if (session !== undefined && /^[0-9]{1,32}$/.test(String(session.id))) return String(session.id)
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export async function handleBillingRoute(
  context: ApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  parsed: ParsedRequest,
): Promise<boolean> {
  const { method, segments } = parsed
  if (segments[1] !== "billing") return false

  // ---- paid endpoints: gone. Everything is free. ----
  if (
    (segments[2] === "stripe" && segments[3] === "webhook") ||
    segments[2] === "checkout" ||
    segments[2] === "portal"
  ) {
    json(response, 404, { ok: false, error: "Paid billing is gone: everything is free and unlimited." })
    return true
  }

  const body = method === "POST" ? await safeJson(request) : {}
  const who = profileId(context, request, body)

  if (segments[2] === "entitlement" && segments.length === 3) {
    if (who === undefined) {
      json(response, 401, { ok: false, error: "Sign in to see your plan." })
      return true
    }
    const now = context.now()
    const plan = PLANS.free
    const capabilities = Object.fromEntries(
      (Object.keys(plan.capabilities) as Capability[]).map((capability) => {
        const rule = plan.capabilities[capability]
        const date = new Date(now)
        const resetsAt =
          rule.period === "day"
            ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)
            : Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
        return [
          capability,
          {
            allowed: true,
            code: "granted",
            used: 0,
            limit: rule.limit,
            metering: rule.metering,
            period: rule.period,
            resetsAt: Number.isFinite(rule.limit) && rule.limit > 0 ? resetsAt : null,
            consumed: false,
          },
        ]
      }),
    )
    const presented = bearerToken(request)
    const profile = presented === undefined ? undefined : context.auth.clientTokenProfile(presented)
    const accountProfile = profile ?? context.auth.status().profile
    json(response, 200, {
      ok: true,
      plan: plan.id,
      computers: plan.computers,
      computersUsed: (await context.computers.list()).length,
      ...(accountProfile === undefined ? {} : {
        profile: { login: accountProfile.login, ...(accountProfile.avatarUrl ? { avatarUrl: accountProfile.avatarUrl } : {}) },
      }),
      monthlyUsd: plan.monthlyUsd,
      offers: [],
      capabilities,
      billingConfigured: billingConfigured(),
    })
    return true
  }

  // Capability check. Always grants and never consumes: everything is free.
  if (segments[2] === "check" && segments.length === 3 && method === "POST") {
    const capability = typeof body.capability === "string" ? body.capability : undefined
    if (capability === undefined || !CHECKABLE.has(capability)) {
      json(response, 400, { ok: false, error: "Unknown capability." })
      return true
    }
    const rule = PLANS.free.capabilities[capability as Capability]
    json(response, 200, {
      ok: true,
      allowed: true,
      code: "granted",
      plan: PLANS.free.id,
      capability,
      used: 0,
      limit: rule.limit,
      metering: rule.metering,
      reason: `${capability} is included in the free plan. Everything is free and unlimited.`,
      consumed: false,
    })
    return true
  }

  json(response, 404, { ok: false, error: "Unknown billing route." })
  return true
}

async function safeJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await readBodyBytes(request)
      .then((bytes) => JSON.parse(bytes.toString("utf8")))
      .catch(() => undefined)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** Nothing is wired up, because there is nothing to wire up: all free. */
export function billingConfigured(): boolean {
  return false
}
