# Temo web — report

**Repository:** `D:\temo-web` (new, separate from the desktop app; the ELOS
repository was not opened or modified).

**Stack:** Express 4 · MariaDB 11.4 / MySQL 8.4 · EJS · three runtime
dependencies, none of which compile.

**Verification:** `npm test` → **48/48 passing**. Three scripted sessions run
against the real app over HTTP. The landing page was rendered in Chrome at 1280px
and 390px with no horizontal overflow.

---

## Status against the acceptance criteria

| Item | Acceptance | Status |
| --- | --- | --- |
| S0 | live URL answers, health shows the database, cron row exists | **code and steps done; deployment needs the host login — see §2** |
| S1 | two branches in different states, no contradictory total | proven (test S1.5, session §5) |
| S2 | activate, heartbeat, conflict, network-vs-revocation | proven (tests S2.1–S2.10, session §4) |
| S3 | scripted operator session with the audit trail pasted | proven (session §5) |
| S4 | merchant session with two branches, cross-account 404 | proven (session §6, test S4.3) |
| S5 | live Arabic RTL page, lead in the panel, both policy pages | proven locally (screenshot §7); needs the host to be *live* |
| S6 | one line per excluded item | `NOT-BUILT.md` |

---

## 1. What exists

```
app.js                 Passenger startup file (listens; Passenger owns the socket)
cron.js                the five-minute job, one process, exits
src/app.js             the Express app (tests require this, not app.js)
src/schema.sql         14 tables, idempotent
src/domain.js          derived expiry, branch state, licence issue/extend
src/licence.js         activate / heartbeat / releases
src/routes/            public, api, operator, merchant
src/views/             28 EJS templates, Arabic RTL
client/licence-client.js   the reference client: verify + decide
test/                  48 tests, node:test, real MySQL
scripts/               keys, operator, preflight, seed, 3 sessions, screenshots
DEPLOY.md API.md SCHEMA.md NOT-BUILT.md docs/SYNC.md docs/MERCHANT-AUTH.md
```

---

## 2. The live URL

**There is no live URL yet, and I will not invent one.** Deploying needs the
Namecheap cPanel login, which I do not have. Everything that can be verified
without that login has been verified:

- the schema was applied to a real MySQL 8.4 server and exercised by the tests
  and the sessions (same DDL, same engine family, `utf8mb4_unicode_ci`);
- `npm ci --omit=dev` installs three pure-JavaScript packages and nothing
  compiles (asserted by test S6.4 and `npm run preflight`);
- `app.js` is the Passenger startup file and calls `listen()` on `process.env.PORT`;
- the cron entry point runs standalone and writes its row:

```
$ node cron.js
{"ok":true,"run_id":1,"ran_at":"2026-12-11T12:17:58.000Z","licences_expired":1,
 "addons_expired":0,"sessions_deleted":0,"codes_deleted":0,"rate_buckets_deleted":0,
 "ms":41,"source":"cron"}
```

- `/health` answers with a real query:

```
$ curl -s http://127.0.0.1:3100/health
{"ok":true,"version":"1.0.0","db":true,"time":"2026-12-11T12:18:00.854Z",
 "uptime_s":974,"query_ms":10,"node":"v22.23.4",
 "cron_last_run":"2026-12-11T12:17:58.000Z"}
```

- a clean checkout installs with production dependencies only and boots:

```
$ git archive HEAD | tar -x -C /tmp/temo-ci && cd /tmp/temo-ci
$ npm ci --omit=dev
added 88 packages in 4s
$ node app.js
[temo] listening on 3200 · env=development · node=v22.23.4 · v1.0.0
$ curl -s http://127.0.0.1:3200/health
{"ok":true,"version":"1.0.0","db":true,"time":"2026-12-11T12:21:19.697Z",…}
$ node cron.js
{"ok":true,"run_id":2,"ran_at":"2026-12-11T12:21:40.000Z",…,"source":"cron"}
$ curl -s -X POST -H 'content-type: application/json' \
    -d '{"key":"TMO-FKG1-ZVA9-VADT-M9C7-D9C5","device_fingerprint":"ci-fp"}' \
    http://127.0.0.1:3200/api/licence/activate
{"alg":"Ed25519","kid":"9b801da6286e3da5","payload":"eyJhY2NvdW50X2lkIjoxLCJhZGRvbnMiOltdLCJicmFuY2hfaWQiOjEs…
```

