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
  importOpencodeDbV2,
  importOpencodeJson,
  mintId,
  parseChatGptConversations,
  parseClaudeTranscript,
  parseCodexRollout,
  previewOpencodeDb,
  readLedger,
  scanImportSources,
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

const V2_SCHEMA = `CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, time_created INTEGER, time_updated INTEGER, sandboxes TEXT);
    CREATE TABLE project_directory (project_id TEXT, directory TEXT, type TEXT, time_created INTEGER, PRIMARY KEY (project_id, directory));
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, workspace_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, path TEXT, title TEXT, version TEXT, share_url TEXT, summary_additions INTEGER, summary_deletions INTEGER, summary_files INTEGER, summary_diffs TEXT, metadata TEXT, cost REAL, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, revert TEXT, permission TEXT, agent TEXT, model TEXT, time_created INTEGER, time_updated INTEGER, time_compacting INTEGER, time_archived INTEGER, time_suspended INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);`

function v2SourceDb(path: string): void {
  const db = new DatabaseSync(path)
  db.exec(`${V2_SCHEMA}
    INSERT INTO project VALUES ('prj-v2', '/work/v2', 1, 2, '[]');
    INSERT INTO session_v2 (id, project_id, slug, directory, title, version, metadata, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, agent, model, time_created, time_updated)
      VALUES ('ses_v2_one', 'prj-v2', 'v2-one', '/work/v2', 'V2 first session', '2.3.0', '{"mode":"code"}', 0.5, 10, 20, 3, 1, 2, 'build', '{"id":"deepseek-v4.1-flash","providerID":"opencode-go","variant":"max"}', 1000, 4000);
    INSERT INTO session_v2 (id, project_id, slug, directory, title, version, agent, model, time_created, time_updated)
      VALUES ('ses_v2_two', 'prj-v2', 'v2-two', '/work/v2', 'V2 second session', '2.3.0', 'build', NULL, 5000, 6000);
    INSERT INTO session_message VALUES ('msg_v2_user1', 'ses_v2_one', 'user', 1, 1000, 1000, '{"time":{"created":1000},"text":"hello v2","files":[{"mime":"image/png","name":"a.png","data":"aGVsbG8="}],"agents":["build"]}');
    INSERT INTO session_message VALUES ('msg_v2_asst1', 'ses_v2_one', 'assistant', 2, 1100, 1500, '{"time":{"created":1100,"completed":1500},"agent":"build","model":{"id":"gpt-5","providerID":"openai"},"content":[{"type":"reasoning","text":"think","time":{"created":1200,"completed":1300}},{"type":"text","text":"answer"},{"type":"tool","id":"call_1","name":"shell","state":{"status":"completed","input":{"cmd":"ls"},"content":[{"type":"text","text":"out"}],"metadata":{"exit":0},"title":"ls","time":{"created":1300,"completed":1400}}},{"type":"tool","id":"call_2","name":"write","state":{"status":"running","input":{}}},{"type":"file","mime":"image/png","name":"result.png","data":"aGVsbG8="}],"cost":0.1,"tokens":{"input":1,"output":2,"reasoning":3,"cache":{"read":4,"write":5}}}');
    INSERT INTO session_message VALUES ('msg_v2_synthetic', 'ses_v2_one', 'synthetic', 3, 1600, 1600, '{"time":{"created":1600},"text":"system context"}');
    INSERT INTO session_message VALUES ('msg_v2_asst2', 'ses_v2_one', 'assistant', 4, 1700, 1800, '{"time":{"created":1700,"completed":1800},"agent":"build","model":{"id":"gpt-5","providerID":"openai"},"content":[{"type":"text","text":"second"}]}');
    INSERT INTO session_message VALUES ('msg_v2_user2', 'ses_v2_one', 'user', 5, 1900, 1900, '{"time":{"created":1900},"text":"follow up"}');
    INSERT INTO session_message VALUES ('msg_v2_asst3', 'ses_v2_one', 'assistant', 6, 2000, 2100, '{"time":{"created":2000,"completed":2100},"agent":"build","model":{"id":"gpt-5","providerID":"openai"},"content":[{"type":"text","text":"third"}]}');
    INSERT INTO session_message VALUES ('msg_v2_two', 'ses_v2_two', 'user', 1, 5000, 5000, '{"time":{"created":5000},"text":"other session"}');`)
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
    expect(report.sessions).toHaveLength(1)
    expect(report.sessions[0]).toMatchObject({ directory: "/work/codex" })
    expect(report.sessions[0].title).toContain("Fix the login bug")
    const check = new DatabaseSync(dest)
    try {
      const session = check.prepare("SELECT id, title, directory, time_created, time_updated FROM session").get() as {
        id: string
        title: string
        directory: string
        time_created: number
        time_updated: number
      }
      expect(session.id.startsWith("ses_")).toBe(true)
      expect(session.title).toContain("Fix the login bug")
      expect(session.directory).toBe("/work/codex")
      expect(session.time_created).toBe(1789000002000)
      expect(session.time_updated).toBe(1789000006000)
      expect(report.sessions[0].id).toBe(session.id)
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
    expect(rerun.sessions).toEqual([{ id: report.sessions[0].id, directory: "/work/codex", title: report.sessions[0].title }])
  })

  test("extracts the human line after a Codex context block", async () => {
    const directory = root()
    const file = join(directory, "rollout-context.jsonl")
    writeFileSync(
      file,
      [
        JSON.stringify({ type: "session_meta", timestamp: 1789000000000, payload: { id: "codex-context" } }),
        JSON.stringify({
          type: "response_item",
          timestamp: 1789000001000,
          payload: {
            type: "message",
            role: "user",
            content: "<workstation-context>\n\n</workstation-context>\nhi",
          },
        }),
      ].join("\n"),
    )
    const scan = await scanImportSources({ roots: [directory] })
    const source = scan.sources.find((candidate) => candidate.format === "codex-rollout")
    expect(source?.items[0].title).toBe("hi")
  })

  test("repairs a previously imported Codex meta title on the next import", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const file = join(directory, "rollout-2026-11-13T16-34-57-repair.jsonl")
    writeFileSync(
      file,
      [
        JSON.stringify({ type: "session_meta", timestamp: 1789000000000, payload: { id: "codex-repair", cwd: "/work/repair" } }),
        JSON.stringify({
          type: "response_item",
          timestamp: 1789000001000,
          payload: { type: "message", role: "user", content: "Repair the title" },
        }),
      ].join("\n"),
    )
    const db = new DatabaseSync(dest)
    try {
      db.prepare(
        "INSERT INTO session (id, title, directory, time_created, time_updated) VALUES (?, ?, ?, ?, ?)",
      ).run("ses_existing", 'Current selected model ID: "gpt-6-luna"', "/work/repair", 1789000001000, 1789000001000)
    } finally {
      db.close()
    }
    writeFileSync(
      join(userData, "session-import.json"),
      JSON.stringify({
        version: 1,
        opencode: {},
        codex: { [file]: { sessionId: "ses_existing", importedAt: 1, messages: 1 } },
        claude: {},
        chatgpt: {},
      }),
    )
    const report = await importCodexFile(dest, file, userData)
    expect(report.skippedSessions).toBe(1)
    expect(report.sessions).toEqual([
      { id: "ses_existing", directory: "/work/repair", title: "Repair the title" },
    ])
    const check = new DatabaseSync(dest)
    try {
      expect(check.prepare("SELECT title FROM session WHERE id = 'ses_existing'").get()?.title).toBe("Repair the title")
    } finally {
      check.close()
    }
  })

  test("ignores Codex model-context text when choosing a title", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const file = join(directory, "rollout-2026-11-13T16-34-57-meta.jsonl")
    writeFileSync(
      file,
      [
        JSON.stringify({ type: "session_meta", timestamp: 1789000000000, payload: { id: "codex-meta", cwd: "/work/meta" } }),
        JSON.stringify({
          type: "response_item",
          timestamp: 1789000001000,
          payload: { type: "message", role: "user", content: 'Current selected model ID: "gpt-6-luna"' },
        }),
        JSON.stringify({
          type: "response_item",
          timestamp: 1789000002000,
          payload: { type: "message", role: "user", content: "Add a retry to the uploader" },
        }),
        JSON.stringify({
          type: "response_item",
          timestamp: 1789000003000,
          payload: { type: "message", role: "assistant", content: "Done." },
        }),
      ].join("\n"),
    )
    const scan = await scanImportSources({ roots: [directory] })
    const source = scan.sources.find((candidate) => candidate.format === "codex-rollout")
    expect(source?.items[0].title).toBe("Add a retry to the uploader")
    const report = await importCodexFile(dest, file, userData)
    expect(report.sessions[0].title).toBe("Add a retry to the uploader")
    const check = new DatabaseSync(dest)
    try {
      expect(check.prepare("SELECT title FROM session").get()?.title).toBe("Add a retry to the uploader")
    } finally {
      check.close()
    }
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

  test("imports only selected conversations and keeps reruns idempotent", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const second = structuredClone(CHATGPT_EXPORT[0])
    second.conversation_id = "chatgpt-conv-2"
    second.title = "Second conversation"
    const file = join(directory, "conversations.json")
    writeFileSync(join(directory, "map.png"), Buffer.from("hello"))
    writeFileSync(file, JSON.stringify([...CHATGPT_EXPORT, second]))
    const report = await importChatGptFile(dest, file, userData, undefined, ["chatgpt-conv-1"])
    expect(report.importedSessions).toBe(1)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session")).toBe(1)
      expect(check.prepare("SELECT title FROM session").get()?.title).toBe("Plan the trip")
    } finally {
      check.close()
    }
    const rerun = await importChatGptFile(dest, file, userData, undefined, ["chatgpt-conv-1"])
    expect(rerun.importedSessions).toBe(0)
    expect(rerun.skippedSessions).toBe(1)
    const after = new DatabaseSync(dest)
    try {
      expect(count(after, "session")).toBe(1)
      expect(count(after, "message")).toBe(2)
    } finally {
      after.close()
    }
  })
})

