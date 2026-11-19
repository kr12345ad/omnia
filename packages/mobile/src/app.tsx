import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { onBack } from "./back"
import { createMobileApp, readStoredPairing } from "./state"
import { parsePairingPayload } from "./transport"
import { readStoredComputers, removeStoredComputer } from "./stored-computers"
import { ChatScreen } from "./screens/chat"
import { ConnectionScreen } from "./screens/connection"
import { ModelPicker } from "./screens/model-picker"
import { SettingsScreen } from "./screens/settings"
import { SetupScreen } from "./screens/setup"
import { VoiceScreen } from "./screens/voice"

export function App() {
  const app = createMobileApp()
  const [view, setView] = createSignal<"chat" | "settings">("chat")
  const [voice, setVoice] = createSignal(false)
  const [models, setModels] = createSignal(false)

  onMount(() => {
    const stored = readStoredPairing()
    if (stored) {
      void app.connect(stored).catch(() => undefined)
    } else {
      try {
        const computers = readStoredComputers()
        const top = computers[0]
        if (top) {
          const pairing = parsePairingPayload(top.link)
          if (pairing) void app.connect(pairing).catch(() => undefined)
          else removeStoredComputer(top.id)
        }
      } catch {
        // Fall back to setup; the setup screen shows the saved list.
      }
    }
    const off = onBack((event) => {
      if (voice()) {
        event.preventDefault()
        setVoice(false)
        return
      }
      if (models()) {
        event.preventDefault()
        setModels(false)
        return
      }
      if (view() === "settings") {
        event.preventDefault()
        setView("chat")
      }
    })
    onCleanup(off)
  })

  const ready = () => app.store.status === "ready" && app.store.clientReady
  const paired = () => app.store.pairing !== undefined

  return (
    <Show
      when={ready()}
      fallback={
        <Show when={paired()} fallback={<SetupScreen app={app} />}>
          <ConnectionScreen app={app} />
        </Show>
      }
    >
      <Show
        when={view() === "settings"}
        fallback={
          <ChatScreen
            app={app}
            onOpenSettings={() => setView("settings")}
            onOpenVoice={() => setVoice(true)}
            onOpenModels={() => setModels(true)}
          />
        }
      >
        <SettingsScreen app={app} onBack={() => setView("chat")} />
      </Show>
      <VoiceScreen
        app={app}
        open={voice()}
        onClose={() => setVoice(false)}
        onTranscript={(text) => {
          const run = async () => {
            if (!app.store.sessionID) await app.newSession()
            await app.send(text)
          }
          void run().catch(() => undefined)
        }}
      />
      <ModelPicker app={app} open={models()} onClose={() => setModels(false)} />
    </Show>
  )
}
