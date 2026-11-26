// The desktop bundles its own Omnia server instead of depending on the
// hosted control plane. This module owns the loopback identity of that
// server, the legacy URL it replaces, and the helpers that advertise the
// addresses a phone can pair with.
//
// The sidecar (src/main/sidecar.ts, a utilityProcess fork) starts this
// server with the sidecar password as its bearer token, discovery off, and
// `oc://renderer` as its only renderer origin. The main process points the
// opencode sidecar's agent tools at it through OMNIA_SERVER_URL/TOKEN.
//
// Remote access is opt-in only: the server binds loopback unless an explicit
// public origin is configured (OMNIA_PUBLIC_URL or the settings toggle), in
// which case it binds all interfaces with token auth still enforced.

import { networkInterfaces } from "node:os"

/** Loopback-only by default: the bundled server is never public unless opted in. */
export const BUNDLED_OMNIA_HOST = "127.0.0.1"
/** Fixed loopback port, so the default control-plane URL is a stable constant. */
export const BUNDLED_OMNIA_PORT = 18787
export const BUNDLED_OMNIA_URL = `http://${BUNDLED_OMNIA_HOST}:${BUNDLED_OMNIA_PORT}`

/** The hosted control plane this deployment used before the server was bundled. */
export const LEGACY_CONTROL_PLANE_URL = "https://omnia.openfoodpantry.org"

/** True when a stored URL is the pre-bundle hosted control plane. */
export function isLegacyControlPlaneUrl(value: unknown): boolean {
  if (typeof value !== "string") return false
  return value.trim().replace(/\/+$/, "") === LEGACY_CONTROL_PLANE_URL
}

function isTailscaleAddress(value: string): boolean {
  const octets = value.split(".").map(Number)
  if (octets.length !== 4 || !octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)) {
    return false
  }
  // Tailscale hands out 100.64.0.0/10 (CGNAT range). Anything there is the
  // tailnet, not the public internet.
  return octets[0] === 100 && (octets[1] ?? 0) >= 64 && (octets[1] ?? 0) <= 127
}

/**
 * Tailscale IPs on this machine, if any. No code on our side routes over the
 * tailnet: the phone signaling server already binds 0.0.0.0, so advertising
 * the 100.x address is what turns the LAN omnia:// flow into a from-anywhere
 * flow. Empty when Tailscale is not running.
 */
export function tailscaleAddresses(): string[] {
  const found: string[] = []
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue
      if (isTailscaleAddress(entry.address)) found.push(entry.address)
    }
  }
  return [...new Set(found)]
}

/** The first LAN address, preferring the Wi-Fi/Ethernet interface. */
export function lanAddress(): string | undefined {
  const interfaces = networkInterfaces()
  const preferred = ["en0", "en1", "eth0", "wlan0"]
  for (const name of preferred) {
    const address = interfaces[name]?.find((entry) => entry.family === "IPv4" && !entry.internal)
    if (address) return address.address
  }
  for (const entries of Object.values(interfaces)) {
    const address = entries?.find((entry) => entry.family === "IPv4" && !entry.internal)
    if (address) return address.address
  }
  return undefined
}

/** A host plain http is honest on: loopback, LAN, or tailnet. */
export function isPrivateHost(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "")
  if (name.length === 0) return false
  if (name === "localhost" || name === "::1" || name.endsWith(".localhost")) return true
  if (name.endsWith(".local")) return true
  if (!name.includes(".") && !name.includes(":")) return true
  const octets = name.split(".").map(Number)
  if (octets.length === 4 && octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)) {
    if (octets[0] === 10 || octets[0] === 127) return true
    if (octets[0] === 100 && (octets[1] ?? 0) >= 64 && (octets[1] ?? 0) <= 127) return true
    if (octets[0] === 192 && octets[1] === 168) return true
    if (octets[0] === 169 && octets[1] === 254) return true
    if (octets[0] === 172 && octets[1] !== undefined && octets[1] >= 16 && octets[1] <= 31) return true
    return false
  }
  if (name.includes(":")) return /^(fe80|fc|fd)/i.test(name)
  return false
}

/**
 * Validate an operator-supplied public origin (opt-in remote expose). https is
 * required on the open internet; plain http stays allowed on loopback, LAN,
 * and tailnet addresses, where the network itself carries the privacy.
 */
export function normalizePublicUrl(input: string): string {
  const trimmed = input.trim()
  if (trimmed.length === 0) throw new Error("Enter the public URL this computer is reachable at.")
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error("That public URL is not a valid URL.")
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("The public URL must use https:// (http:// is allowed only for local or LAN addresses).")
  }
  if (url.protocol === "http:" && !isPrivateHost(url.hostname)) {
    throw new Error("Use an https:// public URL. Plain http:// is allowed only for local or LAN addresses.")
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error("The public URL must not include a username or password.")
  }
  return url.origin
}

export type OmniaSidecarConfig = {
  port: number
  host: string
  /** Public origin when remote expose is opted in; undefined keeps loopback only. */
  publicUrl?: string
  /** Binds beyond loopback on explicit opt-in only; token auth stays enforced. */
  allowRemote?: boolean
  /** Store file backing the enterprise runtime required for a remote bind. */
  enterpriseFile?: string
}

export type PairingAddressKind = "loopback" | "lan" | "tailscale" | "public"

export interface PairingAddress {
  readonly kind: PairingAddressKind
  readonly url: string
}

/**
 * Every address a phone can pair with, in display order: loopback first
 * (same-machine clients), then LAN, then each tailnet address, then the
 * public origin when remote expose is on. Callers turn each into an
 * omnia:// link with the one-time signaling token.
 */
export function pairingAddresses(input: { port: number; lan?: string; publicUrl?: string }): PairingAddress[] {
  const addresses: PairingAddress[] = [{ kind: "loopback", url: `http://127.0.0.1:${input.port}` }]
  if (input.lan !== undefined && input.lan.length > 0) {
    addresses.push({ kind: "lan", url: `http://${input.lan}:${input.port}` })
  }
  for (const ip of tailscaleAddresses()) {
    addresses.push({ kind: "tailscale", url: `http://${ip}:${input.port}` })
  }
  if (input.publicUrl !== undefined && input.publicUrl.length > 0) {
    addresses.push({ kind: "public", url: input.publicUrl.replace(/\/+$/, "") })
  }
  return addresses
}