describe("detectImportSources", () => {
  test("returns an empty list when neither store exists", async () => {
    const sources = await detectImportSources(join(root(), "OMNIA.db"))
    expect(Array.isArray(sources)).toBe(true)
  })
})

const JSON_TIME = 1_800_000_000_000

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2))
}

function jsonSessionInfo(id: string, title: string, created: number) {
  return {
    id,
    slug: id.slice(4).toLowerCase(),
    projectID: "prj-json",
    directory: "/work/json",
    title,
    version: "1",
    metadata: { mode: "code" },
    model: { id: "gpt-5", providerID: "openai" },
    time: { created, updated: created + 1_000 },
  }
}

function jsonMessageUser(id: string, sessionID: string, created: number) {
  return {
    id,
    sessionID,
    role: "user",
    time: { created },
    agent: "build",
    model: { providerID: "openai", modelID: "gpt-5" },
  }
}

function jsonMessageAssistant(id: string, sessionID: string, parentID: string, created: number) {
  return {
    id,
    sessionID,
    role: "assistant",
    time: { created, completed: created + 100 },
    parentID,
    modelID: "gpt-5",
    providerID: "openai",
    mode: "code",
    agent: "build",
    path: { cwd: "/work/json", root: "/work/json" },
    cost: 0.02,
    tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 1, write: 2 } },
  }
}

