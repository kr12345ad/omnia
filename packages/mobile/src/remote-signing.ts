// The phone's remote runtime proves every command poll and result with an
// Ed25519 signature over the same canonical digest the server verifies. The
// private key stays on this device in localStorage as a JWK alongside the
// computerId/token so a claimed desktop reconnects without a new QR scan.

const encoder = new TextEncoder()

export interface SigningIdentity {
  readonly publicKey: JsonWebKey
  readonly privateKey: CryptoKey
}

export interface SignedRequestInput {
  readonly token: string
  readonly computerId: string
  readonly method: string
  readonly path: string
  readonly privateKey: CryptoKey
  readonly timestampMs: number
  readonly body?: string
}

export async function createSigningIdentity(): Promise<SigningIdentity> {
  if (crypto.subtle === undefined) {
    throw new Error("This phone cannot create the secure pairing key.")
  }
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
  return {
    publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
    privateKey: pair.privateKey,
  }
}

export async function exportPrivateKeyJwk(privateKey: CryptoKey): Promise<JsonWebKey> {
  if (crypto.subtle === undefined) {
    throw new Error("This phone cannot save the secure pairing key.")
  }
  return crypto.subtle.exportKey("jwk", privateKey)
}

export async function importPrivateKeyJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  if (crypto.subtle === undefined) {
    throw new Error("This phone cannot restore the secure pairing key.")
  }
  return crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, true, ["sign"])
}

export function nextTimestamp(last: number): number {
  return Math.max(Date.now(), last + 1)
}

/** The path the server signs: the URL path and query, relative to the relay. */
export function remoteRequestPath(url: string, baseUrl?: string): string {
  const parsed = new URL(url)
  const path = `${parsed.pathname}${parsed.search}`
  if (baseUrl === undefined || baseUrl.length === 0) return path
  try {
    const basePath = new URL(baseUrl).pathname.replace(/\/+$/, "")
    if (basePath.length > 0 && path.startsWith(basePath)) return path.slice(basePath.length) || "/"
  } catch {
    // A malformed base falls back to signing the full path.
  }
  return path
}

export async function remoteRequestDigest(
  method: string,
  path: string,
  timestampMs: number,
  body?: string,
): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(body ?? ""))
  return [method.toUpperCase(), path, String(timestampMs), hex(new Uint8Array(hash))].join("\n")
}

export async function signedHeaders(input: SignedRequestInput): Promise<Record<string, string>> {
  const digest = await remoteRequestDigest(input.method, input.path, input.timestampMs, input.body)
  const signature = await crypto.subtle.sign("Ed25519", input.privateKey, encoder.encode(digest))
  return {
    authorization: `Bearer ${input.token}`,
    "x-omnia-key-id": input.computerId,
    "x-omnia-timestamp": String(input.timestampMs),
    "x-omnia-signature": base64(new Uint8Array(signature)),
  }
}

function hex(value: Uint8Array): string {
  let result = ""
  for (const byte of value) result += byte.toString(16).padStart(2, "0")
  return result
}

function base64(value: Uint8Array): string {
  let binary = ""
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary)
}
