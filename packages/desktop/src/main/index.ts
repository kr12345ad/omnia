import { randomUUID } from "node:crypto"
import { mkdirSync, rmSync } from "node:fs"
import * as http from "node:http"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { getCACertificates, setDefaultCACertificates } from "node:tls"
import type { Event } from "electron"
import { app, BrowserWindow } from "electron"

import { Deferred, Effect, Fiber } from "effect"
import contextMenu from "electron-context-menu"

import type { ServerReadyData } from "../preload/types"
import { checkAppExists, resolveAppPath } from "./apps"
import { CHANNEL, UPDATER_ENABLED } from "./constants"
import { registerIpcHandlers, sendDeepLinks, sendMenuCommand } from "./ipc"
import { forwardInitializationFailure } from "./initialization"
import { exportDebugLogs, initCrashReporter, initLogging, startNetLog, write as writeLog } from "./logging"
import { createMenu } from "./menu"
import {
  finishFirstLaunchOnboarding,
  initializeOldLayoutEligibility,
  isFirstLaunchOnboardingPending,
  isOldLayoutEligible,
} from "./onboarding"
import {
  getDefaultServerUrl,
  preferAppEnv,
  resolveOmniaServerConfig,
  setDefaultServerUrl,
  spawnLocalServer,
  type SidecarListener,
  type SpawnLocalServerOptions,
} from "./server"
import { setupAutoUpdater, showUpdaterDialog } from "./updater"
import { safeWebContentsURL } from "./window-state"
import { shouldQuitOnWindowAllClosed } from "./lifecycle"
import { createTray } from "./tray"
import { startWebRtcHost, type WebRtcHost } from "./omnia/webrtc-host"
import {
  getLastFocusedWindow,
  registerRendererProtocol,
  setRelaunchHandler,
  setAppQuitting,
  setBackgroundColor,
  setDockIcon,
  applyBrandIcon,
  restoreMainWindows,
} from "./windows"
import { createWslServersController } from "./wsl/servers"
import { createAgentWorking } from "./omnia/agent-working"
import {
  destroyBrowserViewBridge,
  registerBrowserViewIpc,
  startBrowserViewBridge,
} from "./omnia/browser-view"
import {
  agentEventSource,
  cancelPhonePairingCode,
  createPhonePairingCode,
  createRemoteBrowserHandler,
  ensurePhonePairingRegistration,
  listControlPlaneComputers,
  readRegisteredComputerId,
  resolvedControlPlaneUrl,
  setLinkSignalHandler,
  setNativeActionObserver,
  setRemoteBrowserHandler,
  signalControlPlaneComputer,
} from "./omnia/remote-agent"
import { createLegalController } from "./legal"
import { registerWslIpcHandlers } from "./wsl/ipc"
import { controlPlaneFingerprint, setLocalControlPlaneAuth } from "./omnia/control-plane"
import { BUNDLED_OMNIA_URL } from "./omnia/bundled-server"
import { readSessionProfileEmail } from "./omnia/auth-session"
import { enterprisePolicy, enterpriseProfile } from "./omnia/enterprise"
import { watchControlPlaneSession, type ControlPlaneSessionWatch } from "./omnia/control-plane-session"
import { spawnWslSidecar } from "./wsl/sidecar"
import { migrate } from "./migrate"
import { cleanupStoreFiles } from "./store-cleanup"
import { startBackgroundCli } from "./background-cli"
import { setNativeTranslations } from "./native-translations"

const APP_NAMES: Record<string, string> = {
  dev: "Omnia Dev",
  beta: "Omnia Beta",
  prod: "Omnia",
}
const APP_IDS: Record<string, string> = {
  dev: "io.omnia.desktop.dev",
  beta: "io.omnia.desktop.beta",
  prod: "io.omnia.desktop",
}
const TEST_ONBOARDING = process.env.OPENCODE_TEST_ONBOARDING === "1"
const SIDECAR_VERSION = process.env.OPENCODE_SIDECAR_V2 === "1" ? "v2" : "v1"
const jsCallStackFeature = "DocumentPolicyIncludeJSCallStacksInCrashReports"

let logger: ReturnType<typeof initLogging>
let server: SidecarListener | null = null
let sidecarTarget: SidecarTarget | null = null
let controlPlaneSession: ControlPlaneSessionWatch | null = null
let webrtcHost: Promise<WebRtcHost> | undefined

