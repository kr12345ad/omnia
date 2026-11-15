import { For, Show, createMemo, createResource } from "solid-js"
import { useParams } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { DialogBody, DialogHeader, DialogTitleGroup, DialogV2 } from "@opencode-ai/ui/v2/dialog-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { useOpsClient } from "@/context/ops"
import { useSync } from "@/context/sync"
import { SessionReceipt } from "./session-receipt"
import { buildSessionReceipt, dedupeReceiptTurns } from "./session-receipt-data"
import { receiptVerificationRevision } from "./session-receipt-verification"
import "./session-ops.css"

type Turn = { messageID: string; text: string; at: number }

export function SessionReceiptsButton() {
  const params = useParams<{ id?: string }>()
  const sync = useSync()
  const notification = useNotification()
  const ops = useOpsClient()
  const language = useLanguage()
  const dialog = useDialog()

  const sessionID = createMemo(() => (params.id ? params.id : undefined))
  const turns = createMemo<Turn[]>(() => {
    const id = sessionID()
    if (!id) return []
    const all = (sync().data.message[id] ?? [])
      .filter((message) => message.role === "user")
      .map((message) => {
        const text = (sync().data.part[message.id] ?? [])
          .flatMap((part) => (part.type === "text" && !part.synthetic && !part.ignored ? [part.text] : []))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
        return { messageID: message.id, text, at: message.time.created }
      })
      .filter((turn) => turn.text.length > 0)
    return dedupeReceiptTurns(all).reverse()
  })
  // The pill is a session summary, not a summary of the newest turn. A fresh
  // turn with no tool calls must not reset it to 0f/0a while earlier turns in
  // the same session still hold files and actions.
  const receipts = createMemo(() => {
    const id = sessionID()
    if (!id) return []
    return turns().map((turn) =>
      buildSessionReceipt({
        sessionID: id,
        messageID: turn.messageID,
        messages: sync().data.message[id] ?? [],
        parts: sync().data.part,
        decisions: notification.inbox.decisions(id),
        pendingPermissions: sync().data.permission[id] ?? [],
      }),
    )
  })
  const files = createMemo(() => new Set(receipts().flatMap((item) => item.files)).size)
  const actions = createMemo(() => receipts().reduce((total, item) => total + item.tools.length, 0))
  const [verifications] = createResource(
    () => {
      const id = sessionID()
      const client = ops()
      return id && client ? ([client, id, receiptVerificationRevision()] as const) : undefined
    },
    async ([client, id]) => (await client.verifications(id).catch(() => undefined))?.verifications ?? [],
  )
  const latestVerification = createMemo(() => {
    const latest = turns()[0]?.messageID
    if (!latest) return undefined
    return verifications()?.find((entry) => entry.action === `turn:${latest}`)?.status
  })
  const verified = createMemo(() => latestVerification() ?? receipts()[0]?.verification ?? "unverified")

  const open = () => {
    const id = sessionID()
    if (!id) return
    dialog.show(() => <DialogSessionReceipts sessionID={id} turns={turns()} />)
  }

  return (
    <Show when={turns().length > 0}>
      <button
        type="button"
        class="session-ops-pill session-ops-receipt"
        onClick={open}
        aria-label={language.t("ops.attention.receipts.open")}
        title={language.t("ops.attention.receipts.open")}
      >
        <IconV2 name="receipt" size="small" class="shrink-0" />
        <span class="session-ops-pill-label">{language.t("ops.attention.receipts.short")}</span>
        <span class="session-ops-pill-meta">{files()}f</span>
        <span class="session-ops-dot" data-status={verified()} aria-hidden="true" />
        <span class="session-ops-pill-meta session-ops-pill-actions">{actions()}a</span>
      </button>
    </Show>
  )
}

function DialogSessionReceipts(props: { sessionID: string; turns: Turn[] }) {
  const language = useLanguage()
  return (
    <DialogV2 size="large" class="session-receipts-dialog" containerClass="!h-[min(calc(100vh_-_96px),680px)]">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("ops.attention.receipts.title")}
          description={language.t("ops.attention.receipts.description")}
        />
      </DialogHeader>
      <DialogBody class="min-h-0 overflow-y-auto! px-3 pb-3">
        <For each={props.turns}>
          {(turn, index) => (
            <SessionReceipt
              sessionID={props.sessionID}
              messageID={turn.messageID}
              class="px-0 md:px-0"
              defaultExpanded={index() === 0}
            />
          )}
        </For>
      </DialogBody>
    </DialogV2>
  )
}
