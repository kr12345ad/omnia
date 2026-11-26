import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { app, utilityProcess } from "electron"
import type { Details } from "electron"
import { computerAliasesFile } from "./omnia/computers"
import { getLogger } from "./logging"
import { readSessionProfileId } from "./omnia/auth-session"
import {
  BUNDLED_OMNIA_HOST,
  BUNDLED_OMNIA_PORT,
  BUNDLED_OMNIA_URL,
  normalizePublicUrl,
  type OmniaSidecarConfig,
} from "./omnia/bundled-server"
import { controlPlaneAuth } from "./omnia/control-plane"
import { enterprisePermissionEnv, enterprisePermissions } from "./omnia/enterprise"
import { getUserShell, loadShellEnv } from "./shell-env"
import { getStore } from "./store"
import { DEFAULT_SERVER_URL_KEY, OMNIA_REMOTE_EXPOSE_KEY } from "./store-keys"
import { omniaStorageEnv } from "./omnia-storage"

export type HealthCheck = { wait: Promise<void> }

type SidecarMessage =
  | { type: "ready" }
  | { type: "stopped" }
  | { type: "error"; error: { message: string; stack?: string } }

export type SidecarListener = { stop: () => Promise<void> }

const SIDECAR_SERVICE_NAME = "opencode server"
const SIDECAR_START_STALL_TIMEOUT = 60_000
const SIDECAR_STOP_TIMEOUT = 6_000

export type SpawnLocalServerOptions = {
  userDataPath: string
  /** Bundled Omnia server config; always sent so the loopback default holds. */
  omnia: OmniaSidecarConfig
  onStdout?: (message: string) => void
  onStderr?: (message: string) => void
  onExit?: (code: number) => void
}

export function getDefaultServerUrl(): string | null {
  const value = getStore().get(DEFAULT_SERVER_URL_KEY)
  return typeof value === "string" ? value : null
}

export function setDefaultServerUrl(url: string | null) {
  if (url) {
    getStore().set(DEFAULT_SERVER_URL_KEY, url)
    return
  }

  getStore().delete(DEFAULT_SERVER_URL_KEY)
}

export async function preferAppEnv(userDataPath: string) {
  const shell = process.platform === "win32" ? null : getUserShell()
  const shellEnv = shell ? await loadShellEnv(shell, getLogger()) : null
  Object.assign(process.env, {
    ...shellEnv,
    OPENCODE_EXPERIMENTAL_ICON_DISCOVERY: "true",
    OPENCODE_EXPERIMENTAL_FILEWATCHER: "true",
    OPENCODE_CLIENT: "desktop",
  })
  Object.assign(process.env, omniaStorageEnv(userDataPath))
  delete process.env.OPENCODE_CONFIG
  delete process.env.OPENCODE_CONFIG_DIR
  delete process.env.OPENCODE_CONFIG_CONTENT
  return shellEnv
}

