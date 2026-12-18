# API.md — the licensing contract

Three endpoints. The desktop app calls them; nothing else does. Base URL is the
site root (`https://temo.example.com`).

The API is intentionally small: a client that is offline for a month must still
sell, so the contract is built around *what the client already holds*, not around
a session or a token that expires.

---

## The offline rule

**The till keeps selling with no internet, and a failed heartbeat never locks
it.** The client stores the last signed payload and honours its `expires_at`
locally, so a shop whose connection dies on Friday still trades on Monday. A lock
may only follow a *server answer*, never a missing one: an unreachable host, a
timeout, a 500, a 429 or a payload whose signature does not verify are all
reasons to keep selling and retry later. The only thing that stops a sale is a
payload the client has verified with the published Ed25519 key and whose
`status` is `suspended` or `revoked`. That is the whole rule, and
`client/licence-client.js` implements it in one function (`decide`).

---

## The clock rule

**A clock that goes backwards is a broken clock, not a thief, and it never stops
a sale.**

The client keeps a monotonic high-water mark: the greatest time it has ever
observed, stored in its own local database and never allowed to decrease. Every
decision that depends on "now" uses the later of the current clock and that mark.

- A clock **more than ten minutes behind** the mark is treated as tampering. The
  trial clock freezes at the mark — so winding the system clock back cannot buy
  another day — the event is recorded locally, and **the till keeps selling**.
- A clock **within ten minutes** of the mark is ordinary drift (NTP correction,
  a DST change) and is not an event. It still cannot extend the trial, because
  the effective time is the mark either way.
- A clock **ahead** of the mark raises the mark and clears any freeze.

The reasoning is a support-cost decision as much as a security one: a dead CMOS
battery, a user fixing the time by hand, and a Windows update that lands the
clock two hours off are all failures, and all of them happen to paying
merchants. A product that locks the shop when the battery dies loses a customer
to protect a licence that was never at risk — the server's signed payload
already carries `expires_at`, and a suspended licence is already an answer.

So the clock mark can only ever do one thing: **refuse to extend a trial**. It
has no power to refuse a sale, and no code path asks it to.

---

## The envelope

Every successful response is a signed envelope, not a plain object:

```json
{
  "alg": "Ed25519",
  "kid": "cb82ac2aafb6cf5f",
  "payload": "eyJhY2NvdW50X2lkIjoxLCJhZGRvbnMiOltdLC…",
  "sig": "5n0m8Q…"
}
```

- `payload` is base64url of the JSON body below.
- `sig` is the Ed25519 signature over the **exact bytes** of `payload` (the
  base64url string as transmitted), so the client verifies what it received and
  never a re-serialisation.
- `kid` identifies the key, for rotation.
- Response headers: `X-Temo-Answer: signed`, `X-Temo-Kid`, `X-Temo-Server-Time`,
  `Cache-Control: no-store`.

The live host (`https://inseka.net`) signs with `cb82ac2aafb6cf5f`, generated on
that host in phase 17; its private half never left the server. That key is the
only entry in the desktop's packaged `production` set — the earlier local key
was a development key and was removed rather than kept, because trusting it in a
shipping build would trust a key whose private half sat on a development
machine. Rotation adds a second entry as `previous`; until then one key is the
correct number.

Decoded payload:

```json
{
  "v": 1,
  "kind": "licence.answer",
  "issued_at": "2026-12-11T12:02:38.287Z",
  "server_time": "2026-12-11T12:02:38.287Z",
  "status": "active",
  "licence_id": 12,
  "branch_id": 3,
  "branch_name": "الفرع الرئيسي",
  "account_id": 1,
  "shop_name": "كافيه النخلة",
  "plan": "annual",
  "expires_at": "2027-12-11T12:02:30.000Z",
  "update_entitlement_until": "2028-01-10T12:02:30.000Z",
  "device_fingerprint": "fp-…",
  "addons": [{ "kind": "mobile_seat", "seats": 1, "expires_at": "2027-06-01T00:00:00.000Z" }],
  "grace_days": 30,
  "nonce": "esJr02hZLF-b"
}
```

`status` is one of `active`, `expired`, `suspended`, `revoked`. `expires_at` is
`null` only for a lifetime licence. `update_entitlement_until` is the last date
the client may install a new version; it is independent of the right to sell.

`trial_ends_at` is present only on a payload that belongs to a trial. It is
`null` otherwise. It is **not** a second expiry rule: the client compares it
with the same effective clock and the same code path it uses for `expires_at`,
and a passed `trial_ends_at` stops the app exactly the way an expired licence
does — reason `trial_expired`.

