import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { type Component, For, Show, createEffect, createMemo, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import {
  buildPointAndAskContextItem,
  isPointAndAskBridge,
  pointAndAskImageDataUrl,
  sanitizePointAndAskMetadata,
  validatePointAndAskPayload,
  type PointAndAskBridge,
  type PointAndAskContextItem,
  type PointAndAskErrorCode,
  type PointAndAskPayload,
} from "./point-and-ask-context"
import "./point-and-ask.css"

export type PointAndAskProps = {
  /** Called with the final context item. The composer owns insertion. */
  onInsertContext: (item: PointAndAskContextItem) => void
  onClose?: () => void
  initialPayload?: PointAndAskPayload
  /** Open the pointing overlay as soon as the panel mounts. Defaults to true. */
  autoStart?: boolean
  /** Injection point for tests; the real app uses window.pointAndAsk. */
  bridge?: PointAndAskBridge
  class?: string
}

type Status = "idle" | "capturing" | "ready" | "error" | "unavailable"

type State = {
  status: Status
  bridge: PointAndAskBridge | undefined
  payload: PointAndAskPayload | undefined
  question: string
  errorCode: PointAndAskErrorCode | undefined
  errorDetail: string | undefined
}

const PRESETS = ["what", "whyDisabled"] as const

export const PointAndAsk: Component<PointAndAskProps> = (props) => {
  const language = useLanguage()
  let questionRef: HTMLTextAreaElement | undefined
  const [state, setState] = createStore<State>({
    status: "idle",
    bridge: undefined,
    payload: undefined,
    question: "",
    errorCode: undefined,
    errorDetail: undefined,
  })

  const metadata = createMemo(() => {
    const payload = state.payload
    return payload === undefined ? undefined : sanitizePointAndAskMetadata(payload)
  })

  const preview = createMemo(() => {
    const payload = state.payload
    return payload === undefined ? undefined : pointAndAskImageDataUrl(payload.screenshotPngBase64)
  })

  const hasElement = createMemo(() => {
    const value = metadata()
    if (value === undefined) return false
    return (
      value.appName !== undefined ||
      value.windowTitle !== undefined ||
      value.role !== undefined ||
      value.name !== undefined ||
      value.value !== undefined
    )
  })

  const start = async (bridge: PointAndAskBridge | undefined = state.bridge) => {
    if (bridge === undefined) return
    setState({
      status: "capturing",
      payload: undefined,
      errorCode: undefined,
      errorDetail: undefined,
    })
    const result = await bridge.capture().catch((error: unknown) => {
      return {
        ok: false as const,
        code: "unknown" as const,
        message: error instanceof Error ? error.message : String(error),
      }
    })
    if (!result.ok) {
      if (result.code === "busy") {
        if (state.payload === undefined) setState("status", "idle")
        return
      }
      if (result.code === "cancelled" || result.code === "focus_lost" || result.code === "display_changed") {
        setState("status", "idle")
        return
      }
      setState({ status: "error", errorCode: result.code, errorDetail: result.message })
      return
    }
    acceptPayload(result.payload)
  }

  const acceptPayload = (value: unknown) => {
    const validated = validatePointAndAskPayload(value)
    if (!validated.ok) {
      setState({ status: "error", errorCode: validated.code, errorDetail: validated.message })
      return
    }
    setState({
      status: "ready",
      payload: validated.payload,
      errorCode: undefined,
      errorDetail: undefined,
    })
  }

  const cancel = async () => {
    if (state.status === "capturing") {
      await state.bridge?.cancel().catch(() => undefined)
      setState("status", "idle")
      return
    }
    props.onClose?.()
  }

  const insert = () => {
    const payload = state.payload
    if (payload === undefined) return
    const item = buildPointAndAskContextItem(payload, state.question)
    if (item === undefined) {
      setState({
        status: "error",
        errorCode: "invalid_payload",
        errorDetail: undefined,
      })
      return
    }
    props.onInsertContext(item)
    props.onClose?.()
  }

  const selectPreset = (preset: (typeof PRESETS)[number]) => {
    setState("question", language.t(preset === "what" ? "pointAsk.question.what" : "pointAsk.question.whyDisabled"))
  }

  const errorCopy = () => {
    switch (state.errorCode) {
      case "busy":
        return language.t("pointAsk.error.busy")
      case "display_changed":
        return language.t("pointAsk.error.displayChanged")
      case "focus_lost":
        return language.t("pointAsk.error.focusLost")
      case "forbidden":
        return language.t("pointAsk.error.forbidden")
      case "invalid_payload":
        return language.t("pointAsk.error.invalidPayload")
      case "overlay_failed":
        return language.t("pointAsk.error.overlayFailed")
      case "screenshot_blocked":
        return language.t("pointAsk.error.screenshotBlocked")
      case "screenshot_empty":
        return language.t("pointAsk.error.screenshotEmpty")
      case "screenshot_unavailable":
        return language.t("pointAsk.error.screenshotUnavailable")
      case "unsupported":
        return language.t("pointAsk.error.unsupported")
      case "cancelled":
        return language.t("pointAsk.error.cancelled")
      default:
        return language.t("pointAsk.error.unknown")
    }
  }

  onMount(() => {
    setState("question", language.t("pointAsk.question.what"))
    const bridge = props.bridge ?? readBridge()
    if (bridge === undefined) {
      setState("status", "unavailable")
      return
    }
    setState("bridge", bridge)
    const dispose = bridge.onCaptured(acceptPayload)
    onCleanup(dispose)
    onCleanup(() => {
      if (state.status === "capturing") void bridge.cancel().catch(() => undefined)
    })

    if (props.initialPayload !== undefined) {
      acceptPayload(props.initialPayload)
      return
    }
    if (props.autoStart !== false) void start(bridge)
  })

  createEffect(() => {
    if (state.status !== "ready") return
    questionRef?.focus()
  })

  return (
    <section
      class={`omnia-point-ask ${props.class ?? ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={language.t("pointAsk.title")}
    >
      <div class="omnia-point-ask__halo" aria-hidden="true" />
      <header class="omnia-point-ask__header">
        <div class="omnia-point-ask__heading">
          <span class="omnia-point-ask__eyebrow">{language.t("pointAsk.title")}</span>
          <h2 class="omnia-point-ask__title">{language.t("pointAsk.subtitle")}</h2>
        </div>
        <Show when={state.status === "ready" && state.bridge !== undefined}>
          <ButtonV2 size="small" variant="outline" onClick={() => void start()}>
            {language.t("pointAsk.captureAgain")}
          </ButtonV2>
        </Show>
      </header>

      <div class="omnia-point-ask__body">
        <Show when={state.status === "unavailable"}>
          <div class="omnia-point-ask__notice">
            <strong>{language.t("pointAsk.unavailable.title")}</strong>
            <p>{language.t("pointAsk.unavailable.body")}</p>
          </div>
        </Show>

        <Show when={state.status === "idle"}>
          <div class="omnia-point-ask__notice">
            <p>{language.t("pointAsk.subtitle")}</p>
            <ButtonV2 size="normal" variant="neutral" onClick={() => void start()}>
              {language.t("pointAsk.capture")}
            </ButtonV2>
          </div>
        </Show>

        <Show when={state.status === "capturing"}>
          <div class="omnia-point-ask__capturing">
            <div class="omnia-point-ask__pulse" aria-hidden="true" />
            <div class="omnia-point-ask__notice">
              <strong>{language.t("pointAsk.capturing")}</strong>
              <p>{language.t("pointAsk.capturingHint")}</p>
              <ButtonV2 size="small" variant="ghost" onClick={() => void cancel()}>
                {language.t("pointAsk.cancelCapture")}
              </ButtonV2>
            </div>
          </div>
        </Show>

        <Show when={state.status === "error"}>
          <div class="omnia-point-ask__error" role="alert">
            <strong>{language.t("pointAsk.error.title")}</strong>
            <p>{errorCopy()}</p>
            <Show when={state.errorDetail}>
              <details>
                <summary>{language.t("pointAsk.error.details")}</summary>
                <pre>{state.errorDetail}</pre>
              </details>
            </Show>
            <div class="omnia-point-ask__error-actions">
              <ButtonV2 size="small" variant="outline" onClick={() => void start()}>
                {language.t("pointAsk.capture")}
              </ButtonV2>
            </div>
          </div>
        </Show>

        <Show when={state.status === "ready" && state.payload !== undefined}>
          <div class="omnia-point-ask__preview">
            <img src={preview()} alt={language.t("pointAsk.previewAlt")} />
            <div class="omnia-point-ask__preview-edge" aria-hidden="true" />
          </div>

          <div class="omnia-point-ask__summary">
            <div class="omnia-point-ask__section-label">{language.t("pointAsk.section.element")}</div>
            <Show when={hasElement()} fallback={<p class="omnia-point-ask__muted">{language.t("pointAsk.noElement")}</p>}>
              <dl class="omnia-point-ask__fields">
                <Show when={metadata()?.appName}>
                  <div>
                    <dt>{language.t("pointAsk.field.application")}</dt>
                    <dd>{metadata()?.appName}</dd>
                  </div>
                </Show>
                <Show when={metadata()?.windowTitle}>
                  <div>
                    <dt>{language.t("pointAsk.field.window")}</dt>
                    <dd>{metadata()?.windowTitle}</dd>
                  </div>
                </Show>
                <Show when={metadata()?.role}>
                  <div>
                    <dt>{language.t("pointAsk.field.role")}</dt>
                    <dd>{metadata()?.role}</dd>
                  </div>
                </Show>
                <Show when={metadata()?.name}>
                  <div>
                    <dt>{language.t("pointAsk.field.name")}</dt>
                    <dd>{metadata()?.name}</dd>
                  </div>
                </Show>
                <Show when={metadata()?.value}>
                  <div>
                    <dt>{language.t("pointAsk.field.value")}</dt>
                    <dd>{metadata()?.value}</dd>
                  </div>
                </Show>
              </dl>
            </Show>

            <div class="omnia-point-ask__section-label">{language.t("pointAsk.section.location")}</div>
            <dl class="omnia-point-ask__fields omnia-point-ask__fields--inline">
              <div>
                <dt>{language.t("pointAsk.field.display")}</dt>
                <dd>{state.payload?.displayId}</dd>
              </div>
              <div>
                <dt>{language.t("pointAsk.field.point")}</dt>
                <dd>
                  {formatPoint(state.payload?.point.x)}, {formatPoint(state.payload?.point.y)}
                </dd>
              </div>
              <Show when={metadata()?.rect}>
                <div>
                  <dt>{language.t("pointAsk.field.bounds")}</dt>
                  <dd>
                    {formatPoint(metadata()?.rect?.x)}, {formatPoint(metadata()?.rect?.y)},{" "}
                    {formatPoint(metadata()?.rect?.width)} × {formatPoint(metadata()?.rect?.height)}
                  </dd>
                </div>
              </Show>
            </dl>
          </div>

          <div class="omnia-point-ask__question">
            <label for="omnia-point-ask-question">{language.t("pointAsk.question")}</label>
            <div class="omnia-point-ask__presets">
              <For each={PRESETS}>
                {(preset) => {
                  const text = () =>
                    language.t(preset === "what" ? "pointAsk.question.what" : "pointAsk.question.whyDisabled")
                  return (
                    <button
                      type="button"
                      class="omnia-point-ask__preset"
                      aria-pressed={state.question === text()}
                      onClick={() => selectPreset(preset)}
                    >
                      {text()}
                    </button>
                  )
                }}
              </For>
            </div>
            <textarea
              id="omnia-point-ask-question"
              ref={questionRef}
              rows={3}
              value={state.question}
              placeholder={language.t("pointAsk.question.placeholder")}
              onInput={(event) => setState("question", event.currentTarget.value)}
            />
          </div>
        </Show>
      </div>

      <footer class="omnia-point-ask__footer">
        <ButtonV2 size="small" variant="ghost" onClick={() => void cancel()}>
          {language.t("pointAsk.cancel")}
        </ButtonV2>
        <ButtonV2
          size="small"
          variant="neutral"
          disabled={state.status !== "ready" || state.payload === undefined}
          onClick={insert}
        >
          {language.t("pointAsk.insert")}
        </ButtonV2>
      </footer>
    </section>
  )
}

function readBridge(): PointAndAskBridge | undefined {
  if (typeof window !== "object") return undefined
  const candidate = (window as Window & { pointAndAsk?: unknown }).pointAndAsk
  return isPointAndAskBridge(candidate) ? candidate : undefined
}

function formatPoint(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "—"
  return String(Math.round(value))
}
