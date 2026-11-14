import { createEffect, createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { useLocal } from "@/context/local"
import { usePermission } from "@/context/permission"
import { usePlatform } from "@/context/platform"
import { useSDK } from "@/context/sdk"
import { useSettings } from "@/context/settings"
import { useSync } from "@/context/sync"
import { showToast } from "@/utils/toast"
import {
  buildRecipePersona,
  projectBasename,
  sessionRecipeEvidence,
  useRecipes,
  type RecipeLayout,
} from "./recipes"
import { useOpsSettings } from "./ops-settings"
import { sessionRecipeBinding } from "./session-recipes"

// A deterministic recipe is captured after this many user prompts. Twelve is
// long enough to show a working pattern and short enough that the pattern is
// still recognizable when the recipe appears in Settings.
export const AUTO_RECIPE_TURNS = 12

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

function markCaptured(sessionID: string) {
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
  return readCaptured()[sessionID] !== undefined
}

const inFlight = new Set<string>()

/**
 * Watches the open session and, once it has enough turns to show how the user
 * actually works, saves a recipe locally. It captures configuration plus a
 * deterministic working-style profile: prompt shape, approval habits, tests,
 * terminal use, conventions evidenced by files, and the attachment context.
 * Nothing is sent anywhere, and a session that already uses a recipe is skipped.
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
    if (!ops.state.autoRecipes) return
    if (userTurns() < AUTO_RECIPE_TURNS) return
    if (wasCaptured(id) || inFlight.has(id)) return
    if (sessionRecipeBinding(id) !== undefined) return
    const recent = recipes
      .list()
      .find(
        (recipe) =>
          recipe.source === "auto" &&
          recipe.project.directory === project &&
          recipe.mode === mode() &&
          Date.now() - recipe.updatedAt < 7 * 24 * 60 * 60 * 1000,
      )
    if (recent) {
      markCaptured(id)
      return
    }
    const scopes = observedScopes()
    const files = pinnedContext()
    const recipeMode = mode()
    const recipeLayout = layout()
    const agent = local.agent.current()?.name
    const model = local.model.current()
    const variant = local.model.variant.current() ?? null
    const autoApprove = permission.isAutoAccepting(id, project)
    const projectName = projectBasename(project)
    const sessionTitle = session()?.title
    const name = language.t("ops.recipes.auto.name", { project: projectName })
    const evidence = sessionRecipeEvidence({
      messages: sync().data.message[id] ?? [],
      parts: sync().data.part,
    })
    const directorySDK = sdk()

    inFlight.add(id)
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
        recipes.create({
          name,
          project: { directory: project },
          mode: recipeMode,
          agent,
          model: model
            ? { providerID: model.provider.id, modelID: model.id, variant }
            : undefined,
          permissions: { autoApprove, scopes },
          superskills: enabled.filter((skill) => skill.enabled).map((skill) => skill.id),
          layout: recipeLayout,
          pinnedContext: files,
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
        markCaptured(id)
        showToast({
          title: language.t("ops.recipes.auto.created"),
          description: name,
        })
      } finally {
        inFlight.delete(id)
      }
    })()
  })

  return null
}
