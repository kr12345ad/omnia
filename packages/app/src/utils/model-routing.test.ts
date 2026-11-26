import { describe, expect, test } from "bun:test"
import {
  AUTO_MODEL,
  isAutoModel,
  normalizeModelRef,
  pickModelForTask,
  resolveSendModel,
  routedModelOf,
  type AvailableModel,
  type ModelRoutingSettings,
  type ModelRoutingTask,
} from "./model-routing"

const fast = { providerID: "local", modelID: "small" }
const strong = { providerID: "cloud", modelID: "large" }
const fallback = { providerID: "local", modelID: "medium" }

const available: AvailableModel[] = [
  { ...fast, local: true },
  { ...strong, local: false },
  { ...fallback, local: true },
]

const routing: ModelRoutingSettings = {
  default: { ...fallback },
  fast: { ...fast },
  strong: { ...strong },
  localOnlyUtility: false,
  applyToSends: false,
}

const taskModel = (task: ModelRoutingTask) => {
  const result = pickModelForTask({ task, routing, available })
  return result.model ? `${result.model.providerID}/${result.model.modelID}` : result.reason
}

describe("pickModelForTask", () => {
  test("maps titles and summaries to the fast model", () => {
    expect(taskModel("title")).toBe("local/small")
    expect(taskModel("summary")).toBe("local/small")
  })

  test("maps code and agent turns to the strong model", () => {
    expect(taskModel("code")).toBe("cloud/large")
    expect(taskModel("agent")).toBe("cloud/large")
  })

  test("maps chat to the default model", () => {
    expect(taskModel("chat")).toBe("local/medium")
  })

  test("falls back to the default model when the preferred model is missing", () => {
    const result = pickModelForTask({
      task: "code",
      routing: { ...routing, strong: { providerID: "missing", modelID: "gone" } },
      available,
    })
    expect(result.model).toEqual(available[2])
    expect(result.source).toBe("default")
  })

  test("falls back to any available model when no preference resolves", () => {
    const result = pickModelForTask({
      task: "title",
      routing: { localOnlyUtility: false, applyToSends: false },
      available,
    })
    expect(result.model).toEqual(available[0])
    expect(result.source).toBe("fallback")
  })

  test("reports no model when nothing is available", () => {
    const result = pickModelForTask({ task: "chat", routing, available: [] })
    expect(result).toEqual({ model: undefined, reason: "no-model" })
  })

  test("skips a cloud utility model when local-only mode is on", () => {
    const result = pickModelForTask({
      task: "summary",
      routing: { ...routing, fast: { ...strong }, default: { ...strong }, localOnlyUtility: true },
      available,
    })
    expect(result.model).toEqual(available[0])
    expect(result.source).toBe("fallback")
  })

  test("uses a local preferred model in local-only mode", () => {
    const result = pickModelForTask({
      task: "title",
      routing: { ...routing, localOnlyUtility: true },
      available,
    })
    expect(result.model).toEqual(available[0])
    expect(result.source).toBe("fast")
  })

  test("refuses utility work when local-only mode has no local model", () => {
    const result = pickModelForTask({
      task: "summary",
      routing: { ...routing, localOnlyUtility: true },
      available: [{ ...strong, local: false }],
    })
    expect(result).toEqual({ model: undefined, reason: "local-only" })
  })

  test("allows cloud models when local-only mode is off", () => {
    const result = pickModelForTask({ task: "title", routing, available })
    expect(result.model?.providerID).toBe("local")
  })

  test("deduplicates available models by provider and model", () => {
    const result = pickModelForTask({
      task: "chat",
      routing: { localOnlyUtility: false, applyToSends: false },
      available: [{ ...strong, local: false }, { ...strong, local: false }],
    })
    expect(result.model).toEqual(available[1])
    expect(result.source).toBe("fallback")
  })
})

