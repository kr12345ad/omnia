import { Show, createSignal, onCleanup, onMount } from "solid-js"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { usePrompt } from "@/context/prompt"
import { createBlobReference } from "@/utils/draft-store"
import { showToast } from "@/utils/toast"
import { PointAndAsk } from "./point-and-ask"
import type {
  PointAndAskBridge,
  PointAndAskContextItem,
  PointAndAskPayload,
} from "./point-and-ask-context"

function bridge(): PointAndAskBridge | undefined {
  if (typeof window === "undefined") return undefined
  return (window as unknown as { pointAndAsk?: PointAndAskBridge }).pointAndAsk
}

export function PointAndAskHost() {
  const language = useLanguage()
  const platform = usePlatform()
  const prompt = usePrompt()
  const command = useCommand()
  const [open, setOpen] = createSignal(false)
  const [payload, setPayload] = createSignal<PointAndAskPayload>()
  const [inserting, setInserting] = createSignal(false)

  const openPanel = (next?: PointAndAskPayload) => {
    setPayload(next)
    setOpen(true)
  }

  const capture = async () => {
    const api = bridge()
    if (!api) {
      openPanel()
      return
    }
    const result = await api.capture()
    if (result.ok) openPanel(result.payload)
    else if (result.code !== "cancelled") {
      showToast({ variant: "error", title: language.t("pointAsk.title"), description: result.message })
    }
  }

  const insert = async (item: PointAndAskContextItem) => {
    if (inserting()) return
    setInserting(true)
    try {
      const binary = atob(item.image.base64)
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
      const blob = new Blob([bytes], { type: item.image.mime })
      const reference = platform.draftStore
        ? await platform.draftStore.putBlob(blob)
        : await createBlobReference(blob)
      const current = prompt.current()
      const last = current.at(-1)
      const text = `${last?.type === "text" && last.content.trim().length > 0 ? "\n\n" : ""}${item.text}`
      const next = last?.type === "text"
        ? [...current.slice(0, -1), { ...last, content: last.content + text }]
        : [...current, { type: "text" as const, content: text, start: 0, end: 0 }]
      prompt.set(
        [
          ...next,
          {
            type: "image",
            id: crypto.randomUUID(),
            filename: item.image.filename,
            mime: item.image.mime,
            blob: reference,
          },
        ],
        (prompt.cursor() ?? 0) + text.length,
      )
      showToast({ title: language.t("pointAsk.inserted") })
      setOpen(false)
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("pointAsk.insertFailed"),
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setInserting(false)
    }
  }

  onMount(() => {
    const api = bridge()
    if (!api) return
    onCleanup(api.onCaptured((next) => openPanel(next)))
  })

  command.register("point-and-ask", () => [
    {
      id: "pointAndAsk.open",
      title: language.t("pointAsk.command"),
      category: language.t("command.category.view"),
      keybind: "mod+shift+p",
      onSelect: () => void capture(),
    },
  ])

  return (
    <Show when={open()}>
      <div class="fixed inset-0 z-[80] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]">
        <PointAndAsk
          initialPayload={payload()}
          autoStart={payload() === undefined}
          onInsertContext={(item) => void insert(item)}
          onClose={() => setOpen(false)}
        />
      </div>
    </Show>
  )
}
