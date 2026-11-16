import type { WhistleAssets, WhistleResult } from "./engine"

export type WhistleErrorCode = "model-load" | "transcribe" | "worker"

export type WhistleRequest =
  | { type: "init"; assets: WhistleAssets }
  | { type: "warm" }
  | { type: "transcribe"; id: number; pcm: Float32Array }

export type WhistleResponse =
  | { type: "ready" }
  | ({ type: "result"; id: number } & WhistleResult)
  | { type: "error"; id?: number; code: WhistleErrorCode; message: string }
