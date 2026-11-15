import { ipcMain } from "electron"
import { createHmac } from "node:crypto"
import { controlPlaneAuth, controlPlaneCall } from "./control-plane"

// Renderer-facing bridge to the control plane's /v1/ops routes. The renderer
// never holds the server token; the signed-in control-plane client does.
const CHANNELS = {
  leasesList: "ops-leases-list",
  leasesCreate: "ops-leases-create",
  leasesRevoke: "ops-leases-revoke",
  leasesPrune: "ops-leases-prune",
  receiptsGet: "ops-receipts-get",
  ledgerGet: "ops-ledger-get",
  watchesList: "ops-watches-list",
  watchesCreate: "ops-watches-create",
  watchesRemove: "ops-watches-remove",
  desktopsGet: "ops-desktops-get",
  desktopsCreate: "ops-desktops-create",
  desktopsSwitch: "ops-desktops-switch",
  desktopsMove: "ops-desktops-move",
  approvalsCreate: "ops-approvals-create",
  approvalsDecisions: "ops-approvals-decisions",
  verifications: "ops-verifications",
  verify: "ops-verify",
} as const

export function registerOpsIpcHandlers() {
  ipcMain.handle(CHANNELS.leasesList, async (_event, options?: { activeOnly?: boolean }) =>
    controlPlaneCall(`/v1/ops/leases${options?.activeOnly === true ? "?active=true" : ""}`, "GET"),
  )
  ipcMain.handle(CHANNELS.leasesCreate, async (_event, input: unknown) =>
    controlPlaneCall("/v1/ops/leases", "POST", input),
  )
  ipcMain.handle(CHANNELS.leasesRevoke, async (_event, id: string) =>
    controlPlaneCall(`/v1/ops/leases/${encodeURIComponent(id)}`, "DELETE"),
  )
  ipcMain.handle(CHANNELS.leasesPrune, async () => controlPlaneCall("/v1/ops/leases/prune", "POST"))
  ipcMain.handle(CHANNELS.receiptsGet, async (_event, sessionID: string) =>
    controlPlaneCall(`/v1/ops/receipts/${encodeURIComponent(sessionID)}`, "GET"),
  )
  ipcMain.handle(CHANNELS.ledgerGet, async (_event, sessionID: string) =>
    controlPlaneCall(`/v1/ops/ledger/${encodeURIComponent(sessionID)}`, "GET"),
  )
  ipcMain.handle(CHANNELS.watchesList, async () => controlPlaneCall("/v1/ops/watches", "GET"))
  ipcMain.handle(CHANNELS.watchesCreate, async (_event, input: unknown) =>
    controlPlaneCall("/v1/ops/watches", "POST", input),
  )
  ipcMain.handle(CHANNELS.watchesRemove, async (_event, id: string) =>
    controlPlaneCall(`/v1/ops/watches/${encodeURIComponent(id)}`, "DELETE"),
  )
  ipcMain.handle(CHANNELS.desktopsGet, async () => controlPlaneCall("/v1/ops/desktops", "GET"))
  ipcMain.handle(CHANNELS.desktopsCreate, async (_event, name: string) =>
    controlPlaneCall("/v1/ops/desktops", "POST", { action: "create", name }),
  )
  ipcMain.handle(CHANNELS.desktopsSwitch, async (_event, id: string) =>
    controlPlaneCall("/v1/ops/desktops", "POST", { action: "switch", id }),
  )
  ipcMain.handle(CHANNELS.desktopsMove, async (_event, windowId: string, desktopId: string) =>
    controlPlaneCall("/v1/ops/desktops", "POST", { action: "move-window", windowId, desktopId }),
  )
  ipcMain.handle(CHANNELS.approvalsCreate, async (_event, input: unknown) =>
    controlPlaneCall("/v1/ops/approval-links", "POST", input),
  )
  ipcMain.handle(CHANNELS.approvalsDecisions, async () => controlPlaneCall("/v1/ops/approvals/decisions", "GET"))
  ipcMain.handle(CHANNELS.verifications, async (_event, sessionID: string) =>
    controlPlaneCall(`/v1/ops/verifications/${encodeURIComponent(sessionID)}`, "GET"),
  )
  ipcMain.handle(CHANNELS.verify, async (_event, input: unknown) => {
    const body = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
    const sessionID =
      typeof body.sessionId === "string" && body.sessionId.length > 0
        ? body.sessionId
        : typeof body.sessionID === "string" && body.sessionID.length > 0
          ? body.sessionID
          : undefined
    const auth = controlPlaneAuth()
    // The server binds a verification to the credential that claimed the
    // session. The desktop holds the client token, so it has to present the
    // same HMAC proof a sidecar does.
    const headers =
      auth === undefined || sessionID === undefined
        ? undefined
        : {
            "x-omnia-session": sessionID,
            "x-omnia-session-proof": createHmac("sha256", auth.clientToken).update(sessionID, "utf8").digest("hex"),
          }
    return controlPlaneCall("/v1/ops/verify", "POST", input, headers)
  })
}