What remains is fourteen steps in `DEPLOY.md`: create the app in cPanel, create
the database, upload, `npm ci --omit=dev`, set the environment variables, generate
the keys, `npm run migrate`, create the operator, touch `tmp/restart.txt`, add the
five-minute cron, and run the post-deploy checklist. Two ways to finish:

1. give me the cPanel login and I will run it and paste the live URL and the
   `/health` output; or
2. run `DEPLOY.md` yourself and send me the `/health` body and a screenshot of
   the cron row — I will verify them against this build.

The one thing that must be checked on the host and cannot be checked here is the
**exact node binary path** for cron
(`/home/cpuser/nodevenv/temo-web/24/bin/node`). It is written into `DEPLOY.md` as
"copy it from the panel", because guessing it is how cron silently fails.

---

## 3. S0 — the stack, proven before features

`/health` returns `ok`, `version`, and `db: true` **after one real query**; when
the query fails it returns `503` with `db: false` (test S0.2 proves that path by
breaking the query). Operator passwords are scrypt:

```
$ node scripts/create-operator.js --user owner --pass 'TemoLocal!2026'
created operator owner (#1)
hash prefix: scrypt$16384$8$1$QbZ…
```

Format `scrypt$N$r$p$salt$hash`, 16-byte salt, 64-byte key, `timingSafeEqual`
compare. Test S0.3 asserts the stored value contains no plaintext, that two hashes
of the same password differ, and that a wrong password fails.

---

## 4. S1 — the data model

Full column list in `SCHEMA.md`. The two rules that shaped it:

- **`licences.branch_id` is UNIQUE.** A licence belongs to exactly one branch;
  the database refuses a second one (test S1.4).
- **`accounts` has no `expires_at`.** The account's expiry is derived from its
  branches in one SQL rollup used by every screen, and `assertConsistent()`
  proves that every branch lands in exactly one bucket and that the buckets sum to
  the branch count.

Acceptance test S1.5 (two branches, one expired):

```
branches        2
paid_branches   1
lapsed_branches 1
derived_status  active
derived expiry  = the active branch's date (not an average, not the expired one)
branch states   ['active', 'expired']
```

The same picture in the operator session (§5, step 7) and the merchant session
(§6, step 3).

`store_id` is reserved on `accounts`, `branches`, `licences`, `addons`,
`payments`, `audit`, `leads` — every table that could ever hold shop data.

---

## 5. S2 — the licensing API

Contract in `API.md`. Three endpoints, signed with Ed25519 from `node:crypto`.

**The offline rule, as written in `API.md`:** the client keeps the last signed
payload and honours its `expires_at` locally, so a shop whose connection dies on
Friday still trades on Monday; a lock may only follow a server answer, never a
missing one — an unreachable host, a timeout, a 500, a 429 or an unverifiable
signature all mean "keep selling and retry later". Only a payload the client has
verified with the published key and whose `status` is `suspended` or `revoked`
stops a sale.

`client/licence-client.js` implements exactly that in one function:

```js
function decide({ answer, publicKeyPem, now }) {
  if (!answer || answer.kind === 'transport') return { sell: true, reason: 'no_answer' };
  if (answer.kind === 'error')                 return { sell: true, reason: 'server_error' };
  const payload = verifyEnvelope(answer.envelope, publicKeyPem);
  if (!payload)                                return { sell: true, reason: 'unverified_answer' };
  if (['suspended','revoked'].includes(payload.status))
                                               return { sell: false, reason: 'server_revoked' };
  if (payload.expires_at && new Date(payload.expires_at) <= now)
                                               return { sell: false, reason: 'licence_expired' };
  return { sell: true, reason: 'active', payload };
}
```

### Session 1 — licensing (`npm run session:api`)

