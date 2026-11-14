// Durable permission leases. A lease is a user-granted, expiring allowance for
// a set of Omnia scopes, optionally bound to one computer and application. The
// gate consults the store on every decision, so expiry and one-shot use hold
// server-side even when no UI is open.
//
// Storage is a single JSON document at ~/.local/share/omnia/leases.json with
// the same owner-only, atomic, symlink-refusing discipline as the other Omnia
// stores. Consume is a synchronous read-modify-write: in one server process the
// decrement is atomic before the action is allowed, so a one-shot lease cannot
// be spent twice.
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { randomUUID } from "node:crypto"
import { isOmniaScope, type OmniaScope } from "../permissions"

export const LEASE_LIMITS = {
  maxLeases: 500,
  minTtlSeconds: 1,
  maxTtlSeconds: 86_400,
  defaultTtlSeconds: 300,
  maxUses: 1000,
} as const

const LEASE_SCOPES = new Set(["SECRETS"])

export interface Lease {
  readonly id: string
  readonly scopes: readonly OmniaScope[]
  readonly computerId?: string
  readonly app?: string
  readonly ttlSeconds: number
  readonly expiresAt: number
  readonly usesRemaining?: number
  readonly oneShot: boolean
  readonly createdAt: number
  readonly createdBy: string
  readonly revokedAt?: number
  readonly revokedBy?: string
  readonly lastUsedAt?: number
}

export type LeaseState = "active" | "expired" | "revoked" | "consumed"

export interface LeaseCreateInput {
  readonly scopes: readonly OmniaScope[]
  readonly computerId?: string
  readonly app?: string
  readonly ttlSeconds?: number
  readonly usesRemaining?: number
  readonly oneShot?: boolean
  readonly createdBy?: string
}

export interface LeaseAuthorizationInput {
  readonly scopes: readonly OmniaScope[]
  readonly leaseId?: string
  readonly computerId?: string
  readonly app?: string
  readonly now?: number
}

export type LeaseAuthorization =
  | { readonly matched: true; readonly lease: Lease }
  | { readonly matched: false; readonly reason: string }

interface LeaseFile {
  readonly version: 1
  readonly leases: readonly Lease[]
}

export class LeaseError extends Error {
  readonly code = "lease_error"

  constructor(message: string) {
    super(message)
    this.name = "LeaseError"
  }
}

export function defaultLeasesFile(): string {
  return join(homedir(), ".local", "share", "omnia", "leases.json")
}

export function leaseState(lease: Lease, now = Date.now()): LeaseState {
  if (lease.revokedAt !== undefined) return "revoked"
  if (lease.expiresAt <= now) return "expired"
  if (lease.usesRemaining !== undefined && lease.usesRemaining <= 0) return "consumed"
  return "active"
}

export class LeaseStore {
  readonly file: string
  private readonly now: () => number
  private readonly allowSecrets: boolean

  constructor(options: { file?: string; now?: () => number; allowSecrets?: boolean } = {}) {
    this.file = options.file ?? process.env.OMNIA_LEASES_FILE ?? defaultLeasesFile()
    this.now = options.now ?? Date.now
    this.allowSecrets = options.allowSecrets === true
  }

