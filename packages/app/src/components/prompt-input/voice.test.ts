import { describe, expect, test } from "bun:test"
import type { PromptInputV2Prompt } from "@opencode-ai/session-ui/v2/prompt-input/types"
import { appendTranscript, initialVoiceState, transitionVoice, type VoiceState } from "./voice"

const text = (value: string): PromptInputV2Prompt => [{ type: "text", content: value, start: 0, end: value.length }]

const listening = (): VoiceState =>
  transitionVoice(transitionVoice(initialVoiceState, { type: "start" }), { type: "recording" })

const transcribing = (): VoiceState => transitionVoice(listening(), { type: "stop" })

describe("prompt-input voice state", () => {
  test("moves idle to listening to transcribing to idle", () => {
    const requesting = transitionVoice(initialVoiceState, { type: "start" })
    expect(requesting).toEqual({ status: "requesting" })

    const active = transitionVoice(requesting, { type: "recording" })
    expect(active).toEqual({ status: "listening" })

    const working = transitionVoice(active, { type: "stop" })
    expect(working).toEqual({ status: "transcribing" })

    expect(transitionVoice(working, { type: "result" })).toEqual({ status: "idle" })
  })

  test("cancels requesting, listening, and transcribing without a result", () => {
    expect(transitionVoice(initialVoiceState, { type: "cancel" })).toBe(initialVoiceState)
    expect(transitionVoice(transitionVoice(initialVoiceState, { type: "start" }), { type: "cancel" })).toEqual({
      status: "idle",
    })
    expect(transitionVoice(listening(), { type: "cancel" })).toEqual({ status: "idle" })
    expect(transitionVoice(transcribing(), { type: "cancel" })).toEqual({ status: "idle" })
  })

  test("only a listening session can stop into transcription", () => {
    expect(transitionVoice(initialVoiceState, { type: "stop" })).toBe(initialVoiceState)
    expect(transitionVoice(transitionVoice(initialVoiceState, { type: "start" }), { type: "stop" })).toEqual({
      status: "requesting",
    })
    expect(transitionVoice(listening(), { type: "stop" })).toEqual({ status: "transcribing" })
    expect(transitionVoice(transcribing(), { type: "stop" })).toEqual({ status: "transcribing" })
  })

  test("errors leave every active state and clear on reset", () => {
    const requesting = transitionVoice(initialVoiceState, { type: "start" })
    expect(transitionVoice(requesting, { type: "error", error: "microphone-denied" })).toEqual({
      status: "error",
      error: "microphone-denied",
    })
    expect(transitionVoice(listening(), { type: "error", error: "worker" })).toEqual({
      status: "error",
      error: "worker",
    })
    expect(transitionVoice(transcribing(), { type: "error", error: "model-load" })).toEqual({
      status: "error",
      error: "model-load",
    })
    expect(transitionVoice(initialVoiceState, { type: "error", error: "unknown" })).toBe(initialVoiceState)

    const failed = transitionVoice(listening(), { type: "error", error: "transcribe" })
    expect(transitionVoice(failed, { type: "reset" })).toEqual({ status: "idle" })
    expect(transitionVoice(failed, { type: "start" })).toEqual({ status: "requesting" })
  })

  test("does not start from transcribing or unsupported", () => {
    const working = transcribing()
    expect(transitionVoice(working, { type: "start" })).toBe(working)
    const unsupported = transitionVoice(initialVoiceState, { type: "unsupported" })
    expect(unsupported).toEqual({ status: "unsupported" })
    expect(transitionVoice(unsupported, { type: "start" })).toBe(unsupported)
  })
})

describe("prompt-input transcript merge", () => {
  test("fills an empty prompt with the transcript", () => {
    expect(appendTranscript([], "fix the failing test")).toEqual([
      { type: "text", content: "fix the failing test", start: 0, end: 20 },
    ])
    expect(appendTranscript(text(""), "fix the failing test")).toEqual([
      { type: "text", content: "fix the failing test", start: 0, end: 20 },
    ])
  })

  test("appends to existing text without overwriting it", () => {
    const prompt = text("fix the")
    const next = appendTranscript(prompt, "failing test")
    expect(next).toEqual([{ type: "text", content: "fix the failing test", start: 0, end: 20 }])
    expect(prompt[0]).toEqual({ type: "text", content: "fix the", start: 0, end: 7 })
  })

  test("keeps an existing newline or space as the separator", () => {
    expect(appendTranscript(text("first line\n"), "second line")[0]).toEqual({
      type: "text",
      content: "first line\nsecond line",
      start: 0,
      end: 22,
    })
    expect(appendTranscript(text("already "), "spaced")[0]).toEqual({
      type: "text",
      content: "already spaced",
      start: 0,
      end: 14,
    })
  })

  test("trims the transcript and ignores an empty one", () => {
    expect(appendTranscript(text("hello"), "  world  ")[0]).toEqual({
      type: "text",
      content: "hello world",
      start: 0,
      end: 11,
    })
    const prompt = text("hello")
    expect(appendTranscript(prompt, "   ")).toBe(prompt)
  })

  test("appends after a mention without touching the mention", () => {
    const mention: PromptInputV2Prompt[number] = {
      type: "file",
      path: "src/a.ts",
      content: "@src/a.ts",
      start: 0,
      end: 9,
    }
    const next = appendTranscript([mention], "explain this")
    expect(next[0]).toEqual(mention)
    expect(next[1]).toEqual({ type: "text", content: " explain this", start: 9, end: 22 })
  })
})