// The sidecar is forked with the credentials the Omnia computer tools need
// (see createSidecarEnv) and nothing re-reads them, so a credential change
// that lands while the app is already running has to re-fork it. The restart
// reuses the same port and password so the renderer keeps the ServerReadyData
// it resolved, and the reload is what makes its event stream reconnect to the
// new process. Unsigned is the normal case: the bundled loopback server
// answers to the per-launch operator credential set below.
const CONTROL_PLANE_SESSION_POLL_MS = 5_000
const SIDECAR_RESTART_HEALTH_TIMEOUT_MS = 30_000

type SidecarTarget = {
  hostname: string
  port: number
  password: string
  options: SpawnLocalServerOptions
}

const pendingDeepLinks: string[] = []

function useEnvProxy() {
  try {
    // Electron 41.2 runs Node 24.14.1; latest @types/node@24 is 24.12.2.
    ;(http as any).setGlobalProxyFromEnv()
  } catch (error) {
    logger.warn("failed to load proxy environment", error)
  }
}

function emitDeepLinks(urls: string[]) {
  if (urls.length === 0) return
  pendingDeepLinks.push(...urls)
  const win = getLastFocusedWindow()
  if (win) sendDeepLinks(win, urls)
}

async function killSidecar() {
  if (!server) return
  const current = server
  // Keep the reference until the stop settles so a failed teardown can be
  // retried instead of leaking the child process.
  await current.stop()
  server = null
}

