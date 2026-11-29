# Production phone pairing relay

Omnia Mobile normally pairs over the LAN: the desktop runs a signaling server
and the QR carries `omnia://pair?v=1&url=...&token=...`. That cannot work when
the phone is on cellular or another network.

The relay is a small, public, in-memory signaling exchange on the Omnia control
plane. It carries only the two WebRTC session descriptions. Application traffic
still goes directly between the phone and the desktop over the DTLS-encrypted
data channel, so the relay never sees sessions, files, prompts, or credentials.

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
  "url": "https://omnia.openfoodpantry.org/pair/b7Q1k...",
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

## Deployment

1. Deploy the updated `packages/omnia/src/server` (the same process that serves
   `https://omnia.openfoodpantry.org`). The relay is part of
   `startOmniaServer`; no separate service or database is needed.
2. Set `OMNIA_PAIR_PUBLIC_URL=https://omnia.openfoodpantry.org` if the reverse
   proxy does not forward `Host` / `X-Forwarded-Proto`. Without it the server
   falls back to those headers, then to the request Host.
3. No Cloudflare Access bypass is needed: the 401 currently returned by
   `https://omnia.openfoodpantry.org/pair/...` is the Omnia server's own bearer
   gate, and the updated server serves `/pair/:id` before that gate. Cloudflare
   must continue to proxy `/pair/*` and `/v1/pair*` to the same origin.
4. Rebuild the desktop app. It reads `OMNIA_PAIR_RELAY_URL`, defaults to
   `https://omnia.openfoodpantry.org`, and falls back to the existing LAN QR
   whenever the relay is missing, rejecting, or unreachable. A plaintext relay
   URL is accepted only for loopback development.
5. Rebuild Omnia Mobile. It accepts both `https://<relay>/pair/<id>` and
   `omnia://pair/remote?id=<id>`.

Because the store is in memory, all requests for one pairing must reach the
same process. A multi-instance deployment needs sticky routing by pairing id (or
a shared store); this implementation assumes the single Omnia server process
that already serves the control plane.

Until step 1 is deployed, the desktop relay probe receives the existing 401 and
falls back to the LAN payload, so LAN pairing keeps working.
