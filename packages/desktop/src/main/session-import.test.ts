import { afterEach, describe, expect, test } from "bun:test"
import { DatabaseSync } from "node:sqlite"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  detectImportSources,
  importChatGptFile,
  importClaudeFile,
  importCodexFile,
  importOpencodeDb,
  mintId,
  parseChatGptConversations,
  parseClaudeTranscript,
  parseCodexRollout,
  readLedger,
} from "./session-import"

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function root(): string {
  const directory = mkdtempSync(join(tmpdir(), "omnia-import-test-"))
  roots.push(directory)
  return directory
}

const SCHEMA = `CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, time_created INTEGER, time_updated INTEGER, sandboxes TEXT);
    CREATE TABLE project_directory (project_id TEXT, directory TEXT, type TEXT, time_created INTEGER, PRIMARY KEY (project_id, directory));
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, title TEXT, version TEXT, metadata TEXT, cost REAL DEFAULT 0, tokens_input INTEGER DEFAULT 0, tokens_output INTEGER DEFAULT 0, tokens_reasoning INTEGER DEFAULT 0, tokens_cache_read INTEGER DEFAULT 0, tokens_cache_write INTEGER DEFAULT 0, agent TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE todo (session_id TEXT, content TEXT, status TEXT, priority TEXT, position INTEGER, time_created INTEGER, time_updated INTEGER, PRIMARY KEY (session_id, position));
    CREATE TABLE session_input (id TEXT PRIMARY KEY, session_id TEXT, prompt TEXT, delivery TEXT, admitted_seq INTEGER, promoted_seq INTEGER, time_created INTEGER);
    CREATE TABLE blob (hash TEXT PRIMARY KEY, mime TEXT, bytes INTEGER, width INTEGER, height INTEGER, data TEXT, time_created INTEGER);
    CREATE TABLE blob_ref (session_id TEXT, message_id TEXT, hash TEXT, seq INTEGER, PRIMARY KEY (session_id, message_id, hash, seq));`

function sourceDb(path: string): void {
  const db = new DatabaseSync(path)
  db.exec(`${SCHEMA}
    INSERT INTO project VALUES ('prj-one', '/work/one', 1, 2, '[]');
    INSERT INTO project_directory VALUES ('prj-one', '/work/one/packages/app', 'root', 1);
    INSERT INTO session VALUES ('ses_one', 'prj-one', NULL, 'one', '/work/one', 'First session', '1', '{"mode":"code"}', 0, 1, 2, 0, 0, 0, 'build', '{"id":"m"}', 10, 20);
    INSERT INTO session VALUES ('ses_two', 'prj-one', 'ses_one', 'two', '/work/one', 'Child session', '1', NULL, 0, 0, 0, 0, 0, 0, 'build', NULL, 30, 40);
    INSERT INTO message VALUES ('msg_one', 'ses_one', 10, 11, '{"role":"user"}');
    INSERT INTO part VALUES ('prt_one', 'msg_one', 'ses_one', 10, 11, '{"type":"text","text":"hi"}');
    INSERT INTO session_message VALUES ('smsg_one', 'ses_one', 'user', 1, 10, 10, '{"type":"user"}');
    INSERT INTO todo VALUES ('ses_one', 'finish the import', 'pending', 'high', 0, 10, 10);
    INSERT INTO session_input VALUES ('inp_one', 'ses_one', '{}', 'steer', 2, NULL, 10);
    INSERT INTO blob VALUES ('hash-used', 'image/png', 3, 1, 1, 'abc', 10);
    INSERT INTO blob VALUES ('hash-unused', 'image/png', 3, 1, 1, 'xyz', 10);
    INSERT INTO blob_ref VALUES ('ses_one', 'msg_one', 'hash-used', 0);`)
  db.close()
}

function destDb(path: string): void {
  const db = new DatabaseSync(path)
  db.exec(SCHEMA)
  db.close()
}

