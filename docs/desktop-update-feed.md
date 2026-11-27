# Desktop update feed: migrate beta from generic to GitHub provider

Status: **proposal only — no code changed.** The snippet below is for the
owner to apply to `packages/desktop/electron-builder.config.ts`.

## Current state (verified read-only)

- `testUpdateFeed()` in `packages/desktop/electron-builder.config.ts`
  builds a `{ provider: "generic", url, channel: "latest" }` feed from the
  `OMNIA_UPDATE_URL` environment variable. It throws at packaging time when
  the variable is missing or is not a bare absolute HTTPS URL, so every beta
  build depends on a privately hosted update server.
- Only the `beta` channel uses it (`getConfig()` beta branch). `dev` ships
  no publish configuration, and portable builds (`OMNIA_NO_PUBLISH=1`) ship
  none on any channel.
- The `prod` channel already uses the zero-hosting github provider:
  `{ provider: "github", owner: "anomalyco", repo: "opencode", channel: "latest" }`.
- The in-app side needs no changes: `packages/desktop/src/main/updater.ts`
  drives `electron-updater`'s `autoUpdater` (manual download, 10-minute poll
  in `index.ts`), which speaks both providers transparently.
- `.github/workflows/desktop-release.yml` already publishes versioned GitHub
  Releases and uploads the updater metadata (`dist/latest*.yml` plus
  blockmap files) as release assets. The feed files a github provider needs
  therefore already exist on every release.

## Proposal

Point beta at the fork's own GitHub Releases with the github provider and
delete the generic feed. In the beta branch of `getConfig()`, replace:

```ts
...(portable
  ? {}
  : { publish: testUpdateFeed() }),
```

with:

```ts
// Beta updates from this fork's own GitHub Releases. Fill in the owner and
// repo that actually publishes the desktop releases, then delete
// testUpdateFeed() and retire OMNIA_UPDATE_URL.
...(portable
  ? {}
  : { publish: { provider: "github", owner: "YOUR_GITHUB_OWNER", repo: "YOUR_GITHUB_REPO", channel: "latest" } }),
```

Then:

1. Delete `testUpdateFeed()` and any CI that sets `OMNIA_UPDATE_URL`.
2. If this fork ships its own `prod` releases, update the prod
   `owner`/`repo` too — it still names the upstream
   (`anomalyco`/`opencode`) and would otherwise update fork installs from
   upstream releases.
3. Package beta without `OMNIA_UPDATE_URL` and confirm the emitted
   `dist/latest*.yml` points at the fork's Releases.
4. Publish a prerelease and verify one beta install downloads and installs
   it (Windows keeps enforcing `verifyUpdateCodeSignature`, unchanged).

## Why this is safe to defer

The generic `OMNIA_UPDATE_URL` host keeps working until the owner applies
this. Nothing in `packages/pages`, the Pages workflow, or the connector
catalog depends on the updater, and the updater does not depend on static
hosting — the two tracks merge only in that both remove privately hosted
infrastructure from the open-source build.
