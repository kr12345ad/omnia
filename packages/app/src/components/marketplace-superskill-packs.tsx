import { For, Show, createMemo, createSignal, createUniqueId } from "solid-js"
import { createStore } from "solid-js/store"
import { Tag } from "@opencode-ai/ui/v2/badge-v2"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { CheckboxV2 } from "@opencode-ai/ui/v2/checkbox-v2"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode-ai/ui/v2/dialog-v2"
import { DividerV2 } from "@opencode-ai/ui/v2/divider-v2"
import { Icon } from "@opencode-ai/ui/icon"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import type { Superskill, SuperskillSummary } from "@/superskills"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"
import { SelectField } from "./select-field"
import {
  COMMUNITY_SUPERSKILL_PACKS,
  buildSuperskillFromPack,
  parseSuperskillPackJSON,
  planSuperskillPackImport,
  type SuperskillPack,
} from "./superskill-marketplace"
import { byteLength, PACK_MAX_BYTES, validateTeamURL } from "./marketplace-pack"
import { packIssueMessage } from "./marketplace-share"

type Install = (skills: Superskill[]) => Promise<number> | number

interface SuperskillPackPanelProps {
  pack: SuperskillPack
  existing: readonly SuperskillSummary[]
  source?: string
  preselect?: boolean
  onInstall: Install
  onDone?: () => void
}

interface BridgeDraft {
  type: "stdio" | "http"
  command: string
  url: string
}