## The trust anchor

The client verifies with a public key that ships inside the application, in
`config/licence-keys.json`. It never uses a key supplied in a response, and it
never fetches one. A client that trusts a key the answer supplied can be signed
by anyone, which turns the signature into decoration.

A key is selected by `kid` from that packaged set:

- An envelope with no `kid`, or with a `kid` not in the set, is **rejected
  before the signature is examined** — even if the signature is valid under some
  other key. "Valid under a key we do not trust" is the definition of invalid.
- A `kid` that does not match the fingerprint of the key filed under it is a
  load-time error, not a silent mismatch: `kid` is the SHA-256 of the key's
  SPKI/DER encoding, first 16 hex characters, on both sides.
- Rejection never stops a sale. An unverifiable answer is the same as no answer:
  sell, and retry.

Two key sets exist in the file: `production` and `test`. **A shipping build
loads `production` only.** The test key's private half lives in the desktop
repository as a fixture; the production private half exists only in this
server's environment and must never appear in the desktop repository, package,
fixture or test output.

### Rotation

The client trusts a *set* of `kid`s, not one key. That is what makes rotation
possible without a flag day, and it fixes the order of operations:

1. **Generate** the new keypair. Keep the old private key.
2. **Ship the new public key to clients first** — add it to `production` in
   `config/licence-keys.json` while the server is still signing with the old
   key. Clients now accept both, and nothing breaks, because nothing changed
   that they verify.
3. **Wait** until the installed base is on a build that carries both keys.
   `GET /api/releases/latest` and the `X-Temo-Kid` response header tell you
   which `kid` each client is seeing.
4. **Switch the server** to sign with the new private key. The new `kid` starts
   appearing in `X-Temo-Kid`. Clients from step 2 accept it; clients older than
   step 2 reject it and fall back to their last verified payload — which keeps
   them selling, because a rejected signature is not a stop.
5. **Drop the old key** from `config/licence-keys.json` once no client reports
   the old `kid`. Not before: an old client that has not been updated keeps
   working from its cached payload until its licence expires, but it can no
   longer take a fresh answer.

The rule in one line: **the server signs with exactly one current `kid`, and the
client accepts a set — so the set grows before the signing key moves, and
shrinks only after the old `kid` has stopped appearing.**

`npm run keys:manifest` prints the `production` block to paste into the desktop
app. It reads `config/licence-public.pem` and, if present,
`config/licence-public.previous.pem`. It writes nothing into the desktop
repository: a human copies the block, so the trust anchor is never pulled over
the network by the thing that depends on it.

## POST /api/licence/activate

```json
{ "key": "TMO-1VTQ-W4TA-RH4Z-AYD0-4CDJ", "device_fingerprint": "sha256-of-machine", "app_version": "1.4.2" }
```

- `200` — signed envelope, and the key is now bound to that fingerprint.
- **Idempotent**: the same key with the same fingerprint returns `200` again and
  does not move `activated_at`.
- `409 DEVICE_CONFLICT` — the key is bound to a different machine. This is an
  operator action, never a silent re-key: the old machine may still be selling on
  that key, and re-keying it without a human would let one licence run two tills.
  The response carries `action: "operator_required"` and no payload.
- `404 LICENCE_NOT_FOUND`, `400 MISSING_FIELDS`, `429 RATE_LIMITED`.

## POST /api/licence/heartbeat

Same body, same response. It refreshes `issued_at` and re-states the status. A
suspended licence returns **`200` with a signed payload whose `status` is
`suspended`** — that is the revocation path, and it is deliberately an answer
rather than an error, so the client can tell "the server said stop" from "the
server was not reachable".

A heartbeat with a mismatched fingerprint returns `409 DEVICE_CONFLICT`. A
heartbeat for a licence that is not bound to any device yet (never activated,
or rekeyed) returns `409 DEVICE_NOT_BOUND` with `action: "activate"` and no
payload: heartbeat never binds, and answering it would hand a signed payload
to anyone holding a leaked unactivated key. Activate first, then heartbeat.

## POST /api/licence/start-trial

```json
{ "device_fingerprint": "sha256-of-machine", "app_version": "1.4.2" }
```

Starts a **seven-day** trial and returns the same signed envelope as
`/activate`, with `status: "active"` and `trial_ends_at` set. There is no key
and no account: the server creates a provisional account and licence for the
device, so a merchant can sell on the first afternoon instead of waiting for an
operator to issue a key.

