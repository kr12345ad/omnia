import { For, Show, createMemo, createResource, createSignal, onMount } from "solid-js"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode-ai/ui/v2/dialog-v2"
import { DividerV2 } from "@opencode-ai/ui/v2/divider-v2"
import { TextareaV2 } from "@opencode-ai/ui/v2/textarea-v2"
import { TextInputV2 } from "@opencode-ai/ui/v2/text-input-v2"
import { Icon } from "@opencode-ai/ui/v2/icon"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useLocalOptional } from "@/context/local"
import { useModels } from "@/context/models"
import { usePermission } from "@/context/permission"
import { usePlatform } from "@/context/platform"
import type { PromptSession } from "@/context/prompt"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { useSettings } from "@/context/settings"
import { useTabs } from "@/context/tabs"
import {
  activeRecipeHabits,
  projectBasename,
  recipeContextFiles,
  recipeDiff,
  recipeHasPersonality,
  recipeTraits,
  RECIPE_NAME_MAX,
  useRecipes,
  type Recipe,
  type RecipeDiff,
  type RecipeHabits,
  type RecipeLayout,
} from "./recipes"
import { isLocalProvider, useOpsSettings } from "./ops-settings"
import { MAX_SESSION_RECIPES, useSessionRecipes } from "./session-recipes"
import { buildRecipePack } from "./recipe-marketplace"
import { copyPackJSON, downloadPackJSON, packFilename } from "./marketplace-share"
import { byteLength, PACK_MAX_BYTES, PACK_MAX_ITEMS } from "./marketplace-pack"
import { CommunityRecipePacks, TeamRecipeLibrary } from "./marketplace-recipe-packs"

const layoutLabels = {
  showFileTree: "ops.recipes.layout.fileTree",
  showSearch: "ops.recipes.layout.search",
  showStatus: "ops.recipes.layout.status",
  showTerminal: "ops.recipes.layout.terminal",
  showReasoningSummaries: "ops.recipes.layout.reasoning",
} as const

const traitLabels = {
  concise: "ops.recipes.trait.concise",
  detailed: "ops.recipes.trait.detailed",
  direct: "ops.recipes.trait.direct",
  exploratory: "ops.recipes.trait.exploratory",
  warm: "ops.recipes.trait.warm",
} as const

const habitLabels = {
  verifyChanges: "ops.recipes.habit.verifyChanges",
  preferTests: "ops.recipes.habit.preferTests",
  explainBeforeActing: "ops.recipes.habit.explainBeforeActing",
  askBeforeDestructive: "ops.recipes.habit.askBeforeDestructive",
  keepTerminalOpen: "ops.recipes.habit.keepTerminalOpen",
  preferLocal: "ops.recipes.habit.preferLocal",
} as const satisfies Record<keyof RecipeHabits, string>

type Language = ReturnType<typeof useLanguage>

function traitText(language: Language, value: string) {
  const key = traitLabels[value as keyof typeof traitLabels]
  return key ? language.t(key) : value
}

function habitText(language: Language, habit: keyof RecipeHabits) {
  return language.t(habitLabels[habit])
}

function recipeDate(language: Language, value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  return new Intl.DateTimeFormat(language.intl(), { dateStyle: "medium" }).format(date)
}

function attachmentLabel(language: Language, recipe: Recipe) {
  const attachment = recipe.attachment
  const source = attachment?.source ?? recipe.source
  const date = recipeDate(language, attachment?.learnedAt ?? recipe.createdAt) ?? ""
  const params = { title: attachment?.sessionTitle ?? "", date }
  if (source === "auto") {
    return attachment?.sessionTitle
      ? language.t("ops.recipes.attachment.autoFrom", params)
      : language.t("ops.recipes.attachment.auto", params)
  }
  return attachment?.sessionTitle
    ? language.t("ops.recipes.attachment.manualFrom", params)
    : language.t("ops.recipes.attachment.manual", params)
}

function monogram(recipe: Recipe) {
  const value = projectBasename(recipe.project.directory) || recipe.name
  return Array.from(value.trim()).slice(0, 2).join("").toUpperCase() || "?"
}

