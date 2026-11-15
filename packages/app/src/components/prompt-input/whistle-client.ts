import type {
  WhistleAssets,
  WhistleErrorCode,
  WhistleRequest,
  WhistleResponse,
  WhistleResult,
} from "./whistle-protocol"

export class WhistleError extends Error {
  constructor(
    readonly code: WhistleErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "WhistleError"
  }
}

type Pending = {
  resolve: (result: WhistleResult) => void
  reject: (error: WhistleError) => void
}

let worker: Worker | undefined
let nextID = 1
const pending = new Map<number, Pending>()

// The renderer protocol serves the built public directory at its root. Using
// the page URL (rather than import.meta.url, which points at the hashed asset
// chunk) keeps the 16.9 MB model at /whistle/* under both oc://renderer and a
// hosted base path.
function asset(name: string) {
  return new URL(`${import.meta.env.BASE_URL}whistle/${name}`, window.location.href).href
}

function rejectAll(error: WhistleError) {
  for (const [id, entry] of pending) {
    pending.delete(id)
    entry.reject(error)
  }
}

function ensureWorker() {
  if (worker) return worker

  const next = new Worker(new URL("./whistle.worker.ts", import.meta.url), { type: "module" })
  next.onmessage = (event: MessageEvent<WhistleResponse>) => {
    const message = event.data
    if (message.type === "result") {
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      entry.resolve({
        text: message.text,
        language: message.language,
        ttftMs: message.ttftMs,
        decodeTps: message.decodeTps,
      })
      return
    }
    if (message.type !== "error") return

    const error = new WhistleError(message.code, message.message)
    if (message.id !== undefined) {
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      entry.reject(error)
      return
    }
    rejectAll(error)
  }
  next.onerror = (event) => {
    rejectAll(new WhistleError("worker", event.message || "Whistle worker failed"))
    next.terminate()
    if (worker === next) worker = undefined
  }

  const assets: WhistleAssets = {
    script: asset("cactus.js"),
    wasm: asset("cactus.wasm"),
    model: asset("whistle.cact"),
  }
  next.postMessage({ type: "init", assets } satisfies WhistleRequest)
  worker = next
  return next
}

export function transcribeWhistle(pcm: Float32Array): Promise<WhistleResult> {
  const active = ensureWorker()
  const id = nextID++
  const buffer = pcm.buffer
  if (!(buffer instanceof ArrayBuffer)) return Promise.reject(new Error("Whistle requires an ArrayBuffer"))
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    try {
      active.postMessage({ type: "transcribe", id, pcm } satisfies WhistleRequest, [buffer])
    } catch (error) {
      pending.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