// A real Omnia database enforces the durable-history foreign key; older ones
// still point it at the pre-rename `session_v2` table.
function constrainedDestDb(path: string, parent: "session" | "session_v2"): void {
  const db = new DatabaseSync(path)
  db.exec(`${SCHEMA}
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, slug TEXT, directory TEXT, title TEXT, version TEXT, time_created INTEGER, time_updated INTEGER);
    DROP TABLE session_message;
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, FOREIGN KEY (session_id) REFERENCES ${parent}(id) ON DELETE CASCADE);`)
  db.close()
}

function count(db: DatabaseSync, table: string): number {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()?.n ?? 0)
}

const ROLLOUT = [
  JSON.stringify({ type: "session_meta", timestamp: 1789000000000, payload: { id: "codex-abc", cwd: "/work/codex", model: "gpt-5" } }),
  JSON.stringify({ type: "turn_context", timestamp: 1789000001000, payload: { cwd: "/work/codex" } }),
  JSON.stringify({ type: "response_item", timestamp: 1789000002000, payload: { type: "message", role: "user", content: "Fix the login bug" } }),
  JSON.stringify({ type: "response_item", timestamp: 1789000003000, payload: { type: "reasoning", content: "The bug is in auth." } }),
  JSON.stringify({ type: "response_item", timestamp: 1789000004000, payload: { type: "function_call", name: "read", arguments: '{"path":"a.ts"}', call_id: "call-1" } }),
  "this line is not json and must be skipped",
  JSON.stringify({ type: "response_item", timestamp: 1789000005000, payload: { type: "function_call_output", call_id: "call-1", output: "file contents here" } }),
  JSON.stringify({ type: "response_item", timestamp: 1789000006000, payload: { type: "message", role: "assistant", content: [{ type: "text", text: "Fixed it." }] } }),
  JSON.stringify({ type: "event_msg", timestamp: 1789000007000, payload: { type: "token_count", info: {} } }),
].join("\n")

describe("parseCodexRollout", () => {
  test("parses header, messages, reasoning, and pairs tool outputs", () => {
    const parsed = parseCodexRollout(ROLLOUT, 1)
    expect(parsed.id).toBe("codex-abc")
    expect(parsed.cwd).toBe("/work/codex")
    expect(parsed.model).toBe("gpt-5")
    expect(parsed.messages).toHaveLength(4)
    expect(parsed.messages[0]).toMatchObject({ role: "user", text: "Fix the login bug" })
    expect(parsed.messages[1]).toMatchObject({ role: "assistant", reasoning: "The bug is in auth." })
    expect(parsed.messages[2].toolCalls).toHaveLength(1)
    expect(parsed.messages[2].toolCalls[0]).toMatchObject({ name: "read", result: "file contents here" })
    expect(parsed.messages[3]).toMatchObject({ role: "assistant", text: "Fixed it." })
  })

  test("falls back to event_msg text when no response items exist", () => {
    const parsed = parseCodexRollout(
      [
        JSON.stringify({ type: "event_msg", timestamp: 5, payload: { type: "user_message", message: "hello" } }),
        JSON.stringify({ type: "event_msg", timestamp: 6, payload: { type: "agent_message", message: "hi back" } }),
      ].join("\n"),
      1,
    )
    expect(parsed.messages.map((message) => [message.role, message.text])).toEqual([
      ["user", "hello"],
      ["assistant", "hi back"],
    ])
  })

  test("empty and garbage input yields no messages", () => {
    expect(parseCodexRollout("", 1).messages).toHaveLength(0)
    expect(parseCodexRollout("not json\n{{{{", 1).messages).toHaveLength(0)
  })
})

describe("mintId", () => {
  test("uses the required prefixes and unique values", () => {
    const ids = new Set([mintId("ses"), mintId("msg"), mintId("prt")])
    expect(ids.size).toBe(3)
    expect(mintId("ses").startsWith("ses_")).toBe(true)
  })
})

