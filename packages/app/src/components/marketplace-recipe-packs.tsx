import { For, Show, createEffect, createMemo, createSignal, createUniqueId } from "solid-js"
import { Tag } from "@opencode-ai/ui/v2/badge-v2"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { CheckboxV2 } from "@opencode-ai/ui/v2/checkbox-v2"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode-ai/ui/v2/dialog-v2"
import { DividerV2 } from "@opencode-ai/ui/v2/divider-v2"
import { Icon } from "@opencode-ai/ui/v2/icon"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"
import {
  COMMUNITY_RECIPE_PACKS,
  parseRecipePackJSON,
  planRecipePackImport,
  type RecipePack,
  type RecipePackPlanItem,
} from "./recipe-marketplace"
import { byteLength, PACK_MAX_BYTES, validateTeamURL } from "./marketplace-pack"
import { packIssueMessage } from "./marketplace-share"
import type { Recipe } from "./recipes"

type Install = (recipes: Recipe[]) => Promise<number> | number

interface RecipePackPanelProps {
  pack: RecipePack
  existing: readonly Recipe[]
  directory?: string
  currentScopes?: readonly string[]
  source?: string
  preselect?: boolean
  onInstall: Install
  onDone?: () => void
}

const RecipePackPanel = (props: RecipePackPanelProps) => {
  const language = useLanguage()
  const plan = createMemo(() =>
    // A missing project still lets the preview list what the pack contains.
    // Installation is disabled separately; this placeholder never reaches a recipe.
    planRecipePackImport(props.pack, props.existing, { directory: props.directory ?? "." }),
  )
  const view = createMemo(() => {
    const result = plan()
    return result.ok ? result.pack : undefined
  })
  const issues = createMemo(() => {
    const result = plan()
    return result.ok ? [] : result.issues
  })
  const newItems = createMemo(
    () => view()?.items.filter((item) => item.status === "new") ?? ([] as RecipePackPlanItem[]),
  )
  const [selected, setSelected] = createSignal<string[]>(
    props.preselect === false ? [] : newItems().map((item) => item.item.id),
  )
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [status, setStatus] = createSignal("")
  let seeded = props.preselect !== false && newItems().length > 0
  createEffect(() => {
    const ids = newItems().map((item) => item.item.id)
    if (props.preselect === false || seeded || ids.length === 0) return
    seeded = true
    setSelected(ids)
  })

  const isSelected = (id: string) => selected().includes(id)
  const toggle = (id: string, checked: boolean) =>
    setSelected((current) => (checked ? [...new Set([...current, id])] : current.filter((entry) => entry !== id)))
  const scopeAdds = createMemo(() => {
    if (!props.currentScopes) return []
    const current = new Set(props.currentScopes)
    return props.pack.permissions.scopes.filter((scope) => !current.has(scope))
  })
  const selectedRecipes = () =>
    view()?.items.filter((item) => item.status === "new" && isSelected(item.item.id)).map((item) => item.recipe) ?? []

  const install = async () => {
    if (busy()) return
    if (!props.directory) {
      setError(language.t("ops.marketplace.pack.noProject"))
      return
    }
    const result = plan()
    if (!result.ok) {
      setError(packIssueMessage(language, result.issues[0]))
      return
    }
    const recipes = selectedRecipes()
    if (recipes.length === 0) {
      setError(language.t("ops.marketplace.pack.selectOne"))
      return
    }
    setBusy(true)
    setError("")
    setStatus("")
    try {
      const added = await props.onInstall(recipes)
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
          {language.t("ops.marketplace.pack.itemCount", { count: String(props.pack.recipes.length) })}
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
        <Show when={scopeAdds().length > 0}>
          <p class="text-[11px] font-[440] leading-[1.5] text-v2-state-fg-warning">
            {language.t("ops.marketplace.pack.scopeWiden", { scopes: scopeAdds().join(", ") })}
          </p>
        </Show>
        <p class="text-[11px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {language.t("ops.marketplace.pack.scopesNote")}
        </p>
      </section>

      <Show when={props.directory}>
        {(directory) => (
          <p class="min-w-0 break-words text-[11px] font-[440] text-v2-text-text-faint">
            {language.t("ops.marketplace.pack.target", { directory: directory() })}
          </p>
        )}
      </Show>
      <Show when={!props.directory}>
        <p class="text-[11px] font-[440] text-v2-state-fg-warning">
          {language.t("ops.marketplace.pack.noProject")}
        </p>
      </Show>

      <section class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-4">
        <span class="text-[12px] font-[600] text-v2-text-text-base">
          {language.t("ops.marketplace.pack.contents")}
        </span>
        <Show
          when={view()}
          fallback={
            <p class="text-[11px] font-[440] text-v2-state-fg-danger">
              {issues()[0] ? packIssueMessage(language, issues()[0]) : ""}
            </p>
          }
        >
          {(result) => (
            <For each={result().items}>
              {(item) => (
                <div class="flex flex-col gap-1 border-t border-v2-border-border-muted py-3 first:border-t-0 first:pt-0 last:pb-0">
                  <div class="flex items-start justify-between gap-3">
                    <CheckboxV2
                      class="min-w-0 flex-1"
                      checked={isSelected(item.item.id)}
                      disabled={item.status === "duplicate"}
                      onChange={(checked) => toggle(item.item.id, checked)}
                      label={
                        <span class="text-[13px] font-[530] text-v2-text-text-base">{item.item.name}</span>
                      }
                      description={item.item.description}
                    />
                    <Show when={item.status === "duplicate"}>
                      <Tag class="shrink-0">{language.t("ops.marketplace.pack.duplicate")}</Tag>
                    </Show>
                  </div>
                </div>
              )}
            </For>
          )}
        </Show>
      </section>

      <p class="text-[11px] font-[440] leading-[1.5] text-v2-text-text-muted">
        {language.t("ops.marketplace.pack.installNote")}
      </p>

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
          disabled={busy() || selectedRecipes().length === 0 || !props.directory || !view()}
          title={
            !props.directory
              ? language.t("ops.marketplace.pack.noProject")
              : selectedRecipes().length === 0
                ? language.t("ops.marketplace.pack.selectOne")
                : undefined
          }
          onClick={() => void install()}
        >
          {language.t("ops.marketplace.pack.installSelected")}
        </ButtonV2>
      </div>
    </div>
  )
}

const DialogRecipePack = (props: RecipePackPanelProps) => {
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
        <RecipePackPanel {...props} onDone={() => dialog.close()} />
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

export const CommunityRecipePacks = (props: {
  existing: readonly Recipe[]
  directory?: string
  currentScopes?: readonly string[]
  onInstall: Install
}) => {
  const language = useLanguage()
  const dialog = useDialog()

  const open = (pack: RecipePack, preselect: boolean) =>
    void dialog.push(() => (
      <DialogRecipePack
        pack={pack}
        existing={props.existing}
        directory={props.directory}
        currentScopes={props.currentScopes}
        preselect={preselect}
        onInstall={props.onInstall}
      />
    ))

  return (
    <section class="settings-v2-section">
      <div class="flex flex-col gap-1">
        <h3 class="settings-v2-section-title flex items-center gap-2">
          <Icon name="grid-plus" size="small" />
          {language.t("ops.marketplace.community.title")}
        </h3>
        <p class="text-[13px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {language.t("ops.marketplace.community.recipeDescription")}
        </p>
        <Show when={!props.directory}>
          <p class="text-[11px] font-[440] text-v2-state-fg-warning">
            {language.t("ops.marketplace.pack.noProject")}
          </p>
        </Show>
      </div>
      <SettingsListV2>
        <For each={COMMUNITY_RECIPE_PACKS}>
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
                    {language.t("ops.marketplace.pack.itemCount", { count: String(pack.recipes.length) })}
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
                <ButtonV2
                  variant="neutral"
                  size="small"
                  icon="plus"
                  disabled={!props.directory}
                  onClick={() => open(pack, true)}
                >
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

export const TeamRecipeLibrary = (props: {
  existing: readonly Recipe[]
  directory?: string
  currentScopes?: readonly string[]
  onInstall: Install
}) => {
  const language = useLanguage()
  const platform = usePlatform()
  const urlID = createUniqueId()
  const [url, setUrl] = createSignal("")
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal("")
  const [pack, setPack] = createSignal<RecipePack>()
  const [source, setSource] = createSignal("")
  let fileInput: HTMLInputElement | undefined

  const accept = (text: string, origin: string) => {
    const result = parseRecipePackJSON(text)
    if (!result.ok) {
      const first = result.issues[0]
      if (!first) return
      setPack(undefined)
      setSource("")
      setError(
        first.code === "unsupported-format" || (first.code === "missing-field" && first.path === "format")
          ? language.t("ops.marketplace.team.notRecipePack")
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
          <Icon name="folder" size="small" />
          {language.t("ops.marketplace.team.title")}
        </h3>
        <p class="text-[13px] font-[440] leading-[1.5] text-v2-text-text-muted">
          {language.t("ops.marketplace.team.recipeDescription")}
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
              <RecipePackPanel
                pack={loaded}
                existing={props.existing}
                directory={props.directory}
                currentScopes={props.currentScopes}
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
