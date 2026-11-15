import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode-ai/ui/v2/dialog-v2"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { useQueryClient } from "@tanstack/solid-query"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import {
  allSessionKeys,
  filterScan,
  selectedRuns,
  selectedSessionCount,
  sessionKey,
  sourceKeys,
  sourceSelectionState,
  toggleKeys,
  type ImportFormat,
  type ImportScan,
  type ImportSource,
} from "./import-sessions-domain"

interface ImportReport {
  readonly source: string
  readonly kind: "opencode" | "codex" | "claude" | "chatgpt"
  readonly importedSessions: number
  readonly importedMessages: number
  readonly importedParts: number
  readonly skippedSessions: number
  readonly skippedParts: number
  readonly sessions: { id: string; directory: string; title: string }[]
  readonly errors: string[]
}

function formatDate(value: number | null): string {
  if (value === null) return ""
  return new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" })
}

/**
 * Session-level import picker. It rescans on open, shows every discovered
 * session grouped by source, and only imports the checked sessions.
 */
export function ImportSessionsDialog(props: { onImported?: (reports: ImportReport[]) => void }) {
  const dialog = useDialog()
  const language = useLanguage()
  const platform = usePlatform()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const layout = useLayout()
  const [scan, setScan] = createSignal<ImportScan | undefined>(undefined)
  const [loading, setLoading] = createSignal(true)
  const [running, setRunning] = createSignal(false)
  const [refreshing, setRefreshing] = createSignal(false)
  const [selected, setSelected] = createSignal<Set<string>>(new Set())
  const [reports, setReports] = createSignal<ImportReport[]>([])
  const [failed, setFailed] = createSignal<string | undefined>(undefined)
  const [query, setQuery] = createSignal("")
  let chatGptInput: HTMLInputElement | undefined

  const bridgeAvailable = () =>
    typeof window.api?.importSourcesDetect === "function" && typeof window.api?.importSessionsRun === "function"

  const filtered = createMemo(() => {
    const value = scan()
    return value === undefined ? undefined : filterScan(value, query())
  })

  const selectedCount = createMemo(() => {
    const value = scan()
    return value === undefined ? 0 : selectedSessionCount(value, selected())
  })

  const totalCount = createMemo(() => scan()?.sources.reduce((sum, source) => sum + source.items.length, 0) ?? 0)

  const scanNow = async () => {
    setLoading(true)
    setFailed(undefined)
    if (!bridgeAvailable()) {
      setLoading(false)
      setFailed(language.t("settings.sessions.unavailable"))
      return
    }
    try {
      const result = await window.api!.importSourcesDetect!()
      const available = result?.sources ?? []
      const next = new Set(
        allSessionKeys({ ...result, sources: available }).filter((key) => selected().has(key)),
      )
      setSelected(next)
      setScan({ ...result, sources: available })
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }

  void scanNow()

  const formatLabel = (format: ImportFormat) => {
    switch (format) {
      case "opencode-sqlite":
        return language.t("ops.import.dialog.format.opencodeSqlite")
      case "opencode-sqlite-v2":
        return language.t("ops.import.dialog.format.opencodeSqliteV2")
      case "opencode-json-storage":
        return language.t("ops.import.dialog.format.opencodeJsonStorage")
      case "opencode-json-session":
        return language.t("ops.import.dialog.format.opencodeJsonSession")
      case "codex-rollout":
        return language.t("ops.import.dialog.format.codex")
      case "claude-transcript":
        return language.t("ops.import.dialog.format.claude")
      case "chatgpt-export":
        return language.t("ops.import.dialog.format.chatgpt")
    }
  }

  const toggleSession = (source: ImportSource, id: string) => {
    const key = sessionKey(source.id, id)
    setSelected((previous) => toggleKeys(previous, [key], !previous.has(key)))
  }

  const toggleSource = (source: ImportSource, checked: boolean) => {
    setSelected((previous) => toggleKeys(previous, sourceKeys(source), checked))
  }

  // The import writes straight to OMNIA.db while the sidebar is scoped to the
  // projects loaded at bootstrap. Opening the first selected session and then
  // reloading re-runs bootstrap, so an imported project becomes selectable and
  // the session list is read from the database instead of stale memory.
  const finish = (done: ImportReport[]) => {
    setReports(done)
    props.onImported?.(done)
    const first = done.flatMap((report) => report.sessions ?? []).find((session) => session.id.length > 0)
    const changed = done.some((report) => report.importedSessions > 0 || report.importedMessages > 0)
    if (!changed && first === undefined) return
    if (changed) void queryClient.invalidateQueries()
    // Opening the imported project is what keeps it in the sidebar across
    // restarts: the open-project list is persisted, while merely navigating to
    // a session does not register its project.
    for (const directory of new Set(
      done.flatMap((report) => report.sessions ?? []).flatMap((session) =>
        session.directory.length > 0 ? [session.directory] : [],
      ),
    )) {
      layout.projects.open(directory)
    }
    if (first !== undefined && first.directory.length > 0) {
      navigate(`/${base64Encode(first.directory)}/session/${first.id}`)
    }
    setRefreshing(true)
    window.setTimeout(() => {
      dialog.close()
      if (typeof window.location?.reload === "function") window.location.reload()
    }, 500)
  }

  const importSelected = async () => {
    const value = scan()
    if (value === undefined || running()) return
    const runs = selectedRuns(value, selected())
    if (runs.length === 0) return
    setRunning(true)
    setFailed(undefined)
    try {
      const done: ImportReport[] = []
      for (const run of runs) {
        try {
          done.push(
            await window.api!.importSessionsRun!({
              kind: run.kind,
              path: run.path,
              format: run.format,
              sessionIds: run.sessionIds,
            }),
          )
        } catch (error) {
          done.push({
            source: run.path,
            kind: run.kind,
            importedSessions: 0,
            importedMessages: 0,
            importedParts: 0,
            skippedSessions: 0,
            skippedParts: 0,
            sessions: [],
            errors: [error instanceof Error ? error.message : String(error)],
          })
        }
      }
      finish(done)
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error))
    } finally {
      setRunning(false)
    }
  }

  const chooseChatGpt = () => {
    if (running()) return
    chatGptInput?.click()
  }

  const chatGptChosen = async (event: Event & { currentTarget: HTMLInputElement }) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ""
    if (!file || running()) return
    const path = platform.getPathForFile?.(file)
    if (!path) {
      setFailed(language.t("ops.import.chatgpt.unavailable"))
      return
    }
    setRunning(true)
    setFailed(undefined)
    try {
      const report = await window.api!.importSessionsRun!({ kind: "chatgpt", path })
      finish([report])
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error))
    } finally {
      setRunning(false)
    }
  }

  const totals = () => ({
    sessions: reports().reduce((sum, report) => sum + report.importedSessions, 0),
    messages: reports().reduce((sum, report) => sum + report.importedMessages, 0),
    skipped: reports().reduce((sum, report) => sum + report.skippedSessions, 0),
    errors: reports().flatMap((report) => report.errors),
  })

  const allKeys = createMemo(() => {
    const value = scan()
    return value === undefined ? [] : allSessionKeys(value)
  })

  return (
    <Dialog size="large" fit class="min-h-0">
      <DialogHeader>
        <DialogTitle>{language.t("ops.import.dialog.title")}</DialogTitle>
      </DialogHeader>
      <DialogBody class="flex max-h-[60vh] min-h-0 flex-col gap-3 overflow-hidden p-4">
        <p class="text-[12px] leading-5 text-v2-text-text-muted">{language.t("ops.import.dialog.description")}</p>

        <div class="flex flex-wrap items-center gap-2">
          <input
            class="min-w-48 flex-1 rounded-md border border-v2-border-border-muted bg-transparent px-3 py-1.5 text-[13px] text-v2-text-text-base outline-none placeholder:text-v2-text-text-muted"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            placeholder={language.t("ops.import.dialog.search")}
            aria-label={language.t("ops.import.dialog.search")}
          />
          <ButtonV2
            size="small"
            variant="outline"
            disabled={allKeys().length === 0 || running()}
            onClick={() => setSelected(new Set(allKeys()))}
          >
            {language.t("ops.import.dialog.selectAll")}
          </ButtonV2>
          <ButtonV2 size="small" variant="outline" disabled={selected().size === 0 || running()} onClick={() => setSelected(new Set<string>())}>
            {language.t("ops.import.dialog.clear")}
          </ButtonV2>
        </div>

        <div class="flex items-center justify-between text-[11px] text-v2-text-text-muted">
          <span>
            {language.t("ops.import.dialog.selectedCount", {
              selected: String(selectedCount()),
              total: String(totalCount()),
            })}
          </span>
          <Show when={scan()?.truncated}>
            <span class="text-v2-text-text-muted">{language.t("ops.import.dialog.truncated")}</span>
          </Show>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto pr-1">
          <Show when={loading()}>
            <div class="py-6 text-center text-[13px] text-v2-text-text-muted">
              {language.t("ops.import.dialog.scanning")}
            </div>
          </Show>
          <Show when={!loading() && (filtered()?.sources.length ?? 0) === 0}>
            <div class="py-6 text-center text-[13px] text-v2-text-text-muted">
              {language.t("ops.import.dialog.empty")}
            </div>
          </Show>
          <div class="flex flex-col gap-3">
            <For each={filtered()?.sources ?? []}>
              {(source) => {
                const state = () => sourceSelectionState(source, selected())
                let groupCheckbox: HTMLInputElement | undefined
                createEffect(() => {
                  if (groupCheckbox) groupCheckbox.indeterminate = state() === "some"
                })
                return (
                  <section class="rounded-lg border border-v2-border-border-muted">
                    <div class="flex items-start gap-3 border-b border-v2-border-border-muted p-3">
                      <input
                        ref={(element) => (groupCheckbox = element)}
                        type="checkbox"
                        class="mt-1"
                        checked={state() === "all"}
                        onChange={(event) => toggleSource(source, event.currentTarget.checked)}
                        aria-label={formatLabel(source.format)}
                      />
                      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span class="text-[13px] font-[600] text-v2-text-text-base">{formatLabel(source.format)}</span>
                        <span class="truncate text-[11px] text-v2-text-text-muted" title={source.path}>
                          {source.path}
                        </span>
                        <span class="text-[11px] text-v2-text-text-muted">
                          {language.t("ops.import.dialog.sourceSummary", {
                            sessions: String(source.items.length),
                            messages: String(source.items.reduce((sum, item) => sum + item.messages, 0)),
                          })}
                        </span>
                        <For each={source.notes}>
                          {(note) => <span class="text-[11px] text-v2-text-text-muted">{note}</span>}
                        </For>
                      </div>
                    </div>
                    <div class="flex flex-col">
                      <For each={source.items}>
                        {(item) => (
                          <label class="flex cursor-pointer items-start gap-3 border-b border-v2-border-border-muted p-2.5 last:border-b-0">
                            <input
                              type="checkbox"
                              class="mt-0.5"
                              checked={selected().has(sessionKey(source.id, item.id))}
                              onChange={() => toggleSession(source, item.id)}
                              aria-label={item.title || language.t("ops.import.dialog.untitled")}
                            />
                            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span class="truncate text-[13px] text-v2-text-text-base">
                                {item.title || language.t("ops.import.dialog.untitled")}
                              </span>
                              <span class="text-[11px] text-v2-text-text-muted">
                                {language.t("ops.import.dialog.sessionMeta", {
                                  messages: String(item.messages),
                                  date: formatDate(item.updated ?? item.created),
                                })}
                              </span>
                            </span>
                          </label>
                        )}
                      </For>
                    </div>
                  </section>
                )
              }}
            </For>
          </div>
        </div>

        <Show when={reports().length > 0}>
          <div class="flex flex-col gap-1 rounded-md bg-v2-background-bg-layer-01 p-3 text-[12px] text-v2-text-text-base">
            <strong>{language.t("settings.sessions.done")}</strong>
            <span>
              {language.t("settings.sessions.importedLine", {
                sessions: String(totals().sessions),
                messages: String(totals().messages),
              })}
            </span>
            <Show when={totals().skipped > 0}>
              <span class="text-v2-text-text-muted">
                {language.t("settings.sessions.skippedLine", { skipped: String(totals().skipped) })}
              </span>
            </Show>
            <Show when={refreshing()}>
              <span class="text-v2-text-text-muted">{language.t("ops.import.dialog.refreshing")}</span>
            </Show>
            <For each={totals().errors}>{(error) => <span class="text-v2-state-fg-danger">{error}</span>}</For>
          </div>
        </Show>

        <Show when={failed() !== undefined}>
          <div class="rounded-md bg-v2-background-bg-layer-01 p-2 text-[11px] font-[440] text-v2-state-fg-danger">
            {failed()}
          </div>
        </Show>

        <Show when={(scan()?.errors.length ?? 0) > 0}>
          <div class="flex flex-col gap-1 text-[11px] text-v2-state-fg-danger">
            <For each={scan()?.errors ?? []}>{(error) => <span>{error}</span>}</For>
          </div>
        </Show>
      </DialogBody>
      <DialogFooter>
        <div class="flex w-full flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <ButtonV2 size="small" variant="outline" disabled={loading() || running()} onClick={() => void scanNow()}>
              {loading() ? language.t("ops.import.dialog.scanning") : language.t("ops.import.dialog.scanAgain")}
            </ButtonV2>
            <ButtonV2
              size="small"
              variant="outline"
              disabled={running() || !platform.getPathForFile}
              onClick={chooseChatGpt}
            >
              {language.t("ops.import.chatgpt.chooseShort")}
            </ButtonV2>
            <input
              ref={(element) => (chatGptInput = element)}
              type="file"
              accept=".json,application/json"
              class="hidden"
              onChange={(event) => void chatGptChosen(event)}
              aria-label={language.t("ops.import.chatgpt.choose")}
            />
          </div>
          <div class="flex items-center gap-2">
            <ButtonV2 size="small" variant="ghost" onClick={() => dialog.close()}>
              {language.t("ops.import.dialog.close")}
            </ButtonV2>
            <ButtonV2
              size="small"
              disabled={selectedCount() === 0 || running()}
              onClick={() => void importSelected()}
            >
              {running()
                ? language.t("ops.import.dialog.importing")
                : language.t("ops.import.dialog.importSelected")}
            </ButtonV2>
          </div>
        </div>
      </DialogFooter>
    </Dialog>
  )
}
