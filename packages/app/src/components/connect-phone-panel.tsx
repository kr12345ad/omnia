import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { useLanguage } from "@/context/language"
import { usePlatform, type WebRtcPairing } from "@/context/platform"

export function ConnectPhonePanel(props: { onClose: () => void; closeLabel?: string }) {
  const language = useLanguage()
  const platform = usePlatform()
  const [copied, setCopied] = createSignal(false)
  const [state, setState] = createStore({
    pairing: undefined as WebRtcPairing | undefined,
    error: undefined as string | undefined,
    loading: true,
    now: Date.now(),
  })
  let copiedTimer: ReturnType<typeof setTimeout> | undefined
  let clock: ReturnType<typeof setInterval> | undefined

  const load = async () => {
    setCopied(false)
    if (copiedTimer) clearTimeout(copiedTimer)
    setState({ loading: true, error: undefined })
    try {
      const value = await platform.webrtcPairing?.()
      if (!value) {
        setState({ error: language.t("mobile.connect.unavailable"), pairing: undefined })
        return
      }
      setState({ pairing: value, now: Date.now() })
    } catch (cause) {
      setState({ error: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      setState("loading", false)
    }
  }

  const link = () => state.pairing?.link ?? ""

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link())
      setCopied(true)
      if (copiedTimer) clearTimeout(copiedTimer)
      copiedTimer = setTimeout(() => setCopied(false), 1500)
    } catch {
      setState("error", language.t("error.common.clipboard"))
    }
  }

  const expired = createMemo(() => {
    const value = state.pairing
    return value?.expiresAt !== undefined && value.expiresAt <= state.now
  })

  const mode = () => {
    const value = state.pairing
    if (!value) return ""
    return value.mode === "relay" ? language.t("mobile.connect.mode.relay") : language.t("mobile.connect.mode.lan")
  }

  onMount(() => {
    void load()
    clock = setInterval(() => setState("now", Date.now()), 1000)
  })

  onCleanup(() => {
    if (clock) clearInterval(clock)
    if (copiedTimer) clearTimeout(copiedTimer)
  })

  return (
    <div class="flex w-full flex-col gap-4">
      <Show when={state.loading}>
        <div class="text-[13px] font-[440] text-v2-text-text-muted">{language.t("mobile.connect.loading")}</div>
      </Show>

      <Show when={state.pairing}>
        {(value) => (
          <div class="flex flex-col items-center gap-4">
            <div class="rounded-xl border border-v2-border-border-base bg-white p-3">
              <img
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(value().qr)}`}
                alt={language.t("mobile.connect.title")}
                class="size-[240px]"
              />
            </div>
            <div
              role="status"
              aria-live="polite"
              class="flex w-full items-center justify-between gap-3 rounded-md bg-v2-background-bg-layer-01 px-3 py-2"
            >
              <span class="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  classList={{
                    "size-1.5 rounded-full": true,
                    "bg-v2-state-fg-success": !expired(),
                    "bg-v2-state-fg-warning": expired(),
                  }}
                />
                <span class="text-[12px] font-[440] text-v2-text-text-base">
                  {expired() ? language.t("mobile.connect.expired") : language.t("mobile.connect.ready")}
                </span>
              </span>
              <span class="text-[10px] font-[440] uppercase tracking-wide text-v2-text-text-muted">{mode()}</span>
            </div>
            <p class="max-w-[320px] text-center text-[12px] font-[440] text-v2-text-text-muted">
              {value().mode === "relay"
                ? language.t("mobile.connect.hint.relay")
                : language.t("mobile.connect.hint.lan")}
            </p>
            <div class="flex w-full flex-col gap-1 rounded-md bg-v2-background-bg-layer-01 px-3 py-2">
              <span class="text-[10px] font-[440] uppercase tracking-wide text-v2-text-text-muted">
                {language.t("mobile.connect.copy")}
              </span>
              <span class="truncate font-mono text-[11px] text-v2-text-text-base">{value().link}</span>
            </div>
          </div>
        )}
      </Show>

      <Show when={state.error}>
        {(message) => (
          <div class="rounded-md bg-v2-background-bg-layer-01 px-3 py-2 text-[12px] font-[440] text-v2-state-fg-danger">
            {message()}
          </div>
        )}
      </Show>

      <div class="flex flex-wrap justify-end gap-2">
        {/* Relay pairing publishes a fresh offer on each load; the LAN token and QR stay stable. */}
        <Show when={!state.loading && state.pairing?.mode === "relay"}>
          <Button variant="secondary" size="large" onClick={() => void load()}>
            {language.t("mobile.connect.refresh")}
          </Button>
        </Show>
        <Show when={state.pairing}>
          <Button variant="secondary" size="large" onClick={() => void copy()}>
            {copied() ? language.t("mobile.connect.copied") : language.t("mobile.connect.copy")}
          </Button>
        </Show>
        <Button variant="ghost" size="large" onClick={props.onClose}>
          {props.closeLabel ?? language.t("mobile.pair.cancel")}
        </Button>
      </div>
    </div>
  )
}
