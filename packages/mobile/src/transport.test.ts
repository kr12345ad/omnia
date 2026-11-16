import { describe, expect, test } from "bun:test"
import { MOBILE_SERVER_ORIGIN } from "./api"
import { WebRtcTransport } from "./transport"

class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = "open"
  send() {}
  close() {}
}

function fakeTransport() {
  const channel = new FakeChannel()
  const pc = { close() {} } as unknown as RTCPeerConnection
  const transport = new WebRtcTransport(pc, channel as unknown as RTCDataChannel, MOBILE_SERVER_ORIGIN)
  return { channel, transport }
}

describe("WebRtcTransport fetch interception", () => {
  test("intercepts the mobile server origin", async () => {
    const { channel, transport } = fakeTransport()
    channel.readyState = "connecting"
    await expect(transport.fetch(`${MOBILE_SERVER_ORIGIN}/session`)).rejects.toThrow(
      "The phone is not connected to the desktop.",
    )
  })

  test("passes another origin through to the global fetch", async () => {
    const { transport } = fakeTransport()
    const response = await transport.fetch("data:text/plain,hello")
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("hello")
  })
})
