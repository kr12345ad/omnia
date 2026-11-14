import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { Paywall } from "@opencode-ai/ui/paywall"
import { TextField } from "@opencode-ai/ui/text-field"
import { useEntitlement } from "@/context/entitlement"
import { useLanguage } from "@/context/language"
import { usePlatform, type ScheduledRun } from "@/context/platform"
import { useServer } from "@/context/server"
import { sessionHref } from "@/utils/session-route"
import { SettingsApprovals } from "./settings-approvals"

export function SettingsRuns() {
  const language = useLanguage()
  const platform = usePlatform()
  const entitlement = useEntitlement()
  const server = useServer()
  const [clock, setClock] = createSignal(Date.now())
  const [store, setStore] = createStore({
    runs: [] as readonly ScheduledRun[],
    name: "",
    prompt: "",
    intervalMinutes: 60,
    loading: true,
    saving: false,
    busyId: "",
    runningId: "",
    editingId: "",
    draftPrompt: "",
    confirmingDelete: "",
    notice: "",
    noticeOk: true,
    noticeSession: undefined as string | undefined,
    error: "",
  })
  const api = () => platform.runs
  const allowed = createMemo(() => entitlement.account()?.capabilities.scheduled_runs?.allowed === true)

  const refresh = async () => {
    const runs = api()
    if (!runs) return
    setStore({ loading: true, error: "" })
    try {
      setStore({ runs: await runs.list(), loading: false })
    } catch (error) {
      setStore({ loading: false, error: message(error) })
    }
  }

  onMount(() => {
    void refresh()
    const timer = window.setInterval(() => setClock(Date.now()), 30_000)
    onCleanup(() => window.clearInterval(timer))
  })

  const create = async () => {
    const runs = api()
    const name = store.name.trim()
    const prompt = store.prompt.trim()
    if (!runs || name.length === 0 || prompt.length === 0) return
    setStore({ saving: true, error: "" })
    try {
      const created = await runs.create({ name, prompt, intervalMinutes: store.intervalMinutes })
      setStore({ runs: [...store.runs, created], name: "", prompt: "", saving: false })
    } catch (error) {
      setStore({ saving: false, error: message(error) })
    }
  }

  const toggle = async (run: ScheduledRun) => {
    const runs = api()
    if (!runs) return
    setStore({ busyId: run.id, error: "" })
    try {
      const updated = await runs.update(run.id, { enabled: !run.enabled })
      setStore("runs", (items) => items.map((item) => (item.id === run.id ? updated : item)))
    } catch (error) {
      setStore("error", message(error))
    } finally {
      setStore("busyId", "")
    }
  }

  const runNow = async (run: ScheduledRun) => {
    const runs = api()
    if (!runs) return
    setStore({ runningId: run.id, error: "", notice: "", noticeSession: undefined })
    try {
      const result = await runs.once({ prompt: run.prompt, title: run.name })
      if (result.ok) {
        setStore({
          runningId: "",
          noticeOk: true,
          notice: language.t("ops.runs.ranNow"),
          noticeSession: result.sessionId,
        })
        return
      }
      setStore({
        runningId: "",
        noticeOk: false,
        notice: result.timedOut
          ? language.t("ops.runs.ranNowTimedOut")
          : language.t("ops.runs.ranNowFailed", { error: result.error?.trim() || language.t("ops.runs.unknownError") }),
      })
    } catch (error) {
      setStore({
        runningId: "",
        noticeOk: false,
        notice: language.t("ops.runs.ranNowFailed", { error: message(error) }),
      })
    }
  }

  const startEdit = (run: ScheduledRun) => {
    setStore({ editingId: run.id, draftPrompt: run.prompt, error: "" })
  }

  const savePrompt = async (run: ScheduledRun) => {
    const runs = api()
    const prompt = store.draftPrompt.trim()
    if (!runs || prompt.length === 0) return
    setStore({ saving: true, error: "" })
    try {
      const updated = await runs.update(run.id, { prompt })
      setStore("runs", (items) => items.map((item) => (item.id === run.id ? updated : item)))
      setStore({ editingId: "", draftPrompt: "", saving: false })
    } catch (error) {
      setStore({ saving: false, error: message(error) })
    }
  }

  const remove = async (run: ScheduledRun) => {
    const runs = api()
    if (!runs) return
    setStore({ busyId: run.id, error: "" })
    try {
      if (await runs.remove(run.id)) {
        setStore("runs", (items) => items.filter((item) => item.id !== run.id))
      }
      setStore({ confirmingDelete: "", busyId: "" })
    } catch (error) {
      setStore({ busyId: "", error: message(error) })
    }
  }

  const intervalLabel = (minutes: number) =>
    minutes % 1440 === 0
      ? language.t("ops.runs.everyDays", { count: String(minutes / 1440) })
      : minutes % 60 === 0
        ? language.t("ops.runs.everyHours", { count: String(minutes / 60) })
        : language.t("ops.runs.everyMinutes", { count: String(minutes) })

  const when = (at: number) =>
    new Intl.DateTimeFormat(language.intl(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(at))

  const nextRun = (run: ScheduledRun) => {
    const at = nextRunAt(run)
    if (at === undefined) return language.t("ops.runs.paused")
    if (at <= clock()) return language.t("ops.runs.dueNow")
    return language.t("ops.runs.nextRun", { when: when(at) })
  }

  return (
    <>
      <section class="settings-v2-section" aria-labelledby="settings-runs-title">
        <div class="flex flex-col gap-1">
          <h3 id="settings-runs-title" class="settings-v2-section-title">
            {language.t("ops.runs.title")}
          </h3>
          <p class="text-[13px] font-[440] text-v2-text-text-muted">{language.t("ops.runs.description")}</p>
        </div>
        <Show when={entitlement.account() !== undefined && !allowed()}>
          <Paywall capability="scheduled_runs" decision={{ code: "not_entitled" }} offer={entitlement.offer()} />
        </Show>
        <Show when={api() === undefined}>
          <p class="text-[13px] font-[440] text-v2-text-text-muted">{language.t("ops.runs.unavailable")}</p>
        </Show>

        <Show when={api()}>
          <Show when={allowed()}>
            <div class="flex flex-col gap-3 rounded-md border border-v2-border-border-muted p-3">
              <p class="text-[13px] font-[530] text-v2-text-text-base">{language.t("ops.runs.createTitle")}</p>
              <TextField
                label={language.t("ops.runs.name")}
                placeholder={language.t("ops.runs.namePlaceholder")}
                value={store.name}
                onChange={(value) => setStore("name", value)}
              />
              <TextField
                label={language.t("ops.runs.prompt")}
                placeholder={language.t("ops.runs.promptPlaceholder")}
                value={store.prompt}
                multiline
                onChange={(value) => setStore("prompt", value)}
              />
              <TextField
                label={language.t("ops.runs.interval")}
                description={language.t("ops.runs.intervalHint")}
                type="number"
                value={String(store.intervalMinutes)}
                onChange={(value) =>
                  setStore("intervalMinutes", Math.max(15, Math.min(10080, Number(value) || 60)))
                }
              />
              <Button
                variant="primary"
                size="small"
                disabled={store.saving || store.name.trim().length === 0 || store.prompt.trim().length === 0}
                onClick={() => void create()}
              >
                {store.saving ? language.t("ops.runs.creating") : language.t("ops.runs.create")}
              </Button>
            </div>
          </Show>

          <Show when={store.loading}>
            <p class="text-[13px] font-[440] text-v2-text-text-muted">{language.t("ops.runs.loading")}</p>
          </Show>

          <Show when={!store.loading && store.runs.length === 0 && allowed()}>
            <div class="rounded-md border border-v2-border-border-muted p-3" role="status">
              <p class="text-[13px] font-[530] text-v2-text-text-base">{language.t("ops.runs.emptyTitle")}</p>
              <p class="mt-1 text-[12px] font-[440] text-v2-text-text-muted">
                {language.t("ops.runs.emptyDescription")}
              </p>
            </div>
          </Show>

          <Show when={store.runs.length > 0}>
            <p class="text-[11px] font-[440] text-v2-text-text-faint">{language.t("ops.runs.oneOffNote")}</p>
          </Show>

          <For each={store.runs}>
            {(run) => (
              <div class="flex flex-col gap-3 rounded-md border border-v2-border-border-muted p-3">
                <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <p class="text-[13px] font-[530] text-v2-text-text-base">{run.name}</p>
                      <Show when={!run.enabled}>
                        <span class="rounded border border-v2-border-border-muted px-1.5 py-0.5 text-[10px] font-[640] uppercase tracking-wide text-v2-text-text-faint">
                          {language.t("ops.runs.paused")}
                        </span>
                      </Show>
                      <For each={triggerKinds(run)}>
                        {(kind) => (
                          <span class="rounded border border-v2-border-border-muted px-1.5 py-0.5 text-[10px] font-[640] uppercase tracking-wide text-v2-text-text-muted">
                            {kind === "watch"
                              ? language.t("ops.runs.watchBadge")
                              : language.t("ops.runs.eventBadge")}
                          </span>
                        )}
                      </For>
                    </div>
                    <p class="mt-1 line-clamp-2 text-[12px] font-[440] text-v2-text-text-muted">{run.prompt}</p>
                    <p class="mt-1 text-[11px] font-[440] text-v2-text-text-faint">
                      {intervalLabel(run.intervalMinutes)} · {nextRun(run)}
                    </p>
                  </div>
                  <div class="flex shrink-0 flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="small"
                      disabled={store.runningId === run.id || store.busyId === run.id}
                      onClick={() => void runNow(run)}
                      title={language.t("ops.runs.oneOffNote")}
                    >
                      {store.runningId === run.id
                        ? language.t("ops.runs.running")
                        : language.t("ops.runs.runNow")}
                    </Button>
                    <Button
                      variant="secondary"
                      size="small"
                      disabled={store.busyId === run.id}
                      onClick={() => void toggle(run)}
                    >
                      {run.enabled ? language.t("ops.runs.pause") : language.t("ops.runs.resume")}
                    </Button>
                    <Button variant="ghost" size="small" onClick={() => startEdit(run)}>
                      {language.t("ops.runs.editPrompt")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={store.busyId === run.id}
                      onClick={() => setStore("confirmingDelete", run.id)}
                    >
                      {language.t("ops.runs.delete")}
                    </Button>
                  </div>
                </div>

                <Show when={store.editingId === run.id}>
                  <div class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-3">
                    <TextField
                      label={language.t("ops.runs.prompt")}
                      value={store.draftPrompt}
                      multiline
                      onChange={(value) => setStore("draftPrompt", value)}
                    />
                    <div class="flex flex-wrap gap-2">
                      <Button
                        variant="primary"
                        size="small"
                        disabled={store.saving || store.draftPrompt.trim().length === 0}
                        onClick={() => void savePrompt(run)}
                      >
                        {store.saving
                          ? language.t("ops.runs.savingPrompt")
                          : language.t("ops.runs.savePrompt")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="small"
                        onClick={() => setStore({ editingId: "", draftPrompt: "" })}
                      >
                        {language.t("ops.runs.cancel")}
                      </Button>
                    </div>
                  </div>
                </Show>

                <Show when={store.confirmingDelete === run.id}>
                  <div class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-2">
                    <p class="text-[12px] font-[440] text-v2-text-text-base">
                      {language.t("ops.runs.deleteConfirm")}
                    </p>
                    <div class="mt-2 flex flex-wrap gap-2">
                      <Button
                        variant="primary"
                        size="small"
                        disabled={store.busyId === run.id}
                        onClick={() => void remove(run)}
                      >
                        {language.t("ops.runs.deleteConfirmAction")}
                      </Button>
                      <Button variant="ghost" size="small" onClick={() => setStore("confirmingDelete", "")}>
                        {language.t("ops.runs.cancel")}
                      </Button>
                    </div>
                  </div>
                </Show>

                <div class="rounded-md bg-v2-background-bg-layer-01 p-2">
                  <Show
                    when={run.lastResult}
                    fallback={
                      <p class="text-[11px] font-[440] text-v2-text-text-muted">
                        {language.t("ops.runs.lastNever")}
                      </p>
                    }
                  >
                    {(result) => (
                      <div class="flex flex-col gap-1">
                        <p
                          class="text-[11px] font-[440]"
                          classList={{
                            "text-v2-text-text-muted": result().ok,
                            "text-v2-state-fg-danger": !result().ok,
                          }}
                        >
                          {result().ok
                            ? language.t("ops.runs.lastSuccess", { when: when(result().at) })
                            : language.t("ops.runs.lastFailed", { when: when(result().at) })}
                        </p>
                        <Show when={!result().ok}>
                          <p class="break-words text-[11px] font-[440] text-v2-text-text-muted">
                            {result().error?.trim() || language.t("ops.runs.unknownError")}
                          </p>
                          <p class="text-[10px] font-[440] text-v2-text-text-faint">
                            {language.t("ops.runs.failureHint")}
                          </p>
                        </Show>
                        <Show when={result().sessionId}>
                          {(sessionID) => (
                            <a class="settings-v2-link text-[11px]" href={sessionHref(server.key, sessionID())}>
                              {language.t("ops.runs.openTranscript")}
                            </a>
                          )}
                        </Show>
                      </div>
                    )}
                  </Show>
                </div>
              </div>
            )}
          </For>

          <Show when={store.notice}>
            <div
              role={store.noticeOk ? "status" : "alert"}
              class="flex flex-col gap-1 rounded-md border border-v2-border-border-muted p-2"
            >
              <p
                class="text-[12px] font-[440]"
                classList={{
                  "text-v2-text-text-base": store.noticeOk,
                  "text-v2-state-fg-danger": !store.noticeOk,
                }}
              >
                {store.notice}
              </p>
              <Show when={store.noticeSession}>
                {(sessionID) => (
                  <a class="settings-v2-link text-[11px]" href={sessionHref(server.key, sessionID())}>
                    {language.t("ops.runs.openTranscript")}
                  </a>
                )}
              </Show>
            </div>
          </Show>
        </Show>

        <Show when={store.error}>
          <p role="alert" class="text-[12px] font-[440] text-v2-state-fg-danger">
            {store.error}
          </p>
        </Show>
      </section>
      <SettingsApprovals />
    </>
  )
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function nextRunAt(run: ScheduledRun): number | undefined {
  if (!run.enabled) return undefined
  return (run.lastFiredAt ?? run.createdAt) + run.intervalMinutes * 60_000
}

// The runs API does not emit trigger metadata yet. When a backend adds a watch
// trigger field, render it here; until then this returns an empty list rather
// than inventing a badge.
function triggerKinds(run: ScheduledRun): string[] {
  const candidate = run as ScheduledRun & { trigger?: unknown; triggers?: unknown; watch?: unknown }
  const values = Array.isArray(candidate.triggers)
    ? candidate.triggers
    : candidate.trigger !== undefined
      ? [candidate.trigger]
      : candidate.watch === undefined
        ? []
        : [candidate.watch]
  const kinds = values.flatMap((value) => {
    if (value === true) return ["watch"]
    if (typeof value === "string") return value.trim().toLowerCase() === "watch" ? ["watch"] : []
    if (typeof value !== "object" || value === null) return []
    const entry = value as { type?: unknown; kind?: unknown }
    const raw = typeof entry.type === "string" ? entry.type : typeof entry.kind === "string" ? entry.kind : ""
    const kind = raw.trim().toLowerCase()
    return kind === "watch" || kind === "event" ? [kind] : []
  })
  return [...new Set(kinds)]
}