```
Temo — licensing API session
server  http://127.0.0.1:55412
licence #6  key TMO-VEY8-A7HH-S735-JWFW-8NN6

── 1. activate on a new machine ─────────────────────────────────
   transport                answer
   http                     200
   signature verifies       yes (offline, with the public key)
   status                   active
   plan                     annual
   expires_at               2027-12-11T12:15:24.000Z
   update_entitlement_until 2028-01-10T12:15:24.000Z
   addons                   []
   kid                      9b801da6286e3da5

── 2. activate again on the same machine (idempotent) ───────────
   http                     200
   activated_at unchanged   yes
   licence_id               6

── 3. activate from a different machine (conflict, not a silent re-key)
   transport                error
   http                     409
   code                     DEVICE_CONFLICT
   retryable                false
   action                   operator_required
   carries a payload        no
   till keeps selling       true

── 4. heartbeat refreshes the answer ────────────────────────────
   http                     200
   issued_at                2026-12-11T12:15:24.645Z
   status                   active
   nonce differs from activation yes

── 5. operator suspends the licence, then the client asks again ─
   http                     200
   kind                     answer
   signed status            suspended
   decision                 sell=false (server_revoked)

── 6. the same client, with the network down ────────────────────
   transport                transport
   http                     — (no answer at all)
   error                    fetch failed
   decision                 sell=true (no_answer)

── 7. the two cases side by side ────────────────────────────────
   case                     answer?        signed?   sell?   reason
   ------------------------------------------------------------------------
   suspended by server      yes (200)      yes       false   server_revoked
   network unreachable      no             —         true    no_answer

   A missing answer is never a lock. Only a verified answer can stop the till.

── 8. restore the licence and publish a release ─────────────────
   version                  1.5.0
   min_supported            1.3.0
   forced for 1.2.0         true
   sha256                   c0ffee000000000000000000…

── 9. the activation is in the audit trail ──────────────────────
   action                   licence.activated
   detail                   {"ip":"127.0.0.1","branch_id":6,"licence_id":6,"app_version":"1.4.2"}
   at                       2026-12-11T12:15:25.000Z
```

Step 3 and step 5 are the two halves of the design: a **conflict is an error**
(the old machine may still be selling), a **revocation is a signed answer** (the
client can verify it and must stop). Rate limits are per key (30/min) and per IP
(120/min), counted in MariaDB, and return `429` with `Retry-After` (test S2.5).

---

## 6. S3 — the operator panel

### Session 2 — operator (`npm run session:operator`)

```
Temo — operator panel session
server  http://127.0.0.1:55416
operator owner

── 1. sign in ───────────────────────────────────────────────────
   POST /op/login           200 → /op
   session cookie           temo_sid set (HttpOnly)
   GET /op                  200, accounts page rendered

── 2. create the account (one HQ branch + its first licence) ────
   csrf token               WPF5HT-8qZTa…
   account                  #6 · كافيه النخلة · 01000091327
   licence key              TMO-C6EN-AC37-A0Q0-DXCH-K2G5

── 3. add a second branch and issue it a licence ────────────────
   branches                 #7 الفرع الرئيسي (HQ) · #8 فرع المعادي
   POST /op/branches/:id/licence 200 → back to the account page

── 4. record a manual payment with its reference ────────────────
   payment                  #5 4,800 ج.م · instapay · IP-2026-8841 · confirmed
   recorded_by              operator:owner

── 5. extend the first licence by a year ────────────────────────
   before                   2026-12-25
   after                    2027-12-25

── 6. suspend the second licence — first the two refusals, then the real thing
   no reason                422 (refused, form returned with an error)
   no confirmation          422 (refused)
   with reason + confirm    200 → suspended

── 7. what the account looks like now ───────────────────────────
   branch         state      plan    expires     device
   ─────────────  ─────────  ──────  ──────────  ─────────────
   الفرع الرئيسي  active     trial   2027-12-25  not activated
   فرع المعادي    suspended  annual  2027-12-11  not activated

   branches                 2
   sellable (licence level) 1
   selling (after admin state) 1
   derived status           active
   derived expiry           2027-12-25
   buckets sum to branch count 0+1+0+1+0 = 2

── 8. the audit trail ───────────────────────────────────────────
   #  action             actor       reason
   ─  ─────────────────  ──────────  ─────────────────────────────────────────
   1  account.created    operator:1  —
   2  licence.issued     operator:1  —
   3  branch.created     operator:1  —
   4  licence.issued     operator:1  —
   5  payment.recorded   operator:1  —
   6  licence.extended   operator:1  —
   7  licence.suspended  operator:1  رفض يدفع التجديد بعد ٣ تنبيهات على واتساب
   rows                     7
   every row names the operator yes
```

