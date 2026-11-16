import type { MobileApp } from "@/state"

export type AppScreenProps = {
  app: MobileApp
}

export type ChatScreenProps = AppScreenProps & {
  onOpenSettings: () => void
  onOpenVoice: () => void
  onOpenModels: () => void
}

export type SettingsScreenProps = AppScreenProps & {
  onBack: () => void
}

export type VoiceScreenProps = AppScreenProps & {
  open: boolean
  onClose: () => void
  onTranscript?: (text: string) => void
}

export type ModelPickerProps = AppScreenProps & {
  open: boolean
  onClose: () => void
}
