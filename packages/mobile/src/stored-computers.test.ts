import { afterEach, describe, expect, test } from "bun:test"
import {
  claimReuseLink,
  findStoredClaim,
  listComputers,
  readStoredComputers,
  removeStoredComputer,
  saveClaimComputer,
  savePairingComputer,
  touchStoredComputer,
  COMPUTERS_KEY,
} from "./stored-computers"
import { parsePairingPayload } from "./transport"
import { createSigningIdentity } from "./remote-signing"
import { exportPrivateKeyJwk } from "./remote-signing"

function installMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}))
  const store = {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
    clear: () => map.clear(),
    __map: map,
  }
  Object.defineProperty(globalThis, "localStorage", {
    value: store,
    configurable: true,
    writable: true,
  })
  return store
}

afterEach(() => {
  // Keep test isolation; other suites do not depend on storage.
  try {
    delete (globalThis as Record<string, unknown>).localStorage
  } catch {
    // Ignore.
  }
})

describe("stored desktops", () => {
  test("claim credential round-trips without storing the one-time code", async () => {
    installMemoryStorage()
    const identity = await createSigningIdentity()
    const privateKeyJwk = await exportPrivateKeyJwk(identity.privateKey)
    const relay = "https://relay.test"
    const linkId = "Lk9d2fQ1s7Vx4mNp8RtY6bWc"
    const saved = saveClaimComputer({
      computerId: "computer-1",
      token: "token-1",
      relay,
      linkId,
      privateKeyJwk,
      publicKeyJwk: identity.publicKey,
      label: "Studio",
    })
    expect(saved).toHaveLength(1)
    expect(saved[0]!.id).toBe("claim:computer-1")
    expect(saved[0]!.link).toBe(claimReuseLink(relay, linkId))
    expect(saved[0]!.link).not.toContain("ABCD-EFGH")
    expect(parsePairingPayload(saved[0]!.link)).toMatchObject({ kind: "claim", relay, linkId })

    const stored = (globalThis as unknown as { localStorage: Storage }).localStorage.getItem(COMPUTERS_KEY)!
    const raw = JSON.parse(stored) as Array<Record<string, unknown>>
    expect(raw[0]).toMatchObject({ id: "claim:computer-1", label: "Studio" })
    expect(raw[0]!.link).toBe(saved[0]!.link)

    const found = findStoredClaim(relay, linkId)
    expect(found?.computerId).toBe("computer-1")
    expect(found?.token).toBe("token-1")
    expect(listComputers()).toHaveLength(1)
  })

  test("lan pairing saves a reusable link row and bumps on reconnect", () => {
    installMemoryStorage()
    const pairing = parsePairingPayload("omnia://pair?v=1&url=http%3A%2F%2F192.168.1.2%3A4000&token=abc")!
    const first = savePairingComputer(pairing)
    expect(first[0]!.id).toBe("lan:http://192.168.1.2:4000")
    expect(parsePairingPayload(first[0]!.link)).toMatchObject({ kind: "lan" })
    const before = first[0]!.lastConnected
    const touched = touchStoredComputer(first[0]!.id)
    expect(touched[0]!.id).toBe(first[0]!.id)
    expect(touched[0]!.lastConnected).toBeGreaterThanOrEqual(before)
  })

  test("keeps max 5 most-recent-first and drops invalid entries without throwing", () => {
    const relay = "https://relay.test"
    const linkId = "Lk9d2fQ1s7Vx4mNp8RtY6bWc"
    installMemoryStorage({
      [COMPUTERS_KEY]: JSON.stringify([
        { id: "bad-1", label: "Bad", link: "not a link", lastConnected: 999 },
        { id: "bad-2", label: 42, link: 42, lastConnected: "now" },
        { id: "lan:http://192.168.1.2:4000", label: "Mac", link: "omnia://pair?v=1&url=http%3A%2F%2F192.168.1.2%3A4000&token=abc", lastConnected: 1 },
      ]),
    })
    const read = readStoredComputers()
    expect(read.map((entry) => entry.id)).toEqual(["lan:http://192.168.1.2:4000"])

    for (let index = 0; index < 6; index += 1) {
      const pairing = parsePairingPayload(
        `omnia://pair?v=1&url=${encodeURIComponent(`http://10.0.0.${index}:4000`)}&token=t${index}`,
      )!
      savePairingComputer(pairing)
    }
    const capped = readStoredComputers()
    expect(capped).toHaveLength(5)
    expect(capped[0]!.link).toContain("10.0.0.5")
    expect(removeStoredComputer(capped[0]!.id)).toHaveLength(4)
  })
})
