import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"

/**
 * Approval links are issued by the server, not by this panel. The desktop
 * bridge is optional until the API layer registers the routes: when it is
 * absent this section says so instead of showing a list that cannot exist.
 */
export type ApprovalLinkSummary = {
  readonly token: string
  readonly url: string
  readonly expiresAt: number
  readonly createdAt?: number
  readonly sessionID: string
  readonly requestID: string
  readonly kind: "permission" | "question"
  readonly sessionTitle?: string
  readonly action?: string
  readonly app?: string
  readonly command?: string
  readonly risk?: string
  readonly destructive?: boolean
}

export type ApprovalLinksPlatform = {
  list(): Promise<readonly ApprovalLinkSummary[]>
  revoke(token: string): Promise<boolean>
}

export function SettingsApprovals() {
  const language = useLanguage()
  const platform = usePlatform()
  const [now, setNow] = createSignal(Date.now())
  const [store, setStore] = createStore({
    links: [] as readonly ApprovalLinkSummary[],
    loading: true,
    unsupported: false,
    error: "",
    copied: "",
    confirming: "",
    revoking: "",
  })
  const api = () => (platform as unknown as { approvals?: ApprovalLinksPlatform }).approvals
  const t = language.t

  const refresh = async () => {
    const bridge = api()
    if (!bridge) return
    setStore({ loading: true, error: "", unsupported: false })
    try {
      setStore({ links: await bridge.list(), loading: false })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setStore({ loading: false, unsupported: /unknown route/i.test(message), error: message })
    }
  }

  onMount(() => {
    if (api()) void refresh()
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    onCleanup(() => window.clearInterval(timer))
  })

  const when = (at: number) =>
    new Intl.DateTimeFormat(language.intl(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(at))
  const expired = (link: ApprovalLinkSummary) => link.expiresAt <= now()
  const title = (link: ApprovalLinkSummary) => link.sessionTitle ?? link.sessionID

  const copy = async (link: ApprovalLinkSummary) => {
    try {
      await navigator.clipboard.writeText(link.url)
      setStore("copied", link.token)
      window.setTimeout(() => {
        if (store.copied === link.token) setStore("copied", "")
      }, 2_000)
    } catch (error) {
      setStore("error", error instanceof Error ? error.message : String(error))
    }
  }

  const revoke = async (link: ApprovalLinkSummary) => {
    const bridge = api()
    if (!bridge) return
    setStore({ revoking: link.token, error: "" })
    try {
      if (await bridge.revoke(link.token)) {
        setStore("links", (links) => links.filter((item) => item.token !== link.token))
      } else {
        setStore("error", t("ops.approvals.error"))
      }
    } catch (error) {
      setStore("error", error instanceof Error ? error.message : String(error))
    } finally {
      setStore({ revoking: "", confirming: "" })
    }
  }

  return (
    <section class="settings-v2-section" aria-labelledby="settings-approvals-title">
      <div class="flex flex-col gap-1">
        <h3 id="settings-approvals-title" class="settings-v2-section-title">
          {t("ops.approvals.title")}
        </h3>
        <p class="text-[13px] font-[440] text-v2-text-text-muted">{t("ops.approvals.description")}</p>
        <p class="text-[12px] font-[440] text-v2-text-text-faint">{t("ops.approvals.singleUse")}</p>
      </div>

      <Show when={!api()}>
        <div class="rounded-md border border-v2-border-border-muted p-3" role="status">
          <p class="text-[13px] font-[530] text-v2-text-text-base">{t("ops.approvals.unavailableTitle")}</p>
          <p class="mt-1 text-[12px] font-[440] text-v2-text-text-muted">
            {t("ops.approvals.unavailableDescription")}
          </p>
        </div>
      </Show>

      <Show when={api()}>
        <Show when={store.loading}>
          <p class="text-[13px] font-[440] text-v2-text-text-muted">{t("ops.approvals.loading")}</p>
        </Show>

        <Show when={!store.loading && store.unsupported}>
          <div class="rounded-md border border-v2-border-border-muted p-3" role="status">
            <p class="text-[13px] font-[530] text-v2-text-text-base">{t("ops.approvals.unavailableTitle")}</p>
            <p class="mt-1 text-[12px] font-[440] text-v2-text-text-muted">{t("ops.approvals.unsupported")}</p>
          </div>
        </Show>

        <Show when={!store.loading && !store.unsupported && store.links.length === 0}>
          <div class="rounded-md border border-v2-border-border-muted p-3" role="status">
            <p class="text-[13px] font-[530] text-v2-text-text-base">{t("ops.approvals.empty")}</p>
            <p class="mt-1 text-[12px] font-[440] text-v2-text-text-muted">{t("ops.approvals.singleUse")}</p>
          </div>
        </Show>

        <For each={store.links}>
          {(link) => (
            <div class="flex flex-col gap-2 rounded-md border border-v2-border-border-muted p-3">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="rounded border border-v2-border-border-muted px-1.5 py-0.5 text-[10px] font-[640] uppercase tracking-wide text-v2-text-text-muted">
                      {link.kind === "permission"
                        ? t("ops.approvals.permission")
                        : t("ops.approvals.question")}
                    </span>
                    <Show when={link.destructive}>
                      <span class="rounded border border-v2-state-fg-danger px-1.5 py-0.5 text-[10px] font-[640] uppercase tracking-wide text-v2-state-fg-danger">
                        {t("ops.approvals.destructive")}
                      </span>
                    </Show>
                    <Show when={expired(link)}>
                      <span class="rounded border border-v2-border-border-muted px-1.5 py-0.5 text-[10px] font-[640] uppercase tracking-wide text-v2-text-text-faint">
                        {t("ops.approvals.expired")}
                      </span>
                    </Show>
                  </div>
                  <p class="mt-1 truncate text-[13px] font-[530] text-v2-text-text-base" title={title(link)}>
                    {title(link)}
                  </p>
                  <Show when={link.action}>
                    {(action) => (
                      <p class="mt-1 line-clamp-2 text-[12px] font-[440] text-v2-text-text-muted">{action()}</p>
                    )}
                  </Show>
                  <p class="mt-1 text-[11px] font-[440] text-v2-text-text-faint">
                    {t("ops.approvals.expires", { when: when(link.expiresAt) })}
                  </p>
                  <p class="mt-0.5 truncate text-[10px] font-[440] text-v2-text-text-faint">
                    {link.requestID}
                  </p>
                </div>
                <div class="flex shrink-0 flex-col gap-1.5">
                  <Button
                    variant="secondary"
                    size="small"
                    aria-label={`${t("ops.approvals.copy")}: ${title(link)}`}
                    disabled={expired(link)}
                    onClick={() => void copy(link)}
                  >
                    {store.copied === link.token ? t("ops.approvals.copied") : t("ops.approvals.copy")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="small"
                    aria-label={`${t("ops.approvals.revoke")}: ${title(link)}`}
                    disabled={store.revoking === link.token}
                    onClick={() => setStore("confirming", link.token)}
                  >
                    {store.revoking === link.token ? t("ops.approvals.revoking") : t("ops.approvals.revoke")}
                  </Button>
                </div>
              </div>
              <Show when={store.confirming === link.token}>
                <div class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-2">
                  <p class="text-[12px] font-[440] text-v2-text-text-base">{t("ops.approvals.revokeConfirm")}</p>
                  <div class="mt-2 flex flex-wrap gap-2">
                    <Button
                      variant="primary"
                      size="small"
                      disabled={store.revoking === link.token}
                      onClick={() => void revoke(link)}
                    >
                      {store.revoking === link.token ? t("ops.approvals.revoking") : t("ops.approvals.revoke")}
                    </Button>
                    <Button variant="ghost" size="small" onClick={() => setStore("confirming", "")}>
                      {t("ops.approvals.cancel")}
                    </Button>
                  </div>
                </div>
              </Show>
            </div>
          )}
        </For>
      </Show>

      <Show when={store.error}>
        <p role="alert" class="text-[12px] font-[440] text-v2-state-fg-danger">
          {t("ops.approvals.error")}: {store.error}
        </p>
      </Show>
    </section>
  )
}
