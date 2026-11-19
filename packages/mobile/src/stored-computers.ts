// Durable desktop list shared with the setup UI owner.
//
// Storage schema (localStorage "omnia.mobile.computers"), most-recent-first,
// max 5:
//   { id, label, link, lastConnected, computerId?, token?, relay?, linkId?,
//     privateKeyJwk?, publicKeyJwk? }
//
// The UI-required fields (id/label/link/lastConnected) are the contract: id
// is stable per desktop (lan:{url} / remote:{id} / claim:{computerId}), link
// always validates via parsePairingPayload, and extra credential fields ride
// alongside for stored-claim reconnect (the UI ignores them). One-time claim
// codes are never stored as-is: a claimed desktop is remembered under a
// reusable placeholder link for the same relay+linkId.

import { parsePairingPayload, pairingLink, type Pairing } from "./transport"

export const COMPUTERS_KEY = "omnia.mobile.computers"
export const MAX_COMPUTERS = 5
const PLACEHOLDER_CODE = "0000-0000"

export interface StoredComputer {
  readonly id: string
  readonly label: string
  readonly link: string
  readonly lastConnected: number
  readonly computerId?: string
  readonly token?: string
  readonly relay?: string
  readonly linkId?: string
  readonly privateKeyJwk?: JsonWebKey
  readonly publicKeyJwk?: JsonWebKey
}

function storage(): Storage | undefined {
  try {
    if (typeof localStorage === "undefined") return undefined
    return localStorage
  } catch {
    return undefined
  }
}

function isValidEntry(value: unknown): value is StoredComputer {
  try {
    if (typeof value !== "object" || value === null) return false
    const candidate = value as Record<string, unknown>
    if (typeof candidate.id !== "string" || candidate.id.length === 0) return false
    if (typeof candidate.link !== "string" || candidate.link.length === 0) return false
    if (typeof candidate.label !== "string") return false
    if (typeof candidate.lastConnected !== "number" || !Number.isFinite(candidate.lastConnected)) return false
    if (parsePairingPayload(candidate.link) === undefined) return false
    return true
  } catch {
    return false
  }
}

function hasClaimCredential(value: StoredComputer): boolean {
  return (
    typeof value.computerId === "string" &&
    value.computerId.length > 0 &&
    typeof value.token === "string" &&
    value.token.length > 0 &&
    typeof value.relay === "string" &&
    value.relay.length > 0 &&
    typeof value.linkId === "string" &&
    value.linkId.length > 0 &&
    typeof value.privateKeyJwk === "object" &&
    value.privateKeyJwk !== null
  )
}

export function readStoredComputers(): StoredComputer[] {
  try {
    const store = storage()
    if (!store) return []
    const raw = store.getItem(COMPUTERS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const valid = parsed.filter(isValidEntry)
    valid.sort((a, b) => b.lastConnected - a.lastConnected)
    return valid.slice(0, MAX_COMPUTERS)
  } catch {
    return []
  }
}

function writeComputers(list: StoredComputer[]): StoredComputer[] {
  const next = [...list]
    .sort((a, b) => b.lastConnected - a.lastConnected)
    .slice(0, MAX_COMPUTERS)
  try {
    storage()?.setItem(COMPUTERS_KEY, JSON.stringify(next))
  } catch {
    // Storage may be unavailable; pairing still works for this session.
  }
  return next
}

function upsertComputer(entry: StoredComputer): StoredComputer[] {
  if (!isValidEntry(entry)) return readStoredComputers()
  const rest = readStoredComputers().filter((item) => item.id !== entry.id)
  return writeComputers([{ ...entry }, ...rest])
}

export function computerIdForPairing(pairing: Pairing, computerId?: string): string | undefined {
  if (pairing.kind === "lan") return `lan:${pairing.url}`
  if (pairing.kind === "remote") return `remote:${pairing.id}`
  if (computerId) return `claim:${computerId}`
  return `claim:${pairing.relay}:${pairing.linkId}`
}

export function labelForPairing(pairing: Pairing): string {
  if (pairing.kind === "lan") {
    try {
      const host = new URL(pairing.url).hostname
      if (host) return host
    } catch {
      // Fall through to the generic label.
    }
  }
  if (pairing.kind === "remote") return `Desktop ${pairing.id.slice(-4)}`
  return "Desktop"
}

/** Reusable placeholder link for a claimed desktop. The code is never the
 * one-time code; reconnects use the stored credential internally. */
export function claimReuseLink(relay: string, linkId: string): string {
  return `${relay.replace(/\/+$/, "")}/pair/${encodeURIComponent(PLACEHOLDER_CODE)}?link=${encodeURIComponent(linkId)}`
}

export function findStoredClaim(relay: string, linkId: string): StoredComputer | undefined {
  return readStoredComputers().find(
    (item) => item.relay === relay && item.linkId === linkId && hasClaimCredential(item),
  )
}

export function findStoredComputerById(id: string): StoredComputer | undefined {
  return readStoredComputers().find((item) => item.id === id)
}

export interface ClaimCredentialFields {
  readonly computerId: string
  readonly token: string
  readonly relay: string
  readonly linkId: string
  readonly privateKeyJwk: JsonWebKey
  readonly publicKeyJwk?: JsonWebKey
  readonly label?: string
}

export function saveClaimComputer(credential: ClaimCredentialFields): StoredComputer[] {
  const link = claimReuseLink(credential.relay, credential.linkId)
  if (parsePairingPayload(link) === undefined) return readStoredComputers()
  const entry: StoredComputer = {
    id: `claim:${credential.computerId}`,
    label: credential.label && credential.label.length > 0 ? credential.label : "Desktop",
    link,
    lastConnected: Date.now(),
    computerId: credential.computerId,
    token: credential.token,
    relay: credential.relay,
    linkId: credential.linkId,
    privateKeyJwk: credential.privateKeyJwk,
    ...(credential.publicKeyJwk === undefined ? {} : { publicKeyJwk: credential.publicKeyJwk }),
  }
  return upsertComputer(entry)
}

export function savePairingComputer(pairing: Pairing): StoredComputer[] {
  if (pairing.kind === "claim") return readStoredComputers()
  const id = computerIdForPairing(pairing)
  if (!id) return readStoredComputers()
  const previous = findStoredComputerById(id)
  const entry: StoredComputer = {
    id,
    label: previous?.label ?? labelForPairing(pairing),
    link: pairingLink(pairing),
    lastConnected: Date.now(),
  }
  if (!isValidEntry(entry)) return readStoredComputers()
  return upsertComputer(entry)
}

export function touchStoredComputer(id: string): StoredComputer[] {
  const current = findStoredComputerById(id)
  if (!current) return readStoredComputers()
  return upsertComputer({ ...current, lastConnected: Date.now() })
}

export function removeStoredComputer(id: string): StoredComputer[] {
  const next = readStoredComputers().filter((item) => item.id !== id)
  return writeComputers(next)
}

export function clearStoredComputers(): void {
  try {
    storage()?.removeItem(COMPUTERS_KEY)
  } catch {
    // Ignore unavailable storage.
  }
}

export function listComputers(): StoredComputer[] {
  return readStoredComputers()
}
