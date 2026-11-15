// Telemetry is disabled in this build. The renderer may still call the IPC
// bridge, but nothing is collected, queued, or sent to a control plane. Any
// queue left by an older build is deleted rather than uploaded.
import { rmSync } from "node:fs"
import { join } from "node:path"
import { app, ipcMain } from "electron"

const QUEUE_FILE = "enterprise-usage.json"

function clearQueue() {
  try {
    rmSync(join(app.getPath("userData"), QUEUE_FILE), { force: true })
  } catch {
    // A missing or unreadable userData path has nothing to clear.
  }
}

export function reportEnterpriseUsage(_input: unknown): { queued: boolean; pending: number } {
  clearQueue()
  return { queued: false, pending: 0 }
}

export function flushEnterpriseUsage(): Promise<void> {
  clearQueue()
  return Promise.resolve()
}

export function registerUsageReportIpcHandlers(): void {
  ipcMain.handle("omnia-enterprise-report-usage", (_event, input: unknown) => reportEnterpriseUsage(input))
}

app.on("before-quit", clearQueue)
