// Typed client for the Omnia /v1/ops server routes. Kept dependency-free on
// purpose: it is a thin fetch wrapper the app can import without pulling the
// server package into the renderer. Types mirror the JSON the server returns;
// no SDK code generation is involved.

export type OpsScope =
  | "SCREEN_READ"
  | "UI_READ"
  | "UI_CONTROL"
  | "KEYBOARD"
  | "POINTER"
  | "CLIPBOARD_READ"
  | "CLIPBOARD_WRITE"
  | "FILES_READ"
  | "FILES_WRITE"
  | "FILES_DELETE"
  | "PROCESS_READ"
  | "PROCESS_EXECUTE"
  | "NETWORK"
  | "BROWSER"
  | "SECRETS"

export type LeaseState = "active" | "expired" | "revoked" | "consumed"

export interface OpsLease {
  readonly id: string
  readonly scopes: readonly OpsScope[]
  readonly computerId?: string
  readonly app?: string
  readonly ttlSeconds: number
  readonly expiresAt: number
  readonly usesRemaining?: number
  readonly oneShot: boolean
  readonly createdAt: number
  readonly createdBy: string
  readonly revokedAt?: number
  readonly revokedBy?: string
  readonly lastUsedAt?: number
}

export interface CreateLeaseInput {
  readonly scopes: readonly OpsScope[]
  readonly computerId?: string
  readonly app?: string
  readonly ttlSeconds?: number
  readonly usesRemaining?: number
  readonly oneShot?: boolean
  readonly createdBy?: string
}

export type OpsVerificationState = "verified" | "failed" | "unverified"

export interface OpsVerificationEvidence {
  readonly kind?: string
  readonly ref?: string
  readonly path?: string
}

export interface OpsVerification {
  readonly id: string
  readonly sessionId: string
  readonly computerId?: string
  readonly action: string
  readonly status: OpsVerificationState
  readonly reason?: string
  readonly evidence?: OpsVerificationEvidence
  readonly at: number
  readonly source: "event" | "reported"
}

export interface VerifyInput {
  readonly sessionId: string
  readonly computerId?: string
  readonly action: string
  readonly status: OpsVerificationState
  readonly reason?: string
  readonly evidence?: OpsVerificationEvidence
}

export interface OpsReceiptPermission {
  readonly action: string
  readonly allowed: boolean
  readonly status: string
  readonly required: readonly string[]
  readonly missing: readonly string[]
  readonly leaseId?: string
  readonly origin?: string
  readonly at: number
}

export interface OpsReceiptVerification {
  readonly action: string
  readonly status: string
  readonly reason?: string
  readonly evidence?: OpsVerificationEvidence
  readonly at: number
}

export interface OpsReceiptTurn {
  readonly index: number
  readonly startedAt: number
  readonly endedAt: number
  readonly durationMs: number
  readonly intent: string | null
  readonly filesChanged: readonly string[]
  readonly commands: readonly string[]
  readonly apps: readonly string[]
  readonly windows: readonly string[]
  readonly permissions: readonly OpsReceiptPermission[]
  readonly verifications: readonly OpsReceiptVerification[]
  readonly modelRoute: readonly { readonly provider: string; readonly model: string | null; readonly route: string }[]
  readonly tokens: { readonly input: number | null; readonly output: number | null; readonly total: number | null }
  readonly cost: number | null
  readonly actions: readonly { readonly action: string; readonly status?: string; readonly at: number }[]
}

export interface OpsReceipt {
  readonly sessionId: string
  readonly generatedAt: number
  readonly turns: readonly OpsReceiptTurn[]
}

export type OpsLedgerRoute = "local" | "cloud" | "unknown"

export interface OpsLedgerEntry {
  readonly id: string
  readonly sessionId: string
  readonly provider: string
  readonly model: string | null
  readonly route: OpsLedgerRoute
  readonly requests: number
  readonly bytesIn: number | null
  readonly bytesOut: number | null
  readonly redactions: number
  readonly at: number
}

export interface OpsLedgerSummary {
  readonly provider: string
  readonly model: string | null
  readonly route: OpsLedgerRoute
  readonly requests: number
  readonly bytesIn: number | null
  readonly bytesOut: number | null
  readonly redactions: number
  readonly firstAt: number
  readonly lastAt: number
}