export async function spawnLocalServer(
  hostname: string,
  port: number,
  password: string,
  options: SpawnLocalServerOptions,
) {
  const sidecar = join(dirname(fileURLToPath(import.meta.url)), "sidecar.js")
  const child = utilityProcess.fork(sidecar, [], {
    cwd: process.cwd(),
    env: createSidecarEnv(password, options.omnia),
    serviceName: SIDECAR_SERVICE_NAME,
    stdio: "pipe",
  })
  let exited = false
  const exit = defer<number>()

  const onProcessGone = (_event: unknown, details: Details) => {
    if (details.type !== "Utility" || details.name !== SIDECAR_SERVICE_NAME) return
    options.onStderr?.(`utility process gone reason=${details.reason} exitCode=${details.exitCode}`)
  }

  app.on("child-process-gone", onProcessGone)
  child.once("exit", (code) => {
    exited = true
    app.off("child-process-gone", onProcessGone)
    options.onExit?.(code)
    exit.resolve(code)
  })
  child.on("error", (error) => options.onStderr?.(`utility process error: ${serializeError(error).message}`))

  child.stdout?.on("data", (chunk: Buffer) => options.onStdout?.(chunk.toString("utf8").trimEnd()))
  child.stderr?.on("data", (chunk: Buffer) => options.onStderr?.(chunk.toString("utf8").trimEnd()))

  await new Promise<void>((resolve, reject) => {
    let done = false
    let timeout: NodeJS.Timeout

    const fail = (error: Error) => {
      if (done) return
      done = true
      cleanup()
      reject(error)
    }

    const refreshTimeout = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => {
        fail(new Error(`Sidecar did not become ready within ${SIDECAR_START_STALL_TIMEOUT}ms: ${sidecar}`))
      }, SIDECAR_START_STALL_TIMEOUT)
    }

    const onMessage = (message: SidecarMessage) => {
      if (message.type === "ready") {
        if (done) return
        done = true
        cleanup()
        resolve()
        return
      }
      if (message.type === "error") {
        fail(Object.assign(new Error(message.error.message), { stack: message.error.stack }))
      }
    }
    const onExit = (code: number) => {
      fail(new Error(`Sidecar exited before ready with code ${code}`))
    }
    const cleanup = () => {
      clearTimeout(timeout)
      child.off("message", onMessage)
      child.off("exit", onExit)
    }

    child.on("message", onMessage)
    child.on("exit", onExit)
    refreshTimeout()
    child.postMessage({
      type: "start",
      hostname,
      port,
      password,
      userDataPath: options.userDataPath,
      omnia: options.omnia,
    })
  }).catch((error) => {
    if (!exited) child.kill()
    throw error
  })

  const wait = (async () => {
    const url = `http://${hostname}:${port}`
    // The bundled Omnia server answers on loopback even when it is publicly
    // exposed, so the health check never leaves the machine.
    const omniaUrl = `http://${BUNDLED_OMNIA_HOST}:${options.omnia.port}`
    let healthy = false
    let settled = false
    const gone = exit.promise.then((code) => {
      if (healthy) return
      settled = true
      throw new Error(`Sidecar exited before health check passed with code ${code}`)
    })

    const ready = async () => {
      while (!settled) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        // Without this the poller keeps hitting the dead port every 100ms
        // for the rest of the process lifetime once the exit race wins.
        if (settled) return
        if ((await checkHealth(url, password)) && (await checkOmniaHealth(omniaUrl, password))) {
          healthy = true
          settled = true
          return
        }
      }
    }

    try {
      await Promise.race([ready(), gone])
    } finally {
      settled = true
    }
  })()

  let stopping: Promise<void> | undefined

  return {
    listener: {
      stop: () => {
        if (stopping) return stopping
        if (exited) return Promise.resolve()
        child.postMessage({ type: "stop" })
        stopping = Promise.race([
          exit.promise.then(() => undefined),
          delay(SIDECAR_STOP_TIMEOUT).then(() => {
            if (!exited) child.kill()
          }),
        ])
        return stopping
      },
    },
    health: { wait },
  }
}

export async function checkHealth(url: string, password?: string | null): Promise<boolean> {
  let healthUrls: URL[]
  try {
    healthUrls = [new URL("/api/health", url), new URL("/global/health", url)]
  } catch {
    return false
  }

  const headers = new Headers()
  if (password) {
    const auth = Buffer.from(`opencode:${password}`).toString("base64")
    headers.set("authorization", `Basic ${auth}`)
  }

  for (const healthUrl of healthUrls) {
    try {
      const res = await fetch(healthUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(3000),
      })
      if (res.ok) return true
    } catch {}
  }
  return false
}

