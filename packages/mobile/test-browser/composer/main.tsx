import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { chatCss } from "../../src/screens/chat"
import { ChatHeader } from "../../src/screens/chat/header"
import { Composer, type DraftAttachment } from "../../src/screens/chat/composer"
import "../../src/theme.css"

declare global {
  interface Window {
    __composerSent: { text: string; files: string[] }[]
    __composerNewSessions: number
  }
}

window.__composerSent = []
window.__composerNewSessions = 0

function Fixture() {
  const [draft, setDraft] = createSignal("")
  const [attachments, setAttachments] = createSignal<DraftAttachment[]>([])
  let next = 0

  const attach = (files: File[]) => {
    setAttachments((current) => [
      ...current,
      ...files.map((file) => ({ id: `fixture-${next++}`, file })),
    ])
  }

  return (
    <div class="m-app chat-screen" style={{ width: "390px", "min-height": "844px" }}>
      <style>{chatCss}</style>
      <ChatHeader
        title="Composer fixture"
        scrolled={false}
        onMenu={() => undefined}
        onModels={() => undefined}
        onNewSession={() => window.__composerNewSessions++}
      />
      <div style={{ flex: "1" }} />
      <Composer
        value={draft()}
        onChange={setDraft}
        onSend={(text) => {
          window.__composerSent.push({ text, files: attachments().map((entry) => entry.file.name) })
          setDraft("")
          setAttachments([])
        }}
        attachments={attachments()}
        onAttach={attach}
        onRemoveAttachment={(id) => setAttachments((current) => current.filter((entry) => entry.id !== id))}
        onAbort={() => undefined}
        onOpenVoice={() => undefined}
        onOpenModels={() => undefined}
        modelName="Fixture Model"
        streaming={false}
        empty={false}
        onRetry={() => undefined}
        onDismissError={() => undefined}
      />
    </div>
  )
}

render(() => <Fixture />, document.getElementById("root")!)