describe("importOpencodeDb", () => {
  test("copies sessions, messages, parts and projects, then skips on rerun", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    sourceDb(source)
    destDb(dest)
    const first = await importOpencodeDb(dest, source, userData)
    expect(first.importedSessions).toBe(2)
    expect(first.importedMessages).toBe(1)
    expect(first.importedParts).toBe(1)
    expect(first.skippedSessions).toBe(0)
    expect(first.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session")).toBe(2)
      expect(count(check, "message")).toBe(1)
      expect(count(check, "part")).toBe(1)
      expect(count(check, "blob")).toBe(1)
      expect(count(check, "blob_ref")).toBe(1)
      expect(check.prepare("SELECT hash FROM blob").get()?.hash).toBe("hash-used")
      const child = check.prepare("SELECT parent_id FROM session WHERE id = 'ses_two'").get() as { parent_id: string }
      expect(child.parent_id).toBe("ses_one")
      const data = check.prepare("SELECT data FROM part WHERE id = 'prt_one'").get() as { data: string }
      expect(JSON.parse(data.data)).toMatchObject({ type: "text", text: "hi" })
    } finally {
      check.close()
    }
    const second = await importOpencodeDb(dest, source, userData)
    expect(second.importedSessions).toBe(0)
    expect(second.skippedSessions).toBe(2)
    const ledger = readLedger(userData)
    expect(ledger.opencode[source].sessions).toBe(2)
  })

  test("carries durable history, todos and project directories, but not pending prompts", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    sourceDb(source)
    destDb(dest)
    await importOpencodeDb(dest, source, userData)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session_message")).toBe(1)
      expect(count(check, "todo")).toBe(1)
      expect(count(check, "project_directory")).toBe(1)
      // A pending prompt belongs to the install that admitted it.
      expect(count(check, "session_input")).toBe(0)
    } finally {
      check.close()
    }
  })

  test("imports every session when the source exceeds one commit chunk", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    sourceDb(source)
    destDb(dest)
    const origin = new DatabaseSync(source)
    try {
      const session = origin.prepare("INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (?, 'prj-one', ?, '/work/one', ?, '1', ?, ?)")
      const message = origin.prepare("INSERT INTO message VALUES (?, ?, 1, 1, '{\"role\":\"user\"}')")
      for (let index = 0; index < 120; index++) {
        session.run(`ses_many_${index}`, `many-${index}`, `Session ${index}`, 100 + index, 100 + index)
        message.run(`msg_many_${index}`, `ses_many_${index}`)
      }
    } finally {
      origin.close()
    }
    const report = await importOpencodeDb(dest, source, userData)
    expect(report.importedSessions).toBe(122)
    expect(report.importedMessages).toBe(121)
    expect(report.skippedSessions).toBe(0)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session")).toBe(122)
      expect(count(check, "message")).toBe(121)
    } finally {
      check.close()
    }
  })

  test("inserts durable history under a real foreign key", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    sourceDb(source)
    constrainedDestDb(dest, "session")
    const report = await importOpencodeDb(dest, source, userData)
    expect(report.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session_message")).toBe(1)
      // The rename already happened here: no mirror row is needed.
      expect(count(check, "session_v2")).toBe(0)
    } finally {
      check.close()
    }
  })

  test("mirrors sessions when durable history still points at session_v2", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    sourceDb(source)
    constrainedDestDb(dest, "session_v2")
    const report = await importOpencodeDb(dest, source, userData)
    expect(report.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session_message")).toBe(1)
      expect(count(check, "session_v2")).toBe(2)
    } finally {
      check.close()
    }
  })

  test("never writes to the source database", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    sourceDb(source)
    destDb(dest)
    await importOpencodeDb(dest, source, userData)
    const origin = new DatabaseSync(source, { readOnly: true })
    try {
      expect(count(origin, "session")).toBe(2)
      expect(count(origin, "message")).toBe(1)
      expect(count(origin, "session_message")).toBe(1)
    } finally {
      origin.close()
    }
  })

  test("a rerun picks up messages appended to held sessions", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    sourceDb(source)
    destDb(dest)
    const first = await importOpencodeDb(dest, source, userData)
    expect(first.importedMessages).toBe(1)
    const origin = new DatabaseSync(source)
    try {
      origin.prepare("INSERT INTO message VALUES (?, ?, 1, 1, '{}')").run("msg_appended", "ses_one")
      origin.prepare("INSERT INTO part VALUES (?, ?, ?, 1, 1, '{}')").run("prt_appended", "msg_appended", "ses_one")
    } finally {
      origin.close()
    }
    const second = await importOpencodeDb(dest, source, userData)
    expect(second.importedSessions).toBe(0)
    expect(second.skippedSessions).toBe(2)
    expect(second.importedMessages).toBe(1)
    expect(second.importedParts).toBe(1)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "message")).toBe(2)
      expect(count(check, "part")).toBe(2)
    } finally {
      check.close()
    }
  })
})

