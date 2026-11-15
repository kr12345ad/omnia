import { describe, expect, test } from "bun:test"
import { transcribeWithEngine } from "./whistle-protocol"

describe("whistle worker protocol", () => {
  test("returns the transcript with the request id", async () => {
    const response = await transcribeWithEngine(7, new Float32Array([0, 1]), async () => ({
      transcribe: (pcm) => ({
        text: `heard ${pcm.length} samples`,
        language: "en",
        ttftMs: 12.5,
        decodeTps: 40,
      }),
    }))
    expect(response).toEqual({
      type: "result",
      id: 7,
      text: "heard 2 samples",
      language: "en",
      ttftMs: 12.5,
      decodeTps: 40,
    })
  })

  test("keeps an empty transcript as a successful result", async () => {
    const response = await transcribeWithEngine(1, new Float32Array(0), async () => ({
      transcribe: () => ({ text: "" }),
    }))
    expect(response).toEqual({ type: "result", id: 1, text: "" })
  })

  test("maps a model load failure to model-load", async () => {
    const response = await transcribeWithEngine(2, new Float32Array(0), async () => {
      throw new Error("model missing")
    })
    expect(response).toEqual({ type: "error", id: 2, code: "model-load", message: "model missing" })
  })

  test("maps a transcription failure to transcribe", async () => {
    const response = await transcribeWithEngine(3, new Float32Array(0), async () => ({
      transcribe: () => {
        throw new Error("decode failed")
      },
    }))
    expect(response).toEqual({ type: "error", id: 3, code: "transcribe", message: "decode failed" })
  })
})
