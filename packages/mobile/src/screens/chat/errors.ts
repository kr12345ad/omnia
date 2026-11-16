import { friendlyError as baseFriendlyError } from "@/errors"

// Chat-specific failures that the shared mapper does not need to know about.
// Everything else — status codes, transport failures, "Still connecting",
// local-network denial — is owned by the shared mapper so the copy stays
// consistent across the app.
const known = new Set([
  "Could not copy to the clipboard.",
  "The model choice could not be saved.",
  "Copy is not available.",
])

export function friendlyError(error: unknown): string {
  const raw = errorText(error)
  if (known.has(raw)) return raw
  if (/clipboard|copy|notallowed|permission denied/i.test(raw)) return "Could not copy to the clipboard."
  if (/quota|localstorage|storage|persist/i.test(raw)) return "The model choice could not be saved."
  return baseFriendlyError(error)
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  if (typeof error === "object" && error) {
    const record = error as Record<string, unknown>
    if (typeof record.message === "string") return record.message
    try {
      return JSON.stringify(error)
    } catch {
      return String(error)
    }
  }
  return String(error ?? "")
}
