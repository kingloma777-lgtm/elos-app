# PHASE 16 — bringing Temo up as one system

Status: **S0 and S2 complete. S1, S3, S5 blocked on a missing secret file. S4
partly done — the client is built and tested, the screen is not wired.**

The two repositories were never edited from one another. Every step below names
its repo. No file moved between them, and neither `node_modules` nor `.git`
appears in the other.

---

## S0 — inventory and gate

### Parent folder

```
D:\temo\
├── elos-app      ← desktop POS, its own .git and node_modules
├── temo-web      ← hosted site, its own .git and node_modules
└── .deploy\      ← credential file, outside both repos (see S1)
```

Neither repo contains the other; neither contains the other's `node_modules` or
`.git`. Verified by search, not by assumption.

### Gate as I found it — and one correction to the brief

| | Brief said | I measured | Highest test no. |
| --- | --- | --- | --- |
| temo-web | 48 | **48** | `48` (`1..48`) |
| elos-app | 163 | **179** | `179` (`1..179`) |

The desktop is 179, not 163. Cause: **thirteen test files and phases 5.1–15 were
sitting uncommitted**, with the last commit being Phase 5. That work is now
accounted for in two commits (see below), and the count rose again to 191 with
this phase's twelve new tests.

The site gate was red when I started — all 42 failures were one cause,
`ECONNREFUSED 127.0.0.1:3306`. MySQL was installed but not running. After
starting it, the suite was 48/48.

### The desktop's working tree, accounted for before building on it

As instructed, I identified the uncommitted work before writing any licensing
code. It was phases 5.1, 5.2, 7, 8, 9, 10, 13, 14 and 15 — the whole SPA, the
permission map, devices, inventory and thirteen test files.

| | Tests | Pass | Fail |
| --- | --- | --- | --- |
| As found | 179 | 178 | 1 |
| After my one fix | 179 | 179 | 0 |
| After this phase | 191 | 191 | 0 |

The single red test was **not** a code defect. `tools/authz-map.js` resolved the
reference tree as `../elos-full`, which was correct when the repo lived at
`D:\elos-app` beside `D:\elos-full`. Moving the repo into `D:\temo` made `..`
point at `D:\temo`, so `t144` died with `ENOENT` while the tree itself was
intact at `D:\elos-full`. Fixed by resolving from `ELOS_REFERENCE_ROOT`, then
the old sibling path, then one level up — and throwing a message naming every
path tried if none exists. No file was copied or moved.

Commits: `2da1f7f` (the phase work, exactly as found, gate recorded as 178/179),
`aca6618` (the reference-path fix, 178/179 → 179/179).

### Final gate blocks, verbatim

