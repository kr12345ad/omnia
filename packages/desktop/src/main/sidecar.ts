import * as http from "node:http"
import * as tls from "node:tls"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import type { Daemon, Server } from "@opencode-ai/omnia"
import { BUNDLED_OMNIA_PORT, type OmniaSidecarConfig } from "./omnia/bundled-server"
import { migrateOmniaStorage, omniaStorageEnv } from "./omnia-storage"

type NodeHttpWithEnvProxy = typeof http & {
  setGlobalProxyFromEnv: () => void
}

type NodeTlsWithSystemCertificates = typeof tls & {
  getCACertificates: (type: "default" | "system") => string[]
  setDefaultCACertificates: (certificates: string[]) => void
}

type StartCommand = {
  type: "start"
  hostname: string
  port: number
  password: string
  userDataPath: string
  omnia?: OmniaSidecarConfig
}

type StopCommand = { type: "stop" }
type SidecarCommand = StartCommand | StopCommand

type SidecarMessage =
  | { type: "ready" }
  | { type: "stopped" }
  | { type: "error"; error: { message: string; stack?: string } }

type ParentPort = {
  postMessage(message: SidecarMessage): void
  on(event: "message", listener: (event: { data: unknown }) => void): void
}

type Listener = {
  stop(close?: boolean): void | Promise<void>
}

const parentPort = getParentPort()
let listener: Listener | undefined
let omniaListener: Listener | undefined

parentPort.on("message", (event) => {
  const command = parseCommand(event.data)
  if (!command) return
  if (command.type === "stop") {
    void stop()
    return
  }
  void start(command)
})

async function start(command: StartCommand) {
  try {
    prepareSidecarEnv(command.password, command.userDataPath)
    await migrateOmniaStorage(process.env.OPENCODE_DB!, process.env.OMNIA_LEGACY_DB)
    ensureLoopbackNoProxy()
    useSystemCertificates()
    useEnvProxy()
    const { Server } = await import("virtual:opencode-server")

    listener = await Server.listen({
      port: command.port,
      hostname: command.hostname,
      username: "opencode",
      password: command.password,
      cors: ["oc://renderer"],
    })
    // The bundled Omnia server lives in the same utility process: loopback
    // only by default, publicly bound only on explicit opt-in. Its bearer is
    // the sidecar password, so the main process and the agent tools share one
    // credential for it and nothing is read from the hosted control plane.
    omniaListener = await startBundledOmniaServer(command.password, command.userDataPath, command.omnia)
    parentPort.postMessage({ type: "ready" })
  } catch (error) {
    parentPort.postMessage({ type: "error", error: serializeError(error) })
    setImmediate(() => process.exit(1))
  }
}

async function stop() {
  try {
    await omniaListener?.stop()
    await listener?.stop()
  } finally {
    omniaListener = undefined
    listener = undefined
    parentPort.postMessage({ type: "stopped" })
    setImmediate(() => process.exit(0))
  }
}

async function startBundledOmniaServer(password: string, userDataPath: string, config?: OmniaSidecarConfig) {
  const [{ Server }, { createPlatformHostDriver }] = await Promise.all([
    import("@opencode-ai/omnia"),
    import("./omnia/server-host"),
  ])
  const host = config?.host ?? "127.0.0.1"
  const port = config?.port ?? BUNDLED_OMNIA_PORT
  const publicUrl = config?.publicUrl
  const driver = createPlatformHostDriver()
  return Server.startOmniaServer({
    drivers: driver === undefined ? [] : [toServerDriver(driver)],
    host,
    port,
    token: password,
    // Hosted control planes gate pairing centrally; the bundled server never
    // broadcasts on the LAN.
    discovery: false,
    corsOrigins: ["oc://renderer"],
    ...(publicUrl === undefined ? {} : { publicUrl, pairRelayUrl: publicUrl }),
    // Binding beyond loopback is only legal with the enterprise runtime's own
    // login surface; the API itself stays bearer-authed either way. Only built
    // on explicit opt-in, when the main process passes allowRemote.
    ...(config?.allowRemote === true && config.enterpriseFile !== undefined
      ? {
          enterprise: {
            file: ensureEnterpriseFile(config.enterpriseFile),
            publicUrl: publicUrl ?? "",
            mode: "public" as const,
            build: false,
            allowRemote: true,
          },
        }
      : {}),
  })
}