/** The bundled Omnia server answers /v1/health to its bearer token. */
export async function checkOmniaHealth(url: string, token: string): Promise<boolean> {
  let healthUrl: URL
  try {
    healthUrl = new URL("/v1/health", url)
  } catch {
    return false
  }
  try {
    const res = await fetch(healthUrl, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * The bundled Omnia server config for this launch. Loopback only by default;
 * publicly bound only on explicit opt-in (OMNIA_PUBLIC_URL or the settings
 * toggle), with token auth enforced either way.
 */
export function resolveOmniaServerConfig(userDataPath: string): OmniaSidecarConfig {
  const loopback = { port: BUNDLED_OMNIA_PORT, host: BUNDLED_OMNIA_HOST }
  const raw = process.env.OMNIA_PUBLIC_URL?.trim() || readRemoteExposeUrl()
  if (!raw) return loopback
  let publicUrl: string
  try {
    publicUrl = normalizePublicUrl(raw)
  } catch (error) {
    getLogger().warn("ignoring invalid remote-expose URL; the bundled server stays on loopback", {
      error: error instanceof Error ? error.message : String(error),
    })
    return loopback
  }
  return {
    ...loopback,
    host: "0.0.0.0",
    publicUrl,
    allowRemote: true,
    enterpriseFile: join(userDataPath, "omnia-bundled-enterprise.json"),
  }
}

/** The settings-toggle origin for remote expose, if the user set one. */
export function readRemoteExposeUrl(): string | undefined {
  const value = getStore().get(OMNIA_REMOTE_EXPOSE_KEY)
  return typeof value === "string" ? value : undefined
}

export function writeRemoteExposeUrl(url: string | undefined): void {
  if (url === undefined) {
    getStore().delete(OMNIA_REMOTE_EXPOSE_KEY)
    return
  }
  getStore().set(OMNIA_REMOTE_EXPOSE_KEY, normalizePublicUrl(url))
}

function createSidecarEnv(password: string, omnia: OmniaSidecarConfig): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, String(value)]])),
  )
  delete env.DEBUG
  if (process.platform === "linux") delete env.LD_PRELOAD
  // The agent sessions this sidecar serves must expose the Omnia computer
  // tools. They always point at the bundled loopback server now (never the
  // hosted control plane): its bearer is the sidecar password both processes
  // already share.
  env.OMNIA_SERVER_URL = BUNDLED_OMNIA_URL
  env.OMNIA_SERVER_TOKEN = password
  // Pairing links the server hands out follow the same origin: loopback by
  // default, the public origin when remote expose is opted in.
  env.OMNIA_PAIR_PUBLIC_URL = omnia.publicUrl ?? BUNDLED_OMNIA_URL
  const auth = controlPlaneAuth()
  if (auth !== undefined) {
    // Entitlements are per profile. Without this the sidecar's gates asked the
    // control plane anonymously, which answered for the free plan: a paying
    // customer was refused the features they had paid for, and the free hard
    // allowances were never incremented, so they could not be exhausted either.
    const profileId = readSessionProfileId()
    if (profileId !== undefined) env.OMNIA_PROFILE_ID = profileId
  }
  // A tenant build carries tool-level rules. Handing them to the engine is what
  // makes a denied tool uncallable instead of merely hidden in the settings UI.
  const permissions = enterprisePermissionEnv()
  if (permissions !== undefined) {
    env.OPENCODE_PERMISSION = permissions
    env.OMNIA_COMPUTER_TOOLS = enterprisePermissions().computer === "deny" ? "0" : "1"
  }
  // The sidecar is one large bundled module. Node's V8 compile cache keeps the
  // generated bytecode across launches, which roughly halves module load time
  // after the first run.
  // The agent's switch_computer tool reads this file on every call so a rename
  // takes effect without restarting the sidecar.
  env.OMNIA_COMPUTER_ALIASES_FILE = computerAliasesFile()
  env.NODE_COMPILE_CACHE ??= join(app.getPath("userData"), "cache", "node-compile-cache")
  return env
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function serializeError(error: unknown) {
  if (error instanceof Error) return { message: error.message, stack: error.stack }
  return { message: String(error) }
}

function defer<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
