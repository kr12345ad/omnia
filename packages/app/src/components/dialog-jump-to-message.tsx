import { Component, createMemo } from "solid-js"
import { useLocation, useNavigate, useParams } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { List } from "@opencode-ai/ui/list"
import type { Part, TextPart as SDKTextPart } from "@opencode-ai/sdk/v2/client"
import { useLanguage } from "@/context/language"
import { useSync } from "@/context/sync"
import { requestMessageScroll } from "@/pages/session/message-scroll-request"

interface JumpableMessage {
  id: string
  text: string
  reply?: string
  time: string
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString(undefined, { timeStyle: "short" })
}

function textOf(parts: readonly Part[]): string {
  const part = parts.find(
    (item): item is SDKTextPart => item.type === "text" && !item.synthetic && !item.ignored,
  )
  return part?.text.replace(/\s+/g, " ").trim() ?? ""
}

/**
 * The session's own search surface. It lists user turns (the anchors the
 * timeline can scroll to) and folds each turn's assistant reply into the same
 * result, so a search for a phrase from either side lands on the turn it
 * belongs to.
 */
export const DialogJumpToMessage: Component = () => {
  const params = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const sync = useSync()
  const dialog = useDialog()
  const language = useLanguage()

  const messages = createMemo((): JumpableMessage[] => {
    const sessionID = params.id
    if (!sessionID) return []

    const all = sync().data.message[sessionID] ?? []
    const result: JumpableMessage[] = []

    for (const message of all) {
      if (message.role !== "user") continue
      const text = textOf(sync().data.part[message.id] ?? [])
      if (!text) continue

      const replies = all
        .filter((item) => item.role === "assistant" && item.parentID === message.id)
        .map((item) => textOf(sync().data.part[item.id] ?? []))
        .filter(Boolean)

      result.push({
        id: message.id,
        text,
        reply: replies[0],
        time: formatTime(new Date(message.time.created)),
      })
    }

    return result.reverse()
  })

  const select = (item: JumpableMessage | undefined) => {
    if (!item) return
    dialog.close()
    // A mounted session owns the scroll and the hash update. Falling back to
    // navigation only handles sessions that are not mounted yet.
    if (params.id && requestMessageScroll(params.id, item.id)) return
    navigate(`${location.pathname}${location.search}#message-${item.id}`, { replace: true })
  }

  return (
    <Dialog title={language.t("dialog.jumpToMessage.title")}>
      <List
        class="flex-1 px-3 min-h-0 [&_[data-slot=list-scroll]]:flex-1 [&_[data-slot=list-scroll]]:min-h-0"
        search={{ placeholder: language.t("common.search.placeholder"), autofocus: true }}
        emptyMessage={language.t("dialog.jumpToMessage.empty")}
        key={(item) => item.id}
        items={messages()}
        filterKeys={["text", "reply"]}
        onSelect={select}
      >
        {(item) => (
          <div class="flex w-full min-w-0 items-start gap-3 text-left font-normal">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="truncate">{item.text}</span>
              {item.reply ? <span class="truncate text-text-weak">{item.reply}</span> : null}
            </div>
            <span class="shrink-0 text-text-weak">{item.time}</span>
          </div>
        )}
      </List>
    </Dialog>
  )
}