export interface RecordLedgerInput {
  readonly provider: string
  readonly model?: string
  readonly route?: OpsLedgerRoute
  readonly requests?: number
  readonly bytesIn?: number | null
  readonly bytesOut?: number | null
  readonly redactions?: number
}

export type OpsWatchKind = "file" | "url" | "interval"

export interface OpsWatch {
  readonly id: string
  readonly kind: OpsWatchKind
  readonly target: string
  readonly label?: string
  readonly intervalSeconds: number
  readonly sessionId?: string
  readonly createdBy: string
  readonly createdAt: number
  readonly enabled: boolean
  readonly nextCheckAt: number
  readonly lastCheckedAt?: number
  readonly lastTriggeredAt?: number
  readonly lastHash?: string
  readonly lastStatus?: string
  readonly lastError?: string
}

export interface CreateWatchInput {
  readonly kind: OpsWatchKind
  readonly target?: string
  readonly label?: string
  readonly intervalSeconds?: number
  readonly sessionId?: string
  readonly createdBy?: string
  readonly enabled?: boolean
}

export interface CreateApprovalLinkInput {
  readonly sessionID: string
  readonly requestID: string
  readonly kind: "permission" | "question"
  readonly ttlSeconds?: number
  readonly sessionTitle?: string
  readonly action?: string
  readonly app?: string
  readonly command?: string
  readonly risk?: string
  readonly destructive?: boolean
  readonly question?: string
  readonly options?: readonly { readonly label: string; readonly value?: string }[]
  readonly detail?: string
}

export interface CreatedApprovalLink {
  readonly token: string
  readonly url: string
  readonly expiresAt: number
}

export interface OpsApprovalDecision extends Record<string, unknown> {
  readonly requestID: string
  readonly sessionID: string
  readonly kind: "permission" | "question"
  readonly decision: "approve" | "deny" | "answer"
  readonly answer?: string
  readonly at: number
}

export interface OpsDesktopInfo {
  readonly id: string
  readonly index: number
  readonly name: string
  readonly current: boolean
}

export interface OpsDesktopCapabilities {
  readonly kind: string
  readonly backend?: string
  readonly list: boolean
  readonly create: boolean
  readonly switch: boolean
  readonly moveWindow: boolean
  readonly focus: boolean
  readonly current: boolean
  readonly backgroundAction: boolean
  readonly reasons: readonly string[]
}

export interface OpsDesktopState {
  readonly capabilities: OpsDesktopCapabilities
  readonly current: OpsDesktopInfo | null
  readonly desktops: readonly OpsDesktopInfo[]
  readonly wayland: {
    readonly session: string
    readonly compositor: string
    readonly capabilities: readonly { readonly id: string; readonly status: string; readonly detail?: string }[]
  } | null
}

export class OpsClientError extends Error {
  readonly status: number
  readonly code: string | undefined

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = "OpsClientError"
    this.status = status
    this.code = code
  }
}

export interface OpsClientOptions {
  readonly url: string
  readonly authorization?: string
  readonly fetch?: typeof globalThis.fetch
}

