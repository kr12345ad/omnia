import { describe, expect, test } from "bun:test"
import type { AssistantMessage, Message, Part, ToolPart, UserMessage } from "@opencode-ai/sdk/v2"
import { buildActionIndex } from "./action-index"

const user = (id: string, created: number): UserMessage => ({
  id,
  sessionID: "ses_1",
  role: "user",
  time: { created },
  agent: "build",
  model: { providerID: "anthropic", modelID: "claude" },
  summary: { diffs: [{ file: "src/login.ts", additions: 2, deletions: 0 }] },
})

const assistant = (id: string, parentID: string, created: number): AssistantMessage => ({
  id,
  sessionID: "ses_1",
  role: "assistant",
  time: { created, completed: created + 100 },
  parentID,
  modelID: "claude",
  providerID: "anthropic",
  mode: "build",
  agent: "build",
  path: { cwd: "/repo", root: "/repo" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
})

const tool = (id: string, tool: string, input: Record<string, string>): ToolPart => ({
  id,
  sessionID: "ses_1",
  messageID: "msg_assistant",
  type: "tool",
  callID: id,
  tool,
  state: {
    status: "completed",
    input,
    output: "ok",
    title: input.command ?? input.filePath ?? "",
    metadata: {},
    time: { start: 30, end: 40 },
  },
})

describe("buildActionIndex", () => {
  test("indexes prompts, replies, tools and receipts against their user message", () => {
    const messages: Record<string, Message[]> = {
      ses_1: [user("msg_user", 10), assistant("msg_assistant", "msg_user", 20)],
    }
    const parts: Record<string, Part[]> = {
      msg_user: [
        {
          id: "prt_user",
          sessionID: "ses_1",
          messageID: "msg_user",
          type: "text",
          text: "Fix the flaky login test",
        },
      ],
      msg_assistant: [
        {
          id: "prt_reply",
          sessionID: "ses_1",
          messageID: "msg_assistant",
          type: "text",
          text: "The retry window was too short.",
        },
        tool("call_shell", "bash", { command: "bun test auth" }),
        tool("call_edit", "edit", { filePath: "src/login.ts" }),
        tool("call_browser", "browser_click", { url: "https://example.test/login" }),
        tool("call_error", "bash", { command: "false" }),
      ],
    }
    parts.msg_assistant![4] = {
      ...(parts.msg_assistant![4] as ToolPart),
      state: {
        status: "error",
        input: { command: "false" },
        error: "exit code 1",
        metadata: {},
        time: { start: 50, end: 60 },
      },
    }

    const index = buildActionIndex({ messages, parts })
    const prompt = index.find((entry) => entry.kind === "prompt")
    const reply = index.find((entry) => entry.kind === "reply")
    const shell = index.find((entry) => entry.tool === "bash" && !entry.error)
    const edit = index.find((entry) => entry.tool === "edit")
    const error = index.find((entry) => entry.error)
    const receipt = index.find((entry) => entry.kind === "receipt")

    expect(prompt?.parentMessageID).toBe("msg_user")
    expect(prompt?.snippet).toBe("Fix the flaky login test")
    expect(reply?.parentMessageID).toBe("msg_user")
    expect(reply?.text).toContain("retry window")
    expect(shell?.parentMessageID).toBe("msg_user")
    expect(shell?.text).toContain("bun test auth")
    expect(edit?.text).toContain("src/login.ts")
    expect(error?.text).toContain("exit code 1")
    expect(receipt?.parentMessageID).toBe("msg_user")
    expect(receipt?.text).toContain("src/login.ts")
    expect(receipt?.fileCount).toBe(1)
    expect(receipt?.toolCount).toBe(4)
  })

  test("keeps the index bounded and newest sessions first", () => {
    const messages: Record<string, Message[]> = {
      ses_old: [user("msg_old", 10)],
      ses_new: [user("msg_new", 100)],
    }
    const index = buildActionIndex({
      messages,
      parts: {},
      sessionLimit: 1,
      entryLimit: 1,
    })

    expect(index).toHaveLength(1)
    expect(index[0]?.sessionID).toBe("ses_new")
  })
})