Every action in the brief is present: search, account detail with branches /
licences / payments / audit, issue, extend, suspend, reactivate, re-key, record a
manual payment with its reference, convert a trial, flag a refund inside 30 days,
and publish a release. Each writes an audit row **inside the same transaction** as
the change, so an action without a row is impossible rather than unlikely.

The destructive pair (suspend, revoke) cannot happen in one click: the POST demands
`confirm=yes` **and** a reason of at least five characters, and the reason is
stored on the audit row (S3.1 step 6, tests S3.1/S3.3).

---

## 7. S4 — the merchant panel

**First credential:** an operator-issued one-time code (8 hex chars, sha256 at
rest, 24 hours, single use), redeemed once, after which the merchant sets their
own password. Reasoning in `docs/MERCHANT-AUTH.md`, in short: there is no email
and no WhatsApp gateway, so the only way to prove control of the number is a code
delivered by a human; inventing a password and sending it over chat would put a
permanent credential in plaintext in a chat log, and a code per login would turn a
self-service panel into a call centre.

### Session 3 — merchant (`npm run session:merchant`)

```
Temo — merchant panel session
server  http://127.0.0.1:55420

── 1. the operator issues a one-time code ───────────────────────
   account                  #7 · سوبر ماركت الوفاء · 01000091328
   code                     D2807231
   validity                 24 hours, single use, stored as sha256

── 2. the merchant redeems it and sets a password ───────────────
   POST /m/first            200 → /m/password
   POST /m/password         200 → /m
   stored hash              scrypt$16384$8$1$OvQpV… (scrypt, no plaintext)

── 3. the dashboard shows two branches in two different states ──
   GET /m                   200
   branch         state    expiry
   ─────────────  ───────  ──────────
   الفرع الرئيسي  active   2027-08-08
   فرع المهندسين  expired  2026-11-29

   account derived status   active
   derived expiry           2027-08-08
   pages renders both badges yes

── 4. renew the lapsed branch ───────────────────────────────────
   GET /m/renew/:id         200, amount from config = 4,800 ج.م
   POST /m/renew/:id        200 → /m/receipts/7
   receipt                  shows the reference
   receipt state            قيد المراجعة (pending a human)
   payment row              #7 4,800 ج.م · pending · merchant:7

── 5. cross-account probe: account A asking for account B ───────
   GET /m/renew/11          404 — no data from B
   POST /m/renew/11         404
   GET /m/receipts/6        404 — B's payment is not readable

── 6. the support link carries the account context ──────────────
   wa.me                    https://wa.me/201000000000?text=%D8%A3%D9%87%D9%84%D9%8B%D8%A7%D8%8C%20…

── 7. what the merchant cannot do ───────────────────────────────
   GET /op (operator panel) redirected to /op/login?next=%2Fop
   licence keys on screen   none
```

**The cross-account test** (step 5, test S4.3): every merchant query carries
`account_id` in its `WHERE`, so a foreign id simply does not exist and the answer
is `404` — not a `403` that would confirm the id is real. The test asserts the
404 body does not contain the other shop's name, branch name or payment reference,
and that the owner still sees their own branch. The probe uses a CSRF token valid
for the attacker's own session, so it fails on ownership, not on CSRF.

A renewal does **not** extend anything by itself: it creates a `pending` payment
and a receipt. Money is confirmed by a human, and only then does the licence move
— which is what a manual InstaPay transfer actually looks like.

---

## 8. S5 — the landing page

Arabic and RTL throughout (`<html lang="ar" dir="rtl">`), one page: what the
product is, six modules, the three plan shapes plus the mobile addon, the lead
form, and a plain-language FAQ. The stylesheet is written with logical properties
(`margin-inline`, `border-block`) so the mirroring is structural, not a second
stylesheet.

![الواجهة العربية](docs/screenshots/landing-rtl.png)

Also captured: `docs/screenshots/landing-rtl-mobile.png` (390px, no overflow),
`op-accounts.png`, `op-account.png`, `merchant-home.png`.

**Prices come from `config/prices.json` and nowhere else.** Test S5.2 changes the
annual amount at runtime and asserts the page follows; test S5.3 greps every
template for the configured amounts and fails if one appears.

**The lead does not depend on WhatsApp.** The POST writes the row first, then
redirects to a thank-you page whose token is an HMAC over the lead id, so the page
cannot be enumerated; the WhatsApp link is a button on that page. Test S5.4 checks
the row exists after the redirect, and S5.6 checks a forged token gets `410`.