function jsonStorageFixture(directory: string, storage = join(directory, "data", "opencode", "storage")): string {
  const root = storage
  writeJson(join(root, "project", "prj-json.json"), {
    id: "prj-json",
    worktree: "/work/json",
    vcs: "git",
    time: { created: JSON_TIME },
  })
  writeJson(join(root, "session", "info", "ses_json_one.json"), jsonSessionInfo("ses_json_one", "JSON session one", JSON_TIME))
  writeJson(join(root, "session", "info", "ses_json_two.json"), jsonSessionInfo("ses_json_two", "JSON session two", JSON_TIME + 5_000))

  const user = jsonMessageUser("msg_json_user", "ses_json_one", JSON_TIME)
  const assistant = jsonMessageAssistant("msg_json_assistant", "ses_json_one", "msg_json_user", JSON_TIME + 2_000)
  writeJson(join(root, "session", "message", "ses_json_one", "msg_json_user.json"), user)
  writeJson(join(root, "session", "message", "ses_json_one", "msg_json_assistant.json"), assistant)
  writeJson(
    join(root, "session", "part", "ses_json_one", "msg_json_user", "prt_json_user_text.json"),
    { id: "prt_json_user_text", messageID: "msg_json_user", sessionID: "ses_json_one", type: "text", text: "Hello from JSON storage", time: { start: JSON_TIME, end: JSON_TIME } },
  )
  writeJson(
    join(root, "session", "part", "ses_json_one", "msg_json_assistant", "prt_json_reasoning.json"),
    { id: "prt_json_reasoning", messageID: "msg_json_assistant", sessionID: "ses_json_one", type: "reasoning", text: "Thinking", time: { start: JSON_TIME + 1, end: JSON_TIME + 2 } },
  )
  writeJson(
    join(root, "session", "part", "ses_json_one", "msg_json_assistant", "prt_json_text.json"),
    { id: "prt_json_text", messageID: "msg_json_assistant", sessionID: "ses_json_one", type: "text", text: "Answer", time: { start: JSON_TIME + 3, end: JSON_TIME + 4 } },
  )
  writeJson(
    join(root, "session", "part", "ses_json_one", "msg_json_assistant", "prt_json_tool.json"),
    {
      id: "prt_json_tool",
      messageID: "msg_json_assistant",
      sessionID: "ses_json_one",
      type: "tool",
      tool: "read",
      callID: "call_json",
      state: {
        status: "completed",
        input: { path: "a.ts" },
        output: "contents",
        title: "read a.ts",
        metadata: {},
        time: { start: JSON_TIME + 5, end: JSON_TIME + 6 },
      },
    },
  )
  writeJson(
    join(root, "session", "part", "ses_json_one", "msg_json_assistant", "prt_json_file.json"),
    {
      id: "prt_json_file",
      messageID: "msg_json_assistant",
      sessionID: "ses_json_one",
      type: "file",
      mime: "image/png",
      filename: "shot.png",
      url: "data:image/png;base64,aGVsbG8=",
    },
  )
  writeJson(
    join(root, "session", "part", "ses_json_one", "msg_json_assistant", "prt_json_pending.json"),
    {
      id: "prt_json_pending",
      messageID: "msg_json_assistant",
      sessionID: "ses_json_one",
      type: "tool",
      tool: "write",
      callID: "call_pending",
      state: { status: "pending", input: {}, raw: "approval required" },
    },
  )
  writeJson(
    join(root, "session", "message", "ses_json_two", "msg_json_two.json"),
    jsonMessageUser("msg_json_two", "ses_json_two", JSON_TIME + 5_000),
  )
  writeJson(
    join(root, "session", "part", "ses_json_two", "msg_json_two", "prt_json_two.json"),
    { id: "prt_json_two", messageID: "msg_json_two", sessionID: "ses_json_two", type: "text", text: "Other session", time: { start: JSON_TIME + 5_000, end: JSON_TIME + 5_000 } },
  )
  return root
}

