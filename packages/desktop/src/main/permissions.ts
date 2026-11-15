const rendererPermissions = new Set(["clipboard-sanitized-write", "notifications"])
// The application has no location features. Geolocation is denied explicitly
// so no future allow-list change can enable it, and so the policy is auditable.
const deniedPermissions = new Set(["geolocation"])

// The main window may ask for the microphone so the composer can dictate, but
// never for the camera. A request without explicit media types fails closed
// because Electron only adds `mediaTypes` for `media` requests it understood.
export function allowsRendererPermission(input: {
  permission: string
  trusted: boolean
  mediaTypes?: readonly string[]
}) {
  if (!input.trusted) return false
  if (deniedPermissions.has(input.permission)) return false
  if (input.permission === "media") return isAudioOnly(input.mediaTypes)
  return rendererPermissions.has(input.permission)
}

// Checks are narrower than requests: Electron reports one `mediaType`, and an
// `unknown` or missing type is not evidence that the request is audio-only.
export function allowsRendererPermissionCheck(input: { permission: string; trusted: boolean; mediaType?: string }) {
  if (!input.trusted) return false
  if (deniedPermissions.has(input.permission)) return false
  if (input.permission === "media") return input.mediaType === "audio"
  return rendererPermissions.has(input.permission)
}

function isAudioOnly(mediaTypes: readonly string[] | undefined) {
  if (!mediaTypes || mediaTypes.length === 0) return false
  return mediaTypes.every((type) => type === "audio")
}
