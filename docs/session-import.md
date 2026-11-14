# Session Import

Omnia can bring session history from an existing OpenCode install, Codex CLI,
Claude Code, and extracted ChatGPT exports into its own database. The importer
reads other applications' files **read-only** and never modifies them;
everything it writes goes into the Omnia database.

## Where it is offered

- **First launch.** Step 2 of the onboarding wizard lists the discovered sources
  and imports every session in the sources the user checks. Any step can be
  skipped.
- **Settings → Sessions.** Opens a session picker. The picker scans on open,
  groups every discovered session by source, and lets the user check individual
  sessions, toggle a whole source group, filter by title/path/session id, select
  all, or clear. Only checked sessions are imported. A ChatGPT
  `conversations.json` outside the auto-detected folders can still be chosen
  with the file picker in the dialog footer.

Both surfaces call the desktop bridge (`importSourcesDetect` and
`importSessionsRun` in `packages/desktop/src/preload`). After a successful
import they invalidate the renderer's cached queries so session and project
lists refresh without restarting the app.

## System-wide scan

`importSourcesDetect` searches the user's home directory plus `XDG_DATA_HOME`,
`XDG_CONFIG_HOME`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `APPDATA`, and
`LOCALAPPDATA`, including the common `Downloads`, `Documents` and `Desktop`
folders. Known tool directories are scanned first so a large home folder cannot
exhaust the walk before reaching OpenCode, Codex, or Claude data.

The walk is asynchronous and bounded:

- 200 000 directory entries and a depth of 14 by default.
- A 15 second overall budget.
- Four previews parsed concurrently.
- At most 5 000 sessions are listed per source; extra sessions set the
  `truncated` flag rather than silently disappearing.
- `node_modules`, VCS metadata, build output, package caches, Trash, macOS
  `Library`, and Windows system folders are never descended into.
- Symlinks are not followed and the Omnia database itself is excluded.

`scanImportSources` returns `{ sources, truncated, scanned, skipped, errors }`.
Each source has a stable id, kind, format, path, aggregate counts, and an
`items` array of individual sessions (id, title, created/updated time, message
count). `truncated` is true when any entry/depth/time/session-preview bound was
hit.

## Sources

| Format | Location | Notes |
| --- | --- | --- |
| `opencode-sqlite` | `opencode*.db` under any scanned folder | Legacy layout: requires a `session` table plus `message`. Catalogues every session, not just databases in `~/.local/share/opencode`. |
| `opencode-sqlite-v2` | `opencode*.db` with non-empty `session_v2` and `session_message` tables | OpenCode 2.x layout. Preview reads `session_v2` and counts `session_message` rows; import maps selected v2 sessions, messages and content into the legacy app tables. |
| `opencode-json-storage` | v1: `[project/<id>/]storage/session/info/*.json` + `storage/session/message/<sessionID>/*.json` + `storage/session/part/<sessionID>/<messageID>/*.json`; v2: `<dataRoot>/session/<projectID>/<sessionID>.json` + `message/<sessionID>/*.json` + `part/<messageID>/*.json` | Detects both layouts wherever they are found. A v2 data root is recognized by its `session`, `message` and `part` directories (with `session_diff`/`project` used when present); preview reads session files from `session/<projectID>` and counts messages per session. |
| `opencode-json-session` | `session.json`, `ses_*.json`, `*.session.json` | Supports the `{ info, messages: [{ info, parts }] }` export shape, a `{ session, messages }` wrapper, a bare session-with-messages object, arrays of those, and `{ sessions: [...] }`. Unknown shapes are skipped and reported. |
| `codex-rollout` | `rollout-*.jsonl` | Files over 50 MB are listed but the import reports the size limit instead of reading them. |
| `claude-transcript` | `*.jsonl` under a `.claude` tree | Sidechains, pending approvals and non-history records are skipped. |
| `chatgpt-export` | `conversations*.json` | Follows the visible branch from `current_node`; image assets next to the export are preserved. |

## Import selection

`importSessionsRun` accepts:

```ts
{
  kind: "opencode" | "codex" | "claude" | "chatgpt"
  path: string
  format?: ImportFormat
  sessionIds?: string[]
}
```

When `sessionIds` is omitted the importer keeps its old bulk behavior. The
picker always sends the checked ids, and a source with no checked sessions is
never sent. SQLite OpenCode imports filter the source `session` rows before
copying projects, sessions, messages, parts, durable history, todos, shares and
attachments.

Every report also includes `sessions: [{ id, directory, title }]` for the
selected sessions, including ones that were already present. The picker opens
the first one after the import and then reloads the renderer, which re-runs
bootstrap so an imported project appears in the sidebar instead of staying
outside the currently loaded project set.

## Destination

The importer writes to `<userData>/OMNIA.db` — the same database the local server
reads, for example `~/.config/io.omnia.desktop.dev/OMNIA.db` in a development
build. The server must have created it already (it does before the first window
is shown); an import against a missing database fails with
`Omnia database not found: …` rather than creating a half-initialised file.

Report history is recorded in `<userData>/session-import.json` (created with
`0600`). The ledger stores per-source totals; idempotence does not depend on it.

## What is copied from an OpenCode database

Rows are copied verbatim, keeping their original ids, through column
intersection: a column that exists in the destination but not the source is left
alone, and the other way around.

1. **Projects.** Every `project` referenced by an imported session, plus its
   `project_directory` rows. If the source no longer has the project row, a
   placeholder is created from the session's directory so the session remains
   reachable.
2. **Selected sessions only.**
3. **Session-scoped history.** `message` and `part` (what the timeline renders),
   `session_message` (the durable V2 history a continued session is resumed
   from), `todo`, `session_share`, and any other destination table carrying a
   `session_id` column.

