import { createEffect, createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { useLocal } from "@/context/local"
import { usePermission } from "@/context/permission"
import { usePlatform } from "@/context/platform"
import { useSDK, type DirectorySDK } from "@/context/sdk"
import { useSettings } from "@/context/settings"
import { useSync } from "@/context/sync"
import { showToast } from "@/utils/toast"
import {
  buildRecipePersona,
  projectBasename,
  sessionRecipeEvidence,
  useRecipes,
  type Recipe,
  type RecipeInput,
  type RecipeLayout,
} from "./recipes"
import {
  buildRecipeRefinePrompt,
  extractRecipeProfile,
  isRecipeRefineSession,
  mergeRecipeRefinement,
  RECIPE_REFINE_SYSTEM,
  RECIPE_REFINE_TIMEOUT_MS,
  shouldRefineRecipe,
  type RecipeRefineEvidence,
} from "./recipe-refine"
import { isLocalProvider, useOpsSettings } from "./ops-settings"
import { recipeCaptureNotice, selectRecipeCapture } from "./recipe-capture"
import { sessionRecipeBindings } from "./session-recipes"

// A deterministic recipe is captured after this many user prompts. Six is
// enough to show a working pattern while the session is still recognizable.
export const AUTO_RECIPE_TURNS = 6

const CAPTURED_KEY = "omnia.recipes.auto.v1"
const MAX_CAPTURED = 400

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readCaptured(): Record<string, number> {
  if (typeof localStorage === "undefined") return {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CAPTURED_KEY) ?? "{}")
    if (!isRecord(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([id, at]) => (typeof at === "number" ? [[id, at]] : [])),
    )
  } catch {
    return {}
  }
}

// Storage can be unavailable or cleared between visits. The process-local set
// still keeps this session to one capture while the app is running.
const capturedThisProcess = new Set<string>()

