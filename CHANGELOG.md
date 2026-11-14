# Changelog

## Unreleased — QoL: attention and retrieval

### Attention

- Permission and question requests now raise a sound, an OS notification, and a
  persistent toast in the new shell, and they stay in a **Needs you** list until
  the server reports that they were answered or rejected.
- Added a titlebar **Needs you** badge with a direct jump to the blocked session
  and `Mod+Shift+U` to reach the next item.
- The sidebar session menu can **Pin**, **Mark unread**, and **Mark read**;
  pinned sessions get their own group above Today.
- Fixed the follow-up behavior setting. **Steer** and **Queue** are both real
  choices again, so queued messages can use the existing queue dock.
- Archiving on a server that does not support it now reports why instead of
  silently doing nothing.

### Retrieval

- **Jump to message** (`Mod+Alt+G`) searches user turns and their assistant
  replies and scrolls to the matching turn.
- The session sidebar search now matches loaded transcript text, not only the
  generated title.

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
