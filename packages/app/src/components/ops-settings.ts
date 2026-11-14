import { createStore } from "solid-js/store"

// App-local operational settings shared by the General settings page and the
// composer. They live next to the UI rather than in the server config because
// both are sender-side guards: the server has no locality or budget metadata
// to enforce them with.
export interface OpsSettingsState {
  localOnly: boolean
  /** Caps applied to new sessions until the session gets its own budget. */
  defaultBudgetUsd: number | null
  /** Per-session caps, keyed by session id. */
  budgets: Record<string, number>
  /** Save a deterministic workspace recipe once a session gets long. */
  autoRecipes: boolean
}

const STORAGE_KEY = "omnia.ops-settings.v1"

const defaultState: OpsSettingsState = {
  localOnly: false,
  defaultBudgetUsd: null,
  budgets: {},
  autoRecipes: true,
}

function load(): OpsSettingsState {
  if (typeof localStorage === "undefined") return { ...defaultState }
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null")
    if (typeof parsed !== "object" || parsed === null) return { ...defaultState }
    const value = parsed as Record<string, unknown>
    const budgets =
      typeof value.budgets === "object" && value.budgets !== null
        ? Object.fromEntries(
            Object.entries(value.budgets as Record<string, unknown>).flatMap(([key, budget]) =>
              typeof budget === "number" && Number.isFinite(budget) && budget > 0 ? [[key, budget]] : [],
            ),
          )
        : {}
    return {
      localOnly: value.localOnly === true,
      defaultBudgetUsd:
        typeof value.defaultBudgetUsd === "number" && Number.isFinite(value.defaultBudgetUsd) && value.defaultBudgetUsd > 0
          ? value.defaultBudgetUsd
          : null,
      budgets,
      autoRecipes: typeof value.autoRecipes === "boolean" ? value.autoRecipes : true,
    }
  } catch {
    return { ...defaultState }
  }
}

const [ops, setOps] = createStore<OpsSettingsState>(load())

function save() {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ops))
  } catch {
    // A full or disabled storage must not break sending.
  }
}

export function budgetStatus(cost: number, budget: number | null | undefined): "untracked" | "ok" | "warning" | "blocked" {
  if (budget === null || budget === undefined || !Number.isFinite(budget) || budget <= 0) return "untracked"
  const ratio = Math.max(0, cost) / budget
  if (ratio >= 1) return "blocked"
  if (ratio >= 0.8) return "warning"
  return "ok"
}

export function sendGate(input: {
  localOnly: boolean
  provider: { id: string; name?: string; options?: Record<string, unknown>; source?: string }
  cost: number
  budget: number | null | undefined
}): "ok" | "warning" | "local-only" | "budget" {
  if (input.localOnly && !isLocalProvider(input.provider)) return "local-only"
  const status = budgetStatus(input.cost, input.budget)
  if (status === "blocked") return "budget"
  if (status === "warning") return "warning"
  return "ok"
}

// Providers have no `local` flag in the protocol yet. Known local ids and a
// loopback base URL are the only positive signals; anything we cannot prove is
// local is treated as cloud so local-only mode fails closed.
const LOCAL_PROVIDER_IDS = new Set([
  "ollama",
  "lmstudio",
  "lm-studio",
  "llamacpp",
  "llama.cpp",
  "llama-cpp",
  "localai",
  "local-ai",
  "vllm",
  "jan",
  "koboldcpp",
  "text-generation-webui",
])

const LOOPBACK = /^(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:\/|$)/i

export function isLocalProvider(provider: {
  id: string
  name?: string
  options?: Record<string, unknown>
  source?: string
}): boolean {
  const id = provider.id.toLowerCase()
  if (LOCAL_PROVIDER_IDS.has(id)) return true
  // A custom provider pointed at loopback is as local as we can establish
  // without locality metadata.
  const options = provider.options
  const base = [options?.baseURL, options?.baseUrl, options?.base_url, options?.url].find(
    (value): value is string => typeof value === "string",
  )
  if (base !== undefined && LOOPBACK.test(base)) return true
  return false
}

export function useOpsSettings() {
  return {
    state: ops,
    setLocalOnly(value: boolean) {
      setOps("localOnly", value)
      save()
    },
    setAutoRecipes(value: boolean) {
      setOps("autoRecipes", value)
      save()
    },
    setDefaultBudget(value: number | null) {
      setOps("defaultBudgetUsd", value !== null && Number.isFinite(value) && value > 0 ? value : null)
      save()
    },
    setSessionBudget(sessionID: string, value: number | null) {
      setOps("budgets", (budgets) => {
        const next = { ...budgets }
        if (value === null || !Number.isFinite(value) || value <= 0) delete next[sessionID]
        else next[sessionID] = value
        return next
      })
      save()
    },
    ensureSessionBudget(sessionID: string) {
      if (ops.budgets[sessionID] !== undefined) return
      if (ops.defaultBudgetUsd === null) return
      setOps("budgets", sessionID, ops.defaultBudgetUsd)
      save()
    },
    budgetFor(sessionID: string | undefined): number | null {
      if (sessionID === undefined) return ops.defaultBudgetUsd
      return ops.budgets[sessionID] ?? ops.defaultBudgetUsd
    },
  }
}