function markCaptured(sessionID: string) {
  capturedThisProcess.add(sessionID)
  if (typeof localStorage === "undefined") return
  try {
    const now = Date.now()
    const entries = Object.entries({ ...readCaptured(), [sessionID]: now })
      .sort(([, left], [, right]) => right - left)
      .slice(0, MAX_CAPTURED)
    localStorage.setItem(CAPTURED_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // Capturing again after a storage failure is harmless; losing a recipe is not.
  }
}

function wasCaptured(sessionID: string): boolean {
  return capturedThisProcess.has(sessionID) || readCaptured()[sessionID] !== undefined
}

const inFlight = new Set<string>()

/**
 * Watches the open session and, once it has enough turns to show how the user
 * actually works, saves a deterministic recipe locally. Configuration and a
 * working-style profile are derived from real evidence immediately; then a
 * compact evidence summary is sent to the session's model to refine the profile.
 * The deterministic recipe stays if refinement is unavailable or fails. A
 * session creates at most one recipe and later evolves that recipe or an
 * automatic recipe bound to the session; subagent sessions never capture.
 */
export function SessionRecipesAuto() {
  const params = useParams<{ id?: string }>()
  const language = useLanguage()
  const recipes = useRecipes()
  const ops = useOpsSettings()
  const local = useLocal()
  const permission = usePermission()
  const platform = usePlatform()
  const sdk = useSDK()
  const settings = useSettings()
  const sync = useSync()

  const sessionID = createMemo(() => params.id)
  const session = createMemo(() => {
    const id = sessionID()
    return id ? sync().session.get(id) : undefined
  })
  const directory = createMemo(() => session()?.directory)
  const userTurns = createMemo(() => {
    const id = sessionID()
    if (!id) return 0
    return (sync().data.message[id] ?? []).filter((message) => message.role === "user").length
  })
  const observedScopes = createMemo(() => {
    const id = sessionID()
    if (!id) return []
    return [...new Set((sync().data.permission[id] ?? []).map((entry) => entry.permission))]
  })
  const pinnedContext = createMemo(() => {
    const id = sessionID()
    if (!id) return []
    const files = (sync().data.message[id] ?? []).flatMap((message) =>
      message.role === "user"
        ? (message.summary?.diffs ?? []).flatMap((diff) => (typeof diff.file === "string" ? [diff.file] : []))
        : [],
    )
    return [...new Set(files)].slice(0, 12)
  })
  const mode = createMemo<"work" | "chat">(() => {
    const id = sessionID()
    if (!id) return "work"
    const stored = settings.general.sessionModes.get(id)
    if (stored) return stored
    const metadata = session()?.metadata as { mode?: unknown } | undefined
    return metadata?.mode === "chat" ? "chat" : "work"
  })
  const layout = createMemo<RecipeLayout>(() => ({
    showFileTree: settings.general.showFileTree(),
    showSearch: settings.general.showSearch(),
    showStatus: settings.general.showStatus(),
    showTerminal: settings.general.showTerminal(),
    showReasoningSummaries: settings.general.showReasoningSummaries(),
  }))

  createEffect(() => {
    const id = sessionID()
    const project = directory()
    if (!id || !project) return
    if (isRecipeRefineSession(session()?.metadata)) return
    if (!ops.state.autoRecipes) return
    if (userTurns() < AUTO_RECIPE_TURNS) return
    if (inFlight.has(id)) return
    // Evolution is session-scoped: a session may evolve the recipe it created
    // or one it explicitly has in context. It must never rewrite another
    // session's recipe just because they share a project, and a session that
    // already produced a recipe never creates a second one.
    const capture = selectRecipeCapture({
      sessionID: id,
      child: !!session()?.parentID,
      captured: wasCaptured(id),
      bindings: sessionRecipeBindings(id),
      recipes: recipes.list(),
    })
    if (capture.action === "skip") {
      if (capture.reason === "frozen") markCaptured(id)
      return
    }
    const existing = capture.action === "evolve" ? capture.recipe : undefined
    const scopes = observedScopes()
    const files = pinnedContext()
    const recipeMode = mode()
    const recipeLayout = layout()
    const agent = local.agent.current()?.name
    const model = local.model.current()
    const variant = local.model.variant.current() ?? null
    const modelIsLocal = model ? isLocalProvider(model.provider) : false
    const autoApprove = permission.isAutoAccepting(id, project)
    const projectName = projectBasename(project)
    const sessionTitle = session()?.title
    const name = language.t("ops.recipes.auto.name")
    const evidence = sessionRecipeEvidence({
      messages: sync().data.message[id] ?? [],
      parts: sync().data.part,
    })
    const directorySDK = sdk()

    inFlight.add(id)
    showToast({
      title: language.t("ops.recipes.auto.started"),
      description: language.t("ops.recipes.auto.startedDescription"),
    })
    void (async () => {
      try {
        const enabled = (await platform.superskills?.list().catch(() => [])) ?? []
        const projectFiles = await directorySDK.client.file
          .list({ path: project })
          .then((result) => (result.data ?? []).filter((node) => node.type === "file").map((node) => node.name))
          .catch(() => [])
        const profile = buildRecipePersona({
          prompts: evidence.prompts,
          files: [...evidence.changedFiles, ...evidence.attachedFiles],
          changedFiles: evidence.changedFiles,
          projectFiles,
          commands: evidence.commands,
          autoApprove,
          terminal: recipeLayout.showTerminal,
          localOnly: ops.state.localOnly,
          scopes,
          agent,
          mode: recipeMode,
          projectName,
        })
        const recipeModel = model ? { providerID: model.provider.id, modelID: model.id, variant } : undefined
        const superskills = enabled.filter((skill) => skill.enabled).map((skill) => skill.id)
        const pinned = [...new Set([...(existing?.pinnedContext ?? []), ...files])].slice(0, 24)
        const profilePatch = existing
          ? (mergeRecipeRefinement(existing, {
              persona: profile.persona,
              habits: profile.habits,
              conventions: profile.conventions,
            }) ?? {})
          : {}
        let recipe: Recipe
        if (existing) {
          recipes.update(existing.id, {
            ...profilePatch,
            pinnedContext: pinned,
            attachment: {
              ...(existing.attachment ?? {}),
              source: "auto",
              learnedAt: existing.attachment?.learnedAt ?? Date.now(),
              files: [...new Set([...(existing.attachment?.files ?? []), ...files])].slice(0, 24),
              projectName,
            },
            source: "auto",
          })
          recipe = recipes.get(existing.id) ?? existing
        } else {
          recipe = recipes.create({
            name,
            nameSource: "auto",
            project: { directory: project },
            mode: recipeMode,
            agent,
            model: recipeModel,
            permissions: { autoApprove, scopes },
            superskills,
            layout: recipeLayout,
            pinnedContext: pinned,
            ...(profile.persona ? { persona: profile.persona } : {}),
            ...(profile.habits ? { habits: profile.habits } : {}),
            ...(profile.conventions?.length ? { conventions: profile.conventions } : {}),
            attachment: {
              source: "auto",
              sessionTitle,
              sessionID: id,
              learnedAt: Date.now(),
              files,
              projectName,
            },
            source: "auto",
            sourceSessionID: id,
          })
        }
        markCaptured(id)
        const notice = recipeCaptureNotice({
          created: existing === undefined,
          name: recipe.name,
          sessionTitle,
        })
        showToast({
          title: language.t(notice.titleKey),
          description: language.t(notice.descriptionKey, notice.params),
        })
        void refineRecipeInBackground({
          client: directorySDK.client,
          directory: project,
          recipe,
          evidence: {
            prompts: evidence.prompts,
            commands: evidence.commands,
            changedFiles: evidence.changedFiles,
            conventions: profile.conventions ?? [],
            agent,
            model: recipe.model,
            mode: recipeMode,
            layout: recipeLayout,
            autoApprove,
            scopes,
            projectName,
            sessionTitle,
          },
          localOnly: ops.state.localOnly,
          modelIsLocal,
          current: () => recipes.get(recipe.id),
          update: (recipeID, patch) => recipes.update(recipeID, patch),
        })
      } finally {
        inFlight.delete(id)
      }
    })()
  })

  return null
}

async function refineRecipeInBackground(input: {
  client: DirectorySDK["client"]
  directory: string
  recipe: Recipe
  evidence: RecipeRefineEvidence
  localOnly: boolean
  modelIsLocal: boolean
  current: () => Recipe | undefined
  update: (id: string, patch: Partial<RecipeInput>) => void
}) {
  const model = input.recipe.model
  if (!model) return
  if (!shouldRefineRecipe({ localOnly: input.localOnly, model, isLocal: () => input.modelIsLocal })) return
  const existing = input.current()
  if (!existing) return

  let temporaryID: string | undefined
  try {
    const created = await input.client.session.create({
      directory: input.directory,
      title: "Recipe refinement",
      metadata: { omnia: { recipeRefine: true } },
      // Refinement only needs one text completion. Denying every tool keeps a
      // background profile update from ever asking the user for permission or
      // opening a question dock.
      permission: [{ permission: "*", pattern: "*", action: "deny" }],
    })
    temporaryID = created.data?.id
    if (!temporaryID) return

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), RECIPE_REFINE_TIMEOUT_MS)
    })
    const request = input.client.session
      .prompt({
        sessionID: temporaryID,
        model: { providerID: model.providerID, modelID: model.modelID },
        variant: model.variant ?? undefined,
        system: RECIPE_REFINE_SYSTEM,
        parts: [{ type: "text", text: buildRecipeRefinePrompt({ ...input.evidence, profile: existing }) }],
      })
      .catch(() => undefined)
    const result = await Promise.race([request, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer)
    })
    const text = (result?.data?.parts ?? [])
      .flatMap((part) => (part.type === "text" && !part.synthetic && !part.ignored ? [part.text] : []))
      .join("\n")
    if (!text) return
    const refined = extractRecipeProfile(text)
    const current = input.current()
    if (!current) return
    const patch = mergeRecipeRefinement(current, refined)
    if (patch) {
      input.update(current.id, {
        ...patch,
        attachment: {
          ...current.attachment,
          refinedAt: Date.now(),
          refinedBy: `${model.providerID}/${model.modelID}`,
        },
      })
    }
  } catch {
    // Refinement is best-effort; the deterministic recipe remains the fallback.
  } finally {
    const sessionID = temporaryID
    if (sessionID) {
      await input.client.session
        .delete({ sessionID })
        .catch(() => input.client.session.update({ sessionID, time: { archived: Date.now() } }).catch(() => undefined))
    }
  }
}