### OpenCode 2.x SQLite

When `session_v2` is non-empty, the scanner labels the source
`opencode-sqlite-v2` and previews `session_v2` rows instead of the empty legacy
tables. Import maps the selection into the app's legacy tables:

- `session_v2` → `session` through shared columns (`model` JSON, times,
  directory, parent, project, cost and token columns are preserved).
- `session_message` type `user` → a user `message` plus text/file/agent parts.
  Files become data-URL file parts; the destination user data carries agent,
  model and an empty summary diff list.
- `session_message` type `assistant` → an assistant `message` whose parent is
  the preceding user message in `seq` order. Its `content` maps to text,
  reasoning, tool and file parts. Completed/errored tools keep their input,
  output/error, title, metadata and source times; pending/running tools are
  skipped.
- Unsupported message types (`synthetic`, `system`, `compaction`, `idle`, …)
  and unsupported content items are skipped and counted in `skippedParts`.
- Source ids and timestamps are preserved; every insert is `INSERT OR IGNORE`.

Never copied:

- `session_input` — prompts an installation has admitted but not run yet.
  Importing them would re-run another install's unfinished work here.
- Credentials, accounts, configuration and caches (`credential`, `auth`,
  `account*`, `kv`, `instruction_blob`, …).

## What is copied from OpenCode JSON

- Session fields map to the Omnia `session` row: id, parent, project, slug,
  directory, relative path, title, version, metadata, cost, tokens, agent,
  model, timestamps, share URL and summary counts/diffs. A missing project row
  is created from `project/<id>.json` when present, otherwise from the session
  directory.
- User and assistant message rows are rebuilt as valid `SessionV1.Info` records:
  user messages get an agent and model, assistant messages get their parent,
  model, mode, path, cost and zeroed tokens when the source omits them.
- Parts are mapped for `text`, `reasoning`, `tool` and `file`. Completed and
  errored tool calls keep their input, output/error, title and timestamps;
  pending/running tool approvals are skipped. File parts keep their MIME type,
  filename and URL (including data URLs), so exported attachments survive.
- Unsupported part types (snapshot, patch, step markers, compaction, retry,
  permission/pending records, …) are skipped and counted in `skippedParts`.
- Source ids are preserved, so a rerun is an `INSERT OR IGNORE` no-op.

## Guarantees

- **The source is never written.** Databases are opened read-only; JSON and
  transcript files are only read.
- **Re-runnable, resumable.** Every insert is `INSERT OR IGNORE` on a primary
  key, so a second run adds only what is missing. Re-running after new messages
  were appended to an already-imported session picks those messages and parts up.
- **Interruptible.** Sessions are committed in chunks of 50 (database import)
  and per session (JSON import), and rows are read in pages of 2 000, so a large
  source neither holds one enormous write transaction open nor materialises
  itself in memory. A failure part-way through keeps the work that already
  committed and names the table/session that failed.
- **Works while the app is running.** The destination connection waits up to five
  seconds for the app's own writer instead of failing with `SQLITE_BUSY`, and a
  final `wal_checkpoint(TRUNCATE)` keeps the journal from staying huge.

## Known limitations

- JSON storage previews count message files instead of decoding every message;
  the import itself decodes and skips invalid files.
- Very large homes can hit the entry/time bound; the picker shows a truncated
  notice. Scanning a narrower folder or importing an exported session file
  directly is the workaround.
- OpenCode storage has evolved over time. The importer recognizes both the
  project-local v1 layout and the migrated v2 layout, session files with a
  `ses…` id and nested `time`/`directory`/`title` fields, and the
  `text`/`reasoning`/`tool`/`file` part shapes. Newer part or message shapes are
  skipped and counted rather than guessed at.
- Codex and Claude sources are single-session files, so the picker shows one row
  per file. ChatGPT exports show one row per conversation.
- Onboarding remains source-level; it imports every session listed for the
  sources the user checks.

## Troubleshooting

| Symptom | Cause | What to do |
| --- | --- | --- |
| `Omnia database not found` | The local server has not created the database yet. | Start the app normally first, then import from Settings. |
| A source is listed but the import fails reading it | The source file cannot be opened. | Check that the file exists and is readable by the current user; re-scan. |
| An error naming a table and a session range | A row violated the destination schema (usually a foreign key). | Nothing is corrupted: re-run once the app has been updated, or report the table name from the message. |
| Imported sessions missing from the sidebar | The renderer was showing a cached list. | The import invalidates those queries; re-scan, then switch tabs. Sessions are also visible after a reload. |
| The picker says the scan reached its limit | Entry/depth/time bound was hit. | Scan again, or use a narrower location; nothing outside the bound was imported. |
| A Codex file reports "larger than 50 MB" | The rollout exceeds the per-file limit. | Split the file or import the neighbouring files; the rest of the selection still imports. |

## Developer notes

- `packages/desktop/src/main/session-import.ts` — system scan, previews, JSON
  and database import routines. `session-import.test.ts` covers nested database
  discovery, v2 SQLite preview/import and message/content mapping, JSON storage
  discovery, single session files, junk JSON, bounded scans, selective database
  import, part mapping, and idempotent reruns.
- `packages/desktop/src/main/ipc.ts` — the `import-sources-detect` and
  `import-sessions-run` channels and the destination path.
- `packages/app/src/components/settings-sessions.tsx`,
  `packages/app/src/components/import-sessions-dialog.tsx` and
  `packages/app/src/components/onboarding-wizard.tsx` — the three surfaces.
- `packages/app/src/components/import-sessions-domain.ts` — pure grouping,
  filtering and selection helpers with unit tests.
- `bun test src/main/session-import.test.ts` and `bun typecheck` from
  `packages/desktop`; the importer tests use Bun 1.4.4 for `node:sqlite`.
