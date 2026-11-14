import { createMemo } from "solid-js"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"
import { authTokenFromCredentials } from "@/utils/server"
import { createOpsClient, type OpsClient } from "@/utils/ops-client"

/**
 * The authenticated /v1/ops client for the selected server.
 *
 * The desktop build routes through the signed control-plane bridge, because the
 * renderer must not hold the server token. Web builds fall back to the server
 * connection's Basic credential. Returns undefined when neither path exists.
 */
export function useOpsClient() {
  const platform = usePlatform()
  const server = useServer()
  return createMemo<OpsClient | undefined>(() => {
    if (platform.ops) {
      const bridge = platform.ops
      return {
        leases: {
          list: (options) => bridge.leases.list(options) as ReturnType<OpsClient["leases"]["list"]>,
          create: (input) => bridge.leases.create(input) as ReturnType<OpsClient["leases"]["create"]>,
          revoke: (id) => bridge.leases.revoke(id) as ReturnType<OpsClient["leases"]["revoke"]>,
          prune: () => bridge.leases.prune() as ReturnType<OpsClient["leases"]["prune"]>,
        },
        receipts: {
          get: (sessionID) => bridge.receipts.get(sessionID) as ReturnType<OpsClient["receipts"]["get"]>,
          export: async () => {
            throw new Error("Receipt export is not available through the desktop bridge.")
          },
          exportJson: async (sessionID) =>
            bridge.receipts.get(sessionID) as ReturnType<OpsClient["receipts"]["exportJson"]>,
        },
        ledger: {
          get: (sessionID) => bridge.ledger.get(sessionID) as ReturnType<OpsClient["ledger"]["get"]>,
          record: async () => {
            throw new Error("Ledger writes are made by the server, not the desktop bridge.")
          },
        },
        watches: {
          list: () => bridge.watches.list() as ReturnType<OpsClient["watches"]["list"]>,
          create: (input) => bridge.watches.create(input) as ReturnType<OpsClient["watches"]["create"]>,
          remove: (id) => bridge.watches.remove(id) as ReturnType<OpsClient["watches"]["remove"]>,
        },
        desktops: {
          get: () => bridge.desktops.get() as ReturnType<OpsClient["desktops"]["get"]>,
          create: (name) => bridge.desktops.create(name) as ReturnType<OpsClient["desktops"]["create"]>,
          switch: (id) => bridge.desktops.switch(id) as ReturnType<OpsClient["desktops"]["switch"]>,
          moveWindow: (windowId, desktopId) =>
            bridge.desktops.move(windowId, desktopId) as ReturnType<OpsClient["desktops"]["moveWindow"]>,
        },
        approvals: {
          create: (input) => bridge.approvals.create(input) as ReturnType<OpsClient["approvals"]["create"]>,
          decisions: () => bridge.approvals.decisions() as ReturnType<OpsClient["approvals"]["decisions"]>,
        },
        verify: async () => {
          throw new Error("Verification is reported by the server, not the desktop bridge.")
        },
        verifications: async () => {
          throw new Error("Verification history is not available through the desktop bridge.")
        },
      }
    }

    const conn = server.current
    if (!conn) return undefined
    const authorization = conn.http.password
      ? `Basic ${authTokenFromCredentials({ username: conn.http.username, password: conn.http.password })}`
      : undefined
    return createOpsClient({
      url: conn.http.url,
      ...(authorization === undefined ? {} : { authorization }),
    })
  })
}
