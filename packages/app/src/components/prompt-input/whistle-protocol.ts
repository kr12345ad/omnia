export type WhistleAssets = {
  script: string
  wasm: string
  model: string
}

export type WhistleRequest =
  | { type: "init"; assets: WhistleAssets }
  | { type: "transcribe"; id: number; pcm: Float32Array }

export type WhistleResult = {
  text: string
  language?: string
  ttftMs?: number
  decodeTps?: number
}

export type WhistleErrorCode = "model-load" | "transcribe" | "worker"

export type WhistleResponse =
  | ({ type: "result"; id: number } & WhistleResult)
  | { type: "error"; id?: number; code: WhistleErrorCode; message: string }

export type WhistleEngine = {
  transcribe(pcm: Float32Array): WhistleResult | Promise<WhistleResult>
}

export async function transcribeWithEngine(
  id: number,
  pcm: Float32Array,
  load: () => Promise<WhistleEngine>,
): Promise<WhistleResponse> {
  let engine: WhistleEngine
  try {
    engine = await load()
  } catch (error) {
    return { type: "error", id, code: "model-load", message: whistleErrorMessage(error) }
  }

  try {
    const result = await engine.transcribe(pcm)
    return { type: "result", id, ...result }
  } catch (error) {
    return { type: "error", id, code: "transcribe", message: whistleErrorMessage(error) }
  }
}

export function whistleErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
