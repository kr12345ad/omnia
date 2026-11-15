import { For, Show, createMemo, createResource } from "solid-js"
import { useParams } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { DialogBody, DialogHeader, DialogTitleGroup, DialogV2 } from "@opencode-ai/ui/v2/dialog-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { MenuV2 } from "@opencode-ai/ui/v2/menu-v2"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { useOpsClient } from "@/context/ops"
import { useSync } from "@/context/sync"
import type { OpsVerification } from "@/utils/ops-client"
import { showToast } from "@/utils/toast"
import { SessionReceipt } from "./session-receipt"
import { buildSessionReceipt, dedupeReceiptTurns, type SessionReceiptData } from "./session-receipt-data"
import {
  auditFilename,
  buildSessionAuditMarkdown,
  buildSessionAuditReport,
  downloadAuditFile,
  writeAuditClipboard,
  type SessionAuditLabels,
} from "./session-receipt-export"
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
    dialog.show(() => (
      <DialogSessionReceipts
        sessionID={id}
        turns={turns()}
        receipts={receipts()}
        verifications={verifications()}
      />
    ))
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

function DialogSessionReceipts(props: {
  sessionID: string
  turns: Turn[]
  receipts: SessionReceiptData[]
  verifications?: readonly OpsVerification[]
}) {
  const language = useLanguage()
  const sync = useSync()
  const ops = useOpsClient()
  const session = createMemo(() => sync().session.get(props.sessionID))
  const sessionModels = createMemo(() => {
    const model = session()?.model
    return model ? [`${model.providerID}/${model.id}`] : undefined
  })
  const [leases] = createResource(
    () => {
      const client = ops()
      return client ? ([client, props.sessionID] as const) : undefined
    },
    async ([client]) => (await client.leases.list({ includeInactive: true }).catch(() => undefined))?.leases ?? [],
  )
  const [serverReceipt] = createResource(
    () => {
      const client = ops()
      return client ? ([client, props.sessionID] as const) : undefined
    },
    async ([client, sessionID]) => (await client.receipts.get(sessionID).catch(() => undefined))?.receipt,
  )
  const [ledger] = createResource(
    () => {
      const client = ops()
      return client ? ([client, props.sessionID] as const) : undefined
    },
    async ([client, sessionID]) => (await client.ledger.get(sessionID).catch(() => undefined))?.entries ?? [],
  )
  const labels = () => auditLabels(language)
  const report = () =>
    buildSessionAuditReport({
      session: {
        id: props.sessionID,
        title: session()?.title,
        startedAt: session()?.time.created,
        updatedAt: session()?.time.updated,
        models: sessionModels(),
        rules: session()?.permission ?? [],
      },
      receipts: props.receipts,
      leases: leases(),
      ledger: ledger(),
      serverReceipt: serverReceipt(),
      verifications: props.verifications,
      generatedAt: Date.now(),
    })
  const copy = async (format: "markdown" | "json") => {
    const value =
      format === "markdown" ? buildSessionAuditMarkdown(report(), labels()) : JSON.stringify(report(), null, 2)
    const ok = await writeAuditClipboard(value)
    showToast({
      variant: ok ? "success" : "error",
      title: ok
        ? language.t("ops.attention.receipt.exportCopied")
        : language.t("ops.attention.receipt.exportCopyFailed"),
    })
  }
  const download = (format: "markdown" | "json") => {
    const value =
      format === "markdown" ? buildSessionAuditMarkdown(report(), labels()) : JSON.stringify(report(), null, 2)
    downloadAuditFile(
      auditFilename(props.sessionID, format === "markdown" ? "md" : "json"),
      value,
      format === "markdown" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8",
    )
  }
  return (
    <DialogV2 size="large" class="session-receipts-dialog" containerClass="!h-[min(calc(100vh_-_96px),680px)]">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("ops.attention.receipts.title")}
          description={language.t("ops.attention.receipts.description")}
        />
        <div class="shrink-0">
          <MenuV2 placement="bottom-end" gutter={6}>
            <MenuV2.Trigger as={ButtonV2} size="small" variant="ghost-muted" icon="outline-share">
              {language.t("ops.attention.receipt.exportAudit")}
            </MenuV2.Trigger>
            <MenuV2.Portal>
              <MenuV2.Content>
                <MenuV2.Item onSelect={() => void copy("markdown")}>
                  {language.t("ops.attention.receipt.copyMarkdown")}
                </MenuV2.Item>
                <MenuV2.Item onSelect={() => download("markdown")}>
                  {language.t("ops.attention.receipt.downloadMarkdown")}
                </MenuV2.Item>
                <MenuV2.Separator />
                <MenuV2.Item onSelect={() => void copy("json")}>
                  {language.t("ops.attention.receipt.copy")}
                </MenuV2.Item>
                <MenuV2.Item onSelect={() => download("json")}>
                  {language.t("ops.attention.receipt.downloadJson")}
                </MenuV2.Item>
              </MenuV2.Content>
            </MenuV2.Portal>
          </MenuV2>
        </div>
      </DialogHeader>
      <DialogBody class="min-h-0 overflow-y-auto! px-3 pb-3">
        <For each={props.turns}>
          {(turn, index) => (
            <SessionReceipt
              sessionID={props.sessionID}
              messageID={turn.messageID}
              leases={leases()}
              rules={session()?.permission ?? []}
              class="px-0 md:px-0"
              defaultExpanded={index() === 0}
            />
          )}
        </For>
      </DialogBody>
    </DialogV2>
  )
}