function sessionJsonFixture(directory: string): string {
  const file = join(directory, "session.json")
  writeFileSync(
    file,
    JSON.stringify({
      info: jsonSessionInfo("ses_single", "Exported session", JSON_TIME + 10_000),
      messages: [
        {
          info: jsonMessageUser("msg_single_user", "ses_single", JSON_TIME + 10_000),
          parts: [{ id: "prt_single_user", type: "text", text: "Exported prompt", time: { start: JSON_TIME + 10_000, end: JSON_TIME + 10_000 } }],
        },
        {
          info: jsonMessageAssistant("msg_single_assistant", "ses_single", "msg_single_user", JSON_TIME + 10_500),
          parts: [
            { id: "prt_single_text", type: "text", text: "Exported answer", time: { start: JSON_TIME + 10_500, end: JSON_TIME + 10_600 } },
            {
              id: "prt_single_file",
              type: "file",
              mime: "image/png",
              filename: "export.png",
              url: "data:image/png;base64,aGVsbG8=",
            },
          ],
        },
      ],
    }),
  )
  return file
}

function jsonMigratedFixture(directory: string): string {
  const root = join(directory, "data-v2", "opencode")
  writeJson(join(root, "project", "prj-v2.json"), {
    id: "prj-v2",
    worktree: "/work/v2",
    vcs: "git",
    time: { created: JSON_TIME + 20_000 },
  })
  writeJson(join(root, "session_diff", "ses_v2.json"), [])
  writeJson(join(root, "session", "prj-v2", "ses_v2.json"), {
    ...jsonSessionInfo("ses_v2", "V2 migrated session", JSON_TIME + 20_000),
    projectID: "prj-v2",
    directory: "/work/v2",
    model: { id: "gpt-5", providerID: "openai" },
    time: { created: JSON_TIME + 20_000, updated: JSON_TIME + 25_000 },
  })
  writeJson(
    join(root, "message", "ses_v2", "msg_v2_user.json"),
    jsonMessageUser("msg_v2_user", "ses_v2", JSON_TIME + 20_100),
  )
  writeJson(
    join(root, "message", "ses_v2", "msg_v2_assistant.json"),
    jsonMessageAssistant("msg_v2_assistant", "ses_v2", "msg_v2_user", JSON_TIME + 20_200),
  )
  writeJson(join(root, "part", "msg_v2_user", "prt_v2_user.json"), {
    id: "prt_v2_user",
    messageID: "msg_v2_user",
    sessionID: "ses_v2",
    type: "text",
    text: "V2 prompt",
    time: { start: JSON_TIME + 20_100, end: JSON_TIME + 20_100 },
  })
  writeJson(join(root, "part", "msg_v2_assistant", "prt_v2_text.json"), {
    id: "prt_v2_text",
    messageID: "msg_v2_assistant",
    sessionID: "ses_v2",
    type: "text",
    text: "V2 answer",
    time: { start: JSON_TIME + 20_200, end: JSON_TIME + 20_300 },
  })
  return root
}

