import { createMemo, createResource, createSignal, For, Show, type JSX } from "solid-js"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { useOpsClient } from "@/context/ops"
import { useSync } from "@/context/sync"
import { showToast } from "@/utils/toast"
import {
  buildSessionReceipt,
  type ReceiptToolKind,
  type SessionReceiptData,
} from "./session-receipt-data"
import { bumpReceiptVerification, receiptVerificationRevision } from "./session-receipt-verification"

const TOOL_KINDS: ReceiptToolKind[] = ["shell", "edit", "browser", "computer", "other"]

/**
 * The end-of-turn receipt. It only reports values the client already holds:
 * the user's intent, the turn's diff summary plus files reported by tool parts,
 * the tool calls that ran, the permission replies this client observed, the
 * assistant messages' model and token accounting, and any verification metadata
 * carried by action parts.
 *
 * A turn without verification metadata says "unverified" instead of borrowing
 * a green check from the turn simply completing.
 */
export function SessionReceipt(props: {
  sessionID: string
  messageID: string
  onUndo?: (input: { sessionID: string; messageID: string }) => Promise<void> | void
  class?: string
  defaultExpanded?: boolean
}) {
  const sync = useSync()
  const notification = useNotification()
  const ops = useOpsClient()
  const language = useLanguage()
  const [expanded, setExpanded] = createSignal(props.defaultExpanded === true)
  const [copying, setCopying] = createSignal(false)

  const exists = createMemo(() =>
    (sync().data.message[props.sessionID] ?? []).some(
      (message) => message.id === props.messageID && message.role === "user",
    ),
  )
  const [ledger] = createResource(
    () => [ops(), props.sessionID] as const,
    async ([client, sessionID]) => {
      if (!client) return undefined
      return client.ledger.get(sessionID).catch(() => undefined)
    },
  )
  const receipt = createMemo<SessionReceiptData>(() =>
    buildSessionReceipt({
      sessionID: props.sessionID,
      messageID: props.messageID,
      messages: sync().data.message[props.sessionID] ?? [],
      parts: sync().data.part,
      decisions: notification.inbox.decisions(props.sessionID),
      pendingPermissions: sync().data.permission[props.sessionID] ?? [],
    }),
  )

  const actions = createMemo(() => receipt().tools.length)
  const [serverVerification, { refetch: refetchVerification }] = createResource(
    () => [ops(), props.sessionID, props.messageID, receiptVerificationRevision()] as const,
    async ([client, sessionID, messageID]) => {
      if (!client) return undefined
      const result = await client.verifications(sessionID).catch(() => undefined)
      return result?.verifications.find((entry) => entry.action === `turn:${messageID}`)
    },
  )
  const verification = createMemo<SessionReceiptData["verification"]>(
    () => serverVerification()?.status ?? receipt().verification,
  )
  const [verifying, setVerifying] = createSignal(false)
  const verify = async () => {
    const client = ops()
    if (!client || verifying()) return
    setVerifying(true)
    try {
      await client.verify({
        sessionId: props.sessionID,
        action: `turn:${props.messageID}`,
        status: "verified",
        reason: language.t("ops.attention.receipt.verifyReason"),
      })
      bumpReceiptVerification()
      await refetchVerification()
      showToast({ title: language.t("ops.attention.receipt.verifiedNow") })
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("ops.attention.receipt.verifyFailed"),
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setVerifying(false)
    }
  }
  const verificationLabel = createMemo(() => {
    const status = verification()
    if (status === "verified") return language.t("ops.attention.receipt.verified")
    if (status === "failed") return language.t("ops.attention.receipt.failed")
    return language.t("ops.attention.receipt.unverified")
  })
  const summary = createMemo(() =>
    language.t("ops.attention.receipt.summary", {
      files: String(receipt().files.length),
      actions: String(actions()),
      duration: formatDuration(receipt().durationMs),
    }),
  )

  const copy = async () => {
    if (copying()) return
    setCopying(true)
    const ok = await writeClipboard(JSON.stringify(receipt(), null, 2))
    setCopying(false)
    showToast({
      variant: ok ? "success" : "error",
      title: ok
        ? language.t("ops.attention.receipt.copied")
        : language.t("ops.attention.receipt.copyFailed"),
    })
  }

  return (
    <Show when={exists()}>
      <div data-component="session-receipt" data-verification={verification()} class={`px-4 pb-2 md:px-5 ${props.class ?? ""}`}>
        <div class="rounded-[8px] bg-v2-background-bg-layer-01 [box-shadow:inset_0_0_0_0.5px_var(--v2-border-border-muted)]">
          <button
            type="button"
            class="flex w-full min-w-0 items-center gap-2 rounded-[8px] px-3 py-2 text-left outline-none transition-colors hover:bg-v2-background-bg-layer-02 focus-visible:bg-v2-background-bg-layer-02"
            aria-expanded={expanded()}
            aria-label={language.t(
              expanded() ? "ops.attention.receipt.collapse" : "ops.attention.receipt.expand",
            )}
            onClick={() => setExpanded((value) => !value)}
          >
            <IconV2 name="receipt" size="small" class="shrink-0 text-v2-icon-icon-muted" />
            <span class="shrink-0 text-[11px] font-[530] tracking-[-0.04px] text-v2-text-text-muted">
              {language.t("ops.attention.receipt.title")}
            </span>
            <span class="min-w-0 flex-1 truncate text-[11px] font-[440] tracking-[-0.04px] text-v2-text-text-faint">
              {summary()}
            </span>
            <span classList={verificationClass(verification())}>{verificationLabel()}</span>
            <IconV2
              name="outline-chevron-down"
              size="small"
              class="shrink-0 text-v2-icon-icon-faint transition-transform"
              classList={{ "-rotate-90": !expanded() }}
            />
          </button>
          <Show when={expanded()}>
            <div class="flex flex-col gap-3 border-t-[0.5px] border-v2-border-border-muted px-3 pb-3 pt-2.5">
              <Show when={receipt().intent}>
                <ReceiptField label={language.t("ops.attention.receipt.intent")}>
                  <span class="line-clamp-3 whitespace-pre-wrap break-words">{receipt().intent}</span>
                </ReceiptField>
              </Show>

              <ReceiptField label={language.t("ops.attention.receipt.files")}>
                <Show
                  when={receipt().files.length > 0}
                  fallback={<span class="text-v2-text-text-faint">{language.t("ops.attention.receipt.noFiles")}</span>}
                >
                  <div class="flex flex-col gap-1">
                    <For each={receipt().files.slice(0, 6)}>
                      {(file) => (
                        <span class="truncate font-mono text-[11px] leading-4 text-v2-text-text-muted" title={file}>
                          {file}
                        </span>
                      )}
                    </For>
                    <Show when={receipt().files.length > 6}>
                      <span class="text-[11px] text-v2-text-text-faint">
                        {language.t("ops.attention.receipt.moreFiles", {
                          count: String(receipt().files.length - 6),
                        })}
                      </span>
                    </Show>
                  </div>
                </Show>
              </ReceiptField>

              <ReceiptField label={language.t("ops.attention.receipt.actions")}>
                <Show
                  when={actions() > 0}
                  fallback={<span class="text-v2-text-text-faint">{language.t("ops.attention.receipt.noActions")}</span>}
                >
                  <div class="flex flex-wrap gap-x-3 gap-y-1">
                    <For each={TOOL_KINDS.filter((kind) => receipt().counts[kind] > 0)}>
                      {(kind) => (
                        <span class="text-[11px] leading-4 text-v2-text-text-muted">
                          {language.t(toolKindKey(kind))}: {receipt().counts[kind]}
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </ReceiptField>

              <ReceiptField label={language.t("ops.attention.receipt.permissions")}>
                <Show
                  when={receipt().decisions.length > 0}
                  fallback={
                    <span class="text-v2-text-text-faint">
                      {language.t("ops.attention.receipt.noPermissions")}
                    </span>
                  }
                >
                  <div class="flex flex-col gap-1">
                    <For each={receipt().decisions}>
                      {(decision) => (
                        <span class="flex min-w-0 items-baseline gap-2 text-[11px] leading-4">
                          <span class="shrink-0 text-v2-text-text-muted">{decisionLabel(decision.reply, language)}</span>
                          <span class="min-w-0 truncate text-v2-text-text-faint" title={decision.detail}>
                            {decision.detail}
                          </span>
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </ReceiptField>

              <ReceiptField label={language.t("ops.attention.receipt.models")}>
                <Show
                  when={receipt().models.length > 0}
                  fallback={<span class="text-v2-text-text-faint">{language.t("ops.attention.receipt.unknown")}</span>}
                >
                  <span class="break-words text-[11px] leading-4 text-v2-text-text-muted">
                    {receipt().models.join(", ")}
                  </span>
                </Show>
              </ReceiptField>

              <Show when={(ledger()?.entries.length ?? 0) > 0}>
                <ReceiptField label={language.t("ops.ledger.title")}>
                  <div class="flex flex-col gap-1">
                    <For each={ledger()!.entries.slice(0, 6)}>
                      {(entry) => (
                        <span class="flex min-w-0 items-baseline gap-2 text-[11px] leading-4">
                          <span class="shrink-0 text-v2-text-text-muted">{entry.provider}</span>
                          <span class="min-w-0 truncate text-v2-text-text-faint">
                            {entry.model ?? "—"} · {entry.route} · {language.t("ops.ledger.requests", { count: entry.requests })}
                          </span>
                        </span>
                      )}
                    </For>
                  </div>
                </ReceiptField>
              </Show>

              <ReceiptField label={language.t("ops.attention.receipt.tokens")}>
                <Show
                  when={receipt().tokens.total > 0}
                  fallback={<span class="text-v2-text-text-faint">{language.t("ops.attention.receipt.unknown")}</span>}
                >
                  <div class="flex flex-col gap-1 text-[11px] leading-4 text-v2-text-text-muted">
                    <span>
                      {language.t("ops.attention.receipt.tokensValue", {
                        input: formatNumber(receipt().tokens.input),
                        output: formatNumber(receipt().tokens.output),
                        reasoning: formatNumber(receipt().tokens.reasoning),
                      })}
                    </span>
                    <span class="text-v2-text-text-faint">
                      {language.t("ops.attention.receipt.cache", {
                        read: formatNumber(receipt().tokens.cacheRead),
                        write: formatNumber(receipt().tokens.cacheWrite),
                      })}
                    </span>
                  </div>
                </Show>
              </ReceiptField>

              <ReceiptField label={language.t("ops.attention.receipt.cost")}>
                <span class="text-[11px] leading-4 text-v2-text-text-muted">{formatCost(receipt().cost)}</span>
              </ReceiptField>

              <ReceiptField label={language.t("ops.attention.receipt.duration")}>
                <span class="text-[11px] leading-4 text-v2-text-text-muted">
                  {formatDuration(receipt().durationMs)}
                </span>
              </ReceiptField>

              <ReceiptField label={language.t("ops.attention.receipt.verification")}>
                <div class="flex flex-col gap-1">
                  <span classList={verificationClass(verification())}>{verificationLabel()}</span>
                  <Show when={serverVerification()?.reason || receipt().verificationNote || verification() === "unverified"}>
                    <span class="text-[11px] leading-4 text-v2-text-text-faint">
                      {serverVerification()?.reason ??
                        receipt().verificationNote ??
                        language.t("ops.attention.receipt.verificationNone")}
                    </span>
                  </Show>
                </div>
              </ReceiptField>

              <div class="flex items-center justify-end gap-1.5 pt-0.5">
                <Show when={verification() !== "verified" && ops()}>
                  <ButtonV2
                    size="small"
                    variant="ghost-muted"
                    disabled={verifying()}
                    onClick={() => void verify()}
                  >
                    {language.t("ops.attention.receipt.verify")}
                  </ButtonV2>
                </Show>
                <ButtonV2
                  size="small"
                  variant="ghost-muted"
                  icon="outline-copy"
                  disabled={copying()}
                  onClick={() => void copy()}
                >
                  {language.t("ops.attention.receipt.copy")}
                </ButtonV2>
                <Show when={props.onUndo}>
                  {(undo) => (
                    <ButtonV2
                      size="small"
                      variant="ghost-muted"
                      icon="outline-reset"
                      onClick={() => void undo()({ sessionID: props.sessionID, messageID: props.messageID })}
                    >
                      {language.t("ops.attention.receipt.undo")}
                    </ButtonV2>
                  )}
                </Show>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </Show>
  )
}

function ReceiptField(props: { label: string; children: JSX.Element }) {
  return (
    <div class="grid grid-cols-[92px_minmax(0,1fr)] gap-2">
      <span class="pt-px text-[11px] font-[530] leading-4 tracking-[-0.04px] text-v2-text-text-faint">
        {props.label}
      </span>
      <div class="min-w-0 text-[12px] font-[440] leading-4 text-v2-text-text-base">{props.children}</div>
    </div>
  )
}

function toolKindKey(kind: ReceiptToolKind) {
  if (kind === "shell") return "ops.attention.receipt.shell" as const
  if (kind === "edit") return "ops.attention.receipt.edits" as const
  if (kind === "browser") return "ops.attention.receipt.browser" as const
  if (kind === "computer") return "ops.attention.receipt.computer" as const
  return "ops.attention.receipt.other" as const
}

function decisionLabel(
  reply: "once" | "always" | "reject" | "pending",
  language: ReturnType<typeof useLanguage>,
) {
  if (reply === "once") return language.t("ops.attention.receipt.permissionOnce")
  if (reply === "always") return language.t("ops.attention.receipt.permissionAlways")
  if (reply === "reject") return language.t("ops.attention.receipt.permissionReject")
  return language.t("ops.attention.receipt.permissionPending")
}

function verificationClass(status: SessionReceiptData["verification"]) {
  return {
    "shrink-0 text-[11px] font-[440] leading-4 tracking-[-0.04px]": true,
    "text-v2-state-fg-success": status === "verified",
    "text-v2-state-fg-danger": status === "failed",
    "text-v2-text-text-faint": status === "unverified",
  }
}

function formatDuration(duration: number | undefined) {
  if (duration === undefined) return "—"
  if (duration < 1000) return `${duration}ms`
  if (duration < 60_000) return `${(duration / 1000).toFixed(1)}s`
  const minutes = Math.floor(duration / 60_000)
  const seconds = Math.round((duration % 60_000) / 1000)
  return `${minutes}m ${seconds}s`
}

function formatNumber(value: number) {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value)
}

function formatCost(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "$0"
  return `$${value.toFixed(value < 0.01 ? 4 : 2)}`
}

async function writeClipboard(value: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    const ok = await navigator.clipboard.writeText(value).then(
      () => true,
      () => false,
    )
    if (ok) return true
  }
  if (typeof document === "undefined") return false
  const textarea = document.createElement("textarea")
  textarea.value = value
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.opacity = "0"
  textarea.style.pointerEvents = "none"
  document.body.appendChild(textarea)
  textarea.select()
  const copied = document.execCommand("copy")
  document.body.removeChild(textarea)
  return copied
}
