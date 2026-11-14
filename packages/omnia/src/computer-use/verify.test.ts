import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  parseGVariantScalar,
  readFileStat,
  verifyAction,
  verifyDbusProperty,
  verifyFieldValue,
  verifyFileStat,
  verifyWindowFocus,
} from "./verify"

describe("generic verifyAction", () => {
  test("verifies only when a post-action read matches", async () => {
    const result = await verifyAction({
      action: "set field",
      read: async () => "42",
      expect: (value) => value === "42",
    })
    expect(result.status).toBe("verified")
    expect(result.evidence[0]).toMatchObject({ kind: "readback", value: "42" })
  })

  test("reports the observed value when the read does not match", async () => {
    const result = await verifyAction({
      action: "set field",
      read: async () => "41",
      expect: (value) => value === "42",
    })
    expect(result.status).toBe("not_verified")
    expect(result.evidence[0]?.value).toBe("41")
  })

  test("treats an unreadable value as not verified, never a pass", async () => {
    expect(
      await verifyAction({ action: "read", read: async () => undefined, expect: () => true }),
    ).toMatchObject({ status: "not_verified" })
    expect(
      await verifyAction({
        action: "read",
        read: async () => {
          throw new Error("bus is gone")
        },
        expect: () => true,
      }),
    ).toMatchObject({ status: "not_verified" })
  })

  test("returns unsupported when the platform has no read-back", async () => {
    const result = await verifyAction({ action: "click", unsupportedReason: "no readback on this platform" })
    expect(result.status).toBe("unsupported")
    expect(result.reason).toContain("no readback")
  })
})

describe("typed verification probes", () => {
  test("window focus accepts the request title case-insensitively and rejects another title", async () => {
    const matched = await verifyWindowFocus({
      expected: "budget.ods",
      read: async () => ({ app: "LibreOffice Calc", title: "LibreOffice Calc — budget.ods" }),
    })
    expect(matched.status).toBe("verified")
    expect(matched.evidence[0]?.description).toContain("LibreOffice Calc")
    const missed = await verifyWindowFocus({
      expected: "budget.ods",
      read: async () => ({ app: "Dolphin", title: "Home" }),
    })
    expect(missed.status).toBe("not_verified")
  })

  test("field values compare exactly or by containment", async () => {
    expect(
      await verifyFieldValue({ expected: "hello", read: async () => "hello" }),
    ).toMatchObject({ status: "verified" })
    expect(
      await verifyFieldValue({ expected: "hello", read: async () => "hello world", mode: "contains" }),
    ).toMatchObject({ status: "verified" })
    expect(
      await verifyFieldValue({ expected: "hello", read: async () => "hello world" }),
    ).toMatchObject({ status: "not_verified" })
  })

  test("file stats verify existence, size, and hash", async () => {
    const directory = await mkdtemp(join(tmpdir(), "omnia-verify-"))
    const path = join(directory, "output.txt")
    try {
      await writeFile(path, "hello", { mode: 0o600 })
      const readback = await readFileStat(path, true)
      expect(readback).toMatchObject({ exists: true, size: 5 })
      expect(
        await verifyFileStat({ path, expectation: { exists: true, size: 5 } }),
      ).toMatchObject({ status: "verified" })
      expect(
        await verifyFileStat({ path, expectation: { exists: true, sha256: readback.sha256 } }),
      ).toMatchObject({ status: "verified" })
      expect(
        await verifyFileStat({ path, expectation: { size: 6 } }),
      ).toMatchObject({ status: "not_verified" })
      expect(
        await verifyFileStat({ path: join(directory, "missing"), expectation: { exists: false } }),
      ).toMatchObject({ status: "verified" })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("parses gdbus scalar output without pretending a failure is a value", () => {
    expect(parseGVariantScalar("(<'value'>,)")).toBe("value")
    expect(parseGVariantScalar("(true,)")).toBe("true")
    expect(parseGVariantScalar("(uint32 4,)")).toBe("4")
    expect(parseGVariantScalar("(objectpath '/org/x',)")).toBe("/org/x")
    expect(parseGVariantScalar("Error: org.freedesktop.DBus.Error.UnknownMethod")).toBeUndefined()
    expect(parseGVariantScalar("")).toBeUndefined()
  })

  test("DBus property verification reads the property through gdbus", async () => {
    const calls: string[][] = []
    const result = await verifyDbusProperty({
      service: "org.example",
      objectPath: "/org/example",
      interfaceName: "org.example.Window",
      property: "Title",
      expected: "budget.ods",
      runner: async (file, args) => {
        calls.push([file, ...args])
        return { stdout: "(<'budget.ods'>,)", stderr: "" }
      },
    })
    expect(result.status).toBe("verified")
    expect(calls[0]?.[0]).toBe("gdbus")
    expect(calls[0]).toContain("org.freedesktop.DBus.Properties.Get")
  })
})
