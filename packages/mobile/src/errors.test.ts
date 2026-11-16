import { describe, expect, test } from "bun:test"
import { friendlyError, isAuthError, isPermanentPairingError, stripURLs } from "./errors"

describe("friendlyError", () => {
  test("maps HTTP statuses", () => {
    expect(friendlyError(new Error("HTTP 400 Bad Request"))).toBe("The desktop rejected that request.")
    expect(friendlyError(new Error("HTTP 401 Unauthorized"))).toBe(
      "The desktop rejected the connection. Pair the phone again.",
    )
    expect(friendlyError(new Error("HTTP 403 Forbidden"))).toBe(
      "The desktop rejected the connection. Pair the phone again.",
    )
    expect(friendlyError(new Error("HTTP 404 Not Found"))).toBe("That session is no longer on the desktop.")
    expect(friendlyError(new Error("HTTP 429 Too Many Requests"))).toBe("The desktop is busy. Try again.")
    expect(friendlyError(new Error("HTTP 500 Internal Server Error"))).toBe("The desktop hit an error.")
  })

  test("uses the status attached by the SDK error wrapper", () => {
    const error = new Error("GET https://omnia.openfoodpantry.org/session → 401 Unauthorized", {
      cause: { status: 401 },
    })
    expect(friendlyError(error)).toBe("The desktop rejected the connection. Pair the phone again.")
  })

  test("maps network and transport failures", () => {
    expect(friendlyError(new Error("Failed to fetch"))).toBe("Could not reach your desktop.")
    expect(friendlyError(new Error("The WebRTC connection failed."))).toBe("Could not reach your desktop.")
    expect(friendlyError(new Error("The phone is not connected to the desktop."))).toBe(
      "Could not reach your desktop.",
    )
  })

  test("keeps the still-connecting message", () => {
    expect(friendlyError(new Error("Still connecting to your desktop."))).toBe(
      "Still connecting to your desktop.",
    )
  })

  test("keeps the local network permission message", () => {
    expect(
      friendlyError(
        new Error(
          "Local network access is required to reach your desktop. Allow it in system settings and try again.",
        ),
      ),
    ).toBe("Local network access is required to reach your desktop. Allow it in system settings and try again.")
  })

  test("never returns a URL, host, or signaling address", () => {
    const message = friendlyError(
      new Error(
        "Pairing with https://omnia.openfoodpantry.org/pair/abc on omnia.local:8080 over wss://relay.example.com/socket failed",
      ),
    )
    expect(message).not.toContain("http")
    expect(message).not.toContain("omnia.local")
    expect(message).not.toContain("omnia.openfoodpantry.org")
    expect(message).not.toContain("wss://")
    expect(message).not.toContain("relay.example.com")
    expect(message).not.toContain("signaling")
  })

  test("strips raw signaling URLs", () => {
    const message = friendlyError(new Error("The signaling URL wss://relay.example.com/socket is unavailable"))
    expect(message).not.toContain("wss://")
    expect(message).not.toContain("relay.example.com")
    expect(message).not.toContain("signaling")
  })

  test("falls back for empty and oversized errors", () => {
    expect(friendlyError(undefined)).toBe("Something went wrong.")
    expect(friendlyError(new Error("x".repeat(300)))).toBe("Something went wrong.")
  })
})

describe("stripURLs", () => {
  test("removes schemes, hosts, IPs, and localhost", () => {
    const message = stripURLs("connect to http://192.168.1.5:8080 or omnia.local or localhost:3000")
    expect(message).not.toContain("192.168.1.5")
    expect(message).not.toContain("omnia.local")
    expect(message).not.toContain("localhost")
    expect(message).not.toContain("http://")
  })
})

describe("error classification", () => {
  test("recognizes auth failures", () => {
    expect(isAuthError(new Error("SSE failed: 401 Unauthorized"))).toBe(true)
    expect(isAuthError(new Error("SSE failed: 403 Forbidden"))).toBe(true)
    expect(isAuthError({ status: 403 })).toBe(true)
    expect(isAuthError(new Error("SSE failed: 500 Internal Server Error"))).toBe(false)
  })

  test("stops retrying permanent pairing failures", () => {
    expect(isPermanentPairingError(new Error("This pairing link expired. Ask the desktop to show a new QR code."))).toBe(
      true,
    )
    expect(isPermanentPairingError(new Error("The desktop returned an invalid answer."))).toBe(true)
    expect(isPermanentPairingError(new Error("The WebRTC connection failed."))).toBe(false)
    expect(isPermanentPairingError(new Error("The pairing relay rejected the request (429)."))).toBe(false)
  })
})
