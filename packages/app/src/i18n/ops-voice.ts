// Voice input copy owned by the composer workstream. Keys are spread into the
// English dictionary by en.ts; other locales fall back through the translation
// pass instead of pretending the copy is localized.
export const OPS_VOICE = {
  "prompt.voice.start": "Start voice input",
  "prompt.voice.stop": "Stop recording",
  "prompt.voice.cancel": "Cancel voice input",
  "prompt.voice.requesting": "Waiting for microphone permission",
  "prompt.voice.listening": "Listening",
  "prompt.voice.transcribing": "Transcribing...",
  "prompt.voice.unsupported": "Voice input is not available here",
  "prompt.voice.error.microphoneDenied": "Microphone access was denied",
  "prompt.voice.error.microphoneUnavailable": "Microphone is unavailable",
  "prompt.voice.error.modelLoad": "Voice model could not be loaded",
  "prompt.voice.error.transcribe": "Voice input could not be transcribed",
  "prompt.voice.error.empty": "No speech was detected",
  "prompt.voice.error.worker": "Voice input stopped unexpectedly",
  "prompt.voice.error.unknown": "Voice input stopped unexpectedly",
} as const