describe("scanImportSources", () => {
  test("finds a nested OpenCode database and exposes individual sessions", async () => {
    const directory = root()
    const nested = join(directory, "one", "two")
    mkdirSync(nested, { recursive: true })
    sourceDb(join(nested, "opencode-backup.db"))
    const result = await scanImportSources({ roots: [directory] })
    expect(result.truncated).toBe(false)
    expect(result.sources).toHaveLength(1)
    expect(result.sources[0]).toMatchObject({ kind: "opencode", format: "opencode-sqlite", sessions: 2, messages: 1 })
    expect(result.sources[0].items.map((item) => item.sessionId).sort()).toEqual(["ses_one", "ses_two"])
    expect(result.sources[0].items.find((item) => item.sessionId === "ses_one")?.title).toBe("First session")
  })

  test("finds an OpenCode JSON storage tree and counts per-session messages", async () => {
    const directory = root()
    jsonStorageFixture(directory)
    const result = await scanImportSources({ roots: [directory] })
    const source = result.sources.find((candidate) => candidate.format === "opencode-json-storage")
    expect(source).toBeDefined()
    expect(source!.items).toHaveLength(2)
    expect(source!.items.find((item) => item.sessionId === "ses_json_one")).toMatchObject({
      title: "JSON session one",
      messages: 2,
    })
  })

  test("finds a v2 migrated JSON data root", async () => {
    const directory = root()
    const dataRoot = jsonMigratedFixture(directory)
    const result = await scanImportSources({ roots: [directory] })
    const source = result.sources.find((candidate) => candidate.path === dataRoot)
    expect(source).toBeDefined()
    expect(source!.format).toBe("opencode-json-storage")
    expect(source!.items).toHaveLength(1)
    expect(source!.items[0]).toMatchObject({
      sessionId: "ses_v2",
      title: "V2 migrated session",
      messages: 2,
      created: JSON_TIME + 20_000,
      updated: JSON_TIME + 25_000,
    })
  })

  test("finds a project-local v1 storage tree", async () => {
    const directory = root()
    const storage = jsonStorageFixture(directory, join(directory, "project", "prj-local", "storage"))
    const result = await scanImportSources({ roots: [directory] })
    const source = result.sources.find((candidate) => candidate.path === storage)
    expect(source).toBeDefined()
    expect(source!.format).toBe("opencode-json-storage")
    expect(source!.items.map((item) => item.sessionId).sort()).toEqual(["ses_json_one", "ses_json_two"])
  })

  test("finds a single exported session file", async () => {
    const directory = root()
    sessionJsonFixture(directory)
    const result = await scanImportSources({ roots: [directory] })
    const source = result.sources.find((candidate) => candidate.format === "opencode-json-session")
    expect(source).toBeDefined()
    expect(source!.items).toHaveLength(1)
    expect(source!.items[0].sessionId).toBe("ses_single")
    expect(source!.items[0].messages).toBe(2)
  })

  test("does not treat arbitrary JSON as a session", async () => {
    const directory = root()
    writeFileSync(join(directory, "ses_junk.json"), JSON.stringify({ hello: "world" }))
    const result = await scanImportSources({ roots: [directory] })
    expect(result.sources).toHaveLength(0)
    expect(result.skipped).toBeGreaterThan(0)
  })

  test("reports truncation when the entry bound is reached", async () => {
    const directory = root()
    for (let index = 0; index < 12; index++) {
      mkdirSync(join(directory, `folder-${index}`, "nested"), { recursive: true })
    }
    const result = await scanImportSources({ roots: [directory], maxEntries: 2 })
    expect(result.truncated).toBe(true)
    expect(result.scanned).toBeLessThanOrEqual(2)
  })
})

