# Omnia

Omnia is a free, self-hosted AI coding assistant. The desktop app runs an
agent with shell, file, and computer-use tools against model providers you
configure, and a phone companion mirrors the same session. Your code stays
on your machine.

## Layout

- `packages/desktop` — Electron desktop app (UI in `packages/app`). It
  spawns the server as a bundled local sidecar, so there is nothing
  separate to deploy for personal use.
- `packages/mobile` — Capacitor Android companion. It pairs with the
  desktop over WebRTC; see `packages/mobile/README.md`.
- `packages/omnia` — the server (`omnia-server` CLI). Binds `127.0.0.1`
  by default; LAN mode binds the network interface instead.
- `packages/opencode`, `packages/core`, and neighbours — the shared
  agent runtime, tools, and providers.
- `docs/` — operations notes (runbook, pair relay, security).

## Run it

Desktop (dev):

```bash
bun install
bun run --cwd packages/desktop dev
```

Desktop build and package:

```bash
bun run --cwd packages/desktop build
bun run --cwd packages/desktop package
```

Mobile: follow `packages/mobile/README.md` (Vite + Capacitor build,
`bunx cap sync android`, Gradle `assembleDebug`), then pair from the
desktop titlebar via **Connect phone**.

Server standalone (optional — the desktop already bundles it):

```bash
bun ./packages/omnia/src/server/cli.ts --help
```

## Phone access from anywhere

There is no vendor-hosted relay. Both paths below are free and run on
infrastructure you control.

Recommended: tailnet (Tailscale or any mesh VPN). Join the desktop and
the phone to the same tailnet, then use the normal LAN pair flow:
desktop titlebar → **Connect phone**, scan the QR. The desktop binds
`0.0.0.0`, so its tailnet address is reachable. Note: the QR advertises
the desktop's Wi-Fi/Ethernet address first; if the phone is off-LAN,
paste the link into the phone setup screen with the host replaced by the
desktop's tailnet IP (same port and token). No code changes needed.

Advanced: self-hosted public relay. Expose your own `omnia-server` at a
public `https://<host>` (see `docs/pair-relay.md`), point the desktop at
it with `OMNIA_PAIR_RELAY_URL=https://<host>`, and pair via the
`https://<host>/pair/<code>?link=` QR. The relay origin must be HTTPS
(plaintext is accepted only for loopback); the server API stays behind
its bearer token and only the `/pair/:id` page is public. Pairing ids
are 128-bit random, expire in five minutes, and live in server memory.
The relay URL can be any user-run tunnel in front of your server —
Cloudflare Tunnel (cloudflared), Tailscale Serve/Funnel, ngrok, or plain
port-forward plus a reverse proxy. The pairing link is just an HTTPS
origin plus a code, so the app does not care what fronts it; TLS
terminates at the tunnel and the bearer token never leaves your server.
LAN or a tailnet remains the simpler default.

## Telemetry

Off by default. No crash reporting happens unless `VITE_SENTRY_DSN` is
set at build time; the `SENTRY_*` variables only upload sourcemaps when
configured. Download stats use `POSTHOG_KEY`, which exists only as a CI
secret in the `stats` workflow — local builds send nothing.

## Docs and contributing

- `CONTRIBUTING.md` for dev setup, `SECURITY.md` for reporting issues.
- `docs/` for runbooks and design notes.

Note: the `README.<lang>.md` files are older community translations of
the upstream OpenCode README and are stale. This file (English) is the
canonical Omnia README.

## License

MIT — see `LICENSE`. The single root license covers every package in
this monorepo.