  create(input: LeaseCreateInput): Lease {
    const scopes = [...new Set(input.scopes)]
    if (scopes.length === 0) throw new LeaseError("A lease needs at least one scope.")
    if (scopes.some((scope) => !isOmniaScope(scope))) throw new LeaseError("A lease contains an unknown scope.")
    if (!this.allowSecrets && scopes.some((scope) => LEASE_SCOPES.has(scope))) {
      throw new LeaseError("SECRETS cannot be leased by default.")
    }
    const ttlSeconds = input.ttlSeconds ?? LEASE_LIMITS.defaultTtlSeconds
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < LEASE_LIMITS.minTtlSeconds || ttlSeconds > LEASE_LIMITS.maxTtlSeconds) {
      throw new LeaseError(`A lease TTL must be between ${LEASE_LIMITS.minTtlSeconds} and ${LEASE_LIMITS.maxTtlSeconds} seconds.`)
    }
    const oneShot = input.oneShot === true
    const usesRemaining = oneShot ? 1 : input.usesRemaining
    if (usesRemaining !== undefined && (!Number.isInteger(usesRemaining) || usesRemaining < 1 || usesRemaining > LEASE_LIMITS.maxUses)) {
      throw new LeaseError(`A lease use count must be between 1 and ${LEASE_LIMITS.maxUses}.`)
    }
    const existing = this.read() ?? { version: 1 as const, leases: [] }
    if (existing.leases.length >= LEASE_LIMITS.maxLeases) {
      throw new LeaseError(`At most ${LEASE_LIMITS.maxLeases} leases can exist.`)
    }
    const now = this.now()
    const lease: Lease = {
      id: `lease_${now.toString(36)}_${randomUUID()}`,
      scopes,
      ...(input.computerId === undefined || input.computerId.length === 0 ? {} : { computerId: input.computerId }),
      ...(input.app === undefined || input.app.trim().length === 0 ? {} : { app: input.app.trim() }),
      ttlSeconds,
      expiresAt: now + ttlSeconds * 1000,
      ...(usesRemaining === undefined ? {} : { usesRemaining }),
      oneShot,
      createdAt: now,
      createdBy: input.createdBy?.trim() || "operator",
    }
    this.write({ version: 1, leases: [...existing.leases, lease] })
    return lease
  }

  list(): Lease[] {
    const parsed = this.read()
    return [...(parsed?.leases ?? [])].sort((left, right) => right.createdAt - left.createdAt)
  }

  get(id: string): Lease | undefined {
    return this.list().find((lease) => lease.id === id)
  }

  revoke(id: string, revokedBy = "operator"): boolean {
    const parsed = this.read()
    if (parsed === undefined) return false
    if (!parsed.leases.some((lease) => lease.id === id)) return false
    const now = this.now()
    this.write({
      version: 1,
      leases: parsed.leases.map((lease) =>
        lease.id === id ? { ...lease, revokedAt: now, revokedBy: revokedBy.trim() || "operator" } : lease,
      ),
    })
    return true
  }

  prune(): number {
    const parsed = this.read()
    if (parsed === undefined) return 0
    const now = this.now()
    const kept = parsed.leases.filter((lease) => leaseState(lease, now) === "active")
    const removed = parsed.leases.length - kept.length
    if (removed > 0) this.write({ version: 1, leases: kept })
    return removed
  }

  authorize(input: LeaseAuthorizationInput): LeaseAuthorization {
    const now = input.now ?? this.now()
    const parsed = this.read()
    if (parsed === undefined) return { matched: false, reason: "no_lease_store" }
    const requested = [...new Set(input.scopes)]
    if (!this.allowSecrets && requested.some((scope) => LEASE_SCOPES.has(scope))) {
      return { matched: false, reason: "secrets_not_leased" }
    }
    const candidate =
      input.leaseId === undefined
        ? parsed.leases
            .filter((lease) => this.matches(lease, requested, input, now))
            .sort((left, right) => left.createdAt - right.createdAt)[0]
        : parsed.leases.find((lease) => lease.id === input.leaseId)
    if (candidate === undefined) return { matched: false, reason: input.leaseId === undefined ? "no_matching_lease" : "unknown_lease" }
    if (!this.matches(candidate, requested, input, now)) {
      return { matched: false, reason: `lease_${leaseState(candidate, now)}` }
    }
    // The write happens before the caller is told the lease matched. If it
    // fails, the action falls back to a normal permission decision rather than
    // spending a use that was never recorded.
    const next = candidate.usesRemaining === undefined
      ? { ...candidate, lastUsedAt: now }
      : { ...candidate, lastUsedAt: now, usesRemaining: candidate.usesRemaining - 1 }
    try {
      this.write({
        version: 1,
        leases: parsed.leases.map((lease) => (lease.id === candidate.id ? next : lease)),
      })
    } catch {
      return { matched: false, reason: "lease_store_unavailable" }
    }
    return { matched: true, lease: next }
  }

  private matches(
    lease: Lease,
    scopes: readonly OmniaScope[],
    input: LeaseAuthorizationInput,
    now: number,
  ): boolean {
    if (leaseState(lease, now) !== "active") return false
    if (!scopes.every((scope) => lease.scopes.includes(scope))) return false
    if (lease.computerId !== undefined && lease.computerId !== input.computerId) return false
    if (lease.app !== undefined) {
      if (input.app === undefined) return false
      if (lease.app.trim().toLowerCase() !== input.app.trim().toLowerCase()) return false
    }
    return true
  }

  private read(): LeaseFile | undefined {
    const stat = lstatSync(this.file, { throwIfNoEntry: false })
    if (stat === undefined || !stat.isFile() || stat.isSymbolicLink()) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8"))
    } catch {
      return undefined
    }
    if (typeof parsed !== "object" || parsed === null || (parsed as { version?: unknown }).version !== 1) return undefined
    const leases = (parsed as { leases?: unknown }).leases
    if (!Array.isArray(leases)) return undefined
    return { version: 1, leases: leases.filter(isLease) }
  }

  private write(file: LeaseFile): void {
    if (lstatSync(this.file, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
      throw new LeaseError(`Refusing to write ${this.file} through a symlink.`)
    }
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const temporary = join(dirname(this.file), `.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`)
    try {
      writeFileSync(temporary, JSON.stringify(file, null, 2), { mode: 0o600, flag: "wx" })
      chmodSync(temporary, 0o600)
      renameSync(temporary, this.file)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
}

function isLease(value: unknown): value is Lease {
  if (typeof value !== "object" || value === null) return false
  const lease = value as Record<string, unknown>
  return (
    typeof lease.id === "string" &&
    lease.id.length > 0 &&
    Array.isArray(lease.scopes) &&
    lease.scopes.every((scope) => typeof scope === "string") &&
    typeof lease.ttlSeconds === "number" &&
    Number.isFinite(lease.ttlSeconds) &&
    typeof lease.expiresAt === "number" &&
    Number.isFinite(lease.expiresAt) &&
    typeof lease.oneShot === "boolean" &&
    typeof lease.createdAt === "number" &&
    Number.isFinite(lease.createdAt) &&
    typeof lease.createdBy === "string"
  )
}
