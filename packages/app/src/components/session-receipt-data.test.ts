import { describe, expect, test } from "bun:test"
import type { AssistantMessage, Message, Part, PermissionRequest, ToolPart, UserMessage } from "@opencode-ai/sdk/v2"
import { buildSessionReceipt, dedupeReceiptTurns } from "./session-receipt-data"

const user = (overrides: Partial<UserMessage> = {}): UserMessage => ({
  id: "msg_user",
  sessionID: "ses_1",
  role: "user",
  time: { created: 1_000 },
  agent: "build",
  model: { providerID: "anthropic", modelID: "claude" },
  summary: {
    diffs: [
      { file: "src/a.ts", additions: 1, deletions: 0 },
      { file: "src/b.ts", additions: 2, deletions: 1 },
      { file: "src/a.ts", additions: 3, deletions: 0 },
    ],
  },
  ...overrides,
})

const assistant = (overrides: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: "msg_assistant",
  sessionID: "ses_1",
  role: "assistant",
  time: { created: 1_100, completed: 3_600 },
  parentID: "msg_user",
  modelID: "claude",
  providerID: "anthropic",
  mode: "build",
  agent: "build",
  path: { cwd: "/repo", root: "/repo" },
  cost: 0.012,
  tokens: { input: 100, output: 40, reasoning: 10, cache: { read: 20, write: 5 } },
  ...overrides,
})

const text = (id: string, messageID: string, value: string): Part => ({
  id,
  sessionID: "ses_1",
  messageID,
  type: "text",
  text: value,
})

const tool = (overrides: Partial<ToolPart> & Pick<ToolPart, "id" | "tool">): ToolPart => ({
  sessionID: "ses_1",
  messageID: "msg_assistant",
  type: "tool",
  callID: overrides.id,
  state: {
    status: "completed",
    input: {},
    output: "",
    title: "",
    metadata: {},
    time: { start: 1_200, end: 1_300 },
  },
  ...overrides,
})

const permission = (overrides: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: "per_1",
  sessionID: "ses_1",
  permission: "computer",
  patterns: ["click"],
  metadata: {},
  always: [],
  tool: { messageID: "msg_assistant", callID: "call_1" },
  ...overrides,
})

