import type { useLanguage } from "@/context/language"
import { PACK_MAX_BYTES, PACK_MAX_ITEMS, type PackIssue } from "./marketplace-pack"

type Language = ReturnType<typeof useLanguage>

/** Map a validation issue to typed English copy. */
export function packIssueMessage(language: Language, issue: PackIssue): string {
  const key = issueKey(issue)
  return language.t(key as Parameters<typeof language.t>[0], issueParams(issue))
}

function issueParams(issue: PackIssue): Record<string, string> | undefined {
  if (issue.code === "too-large") return { size: `${Math.round(PACK_MAX_BYTES / 1024)} KB` }
  if (issue.code === "too-many-items") return { count: String(PACK_MAX_ITEMS) }
  if (issue.code === "secret") return { field: issue.path || "pack" }
  if (issue.code === "unsupported-scope" || issue.code === "scope-not-declared") {
    return { scope: issue.detail ?? issue.path }
  }
  if (issue.code === "duplicate-id" || issue.code === "duplicate-name") {
    return { name: issue.detail ?? issue.path }
  }
  if (issue.code === "missing-field" || issue.code === "invalid-field" || issue.code === "unknown-field") {
    return { field: issue.path || "pack" }
  }
  return undefined
}

function issueKey(issue: PackIssue): string {
  switch (issue.code) {
    case "invalid-json":
      return "ops.marketplace.error.invalidJson"
    case "too-large":
      return "ops.marketplace.error.tooLarge"
    case "not-object":
      return "ops.marketplace.error.notObject"
    case "unsupported-format":
      return "ops.marketplace.error.format"
    case "missing-field":
      return "ops.marketplace.error.missingField"
    case "invalid-field":
      return "ops.marketplace.error.invalidField"
    case "unknown-field":
      return "ops.marketplace.error.unknownField"
    case "too-many-items":
      return "ops.marketplace.error.tooManyItems"
    case "empty-pack":
      return "ops.marketplace.error.emptyPack"
    case "duplicate-id":
      return "ops.marketplace.error.duplicateID"
    case "duplicate-name":
      return "ops.marketplace.error.duplicateName"
    case "unsafe-name":
      return "ops.marketplace.error.unsafeName"
    case "secret":
      return "ops.marketplace.error.secret"
    case "scope-not-declared":
      return "ops.marketplace.error.scopeNotDeclared"
    case "unsupported-scope":
      return "ops.marketplace.error.unsupportedScope"
    case "bridge-not-allowed":
      return "ops.marketplace.error.bridge"
  }
}

export function packFilename(name: string, kind: "recipe" | "superskill", library: boolean): string {
  const slug =
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || kind
  return `omnia-${kind}${library ? "s" : ""}-${slug}.json`
}

export function downloadPackJSON(filename: string, value: string): void {
  const url = URL.createObjectURL(new Blob([value], { type: "application/json" }))
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export async function copyPackJSON(value: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    const ok = await navigator.clipboard.writeText(value).then(
      () => true,
      () => false,
    )
    if (ok) return true
  }
  if (typeof document === "undefined") return false
  const textarea = document.createElement("textarea")
  textarea.value = value
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.opacity = "0"
  textarea.style.pointerEvents = "none"
  document.body.appendChild(textarea)
  textarea.select()
  const copied = document.execCommand("copy")
  document.body.removeChild(textarea)
  return copied
}
