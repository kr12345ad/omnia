import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import {
  REMOTE_TUNNEL_ROUTE,
  ensureRemoteTunnelStarted,
  isRemoteTunnelEnabled,
  remoteTunnelStatus,
  remoteTunnelUrl,
  resetRemoteTunnelForTests,
  setRemoteTunnelClientFactory,
  stopRemoteTunnel,
} from "./remote-tunnel"

type FakeConnection = {
  close: () => Promise<void>
  closed: Promise<void>
  urls: Record<string, string | undefined>
}

function immediateConnection(url: string): FakeConnection {
  let release!: () => void
  return {
    close: async () => {
      release()
    },
    closed: new Promise<void>((resolve) => {
      release = resolve
    }),
    urls: { [REMOTE_TUNNEL_ROUTE]: url },
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for condition.")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

beforeEach(() => {
  resetRemoteTunnelForTests()
  delete process.env.OMNIA_REMOTE_TUNNEL
})

afterEach(async () => {
  await stopRemoteTunnel().catch(() => undefined)
  resetRemoteTunnelForTests()
  delete process.env.OMNIA_REMOTE_TUNNEL
})

describe("remote tunnel", () => {
  test("stays off unless opted in", async () => {
    const connect = mock(async () => immediateConnection("https://omnia.example.opentunnel.xyz"))
    setRemoteTunnelClientFactory(() => ({ tunnel: { connect } }) as never)
    expect(isRemoteTunnelEnabled()).toBe(false)
    await expect(ensureRemoteTunnelStarted("127.0.0.1:18787")).rejects.toThrow("not enabled")
    expect(connect).not.toHaveBeenCalled()
    expect(remoteTunnelStatus()).toBe("off")
  })

  test("attaches and publishes the route URL", async () => {
    process.env.OMNIA_REMOTE_TUNNEL = "1"
    const conn = immediateConnection("https://omnia.example.opentunnel.xyz")
    const connect = mock(async () => conn)
    const get = mock(async () => ({ id: "tunnel-1" }) as never)
    setRemoteTunnelClientFactory(() => ({ tunnel: { connect, get } }) as never)
    const url = await ensureRemoteTunnelStarted("127.0.0.1:18787")
    expect(url).toBe("https://omnia.example.opentunnel.xyz")
    expect(remoteTunnelUrl()).toBe("https://omnia.example.opentunnel.xyz")
    expect(remoteTunnelStatus()).toBe("ready")
    expect(connect).toHaveBeenCalledTimes(1)
    const routes = connect.mock.calls[0][0].routes as Record<string, string>
    expect(routes[REMOTE_TUNNEL_ROUTE]).toBe("127.0.0.1:18787")
  })

  test("late callers get the live URL without re-attaching", async () => {
    process.env.OMNIA_REMOTE_TUNNEL = "true"
    const connect = mock(async () => immediateConnection("https://omnia.example.opentunnel.xyz"))
    setRemoteTunnelClientFactory(() => ({ tunnel: { connect } }) as never)
    await ensureRemoteTunnelStarted("127.0.0.1:18787")
    await expect(ensureRemoteTunnelStarted("127.0.0.1:18787")).resolves.toBe(
      "https://omnia.example.opentunnel.xyz",
    )
    expect(connect).toHaveBeenCalledTimes(1)
  })

  test("retries transient failures, then attaches", async () => {
    process.env.OMNIA_REMOTE_TUNNEL = "on"
    const connect = mock(async () => {
      throw new Error("dial tcp: connection refused")
    })
    setRemoteTunnelClientFactory(() => ({ tunnel: { connect } }) as never)
    const pending = ensureRemoteTunnelStarted("127.0.0.1:18787")
    await waitFor(() => connect.mock.calls.length >= 2, 5000)
    await stopRemoteTunnel()
    await expect(pending).rejects.toThrow()
    expect(remoteTunnelStatus()).toBe("off")
  })

  test("fatal token errors stop without retrying", async () => {
    process.env.OMNIA_REMOTE_TUNNEL = "1"
    const fatal = Object.assign(new Error("bad token"), { code: "bad_token" })
    const connect = mock(async () => {
      throw fatal
    })
    setRemoteTunnelClientFactory(() => ({ tunnel: { connect } }) as never)
    await expect(ensureRemoteTunnelStarted("127.0.0.1:18787")).rejects.toBe(fatal)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(remoteTunnelStatus()).toBe("error")
    expect(remoteTunnelUrl()).toBeUndefined()
  })

  test("stop closes the connection and clears the URL", async () => {
    process.env.OMNIA_REMOTE_TUNNEL = "1"
    const conn = immediateConnection("https://omnia.example.opentunnel.xyz")
    const close = mock(conn.close)
    conn.close = close
    setRemoteTunnelClientFactory(() => ({ tunnel: { connect: async () => conn } }) as never)
    await ensureRemoteTunnelStarted("127.0.0.1:18787")
    await stopRemoteTunnel()
    expect(close).toHaveBeenCalled()
    expect(remoteTunnelUrl()).toBeUndefined()
    expect(remoteTunnelStatus()).toBe("off")
  })
})