// The platform driver shape the Cua engine owns is wider than the server's
// computer table needs; narrow it the way the standalone server does.
function toServerDriver(driver: Daemon.HostDriver): Server.ServerComputerDriver {
  return {
    id: driver.id,
    backend: driver.backend,
    ...(driver.engine === undefined ? {} : { cua: driver.engine }),
    getInfo: () => driver.getInfo(),
    capabilities: () => driver.capabilities ?? [],
    observe: (request) => driver.observe(request),
    find: (request) => driver.find(request),
    execute: (action) => driver.execute(action),
    ...(driver.runCommand === undefined ? {} : { runCommand: (request) => driver.runCommand!(request) }),
    ...(driver.readText === undefined ? {} : { readText: (input) => driver.readText!(input) }),
    ...(driver.readClipboard === undefined ? {} : { readClipboard: () => driver.readClipboard!() }),
    ...(driver.writeClipboard === undefined ? {} : { writeClipboard: (text) => driver.writeClipboard!(text) }),
    ...(driver.writeClipboardImage === undefined
      ? {}
      : { writeClipboardImage: (path) => driver.writeClipboardImage!(path) }),
    ...(driver.pointerPosition === undefined ? {} : { pointerPosition: () => driver.pointerPosition!() }),
    ...(driver.hoverPointer === undefined ? {} : { hoverPointer: (x, y, holdMs) => driver.hoverPointer!(x, y, holdMs) }),
    ...(driver.mouseDown === undefined ? {} : { mouseDown: (button) => driver.mouseDown!(button) }),
    ...(driver.mouseUp === undefined ? {} : { mouseUp: () => driver.mouseUp!() }),
    ...(driver.releaseStuckKeys === undefined ? {} : { releaseStuckKeys: () => driver.releaseStuckKeys!() }),
    ...(driver.grabInput === undefined ? {} : { grabInput: (reason) => driver.grabInput!(reason) }),
    ...(driver.releaseInput === undefined ? {} : { releaseInput: () => driver.releaseInput!() }),
    ...(driver.inputGrabState === undefined ? {} : { inputGrabState: () => driver.inputGrabState!() }),
    ...(driver.subscribeInputGrab === undefined
      ? {}
      : { subscribeInputGrab: (listener) => driver.subscribeInputGrab!(listener) }),
    revalidateTarget: (reference) => driver.revalidateTarget(reference),
  }
}

function ensureEnterpriseFile(file: string): string {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  return file
}

function prepareSidecarEnv(password: string, userDataPath: string) {
  const storage = omniaStorageEnv(userDataPath)
  Object.assign(process.env, {
    ...storage,
    OPENCODE_SERVER_USERNAME: "opencode",
    OPENCODE_SERVER_PASSWORD: password,
  })
  delete process.env.OPENCODE_CONFIG
  delete process.env.OPENCODE_CONFIG_DIR
  delete process.env.OPENCODE_CONFIG_CONTENT
}

function ensureLoopbackNoProxy() {
  const loopback = ["127.0.0.1", "localhost", "::1"]
  const upsert = (key: string) => {
    const items = (process.env[key] ?? "")
      .split(",")
      .map((value: string) => value.trim())
      .filter((value: string) => Boolean(value))

    for (const host of loopback) {
      if (items.some((value: string) => value.toLowerCase() === host)) continue
      items.push(host)
    }

    process.env[key] = items.join(",")
  }

  upsert("NO_PROXY")
  upsert("no_proxy")
}

function useSystemCertificates() {
  try {
    const nodeTls = tls as NodeTlsWithSystemCertificates
    nodeTls.setDefaultCACertificates([
      ...new Set([...nodeTls.getCACertificates("default"), ...nodeTls.getCACertificates("system")]),
    ])
  } catch {
    // System certificate discovery is best effort.
  }
}

function useEnvProxy() {
  try {
    ;(http as NodeHttpWithEnvProxy).setGlobalProxyFromEnv()
  } catch {
    // Proxy environment discovery is best effort.
  }
}

function parseCommand(value: unknown): SidecarCommand | undefined {
  if (!value || typeof value !== "object") return
  const command = value as Partial<StartCommand | StopCommand>
  if (command.type === "stop") return { type: "stop" }
  if (command.type !== "start") return
  if (typeof command.hostname !== "string") return
  if (typeof command.port !== "number") return
  if (typeof command.password !== "string") return
  if (typeof command.userDataPath !== "string") return
  const omnia = parseOmniaConfig(command.omnia)
  if (omnia === undefined) return
  return {
    type: "start",
    hostname: command.hostname,
    port: command.port,
    password: command.password,
    userDataPath: command.userDataPath,
    ...(omnia === null ? {} : { omnia }),
  }
}

// Absent means the loopback default; an explicit object is validated so a bad
// public URL or port fails before either server listens.
function parseOmniaConfig(value: unknown): OmniaSidecarConfig | null | undefined {
  if (value === undefined) return null
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const config = value as Partial<OmniaSidecarConfig>
  if (typeof config.port !== "number" || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    return undefined
  }
  if (typeof config.host !== "string" || config.host.length === 0) return undefined
  if (config.publicUrl !== undefined && typeof config.publicUrl !== "string") return undefined
  if (config.allowRemote !== undefined && typeof config.allowRemote !== "boolean") return undefined
  if (config.enterpriseFile !== undefined && typeof config.enterpriseFile !== "string") return undefined
  return {
    port: config.port,
    host: config.host,
    ...(config.publicUrl === undefined ? {} : { publicUrl: config.publicUrl }),
    ...(config.allowRemote === undefined ? {} : { allowRemote: config.allowRemote }),
    ...(config.enterpriseFile === undefined ? {} : { enterpriseFile: config.enterpriseFile }),
  }
}

function serializeError(error: unknown) {
  if (error instanceof Error) return { message: error.message, stack: error.stack }
  return { message: String(error) }
}

function getParentPort() {
  const port = process.parentPort as ParentPort | undefined
  if (!port) throw new Error("Sidecar parent port unavailable")
  return port
}
