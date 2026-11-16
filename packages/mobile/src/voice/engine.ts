export type WhistleAssets = {
  script: string
  wasm: string
  model: string
}

export type WhistleResult = {
  text: string
  language?: string
  ttftMs?: number
  decodeTps?: number
}

export type WhistleEngine = {
  transcribe(pcm: Float32Array): WhistleResult
}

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

// The same Cactus engine and Whistle model the desktop uses. Everything is
// fetched from the renderer origin and compiled locally; there is no cloud
// request in this path.
export async function loadWhistle(assets: WhistleAssets): Promise<WhistleEngine> {
  const [source, wasm, model] = await Promise.all([
    fetchText(assets.script),
    fetchBytes(assets.wasm),
    fetchBytes(assets.model),
  ])
  return createWhistle(source, wasm, model)
}

export async function createWhistle(
  source: string,
  wasm: Uint8Array,
  model: Uint8Array,
): Promise<WhistleEngine> {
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

function transcribe(module: CactusModule, pcm: Float32Array): WhistleResult {
  if (pcm.length === 0) return { text: "" }

  const pcmPointer = module._malloc(pcm.byteLength)
  const outputPointer = module._malloc(OUTPUT_CAPACITY)
  try {
    new Float32Array(module.HEAPU8.buffer, pcmPointer, pcm.length).set(pcm)
    const started = performance.now()
    const code = module._cactus_transcribe(pcmPointer, pcm.length, 0, 0, 0, outputPointer, OUTPUT_CAPACITY)
    const elapsed = performance.now() - started
    const raw = module.UTF8ToString(outputPointer)
    if (!raw) {
      // A zero exit code with no text is a valid empty result (silence or a
      // breath), not a decode failure.
      if (code !== 0) throw new Error(lastError(module) || `Whistle transcription failed (${code})`)
      return { text: "", ttftMs: elapsed }
    }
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