describe("buildSessionReceipt", () => {
  test("summarizes intent, diffs, tool kinds, decisions, models and tokens from loaded data", () => {
    const messages: Message[] = [user(), assistant()]
    const parts: Record<string, Part[]> = {
      msg_user: [text("prt_user", "msg_user", "Fix the flaky login test")],
      msg_assistant: [
        text("prt_reply", "msg_assistant", "I fixed it."),
        tool({
          id: "call_shell",
          tool: "bash",
          state: {
            status: "completed",
            input: { command: "bun test auth" },
            output: "ok",
            title: "bun test auth",
            metadata: {},
            time: { start: 1_200, end: 1_300 },
          },
        }),
        tool({
          id: "call_edit",
          tool: "edit",
          state: {
            status: "completed",
            input: { filePath: "src/login.ts" },
            output: "ok",
            title: "src/login.ts",
            metadata: {},
            time: { start: 1_300, end: 1_400 },
          },
        }),
        tool({
          id: "call_browser",
          tool: "browser_click",
          state: {
            status: "completed",
            input: { url: "https://example.test" },
            output: "clicked",
            title: "example",
            metadata: { verification: "verified" },
            time: { start: 1_400, end: 1_500 },
          },
        }),
        tool({
          id: "call_computer",
          tool: "computer_use",
          state: {
            status: "completed",
            input: { action: "click", targetName: "Save" },
            output: "observed change: dialog closed",
            title: "click Save",
            metadata: { verification: { status: "verified", verified: true }, action: "click", targetName: "Save" },
            time: { start: 1_500, end: 1_600 },
          },
        }),
      ],
    }

    const receipt = buildSessionReceipt({
      sessionID: "ses_1",
      messageID: "msg_user",
      messages,
      parts,
      decisions: [
        {
          requestID: "per_1",
          sessionID: "ses_1",
          messageID: "msg_assistant",
          reply: "always",
          detail: "computer · click",
          time: 1_700,
        },
        {
          requestID: "per_other",
          sessionID: "ses_other",
          messageID: "msg_assistant",
          reply: "reject",
          detail: "bash · rm",
          time: 1_700,
        },
      ],
      pendingPermissions: [permission({ id: "per_pending" })],
    })

    expect(receipt.intent).toBe("Fix the flaky login test")
    expect(receipt.files).toEqual(["src/a.ts", "src/b.ts"])
    expect(receipt.counts).toEqual({ shell: 1, edit: 1, browser: 1, computer: 1, other: 0 })
    expect(receipt.models).toEqual(["anthropic/claude"])
    expect(receipt.tokens).toEqual({
      total: 150,
      input: 100,
      output: 40,
      reasoning: 10,
      cacheRead: 20,
      cacheWrite: 5,
    })
    expect(receipt.cost).toBe(0.012)
    expect(receipt.durationMs).toBe(2_600)
    expect(receipt.verification).toBe("verified")
    expect(receipt.decisions.map((entry) => entry.reply)).toEqual(["always", "pending"])
  })

  test("counts files changed by shell commands and dedupes them against edit tools", () => {
    const messages: Message[] = [
      user({
        summary: {
          diffs: [{ file: "src/a.ts", additions: 1, deletions: 0 }],
        },
      }),
      assistant(),
    ]
    const parts: Record<string, Part[]> = {
      msg_user: [text("prt_user", "msg_user", "Update the login flow")],
      msg_assistant: [
        tool({
          id: "call_shell_edit",
          tool: "bash",
          state: {
            status: "completed",
            input: { command: "cat > src/c.ts" },
            output: "",
            title: "cat > src/c.ts",
            metadata: { files: ["/repo/src/a.ts", "/repo/src/c.ts"] },
            time: { start: 1_200, end: 1_300 },
          },
        }),
        tool({
          id: "call_shell_read",
          tool: "bash",
          state: {
            status: "completed",
            input: { command: "git status" },
            output: "",
            title: "git status",
            metadata: {},
            time: { start: 1_300, end: 1_400 },
          },
        }),
        tool({
          id: "call_edit",
          tool: "edit",
          state: {
            status: "completed",
            input: { filePath: "/repo/src/c.ts" },
            output: "",
            title: "src/c.ts",
            metadata: { filediff: { file: "/repo/src/c.ts", additions: 1, deletions: 0 } },
            time: { start: 1_400, end: 1_500 },
          },
        }),
        tool({
          id: "call_patch",
          tool: "apply_patch",
          state: {
            status: "completed",
            input: {},
            output: "",
            title: "patch",
            metadata: { files: [{ filePath: "/repo/src/d.ts", type: "update" }] },
            time: { start: 1_500, end: 1_600 },
          },
        }),
        {
          id: "prt_patch",
          sessionID: "ses_1",
          messageID: "msg_assistant",
          type: "patch",
          hash: "tree",
          files: ["/repo/src/e.ts"],
        },
      ],
    }

    const receipt = buildSessionReceipt({
      sessionID: "ses_1",
      messageID: "msg_user",
      messages,
      parts,
    })

    expect(receipt.files).toEqual(["src/a.ts", "src/c.ts", "src/d.ts", "src/e.ts"])
    expect(receipt.counts).toEqual({ shell: 2, edit: 3, browser: 0, computer: 0, other: 0 })
  })

  test("reports unverified and failed honestly instead of trusting completion", () => {
    const messages: Message[] = [user(), assistant()]
    const unverified = buildSessionReceipt({
      sessionID: "ses_1",
      messageID: "msg_user",
      messages,
      parts: {
        msg_user: [text("prt_user", "msg_user", "Click the button")],
        msg_assistant: [
          tool({
            id: "call_computer",
            tool: "computer_use",
            state: {
              status: "completed",
              input: { action: "click" },
              output: "nothing observed",
              title: "click",
              metadata: {},
              time: { start: 1_200, end: 1_300 },
            },
          }),
        ],
      },
    })

    const failed = buildSessionReceipt({
      sessionID: "ses_1",
      messageID: "msg_user",
      messages,
      parts: {
        msg_user: [text("prt_user", "msg_user", "Click the button")],
        msg_assistant: [
          tool({
            id: "call_computer",
            tool: "computer_use",
            state: {
              status: "completed",
              input: { action: "click" },
              output: "observed change: still open",
              title: "click",
              metadata: { verification: "not_verified", reason: "dialog is still open" },
              time: { start: 1_200, end: 1_300 },
            },
          }),
        ],
      },
    })

    expect(unverified.verification).toBe("unverified")
    expect(failed.verification).toBe("failed")
    expect(failed.verificationNote).toContain("dialog is still open")
  })

  test("dedupes adjacent retried prompts and keeps the later receipt", () => {
    const turns = [
      { messageID: "msg_failed", text: "Review the project", at: 1 },
      { messageID: "msg_retry", text: " Review   the project ", at: 2 },
      { messageID: "msg_other", text: "Run the tests", at: 3 },
      { messageID: "msg_repeat", text: "Review the project", at: 4 },
    ]
    expect(dedupeReceiptTurns(turns)).toEqual([
      { messageID: "msg_retry", text: " Review   the project ", at: 2 },
      { messageID: "msg_other", text: "Run the tests", at: 3 },
      { messageID: "msg_repeat", text: "Review the project", at: 4 },
    ])
  })

  test("does not claim verification when a turn has no action metadata", () => {
    const receipt = buildSessionReceipt({
      sessionID: "ses_1",
      messageID: "msg_user",
      messages: [user(), assistant()],
      parts: { msg_user: [text("prt_user", "msg_user", "Read the file")] },
    })

    expect(receipt.verification).toBe("unverified")
    expect(receipt.verificationNote).toBeUndefined()
  })
})
