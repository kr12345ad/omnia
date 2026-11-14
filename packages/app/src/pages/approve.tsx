import { For, Show, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import type { ApprovalLinkReadResult } from "@opencode-ai/omnia/server/approval-links"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { approvalTokenFromLocation } from "./approve-route"

export type ApprovePageState = ApprovalLinkReadResult | { readonly status: "unavailable"; readonly reason?: string }
export type ApproveDecision = "approve" | "deny" | "answer"

export interface ApproveDecisionInput {
  readonly decision: ApproveDecision
  readonly csrf: string
  readonly answer?: string
  readonly confirm?: string
}

export type ApproveDecisionResult =
  | { readonly status: "ok"; readonly message?: string }
  | { readonly status: "error"; readonly message?: string }

export interface ApprovePageProps {
  readonly token?: string
  readonly load?: (token: string) => Promise<ApprovePageState>
  readonly submit?: (token: string, input: ApproveDecisionInput) => Promise<ApproveDecisionResult>
}

type ApprovalsBridge = {
  read(token: string): Promise<ApprovalLinkReadResult>
  decide(token: string, input: ApproveDecisionInput): Promise<ApproveDecisionResult>
}

export function ApprovePage(props: ApprovePageProps) {
  const language = useLanguage()
  const platform = usePlatform()
  const [state, setState] = createSignal<ApprovePageState | undefined>(undefined)
  const [error, setError] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [done, setDone] = createSignal<"approved" | "denied" | "answered" | undefined>(undefined)
  const [answer, setAnswer] = createSignal("")
  const [confirming, setConfirming] = createSignal(false)
  const [remaining, setRemaining] = createSignal(5)
  let timer: number | undefined
  const t = language.t

  const bridge = () => (platform as unknown as { approvals?: ApprovalsBridge }).approvals
  const token = () =>
    props.token?.trim() ||
    approvalTokenFromLocation(
      typeof window === "undefined" ? { pathname: "", search: "" } : window.location,
    )

  const stopTimer = () => {
    if (timer === undefined) return
    window.clearInterval(timer)
    timer = undefined
  }

  onMount(() => {
    const current = token()
    if (current === undefined) {
      setState({ status: "invalid", reason: "This approval link is not valid." })
      return
    }
    setState(undefined)
    if (props.load !== undefined) {
      void props.load(current).then(setState, () => setState({ status: "invalid", reason: "This approval link is not valid." }))
      return
    }
    const approvals = bridge()
    if (approvals === undefined) {
      setState({ status: "unavailable" })
      return
    }
    void approvals.read(current).then(setState, () => setState({ status: "invalid", reason: "This approval link is not valid." }))
  })

  onCleanup(stopTimer)

  const payload = () => {
    const current = state()
    return current?.status === "valid" ? current.payload : undefined
  }

  const submit = async (decision: ApproveDecision) => {
    const current = payload()
    const currentToken = token()
    if (current === undefined || currentToken === undefined) return
    const decide = props.submit ?? bridge()?.decide
    if (decide === undefined) {
      setError(t("ops.approvals.page.unavailable"))
      return
    }
    setBusy(true)
    setError("")
    try {
      const input: ApproveDecisionInput = {
        decision,
        csrf: current.csrf,
        ...(decision === "answer" ? { answer: answer().trim() } : {}),
        ...(decision === "approve" && current.destructive === true ? { confirm: "5s" } : {}),
      }
      const result = await decide(currentToken, input)
      if (result.status === "error") {
        setError(result.message?.trim() || t("ops.approvals.page.error"))
        return
      }
      setDone(decision === "answer" ? "answered" : decision === "approve" ? "approved" : "denied")
    } catch {
      setError(t("ops.approvals.page.error"))
    } finally {
      setBusy(false)
      setConfirming(false)
      stopTimer()
    }
  }

  const beginApprove = () => {
    const current = payload()
    if (current === undefined) return
    if (current.destructive !== true) {
      void submit("approve")
      return
    }
    setConfirming(true)
    setRemaining(5)
    stopTimer()
    timer = window.setInterval(() => {
      setRemaining((value) => {
        if (value <= 1) {
          stopTimer()
          return 0
        }
        return value - 1
      })
    }, 1_000)
  }

  const cancelConfirm = () => {
    stopTimer()
    setConfirming(false)
    setRemaining(5)
  }

  return (
    <main class="min-h-dvh w-full bg-v2-background-bg-base text-v2-text-text-base">
      <div class="mx-auto flex w-full max-w-md flex-col gap-4 px-4 py-6 sm:px-6 sm:py-10">
        <header class="flex flex-col gap-1">
          <h1 class="text-[20px] font-[640] leading-tight">{t("ops.approvals.page.title")}</h1>
          <p class="text-[13px] font-[440] text-v2-text-text-muted">{t("ops.approvals.page.singleUse")}</p>
        </header>

        <Show when={state() === undefined}>
          <div class="rounded-lg border border-v2-border-border-muted p-4" role="status">
            <p class="text-[13px] font-[440] text-v2-text-text-muted">{t("ops.approvals.page.loading")}</p>
          </div>
        </Show>

        <Show when={state()}>
          {(current) => {
            const result = current()
            if (result.status === "unavailable") {
              return (
                <StateCard
                  title={t("ops.approvals.page.unavailable")}
                  body={t("ops.approvals.unavailableDescription")}
                />
              )
            }
            if (result.status === "used") {
              return <StateCard title={t("ops.approvals.page.used")} body={t("ops.approvals.page.singleUse")} />
            }
            if (result.status === "expired") {
              return <StateCard title={t("ops.approvals.page.expired")} body={t("ops.approvals.page.error")} />
            }
            if (result.status === "invalid") {
              return <StateCard title={t("ops.approvals.page.invalid")} body={t("ops.approvals.page.error")} />
            }
            const currentPayload = result.payload
            return (
              <div class="flex flex-col gap-4">
                <section class="rounded-lg border border-v2-border-border-muted p-4" aria-labelledby="approval-summary">
                  <h2 id="approval-summary" class="text-[13px] font-[640] text-v2-text-text-base">
                    {currentPayload.kind === "permission"
                      ? t("ops.approvals.permission")
                      : t("ops.approvals.question")}
                  </h2>
                  <dl class="mt-3 flex flex-col gap-2">
                    <SummaryRow label={t("ops.approvals.page.session")}>
                      {currentPayload.sessionTitle ?? currentPayload.sessionID}
                    </SummaryRow>
                    <Show when={currentPayload.action}>
                      {(action) => <SummaryRow label={t("ops.approvals.page.action")}>{action()}</SummaryRow>}
                    </Show>
                    <Show when={currentPayload.app}>
                      {(app) => <SummaryRow label={t("ops.approvals.page.app")}>{app()}</SummaryRow>}
                    </Show>
                    <Show when={currentPayload.risk}>
                      {(risk) => (
                        <SummaryRow label={t("ops.approvals.page.risk")}>
                          <span class="inline-flex rounded border border-v2-border-border-muted px-1.5 py-0.5 text-[11px] font-[640] uppercase tracking-wide">
                            {risk()}
                          </span>
                        </SummaryRow>
                      )}
                    </Show>
                  </dl>
                  <Show when={currentPayload.command}>
                    {(command) => (
                      <div class="mt-3 flex flex-col gap-1">
                        <span class="text-[11px] font-[530] uppercase tracking-wide text-v2-text-text-faint">
                          {t("ops.approvals.page.command")}
                        </span>
                        <pre class="overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-v2-background-bg-layer-01 p-2.5 text-[12px] leading-5">
                          {command()}
                        </pre>
                      </div>
                    )}
                  </Show>
                  <Show when={currentPayload.question}>
                    {(question) => (
                      <p class="mt-3 text-[14px] font-[530] leading-5">{question()}</p>
                    )}
                  </Show>
                  <Show when={currentPayload.destructive}>
                    <p class="mt-3 rounded-md border border-v2-state-fg-danger p-2 text-[12px] font-[440] text-v2-state-fg-danger">
                      {t("ops.approvals.page.destructiveDescription")}
                    </p>
                  </Show>
                </section>

                <Show when={done()}>
                  {(result) => (
                    <div role="status" class="rounded-lg border border-v2-border-border-muted p-4">
                      <p class="text-[14px] font-[640]">
                        {result() === "approved"
                          ? t("ops.approvals.page.approved")
                          : result() === "denied"
                            ? t("ops.approvals.page.denied")
                            : t("ops.approvals.page.answered")}
                      </p>
                    </div>
                  )}
                </Show>

                <Show when={!done()}>
                  <section class="rounded-lg border border-v2-border-border-muted p-4">
                    <Show
                      when={currentPayload.kind === "question"}
                      fallback={
                        <div class="flex flex-col gap-2">
                          <Show
                            when={currentPayload.destructive}
                            fallback={
                              <ActionButton onClick={() => void submit("approve")} disabled={busy()}>
                                {t("ops.approvals.page.allow")}
                              </ActionButton>
                            }
                          >
                            <Show
                              when={confirming()}
                              fallback={
                                <ActionButton onClick={beginApprove} disabled={busy()}>
                                  {t("ops.approvals.page.allow")}
                                </ActionButton>
                              }
                            >
                              <p class="text-[12px] font-[440] text-v2-state-fg-danger">
                                {t("ops.approvals.page.destructiveDescription")}
                              </p>
                              <ActionButton
                                onClick={() => void submit("approve")}
                                disabled={busy() || remaining() > 0}
                                danger
                              >
                                {remaining() > 0
                                  ? t("ops.approvals.page.confirmIn", { count: remaining() })
                                  : t("ops.approvals.page.confirm")}
                              </ActionButton>
                              <ActionButton onClick={cancelConfirm} disabled={busy()} secondary>
                                {t("ops.approvals.page.cancel")}
                              </ActionButton>
                            </Show>
                          </Show>
                          <ActionButton
                            onClick={() => void submit("deny")}
                            disabled={busy()}
                            secondary
                          >
                            {t("ops.approvals.page.deny")}
                          </ActionButton>
                        </div>
                      }
                    >
                      <form
                        class="flex flex-col gap-2"
                        onSubmit={(event) => {
                          event.preventDefault()
                          void submit("answer")
                        }}
                      >
                        <Show
                          when={currentPayload.options}
                          fallback={
                            <label class="flex flex-col gap-1">
                              <span class="text-[12px] font-[530] text-v2-text-text-muted">
                                {t("ops.approvals.page.question")}
                              </span>
                              <textarea
                                class="min-h-24 w-full rounded-md border border-v2-border-border-muted bg-v2-background-bg-base p-2.5 text-[14px] text-v2-text-text-base focus-visible:outline-2 focus-visible:outline-v2-border-border-focus"
                                maxlength={2000}
                                required
                                placeholder={t("ops.approvals.page.answerPlaceholder")}
                                value={answer()}
                                onInput={(event) => setAnswer(event.currentTarget.value)}
                              />
                            </label>
                          }
                        >
                          {(options) => (
                            <For each={options()}>
                              {(option) => (
                                <label class="flex cursor-pointer items-start gap-2 rounded-md border border-v2-border-border-muted p-2.5">
                                  <input
                                    class="mt-0.5 size-4 shrink-0"
                                    type="radio"
                                    name="answer"
                                    value={option.label}
                                    checked={answer() === option.label}
                                    onChange={() => setAnswer(option.label)}
                                  />
                                  <span class="flex flex-col gap-0.5">
                                    <span class="text-[13px] font-[530]">{option.label}</span>
                                    <Show when={option.description}>
                                      {(description) => (
                                        <span class="text-[11px] font-[440] text-v2-text-text-muted">
                                          {description()}
                                        </span>
                                      )}
                                    </Show>
                                  </span>
                                </label>
                              )}
                            </For>
                          )}
                        </Show>
                        <ActionButton type="submit" disabled={busy() || answer().trim().length === 0}>
                          {t("ops.approvals.page.answer")}
                        </ActionButton>
                        <ActionButton onClick={() => void submit("deny")} disabled={busy()} secondary>
                          {t("ops.approvals.page.deny")}
                        </ActionButton>
                      </form>
                    </Show>
                  </section>
                </Show>

                <Show when={error()}>
                  <p role="alert" class="text-[12px] font-[440] text-v2-state-fg-danger">
                    {error()}
                  </p>
                </Show>
              </div>
            )
          }}
        </Show>
      </div>
    </main>
  )
}

function SummaryRow(props: { label: string; children: JSX.Element }) {
  return (
    <div class="flex flex-col gap-0.5">
      <dt class="text-[11px] font-[530] uppercase tracking-wide text-v2-text-text-faint">{props.label}</dt>
      <dd class="m-0 break-words text-[13px] font-[440] leading-5">{props.children}</dd>
    </div>
  )
}

function StateCard(props: { title: string; body: string }) {
  return (
    <div role="alert" class="rounded-lg border border-v2-border-border-muted p-4">
      <p class="text-[14px] font-[640]">{props.title}</p>
      <p class="mt-1 text-[12px] font-[440] text-v2-text-text-muted">{props.body}</p>
    </div>
  )
}

function ActionButton(props: {
  children: JSX.Element
  onClick?: () => void
  disabled?: boolean
  secondary?: boolean
  danger?: boolean
  type?: "button" | "submit"
}) {
  return (
    <button
      type={props.type ?? "button"}
      class="min-h-11 w-full rounded-lg border px-4 py-2.5 text-[14px] font-[640] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus disabled:cursor-not-allowed disabled:opacity-50"
      classList={{
        "border-transparent bg-v2-text-text-base text-v2-background-bg-base": !props.secondary && !props.danger,
        "border-v2-border-border-muted bg-transparent text-v2-text-text-base": props.secondary === true,
        "border-transparent bg-v2-state-fg-danger text-white": props.danger === true,
      }}
      onClick={props.onClick}
      disabled={props.disabled}
    >
      {props.children}
    </button>
  )
}

export default ApprovePage