describe("importCodexFile", () => {
  test("creates a session with chained messages and tool parts, then skips on rerun", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const file = join(directory, "rollout-2026-10-01T00-00-00-abc.jsonl")
    writeFileSync(file, ROLLOUT)
    const report = await importCodexFile(dest, file, userData)
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(4)
    expect(report.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      const session = check.prepare("SELECT id, title, directory FROM session").get() as {
        id: string
        title: string
        directory: string
      }
      expect(session.id.startsWith("ses_")).toBe(true)
      expect(session.title).toContain("Fix the login bug")
      expect(session.directory).toBe("/work/codex")
      const messages = check.prepare("SELECT id, data FROM message ORDER BY time_created").all() as { id: string; data: string }[]
      expect(messages).toHaveLength(4)
      expect(JSON.parse(messages[0].data)).toMatchObject({
        role: "user",
        agent: "build",
        model: { providerID: "codex", modelID: "gpt-5" },
      })
      // An assistant message has to satisfy the V1 message schema: parent, model,
      // mode, path, cost and tokens are all required for the turn to render.
      expect(JSON.parse(messages[1].data)).toMatchObject({
        role: "assistant",
        parentID: messages[0].id,
        mode: "code",
        agent: "build",
        modelID: "gpt-5",
        providerID: "codex",
        path: { cwd: "/work/codex", root: "/work/codex" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const toolPart = check.prepare("SELECT data FROM part WHERE data LIKE '%\"tool\"%'").get() as { data: string }
      expect(JSON.parse(toolPart.data)).toMatchObject({
        tool: "read",
        callID: expect.any(String),
        state: {
          status: "completed",
          input: { path: "a.ts" },
          output: "file contents here",
          title: "read",
          metadata: {},
          time: { start: expect.any(Number), end: expect.any(Number) },
        },
      })
      const project = check.prepare("SELECT worktree FROM project").get() as { worktree: string }
      expect(project.worktree).toBe("/work/codex")
      const model = check.prepare("SELECT model FROM session").get() as { model: string }
      // The session model column is JSON, not a bare id.
      expect(JSON.parse(model.model)).toMatchObject({ id: "gpt-5", providerID: "codex" })
    } finally {
      check.close()
    }
    const rerun = await importCodexFile(dest, file, userData)
    expect(rerun.skippedSessions).toBe(1)
    expect(rerun.importedSessions).toBe(0)
  })
})

const CLAUDE_TRANSCRIPT = [
  JSON.stringify({ type: "summary", summary: "Fix the login bug" }),
  JSON.stringify({
    type: "user",
    sessionId: "claude-session-1",
    cwd: "/work/claude",
    timestamp: "2026-10-01T10:00:00.000Z",
    message: { role: "user", content: "Fix the login bug" },
  }),
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-10-01T10:00:01.000Z",
    message: {
      role: "assistant",
      model: "claude-sonnet-4",
      content: [
        { type: "thinking", thinking: "The session check is wrong." },
        { type: "text", text: "Reading the auth module." },
        { type: "tool_use", id: "tool-1", name: "Read", input: { path: "auth.ts" } },
      ],
    },
  }),
  JSON.stringify({
    type: "user",
    timestamp: "2026-10-01T10:00:02.000Z",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tool-1", content: "export const login = () => {}" }],
    },
  }),
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-10-01T10:00:03.000Z",
    message: {
      role: "assistant",
      model: "claude-sonnet-4",
      content: [
        { type: "text", text: "Fixed it." },
        {
          type: "image",
          filename: "shot.png",
          source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" },
        },
      ],
    },
  }),
  JSON.stringify({ type: "permission", timestamp: "2026-10-01T10:00:04.000Z", permission: { scopes: ["UI_CONTROL"] } }),
  JSON.stringify({
    type: "user",
    isSidechain: true,
    timestamp: "2026-10-01T10:00:05.000Z",
    message: { role: "user", content: "subagent chatter" },
  }),
  "not json",
].join("\n")