Site:
```
1..53
# tests 53
# suites 0
# pass 53
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

Desktop:
```
1..191
# tests 191
# suites 0
# pass 191
# fail 0
# cancelled 0
# skipped 0
# todo 0
── المحصلة: 191 اختبار · نجح 191 · فشل 0 ──
```

---

## S1 — smoke deploy: **BLOCKED, nothing deployed**

**There is no live URL, and I will not invent one.**

The brief says the SFTP host, port, username and password, and the database
name, user and password come from a gitignored local file outside both
repositories. **That file does not exist.** I searched the parent folder, the
home directory, Desktop, Downloads and Documents, and read `~/.ssh/config` — it
names four hosts (`siteground`, `inseka`, `namecheap`, `github`), none of which
is identified as Temo's, and none of which carries a database name.

`DEPLOY.md` is written against a placeholder (`temo.example.com`, `cpuser`), so
it cannot supply the real values either.

Guessing which of four live hosts is Temo's, and then guessing a database name
inside it, is exactly what the brief forbids. So S1 stopped here.

### What is needed, exactly

Create `D:\temo\.deploy\host.local.json` (a template is already there, with
empty values). Every field below must be filled:

| Field | Where to read it |
| --- | --- |
| `sftp.host` | the cPanel/Namecheap host name |
| `sftp.port` | the SFTP port — do not assume 21 or 22 |
| `sftp.username` | the cPanel account user |
| `sftp.password` | that user's password |
| `db.name` | cPanel → MySQL Databases, **with** the account prefix, e.g. `cpuser_temo` |
| `db.user` | likewise, e.g. `cpuser_temo_user` |
| `db.password` | the password set for that user |
| `site.public_url` | the live https URL from Setup Node.js App |
| `site.app_root` | Application root, absolute, e.g. `/home/<user>/temo-web` |

Two more I can read myself over SFTP once it works, but which are recorded in
the same file so nothing is guessed: `site.node_version` and
`site.node_binary_path` (the venv node cron must use — the brief requires it
taken from the panel, not `/usr/bin/node`).

### What is ready for the moment it arrives

`MARIADB-RISK.md` in `temo-web` lists every statement whose portability to
MariaDB 11.4 is *assumed rather than proven*, ranked by likelihood, each with its
fix. S1 therefore becomes a checklist rather than an investigation.

The audit's honest headline: the DDL is already largely portable. Every table
states `utf8mb4_unicode_ci` explicitly, there are no `utf8mb4_0900_*` collations
(which would fail outright on MariaDB), no generated columns, no window
functions, no CTEs, no `CHECK`, and **no JSON functions at all** — so the two
`JSON` columns degrade safely to `LONGTEXT` on MariaDB. There are no `TIMESTAMP`
columns, so no timezone conversion and no 2038 boundary.

One real portability fix landed while auditing: `VALUES()` removed from the
merchant password upsert in `src/routes/merchant.js`, because it is deprecated
on MySQL 8.0.20+ and its behaviour has already changed once.

---

## S2 — the site's four holes, locally

### S2.1 — the clock rule

Written into `temo-web/API.md` as a contract, implemented in
`elos-app/src/backend/clock.js`.

A monotonic high-water mark is stored in the desktop's own database and never
decreases. A clock more than ten minutes behind it is tampering: the trial clock
freezes at the mark, the event is recorded once per episode, and **the till keeps
selling**. Inside ten minutes it is ordinary drift — still not a trial
extension, because the effective time is the mark either way. A clock ahead of
the mark raises it and clears the freeze.

The module has no power to refuse a sale and no code path asks it to; it returns
an effective time, nothing else.

Acceptance: five tests (`t180`–`t184`) pass. Two mutations were added and both
are caught **by name**: `M17` removes the high-water comparison, `M18` makes the
mark follow a backwards clock. Mutation run: **18 mutations, 18 caught, 0
survived.**

### S2.2 — operator login

- **Throttling** per username and per IP, in the database, in `login_throttle`.
  The lockout grows: 30s at three failures, then 60, 120, 240, capped at 15
  minutes. A 429 carries `Retry-After` *and* a message that states the wait in
  words. A bucket decays an hour after its last failure, so a March typo is not
  an April lockout.
- **TOTP** in `src/totp.js`, `node:crypto` only: HMAC-SHA1, base32, 30-second
  step, six digits, one window of drift. **Verified against the RFC 4226 HOTP
  vectors (all ten) and the RFC 6238 TOTP vectors.** Enrolment shows the secret
  in groups and an `otpauth://` URI, refuses to confirm on a wrong code, and
  issues ten recovery codes stored only as SHA-256 hashes, single-use via
  `used_at`. A code whose step is not newer than the last accepted one is
  refused, so a code seen over a shoulder cannot be replayed inside its window.
- The password is **not** re-posted: a five-minute signed cookie carries the
  half-way state between the two steps.

Acceptance: the five login tests (`S7.1`–`S7.5`) pass. **No dependency added** —
`package.json` is unchanged.

### S2.3 — receipt is a reserved word

The route is `/m/renewals/:id`, the view is `m/renewal.ejs`, and the heading and
the history link follow the state: **pending is "طلب تجديد", confirmed is
"إيصال دفع"**. A test asserts the pending page does not contain the phrase
"إيصال دفع" and that the same page does contain it once the payment is confirmed.

One trap worth recording: my first draft of the pending page said *"this is a
renewal request, not a receipt"* — which contains the forbidden phrase and failed
its own assertion. The screen now never carries the phrase in that state.