export const SettingsRecipes = (props: { sessionID?: string }) => {
  const language = useLanguage()
  const recipes = useRecipes()
  const dialog = useDialog()
  const serverSync = useServerSync()
  const models = useModels()
  const local = useLocalOptional()
  const permission = usePermission()
  const platform = usePlatform()
  const server = useServer()
  const settings = useSettings()
  const tabs = useTabs()
  const ops = useOpsSettings()
  const sessionRecipes = useSessionRecipes()
  const layout = useLayout()

  const [editing, setEditing] = createSignal<string | undefined>(undefined)
  const [name, setName] = createSignal("")
  const [note, setNote] = createSignal<{ id: string; value: string }>()
  const [armed, setArmed] = createSignal<string | undefined>(undefined)
  const [status, setStatus] = createSignal("")
  const [skills] = createResource(async () => {
    const list = await platform.superskills?.list().catch(() => [])
    return (list ?? []).filter((skill) => skill.enabled).map((skill) => skill.id)
  })

  const session = createMemo(() => (props.sessionID ? serverSync().session.get(props.sessionID) : undefined))
  const directory = createMemo(() => session()?.directory)
  const projectDirectory = createMemo(() => directory() ?? layout.projects.list()[0]?.worktree)
  const mode = createMemo<"work" | "chat">(() => {
    const id = props.sessionID
    if (!id) return "work"
    const stored = settings.general.sessionModes.get(id)
    if (stored) return stored
    const metadata = session()?.metadata as { mode?: unknown } | undefined
    return metadata?.mode === "chat" ? "chat" : "work"
  })
  const observedScopes = createMemo(() => {
    const id = props.sessionID
    if (!id) return []
    return [...new Set((serverSync().session.data.permission[id] ?? []).map((entry) => entry.permission))]
  })
  const currentLayout = () =>
    ({
      showFileTree: settings.general.showFileTree(),
      showSearch: settings.general.showSearch(),
      showStatus: settings.general.showStatus(),
      showTerminal: settings.general.showTerminal(),
      showReasoningSummaries: settings.general.showReasoningSummaries(),
    }) satisfies RecipeLayout

  const currentState = createMemo(() => ({
    permissions: {
      autoApprove: props.sessionID && directory() ? permission.isAutoAccepting(props.sessionID, directory()!) : false,
      scopes: observedScopes(),
    },
    superskills: skills.latest ?? [],
    layout: currentLayout(),
  }))
  const bound = createMemo(() => sessionRecipes.bindings(props.sessionID))
  const full = createMemo(() => bound().length >= MAX_SESSION_RECIPES)
  const isBound = (id: string) => bound().some((binding) => binding.recipeID === id)

  const saveName = (id: string) => {
    recipes.rename(id, name())
    setEditing(undefined)
  }

  const saveNote = (id: string) => {
    const draft = note()
    if (!draft || draft.id !== id) return
    recipes.update(id, { notes: draft.value.trim() ? draft.value : undefined })
    setNote(undefined)
    setStatus(language.t("ops.recipes.note.saved"))
  }

  const remove = (id: string) => {
    if (armed() !== id) {
      setArmed(id)
      return
    }
    recipes.remove(id)
    setArmed(undefined)
    setStatus(language.t("ops.recipes.deleted"))
  }

  const packMeta = (scope: "one" | "library", recipe?: Recipe) => ({
    id: `user.${Date.now().toString(36)}`,
    name: scope === "one" && recipe ? recipe.name : language.t("ops.marketplace.export.recipesName"),
    description:
      scope === "one"
        ? language.t("ops.marketplace.export.singleRecipeDescription")
        : language.t("ops.marketplace.export.recipesDescription"),
    author: language.t("ops.marketplace.export.author"),
  })

  const exportPack = (scope: "one" | "library", recipe?: Recipe) => {
    const list = scope === "one" && recipe ? [recipe] : recipes.list()
    if (list.length === 0) {
      setStatus(language.t("ops.marketplace.export.empty"))
      return
    }
    const pack = buildRecipePack(list, packMeta(scope, recipe))
    const limited = list.length > PACK_MAX_ITEMS
    const value = JSON.stringify(pack, null, 2)
    if (byteLength(value) > PACK_MAX_BYTES) {
      setStatus(language.t("ops.marketplace.export.tooLarge"))
      return
    }
    downloadPackJSON(packFilename(pack.name, "recipe", scope === "library"), value)
    setStatus(
      language.t(limited ? "ops.marketplace.export.downloadedLimited" : "ops.marketplace.export.downloaded", {
        name: pack.name,
        limit: String(PACK_MAX_ITEMS),
      }),
    )
  }

  const sharePack = async (scope: "one" | "library", recipe?: Recipe) => {
    const list = scope === "one" && recipe ? [recipe] : recipes.list()
    if (list.length === 0) {
      setStatus(language.t("ops.marketplace.export.empty"))
      return
    }
    const pack = buildRecipePack(list, packMeta(scope, recipe))
    const limited = list.length > PACK_MAX_ITEMS
    const value = JSON.stringify(pack)
    if (byteLength(value) > PACK_MAX_BYTES) {
      setStatus(language.t("ops.marketplace.export.tooLarge"))
      return
    }
    const copied = await copyPackJSON(value)
    setStatus(
      language.t(
        copied
          ? limited
            ? "ops.marketplace.export.copiedLimited"
            : "ops.marketplace.export.copied"
          : "ops.marketplace.export.copyFailed",
        { name: pack.name, limit: String(PACK_MAX_ITEMS) },
      ),
    )
  }

  const installRecipes = (items: Recipe[]) => {
    const added = recipes.addMany(items)
    setStatus(
      added.length > 0
        ? language.t("ops.marketplace.pack.addedToLibrary", { count: String(added.length) })
        : language.t("ops.marketplace.pack.noNewItems"),
    )
    return added.length
  }

  const launch = async (recipe: Recipe) => {
    const current = currentState()
    const liveSkills =
      skills.latest ??
      ((await platform.superskills?.list().catch(() => [])) ?? [])
        .filter((skill) => skill.enabled)
        .map((skill) => skill.id)
    const diff = recipeDiff(recipe, {
      permissions: current.permissions,
      superskills: liveSkills,
      layout: current.layout,
    })
    const blockedModel =
      ops.state.localOnly && recipe.model && !isLocalProvider({ id: recipe.model.providerID })
        ? recipe.model
        : undefined
    void dialog.push(() => (
      <DialogRecipeLaunch
        recipe={recipe}
        diff={diff}
        blockedModel={blockedModel}
        onConfirm={() => void confirmLaunch(recipe, diff, blockedModel)}
      />
    ))
  }

  // Widening auto-approval is the only permission change this client can
  // apply. Scopes are recorded and shown, but the server still approves each
  // action, so a recipe can never mint grants by itself.
  const applyPreferences = async (recipe: Recipe, diff: RecipeDiff) => {
    if (diff.permissions.widenAutoApprove && !permission.isAutoAcceptingDirectory(recipe.project.directory)) {
      permission.toggleAutoAcceptDirectory(recipe.project.directory)
    }
    const api = platform.superskills
    if (api) {
      for (const id of diff.superskills.enable) {
        const skill = await api.get(id).catch(() => undefined)
        if (skill) await api.save({ ...skill, enabled: true }).catch(() => undefined)
      }
    }
    settings.general.setShowFileTree(recipe.layout.showFileTree)
    settings.general.setShowSearch(recipe.layout.showSearch)
    settings.general.setShowStatus(recipe.layout.showStatus)
    settings.general.setShowTerminal(recipe.layout.showTerminal)
    settings.general.setShowReasoningSummaries(recipe.layout.showReasoningSummaries)
  }

  const localFallback = () => models.list().find((model) => isLocalProvider(model.provider))

  const confirmLaunch = async (recipe: Recipe, diff: RecipeDiff, blockedModel: Recipe["model"]) => {
    await applyPreferences(recipe, diff)
    const fallback = blockedModel ? localFallback() : undefined
    if (blockedModel && !fallback) setStatus(language.t("ops.recipes.launch.noLocalModel"))
    const tab = await tabs.newDraft(
      {
        server: server.key,
        directory: recipe.project.directory,
        worktree: recipe.project.worktree,
        mode: recipe.mode,
      },
      undefined,
      blockedModel ? undefined : recipe.model,
    )
    const target = tabs.stateValue<PromptSession>(tab, "prompt")
    if (target) {
      if (recipe.model && !blockedModel) target.model.set(recipe.model)
      if (fallback) target.model.set({ providerID: fallback.provider.id, modelID: fallback.id })
      for (const path of recipeContextFiles(recipe)) target.context.add({ type: "file", path })
    }
    if (recipe.agent) local?.agent.set(recipe.agent)
    dialog.close()
  }

  const recipeLimitStatus = () =>
    setStatus(language.t("ops.recipes.limit", { count: String(MAX_SESSION_RECIPES) }))

  const applyToSession = async (recipe: Recipe, diff: RecipeDiff) => {
    const id = props.sessionID
    if (!id) return
    if (sessionRecipes.full(id) && !isBound(recipe.id)) {
      recipeLimitStatus()
      dialog.close()
      return
    }
    // The model stays with the running session; recipes loaded mid-session
    // must not silently switch the provider a turn is already using.
    await applyPreferences(recipe, diff)
    const result = sessionRecipes.set(id, recipe)
    if (!result.ok) {
      recipeLimitStatus()
      dialog.close()
      return
    }
    setStatus(language.t("ops.recipes.applied", { name: recipe.name }))
    dialog.close()
  }

  const useInSession = async (recipe: Recipe) => {
    const id = props.sessionID
    if (!id) return
    if (sessionRecipes.full(id) && !isBound(recipe.id)) {
      recipeLimitStatus()
      return
    }
    const current = currentState()
    const liveSkills =
      skills.latest ??
      ((await platform.superskills?.list().catch(() => [])) ?? [])
        .filter((skill) => skill.enabled)
        .map((skill) => skill.id)
    const diff = recipeDiff(recipe, {
      permissions: current.permissions,
      superskills: liveSkills,
      layout: current.layout,
    })
    const blockedModel =
      ops.state.localOnly && recipe.model && !isLocalProvider({ id: recipe.model.providerID })
        ? recipe.model
        : undefined
    void dialog.push(() => (
      <DialogRecipeLaunch
        recipe={recipe}
        diff={diff}
        blockedModel={blockedModel}
        target="session"
        onConfirm={() => void applyToSession(recipe, diff)}
      />
    ))
  }

  const clearFromSession = (recipe: Recipe) => {
    const id = props.sessionID
    if (!id) return
    sessionRecipes.clear(id, recipe.id)
    setStatus(language.t("ops.recipes.cleared", { name: recipe.name }))
  }

  onMount(() => {
    if (!platform.superskills) setStatus(language.t("ops.recipes.superskillsUnavailable"))
  })

  return (
    <div class="settings-v2-section pt-10">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="flex min-w-0 flex-col gap-1">
          <h3 class="settings-v2-section-title flex items-center gap-2">
            <Icon name="fork-knife" size="small" class="text-v2-icon-icon-muted" />
            {language.t("ops.recipes.title")}
          </h3>
          <p class="text-[13px] font-[440] text-v2-text-text-muted">{language.t("ops.recipes.description")}</p>
          <p class="text-[11px] font-[440] text-v2-text-text-faint">{language.t("ops.recipes.autoOnly")}</p>
          <Show when={props.sessionID && bound().length > 0}>
            <p class="text-[11px] font-[440] text-v2-text-text-muted">
              {language.t("ops.recipes.active", {
                count: String(bound().length),
                max: String(MAX_SESSION_RECIPES),
              })}
            </p>
          </Show>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <ButtonV2
            size="small"
            variant="ghost-muted"
            icon="outline-square-arrow"
            disabled={recipes.list().length === 0}
            onClick={() => exportPack("library")}
          >
            {language.t("ops.marketplace.export.exportLibrary")}
          </ButtonV2>
          <ButtonV2
            size="small"
            variant="ghost-muted"
            icon="outline-share"
            disabled={recipes.list().length === 0}
            onClick={() => void sharePack("library")}
          >
            {language.t("ops.marketplace.export.shareLibrary")}
          </ButtonV2>
        </div>
      </div>

      <div class="flex flex-col gap-2 pt-3">
        <Show when={recipes.list().length === 0}>
          <div class="rounded-md border border-v2-border-border-muted p-3 text-[13px] font-[440] text-v2-text-text-muted">
            {language.t("ops.recipes.empty")}
          </div>
        </Show>
        <For each={recipes.list()}>
          {(recipe) => {
            const traits = () => recipeTraits(recipe)
            const habits = () => activeRecipeHabits(recipe.habits)
            return (
              <div data-slot="recipe-card" class="flex flex-col gap-3 rounded-md border border-v2-border-border-muted p-4">
                <div class="flex items-start gap-3">
                  <div
                    aria-hidden="true"
                    class="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-v2-background-bg-layer-02 text-[11px] font-[600] text-v2-text-text-muted"
                  >
                    {monogram(recipe)}
                  </div>
                  <div class="flex min-w-0 flex-1 flex-col gap-1">
                    <Show
                      when={editing() === recipe.id}
                      fallback={
                        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span class="min-w-0 truncate text-[14px] font-[600] text-v2-text-text-base">{recipe.name}</span>
                          <Show when={isBound(recipe.id)}>
                            <span class="shrink-0 rounded-full bg-v2-background-bg-layer-02 px-1.5 py-0.5 text-[10px] font-[500] text-v2-text-text-muted">
                              {language.t("ops.recipes.inSession")}
                            </span>
                          </Show>
                        </div>
                      }
                    >
                      <TextInputV2
                        appearance="base"
                        maxLength={RECIPE_NAME_MAX}
                        value={name()}
                        onInput={(event) => setName(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") saveName(recipe.id)
                          if (event.key === "Escape") setEditing(undefined)
                        }}
                        aria-label={language.t("ops.recipes.name")}
                      />
                    </Show>
                    <div class="flex min-w-0 items-center gap-1.5 text-[11px] text-v2-text-text-muted">
                      <span class="max-w-[180px] shrink-0 truncate" title={recipe.project.directory}>
                        {projectBasename(recipe.project.directory)}
                      </span>
                      <span class="shrink-0" aria-hidden="true">
                        ·
                      </span>
                      <span class="min-w-0 break-words whitespace-normal" title={attachmentLabel(language, recipe)}>
                        {attachmentLabel(language, recipe)}
                      </span>
                      <Show when={recipe.attachment?.refinedAt}>
                        <span
                          class="shrink-0 rounded-full bg-v2-background-bg-layer-02 px-1.5 py-0.5 text-[10px] font-[500] text-v2-text-text-faint"
                          title={language.t("ops.recipes.attachment.aiTunedHint", {
                            model: recipe.attachment?.refinedBy ?? "",
                          })}
                        >
                          {language.t("ops.recipes.attachment.aiTuned")}
                        </span>
                      </Show>
                      <Show when={recipe.frozen}>
                        <span class="shrink-0 rounded-full bg-v2-background-bg-layer-02 px-1.5 py-0.5 text-[10px] font-[500] text-v2-text-text-faint">
                          {language.t("ops.recipes.evolve.frozen")}
                        </span>
                      </Show>
                    </div>
                  </div>
                </div>
                <div class="flex flex-wrap items-center justify-end gap-1">
                    <Show when={props.sessionID}>
                      <Show
                        when={isBound(recipe.id)}
                        fallback={
                          <ButtonV2
                            size="small"
                            variant="neutral"
                            disabled={full()}
                            title={full() ? language.t("ops.recipes.limit", { count: String(MAX_SESSION_RECIPES) }) : undefined}
                            onClick={() => void useInSession(recipe)}
                          >
                            {language.t("ops.recipes.useInSession")}
                          </ButtonV2>
                        }
                      >
                        <ButtonV2 size="small" variant="ghost-muted" onClick={() => clearFromSession(recipe)}>
                          {language.t("ops.recipes.removeFromSession")}
                        </ButtonV2>
                      </Show>
                    </Show>
                    <ButtonV2 size="small" variant="neutral" onClick={() => void launch(recipe)}>
                      {language.t("ops.recipes.launch")}
                    </ButtonV2>
                    <Show when={recipe.source === "auto"}>
                      <ButtonV2
                        size="small"
                        variant="ghost-muted"
                        onClick={() => recipes.update(recipe.id, { frozen: !recipe.frozen })}
                      >
                        {language.t(recipe.frozen ? "ops.recipes.evolve.resume" : "ops.recipes.evolve.freeze")}
                      </ButtonV2>
                    </Show>
                    <Show
                      when={editing() === recipe.id}
                      fallback={
                        <ButtonV2
                          size="small"
                          variant="ghost-muted"
                          onClick={() => {
                            setEditing(recipe.id)
                            setName(recipe.name)
                          }}
                        >
                          {language.t("ops.recipes.rename")}
                        </ButtonV2>
                      }
                    >
                      <ButtonV2 size="small" variant="neutral" onClick={() => saveName(recipe.id)}>
                        {language.t("ops.recipes.saveName")}
                      </ButtonV2>
                    </Show>
                    <ButtonV2 size="small" variant="ghost-muted" onClick={() => exportPack("one", recipe)}>
                      {language.t("ops.marketplace.export.export")}
                    </ButtonV2>
                    <ButtonV2 size="small" variant="ghost-muted" onClick={() => void sharePack("one", recipe)}>
                      {language.t("ops.marketplace.export.share")}
                    </ButtonV2>
                    <ButtonV2 size="small" variant="ghost-muted" onClick={() => remove(recipe.id)}>
                      {armed() === recipe.id ? language.t("ops.recipes.confirmDelete") : language.t("ops.recipes.delete")}
                    </ButtonV2>
                  </div>

                <Show
                  when={
                    recipe.persona?.headline ||
                    recipe.persona?.about ||
                    traits().length > 0 ||
                    habits().length > 0 ||
                    (recipe.conventions?.length ?? 0) > 0
                  }
                >
                  <div
                    data-slot="recipe-personality"
                    class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-3"
                  >
                    <Show when={recipe.persona?.headline}>
                      {(headline) => (
                        <p class="text-[13px] font-[500] leading-[1.4] text-v2-text-text-base">{headline()}</p>
                      )}
                    </Show>
                    <Show when={recipe.persona?.about}>
                      {(about) => (
                        <p class="text-[11px] font-[440] leading-[1.5] text-v2-text-text-muted">{about()}</p>
                      )}
                    </Show>
                    <Show when={traits().length > 0}>
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="text-[11px] font-[500] text-v2-text-text-faint">
                          {language.t("ops.recipes.traits")}
                        </span>
                        <For each={traits()}>
                          {(trait) => (
                            <span class="rounded-full bg-v2-background-bg-layer-02 px-2 py-0.5 text-[10px] font-[500] text-v2-text-text-muted">
                              {traitText(language, trait)}
                            </span>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={habits().length > 0}>
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="text-[11px] font-[500] text-v2-text-text-faint">
                          {language.t("ops.recipes.habits")}
                        </span>
                        <For each={habits()}>
                          {(habit) => (
                            <span class="rounded-full border border-v2-border-border-muted px-2 py-0.5 text-[10px] font-[500] text-v2-text-text-muted">
                              {habitText(language, habit)}
                            </span>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={recipe.conventions?.length}>
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="text-[11px] font-[500] text-v2-text-text-faint">
                          {language.t("ops.recipes.conventions")}
                        </span>
                        <For each={recipe.conventions}>
                          {(convention) => (
                            <span class="rounded-full bg-v2-background-bg-layer-02 px-2 py-0.5 text-[10px] font-[500] text-v2-text-text-muted">
                              {convention}
                            </span>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                </Show>

                <Show
                  when={recipe.notes || note()?.id === recipe.id}
                  fallback={
                    <ButtonV2
                      size="small"
                      variant="ghost-muted"
                      class="self-start"
                      onClick={() => setNote({ id: recipe.id, value: "" })}
                    >
                      {language.t("ops.recipes.note.add")}
                    </ButtonV2>
                  }
                >
                  <div data-slot="recipe-note" class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-3">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[11px] font-[500] text-v2-text-text-faint">
                        {language.t("ops.recipes.note.title")}
                      </span>
                      <Show when={note()?.id !== recipe.id}>
                        <ButtonV2
                          size="small"
                          variant="ghost-muted"
                          onClick={() => setNote({ id: recipe.id, value: recipe.notes ?? "" })}
                        >
                          {language.t("ops.recipes.note.edit")}
                        </ButtonV2>
                      </Show>
                    </div>
                    <Show
                      when={note()?.id === recipe.id ? note() : undefined}
                      fallback={
                        <Show when={recipe.notes}>
                          {(notes) => (
                            <p class="whitespace-pre-wrap text-[12px] font-[440] leading-[1.55] text-v2-text-text-muted">
                              {notes()}
                            </p>
                          )}
                        </Show>
                      }
                    >
                      {(draft) => (
                        <>
                          <TextareaV2
                            rows={3}
                            maxLength={1000}
                            value={draft().value}
                            placeholder={language.t("ops.recipes.note.placeholder")}
                            aria-label={language.t("ops.recipes.note.title")}
                            onInput={(event) => setNote({ id: recipe.id, value: event.currentTarget.value })}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") {
                                event.preventDefault()
                                setNote(undefined)
                              }
                              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                                event.preventDefault()
                                saveNote(recipe.id)
                              }
                            }}
                          />
                          <div class="flex justify-end gap-1.5">
                            <ButtonV2 size="small" variant="ghost-muted" onClick={() => setNote(undefined)}>
                              {language.t("common.cancel")}
                            </ButtonV2>
                            <ButtonV2 size="small" variant="neutral" onClick={() => saveNote(recipe.id)}>
                              {language.t("ops.recipes.note.save")}
                            </ButtonV2>
                          </div>
                        </>
                      )}
                    </Show>
                  </div>
                </Show>

                <div class="flex flex-wrap gap-x-2 gap-y-1 border-t border-v2-border-border-muted pt-3 text-[11px] text-v2-text-text-faint">
                  <span>
                    {recipe.mode === "chat" ? language.t("ops.recipes.mode.chat") : language.t("ops.recipes.mode.work")}
                  </span>
                  <Show when={recipe.agent}>
                    {(agent) => <span>{language.t("ops.recipes.summary.agent", { agent: agent() })}</span>}
                  </Show>
                  <Show when={recipe.model}>
                    {(model) => (
                      <span>
                        {language.t("ops.recipes.summary.model", {
                          model: `${model().providerID}/${model().modelID}`,
                        })}
                      </span>
                    )}
                  </Show>
                  <span>{language.t("ops.recipes.summary.superskills", { count: String(recipe.superskills.length) })}</span>
                  <span>{language.t("ops.recipes.summary.scopes", { count: String(recipe.permissions.scopes.length) })}</span>
                  <span>{language.t("ops.recipes.summary.files", { count: String(recipeContextFiles(recipe).length) })}</span>
                </div>
              </div>
            )
          }}
        </For>
        <Show when={status()}>
          {(line) => (
            <div role="status" class="text-[11px] font-[440] text-v2-text-text-muted">
              {line()}
            </div>
          )}
        </Show>
      </div>

      <CommunityRecipePacks
        existing={recipes.list()}
        directory={projectDirectory()}
        currentScopes={props.sessionID ? observedScopes() : undefined}
        onInstall={installRecipes}
      />

      <TeamRecipeLibrary
        existing={recipes.list()}
        directory={projectDirectory()}
        currentScopes={props.sessionID ? observedScopes() : undefined}
        onInstall={installRecipes}
      />
    </div>
  )
}

const RecipePersonality = (props: { recipe: Recipe }) => {
  const language = useLanguage()
  const traits = createMemo(() => recipeTraits(props.recipe))
  const habits = createMemo(() => activeRecipeHabits(props.recipe.habits))
  const conventions = createMemo(() => props.recipe.conventions ?? [])

  return (
    <Show when={recipeHasPersonality(props.recipe)}>
      <section
        data-slot="recipe-personality-preview"
        class="flex flex-col gap-3 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-4"
      >
        <div class="flex flex-col gap-1">
          <span class="text-[12px] font-[600] text-v2-text-text-base">
            {language.t("ops.recipes.launch.personality")}
          </span>
          <span class="text-[11px] font-[440] text-v2-text-text-muted">
            {language.t("ops.recipes.launch.personalityNote")}
          </span>
        </div>
        <Show when={props.recipe.persona?.headline}>
          {(headline) => <p class="text-[13px] font-[500] leading-[1.4] text-v2-text-text-base">{headline()}</p>}
        </Show>
        <Show when={props.recipe.persona?.about}>
          {(about) => (
            <p class="text-[11px] font-[440] leading-[1.5] text-v2-text-text-muted">{about()}</p>
          )}
        </Show>
        <Show when={traits().length > 0}>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] font-[500] text-v2-text-text-faint">
              {language.t("ops.recipes.traits")}
            </span>
            <For each={traits()}>
              {(trait) => (
                <span class="rounded-full bg-v2-background-bg-layer-02 px-2 py-0.5 text-[10px] font-[500] text-v2-text-text-muted">
                  {traitText(language, trait)}
                </span>
              )}
            </For>
          </div>
        </Show>
        <Show when={habits().length > 0}>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] font-[500] text-v2-text-text-faint">
              {language.t("ops.recipes.habits")}
            </span>
            <For each={habits()}>
              {(habit) => (
                <span class="rounded-full border border-v2-border-border-muted px-2 py-0.5 text-[10px] font-[500] text-v2-text-text-muted">
                  {habitText(language, habit)}
                </span>
              )}
            </For>
          </div>
        </Show>
        <Show when={conventions().length > 0}>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] font-[500] text-v2-text-text-faint">
              {language.t("ops.recipes.conventions")}
            </span>
            <For each={conventions()}>
              {(convention) => (
                <span class="rounded-full bg-v2-background-bg-layer-02 px-2 py-0.5 text-[10px] font-[500] text-v2-text-text-muted">
                  {convention}
                </span>
              )}
            </For>
          </div>
        </Show>
        <Show when={props.recipe.notes}>
          {(notes) => (
            <div class="flex flex-col gap-1 border-t border-v2-border-border-muted pt-3">
              <span class="text-[11px] font-[500] text-v2-text-text-faint">
                {language.t("ops.recipes.note.title")}
              </span>
              <p class="whitespace-pre-wrap text-[12px] font-[440] leading-[1.55] text-v2-text-text-muted">
                {notes()}
              </p>
            </div>
          )}
        </Show>
      </section>
    </Show>
  )
}

