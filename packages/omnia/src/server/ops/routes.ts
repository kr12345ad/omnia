// HTTP surface for the ops spine. Mounted under /v1/ops by api.handleRequest,
// which means the server's normal bearer/basic boundary has already authorized
// the caller before any of these handlers runs. Mutating lease/watch routes
// additionally require the trusted desktop operator, so an agent cannot mint
// itself autonomy.
import type { IncomingMessage, ServerResponse } from "node:http"
import { isOmniaScope, type OmniaScope } from "../permissions"
import type { ApiContext, ParsedRequest } from "../api"
import type { OpsRuntime } from "./runtime"
import { createApprovalLink, drainApprovalDecisions } from "./approvals"

export interface OpsRouteHelpers {
  readonly json: (response: ServerResponse, status: number, value: unknown) => void
  readonly readBoundBody: (request: IncomingMessage) => Promise<unknown>
  readonly isTrustedDesktop: (request: IncomingMessage, body?: Record<string, unknown>) => boolean
  readonly isServerToken: (request: IncomingMessage) => boolean
  readonly sessionId: (request: IncomingMessage, body?: Record<string, unknown>) => string | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === "string")
}

function safeSegment(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return undefined
  try {
    return decodeURIComponent(value)
  } catch {
    return undefined
  }
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export async function handleOpsRoute(
  context: ApiContext,
  runtime: OpsRuntime,
  request: IncomingMessage,
  response: ServerResponse,
  parsed: ParsedRequest,
  helpers: OpsRouteHelpers,
): Promise<boolean> {
  const segments = parsed.segments
  if (segments[1] !== "ops") return false
  const rest = segments.slice(2)

  if (rest.length === 1 && rest[0] === "leases") {
    if (parsed.method === "GET") {
      const activeOnly = parsed.url.searchParams.get("active") === "true"
      const now = context.now()
      const leases = runtime.leases.list().filter((lease) => {
        if (!activeOnly) return true
        return lease.revokedAt === undefined && lease.expiresAt > now && (lease.usesRemaining === undefined || lease.usesRemaining > 0)
      })
      helpers.json(response, 200, { ok: true, leases })
      return true
    }
    if (parsed.method === "POST") {
      const raw = await helpers.readBoundBody(request)
      const body = isRecord(raw) ? raw : {}
      if (!helpers.isTrustedDesktop(request, body)) {
        helpers.json(response, 403, { ok: false, error: "Only the desktop operator can create leases." })
        return true
      }
      const scopes = asStringArray(body.scopes)
      if (scopes === undefined || scopes.length === 0 || scopes.some((scope) => !isOmniaScope(scope))) {
        helpers.json(response, 400, { ok: false, error: "A lease needs valid Omnia scopes." })
        return true
      }
      const ttlSeconds = finite(body.ttlSeconds)
      const usesRemaining = finite(body.usesRemaining)
      try {
        const lease = runtime.leases.create({
          scopes: scopes as OmniaScope[],
          ...(typeof body.computerId === "string" ? { computerId: body.computerId } : {}),
          ...(typeof body.app === "string" ? { app: body.app } : {}),
          ...(ttlSeconds === undefined ? {} : { ttlSeconds: Math.floor(ttlSeconds) }),
          ...(usesRemaining === undefined ? {} : { usesRemaining: Math.floor(usesRemaining) }),
          ...(body.oneShot === true ? { oneShot: true } : {}),
          ...(typeof body.createdBy === "string" ? { createdBy: body.createdBy } : {}),
        })
        context.events.emit("lease.created", {
          ...(lease.computerId === undefined ? {} : { computerId: lease.computerId }),
          data: { leaseId: lease.id, scopes: lease.scopes, expiresAt: lease.expiresAt, oneShot: lease.oneShot },
        })
        helpers.json(response, 200, { ok: true, lease })
      } catch (error) {
        helpers.json(response, 400, { ok: false, error: error instanceof Error ? error.message : "The lease could not be created." })
      }
      return true
    }
    helpers.json(response, 404, { ok: false, error: "Unknown ops route." })
    return true
  }

  if (rest.length === 2 && rest[0] === "leases" && rest[1] === "prune" && parsed.method === "POST") {
    if (!helpers.isTrustedDesktop(request)) {
      helpers.json(response, 403, { ok: false, error: "Only the desktop operator can prune leases." })
      return true
    }
    helpers.json(response, 200, { ok: true, removed: runtime.leases.prune() })
    return true
  }

  if (rest.length === 2 && rest[0] === "leases" && parsed.method === "DELETE") {
    const id = safeSegment(rest[1])
    if (id === undefined) {
      helpers.json(response, 400, { ok: false, error: "A lease id is required." })
      return true
    }
    if (!helpers.isTrustedDesktop(request)) {
      helpers.json(response, 403, { ok: false, error: "Only the desktop operator can revoke leases." })
      return true
    }
    const revoked = runtime.leases.revoke(id)
    if (!revoked) {
      helpers.json(response, 404, { ok: false, error: `Unknown lease ${id}.` })
      return true
    }
    context.events.emit("lease.revoked", { data: { leaseId: id } })
    helpers.json(response, 200, { ok: true, revoked: true, leaseId: id })
    return true
  }

  if (rest.length === 1 && rest[0] === "verify" && parsed.method === "POST") {
    const raw = await helpers.readBoundBody(request)
    const body = isRecord(raw) ? raw : undefined
    if (body === undefined) {
      helpers.json(response, 400, { ok: false, error: "A verification body is required." })
      return true
    }
    const sessionId = typeof body.sessionId === "string" && body.sessionId.length > 0
      ? body.sessionId
      : typeof body.sessionID === "string" && body.sessionID.length > 0
        ? body.sessionID
        : helpers.sessionId(request, body)
    if (sessionId === undefined) {
      helpers.json(response, 400, { ok: false, error: "A verification needs a sessionId." })
      return true
    }
    if (typeof body.action !== "string" || body.action.length === 0) {
      helpers.json(response, 400, { ok: false, error: "A verification needs an action." })
      return true
    }
    const status = body.status
    if (status !== "verified" && status !== "failed" && status !== "unverified") {
      helpers.json(response, 400, { ok: false, error: "Verification status must be verified, failed, or unverified." })
      return true
    }
    const evidence = isRecord(body.evidence)
      ? {
          ...(typeof body.evidence.kind === "string" ? { kind: body.evidence.kind } : {}),
          ...(typeof body.evidence.ref === "string" ? { ref: body.evidence.ref } : {}),
          ...(typeof body.evidence.path === "string" ? { path: body.evidence.path } : {}),
        }
      : typeof body.evidenceRef === "string" || typeof body.evidencePath === "string" || typeof body.evidenceKind === "string"
        ? {
            ...(typeof body.evidenceKind === "string" ? { kind: body.evidenceKind } : {}),
            ...(typeof body.evidenceRef === "string" ? { ref: body.evidenceRef } : {}),
            ...(typeof body.evidencePath === "string" ? { path: body.evidencePath } : {}),
          }
        : undefined
    const record = runtime.verifications.record({
      sessionId,
      ...(typeof body.computerId === "string" ? { computerId: body.computerId } : {}),
      action: body.action,
      status,
      ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
      ...(evidence === undefined || Object.keys(evidence).length === 0 ? {} : { evidence }),
    })
    helpers.json(response, 200, { ok: true, verification: record })
    return true
  }

  if (rest.length === 2 && rest[0] === "verifications" && parsed.method === "GET") {
    const sessionId = safeSegment(rest[1])
    if (sessionId === undefined) {
      helpers.json(response, 400, { ok: false, error: "A session id is required." })
      return true
    }
    helpers.json(response, 200, { ok: true, verifications: runtime.verifications.list(sessionId) })
    return true
  }

  if (rest.length >= 2 && rest[0] === "receipts" && parsed.method === "GET") {
    const sessionId = safeSegment(rest[1])
    if (sessionId === undefined) {
      helpers.json(response, 400, { ok: false, error: "A session id is required." })
      return true
    }
    if (rest.length === 3 && rest[2] === "export") {
      if (parsed.url.searchParams.get("format") === "json") {
        helpers.json(response, 200, { ok: true, receipt: runtime.receipts.receipt(sessionId) })
        return true
      }
      const lines = runtime.receipts.exportLines(sessionId)
      const body = lines.length === 0 ? "" : `${lines.join("\n")}\n`
      response.writeHead(200, {
        "content-type": "application/x-ndjson; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="omnia-receipt-${sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl"`,
      })
      response.end(body)
      return true
    }
    if (rest.length === 2) {
      helpers.json(response, 200, { ok: true, receipt: runtime.receipts.receipt(sessionId) })
      return true
    }
  }

  if (rest.length === 2 && rest[0] === "ledger" && parsed.method === "GET") {
    const sessionId = safeSegment(rest[1])
    if (sessionId === undefined) {
      helpers.json(response, 400, { ok: false, error: "A session id is required." })
      return true
    }
    helpers.json(response, 200, {
      ok: true,
      sessionId,
      entries: runtime.ledger.list(sessionId),
      summary: runtime.ledger.summary(sessionId),
    })
    return true
  }

  if (rest.length === 2 && rest[0] === "ledger" && parsed.method === "POST") {
    const sessionId = safeSegment(rest[1])
    const raw = await helpers.readBoundBody(request)
    const body = isRecord(raw) ? raw : undefined
    if (sessionId === undefined || body === undefined) {
      helpers.json(response, 400, { ok: false, error: "A session id and ledger body are required." })
      return true
    }
    if (typeof body.provider !== "string" || body.provider.length === 0) {
      helpers.json(response, 400, { ok: false, error: "A ledger entry needs a provider." })
      return true
    }
    const route = body.route === "local" || body.route === "cloud" || body.route === "unknown" ? body.route : undefined
    const entry = runtime.ledger.record({
      sessionId,
      provider: body.provider,
      ...(typeof body.model === "string" ? { model: body.model } : {}),
      ...(route === undefined ? {} : { route }),
      ...(finite(body.requests) === undefined ? {} : { requests: Math.max(1, Math.floor(finite(body.requests)!)) }),
      ...(body.bytesIn === null || finite(body.bytesIn) !== undefined ? { bytesIn: body.bytesIn === null ? null : finite(body.bytesIn)! } : {}),
      ...(body.bytesOut === null || finite(body.bytesOut) !== undefined ? { bytesOut: body.bytesOut === null ? null : finite(body.bytesOut)! } : {}),
      ...(finite(body.redactions) === undefined ? {} : { redactions: Math.max(0, Math.floor(finite(body.redactions)!)) }),
    })
    runtime.receipts.recordModel({
      sessionId,
      provider: entry.provider,
      model: entry.model,
      route: entry.route,
      requests: entry.requests,
      bytesIn: entry.bytesIn,
      bytesOut: entry.bytesOut,
      redactions: entry.redactions,
      at: entry.at,
    })
    helpers.json(response, 200, { ok: true, entry })
    return true
  }

  if (rest.length === 2 && rest[0] === "approvals" && rest[1] === "decisions" && parsed.method === "GET") {
    if (!helpers.isTrustedDesktop(request)) {
      helpers.json(response, 403, { ok: false, error: "Only the desktop operator can read approval decisions." })
      return true
    }
    helpers.json(response, 200, { ok: true, decisions: drainApprovalDecisions() })
    return true
  }

  if (rest.length === 1 && rest[0] === "approval-links" && parsed.method === "POST") {
    const raw = await helpers.readBoundBody(request)
    const body = isRecord(raw) ? raw : {}
    if (!helpers.isTrustedDesktop(request, body)) {
      helpers.json(response, 403, { ok: false, error: "Only the desktop operator can create approval links." })
      return true
    }
    if (typeof body.sessionID !== "string" || typeof body.requestID !== "string" || (body.kind !== "permission" && body.kind !== "question")) {
      helpers.json(response, 400, { ok: false, error: "An approval link needs sessionID, requestID, and kind." })
      return true
    }
    const baseUrl = process.env.OMNIA_PUBLIC_URL ?? "http://127.0.0.1"
    const ttlSeconds = Math.min(604800, Math.max(60, Math.floor(finite(body.ttlSeconds) ?? 900)))
    try {
      const link = createApprovalLink({
        sessionID: body.sessionID,
        requestID: body.requestID,
        kind: body.kind,
        ttlSeconds,
        baseUrl,
        secret: process.env.OMNIA_APPROVAL_SECRET ?? context.token,
        ...(typeof body.sessionTitle === "string" ? { sessionTitle: body.sessionTitle } : {}),
        ...(typeof body.action === "string" ? { action: body.action } : {}),
        ...(typeof body.app === "string" ? { app: body.app } : {}),
        ...(typeof body.command === "string" ? { command: body.command } : {}),
        ...(typeof body.risk === "string" ? { risk: body.risk } : {}),
        ...(body.destructive === true ? { destructive: true } : {}),
        ...(typeof body.question === "string" ? { question: body.question } : {}),
        ...(Array.isArray(body.options)
          ? { options: body.options.flatMap((option) => {
              if (!isRecord(option) || typeof option.label !== "string") return []
              return [{ label: option.label, ...(typeof option.value === "string" ? { value: option.value } : {}) }]
            }) }
          : {}),
        ...(typeof body.detail === "string" ? { detail: body.detail } : {}),
      })
      helpers.json(response, 200, { ok: true, link })
    } catch (error) {
      helpers.json(response, 400, { ok: false, error: error instanceof Error ? error.message : "The approval link could not be created." })
    }
    return true
  }

  if (rest.length === 1 && rest[0] === "desktops") {
    const desktop = await import("../../computer-use/desktop-session")
    if (parsed.method === "GET") {
      const capabilities = await desktop.desktopCapabilities()
      const current = await desktop.currentDesktop()
      const listed = await desktop.listDesktops()
      const wayland = process.platform === "linux"
        ? await import("../../computer-use/wayland").then((module) => module.probeLinuxDesktopCapabilities())
        : undefined
      helpers.json(response, 200, {
        ok: true,
        state: {
          capabilities,
          current: current.ok ? current.value ?? null : null,
          desktops: listed.ok ? listed.value ?? [] : [],
          wayland: wayland === undefined
            ? null
            : {
                session: wayland.session,
                compositor: wayland.compositor,
                capabilities: [
                  { id: "capture", status: wayland.capture.status, detail: wayland.capture.detail },
                  { id: "pointer", status: wayland.pointer.status, detail: wayland.pointer.detail },
                  { id: "keyboard", status: wayland.keyboard.status, detail: wayland.keyboard.detail },
                  { id: "window-focus", status: wayland.windowFocus.status, detail: wayland.windowFocus.detail },
                  { id: "window-enumeration", status: wayland.windowEnumeration.status, detail: wayland.windowEnumeration.detail },
                  { id: "virtual-desktops", status: wayland.virtualDesktops.status, detail: wayland.virtualDesktops.detail },
                  { id: "accessibility", status: wayland.accessibility.status, detail: wayland.accessibility.detail },
                ],
              },
        },
      })
      return true
    }
    if (parsed.method === "POST") {
      const raw = await helpers.readBoundBody(request)
      const body = isRecord(raw) ? raw : {}
      if (!helpers.isTrustedDesktop(request, body)) {
        helpers.json(response, 403, { ok: false, error: "Only the desktop operator can change virtual desktops." })
        return true
      }
      if (body.action === "create") {
        const result = await desktop.createDesktop(typeof body.name === "string" ? body.name : "Desktop 2")
        if (!result.ok) {
          helpers.json(response, 400, { ok: false, error: result.error?.message ?? "The desktop could not be created.", code: result.error?.code })
          return true
        }
        helpers.json(response, 200, { ok: true, desktop: result.value })
        return true
      }
      if (body.action === "switch" && typeof body.id === "string") {
        const result = await desktop.switchDesktop(body.id)
        if (!result.ok) {
          helpers.json(response, 400, { ok: false, error: result.error?.message ?? "The desktop could not be switched.", code: result.error?.code })
          return true
        }
        helpers.json(response, 200, { ok: true, desktop: result.value })
        return true
      }
      if (body.action === "move-window" && typeof body.windowId === "string" && typeof body.desktopId === "string") {
        const result = await desktop.moveWindowToDesktop(body.windowId, body.desktopId)
        if (!result.ok) {
          helpers.json(response, 400, { ok: false, error: result.error?.message ?? "The window could not be moved.", code: result.error?.code })
          return true
        }
        helpers.json(response, 200, { ok: true })
        return true
      }
      helpers.json(response, 400, { ok: false, error: "Expected action create, switch, or move-window." })
      return true
    }
    helpers.json(response, 404, { ok: false, error: "Unknown desktops route." })
    return true
  }

  if (rest.length === 1 && rest[0] === "watches") {
    if (parsed.method === "GET") {
      helpers.json(response, 200, { ok: true, watches: runtime.watches.list() })
      return true
    }
    if (parsed.method === "POST") {
      const raw = await helpers.readBoundBody(request)
      const body = isRecord(raw) ? raw : {}
      if (!helpers.isTrustedDesktop(request, body) && !helpers.isServerToken(request)) {
        helpers.json(response, 403, { ok: false, error: "Only the desktop operator can create watches." })
        return true
      }
      const kind = body.kind
      if (kind !== "file" && kind !== "url" && kind !== "interval") {
        helpers.json(response, 400, { ok: false, error: "A watch kind must be file, url, or interval." })
        return true
      }
      const intervalSeconds = finite(body.intervalSeconds)
      const sessionId = typeof body.sessionId === "string" && body.sessionId.length > 0
        ? body.sessionId
        : helpers.sessionId(request, body)
      try {
        const watch = runtime.watches.create({
          kind,
          ...(typeof body.target === "string" ? { target: body.target } : {}),
          ...(typeof body.label === "string" ? { label: body.label } : {}),
          ...(intervalSeconds === undefined ? {} : { intervalSeconds: Math.floor(intervalSeconds) }),
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(typeof body.createdBy === "string" ? { createdBy: body.createdBy } : {}),
          ...(body.enabled === false ? { enabled: false } : {}),
        })
        context.events.emit("watch.created", {
          ...(watch.sessionId === undefined ? {} : { sessionId: watch.sessionId }),
          data: { watchId: watch.id, kind: watch.kind, target: watch.target },
        })
        helpers.json(response, 200, { ok: true, watch })
      } catch (error) {
        helpers.json(response, 400, { ok: false, error: error instanceof Error ? error.message : "The watch could not be created." })
      }
      return true
    }
    helpers.json(response, 404, { ok: false, error: "Unknown ops route." })
    return true
  }

  if (rest.length === 2 && rest[0] === "watches" && parsed.method === "DELETE") {
    const id = safeSegment(rest[1])
    if (id === undefined) {
      helpers.json(response, 400, { ok: false, error: "A watch id is required." })
      return true
    }
    if (!helpers.isTrustedDesktop(request) && !helpers.isServerToken(request)) {
      helpers.json(response, 403, { ok: false, error: "Only the desktop operator can remove watches." })
      return true
    }
    if (!runtime.watches.remove(id)) {
      helpers.json(response, 404, { ok: false, error: `Unknown watch ${id}.` })
      return true
    }
    context.events.emit("watch.removed", { data: { watchId: id } })
    helpers.json(response, 200, { ok: true, removed: true, watchId: id })
    return true
  }

  helpers.json(response, 404, { ok: false, error: "Unknown ops route." })
  return true
}