- One trial **per account**, not per branch and not per reinstall. The first
  fingerprint seen is recorded; a second start from that fingerprint returns the
  same trial.
- `200` with header `X-Temo-Trial-Reused: 0` — a new trial was created.
- `200` with header `X-Temo-Trial-Reused: 1` — the existing trial was returned
  unchanged. This is idempotent by design: reinstalling the app must not buy
  another seven days.
- A second trial from a *different* fingerprint on the same account also returns
  the original trial — the clock does not restart, and the answer says so.
- `400 MISSING_FIELDS` when no usable fingerprint was sent. Without one there is
  nothing to tie the trial to, and a trial that any machine can claim is not a
  trial.

Every trial start, and every conversion of a trial into a paid licence, writes
its own audit row.

## GET /api/licence/trial-status

`?fingerprint=…` or `?key=…`. Answers without a signature, because it decides
nothing: `{ "used": true, "active": true, "days_left": 6, "trial_ends_at": "…",
"converted_at": null }`.

It is context for a screen, not a verdict. The verdict is always the signed
envelope, and the client's own comparison of `trial_ends_at` against its
effective clock.

## GET /api/releases/latest?current=1.4.2

```json
{
  "version": "1.5.0",
  "released_at": "2026-12-01T09:00:00.000Z",
  "min_supported": "1.3.0",
  "forced": false,
  "url": "https://downloads.example.com/temo-1.5.0.exe",
  "sha256": "…64 hex…"
}
```

`forced` is true when the release is flagged forced **or** when `current` is
below `min_supported`. The endpoint is public and cached for five minutes; the
client enforces `update_entitlement_until` from its own signed payload, so a
client that is not entitled simply does not install.

## Errors

Errors are JSON, never an envelope, and always carry `kind: "error"`:

```json
{ "kind": "error", "code": "DEVICE_CONFLICT", "message_ar": "…", "retryable": false, "server_time": "…" }
```

| Status | Code | `retryable` | Client behaviour |
| --- | --- | --- | --- |
| 400 | `MISSING_FIELDS` | false | fix the call |
| 404 | `LICENCE_NOT_FOUND` | false | show "key not found", keep selling |
| 409 | `DEVICE_CONFLICT` | false | show support message, keep selling |
| 429 | `RATE_LIMITED` | true | back off `Retry-After`, keep selling |
| 500 | `INTERNAL` | true | retry later, keep selling |
| — | *(transport)* | — | retry later, keep selling |

`retryable` exists so a client can decide whether to back off quietly or to tell
the user something. It is never a lock signal.

## Rate limits

Per IP: 120 requests/minute. Per key: 30 requests/minute. Both are counted in
MariaDB (no Redis on the host), and both return `429` with `Retry-After`. A
normal client activates once and heartbeats every few hours, so the ceiling is
two orders of magnitude above real use.

## Verifying a payload in the desktop app

```js
const crypto = require('node:crypto');
const PUBLIC_KEY = fs.readFileSync('licence-public.pem');

function verify(envelope) {
  const ok = crypto.verify(
    null,
    Buffer.from(envelope.payload, 'utf8'),
    crypto.createPublicKey(PUBLIC_KEY),
    Buffer.from(envelope.sig, 'base64url')
  );
  return ok ? JSON.parse(Buffer.from(envelope.payload, 'base64url').toString('utf8')) : null;
}
```

## Versioning

`v` in the payload is the payload version, not the app version. A new required
field is `v: 2` and old clients ignore it. `kid` allows a key rotation window:
ship the new public key in an app release before rotating the private key.

## What this API deliberately does not do

No session tokens, no OAuth, no refresh tokens, no push. The key is the
credential and the signature is the proof. Nothing here requires the server to
remember a connection.

## Sync hub + encrypted backups (`/api/hub/*`)

Full contract: `HUB-API.md` (kept with the hub work). Summary:

- The server stores **opaque client-encrypted ciphertext only**
  (AES-256-GCM, single-shot with `enc`/`iv`/`tag`, or the self-describing
  chunked `TMOHUB1` blob) plus metadata. It never decrypts and holds no key;
  there is no escrow or support recovery for a lost client key.
- Auth is the licence key + **bound** device fingerprint (headers
  `X-Temo-Licence-Key` / `X-Temo-Device-Fingerprint`, or the same JSON fields
  as `/api/licence/*`), verified exactly as activate/heartbeat verify. The hub
  never binds a device: unbound is `409 DEVICE_NOT_BOUND`, another machine is
  `409 DEVICE_CONFLICT`, suspended/revoked/expired is `403`. **An active trial
  may use the hub** with a smaller quota. Account and branch always come from
  the licence row, never from the request.
