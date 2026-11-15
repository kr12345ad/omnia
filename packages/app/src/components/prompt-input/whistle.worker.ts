import {
  transcribeWithEngine,
  whistleErrorMessage,
  type WhistleAssets,
  type WhistleEngine,
  type WhistleRequest,
  type WhistleResponse,
  type WhistleResult,
} from "./whistle-protocol"

type CactusModule = {
  HEAPU8: Uint8Array
  UTF8ToString(pointer: number): string
  _malloc(size: number): number
  _free(pointer: number): void
  _cactus_load(model: number, size: bigint): number
  _cactus_transcribe(
    pcm: number,
    samples: number,
    language: number,
    keywords: number,
    wordTimestamps: number,
    out: number,
    capacity: number,
  ): number
  _cactus_last_error(): number
}

type CactusFactory = (options: { wasmBinary: Uint8Array }) => Promise<CactusModule>

const OUTPUT_CAPACITY = 64 * 1024

let assets: WhistleAssets | undefined
let enginePromise: Promise<WhistleEngine> | undefined

function post(message: WhistleResponse) {
  // oxlint-disable-next-line no-unsafe-type-assertion -- worker globalThis exposes postMessage at runtime
  ;(globalThis as unknown as { postMessage: (message: WhistleResponse) => void }).postMessage(message)
}

async function fetchText(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Failed to load ${url} (${response.status})`)
  return response.text()
}

async function fetchBytes(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Failed to load ${url} (${response.status})`)
  return new Uint8Array(await response.arrayBuffer())
}

async function loadEngine(): Promise<WhistleEngine> {
  if (!assets) throw new Error("Whistle assets are not configured")

  const [source, wasm, model] = await Promise.all([
    fetchText(assets.script),
    fetchBytes(assets.wasm),
    fetchBytes(assets.model),
  ])
  // oxlint-disable-next-line no-implied-eval, no-unsafe-type-assertion -- the bundled UMD engine is loaded once
  const createCactus = new Function(`${source}\nreturn createCactus`)() as CactusFactory
  const module = await createCactus({ wasmBinary: wasm })
  const modelPointer = module._malloc(model.byteLength)
  try {
    module.HEAPU8.set(model, modelPointer)
    const code = module._cactus_load(modelPointer, BigInt(model.byteLength))
    if (code !== 0) throw new Error(lastError(module) || `Whistle model load failed (${code})`)
  } finally {
    // The engine copies the weights it needs; keeping the 16.9 MB source
    // buffer alive would double the model's footprint in the WASM heap.
    module._free(modelPointer)
  }

  return { transcribe: (pcm) => transcribe(module, pcm) }
}

function getEngine() {
  if (!enginePromise) {
    enginePromise = loadEngine().catch((error) => {
      enginePromise = undefined
      throw error
    })
  }
  return enginePromise
}

function transcribe(module: CactusModule, pcm: Float32Array): WhistleResult {
  const pcmPointer = module._malloc(pcm.byteLength)
  const outputPointer = module._malloc(OUTPUT_CAPACITY)
  try {
    new Float32Array(module.HEAPU8.buffer, pcmPointer, pcm.length).set(pcm)
    const started = performance.now()
    const code = module._cactus_transcribe(pcmPointer, pcm.length, 0, 0, 0, outputPointer, OUTPUT_CAPACITY)
    const elapsed = performance.now() - started
    const raw = module.UTF8ToString(outputPointer)
    if (!raw) throw new Error(lastError(module) || `Whistle transcription failed (${code})`)
    const parsed = parseResult(raw)
    return {
      text: parsed.text,
      language: parsed.language,
      ttftMs: parsed.ttftMs ?? elapsed,
      decodeTps: parsed.decodeTps,
    }
  } finally {
    module._free(pcmPointer)
    module._free(outputPointer)
  }
}

function parseResult(raw: string): WhistleResult {
  let parsed: { text?: unknown; language?: unknown; ttft_ms?: unknown; decode_tps?: unknown }
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error("Whistle returned an invalid response")
  }
  return {
    text: typeof parsed.text === "string" ? parsed.text : "",
    language: typeof parsed.language === "string" ? parsed.language : undefined,
    ttftMs: typeof parsed.ttft_ms === "number" ? parsed.ttft_ms : undefined,
    decodeTps: typeof parsed.decode_tps === "number" ? parsed.decode_tps : undefined,
  }
}

function lastError(module: CactusModule) {
  const pointer = module._cactus_last_error()
  if (!pointer) return ""
  return module.UTF8ToString(pointer)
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
  if (message.type !== "transcribe") return

  void transcribeWithEngine(message.id, message.pcm, getEngine).then(post, (error) => {
    post({ type: "error", id: message.id, code: "worker", message: whistleErrorMessage(error) })
  })
})