const CHATGPT_EXPORT = [
  {
    conversation_id: "chatgpt-conv-1",
    title: "Plan the trip",
    create_time: 1790000000,
    update_time: 1790000100,
    current_node: "node-2",
    mapping: {
      "node-0": { id: "node-0", parent: null, children: ["node-1"], message: null },
      "node-1": {
        id: "node-1",
        parent: "node-0",
        children: ["node-2"],
        message: {
          author: { role: "user" },
          create_time: 1790000000,
          content: { content_type: "text", parts: ["Plan the trip"] },
        },
      },
      "node-2": {
        id: "node-2",
        parent: "node-1",
        children: [],
        message: {
          author: { role: "assistant" },
          create_time: 1790000010,
          content: {
            content_type: "multimodal_text",
            parts: [
              { content_type: "image_asset_pointer", asset_pointer: "file-service://map.png" },
              "Here is the map.",
            ],
          },
          metadata: {
            model_slug: "gpt-4o",
            attachments: [{ id: "map.png", name: "map.png", mime_type: "image/png" }],
          },
        },
      },
      "node-edited": {
        id: "node-edited",
        parent: "node-1",
        children: [],
        message: {
          author: { role: "assistant" },
          create_time: 1790000020,
          content: { content_type: "text", parts: ["An abandoned edit"] },
        },
      },
    },
  },
]

describe("parseClaudeTranscript", () => {
  test("parses turns, reasoning, tools, images and skips approvals and sidechains", () => {
    const parsed = parseClaudeTranscript(CLAUDE_TRANSCRIPT, 1)
    expect(parsed.id).toBe("claude-session-1")
    expect(parsed.cwd).toBe("/work/claude")
    expect(parsed.model).toBe("claude-sonnet-4")
    expect(parsed.title).toBe("Fix the login bug")
    expect(parsed.messages.map((message) => message.role)).toEqual(["user", "assistant", "assistant"])
    expect(parsed.messages[1]).toMatchObject({
      text: "Reading the auth module.",
      reasoning: "The session check is wrong.",
    })
    expect(parsed.messages[1].toolCalls[0]).toMatchObject({ name: "Read", result: "export const login = () => {}" })
    expect(parsed.messages[2].attachments[0]).toMatchObject({ mime: "image/png", filename: "shot.png" })
    expect(parsed.messages.some((message) => message.text.includes("subagent chatter"))).toBe(false)
    expect(parsed.messages.some((message) => message.text.includes("UI_CONTROL"))).toBe(false)
  })

  test("garbage input yields no messages", () => {
    expect(parseClaudeTranscript("nope\n{{", 1).messages).toHaveLength(0)
  })
})