### S2.4 — `KNOWN-LIMITS.md`

The operator-issued first credential works to roughly fifty merchants, derived
from attention rather than a measurement: 2–4 minutes per issue-and-read-aloud
cycle, so fifty is two to three hours, a working morning. Past that, onboarding
becomes the operator's whole day and the pressure to work around it — a code read
to the wrong number, a shared password — grows with it. The future SMS OTP path
is named, the schema is shown to already fit it, and it is **not built**, with
the three reasons (gateway cost, who pays for failures, per-number rate limiting)
stated as commercial decisions.

---

## S4 — the desktop client

Built and tested: `elos-app/src/backend/licence-client.js`.

- Verifies the Ed25519 envelope over **the transmitted bytes**, never a
  re-serialisation, so a re-ordered payload cannot be re-signed.
- Implements the offline rule exactly: unreachable, timeout, 500, 429 and an
  unverifiable signature all mean **sell and retry**. Only a verified payload
  whose status is `suspended` or `revoked`, or an expired verified payload,
  stops a sale.
- A stored suspension survives a later unreachable heartbeat — a missing answer
  never re-opens what an answer closed.
- Uses the clock mark's effective time rather than reading the clock directly.
- A 409 device conflict is reported but does **not** stop selling: the old
  machine keeps trading until a human resolves it.

Seven tests (`t185`–`t191`) cover all of the above, including the four flavours
of "no answer" separately.

**Not done: 4.4, pointing the existing licence screen at these routes.** The
client is not yet wired into `src/main/elos-db.js`, so the screen still receives
the neutral stub. I stopped deliberately: the screen expects specific shapes
(`{valid}`, `{success, valid}`, `{used, active, expiryDate}`), and wiring it
without running the app under Electron would mean claiming a flow I cannot
exercise. The brief forbids exactly that kind of claim. This is the first item on
the NOT-DONE list.

---

## S5 — the symphony test: **NOT RUN**

Untouched, as instructed. There is no live host to run it against, and the
licence screen is not wired. Simulating it against the local server would be
precisely the false acceptance the brief warns about.

---

## Invariants held

| Invariant | Evidence |
| --- | --- |
| No secret in a commit, a report or this chat | The credential file has empty values and was never committed; no value was ever read or printed |
| No edit across repositories | Site work in `temo-web` only, desktop work in `elos-app` only, three commits each side of the boundary |
| No `node_modules` or `.git` uploaded or crossed | Nothing was uploaded; the parent shows two repos with their own |
| No port, path or database name guessed | S1 stopped instead; the field list is above |
| A failed heartbeat or a clock rollback never stops a sale | `t171`, `t175`, `t180`, `t183`, `t184` all assert `sells: true` |
| No dependency that compiles | `package.json` unchanged in both repos |
| No queue, worker, Redis client or websocket | none added |
| No shop sales data on the server | unchanged; the site still holds licences, not sales |
| No build called done because its own tests pass | S4.4 and S5 are explicitly not done |

---

## NOT-DONE

1. **S4.4 — the licence screen is not wired.** The client exists and is tested;
   the screen still gets the stub. Needs the response shapes honoured and the app
   run under Electron to verify.
2. **S1, S3, S5 — nothing deployed.** Blocked on `D:\temo\.deploy\host.local.json`.
   No live URL exists, so none is reported.
3. **The MariaDB question is still unanswered.** `MARIADB-RISK.md` is a
   checklist, not a result. The DDL has never run on MariaDB 11.4.
4. **The trial has no server endpoint.** The site's API exposes `activate`,
   `heartbeat` and `releases/latest` only. `license/start-trial` therefore has
   nothing to call, and remains unimplemented on the desktop.
5. **No fingerprint algorithm for `license/machine-id`.** The contract's reason
   for blocking it was that a different algorithm yields a fingerprint that does
   not match the vendor's. Now that the server is ours that objection is void,
   but the choice (hardware-derived vs. a persisted per-install id) is a design
   decision I did not make unilaterally.
6. **`KNOWN-LIMITS.md` and `MARIADB-RISK.md` are unread by the host.** They
   describe intent until S1 runs.