- Endpoints: `POST /api/hub/backup` (raw ciphertext body or JSON
  `ciphertext_base64`; per-account quota across backups+sync, default 2 GiB,
  trial 200 MiB; max blob 200 MiB; retention newest 14 per branch, pruned on
  upload; idempotency-key retries return the existing backup),
  `GET /api/hub/backups`, `GET /api/hub/backup/:id/download`,
  `DELETE /api/hub/backup/:id` (own account only — another account's id is a
  `404`, identical to nonexistent), `POST /api/hub/sync/push` (encrypted
  envelopes, monotonic per-branch `seq`, idempotency keys, exact retries are
  duplicates), `GET /api/hub/sync/pull?since=<cursor>` (other branches of the
  same account; loop while `has_more`, persist `next_cursor`; answers also
  carry `compacted_through`/`history_gap`/`snapshot_required`),
  `POST /api/hub/sync/ack` (`{cursor}` — this branch applied everything up to
  `cursor`; monotonic, clamped to the account's max envelope id, replay-safe),
  `POST /api/hub/heartbeat` (branch health metadata only).
- Envelope lifecycle: an envelope is deleted only after **every other branch
  of the account has acked past it** and the retention grace
  (`HUB_SYNC_RETENTION_DAYS`, default 7) has passed; undelivered data for a
  branch that exists and has not acked is never deleted — it blocks cleanup
  and eventually quota, with the blocking branches named in the
  `QUOTA_EXCEEDED` answer (`blocking_branches`). Cleanup runs bounded passes
  on ack, on quota-pressured push, and in the cron tick, leaves a hash
  tombstone (`HUB_SYNC_TOMBSTONE_DAYS`, default 90) so a lost-response retry
  still answers an exact `duplicate:true, consumed:true`, and preserves the
  per-branch `seq` high-water. A branch whose cursor falls behind the
  compaction floor gets `history_gap:true` and must restore a snapshot —
  backups record the uploading branch's `sync_cursor` (header
  `X-Sync-Cursor`), which the restoring branch adopts before pulling newer
  envelopes. Consumed envelopes no longer count toward quota once cleaned.
- Hub answers are plain JSON with the same error shape as above, not signed
  envelopes: they decide nothing about selling, and **a hub error is never a
  lock signal** — the offline rule at the top of this file stands.

### Branch join codes (`POST /api/hub/join-code*`)

How a new branch device joins a shop. The HQ desktop generates a short
human-typed code, encrypts the join payload on the desktop under a
code-derived key, and registers it; the new device previews, then redeems
exactly once. The server stores only `HMAC-SHA256(APP_SECRET, code)` —
never the code — plus the opaque `payload_ciphertext`, which it clears on
consume/invalidate. Codes expire after 24 hours; issuing a new code
invalidates prior unused codes for the same account + `local_branch_id`.

- `POST /api/hub/join-code` — licence + bound-device auth, **HQ branch
  only** (`is_hq=1`, else `403 HQ_ONLY`). Body:
  `{code, local_branch_id, branch_name, shop_name, payload_ciphertext}`
  (+ auth headers/fields). `201 {kind:"hub.join_code", branchId,
  branchName, shopName, expiresAt, expires_in_s:86400, invalidated_count}`
  (snake_case aliases included). A code already issued by anyone is
  `409 JOIN_CODE_CONFLICT` — generate a fresh one.
- `POST /api/hub/join-code/preview` — unauthenticated, 10/IP/10min.
  Body `{code}` (case/hyphens normalised). `200 {kind:"hub.join_code.preview",
  branchId, branchName, shopName, expiresAt}` without consuming the code.
- `POST /api/hub/join-code/redeem` — unauthenticated, 10/IP/10min.
  Body `{code}`. Atomically consumes the code once:
  `200 {kind:"hub.join_code.redeemed", payload_ciphertext, branchId,
  branchName, shopName, expiresAt}`.
- Preview/redeem failures are uniform: unknown, malformed, expired, used
  and invalidated codes all answer `404 JOIN_CODE_INVALID` with the same
  message. Create/preview/redeem (and their failures) are audit-logged
  without the code or payload.


## Desktop password reset (`/api/password-reset/*`)

The desktop's local owner password never leaves the shop PC. These endpoints
prove the person at the till controls the shop owner's **verified** registered
email and return a short-lived signed token the desktop verifies offline
against its device licence/account binding before allowing a new local
password to be set.