describe("resolveSendModel", () => {
  const composer = { providerID: "composer", modelID: "current" }
  const sendAvailable: AvailableModel[] = [
    { ...composer, local: false },
    { ...strong, local: false },
    { ...fallback, local: true },
  ]
  const sendRouting = { ...routing, applyToSends: true }

  test("leaves sends on the composer model when routing is off", () => {
    const decision = resolveSendModel({
      routing: { ...sendRouting, applyToSends: false },
      task: "code",
      composerModel: composer,
      explicitOverride: false,
      available: sendAvailable,
    })
    expect(decision).toEqual({ model: composer, routed: false, reason: "disabled" })
  })

  test("lets an explicit composer choice win", () => {
    const decision = resolveSendModel({
      routing: sendRouting,
      task: "code",
      composerModel: composer,
      explicitOverride: true,
      available: sendAvailable,
    })
    expect(decision).toEqual({ model: composer, routed: false, reason: "explicit" })
  })

  test("routes code turns to the strong model", () => {
    const decision = resolveSendModel({
      routing: sendRouting,
      task: "code",
      composerModel: composer,
      explicitOverride: false,
      available: sendAvailable,
    })
    expect(decision).toEqual({ model: strong, routed: true })
  })

  test("routes chat turns to the default model", () => {
    const decision = resolveSendModel({
      routing: sendRouting,
      task: "chat",
      composerModel: composer,
      explicitOverride: false,
      available: sendAvailable,
    })
    expect(decision).toEqual({ model: fallback, routed: true })
  })

  test("falls back to the composer model when the routing slot is missing", () => {
    const decision = resolveSendModel({
      routing: { ...sendRouting, strong: { providerID: "missing", modelID: "gone" } },
      task: "code",
      composerModel: composer,
      explicitOverride: false,
      available: sendAvailable,
    })
    expect(decision).toEqual({ model: composer, routed: false, reason: "unavailable" })
  })

  test("falls back to the composer model when local-only blocks the slot", () => {
    const decision = resolveSendModel({
      routing: { ...sendRouting, localOnlyUtility: true },
      task: "code",
      composerModel: composer,
      explicitOverride: false,
      available: [{ ...strong, local: false }],
    })
    expect(decision).toEqual({ model: composer, routed: false, reason: "local-only" })
  })
})

describe("normalizeModelRef", () => {
  test("trims identifiers and drops empty selections", () => {
    expect(normalizeModelRef({ providerID: " local ", modelID: " small " })).toEqual({
      providerID: "local",
      modelID: "small",
    })
    expect(normalizeModelRef({ providerID: " ", modelID: "small" })).toBeUndefined()
    expect(normalizeModelRef({ providerID: "local", modelID: "" })).toBeUndefined()
    expect(normalizeModelRef(undefined)).toBeUndefined()
    expect(normalizeModelRef("local/small")).toBeUndefined()
    expect(normalizeModelRef({ providerID: 1, modelID: "small" })).toBeUndefined()
  })

  test("keeps the shared auto wire value intact", () => {
    expect(AUTO_MODEL).toEqual({ providerID: "", modelID: "auto" })
    expect(isAutoModel(AUTO_MODEL)).toBe(true)
    expect(isAutoModel({ providerID: "", modelID: "auto" })).toBe(true)
    expect(isAutoModel({ providerID: "", modelID: "" })).toBe(false)
    expect(isAutoModel({ providerID: "local", modelID: "auto" })).toBe(false)
    expect(isAutoModel(undefined)).toBe(false)
    expect(normalizeModelRef({ providerID: "", modelID: "auto" })).toEqual(AUTO_MODEL)
  })
})

describe("routedModelOf", () => {
  const selected = { providerID: "local", modelID: "small" }
  test("returns nothing when the turn used the selected model", () => {
    expect(
      routedModelOf([{ role: "assistant", providerID: "local", modelID: "small" }], selected),
    ).toBeUndefined()
  })
  test("returns the concrete model when the turn was routed elsewhere", () => {
    expect(
      routedModelOf(
        [
          { role: "user" },
          { role: "assistant", providerID: "cloud", modelID: "large" },
        ],
        selected,
      ),
    ).toEqual({ providerID: "cloud", modelID: "large" })
  })
  test("returns the concrete model when nothing is selected", () => {
    expect(routedModelOf([{ role: "assistant", providerID: "cloud", modelID: "large" }], undefined)).toEqual({
      providerID: "cloud",
      modelID: "large",
    })
    expect(routedModelOf([], selected)).toBeUndefined()
    expect(routedModelOf(undefined, selected)).toBeUndefined()
    expect(routedModelOf([{ role: "assistant" }], selected)).toBeUndefined()
  })
})