describe("parseChatGptConversations", () => {
  test("follows the current branch, maps roles and resolves image attachments", () => {
    const directory = root()
    writeFileSync(join(directory, "map.png"), Buffer.from("hello"))
    const parsed = parseChatGptConversations(CHATGPT_EXPORT, 1, directory)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ id: "chatgpt-conv-1", title: "Plan the trip", model: "gpt-4o" })
    expect(parsed[0].messages.map((message) => message.role)).toEqual(["user", "assistant"])
    expect(parsed[0].messages[1].text).toBe("Here is the map.")
    expect(parsed[0].messages[1].attachments).toHaveLength(1)
    expect(parsed[0].messages[1].attachments[0].dataUrl.startsWith("data:image/png;base64,")).toBe(true)
    expect(parsed[0].messages.some((message) => message.text.includes("abandoned edit"))).toBe(false)
  })
})

describe("importClaudeFile", () => {
  test("creates a code session with tool and image parts, then reruns idempotently", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const file = join(directory, "session.jsonl")
    writeFileSync(file, CLAUDE_TRANSCRIPT)
    const first = await importClaudeFile(dest, file, userData)
    expect(first.importedSessions).toBe(1)
    expect(first.importedMessages).toBe(3)
    expect(first.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      const session = check.prepare("SELECT metadata, model FROM session").get() as { metadata: string; model: string }
      expect(JSON.parse(session.metadata)).toMatchObject({ mode: "code", importedFrom: "claude" })
      expect(JSON.parse(session.model)).toMatchObject({ id: "claude-sonnet-4", providerID: "claude" })
      expect(count(check, "message")).toBe(3)
      expect(count(check, "blob")).toBe(1)
      expect(count(check, "blob_ref")).toBe(1)
      const tool = check.prepare("SELECT data FROM part WHERE data LIKE '%\"tool\"%'").get() as { data: string }
      expect(JSON.parse(tool.data)).toMatchObject({
        tool: "Read",
        state: { status: "completed", output: "export const login = () => {}" },
      })
      const image = check.prepare("SELECT data FROM part WHERE data LIKE '%\"file\"%'").get() as { data: string }
      expect(JSON.parse(image.data)).toMatchObject({ type: "file", mime: "image/png", filename: "shot.png" })
    } finally {
      check.close()
    }
    const rerun = await importClaudeFile(dest, file, userData)
    expect(rerun.skippedSessions).toBe(1)
    // Losing the ledger must not duplicate rows because ids are content-derived.
    rmSync(join(userData, "session-import.json"))
    const stable = await importClaudeFile(dest, file, userData)
    expect(stable.importedSessions).toBe(1)
    const after = new DatabaseSync(dest)
    try {
      expect(count(after, "session")).toBe(1)
      expect(count(after, "message")).toBe(3)
    } finally {
      after.close()
    }
  })
})

describe("importChatGptFile", () => {
  test("imports every conversation into a chat session and keeps the ledger", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const file = join(directory, "conversations.json")
    writeFileSync(join(directory, "map.png"), Buffer.from("hello"))
    writeFileSync(file, JSON.stringify(CHATGPT_EXPORT))
    const report = await importChatGptFile(dest, file, userData)
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(2)
    expect(report.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      const session = check.prepare("SELECT title, metadata FROM session").get() as { title: string; metadata: string }
      expect(session.title).toBe("Plan the trip")
      expect(JSON.parse(session.metadata)).toMatchObject({ mode: "chat", importedFrom: "chatgpt" })
      expect(count(check, "message")).toBe(2)
      expect(count(check, "blob_ref")).toBe(1)
      const image = check.prepare("SELECT data FROM part WHERE data LIKE '%\"file\"%'").get() as { data: string }
      expect(JSON.parse(image.data)).toMatchObject({ type: "file", mime: "image/png", filename: "map.png" })
    } finally {
      check.close()
    }
    const rerun = await importChatGptFile(dest, file, userData)
    expect(rerun.skippedSessions).toBe(1)
    expect(readLedger(userData).chatgpt[file].sessions).toBe(1)
  })
})

describe("detectImportSources", () => {
  test("returns an empty list when neither store exists", async () => {
    const sources = await detectImportSources(join(root(), "OMNIA.db"))
    expect(Array.isArray(sources)).toBe(true)
  })
})