const SuperskillPackPanel = (props: SuperskillPackPanelProps) => {
  const language = useLanguage()
  const fieldID = createUniqueId()
  const plan = createMemo(() => planSuperskillPackImport(props.pack, props.existing))
  const newItems = createMemo(() => plan().items.filter((item) => item.status === "new"))
  const [selected, setSelected] = createSignal<string[]>(
    props.preselect === false ? [] : newItems().map((item) => item.item.id),
  )
  const [bridges, setBridges] = createStore<Record<string, BridgeDraft>>(
    Object.fromEntries(newItems().map((item) => [item.item.id, { type: "stdio", command: "", url: "" }])),
  )
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [status, setStatus] = createSignal("")

  const isSelected = (id: string) => selected().includes(id)
  const toggle = (id: string, checked: boolean) =>
    setSelected((current) => (checked ? [...new Set([...current, id])] : current.filter((entry) => entry !== id)))
  const draft = (id: string): BridgeDraft => bridges[id] ?? { type: "stdio", command: "", url: "" }
  const setDraft = (id: string, patch: Partial<BridgeDraft>) =>
    setBridges(id, { ...draft(id), ...patch })
  const chosen = () => plan().items.filter((item) => item.status === "new" && isSelected(item.item.id))

  const install = async () => {
    if (busy()) return
    const selectedItems = chosen()
    if (selectedItems.length === 0) {
      setError(language.t("ops.marketplace.pack.selectOne"))
      return
    }
    const skills: Superskill[] = []
    for (const item of selectedItems) {
      const built = buildSuperskillFromPack(props.pack, item.item, draft(item.item.id))
      if (!built.ok) {
        setError(
          language.t(
            built.reason === "https"
              ? "ops.marketplace.superskill.bridgeHttps"
              : "ops.marketplace.superskill.bridgeRequired",
          ),
        )
        return
      }
      skills.push(built.skill)
    }
    setBusy(true)
    setError("")
    setStatus("")
    try {
      const added = await props.onInstall(skills)
      if (added === 0) {
        setError(language.t("ops.marketplace.pack.noNewItems"))
        return
      }
      setStatus(language.t("ops.marketplace.pack.added", { name: props.pack.name }))
      props.onDone?.()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div class="flex w-full min-w-0 flex-col gap-5">
      <div class="flex flex-col gap-1">
        <p class="text-[13px] font-[440] leading-[1.5] text-v2-text-text-muted">{props.pack.description}</p>
        <p class="break-words text-[11px] font-[440] text-v2-text-text-faint">
          {language.t("ops.marketplace.pack.by", { author: props.pack.author })}
          <span aria-hidden="true"> · </span>
          {language.t("ops.marketplace.pack.itemCount", { count: String(props.pack.superskills.length) })}
        </p>
        <Show when={props.source}>
          {(source) => (
            <p class="min-w-0 break-words text-[11px] font-[440] text-v2-text-text-faint">
              {language.t("ops.marketplace.pack.source", { source: source() })}
            </p>
          )}
        </Show>
      </div>

      <section class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-4">
        <span class="text-[12px] font-[600] text-v2-text-text-base">
          {language.t("ops.marketplace.pack.permissions")}
        </span>
        <Show
          when={props.pack.permissions.scopes.length > 0}
          fallback={
            <span class="text-[11px] font-[440] text-v2-text-text-muted">
              {language.t("ops.marketplace.pack.noPermissions")}
            </span>
          }
        >
          <div class="flex flex-wrap gap-2">
            <For each={props.pack.permissions.scopes}>{(scope) => <Tag>{scope}</Tag>}</For>
          </div>
        </Show>
        <p class="text-[11px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {language.t("ops.marketplace.superskill.bridgeNote")}
        </p>
      </section>

      <section class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-4">
        <span class="text-[12px] font-[600] text-v2-text-text-base">
          {language.t("ops.marketplace.pack.contents")}
        </span>
        <For each={plan().items}>
          {(item) => (
            <div class="flex flex-col gap-3 border-t border-v2-border-border-muted py-3 first:border-t-0 first:pt-0 last:pb-0">
              <div class="flex items-start justify-between gap-3">
                <CheckboxV2
                  class="min-w-0 flex-1"
                  checked={isSelected(item.item.id)}
                  disabled={item.status === "duplicate"}
                  onChange={(checked) => toggle(item.item.id, checked)}
                  label={<span class="text-[13px] font-[530] text-v2-text-text-base">{item.item.name}</span>}
                  description={item.item.description}
                />
                <Show when={item.status === "duplicate"}>
                  <Tag class="shrink-0">{language.t("ops.marketplace.pack.duplicate")}</Tag>
                </Show>
              </div>
              <div class="flex flex-wrap items-center gap-2 ps-7">
                <span class="text-[11px] font-[440] text-v2-text-text-faint">
                  {language.t("ops.marketplace.superskill.scopes")}
                </span>
                <Show
                  when={item.item.scopes.length > 0}
                  fallback={
                    <span class="text-[11px] font-[440] text-v2-text-text-muted">
                      {language.t("ops.marketplace.pack.noPermissions")}
                    </span>
                  }
                >
                  <For each={item.item.scopes}>{(scope) => <Tag>{scope}</Tag>}</For>
                </Show>
                <span class="text-[11px] font-[440] text-v2-text-text-faint">
                  {language.t("ops.marketplace.superskill.methodCount", {
                    count: String(item.item.methods.length),
                  })}
                </span>
              </div>
              <Show when={item.status === "new" && isSelected(item.item.id)}>
                <div class="flex flex-col gap-2 ps-7">
                  <SelectField
                    label={language.t("ops.marketplace.superskill.bridge")}
                    value={draft(item.item.id).type}
                    options={[
                      { value: "stdio", label: language.t("ops.marketplace.superskill.bridge.stdio") },
                      { value: "http", label: language.t("ops.marketplace.superskill.bridge.http") },
                    ]}
                    onChange={(value) =>
                      setDraft(item.item.id, { type: value === "http" ? "http" : "stdio" })
                    }
                  />
                  <div class="flex flex-col gap-1">
                    <label
                      for={`${fieldID}-${item.item.id}`}
                      class="text-[11px] font-[440] text-v2-text-text-muted"
                    >
                      {language.t(
                        draft(item.item.id).type === "http"
                          ? "ops.marketplace.superskill.url"
                          : "ops.marketplace.superskill.command",
                      )}
                    </label>
                    <TextInputV2
                      id={`${fieldID}-${item.item.id}`}
                      appearance="base"
                      class="!w-full"
                      value={
                        draft(item.item.id).type === "http" ? draft(item.item.id).url : draft(item.item.id).command
                      }
                      placeholder={
                        draft(item.item.id).type === "http"
                          ? language.t("ops.marketplace.superskill.urlPlaceholder")
                          : language.t("ops.marketplace.superskill.commandPlaceholder")
                      }
                      spellcheck={false}
                      autocorrect="off"
                      autocomplete="off"
                      autocapitalize="off"
                      onInput={(event) =>
                        setDraft(
                          item.item.id,
                          draft(item.item.id).type === "http"
                            ? { url: event.currentTarget.value }
                            : { command: event.currentTarget.value },
                        )
                      }
                    />
                  </div>
                </div>
              </Show>
            </div>
          )}
        </For>
      </section>

      <Show when={error()}>
        <p role="alert" class="text-[11px] font-[440] leading-[1.5] text-v2-state-fg-danger">
          {error()}
        </p>
      </Show>
      <Show when={status()}>
        <p role="status" class="text-[11px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {status()}
        </p>
      </Show>

      <div class="flex items-center justify-end border-t border-v2-border-border-muted pt-4">
        <ButtonV2
          size="normal"
          variant="contrast"
          disabled={busy() || chosen().length === 0}
          title={chosen().length === 0 ? language.t("ops.marketplace.pack.selectOne") : undefined}
          onClick={() => void install()}
        >
          {language.t("ops.marketplace.pack.installSelected")}
        </ButtonV2>
      </div>
    </div>
  )
}

const DialogSuperskillPack = (props: SuperskillPackPanelProps) => {
  const language = useLanguage()
  const dialog = useDialog()
  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitle>
          <span class="flex min-w-0 items-center gap-2">
            <span class="truncate">{props.pack.name}</span>
            <Tag>{props.pack.version}</Tag>
          </span>
        </DialogTitle>
      </DialogHeader>
      <DividerV2 />
      <DialogBody class="flex max-h-[min(600px,calc(100vh-160px))] w-full flex-col gap-5 overflow-y-auto! px-5 py-5">
        <SuperskillPackPanel {...props} onDone={() => dialog.close()} />
      </DialogBody>
      <DividerV2 />
      <DialogFooter>
        <ButtonV2 size="normal" variant="ghost-muted" onClick={() => dialog.close()}>
          {language.t("common.close")}
        </ButtonV2>
      </DialogFooter>
    </Dialog>
  )
}

