import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LeaseStore, leaseState } from "./leases"

function tempDir() {
  return mkdtempSync(join(tmpdir(), "omnia-leases-"))
}

describe("lease store", () => {
  test("expiry holds server-side and survives a reload", () => {
    const dir = tempDir()
    const file = join(dir, "leases.json")
    let now = 1_000
    const store = new LeaseStore({ file, now: () => now })
    const lease = store.create({
      scopes: ["UI_CONTROL"],
      ttlSeconds: 60,
      createdBy: "operator",
    })
    expect(leaseState(lease, now)).toBe("active")
    expect(store.authorize({ scopes: ["UI_CONTROL"], leaseId: lease.id }).matched).toBe(true)

    now += 61_000
    expect(leaseState(store.get(lease.id)!, now)).toBe("expired")
    const expired = store.authorize({ scopes: ["UI_CONTROL"], leaseId: lease.id })
    expect(expired.matched).toBe(false)
    if (!expired.matched) expect(expired.reason).toBe("lease_expired")

    const reloaded = new LeaseStore({ file, now: () => now })
    expect(reloaded.authorize({ scopes: ["UI_CONTROL"], leaseId: lease.id }).matched).toBe(false)
    expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(1)
  })

  test("one-shot consumption is atomic: exactly one caller wins", async () => {
    const store = new LeaseStore({ file: join(tempDir(), "leases.json") })
    const lease = store.create({ scopes: ["UI_CONTROL"], ttlSeconds: 60, oneShot: true })
    const results = await Promise.all(
      Array.from({ length: 25 }, async () => store.authorize({ scopes: ["UI_CONTROL"], leaseId: lease.id })),
    )
    expect(results.filter((result) => result.matched)).toHaveLength(1)
    const remaining = store.get(lease.id)?.usesRemaining
    expect(remaining).toBe(0)
    expect(leaseState(store.get(lease.id)!)).toBe("consumed")
    expect(store.authorize({ scopes: ["UI_CONTROL"], leaseId: lease.id }).matched).toBe(false)
  })

  test("automatic matching respects scopes, computer, app, and revocation", () => {
    const store = new LeaseStore({ file: join(tempDir(), "leases.json") })
    const lease = store.create({
      scopes: ["FILES_WRITE"],
      computerId: "laptop",
      app: "LibreOffice",
      ttlSeconds: 60,
    })
    expect(store.authorize({ scopes: ["FILES_WRITE"], computerId: "desktop", app: "LibreOffice" }).matched).toBe(false)
    expect(store.authorize({ scopes: ["FILES_WRITE"], computerId: "laptop", app: "other" }).matched).toBe(false)
    expect(store.authorize({ scopes: ["FILES_WRITE", "SECRETS"], computerId: "laptop", app: "LibreOffice" }).matched).toBe(false)
    const matched = store.authorize({ scopes: ["FILES_WRITE"], computerId: "laptop", app: "libreoffice" })
    expect(matched.matched).toBe(true)
    expect(store.revoke(lease.id)).toBe(true)
    expect(store.authorize({ scopes: ["FILES_WRITE"], computerId: "laptop", app: "LibreOffice" }).matched).toBe(false)
  })

  test("SECRETS is refused unless the store explicitly allows it", () => {
    const dir = tempDir()
    const store = new LeaseStore({ file: join(dir, "leases.json") })
    expect(() => store.create({ scopes: ["SECRETS"], ttlSeconds: 60 })).toThrow("SECRETS")
    const permissive = new LeaseStore({ file: join(dir, "secrets.json"), allowSecrets: true })
    const lease = permissive.create({ scopes: ["SECRETS"], ttlSeconds: 60 })
    expect(lease.scopes).toEqual(["SECRETS"])
  })

  test("prune removes expired, revoked, and consumed leases", () => {
    const dir = tempDir()
    let now = 0
    const store = new LeaseStore({ file: join(dir, "leases.json"), now: () => now })
    const expired = store.create({ scopes: ["UI_READ"], ttlSeconds: 1 })
    const revoked = store.create({ scopes: ["UI_READ"], ttlSeconds: 60 })
    const consumed = store.create({ scopes: ["UI_READ"], ttlSeconds: 60, oneShot: true })
    store.revoke(revoked.id)
    store.authorize({ scopes: ["UI_READ"], leaseId: consumed.id })
    now = 2_000
    expect(store.prune()).toBe(3)
    expect(store.get(expired.id)).toBeUndefined()
  })
})