const DialogRecipeLaunch = (props: {
  recipe: Recipe
  diff: RecipeDiff
  blockedModel?: Recipe["model"]
  target?: "draft" | "session"
  onConfirm: () => void
}) => {
  const language = useLanguage()
  const dialog = useDialog()
  const scopeAdds = createMemo(() => props.diff.permissions.scopesAdded)
  const scopeRemovals = createMemo(() => props.diff.permissions.scopesRemoved)
  const session = () => props.target === "session"

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitle>
          {session() ? language.t("ops.recipes.use.title") : language.t("ops.recipes.launch.title")}
        </DialogTitle>
      </DialogHeader>
      <DividerV2 />
      <DialogBody class="flex max-h-[min(560px,calc(100vh-160px))] w-full flex-col gap-5 overflow-y-auto! px-5 py-5">
        <div class="text-[13px] font-[440] leading-[1.5] text-v2-text-text-base">
          {session()
            ? language.t("ops.recipes.use.description", { name: props.recipe.name })
            : language.t("ops.recipes.launch.description", { name: props.recipe.name })}
        </div>
        <Show when={session()}>
          <div class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3 py-2 text-[11px] font-[440] text-v2-text-text-muted">
            {language.t("ops.recipes.use.note")}
          </div>
        </Show>

        <RecipePersonality recipe={props.recipe} />

        <section class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-4">
          <span class="text-[12px] font-[600] text-v2-text-text-base">{language.t("ops.recipes.launch.project")}</span>
          <span class="min-w-0 truncate text-[11px] text-v2-text-text-muted" title={props.recipe.project.directory}>
            {props.recipe.project.directory}
          </span>
          <span class="text-[11px] text-v2-text-text-muted">
            {props.recipe.mode === "chat" ? language.t("ops.recipes.mode.chat") : language.t("ops.recipes.mode.work")}
          </span>
          <span class="min-w-0 truncate text-[11px] text-v2-text-text-muted" title={attachmentLabel(language, props.recipe)}>
            {attachmentLabel(language, props.recipe)}
          </span>
          <Show when={props.recipe.agent}>
            {(agent) => (
              <span class="text-[11px] text-v2-text-text-muted">
                {language.t("ops.recipes.launch.agent", { agent: agent() })}
              </span>
            )}
          </Show>
          <Show when={props.recipe.model}>
            {(model) => (
              <span class="text-[11px] text-v2-text-text-muted">
                {language.t("ops.recipes.launch.model", { model: `${model().providerID}/${model().modelID}` })}
              </span>
            )}
          </Show>
          <Show when={props.blockedModel}>
            {(model) => (
              <span class="text-[11px] text-v2-state-fg-warning">
                {session()
                  ? language.t("ops.recipes.use.modelBlocked", { model: `${model().providerID}/${model().modelID}` })
                  : language.t("ops.recipes.launch.modelBlocked", { model: `${model().providerID}/${model().modelID}` })}
              </span>
            )}
          </Show>
          <Show when={session()}>
            <span class="text-[11px] text-v2-text-text-muted">{language.t("ops.recipes.use.modelNote")}</span>
          </Show>
        </section>

        <section class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-4">
          <span class="text-[12px] font-[600] text-v2-text-text-base">{language.t("ops.recipes.launch.permissions")}</span>
          <Show
            when={props.diff.permissions.widenAutoApprove || scopeAdds().length > 0}
            fallback={
              <span class="text-[11px] text-v2-text-text-muted">{language.t("ops.recipes.launch.permissionsSame")}</span>
            }
          >
            <Show when={props.diff.permissions.widenAutoApprove}>
              <span class="text-[11px] text-v2-state-fg-warning">
                {language.t("ops.recipes.launch.autoApproveWiden", { directory: props.recipe.project.directory })}
              </span>
            </Show>
            <Show when={scopeAdds().length > 0}>
              <span class="text-[11px] text-v2-state-fg-warning">
                {language.t("ops.recipes.launch.scopesWiden", { scopes: scopeAdds().join(", ") })}
              </span>
            </Show>
          </Show>
          <Show when={scopeRemovals().length > 0}>
            <span class="text-[11px] text-v2-text-text-muted">
              {language.t("ops.recipes.launch.scopesNarrow", { scopes: scopeRemovals().join(", ") })}
            </span>
          </Show>
          <span class="text-[11px] text-v2-text-text-muted">{language.t("ops.recipes.launch.scopesNote")}</span>
        </section>

        <Show when={props.diff.superskills.enable.length > 0}>
          <section class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-4">
            <span class="text-[12px] font-[600] text-v2-text-text-base">{language.t("ops.recipes.launch.superskills")}</span>
            <span class="text-[11px] text-v2-state-fg-warning">
              {language.t("ops.recipes.launch.superskillsEnable", { ids: props.diff.superskills.enable.join(", ") })}
            </span>
            <span class="text-[11px] text-v2-text-text-muted">{language.t("ops.recipes.launch.superskillsNote")}</span>
          </section>
        </Show>

        <Show when={props.diff.layout.length > 0}>
          <section class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-4">
            <span class="text-[12px] font-[600] text-v2-text-text-base">{language.t("ops.recipes.launch.layout")}</span>
            <For each={props.diff.layout}>
              {(change) => (
                <span class="text-[11px] text-v2-text-text-muted">
                  {language.t(layoutLabels[change.key])}:{" "}
                  {language.t(change.from ? "ops.recipes.launch.on" : "ops.recipes.launch.off")} →{" "}
                  {language.t(change.to ? "ops.recipes.launch.on" : "ops.recipes.launch.off")}
                </span>
              )}
            </For>
          </section>
        </Show>

        <Show when={!session() && recipeContextFiles(props.recipe).length > 0}>
          <section class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-4">
            <span class="text-[12px] font-[600] text-v2-text-text-base">{language.t("ops.recipes.launch.context")}</span>
            <For each={recipeContextFiles(props.recipe)}>
              {(path) => (
                <span class="min-w-0 truncate text-[11px] text-v2-text-text-muted" title={path}>
                  {path}
                </span>
              )}
            </For>
          </section>
        </Show>
      </DialogBody>
      <DividerV2 />
      <DialogFooter>
        <ButtonV2 size="normal" variant="ghost-muted" onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </ButtonV2>
        <ButtonV2 size="normal" variant="neutral" onClick={props.onConfirm}>
          {session() ? language.t("ops.recipes.use.confirm") : language.t("ops.recipes.launch.confirm")}
        </ButtonV2>
      </DialogFooter>
    </Dialog>
  )
}
