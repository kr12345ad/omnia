import { describe, expect, test } from "bun:test"
import { createHash, createPublicKey, verify } from "node:crypto"
import { createSigningIdentity, nextTimestamp, remoteRequestDigest, remoteRequestPath, signedHeaders } from "./remote-signing"

describe("phone remote signing", () => {
  test("signs the server's canonical digest with WebCrypto Ed25519", async () => {
    const identity = await createSigningIdentity()
    const body = JSON.stringify({ ok: true })
    const timestamp = nextTimestamp(0)
    const headers = await signedHeaders({
      token: "phone-token",
      computerId: "remote-phone",
      method: "POST",
      path: "/v1/computers/remote-phone/remote/results",
      privateKey: identity.privateKey,
      timestampMs: timestamp,
      body,
    })
    expect(headers.authorization).toBe("Bearer phone-token")
    expect(headers["x-omnia-key-id"]).toBe("remote-phone")
    expect(headers["x-omnia-timestamp"]).toBe(String(timestamp))

    const digest = [
      "POST",
      "/v1/computers/remote-phone/remote/results",
      String(timestamp),
      createHash("sha256").update(body).digest("hex"),
    ].join("\n")
    const signature = Buffer.from(headers["x-omnia-signature"]!, "base64")
    expect(signature).toHaveLength(64)
    expect(
      verify(
        null,
        Buffer.from(digest),
        createPublicKey({ key: identity.publicKey as unknown as import("node:crypto").JsonWebKey, format: "jwk" }),
        signature,
      ),
    ).toBe(true)
  })

  test("hashes an empty GET body and keeps timestamps monotonic", async () => {
    const digest = await remoteRequestDigest(
      "GET",
      "/v1/computers/remote-phone/remote/commands?wait=5000",
      1000,
    )
    expect(digest).toBe(
      [
        "GET",
        "/v1/computers/remote-phone/remote/commands?wait=5000",
        "1000",
        createHash("sha256").update("").digest("hex"),
      ].join("\n"),
    )
    expect(nextTimestamp(9_999_999_999_999)).toBeGreaterThan(9_999_999_999_999)
  })

  test("signs the path relative to a control-plane prefix", () => {
    expect(
      remoteRequestPath(
        "https://example.test/omnia/v1/computers/remote-phone/remote/commands?wait=1",
        "https://example.test/omnia",
      ),
    ).toBe("/v1/computers/remote-phone/remote/commands?wait=1")
    expect(remoteRequestPath("https://example.test/v1/health", "https://example.test")).toBe("/v1/health")
  })
})
