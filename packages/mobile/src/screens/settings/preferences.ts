export const PREFERENCES = {
  voice: {
    language: "omnia.mobile.voice.language",
    silenceSeconds: "omnia.mobile.voice.silenceSeconds",
    progressSound: "omnia.mobile.voice.progressSound",
  },
  notifications: {
    approvals: "omnia.mobile.notifications.approvals",
    finished: "omnia.mobile.notifications.finished",
  },
} as const

export const VOICE_LANGUAGES = [
  { value: "auto", label: "Auto-detect" },
  { value: "en", label: "English" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "it", label: "Italian" },
  { value: "pt", label: "Portuguese" },
  { value: "ja", label: "Japanese" },
  { value: "ko", label: "Korean" },
  { value: "zh", label: "Chinese" },
  { value: "hi", label: "Hindi" },
] as const

export const SILENCE_SECONDS = [1, 2, 3, 5] as const

export function voiceLanguageLabel(value: string) {
  return VOICE_LANGUAGES.find((entry) => entry.value === value)?.label ?? "Auto-detect"
}

export function secondsLabel(seconds: number) {
  return `${seconds} ${seconds === 1 ? "second" : "seconds"}`
}

export function readVoiceLanguage() {
  const stored = readString(PREFERENCES.voice.language, "auto")
  return VOICE_LANGUAGES.some((entry) => entry.value === stored) ? stored : "auto"
}

export function readSilenceSeconds() {
  const stored = Number(readString(PREFERENCES.voice.silenceSeconds, "2"))
  return SILENCE_SECONDS.some((entry) => entry === stored) ? stored : 2
}

export function readProgressSound() {
  return readBoolean(PREFERENCES.voice.progressSound, true)
}

export function readApprovals() {
  return readBoolean(PREFERENCES.notifications.approvals, true)
}

export function readFinishedTurns() {
  return readBoolean(PREFERENCES.notifications.finished, true)
}

export function writeVoiceLanguage(value: string) {
  writeString(PREFERENCES.voice.language, value)
}

export function writeSilenceSeconds(value: number) {
  writeString(PREFERENCES.voice.silenceSeconds, String(value))
}

export function writeProgressSound(value: boolean) {
  writeBoolean(PREFERENCES.voice.progressSound, value)
}

export function writeApprovals(value: boolean) {
  writeBoolean(PREFERENCES.notifications.approvals, value)
}

export function writeFinishedTurns(value: boolean) {
  writeBoolean(PREFERENCES.notifications.finished, value)
}

function readString(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

function readBoolean(key: string, fallback: boolean) {
  const stored = readString(key, "")
  if (stored === "true") return true
  if (stored === "false") return false
  return fallback
}

function writeString(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable in restricted webviews. The setting still
    // applies for the current session.
  }
}

function writeBoolean(key: string, value: boolean) {
  writeString(key, value ? "true" : "false")
}
