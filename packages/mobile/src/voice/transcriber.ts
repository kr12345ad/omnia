import type { WhistleResult } from "./engine"
import type { WhistleErrorCode, WhistleRequest, WhistleResponse } from "./protocol"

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

type Ready = {
  promise: Promise<void>
  resolve: () => void
  reject: (error: WhistleError) => void
}

let worker: Worker | undefined
let nextID = 1
let ready: Ready | undefined
const pending = new Map<number, Pending>()

// The mobile bundle serves `public/` from the renderer root. Resolving against
// document.baseURI keeps the 16.9 MB model at /whistle/* under the Capacitor
// origin as well as a hosted base path, without a machine-specific file path.
function asset(name: string) {
  return new URL(`whistle/${name}`, document.baseURI).href
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function createReady(): Ready {
  let resolve!: () => void
  let reject!: (error: WhistleError) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function rejectAll(error: WhistleError) {
  for (const [id, entry] of pending) {
    pending.delete(id)
    entry.reject(error)
  }
  const current = ready
  ready = undefined
  current?.reject(error)
}

function ensureWorker() {
  if (worker) return worker

  const next = new Worker(new URL("./whistle.worker.ts", import.meta.url), { type: "module" })
  next.onmessage = (event: MessageEvent<WhistleResponse>) => {
    const message = event.data
    if (message.type === "ready") {
      const current = ready
      ready = undefined
      current?.resolve()
      return
    }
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
    if (message.code === "model-load") {
      const current = ready
      ready = undefined
      current?.reject(error)
    }
    if (message.id === undefined) return
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    entry.reject(error)
  }
  next.onerror = (event) => {
    const error = new WhistleError("worker", event.message || "Whistle worker failed")
    next.terminate()
    if (worker === next) worker = undefined
    rejectAll(error)
  }

  const assets = {
    script: asset("cactus.js"),
    wasm: asset("cactus.wasm"),
    model: asset("whistle.cact"),
  }
  try {
    next.postMessage({ type: "init", assets } satisfies WhistleRequest)
  } catch (error) {
    next.terminate()
    throw error
  }
  worker = next
  return next
}

/** Start fetching and compiling the local model before the first sentence ends. */
export function preloadWhistle(): Promise<void> {
  const active = ensureWorker()
  if (ready) return ready.promise
  const current = createReady()
  ready = current
  try {
    active.postMessage({ type: "warm" } satisfies WhistleRequest)
  } catch (error) {
    ready = undefined
    current.reject(new WhistleError("worker", errorMessage(error)))
  }
  return current.promise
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
