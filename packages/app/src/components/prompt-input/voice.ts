import type { PromptInputV2Prompt } from "@opencode-ai/session-ui/v2/prompt-input/types"

export type VoiceError =
  | "microphone-denied"
  | "microphone-unavailable"
  | "model-load"
  | "transcribe"
  | "worker"
  | "unknown"

export type VoiceStatus = "idle" | "requesting" | "listening" | "transcribing" | "error" | "unsupported"

export type VoiceState = {
  status: VoiceStatus
  error?: VoiceError
}

export type VoiceEvent =
  | { type: "start" }
  | { type: "recording" }
  | { type: "stop" }
  | { type: "cancel" }
  | { type: "result" }
  | { type: "error"; error: VoiceError }
  | { type: "reset" }
  | { type: "unsupported" }

export const initialVoiceState: VoiceState = { status: "idle" }

export function transitionVoice(state: VoiceState, event: VoiceEvent): VoiceState {
  switch (event.type) {
    case "start":
      if (state.status !== "idle" && state.status !== "error") return state
      return { status: "requesting" }
    case "recording":
      if (state.status !== "requesting") return state
      return { status: "listening" }
    case "stop":
      if (state.status !== "listening") return state
      return { status: "transcribing" }
    case "cancel":
      if (state.status !== "requesting" && state.status !== "listening" && state.status !== "transcribing") return state
      return { status: "idle" }
    case "result":
      if (state.status !== "transcribing") return state
      return { status: "idle" }
    case "error":
      if (state.status !== "requesting" && state.status !== "listening" && state.status !== "transcribing") return state
      return { status: "error", error: event.error }
    case "reset":
      if (state.status !== "error") return state
      return { status: "idle" }
    case "unsupported":
      if (state.status === "unsupported") return state
      return { status: "unsupported" }
  }
  return state
}

// Dictation only ever adds to the draft. Mentions and attachments stay where
// they are, and the separator follows what the prompt already ends with so a
// newline stays a newline instead of turning into " \n".
export function appendTranscript(prompt: PromptInputV2Prompt, transcript: string): PromptInputV2Prompt {
  const text = transcript.trim()
  if (!text) return prompt

  const current = prompt.map((part) => ("content" in part ? part.content : "")).join("")
  const separator = !current.trim() || /\s$/.test(current) ? "" : " "
  const last = prompt[prompt.length - 1]
  if (last?.type === "text") {
    const content = `${last.content}${separator}${text}`
    return [...prompt.slice(0, -1), { ...last, content, end: last.start + content.length }]
  }

  const start = current.length
  return [
    ...prompt,
    { type: "text", content: `${separator}${text}`, start, end: start + separator.length + text.length },
  ]
}
