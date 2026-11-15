import { describe, expect, test } from "bun:test"
import { allowsRendererPermission, allowsRendererPermissionCheck } from "./permissions"

describe("renderer permissions", () => {
  test("allows audio-only media for a trusted renderer", () => {
    expect(allowsRendererPermission({ permission: "media", trusted: true, mediaTypes: ["audio"] })).toBe(true)
  })

  test("fails closed when media types are missing, empty, or include video", () => {
    expect(allowsRendererPermission({ permission: "media", trusted: true })).toBe(false)
    expect(allowsRendererPermission({ permission: "media", trusted: true, mediaTypes: [] })).toBe(false)
    expect(allowsRendererPermission({ permission: "media", trusted: true, mediaTypes: ["video"] })).toBe(false)
    expect(allowsRendererPermission({ permission: "media", trusted: true, mediaTypes: ["audio", "video"] })).toBe(false)
  })

  test("keeps the existing allow-list and denial list", () => {
    expect(allowsRendererPermission({ permission: "clipboard-sanitized-write", trusted: true })).toBe(true)
    expect(allowsRendererPermission({ permission: "notifications", trusted: true })).toBe(true)
    expect(allowsRendererPermission({ permission: "geolocation", trusted: true })).toBe(false)
    expect(allowsRendererPermission({ permission: "openExternal", trusted: true })).toBe(false)
  })

  test("denies every permission for an untrusted renderer", () => {
    expect(allowsRendererPermission({ permission: "notifications", trusted: false })).toBe(false)
    expect(allowsRendererPermission({ permission: "media", trusted: false, mediaTypes: ["audio"] })).toBe(false)
  })

  test("permission checks require an explicit audio media type", () => {
    expect(allowsRendererPermissionCheck({ permission: "media", trusted: true, mediaType: "audio" })).toBe(true)
    expect(allowsRendererPermissionCheck({ permission: "media", trusted: true, mediaType: "video" })).toBe(false)
    expect(allowsRendererPermissionCheck({ permission: "media", trusted: true, mediaType: "unknown" })).toBe(false)
    expect(allowsRendererPermissionCheck({ permission: "media", trusted: true })).toBe(false)
  })

  test("permission checks keep the existing renderer allow-list", () => {
    expect(allowsRendererPermissionCheck({ permission: "notifications", trusted: true })).toBe(true)
    expect(allowsRendererPermissionCheck({ permission: "geolocation", trusted: true })).toBe(false)
    expect(allowsRendererPermissionCheck({ permission: "notifications", trusted: false })).toBe(false)
  })
})
