import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { app, ipcMain } from "electron"
import { serverCall } from "./server-call"
import { registerWithControlPlane } from "./remote-agent"
import { enterpriseGuard } from "./enterprise"

function computerPath(computerId: string): string {
  return `/v1/computers/${encodeURIComponent(computerId)}`
}

/** Local aliases overlay the control-plane name until its rename route ships. */
export function computerAliasesFile(): string {
  return join(app.getPath("userData"), "computer-names.json")
}

export function readComputerAliases(): Record<string, string> {
  const file = computerAliasesFile()
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([id, name]) =>
        typeof id === "string" && id.length > 0 && typeof name === "string" && name.trim().length > 0
          ? [[id, name.trim().slice(0, 80)] as const]
          : [],
      ),
    )
  } catch {
    return {}
  }
}

function writeComputerAliases(aliases: Record<string, string>) {
  mkdirSync(app.getPath("userData"), { recursive: true })
  writeFileSync(computerAliasesFile(), JSON.stringify(aliases, null, 2), { mode: 0o600 })
}

function applyAliases(computers: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  const aliases = readComputerAliases()
  return computers.map((computer) => {
    const id = typeof computer.id === "string" ? computer.id : undefined
    const name = id === undefined ? undefined : aliases[id]
    return name === undefined ? computer : { ...computer, name }
  })
}

export function registerComputerIpcHandlers(): void {
  const guarded = (channel: string, listener: Parameters<typeof ipcMain.handle>[1]) =>
    ipcMain.handle(channel, enterpriseGuard("computerUse", "Computer control", listener))
  guarded("computers-list", async () => {
    const json = await serverCall("/v1/computers", "GET")
    const computers = Array.isArray(json.computers) ? json.computers.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null) : []
    return applyAliases(computers)
  })
  guarded("computers-register-local", async () => registerWithControlPlane())
  guarded("computers-rename", async (_event, computerId: string, name: string) => {
    const value = name.trim().slice(0, 80)
    if (value.length === 0) throw new Error("A computer name cannot be empty.")
    writeComputerAliases({ ...readComputerAliases(), [computerId]: value })
    // Once the control plane has the route, keep the server name in sync too.
    await serverCall(computerPath(computerId), "PATCH", { name: value }).catch(() => undefined)
    const json: Record<string, unknown> = await serverCall("/v1/computers", "GET").catch(() => ({}))
    const computers = Array.isArray(json.computers) ? json.computers : []
    const found = computers.find((item): item is Record<string, unknown> =>
      typeof item === "object" && item !== null && item.id === computerId,
    )
    return found ? { ...found, name: value } : { id: computerId, name: value }
  })
  guarded("computers-pair-create", async (_event, name?: string) => {
    const json = await serverCall("/v1/computers/pair", "POST", {
      ...(name === undefined || name.trim().length === 0 ? {} : { name }),
    })
    const pairing = json.pairing as { code?: unknown; expiresAt?: unknown } | undefined
    const code = pairing?.code
    if (typeof code !== "string") throw new Error("The Omnia Server did not return a pairing code.")
    const serverUrl = typeof json.serverUrl === "string" ? json.serverUrl : ""
    const cliPath = join(app.getAppPath(), "..", "omnia", "src", "remote", "cli.ts")
    return {
      code,
      expiresAt: typeof pairing?.expiresAt === "number" ? pairing.expiresAt : 0,
      serverUrl,
      ...(typeof json.pairingCode === "string" ? { pairingCode: json.pairingCode } : {}),
      ...(existsSync(cliPath) ? { command: `bun ${cliPath} pair --url ${serverUrl} --code ${code}` } : {}),
    }
  })
  guarded("computers-pair-cancel", async (_event, code: string) => {
    const json = await serverCall(`/v1/computers/pair/${encodeURIComponent(code)}`, "DELETE")
    return json.ok === true
  })
  guarded("computers-stop", async (_event, computerId: string, reason?: string) => {
    const json = await serverCall(`${computerPath(computerId)}/stop`, "POST", {
      ...(reason === undefined ? {} : { reason }),
    })
    return json.result
  })
  guarded("computers-connect", async (_event, computerId: string) => {
    const json = await serverCall(`${computerPath(computerId)}/connect`, "POST", {})
    return json.result
  })
  // Stored sign-ins are a separate switch: an admin can allow computer control
  // without letting the agent spend credentials kept in the vault.
  const guardedCredential = (channel: string, listener: Parameters<typeof ipcMain.handle>[1]) =>
    ipcMain.handle(
      channel,
      enterpriseGuard("credentialVault", "Credential vault", enterpriseGuard("computerUse", "Computer control", listener)),
    )
  guardedCredential("credentials-list", async (_event, computerId: string) => {
    const json = await serverCall(`${computerPath(computerId)}/credentials`, "GET")
    return json.credentials ?? []
  })
  guardedCredential("credentials-save", async (_event, input: { computerId?: string }) => {
    const computerId = input.computerId ?? ""
    const json = await serverCall(`${computerPath(computerId)}/credentials`, "POST", input)
    return json.credential
  })
  guardedCredential("credentials-remove", async (_event, computerId: string, id: string) => {
    const json = await serverCall(`${computerPath(computerId)}/credentials/${encodeURIComponent(id)}`, "DELETE")
    return json.ok === true
  })
}