export const CommunitySuperskillPacks = (props: {
  existing: readonly SuperskillSummary[]
  onInstall: Install
}) => {
  const language = useLanguage()
  const dialog = useDialog()

  const open = (pack: SuperskillPack, preselect: boolean) =>
    void dialog.push(() => (
      <DialogSuperskillPack
        pack={pack}
        existing={props.existing}
        preselect={preselect}
        onInstall={props.onInstall}
      />
    ))

  return (
    <section class="settings-v2-section">
      <div class="flex flex-col gap-1">
        <h3 class="settings-v2-section-title flex items-center gap-2">
          <Icon name="users" size="small" class="shrink-0 text-v2-icon-icon-muted" />
          {language.t("ops.marketplace.community.title")}
        </h3>
        <p class="text-[13px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {language.t("ops.marketplace.community.superskillDescription")}
        </p>
      </div>
      <SettingsListV2>
        <For each={COMMUNITY_SUPERSKILL_PACKS}>
          {(pack) => (
            <SettingsRowV2
              title={
                <span class="flex flex-wrap items-center gap-2 break-words">
                  {pack.name}
                  <Tag>{pack.version}</Tag>
                </span>
              }
              description={
                <div class="flex flex-col gap-1">
                  <span>{pack.description}</span>
                  <span class="text-[11px] font-[440] text-v2-text-text-faint">
                    {language.t("ops.marketplace.pack.by", { author: pack.author })}
                    <span aria-hidden="true"> · </span>
                    {language.t("ops.marketplace.pack.itemCount", { count: String(pack.superskills.length) })}
                  </span>
                  <span class="flex flex-wrap items-center gap-2">
                    <span class="text-[11px] font-[440] text-v2-text-text-faint">
                      {language.t("ops.marketplace.pack.permissions")}
                    </span>
                    <Show
                      when={pack.permissions.scopes.length > 0}
                      fallback={
                        <span class="text-[11px] font-[440] text-v2-text-text-muted">
                          {language.t("ops.marketplace.pack.noPermissions")}
                        </span>
                      }
                    >
                      <For each={pack.permissions.scopes}>{(scope) => <Tag>{scope}</Tag>}</For>
                    </Show>
                  </span>
                </div>
              }
            >
              <div class="flex shrink-0 items-center gap-1">
                <ButtonV2 variant="ghost-muted" size="small" onClick={() => open(pack, false)}>
                  {language.t("ops.marketplace.pack.preview")}
                </ButtonV2>
                <ButtonV2 variant="neutral" size="small" onClick={() => open(pack, true)}>
                  {language.t("ops.marketplace.pack.install")}
                </ButtonV2>
              </div>
            </SettingsRowV2>
          )}
        </For>
      </SettingsListV2>
    </section>
  )
}

