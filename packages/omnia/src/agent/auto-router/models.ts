import type { ModelDescriptor } from "../../models/model"
import type { ModelProvider } from "../../models/provider"

export interface CostHint {
  readonly input?: number
  readonly output?: number
}

export interface AvailableModel {
  readonly providerID: string
  readonly modelID: string
  readonly local: boolean
  readonly costHint?: CostHint
  readonly descriptor?: ModelDescriptor
}

export interface AvailableModelInput {
  readonly providerID: string
  readonly modelID: string
  readonly local?: boolean
  readonly metadata?: unknown
  readonly descriptor?: ModelDescriptor
}

export const modelKey = (model: Pick<AvailableModel, "providerID" | "modelID">): string =>
  `${model.providerID}/${model.modelID}`

const finiteCost = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined

const numberAt = (metadata: Record<string, unknown>, path: readonly string[]): number | undefined => {
  const value = path.reduce<unknown>(
    (current, segment) => (typeof current === "object" && current !== null ? (current as Record<string, unknown>)[segment] : undefined),
    metadata,
  )
  return finiteCost(value)
}

// Only these metadata shapes count as a cost hint. Anything else means "no
// cost data", never a guessed price.
const COST_PATHS: ReadonlyArray<{ readonly input: readonly string[]; readonly output: readonly string[] }> = [
  { input: ["cost", "input"], output: ["cost", "output"] },
  { input: ["pricing", "input"], output: ["pricing", "output"] },
  { input: ["pricing", "prompt"], output: ["pricing", "completion"] },
  { input: ["inputCost"], output: ["outputCost"] },
  { input: ["inputPrice"], output: ["outputPrice"] },
]

export function costHintFromMetadata(metadata: unknown): CostHint | undefined {
  if (typeof metadata !== "object" || metadata === null) return undefined
  const record = metadata as Record<string, unknown>
  for (const paths of COST_PATHS) {
    const input = numberAt(record, paths.input)
    const output = numberAt(record, paths.output)
    if (input !== undefined || output !== undefined) {
      return {
        ...(input === undefined ? {} : { input }),
        ...(output === undefined ? {} : { output }),
      }
    }
  }
  return undefined
}

const LOCAL_PROVIDER_IDS = new Set(["ollama", "llamacpp", "llama.cpp", "lmstudio", "local", "jan", "gpt4all", "localai"])

const LOCAL_ENDPOINT = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i

export function isLocalProvider(providerID: string, metadata?: unknown, endpoint?: unknown): boolean {
  if (LOCAL_PROVIDER_IDS.has(providerID.toLowerCase())) return true
  if (/local|ollama|llama\.?cpp|lmstudio/i.test(providerID)) return true
  if (typeof metadata === "object" && metadata !== null && (metadata as Record<string, unknown>).local === true) {
    return true
  }
  return typeof endpoint === "string" && LOCAL_ENDPOINT.test(endpoint.trim())
}

export function availableFromInput(input: AvailableModelInput): AvailableModel {
  const metadata = input.metadata ?? input.descriptor?.metadata
  const costHint = costHintFromMetadata(metadata)
  return {
    providerID: input.providerID,
    modelID: input.modelID,
    local: input.local ?? isLocalProvider(input.providerID, metadata),
    ...(costHint === undefined ? {} : { costHint }),
    ...(input.descriptor === undefined ? {} : { descriptor: input.descriptor }),
  }
}

export function availableFromProviders(providers: readonly ModelProvider[]): AvailableModel[] {
  return providers.flatMap((provider) =>
    provider.models.map((descriptor) =>
      availableFromInput({
        providerID: provider.id,
        modelID: descriptor.id,
        local: isLocalProvider(provider.id, provider.metadata, provider.endpoint) || isLocalProvider(descriptor.id, descriptor.metadata),
        metadata: descriptor.metadata,
        descriptor,
      }),
    ),
  )
}

export type SizeClass = "small" | "medium" | "large"

const SMALL_PATTERN = /mini|nano|tiny|small|haiku|flash|lite|turbo|fast|\b[13-8]b\b/i
const LARGE_PATTERN = /opus|pro|max|ultra|large|giant|strong|command-r-plus|\b(3[2-9]|[4-9]\d|[1-9]\d{2,})b\b/i

export function sizeClass(modelID: string): SizeClass {
  if (SMALL_PATTERN.test(modelID)) return "small"
  if (LARGE_PATTERN.test(modelID)) return "large"
  return "medium"
}

const costTotal = (model: AvailableModel): number | undefined => {
  if (model.costHint?.input === undefined && model.costHint?.output === undefined) return undefined
  return (model.costHint?.input ?? 0) + (model.costHint?.output ?? 0)
}

const byCheap = (left: AvailableModel, right: AvailableModel): number => {
  if (left.local !== right.local) return left.local ? -1 : 1
  const sizes: Record<SizeClass, number> = { small: 0, medium: 1, large: 2 }
  const size = sizes[sizeClass(left.modelID)] - sizes[sizeClass(right.modelID)]
  if (size !== 0) return size
  const leftCost = costTotal(left)
  const rightCost = costTotal(right)
  if (leftCost !== undefined && rightCost !== undefined && leftCost !== rightCost) return leftCost - rightCost
  return 0
}

// Trivial work wants the cheapest thing that answers: a local model first,
// then a small/fast one, then the lowest metadata cost hint. No cost data
// means order and size signals decide; prices are never invented.
export function pickCheap(available: readonly AvailableModel[]): AvailableModel | undefined {
  return [...available].sort(byCheap)[0]
}

const toolsCapable = (model: AvailableModel): boolean =>
  model.descriptor?.capabilities.tools.enabled !== false

const byStrong = (left: AvailableModel, right: AvailableModel): number => {
  const tools = Number(toolsCapable(right)) - Number(toolsCapable(left))
  if (tools !== 0) return tools
  if (left.local !== right.local) return left.local ? 1 : -1
  const sizes: Record<SizeClass, number> = { small: 0, medium: 1, large: 2 }
  return sizes[sizeClass(right.modelID)] - sizes[sizeClass(left.modelID)]
}

// Code and agent work wants the most capable model: tools-capable, larger,
// preferring hosted over local. Falls back to whatever exists.
export function pickStrong(available: readonly AvailableModel[]): AvailableModel | undefined {
  return [...available].sort(byStrong)[0]
}
