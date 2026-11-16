// Error copy shown on the phone. This module is deliberately independent of
// the SDK and the transport so it can be tested without a browser.

const NETWORK =
  /fetch|network|transport|connect|econn|offline|timed out|timeout|empty response|no response|websocket|webrtc|rtc|data channel|load failed/i

// Bare hostnames are easy to miss when a lower layer folds a URL into an
// error string, so strip the common TLDs as well as anything with a scheme.
const HOST =
  /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:local|lan|internal|localhost|org|com|net|io|dev|app|ai|cloud|site|xyz|me|co|uk|de|fr|jp|in|us|ca|au|info|biz|online|tech|sh|gg|tv|fm|ly|to|cc|ws|link|page|website|space|store|club|live|life|world|zone|one|run|systems|solutions|services|network|email|digital|agency|studio|design|works|tools|pro|mobi|name|travel|museum|aero|coop|jobs|cat|tel|asia)(?::\d+)?\b/gi

export function friendlyError(error: unknown): string {
  const raw = stripURLs(errorText(error))
  const status = statusOf(error, raw)

  if (status === 400) return "The desktop rejected that request."
  if (status === 401 || status === 403) return "The desktop rejected the connection. Pair the phone again."
  if (status === 404) return "That session is no longer on the desktop."
  if (status === 429) return "The desktop is busy. Try again."
  if (status !== undefined && status >= 500) return "The desktop hit an error."

  if (/no project|project is available|no project open|no directory/i.test(raw)) {
    return "The desktop has no project open."
  }
  if (/local network access is required/i.test(raw)) {
    return "Local network access is required to reach your desktop. Allow it in system settings and try again."
  }
  if (/still connecting/i.test(raw)) return "Still connecting to your desktop."
  if (/signaling|signalling/i.test(raw)) return "Could not reach your desktop."
  if (/pair the phone again/i.test(raw)) return "The desktop rejected the connection. Pair the phone again."
  if (NETWORK.test(raw)) return "Could not reach your desktop."
  if (/\b400\b|bad request/i.test(raw)) return "The desktop rejected that request."
  if (/\b401\b|\b403\b|unauthorized|forbidden/i.test(raw)) {
    return "The desktop rejected the connection. Pair the phone again."
  }
  if (/\b404\b|not found/i.test(raw)) return "That session is no longer on the desktop."
  if (/\b429\b|too many requests/i.test(raw)) return "The desktop is busy. Try again."
  if (/abort|cancel/i.test(raw)) return "The request was cancelled."

  if (!raw || raw.length > 180 || /^[\[{]|\[object /i.test(raw)) return "Something went wrong."
  return raw
}

export function isAuthError(error: unknown): boolean {
  const raw = stripURLs(errorText(error))
  const status = statusOf(error, raw)
  return status === 401 || status === 403 || /\b401\b|\b403\b|unauthorized|forbidden/i.test(raw)
}

export function isPermanentPairingError(error: unknown): boolean {
  if (isAuthError(error)) return true
  const raw = stripURLs(errorText(error))
  return /no longer available|expired|already used|one-time code|pairing code|not an omnia|invalid (?:answer|offer)|no local description|rejected the pairing/i.test(
    raw,
  )
}

export function stripURLs(message: string): string {
  return message
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "your desktop")
    .replace(/\bwww\.[^\s"'<>]+/gi, "your desktop")
    .replace(HOST, "your desktop")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "your desktop")
    .replace(/\b\[[0-9a-f:]+\](?::\d+)?\b/gi, "your desktop")
    .replace(/\blocalhost(?::\d+)?\b/gi, "your desktop")
    .replace(/\s+/g, " ")
    .trim()
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  if (typeof error === "object" && error !== null) {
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

function statusOf(error: unknown, raw: string): number | undefined {
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>
    if (typeof record.status === "number" && record.status >= 400) return record.status
    if (typeof record.cause === "object" && record.cause !== null) {
      const status = (record.cause as Record<string, unknown>).status
      if (typeof status === "number" && status >= 400) return status
    }
  }
  const match =
    /(?:HTTP\s+|→\s*|\bSSE failed:\s*|\()([45]\d{2})\b/i.exec(raw) ??
    /\b([45]\d{2})\s+(?:Bad Request|Unauthorized|Forbidden|Not Found|Too Many Requests|Internal Server Error)\b/i.exec(
      raw,
    )
  return match ? Number(match[1]) : undefined
}
