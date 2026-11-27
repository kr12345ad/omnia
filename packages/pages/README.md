# `packages/pages` — static site for the open-source build

Everything in this directory is plain HTML/JSON with **no build step**. It is
published to GitHub Pages by `.github/workflows/pages.yml` (artifact path:
`packages/pages`). The workflow needs no secrets: it uses the built-in
`GITHUB_TOKEN` with `pages: write` / `id-token: write` permissions.

## What lives here

| Path | Purpose |
| ---- | ------- |
| `oauth/callback.html` | Single-file vanilla-JS PKCE callback receiver. Relays provider `?code=&state=` to `omnia://oauth/callback?code=...&state=...`. No external requests, no storage, no validation (validation stays in-app). |
| `connectors/catalog.json` | Versioned connector catalog (`google`, `google-chat`). See `connectors/README.md` for the fetch-with-bundled-fallback contract. |

## What Pages can and cannot do

- CAN: host the OAuth callback relay and the connector catalog (public,
  cacheable, secret-free content).
- CANNOT: run the phone-pairing live relay. Pairing needs a live signaling
  server — the bundled loopback server, OpenTunnel, or a self-hosted relay
  (see `docs/pair-relay.md`). Static hosting has no server side, so pairing
  is deliberately out of scope for this directory.

## Operator setup

1. Enable Pages: repository Settings → Pages → deploy via GitHub Actions
   (the `pages.yml` workflow handles the rest), or deploy from the `main`
   branch. Optionally set a custom domain.
2. Note the published domain (`<pages-domain>`). It appears in two places:
   - the OAuth `redirect_uri`: `https://<pages-domain>/oauth/callback.html`,
   - the catalog URL: `https://<pages-domain>/connectors/catalog.json`.
3. Register the `redirect_uri` with each OAuth provider (Google steps are
   documented in comments at the top of `oauth/callback.html`). The client
   ID stays in the app's settings — never in this directory.
4. Point the app at the catalog URL, keeping the bundled fallback described
   in `connectors/README.md`.

## Desktop updater migration (proposal for the owner — no code changed)

Today the desktop updater is split across two feed mechanisms
(see `packages/desktop/electron-builder.config.ts`):

- `beta` channel → `testUpdateFeed()`: `electron-updater` **generic**
  provider pointed at a private host via the `OMNIA_UPDATE_URL` environment
  variable (required at packaging time, must be an absolute HTTPS URL).
- `prod` channel → `electron-updater` **github** provider against
  `owner: "anomalyco", repo: "opencode"` (GitHub Releases, zero hosting).

The generic feed exists only because beta had no public release feed.
`.github/workflows/desktop-release.yml` already publishes versioned GitHub
Releases **including the updater metadata** (`latest*.yml` + blockmap
files are uploaded as release assets), so beta can move to the same
zero-hosting github provider. The full rationale, current-state references,
and rollout notes live in `docs/desktop-update-feed.md`.

Proposed config (beta branch of `getConfig()`, replacing
`...(portable ? {} : { publish: testUpdateFeed() })`):

```ts
// Beta updates from the fork's own GitHub Releases. Fill in the owner and
// repo that actually publishes the desktop releases, then delete
// testUpdateFeed() and retire OMNIA_UPDATE_URL.
...(portable
  ? {}
  : { publish: { provider: "github", owner: "YOUR_GITHUB_OWNER", repo: "YOUR_GITHUB_REPO", channel: "latest" } }),
```

After applying: package beta without `OMNIA_UPDATE_URL`, confirm
`dist/latest*.yml` points at the fork's Releases, and check one beta
install updates from a published prerelease. Until then this directory,
the workflow, and the catalog work unchanged — the updater proposal is
independent of static hosting.