export function createOpsClient(options: OpsClientOptions) {
  const base = options.url.replace(/\/+$/, "")
  const fetchImpl = options.fetch ?? globalThis.fetch
  const authorization =
    options.authorization === undefined || options.authorization.trim().length === 0
      ? undefined
      : options.authorization.includes(" ")
        ? options.authorization
        : `Bearer ${options.authorization}`

  const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const headers = new Headers(init.headers)
    if (authorization !== undefined) headers.set("authorization", authorization)
    if (init.body !== undefined) headers.set("content-type", "application/json")
    const response = await fetchImpl(`${base}/v1/ops${path}`, { ...init, headers })
    const text = await response.text()
    const body = (() => {
      if (text.length === 0) return undefined
      try {
        return JSON.parse(text) as Record<string, unknown>
      } catch {
        return undefined
      }
    })()
    if (!response.ok) {
      const message = typeof body?.error === "string" ? body.error : `Ops request failed with ${response.status}.`
      throw new OpsClientError(response.status, message, typeof body?.code === "string" ? body.code : undefined)
    }
    return body as T
  }

  const requestText = async (path: string): Promise<string> => {
    const headers = new Headers()
    if (authorization !== undefined) headers.set("authorization", authorization)
    const response = await fetchImpl(`${base}/v1/ops${path}`, { headers })
    const text = await response.text()
    if (!response.ok) throw new OpsClientError(response.status, text.length === 0 ? `Ops request failed with ${response.status}.` : text)
    return text
  }

  return {
    leases: {
      list: (options: { activeOnly?: boolean; includeInactive?: boolean } = {}) =>
        request<{ ok: true; leases: OpsLease[] }>(`/leases${options.activeOnly === true ? "?active=true" : ""}`),
      create: (input: CreateLeaseInput) =>
        request<{ ok: true; lease: OpsLease }>("/leases", { method: "POST", body: JSON.stringify(input) }),
      revoke: (id: string) =>
        request<{ ok: true; revoked: boolean; leaseId: string }>(`/leases/${encodeURIComponent(id)}`, { method: "DELETE" }),
      prune: () => request<{ ok: true; removed: number }>("/leases/prune", { method: "POST" }),
    },
    receipts: {
      get: (sessionId: string) =>
        request<{ ok: true; receipt: OpsReceipt }>(`/receipts/${encodeURIComponent(sessionId)}`),
      export: (sessionId: string) => requestText(`/receipts/${encodeURIComponent(sessionId)}/export`),
      exportJson: (sessionId: string) =>
        request<{ ok: true; receipt: OpsReceipt }>(
          `/receipts/${encodeURIComponent(sessionId)}/export?format=json`,
        ),
    },
    ledger: {
      get: (sessionId: string) =>
        request<{ ok: true; sessionId: string; entries: OpsLedgerEntry[]; summary: OpsLedgerSummary[] }>(
          `/ledger/${encodeURIComponent(sessionId)}`,
        ),
      record: (sessionId: string, input: RecordLedgerInput) =>
        request<{ ok: true; entry: OpsLedgerEntry }>(`/ledger/${encodeURIComponent(sessionId)}`, {
          method: "POST",
          body: JSON.stringify(input),
        }),
    },
    approvals: {
      create: (input: CreateApprovalLinkInput) =>
        request<{ ok: true; link: CreatedApprovalLink }>("/approval-links", {
          method: "POST",
          body: JSON.stringify(input),
        }),
      decisions: () =>
        request<{ ok: true; decisions: OpsApprovalDecision[] }>("/approvals/decisions"),
    },
    desktops: {
      get: () => request<{ ok: true; state: OpsDesktopState }>("/desktops"),
      create: (name: string) =>
        request<{ ok: true; desktop: OpsDesktopInfo }>("/desktops", {
          method: "POST",
          body: JSON.stringify({ action: "create", name }),
        }),
      switch: (id: string) =>
        request<{ ok: true; desktop: OpsDesktopInfo }>("/desktops", {
          method: "POST",
          body: JSON.stringify({ action: "switch", id }),
        }),
      moveWindow: (windowId: string, desktopId: string) =>
        request<{ ok: true }>("/desktops", {
          method: "POST",
          body: JSON.stringify({ action: "move-window", windowId, desktopId }),
        }),
    },
    watches: {
      list: () => request<{ ok: true; watches: OpsWatch[] }>("/watches"),
      create: (input: CreateWatchInput) =>
        request<{ ok: true; watch: OpsWatch }>("/watches", { method: "POST", body: JSON.stringify(input) }),
      remove: (id: string) =>
        request<{ ok: true; removed: boolean; watchId: string }>(`/watches/${encodeURIComponent(id)}`, { method: "DELETE" }),
    },
    verify: (input: VerifyInput) =>
      request<{ ok: true; verification: OpsVerification }>("/verify", { method: "POST", body: JSON.stringify(input) }),
    verifications: (sessionId: string) =>
      request<{ ok: true; verifications: OpsVerification[] }>(`/verifications/${encodeURIComponent(sessionId)}`),
  }
}

export type OpsClient = ReturnType<typeof createOpsClient>