export const TeamSuperskillLibrary = (props: {
  existing: readonly SuperskillSummary[]
  onInstall: Install
}) => {
  const language = useLanguage()
  const platform = usePlatform()
  const urlID = createUniqueId()
  const [url, setUrl] = createSignal("")
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal("")
  const [pack, setPack] = createSignal<SuperskillPack>()
  const [source, setSource] = createSignal("")
  let fileInput: HTMLInputElement | undefined

  const accept = (text: string, origin: string) => {
    const result = parseSuperskillPackJSON(text)
    if (!result.ok) {
      const first = result.issues[0]
      if (!first) return
      setPack(undefined)
      setSource("")
      setError(
        first.code === "unsupported-format" || (first.code === "missing-field" && first.path === "format")
          ? language.t("ops.marketplace.team.notSuperskillPack")
          : packIssueMessage(language, first),
      )
      return
    }
    setPack(result.pack)
    setSource(origin)
    setError("")
  }

  const loadURL = async () => {
    if (loading()) return
    const checked = validateTeamURL(url())
    if (!checked.ok) {
      setError(
        language.t(
          checked.reason === "https"
            ? "ops.marketplace.team.httpsOnly"
            : checked.reason === "credentials"
              ? "ops.marketplace.team.credentials"
              : "ops.marketplace.team.urlInvalid",
        ),
      )
      return
    }
    setLoading(true)
    setError("")
    try {
      const response = await (platform.fetch ?? fetch)(checked.url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) throw new Error(String(response.status))
      if (response.url && new URL(response.url).protocol !== "https:") {
        setError(language.t("ops.marketplace.team.httpsOnly"))
        return
      }
      const length = Number(response.headers.get("content-length"))
      if (Number.isFinite(length) && length > PACK_MAX_BYTES) {
        setError(language.t("ops.marketplace.team.tooLarge"))
        return
      }
      const text = await response.text()
      if (byteLength(text) > PACK_MAX_BYTES) {
        setError(language.t("ops.marketplace.team.tooLarge"))
        return
      }
      accept(text, checked.url)
    } catch {
      setError(language.t("ops.marketplace.team.fetchFailed"))
    } finally {
      setLoading(false)
    }
  }

  const loadFile = async (event: Event) => {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ""
    if (!file) return
    if (file.size > PACK_MAX_BYTES) {
      setError(language.t("ops.marketplace.team.tooLarge"))
      return
    }
    const text = await file.text().catch(() => undefined)
    if (text === undefined) {
      setError(language.t("ops.marketplace.team.fileFailed"))
      return
    }
    accept(text, platform.getPathForFile?.(file) ?? file.name)
  }

  const clear = () => {
    setPack(undefined)
    setSource("")
    setError("")
    setUrl("")
  }

  return (
    <section class="settings-v2-section">
      <div class="flex flex-col gap-1">
        <h3 class="settings-v2-section-title flex items-center gap-2">
          <Icon name="folder" size="small" class="shrink-0 text-v2-icon-icon-muted" />
          {language.t("ops.marketplace.team.title")}
        </h3>
        <p class="text-[13px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {language.t("ops.marketplace.team.superskillDescription")}
        </p>
      </div>
      <div class="flex flex-col gap-3 rounded-md border border-v2-border-border-muted p-4">
        <div class="flex flex-wrap items-end gap-2">
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <label for={urlID} class="text-[11px] font-[440] text-v2-text-text-muted">
              {language.t("ops.marketplace.team.url")}
            </label>
            <TextInputV2
              id={urlID}
              type="url"
              appearance="base"
              class="!w-full"
              value={url()}
              placeholder={language.t("ops.marketplace.team.urlPlaceholder")}
              spellcheck={false}
              autocorrect="off"
              autocomplete="off"
              autocapitalize="off"
              onInput={(event) => setUrl(event.currentTarget.value)}
            />
          </div>
          <ButtonV2
            variant={loading() ? "loading" : "neutral"}
            size="small"
            disabled={loading()}
            onClick={() => void loadURL()}
          >
            {language.t("ops.marketplace.team.load")}
          </ButtonV2>
          <ButtonV2 variant="ghost-muted" size="small" onClick={() => fileInput?.click()}>
            {language.t("ops.marketplace.team.chooseFile")}
          </ButtonV2>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            class="hidden"
            aria-hidden="true"
            onChange={(event) => void loadFile(event)}
          />
        </div>
        <Show when={loading()}>
          <p role="status" class="text-[11px] font-[440] leading-[1.5] text-v2-text-text-muted">
            {language.t("ops.marketplace.team.loading")}
          </p>
        </Show>
        <Show when={error()}>
          <p role="alert" class="text-[11px] font-[440] leading-[1.5] text-v2-state-fg-danger">
            {error()}
          </p>
        </Show>
        <Show when={!pack() && !error() && !loading()}>
          <p class="text-[11px] font-[440] leading-[1.5] text-v2-text-text-muted">
            {language.t("ops.marketplace.team.empty")}
          </p>
        </Show>
        <Show when={pack()} keyed>
          {(loaded) => (
            <div class="flex flex-col gap-4 border-t border-v2-border-border-muted pt-4">
              <SuperskillPackPanel
                pack={loaded}
                existing={props.existing}
                source={source()}
                onInstall={props.onInstall}
              />
              <div>
                <ButtonV2 variant="ghost-muted" size="small" onClick={clear}>
                  {language.t("ops.marketplace.team.clear")}
                </ButtonV2>
              </div>
            </div>
          )}
        </Show>
      </div>
    </section>
  )
}
