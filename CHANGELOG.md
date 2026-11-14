# Changelog

## v26.11.0 — Ops: verified work, attention, and control

### Attention and search

- Permission and question requests now raise a sound, an OS notification, and a
  persistent toast in the new shell, and they stay in a **Needs you** inbox
  until the server reports that they were answered or rejected.
- The titlebar **Needs you** badge opens the inbox; `Mod+Shift+U` reaches the
  next item. The inbox filters permissions, questions, errors, and finished
  turns, and supports inline allow-once, allow-for-session, and deny. The inbox
  opens from the titlebar without a directory-scoped SDK so it no longer crashes
  when no session route is active.
- Sidebar sessions can be pinned, marked unread, and marked read; pinned
  sessions get their own group.
- `Mod+Alt+G` opens **Find Anything**, which searches prompts, replies, tool
  calls, commands, file paths, URLs, apps/windows, and errors and jumps to the
  matching user turn.
- Sidebar search now matches loaded transcript text, not only titles.

### Verified receipts

- Every completed turn can show a **Run Receipt**: intent, files changed,
  commands, action classes, permission decisions, models, tokens/cost, duration,
  and verification status. Copy JSON and undo are one click away.
- Added a server-side receipt aggregator with JSON/NDJSON export, plus a
  post-action verification store that only reports `verified` when a real
  read-back exists; missing evidence is shown as `unverified`.
- Added a per-session **Data Ledger** view showing provider, model, local/cloud
  route, request count, byte counts when reported, and redactions.

### Permissions and steering

- Added scoped **permission leases** with TTL, uses remaining, one-shot mode,
  computer/app targeting, server-side expiry, revocation, and journaling.
  `SECRETS` is denied by default.
- Added an append-only local journal for gate decisions and a typed ops client.
- The composer now distinguishes **Enter** (queue/send), **Mod+Enter** (steer
  now), and **Alt+Enter** (interrupt and branch). Added **Branch from here**.
- Fixed the follow-up behavior setting so Steer and Queue are both real.

### Local, mobile, and unattended

- Added **local-only mode**: non-local providers are blocked before admission,
  model pickers filter to provably local providers, and the composer shows the
  active state.
- Added per-session and default **budget guards**: a warning at 80% and a
  pre-send block at 100%, with no billing changes.
- Added signed, expiring, single-use **phone approval links** and a responsive
  approval page. A decision is returned to the desktop and applied to the
  permission/question request.
- Added durable **watch tasks** for files, URLs, and intervals, and a runs page
  with next-run time, run-now, transcript links, pause/resume/edit/delete.
- Added **Workspace Recipes** with a launch confirmation that shows the model,
  agent, permission diff, layout, and pinned context before anything widens.
- Recipes can be loaded into an open session from **Settings → Recipes** with
  **Use in session?**. The recipe becomes part of that session's system prompt
  on the next message and stays until it is removed.
- After a session reaches 12 user prompts, Omnia can save a recipe from how the
  session actually worked (agent, model, permissions, superskills, layout, and
  the files the session changed). It is stored locally, marked **Auto**, and can
  be edited, deleted, or applied like any other recipe. The Recipes tab uses the
  new fork-and-knife icon.

### Desktop, Wayland, and recovery

- Added **Desktop 2** controls for listing, creating, switching, and moving
  windows between virtual desktops. X11 uses wmctrl/xdotool; KDE Wayland uses
  KWin scripting. GNOME Wayland has no supported virtual-desktop API and the UI
  says so instead of pretending.
- Added a truthful **Wayland capability report** (capture, pointer, keyboard,
  window focus/enumeration, virtual desktops, accessibility) and portal-based
  screenshot capture. Wayland input uses the RemoteDesktop portal, ydotool, or
  wtype, and never silently falls back to X11 injection.
- Added **Point & Ask** (`Alt+Shift+P` or the palette): click any point on
  screen, review the screenshot and accessible metadata, ask a question, and
  insert the result into the prompt. Capture never clicks the app underneath.