function auditLabels(language: ReturnType<typeof useLanguage>): SessionAuditLabels {
  return {
    title: language.t("ops.attention.audit.title"),
    generatedBy: language.t("ops.attention.audit.generatedBy"),
    generatedAt: language.t("ops.attention.audit.generatedAt"),
    session: language.t("ops.attention.audit.session"),
    started: language.t("ops.attention.audit.started"),
    updated: language.t("ops.attention.audit.updated"),
    models: language.t("ops.attention.receipt.models"),
    verificationStatus: language.t("ops.attention.audit.verificationStatus"),
    sessionProof: language.t("ops.attention.audit.sessionProof"),
    sessionProofReported: language.t("ops.attention.audit.sessionProofReported"),
    sessionProofNotReported: language.t("ops.attention.audit.sessionProofNotReported"),
    tokens: language.t("ops.attention.receipt.tokens"),
    tokensTotal: language.t("ops.attention.audit.tokensTotal"),
    tokensValue: language.t("ops.attention.receipt.tokensValue"),
    cache: language.t("ops.attention.receipt.cache"),
    cost: language.t("ops.attention.receipt.cost"),
    duration: language.t("ops.attention.receipt.duration"),
    turns: language.t("ops.attention.audit.turns"),
    turn: language.t("ops.attention.audit.turn"),
    intent: language.t("ops.attention.receipt.intent"),
    files: language.t("ops.attention.receipt.files"),
    commands: language.t("ops.attention.audit.commands"),
    actions: language.t("ops.attention.receipt.actions"),
    permissions: language.t("ops.attention.receipt.permissions"),
    leases: language.t("ops.attention.audit.leases"),
    lease: language.t("ops.attention.receipt.lease"),
    scope: language.t("ops.attention.audit.scope"),
    source: language.t("ops.attention.audit.source"),
    expires: language.t("ops.attention.audit.expires"),
    ttl: language.t("ops.attention.audit.ttl"),
    usesRemaining: language.t("ops.attention.audit.usesRemaining"),
    unlimited: language.t("ops.attention.audit.unlimited"),
    revoked: language.t("ops.attention.audit.revoked"),
    yes: language.t("ops.attention.audit.yes"),
    no: language.t("ops.attention.audit.no"),
    noLeaseRecord: language.t("ops.attention.audit.noLeaseRecord"),
    ledger: language.t("ops.attention.audit.ledger"),
    status: language.t("ops.attention.audit.status"),
    requests: language.t("ops.attention.audit.requests"),
    bytesIn: language.t("ops.attention.audit.bytesIn"),
    bytesOut: language.t("ops.attention.audit.bytesOut"),
    redactions: language.t("ops.attention.audit.redactions"),
    redaction: language.t("ops.attention.audit.redaction"),
    redactionNote: language.t("ops.attention.audit.redactionNote"),
    noTurns: language.t("ops.attention.audit.noTurns"),
    noLeases: language.t("ops.attention.audit.noLeases"),
    noLedger: language.t("ops.attention.audit.noLedger"),
    none: language.t("ops.attention.audit.none"),
    unknown: language.t("ops.attention.audit.unknown"),
    verified: language.t("ops.attention.receipt.verified"),
    failed: language.t("ops.attention.receipt.failed"),
    unverified: language.t("ops.attention.receipt.unverified"),
    permissionOnce: language.t("ops.attention.receipt.permissionOnce"),
    permissionAlways: language.t("ops.attention.receipt.permissionAlways"),
    permissionReject: language.t("ops.attention.receipt.permissionReject"),
    permissionPending: language.t("ops.attention.receipt.permissionPending"),
    leaseActive: language.t("ops.attention.audit.leaseActive"),
    leaseExpired: language.t("ops.attention.audit.leaseExpired"),
    leaseRevoked: language.t("ops.attention.audit.leaseRevoked"),
    leaseConsumed: language.t("ops.attention.audit.leaseConsumed"),
    rule: language.t("ops.attention.audit.rule"),
    sessionRules: language.t("ops.attention.audit.sessionRules"),
  }
}