async function restartSidecar() {
  const target = sidecarTarget
  if (target === null) return
  logger.log("restarting sidecar for the control-plane session", { port: target.port })
  const previous = server
  server = null
  await previous?.stop()
  const { listener, health } = await spawnLocalServer(target.hostname, target.port, target.password, target.options)
  server = listener
  await Promise.race([
    health.wait.catch((error) => logger.error("restarted sidecar never became healthy", error)),
    new Promise((resolve) => setTimeout(resolve, SIDECAR_RESTART_HEALTH_TIMEOUT_MS)),
  ])
  for (const window of BrowserWindow.getAllWindows()) window.reload()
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

const main = Effect.gen(function* () {
  contextMenu({ showSaveImageAs: true, showLookUpSelection: false, showSearchWithGoogle: false })

  // on macOS apps run in `/` which can cause issues with ripgrep
  try {
    process.chdir(homedir())
  } catch {}

  process.env.OPENCODE_DISABLE_EMBEDDED_WEB_UI = "true"

  // A tenant build uses its own id so it never shares the public app's
  // userData, and therefore never inherits its sign-in or local state.
  const tenant = app.isPackaged ? enterpriseProfile() : undefined
  const appId = tenant?.appId ?? (app.isPackaged ? APP_IDS[CHANNEL] : "io.omnia.desktop.dev")
  const onboardingTestRoot = ((): string | undefined => {
    if (!TEST_ONBOARDING) return

    const root = join(tmpdir(), `opencode-onboarding-${randomUUID()}`)
    rmSync(root, { recursive: true, force: true })
    ;["data", "config", "cache", "state", "desktop", "session"].forEach((dir) =>
      mkdirSync(join(root, dir), { recursive: true }),
    )
    process.env.OPENCODE_DB = ":memory:"
    process.env.XDG_DATA_HOME = join(root, "data")
    process.env.XDG_CONFIG_HOME = join(root, "config")
    process.env.XDG_CACHE_HOME = join(root, "cache")
    process.env.XDG_STATE_HOME = join(root, "state")
    return root
  })()
  // A tenant build is named by its branding (the manifest's productName), while
  // the profile's `name` stays the distribution name from the schema.
  app.setName(
    tenant === undefined
      ? app.isPackaged
        ? APP_NAMES[CHANNEL]
        : "Omnia Dev"
      : tenant.branding.productName?.trim() || tenant.name,
  )
  app.setAppUserModelId(appId)
  app.setPath(
    "userData",
    onboardingTestRoot ? join(onboardingTestRoot, "desktop") : join(app.getPath("appData"), appId),
  )
  if (onboardingTestRoot) app.setPath("sessionData", join(onboardingTestRoot, "session"))
  initializeOldLayoutEligibility(app.getPath("userData"))
  logger = initLogging()
  initCrashReporter()
  // Sourcing the login shell is a full shell startup and routinely takes a
  // second. Only the sidecar needs the resulting environment, so start the
  // probe now and join it after the window is already loading. Keep a handler
  // attached while it runs: the failure is surfaced at the join below, not as
  // an unhandled rejection if the probe rejects first.
  const shellEnvPromise = preferAppEnv(app.getPath("userData"))
  void shellEnvPromise.catch(() => undefined)

  const wslServers = createWslServersController(
    app.getVersion(),
    async (distro) => {
      logger.log("spawning wsl sidecar", { distro })
      return spawnWslSidecar(distro, {
        onLine: (line) => logger.log("wsl sidecar", { distro, stream: line.stream, text: line.text }),
      })
    },
    {
      logger: {
        log: (message, meta) => logger.log(message, meta),
        error: (message, meta) => logger.error(message, meta),
      },
    },
  )
  // Teardown must never reject: these callers are quit, relaunch and signal
  // paths, where a rejection would skip `app.quit()` and surface as an
  // unhandled rejection instead of the intended shutdown.
  const stopSidecars = async () => {
    try {
      controlPlaneSession?.stop()
      controlPlaneSession = null
      // A tick must never re-fork the sidecar while the app is shutting down.
      sidecarTarget = null
      await killSidecar()
      wslServers.stopAll()
    } catch (error) {
      logger.error("failed to stop sidecars", error)
    }
  }
  const relaunch = () => {
    setAppQuitting()
    void stopSidecars().finally(() => {
      app.relaunch()
      app.quit()
    })
  }

  try {
    setDefaultCACertificates([...new Set([...getCACertificates("default"), ...getCACertificates("system")])])
  } catch (error) {
    logger.warn("failed to load system certificates", error)
  }

  logger.log("app starting", {
    version: app.getVersion(),
    packaged: app.isPackaged,
    onboardingTest: Boolean(onboardingTestRoot),
  })

  ensureLoopbackNoProxy()
  useEnvProxy()
  app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>")
  // Keep the renderer at full speed: no timer throttling, no backgrounding of
  // occluded windows, and no IPC flood protection pausing for the agent's
  // high-frequency event streams.
  app.commandLine.appendSwitch("disable-renderer-backgrounding")
  app.commandLine.appendSwitch("disable-background-timer-throttling")
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows")
  app.commandLine.appendSwitch("disable-ipc-flooding-protection")
  // macOS composites the window through the GPU, but Chromium can still have the
  // machine's GPU on its blocklist and raster every layer on the CPU: on a Retina
  // display that turns each animation (a full-width surface like the sidebar's
  // collapse included) into hand-painted full-screen work, which is what makes
  // them stutter. Ignore the blocklist and keep rasterization on the GPU.
  if (process.platform === "darwin") {
    app.commandLine.appendSwitch("ignore-gpu-blocklist")
    app.commandLine.appendSwitch("enable-gpu-rasterization")
    // Which renderer this machine actually got belongs in the log: a machine that
    // fell back to software raster has to be visible there, not guessed at.
    app.on("gpu-info-update", () => {
      const status = app.getGPUFeatureStatus()
      logger.log("gpu feature status", {
        gpu_compositing: status.gpu_compositing,
        rasterization: status.rasterization,
        "2d_canvas": status["2d_canvas"],
        webgl: status.webgl,
      })
    })
  }
  // Chromium's background services (component updater, domain reliability,
  // metrics) are pure startup noise for a locally hosted desktop app.
  app.commandLine.appendSwitch("disable-background-networking")
  app.commandLine.appendSwitch("disable-component-update")
  app.commandLine.appendSwitch("disable-domain-reliability")
  const features = app.commandLine.getSwitchValue("enable-features")
  app.commandLine.appendSwitch("enable-features", features ? `${jsCallStackFeature},${features}` : jsCallStackFeature)
  if (!app.isPackaged) app.commandLine.appendSwitch("remote-debugging-port", "9222")

  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }

  app.on("second-instance", (_event: Event, argv: string[]) => {
    const urls = argv.filter((arg: string) => arg.startsWith("omnia://") || arg.startsWith("opencode://"))
    if (urls.length) {
      logger.log("deep link received via second-instance", { urls })
      emitDeepLinks(urls)
    }
    const win = getLastFocusedWindow()
    if (win) {
      win.show()
      win.focus()
    }
  })

  app.on("open-url", (event: Event, url: string) => {
    event.preventDefault()
    logger.log("deep link received via open-url", { url })
    emitDeepLinks([url])
  })

  app.on("before-quit", () => {
    setAppQuitting()
    void stopSidecars()
  })

  app.on("will-quit", () => {
    setAppQuitting()
    void stopSidecars()
  })

  app.on("child-process-gone", (_event, details) => {
    writeLog("utility", "child process gone", { details }, "error")
  })

  app.on("render-process-gone", (_event, webContents, details) => {
    writeLog("window", "app render process gone", { url: safeWebContentsURL(webContents), details }, "error")
  })

  setRelaunchHandler(() => {
    relaunch()
  })

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      setAppQuitting()
      void stopSidecars().finally(() => app.quit())
    })
  }

  const serverReady = Deferred.makeUnsafe<ServerReadyData, unknown>()

  yield* Effect.promise(() => app.whenReady())

  // The embedded-browser bridge is only needed once remote-agent browser work
  // starts. Loading the full runtime before the first window made every launch
  // pay for a capability most never use; until it is ready, browser actions
  // fail closed at the control plane.
  const startBrowserBridge = async () => {
    try {
      const { Browser } = await import("@opencode-ai/omnia")
      const browserBridge = await startBrowserViewBridge()
      setRemoteBrowserHandler(createRemoteBrowserHandler(new Browser.BrowserRuntime({ embedded: browserBridge })))
      app.once("will-quit", () =>
        void destroyBrowserViewBridge().catch((error) => logger.error("failed to stop the embedded browser bridge", error)),
      )
    } catch (error) {
      logger.warn("failed to start the embedded browser bridge", error)
    }
  }

  const agentWorking = createAgentWorking({ computerId: () => readRegisteredComputerId() })
  // The runtime's grab notifications are the only local signal that the user
  // took input back with Escape; without them a stale freeze outlives the run.
  agentWorking.attach(agentEventSource())
  setNativeActionObserver({
    started: () => agentWorking.notifyActionStart(),
    ended: (ok: boolean) => agentWorking.notifyActionEnd(ok),
  })
  // before-quit covers relaunch and the updater install, which never reach
  // will-quit; the release must not wait behind a freeze that may be hung.
  app.on("before-quit", () => agentWorking.releaseNow())
  app.once("will-quit", () => {
    setNativeActionObserver(undefined)
    agentWorking.destroy()
  })

  if (!TEST_ONBOARDING) migrate()
  yield* Effect.promise(() => cleanupStoreFiles(app.getPath("userData"))).pipe(
    Effect.tap((result) =>
      Effect.sync(() => {
        if (result.deleted.length === 0) return
        logger.log("cleaned scoped store files", { count: result.deleted.length, scanned: result.scanned })
      }),
    ),
    Effect.catch((error) =>
      Effect.sync(() => {
        logger.warn("failed to clean scoped store files", error)
      }),
    ),
  )
  app.setAsDefaultProtocolClient("omnia")
  app.setAsDefaultProtocolClient("opencode")
  registerRendererProtocol()
  setDockIcon()
  // Bans and terms acceptance are decided before the local server exists: a
  // banned installation must not open its database (it gets sealed instead) and
  // must not answer on loopback at all.
  const legal = createLegalController({
    userDataPath: app.getPath("userData"),
    banUrl: process.env.OMNIA_BAN_URL ?? controlPlaneBanUrl(),
    account: readSessionProfileEmail,
    beforeSeal: async () => {
      await stopSidecars()
    },
    log: (message, meta) => logger.log(`legal: ${message}`, meta),
  })
  const legalStatus = yield* Effect.promise(() => legal.startup())
  if (legalStatus.banned) logger.warn("legal: installation banned", { reason: legalStatus.reason })

  const updater = setupAutoUpdater(stopSidecars)
  const menuDeps = {
    trigger: (id: string) => {
      const win = getLastFocusedWindow()
      if (win) sendMenuCommand(win, id)
    },
    checkForUpdates: () => void showUpdaterDialog(updater, true),
    relaunch,
  }
  // The tray keeps the process (and therefore the sidecar's scheduled runs)
  // alive after the last window closes. Without it, window-all-closed still
  // quits so a failed tray can never leave an unreachable process behind.
  const tray = createTray({
    newSession: (win) => sendMenuCommand(win, "session.new"),
    quit: () => app.quit(),
  })
  logger.log("tray created", { available: tray !== undefined })
  app.once("will-quit", () => tray?.destroy())
  app.once("will-quit", () => {
    setLinkSignalHandler(undefined)
    void webrtcHost?.then((host) => host.close()).catch(() => undefined)
    webrtcHost = undefined
  })
  registerIpcHandlers({
    killSidecar: () => killSidecar(),
    relaunch,
    awaitInitialization: Effect.fnUntraced(
      function* () {
        logger.log("awaiting server ready")
        const res = yield* Deferred.await(serverReady)
        logger.log("server ready", { url: res.url })
        return res
      },
      (e) => Effect.runPromise(e),
    ),
    getWebRtcPairing: async () => {
      try {
        const target = await Effect.runPromise(Deferred.await(serverReady))
        webrtcHost ??= (async () => {
          const host = await startWebRtcHost({
            server: {
              url: target.url,
              username: target.username ?? undefined,
              password: target.password ?? undefined,
            },
            log: (message, data) => logger.log(message, data),
            production: {
              ensureRegistered: ensurePhonePairingRegistration,
              createCode: createPhonePairingCode,
              cancelCode: cancelPhonePairingCode,
              listComputers: listControlPlaneComputers,
              signal: signalControlPlaneComputer,
            },
          })
          setLinkSignalHandler((params) => host.signal(params))
          return host
        })()
        return await (await webrtcHost).pairing()
      } catch (error) {
        webrtcHost = undefined
        logger.error("failed to start phone pairing", error)
        return null
      }
    },
    consumeInitialDeepLinks: () => pendingDeepLinks.splice(0),
    getDefaultServerUrl: () => getDefaultServerUrl(),
    setDefaultServerUrl: (url) => setDefaultServerUrl(url),
    isFirstLaunchOnboardingPending,
    finishFirstLaunchOnboarding,
    isOldLayoutEligible,
    getDisplayBackend: async () => null,
    setDisplayBackend: async () => undefined,
    checkAppExists: (appName) => checkAppExists(appName),
    resolveAppPath: async (appName) => resolveAppPath(appName),
    updater,
    showUpdater: () => showUpdaterDialog(updater, true),
    setBackgroundColor: (color) => setBackgroundColor(color),
    setAgentWorking: (sourceId, working) => agentWorking.setRendererWorking(sourceId, working),
    exportDebugLogs: () => exportDebugLogs(),
    recordFatalRendererError: (error) => writeLog("renderer", "fatal renderer error", { ...error }, "error"),
    setNativeTranslations: (bundle) => {
      if (!setNativeTranslations(bundle)) return
      createMenu(menuDeps)
      tray?.refresh()
    },
    legal,
    quit: () => app.quit(),
  })
  registerWslIpcHandlers(wslServers)
  registerBrowserViewIpc()
  if (UPDATER_ENABLED) {
    void updater.start()
    const updateTimer = setInterval(() => void updater.check(), 10 * 60 * 1000)
    updateTimer.unref()
    app.once("will-quit", () => clearInterval(updateTimer))
  }
  // Network logging captures every request the app makes. Start it only after
  // the first window is on screen so launch traffic and the initial render do
  // not pay for full capture.
  const scheduleNetLog = () => {
    const timer = setTimeout(() => {
      void startNetLog().catch((error) => logger.warn("failed to start net log", error))
    }, 2_000)
    timer.unref()
  }

  const loadingTask = legalStatus.banned
    ? undefined
    : yield* Effect.gen(function* () {
    logger.log("sidecar connection started", { version: SIDECAR_VERSION })

    ensureLoopbackNoProxy()
    useEnvProxy()

    if (SIDECAR_VERSION === "v2") {
      logger.log("spawning v2 sidecar")
      const sidecar = yield* Effect.promise(() => startBackgroundCli(logger, shellEnv?.XDG_STATE_HOME))
      // No sign-in required: point the control-plane client at the bundled
      // loopback server under its operator credential from here on.
      setLocalControlPlaneAuth({ url: BUNDLED_OMNIA_URL, clientToken: sidecar.password })
      yield* Deferred.succeed(serverReady, {
        url: sidecar.url,
        username: sidecar.username,
        password: sidecar.password,
      })

      if (process.platform === "win32") {
        void wslServers.initialize().catch((error) => logger.error("wsl server initialization failed", error))
      }

      logger.log("loading task finished")
      return
    }

    const port = yield* Effect.gen(function* () {
      const fromEnv = process.env.OPENCODE_PORT
      if (fromEnv) {
        const parsed = Number.parseInt(fromEnv, 10)
        if (!Number.isNaN(parsed)) return parsed
      }

      const res = yield* Deferred.make<number, unknown>()
      const socket = createServer()
      socket.on("error", (e) => Deferred.failSync(res, () => e))
      socket.listen(0, "127.0.0.1", () => {
        const address = socket.address()
        if (typeof address !== "object" || !address) {
          socket.close()
          Deferred.failSync(res, () => new Error("Failed to get port"))
          return
        }
        const port = address.port
        socket.close(() => Effect.runSync(Deferred.succeed(res, port)))
      })

      return yield* Deferred.await(res)
    })
    const hostname = "127.0.0.1"
    const url = `http://${hostname}:${port}`
    const password = randomUUID()
    // No sign-in required: point the control-plane client at the bundled
    // loopback server under its operator credential from here on.
    setLocalControlPlaneAuth({ url: BUNDLED_OMNIA_URL, clientToken: password })

    logger.log("spawning sidecar", { url })
    const options = {
      userDataPath: app.getPath("userData"),
      omnia: resolveOmniaServerConfig(app.getPath("userData")),
      onStdout: (message: string) => writeLog("server", "stdout", { message }),
      onStderr: (message: string) => writeLog("server", "stderr", { message }, "warn"),
      onExit: (code: number) => writeLog("utility", "sidecar exited", { code }, "warn"),
    }
    const { listener, health } = yield* Effect.promise(() => spawnLocalServer(hostname, port, password, options))
    server = listener
    sidecarTarget = { hostname, port, password, options }
    // A sign-in can be the moment an account ban becomes visible, so the check
    // runs before the sidecar is re-forked: refresh() seals the database first,
    // and a relaunch is what shows the ban screen against a stopped server.
    const restartForSession = async () => {
      const checked = await legal.refresh()
      if (checked.status.banned) {
        logger.warn("legal: installation banned after sign-in", { reason: checked.status.reason })
        relaunch()
        return
      }
      await restartSidecar()
    }
    controlPlaneSession = watchControlPlaneSession({
      fingerprint: controlPlaneFingerprint,
      restart: restartForSession,
      intervalMs: CONTROL_PLANE_SESSION_POLL_MS,
      onError: (error) => logger.error("failed to restart the sidecar after the control-plane session changed", error),
    })
    yield* Deferred.succeed(serverReady, {
      url,
      username: "opencode",
      password,
    })

    if (process.platform === "win32") {
      void wslServers.initialize().catch((error) => logger.error("wsl server initialization failed", error))
    }

    yield* Effect.promise(() => health.wait).pipe(
      Effect.timeout("30 seconds"),
      Effect.catch((e) =>
        Effect.sync(() => {
          logger.error("sidecar health check failed", e.toString())
        }),
      ),
    )

    logger.log("loading task finished")
  }).pipe(forwardInitializationFailure(serverReady), Effect.forkChild)

  app.on("window-all-closed", () => {
    if (!shouldQuitOnWindowAllClosed({ platform: process.platform, trayAvailable: tray !== undefined })) return
    app.quit()
  })
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length > 0) return
    restoreMainWindows()
  })

  // Create the window before joining the shell probe and the sidecar. The
  // renderer paints the splash immediately and requests initialization when it
  // is ready, so window creation no longer waits behind a shell startup and a
  // server health check.
  const windows = restoreMainWindows()
  if (windows.length) createMenu(menuDeps)
  logger.log("main windows restored", { count: windows.length })
  void startBrowserBridge()
  scheduleNetLog()

  const shellEnv = yield* Effect.promise(() => shellEnvPromise)

  if (loadingTask !== undefined) yield* Fiber.await(loadingTask)

  // A managed install draws the admin's mark in its window and dock. This runs
  // after the first window exists (so it can retitle that one) and never blocks
  // startup: an unreachable console keeps the shipped icon.
  void enterprisePolicy()
    .then((policy) => applyBrandIcon(policy?.branding.iconUrl))
    .catch(() => undefined)
})

// The ban endpoint follows the configured control plane when the operator has
// one, so a managed deployment can enforce bans without extra configuration.
function controlPlaneBanUrl(): string | undefined {
  const base = process.env.OMNIA_BAN_URL ?? resolvedControlPlaneUrl()
  if (base === undefined || base.length === 0) return undefined
  try {
    return new URL("v1/legal/status", base.endsWith("/") ? base : `${base}/`).toString()
  } catch {
    return undefined
  }
}

Effect.runFork(main)