- Added failed-turn recovery: Retry, switch model and retry, copy details, and
  open logs. Retry preserves the draft and reverts to the failed prompt.
- Added a system-wide session import scanner. It finds OpenCode SQLite
  databases, OpenCode JSON storage trees, stray `session.json` files, Codex
  rollouts, Claude transcripts, and ChatGPT exports under the user's data,
  config, and common document folders.
- The Sessions settings page now opens a **session picker** after scanning:
  every discovered session is listed by source with a checkbox, search, and
  select-all controls. Only checked sessions are imported; the rest are
  discarded from the import. OpenCode v1/v2 SQLite and JSON formats are parsed
  read-only and idempotently.
- OpenCode JSON coverage includes both legacy project-local
  `storage/session/info` trees and the migrated
  `session/<projectID>/<sessionID>.json` + `message`/`part` layout. Session and
  message timestamps are preserved.
- OpenCode 2.3.0 SQLite databases are now read from `session_v2` and
  `session_message`, mapped into Omnia sessions, messages, and parts, and shown
  as **OpenCode v2 database** in the picker. Legacy `session`/`message`
  databases still import through the v1 path.
- After a successful import, Omnia opens the first imported session, reloads
  the renderer, and refreshes the project/session lists so the import appears in
  the sidebar. The sidebar follows the active session's directory and includes
  sessions by directory even when the source retained a different project id,
  so imported sessions are visible without rewriting their history. The picker
  uses fit-content sizing with consistent padding and a scrollable list.
- Codex titles skip environment/model context blocks; existing sessions with an
  old meta title are repaired on re-import.

### Personal recipes

- Workspace recipes now learn a deterministic working-style profile from real
  session evidence: concise/contextual prompts, direct or exploratory
  communication, approval and verification habits, test/terminal/local
  preferences, project conventions, and the files and session the recipe came
  from. No model-written summary is stored.
- Recipe cards show a project monogram, attachment line, persona headline,
  trait/habit/convention chips, and a **Personal note** editor. Cards and
  confirmation dialogs use roomier section spacing.
- Recipes are created by Omnia automatically after six user prompts. Manual
  "Create from current session" was removed; the user only edits recipes.
- After the deterministic recipe is saved, a compact evidence summary is sent
  to the session's model in a temporary background session. The model refines
  the persona, habits, conventions, and optional notes; the deterministic
  profile remains if refinement is unavailable or fails. The learned profile is
  included in the system prompt when a recipe is used in a session. The
  refinement/persona session is internal: it never appears in the sidebar,
  Home, search, or any session list, and an existing tab for it is closed.
- Attachment files are applied to launched drafts and listed in the
  confirmation dialog even when the legacy pinned-context list is empty.
- The active recipe now sits in the composer footer, where the next message is
  written. Click it to manage recipes, or use its × to turn the recipe off for
  the current session. When no recipe is active, a **Recipe** control opens the
  Recipes page without leaving the session.
- A session can use up to **two** recipes at once. Each active recipe has its
  own composer chip and off switch; the Recipes page shows the active count and
  refuses a third until one is removed. Once one recipe is active, the composer
  offers a compact **+** instead of a second “Recipe” label.
- **Use in session** no longer disappears when the session lives in a
  subdirectory or its directory has not resolved yet. The action is available
  for every open session and the confirmation still shows the recipe’s project.

### Settings and shell polish

- Fixed a release-blocking renderer crash that blanked **Settings → General**
  and **Settings → Recipes** when Settings was opened from the titlebar or
  sidebar. Recipe settings now use shell-level providers and optional
  session-local context instead of requiring a session route.
- Switching Settings tabs now resets the shared scroll container, so short tabs
  no longer open with their header above the viewport.
- Permission leases, watch tasks, and Desktop 2 controls use a stacked row
  layout instead of squeezing their descriptions into one-word columns.
- The timeline receipt now stacks below the assistant message instead of
  sharing its row, so opening the context/review panel no longer crushes the
  reply into a narrow column.