**The policy pages** (`/terms`, `/refund`) each open with a dashed red banner
saying they are a draft requiring review by a lawyer before launch, and neither
claims a jurisdiction: the governing-law section literally says it must be
completed by a lawyer. The refund window (30 days) and the prices on the refund
page come from config. Test S5.7 asserts the banner, the window and the absence of
invented claims.

---

## 9. S6 — deliberately not built

`NOT-BUILT.md`, one line each: no payment gateway or card handling, no mobile app
backend, no sync relay, no cross-network sync (a tunnel is documented in
`docs/SYNC.md` as a deployment requirement, not built). Guard tests fail the build
if a gateway dependency, a worker, a queue, a websocket or a Redis client ever
appears.

---

## 10. Tests

```
$ npm test
# tests 48
# pass 48
# fail 0
```

| File | Covers |
| --- | --- |
| `s0.test.js` (6) | health + db, health failure path, scrypt, cron row, cron expiry, cron secret |
| `s1.test.js` (8) | tables/columns, `store_id`, one-licence-per-branch, **two branches one expired**, all lapsed, lifetime, admin suspension |
| `s2.test.js` (10) | signed payload verified offline, idempotency, conflict, heartbeat, rate limit, **revocation vs network**, forged payload, 404 key, releases, JSON 404 |
| `s3.test.js` (5) | full operator session audited, re-key, refund window, no session, no CSRF |
| `s4.test.js` (5) | code → password, renew + receipt, **cross-account 404**, code replay, merchant ≠ operator |
| `s5.test.js` (8) | RTL, prices from config, no price literal, lead stored, bad lead, forged token, policy pages, logical CSS |
| `s6.test.js` (6) | NOT-BUILT, no gateway, no worker/queue/socket, no native deps, deploy guide, offline rule in the API doc |

Tests run against a real database (`temo_test`), not mocks. `npm run preflight`
runs 16 host-facing checks (node version, no compiled dependency, no daemon,
secrets present, key permissions, five-minute cron) and exits non-zero on failure.

---

## 11. Deviations, and why

| Brief | Built | Why |
| --- | --- | --- |
| `licences.key` | `licence_key` | `KEY` is a reserved word in MariaDB and MySQL; a column called `key` breaks unquoted `SELECT l.key` and needs backticks in every query |
| `payments(account_id, amount, method, reference, received_at, recorded_by)` | + `state`, `branch_id`, `note` | a merchant-declared payment is not money until a human confirms it; a refund needs a terminal state; a receipt needs the branch |
| `audit(actor_id, account_id, action, detail, at)` | + `actor_type`, `reason` | the operator and the merchant are different kinds of actor, and the reason for a suspension is queried directly |
| — | + `operators`, `sessions`, `merchant_credentials`, `login_codes`, `cron_runs`, `rate_limits` | authentication, cron bookkeeping and rate limiting without Redis need somewhere to live |

Two engineering decisions worth flagging:

- **Sessions live in the database, not in memory.** Passenger may run more than
  one process and restarts on deploy; an in-memory store would log the operator
  out at random. The cookie carries only a random token.
- **Expiry is recomputed on read, not trusted from cron.** The cron flips
  `licences.status` so the operator list filters correctly, but
  `effectiveStatus()` recomputes from the clock on every API call, so a missed
  cron run cannot sell a dead licence.

---

## 12. What I could not do, and what is next

1. **Deploy.** Needs the cPanel login (§2). This is the only unmet acceptance
   item, and it is unmet for lack of credentials, not code.
2. **Register the real cron.** Same reason; the command is written in `DEPLOY.md`
   with the venv node path called out.
3. **Test against MariaDB 11.4 specifically.** The DDL avoids MySQL-only syntax
   (`utf8mb4_unicode_ci`, no generated columns, no `JSON` defaults, explicit
   `GROUP BY` of every selected column) and the code was run against MySQL 8.4.
   The first thing to check on the host is `npm run migrate`, which will fail
   loudly rather than silently if a statement is not portable.
4. **Review the legal text.** The two policy pages are marked as drafts for a
   lawyer, and no jurisdiction is claimed anywhere.

Next, in order: deploy and paste the live URL; then a real desktop client built on
`client/licence-client.js`; then the mobile seat, which is additive because
`store_id` is already reserved.