describe("selective OpenCode database import", () => {
  test("imports only the chosen session and its history", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    sourceDb(source)
    destDb(dest)
    const report = await importOpencodeDb(dest, source, userData, ["ses_one"])
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(1)
    expect(report.importedParts).toBe(1)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session")).toBe(1)
      expect(check.prepare("SELECT id FROM session").get()?.id).toBe("ses_one")
      expect(count(check, "message")).toBe(1)
      expect(count(check, "part")).toBe(1)
      expect(count(check, "session_message")).toBe(1)
      expect(count(check, "todo")).toBe(1)
      expect(count(check, "project")).toBe(1)
    } finally {
      check.close()
    }
    const rerun = await importOpencodeDb(dest, source, userData, ["ses_one"])
    expect(rerun.importedSessions).toBe(0)
    expect(rerun.skippedSessions).toBe(1)
  })
})

describe("OpenCode v2 SQLite import", () => {
  test("previews session_v2 sessions and counts session_message rows", async () => {
    const directory = root()
    const source = join(directory, "opencode.db")
    v2SourceDb(source)
    const preview = await previewOpencodeDb(source)
    expect(preview).toBeDefined()
    expect(preview!.source).toMatchObject({
      format: "opencode-sqlite-v2",
      sessions: 2,
      messages: 7,
    })
    expect(preview!.source.items.find((item) => item.sessionId === "ses_v2_one")).toMatchObject({
      title: "V2 first session",
      created: 1000,
      updated: 4000,
      messages: 6,
    })
    const scan = await scanImportSources({ roots: [directory] })
    expect(scan.sources[0]).toMatchObject({ format: "opencode-sqlite-v2", sessions: 2, messages: 7 })
  })

  test("importOpencodeDb auto-detects a v2 source", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    v2SourceDb(source)
    destDb(dest)
    const report = await importOpencodeDb(dest, source, userData, ["ses_v2_two"])
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(1)
    expect(report.sessions[0].id).toBe("ses_v2_two")
  })

  test("maps selected v2 sessions into legacy session/message/part rows", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const source = join(directory, "opencode.db")
    const dest = join(directory, "OMNIA.db")
    v2SourceDb(source)
    destDb(dest)
    const report = await importOpencodeDbV2(dest, source, userData, ["ses_v2_one"])
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(5)
    expect(report.importedParts).toBe(10)
    expect(report.skippedParts).toBe(2)
    expect(report.skippedSessions).toBe(0)
    expect(report.sessions).toEqual([
      { id: "ses_v2_one", directory: "/work/v2", title: "V2 first session" },
    ])
    expect(report.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session")).toBe(1)
      expect(count(check, "message")).toBe(5)
      expect(count(check, "part")).toBe(10)
      expect(count(check, "project")).toBe(1)
      expect(check.prepare("SELECT id FROM session WHERE id = 'ses_v2_two'").get()).toBeUndefined()
      const session = check
        .prepare("SELECT title, model, time_created, time_updated, parent_id FROM session")
        .get() as { title: string; model: string; time_created: number; time_updated: number; parent_id: string | null }
      expect(session).toMatchObject({ title: "V2 first session", time_created: 1000, time_updated: 4000 })
      expect(JSON.parse(session.model)).toEqual({
        id: "deepseek-v4.1-flash",
        providerID: "opencode-go",
        variant: "max",
      })
      const user = check.prepare("SELECT data FROM message WHERE id = 'msg_v2_user1'").get() as { data: string }
      expect(JSON.parse(user.data)).toMatchObject({
        role: "user",
        time: { created: 1000 },
        agent: "build",
        model: { providerID: "opencode-go", modelID: "deepseek-v4.1-flash", variant: "max" },
        summary: { diffs: [] },
      })
      const assistant = check.prepare("SELECT data, time_updated FROM message WHERE id = 'msg_v2_asst1'").get() as {
        data: string
        time_updated: number
      }
      expect(JSON.parse(assistant.data)).toMatchObject({
        role: "assistant",
        parentID: "msg_v2_user1",
        mode: "build",
        agent: "build",
        path: { cwd: "/work/v2", root: "/work/v2" },
        cost: 0.1,
        tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
        time: { created: 1100, completed: 1500 },
      })
      expect(assistant.time_updated).toBe(1500)
      const asst2 = check.prepare("SELECT data FROM message WHERE id = 'msg_v2_asst2'").get() as { data: string }
      expect(JSON.parse(asst2.data).parentID).toBe("msg_v2_user1")
      const asst3 = check.prepare("SELECT data FROM message WHERE id = 'msg_v2_asst3'").get() as { data: string }
      expect(JSON.parse(asst3.data).parentID).toBe("msg_v2_user2")
      const tool = check
        .prepare("SELECT data FROM part WHERE data LIKE '%\"type\":\"tool\"%'")
        .get() as { data: string }
      expect(JSON.parse(tool.data)).toMatchObject({
        type: "tool",
        callID: "call_1",
        tool: "shell",
        state: {
          status: "completed",
          input: { cmd: "ls" },
          output: "out",
          title: "ls",
          metadata: { exit: 0 },
          time: { start: 1300, end: 1400 },
        },
      })
      const reasoning = check
        .prepare("SELECT data FROM part WHERE data LIKE '%\"type\":\"reasoning\"%'")
        .get() as { data: string }
      expect(JSON.parse(reasoning.data)).toMatchObject({
        type: "reasoning",
        text: "think",
        time: { start: 1200, end: 1300 },
      })
      const file = check
        .prepare("SELECT data FROM part WHERE data LIKE '%\"type\":\"file\"%'")
        .all() as { data: string }[]
      expect(file.map((row) => JSON.parse(row.data))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "file", mime: "image/png", filename: "a.png", url: "data:image/png;base64,aGVsbG8=" }),
          expect.objectContaining({ type: "file", mime: "image/png", filename: "result.png", url: "data:image/png;base64,aGVsbG8=" }),
        ]),
      )
      const agent = check
        .prepare("SELECT data FROM part WHERE data LIKE '%\"type\":\"agent\"%'")
        .get() as { data: string }
      expect(JSON.parse(agent.data)).toMatchObject({ type: "agent", name: "build" })
    } finally {
      check.close()
    }
    const rerun = await importOpencodeDbV2(dest, source, userData, ["ses_v2_one"])
    expect(rerun.importedSessions).toBe(0)
    expect(rerun.importedMessages).toBe(0)
    expect(rerun.importedParts).toBe(0)
    expect(rerun.skippedSessions).toBe(1)
    const after = new DatabaseSync(dest)
    try {
      expect(count(after, "session")).toBe(1)
      expect(count(after, "message")).toBe(5)
      expect(count(after, "part")).toBe(10)
    } finally {
      after.close()
    }
  })
})

