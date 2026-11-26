# Phone pairing relay (self-hosted)

Omnia Mobile normally pairs over the LAN: the desktop runs a signaling server
and the QR carries `omnia://pair?v=1&url=...&token=...`. That cannot work when
the phone is on cellular or another network.

There is no vendor-hosted relay. If both devices can join the same tailnet,
use that instead (see "Phone access from anywhere" in the root README) — no
server needed. The relay below is for the advanced case: a small, public,
in-memory signaling exchange on your own Omnia server. It carries only the two
WebRTC session descriptions. Application traffic still goes directly between
the phone and the desktop over the DTLS-encrypted data channel, so the relay
never sees sessions, files, prompts, or credentials.

## Public API

All responses are JSON except the HTML page. Errors include
`{ "ok": false, "error": string, "code": string }`.

### Create an offer

`POST /v1/pair`

Request:

```json
{
  "offer": { "type": "offer", "sdp": "v=0\r\n..." },
  "name": "Office desktop"
}
```

`name` is optional and at most 80 characters.

Response `200`:

```json
{
  "ok": true,
  "id": "b7Q1k...22-character-base64url",
  "url": "https://<your-relay-host>/pair/b7Q1k...",
  "expiresAt": 1760000000000
}
```

The id is 128 random bits. The link expires after five minutes. At most 1,000
live sessions are held; a full relay answers `503 pair_relay_full`.

### Read the offer

`GET /v1/pair/:id`

Response `200`:

```json
{ "ok": true, "id": "...", "offer": { "type": "offer", "sdp": "..." }, "expiresAt": 1760000000000 }
```

Unknown id: `404 pair_not_found`. Expired id: `410 pair_expired`.

### Submit the answer

`POST /v1/pair/:id/answer`

Request:

```json
{ "answer": { "type": "answer", "sdp": "v=0\r\n..." } }
```

Response `200`: `{ "ok": true }`. A second answer is refused with
`409 pair_already_answered`; the first answer wins.

### Poll the answer

`GET /v1/pair/:id/answer`

Pending: `202` with `{ "ok": true, "pending": true, "expiresAt": ... }`.

Answered: `200` with `{ "ok": true, "answer": { "type": "answer", "sdp": "..." }, "expiresAt": ... }`.

Unknown/expired: `404`/`410` as above.

### Public page

`GET /pair/:id`

A static HTML page, public and unauthenticated. It explains the link, offers
`omnia://pair/remote?id=<id>` when the id is live, and shows the https link for
copying. It never includes the offer, a token, or account data. Unknown ids
answer `404`; expired ids answer `410`.

## Limits and handling

- SDP bodies are capped at 128 KiB; the whole request body at 288 KiB.
- Only `type: "offer"` is accepted on create and only `type: "answer"` on
  answer. The SDP must start with `v=0`.
- Per-address fixed windows: 12 creates/min, 30 answer posts/min, 360 reads/min.
  Behind a loopback Cloudflare tunnel the address comes from
  `CF-Connecting-IP`; elsewhere it is the socket address.
- SDP is never logged and never written to disk. The store is a `Map` with a
  five-minute TTL. Restarting the server drops every pending pairing, which is
  correct for a five-minute capability.
- CORS reflects any origin only for `/v1/pair...`. Those routes carry no
  cookies and the unguessable id is the credential. Every other route keeps the
  existing explicit-origin and bearer rules.

## Deployment (operator-run)

1. Run your own `packages/omnia/src/server` (`omnia-server`) reachable at a
   public `https://<host>`. The relay is part of `startOmniaServer`; no
   separate service or database is needed. Everything here is free; there is
   no vendor-hosted relay to pay for or depend on.
2. Set `OMNIA_PAIR_PUBLIC_URL=https://<host>` if the reverse proxy does not
   forward `Host` / `X-Forwarded-Proto`. Without it the server falls back to
   those headers, then to the request Host.
3. Terminate TLS at your proxy and serve only HTTPS. The desktop accepts a
   plaintext relay URL solely for loopback development.
4. The server requires a non-empty bearer token (`omnia-server init` writes
   it to a 0600 config file; `omnia-server token rotate` replaces it). The
   API stays behind that bearer gate; only `GET /pair/:id` is public, and it
   carries no offer, token, or account data — the unguessable pairing id is
   the only credential.
5. On each desktop, set `OMNIA_PAIR_RELAY_URL=https://<host>` (the built-in
   default still points at a legacy vendor host; do not rely on it). Set it
   to `off` to disable the relay and stay LAN-only. Rebuild the desktop app
   after changing it. The desktop falls back to the LAN QR whenever the
   relay is missing, rejecting, or unreachable.
6. The phone accepts both `https://<host>/pair/<id>?link=...` and
   `omnia://pair/remote?id=<id>&relay=https://<host>`.

A tunnel works as the public front: Cloudflare Tunnel, Tailscale
Serve/Funnel, ngrok, or port-forward plus a reverse proxy all present an
HTTPS origin the app accepts as-is. The server derives its public link
from `OMNIA_PAIR_PUBLIC_URL`, then `X-Forwarded-Proto`/`X-Forwarded-Host`,
then `Host`, so set the explicit URL only when your proxy does not
forward those headers. The tunnel carries pairing signaling only; the
bearer token stays on the server.

Because the store is in memory, all requests for one pairing must reach the
same process. A multi-instance deployment needs sticky routing by pairing id (or
a shared store); this implementation assumes a single Omnia server process.
