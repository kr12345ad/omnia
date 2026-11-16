import { Capacitor, registerPlugin } from "@capacitor/core"

type LocalNetworkPlugin = {
  request(): Promise<{ granted: boolean }>
}

const LocalNetwork = registerPlugin<LocalNetworkPlugin>("LocalNetwork")

/**
 * Android 17 requires a runtime grant for LAN sockets. The WebView cannot ask
 * for it, so the setup and reconnect paths call this bridge first. On web and
 * older Android versions it is a no-op.
 */
export async function ensureLocalNetwork(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return true
  try {
    const result = await LocalNetwork.request()
    return result.granted !== false
  } catch {
    // A missing plugin or an older OS should not block the connection attempt;
    // the signaling request will surface the real error if the OS denies it.
    return true
  }
}