Owner-email binding is verified-only: `accounts.owner_email` is a reset
destination only when `owner_email_verified_at` is set. A new/changed address
is pending in `owner_email_verifications` (initiated by the operator-owner in
the panel — the secure setup path for unregistered accounts; branch managers
and normal users have no route to it) until the emailed 6-digit code is
verified via `POST /api/owner-email/verify {email, code}` (identical 401 for
every failure, rate-limited) or entered by the operator in the panel. The old
verified address stays active until verification succeeds; success cancels
outstanding reset codes and notifies the old and new addresses. The desktop's
`mobile_link_email` is a separate local feature and is never consulted.

### `POST /api/password-reset/request`

Body: `{ "email": "...", "licence_key": "TMO-...", "device_fingerprint": "..." }`
(the shipped desktop sends the licence key/fingerprint when the device has a
licence binding; when present they must belong to the same account as the
verified email, checked before any code is created or mailed).

- `202 {kind:"password_reset_requested", expires_in:600, ...}` — identical
  whether the email is verified-registered, unknown, unverified, or paired
  with a mismatched licence/device (anti-enumeration). If matched, a 6-digit
  code is emailed (multipart plain+HTML, From Temo); it is stored only as
  HMAC-SHA256(APP_SECRET, email+code), valid 10 minutes, and a new request
  supersedes the previous code. Concurrent requests/resends claim the send
  atomically — one mail, never two racing codes.
- `503 {code:"EMAIL_NOT_CONFIGURED"}` when mail is off/unconfigured —
  identical for registered and unregistered emails, because it describes the
  server, not the account. No usable code is created; a matched request is
  parked as `pending` in the operator panel (`/op/password-resets`), where
  the operator can resend once mail works or mark it handled. The client
  must show this honestly and must not claim a code was sent.
- A send *failure* (SMTP configured but refusing/unreachable) still answers
  the identical `202`; the request is parked as `send_failed` in the operator
  panel for resend. A crash after SMTP accept leaves a stale `sending` row
  whose code cannot verify; cron recovery parks it as `send_failed`.
- `400 {code:"INVALID_EMAIL"}` for a malformed address; `429 RATE_LIMITED`
  with `retry_after` seconds + `Retry-After` header (per IP 10/hour, per
  email 5/hour, counted for unknown addresses too).

### `POST /api/password-reset/verify`

Body: `{ "email": "...", "code": "123456", "licence_key": "...", "device_fingerprint": "..." }`

- Binding is checked before the code is burned: a mismatched licence/device
  neither verifies nor consumes an attempt.
- `200 {kind:"password_reset_verified", reset_token, envelope, expires_at,
  expires_in:600}` — `envelope` is the usual Ed25519 signed envelope whose
  payload is `{kind:"password_reset", v:1, account_id, licence_id,
  email_hash, request_id, jti, issued_at, expires_at, server_time}`;
  `reset_token` is that envelope JSON, base64url. The desktop keeps the token
  in its main process only, single-use, capped at 10 minutes locally, and
  rejects a token whose account/licence is not this device's.
- `401 {code:"INVALID_CODE"}` — identical for unknown/unverified email,
  mismatched binding, no live code, expired code, exhausted attempts (5 wrong
  tries burn the code) and wrong code. `429 RATE_LIMITED` at per-IP 30/hour,
  per-email 15/hour.

Mail modes (`MAIL_MODE=off|sink|live`): `off` sends nothing and answers 503;
`sink` captures in-process for development/test only and is refused in
staging, production, and whenever `NODE_ENV` is unset or unrecognised
(fail-closed: a host that forgot `NODE_ENV` can never fake a "sent");
`live` is real SMTP (`SMTP_HOST/PORT/USER/PASS/FROM`, `SMTP_FROM_NAME`,
`SMTP_REPLY_TO`, optional `SMTP_SECURE`, `SMTP_TLS_SERVERNAME`,
`SMTP_TIMEOUT_MS` overall deadline, AUTH LOGIN or PLAIN as offered). TLS
certificate verification is mandatory with no off switch;
`SMTP_ALLOW_INSECURE` is rejected for non-loopback hosts outside explicit
development/test/staging. Unless `NODE_ENV` is exactly `production`, live
mail may only go to `MAIL_RECIPIENT_ALLOWLIST`. Secrets live in env only.
`npm run mail:check`
prints status/issue codes without secrets; `--verify` additionally runs a
no-send connect/EHLO/STARTTLS/AUTH/QUIT check (also a button in
`/op/password-resets`, operator-owner only).
