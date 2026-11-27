# Connector catalog (`connectors/catalog.json`)

Versioned, statically hosted connector catalog for the open-source build.
Served from GitHub Pages at:

```text
https://<pages-domain>/connectors/catalog.json
```

## Fetch contract (app side)

1. The app fetches this URL with a short timeout at startup or when the
   connector list is opened.
2. It validates the shape before use:
   - top-level `version` is a number,
   - `connectors` is an array,
   - every connector has string `id`, `name`, `description`, `icon` and
     string `docs`,
   - every `auth` has a `kind` of `"device"`, `"loopback"` or
     `"hosted-callback"`, a `scopes` string array, and a string `docs`.
3. **Bundled fallback:** the app ships a bundled copy of this file. On any
   failure (network error, timeout, invalid JSON, shape mismatch) the app
   uses the bundled copy with no user-visible error beyond offline behavior.
4. The fetched catalog replaces the bundled one only when its `version` is
   strictly greater than the bundled `version`. Unknown connector `id`
   values are ignored so old app builds never break on new entries.

## Auth kinds

- `hosted-callback` — browser OAuth round-trip returns through the static
  page at `/oauth/callback.html`, which forwards `code`/`state` to the app
  via the `omnia://oauth/callback` deep link. Example: `google`.
- `loopback` — the app listens on a loopback redirect URI directly
  (desktop). No static hosting involved.
- `device` — credentials are entered on-device and never leave it except
  toward the provider. Example: `google-chat` (service-account JSON +
  webhook audience, held by the bundled loopback server).

## Editing rules

- Bump `version` by 1 on every content change so deployed apps pick it up.
- `scopes` lists the OAuth scopes the app requests for that connector.
  For `google-chat` it is intentionally empty: authorization is the
  service-account grant made in the Google Cloud console, not an OAuth
  consent here.
- `icon` is a short identifier string (e.g. `google`), not a URL. The app
  maps it to a bundled asset so this file stays dependency-free.
- Never put secrets, tokens, client IDs, webhook URLs, or anything that
  looks like one in this file. It is public and cacheable.
- `docs` fields link to stable vendor documentation, not to this repo.