- Provider connection and computer pairing dialogs layer over Settings instead
  of replacing it, and the pairing code hint no longer repeats the header
  instructions.
- MCP Marketplace now uses one search bar with a padded **Filters** button at
  the end. Runtime, sort, and category filters live in a popover instead of
  stacking below the search field.
- Removed the hairline under the titlebar and tightened the shell's top edge.
- The titlebar **Needs you** control now uses the Phosphor info glyph. The
  session budget pill uses **currency-circle-dollar** and the effort selector
  uses **brain**, both from Phosphor.
- The sidebar session list and Receipts dialog now scroll with a visible
  scrollbar; dialog bodies no longer clip their overflow.
- The session budget dialog got a quiet instrument-panel pass guided by
  **unslop** (Damir Sokolovsky): neutral surfaces, no accent glows or gradients,
  8px preset controls, one accent, and the 80% ledger tick as the signature
  detail.
- Pressing **New session** in the sidebar keeps the current session's project.
  The draft footer and list no longer jump to the first open project, so a new
  session is created and listed where the user started it.
- New sessions take their title from the first prompt immediately, even when no
  title model is configured, instead of staying as **New session** entries.
- Stripe checkout returns to a public confirmation page naming the activated
  plan instead of the server's `Unauthorized` JSON.
- Run receipts now appear only in the titlebar Receipts dialog; the inline
  receipt card in the conversation timeline was removed.
- Removed the composer intent hint text. Enter/Mod+Enter/Alt+Enter still work.
- AI-refined recipes show an **AI-tuned** badge with the model that refined the
  working style.
- **Switch model and retry** now retries explicitly with the model selected in
  the picker instead of relying on a before/after comparison.
- The Receipts dialog de-duplicates retried prompts and hides empty retry
  turns, so one intent produces one receipt.
- Replaced the receipt and fork-and-knife glyphs with the Phosphor Icons
  **receipt** and **fork-knife** outlines. No other icons changed.
- Pinned the account switcher to the far right of the titlebar. Needs You,
  update controls, and session receipt/budget actions can no longer push it
  left or into the tab strip.
- Redesigned the session budget dialog and the default-budget row in
  Settings → General: spend/limit/remaining summary, 80% threshold marker,
  warning and blocked states, preset chips, aligned custom-limit form, reset,
  keyboard support, and narrow-width layouts.

### Version

- Client version: **26.11.0**

## v26.10.4 — UI cleanup and computer-use clarity

### Computer use

- Removed the misleading **“Legacy accessibility engine”** fallback. The page
  now reports the **CUA driver** as the one native-control engine, with an
  explicit Active/Unavailable status pill.
- Renamed the engine wording from “Cua accessibility engine” to **CUA driver**
  throughout the settings UI and runtime error messages.
- Rebuilt the Computer use page on the shared settings-v2 section, list, and row
  primitives so it matches Models, General, and the rest of the app.
- Split native control from optional local vision models instead of presenting
  local weights as the primary computer-use path.
- Added a Refresh action, a loading state, clearer runtime/provider copy, and a
  proper empty state for local models.
- Replaced ad-hoc bordered cards and 11px helper text with the standard layer
  surfaces and 13px description scale.

### Computers

- Aligned the Computers settings page with the same card, spacing, and
  typography language as Computer use.
- Improved the pairing, selected-computer, and credentials surfaces so they read
  as one settings surface instead of a stack of unrelated boxes.

### Storage and import

- Fixed existing-install migration failing on the content-addressed `blob`
  table. Blob rows are preserved and filtered through `blob_ref` session scope,
  so an existing Omnia or OpenCode database can launch without a manual reset.
- Updated the session importer to copy blobs referenced by imported
  `blob_ref` rows before their foreign key is checked, preserving images and
  file attachments from OpenCode databases.
- Aligned the Computers and Computer use settings pages with the shared
  settings-v2 surfaces and typography.

### Version

- Client version: **26.10.4**
