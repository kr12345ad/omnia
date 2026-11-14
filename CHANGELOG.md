# Changelog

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