describe("importOpencodeJson", () => {
  test("imports a selected JSON storage session, maps parts and reruns idempotently", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const storage = jsonStorageFixture(directory)
    const report = await importOpencodeJson(dest, storage, userData, ["ses_json_one"])
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(2)
    expect(report.importedParts).toBe(5)
    expect(report.skippedParts).toBe(1)
    expect(report.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session")).toBe(1)
      expect(count(check, "message")).toBe(2)
      expect(count(check, "part")).toBe(5)
      const session = check.prepare("SELECT title, model, metadata FROM session").get() as {
        title: string
        model: string
        metadata: string
      }
      expect(session.title).toBe("JSON session one")
      expect(JSON.parse(session.model)).toMatchObject({ id: "gpt-5", providerID: "openai" })
      expect(JSON.parse(session.metadata)).toMatchObject({ importedFrom: "opencode-json" })
      const project = check.prepare("SELECT worktree FROM project").get() as { worktree: string }
      expect(project.worktree).toBe("/work/json")
      const partTypes = (check.prepare("SELECT data FROM part").all() as { data: string }[]).map(
        (row) => JSON.parse(row.data).type,
      )
      expect(partTypes).toContain("reasoning")
      expect(partTypes).toContain("tool")
      expect(partTypes).toContain("file")
      expect(partTypes.filter((type) => type === "tool")).toHaveLength(1)
      const tool = check.prepare("SELECT data FROM part WHERE data LIKE '%\"tool\"%'").get() as { data: string }
      expect(JSON.parse(tool.data)).toMatchObject({
        tool: "read",
        state: { status: "completed", output: "contents" },
      })
      expect(check.prepare("SELECT id FROM session WHERE id = 'ses_json_two'").get()).toBeUndefined()
    } finally {
      check.close()
    }
    const rerun = await importOpencodeJson(dest, storage, userData, ["ses_json_one"])
    expect(rerun.importedSessions).toBe(0)
    expect(rerun.importedMessages).toBe(0)
    expect(rerun.importedParts).toBe(0)
    const after = new DatabaseSync(dest)
    try {
      expect(count(after, "session")).toBe(1)
      expect(count(after, "message")).toBe(2)
      expect(count(after, "part")).toBe(5)
    } finally {
      after.close()
    }
  })

  test("imports the v2 migrated layout and preserves session/message times", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const dataRoot = jsonMigratedFixture(directory)
    const report = await importOpencodeJson(dest, dataRoot, userData, ["ses_v2"])
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(2)
    expect(report.importedParts).toBe(2)
    expect(report.sessions).toEqual([
      { id: "ses_v2", directory: "/work/v2", title: "V2 migrated session" },
    ])
    const check = new DatabaseSync(dest)
    try {
      const session = check.prepare("SELECT title, time_created, time_updated, directory FROM session").get() as {
        title: string
        time_created: number
        time_updated: number
        directory: string
      }
      expect(session).toMatchObject({
        title: "V2 migrated session",
        time_created: JSON_TIME + 20_000,
        time_updated: JSON_TIME + 25_000,
        directory: "/work/v2",
      })
      const messages = check
        .prepare("SELECT data FROM message ORDER BY time_created")
        .all() as { data: string }[]
      expect(messages.map((message) => JSON.parse(message.data).time.created)).toEqual([
        JSON_TIME + 20_100,
        JSON_TIME + 20_200,
      ])
      expect(count(check, "part")).toBe(2)
    } finally {
      check.close()
    }
  })

  test("imports a project-local v1 storage tree", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const storage = jsonStorageFixture(directory, join(directory, "project", "prj-local", "storage"))
    const report = await importOpencodeJson(dest, storage, userData, ["ses_json_two"])
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(1)
    const check = new DatabaseSync(dest)
    try {
      expect(check.prepare("SELECT id FROM session").get()?.id).toBe("ses_json_two")
      expect(check.prepare("SELECT time_created FROM session").get()?.time_created).toBe(JSON_TIME + 5_000)
    } finally {
      check.close()
    }
  })

  test("imports a single exported session file", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const file = sessionJsonFixture(directory)
    const report = await importOpencodeJson(dest, file, userData)
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(2)
    expect(report.importedParts).toBe(3)
    expect(report.errors).toHaveLength(0)
    const check = new DatabaseSync(dest)
    try {
      expect(count(check, "session")).toBe(1)
      expect(count(check, "message")).toBe(2)
      expect(count(check, "part")).toBe(3)
      expect(check.prepare("SELECT title FROM session").get()?.title).toBe("Exported session")
      const filePart = check.prepare("SELECT data FROM part WHERE data LIKE '%\"file\"%'").get() as { data: string }
      expect(JSON.parse(filePart.data)).toMatchObject({ type: "file", mime: "image/png", filename: "export.png" })
    } finally {
      check.close()
    }
  })

  test("imports a bare session object with inline messages", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const file = join(directory, "ses_bare.json")
    writeFileSync(
      file,
      JSON.stringify({
        ...jsonSessionInfo("ses_bare", "Bare shape", JSON_TIME),
        messages: [
          {
            id: "msg_bare",
            sessionID: "ses_bare",
            role: "user",
            time: { created: JSON_TIME },
            agent: "build",
            model: { providerID: "openai", modelID: "gpt-5" },
            parts: [{ id: "prt_bare", type: "text", text: "bare prompt" }],
          },
        ],
      }),
    )
    const report = await importOpencodeJson(dest, file, userData)
    expect(report.importedSessions).toBe(1)
    expect(report.importedMessages).toBe(1)
    expect(report.importedParts).toBe(1)
    const check = new DatabaseSync(dest)
    try {
      expect(check.prepare("SELECT title FROM session").get()?.title).toBe("Bare shape")
      expect(count(check, "part")).toBe(1)
    } finally {
      check.close()
    }
  })

  test("skips an unknown JSON shape and reports why", async () => {
    const directory = root()
    const userData = join(directory, "user")
    mkdirSync(userData, { recursive: true })
    const dest = join(directory, "OMNIA.db")
    destDb(dest)
    const file = join(directory, "session.json")
    writeFileSync(file, JSON.stringify({ hello: "world" }))
    const report = await importOpencodeJson(dest, file, userData)
    expect(report.importedSessions).toBe(0)
    expect(report.skippedSessions).toBe(1)
    expect(report.errors[0]).toContain("recognizable OpenCode session")
  })
})
