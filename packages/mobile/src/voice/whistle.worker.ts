import { loadWhistle, type WhistleAssets, type WhistleEngine } from "./engine"
import type { WhistleRequest, WhistleResponse } from "./protocol"

let assets: WhistleAssets | undefined
let enginePromise: Promise<WhistleEngine> | undefined

function post(message: WhistleResponse) {
  // oxlint-disable-next-line no-unsafe-type-assertion -- worker globalThis exposes postMessage at runtime
  ;(globalThis as unknown as { postMessage: (message: WhistleResponse) => void }).postMessage(message)
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function getEngine() {
  if (!assets) return Promise.reject(new Error("Whistle assets are not configured"))
  if (!enginePromise) {
    enginePromise = loadWhistle(assets).catch((error) => {
      enginePromise = undefined
      throw error
    })
  }
  return enginePromise
}

function isWhistleMessage(event: Event): event is MessageEvent<WhistleRequest> {
  return "data" in event
}

globalThis.addEventListener("message", (event) => {
  if (!isWhistleMessage(event)) return
  const message = event.data
  if (message.type === "init") {
    assets = message.assets
    return
  }
  if (message.type === "warm") {
    void getEngine().then(
      () => post({ type: "ready" }),
      (error) => post({ type: "error", code: "model-load", message: errorMessage(error) }),
    )
    return
  }
  if (message.type !== "transcribe") return

  void getEngine()
    .then(
      (engine) => {
        const result = engine.transcribe(message.pcm)
        post({ type: "result", id: message.id, ...result })
      },
      (error) => post({ type: "error", id: message.id, code: "model-load", message: errorMessage(error) }),
    )
    .catch((error) => {
      post({ type: "error", id: message.id, code: "transcribe", message: errorMessage(error) })
    })
})
