export * from "./types"
export { detectHardware, estimateCompatibility, formatBytes } from "./hardware"
export { createComputerUseCatalog, findModel, recommendedModel, MOONDREAM_MODEL_BYTES, MOONDREAM_MMPROJ_BYTES, MOONDREAM_RECOMMENDED_QUANT } from "./models"
export { LocalModelManager } from "./local"
export {
  LLAMA_RELEASE_TAG,
  createRuntimeCatalog,
  defaultRuntimePlatform,
  extractArchive,
  flattenRuntimeDirectory,
  runtimeBytes,
  runtimeBytesOnDisk,
  runtimeExecutable,
} from "./runtimes"
export { parseShowUiAction, parseUiTarsAction, resolvePoint } from "./parse"
export {
  buildLinuxDesktopCapabilityReport,
  describeCapability,
  detectCompositor,
  probeLinuxDesktopCapabilities,
} from "./wayland"
export type {
  CapabilityEntry,
  CapabilityStatus,
  LinuxCompositor,
  LinuxDesktopCapabilityReport,
  LinuxPortalPresence,
  LinuxProbeResult,
  LinuxToolPresence,
} from "./wayland"
export {
  captureWithPortal,
  parsePortalScreenshotOutput,
  probePortalInterface,
  WaylandPortalInput,
} from "./wayland-portal"
export type {
  WaylandPortalInputOptions,
  WaylandPortalInputSession,
  WaylandPortalRunner,
  WaylandPortalScreenshotResult,
} from "./wayland-portal"
export {
  buildKWinScript,
  createKWinClient,
  kwinCreateDesktopScript,
  kwinListDesktopsScript,
  kwinListWindowsScript,
  kwinMoveWindowToDesktopScript,
  kwinScriptAction,
  kwinSwitchDesktopScript,
  KWinClient,
  parseKWinDesktopList,
  parseKWinWindowList,
} from "./kwin"
export type { KWinDesktopInfo, KWinResult, KWinRunner, KWinWindowInfo } from "./kwin"
export {
  createDesktop,
  createDesktopDriver,
  currentDesktop,
  desktopCapabilities,
  desktopCapabilitiesFor,
  focusDesktop,
  listDesktops,
  moveWindowToDesktop,
  parseWmctrlDesktops,
  parseWmctrlWindows,
  runOnDesktop,
  selectDesktopDriver,
  switchDesktop,
} from "./desktop-session"
export type {
  DesktopCapabilities,
  DesktopDriver,
  DesktopDriverKind,
  DesktopError,
  DesktopErrorCode,
  DesktopInfo,
  DesktopOperation,
  DesktopRunResult,
  DesktopSelection,
  DesktopSelectionInput,
  DesktopSessionOptions,
  DesktopToolPresence,
  WmctrlWindowDesktop,
} from "./desktop-session"
export {
  parseGVariantScalar,
  readFileStat,
  verifyAction,
  verifyDbusProperty,
  verifyFieldValue,
  verifyFileStat,
  verifyWindowFocus,
} from "./verify"
export type {
  ActionEvidence,
  DbusPropertyReadback,
  DbusPropertyRunner,
  FileStatExpectation,
  FileStatReadback,
  VerificationResult,
  VerifyActionInput,
  VerifyStatus,
  WindowIdentity,
} from "./verify"
export { createProviders, SemanticProvider } from "./providers"
export { EntitlementGate, createEntitlementGate, defaultEntitlementGate } from "../cua/entitlements"
export { CuaLiveView, LIVE_VIEW_CAPABILITY } from "../cua/live-view"
export { DefaultComputerUseRouter, DEFAULT_ROUTING_WEIGHTS } from "./router"
export { ComputerUseService, DEFAULT_COMPUTER_USE_SETTINGS, defaultComputerUseSettingsFile } from "./service"
export {
  CLOSE_GUARD_DISTANCE_PX,
  KNOWN_CLOSE_POINT_1080P,
  TITLE_BAR_BAN_X_PX,
  TITLE_BAR_BAN_Y_PX,
  checkCloseGuard,
  checkTitleBarBan,
  findKnownClosePoints,
  isTitleBarPoint,
  isTitleBarTarget,
  isWindowManagementIntent,
  windowManagementFallback,
} from "./window-safety"
export { validateGroundedPoint } from "./providers"
