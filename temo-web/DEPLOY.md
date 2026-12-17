# DEPLOY.md — Namecheap Stellar, cPanel, Passenger

These are the exact steps, in order, for a shared host running Node through
cPanel's **Setup Node.js App** (Passenger). They assume the domain is
`temo.example.com` and the cPanel user is `cpuser` — replace both.

Nothing here needs SSH as root, a daemon, Redis, or a build toolchain.

---

## 0. What the host gives us (checked, not assumed)

| Constraint | Value | Consequence for the code |
| --- | --- | --- |
| App server | Passenger via cPanel Setup Node.js App | `app.js` at the app root is the startup file; `module.exports` is not enough, the file must `listen()` |
| Node | 24.x | `node:crypto` scrypt and Ed25519 are built in; no native addons allowed |
| Database | MariaDB 11.4 | `mysql2`, plain SQL, `utf8mb4_unicode_ci` |
| Long-running processes | not allowed | every operation finishes inside one HTTP request |
| Cron | five-minute minimum | `cron.js` every 5 minutes, no `* * * * *` |
| Resource ceiling | no script may hold 25% for 60s | cron touches a handful of indexed rows only |

---

## 1. Create the application

1. cPanel → **Setup Node.js App** → **Create Application**.
2. **Node.js version**: 24 (or the highest 24.x offered).
3. **Application mode**: Production.
4. **Application root**: `temo-web`
5. **Application URL**: `temo.example.com` (or `example.com/temo` for a subfolder).
6. **Application startup file**: `app.js`
7. **Create**. Do not run npm install yet — the files are not there.

Note the **virtual environment path** the page shows, something like
`/home/cpuser/nodevenv/temo-web/24`. The node binary you need for cron is
`/home/cpuser/nodevenv/temo-web/24/bin/node`. Copy that exact path; do not guess
`/usr/local/bin/node`.

## 2. Create the database

cPanel → **MySQL® Databases**:

1. Create database `temo` → becomes `cpuser_temo`.
2. Create user `temo_user` with a long password → becomes `cpuser_temo_user`.
3. Add the user to the database with **All Privileges**.

Write down the three real names. They are prefixed with `cpuser_` even though
the panel hides it in some screens.

## 3. Put the code on the host

Either path works:

```bash
# in cPanel → Terminal
cd ~
git clone <your-repo-url> temo-web
cd temo-web
```

or upload a zip through **File Manager** into `/home/cpuser/temo-web` and extract
it there. The result must be:

```
/home/cpuser/temo-web/app.js          ← startup file, at the app root
/home/cpuser/temo-web/package.json
/home/cpuser/temo-web/src/
/home/cpuser/temo-web/config/prices.json
```

## 4. Install dependencies

From **Setup Node.js App** → your app → **Run NPM Install**, or in Terminal:

```bash
source /home/cpuser/nodevenv/temo-web/24/bin/activate
cd /home/cpuser/temo-web
npm ci --omit=dev
npm run fonts
```

`npm run fonts` copies the Tajawal woff2 files into `src/public/fonts/`
from their single tracked source, `elos-app/src/assets/fonts/`. The copies
are git-ignored build output, never a second committed binary. On a zip
deploy of `temo-web` alone, run it before zipping so the copies ship inside
the zip; `npm run preflight` fails if any copy is missing.

`npm ci` uses `package-lock.json` exactly. Every dependency is pure JavaScript —
`express`, `mysql2`, `ejs` — so nothing compiles. If a future dependency needs a
compiler, `npm ci` will fail here rather than at 3am on the live site.

## 5. Environment variables

**Setup Node.js App** → your app → **Environment variables**. Add each one
(this is better than a `.env` file: the panel survives redeploys and keeps the
secrets out of the document root).

| Name | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DB_HOST` | `127.0.0.1` |
| `DB_PORT` | `3306` |
| `DB_NAME` | `cpuser_temo` |
| `DB_USER` | `cpuser_temo_user` |
| `DB_PASSWORD` | the password from step 2 |
| `APP_SECRET` | 64 random bytes, base64 — `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"` |
| `CRON_SECRET` | another random string |
| `PUBLIC_URL` | `https://temo.example.com` |
| `SUPPORT_WHATSAPP` | `20…` in international form |
| `INSTAPAY_HANDLE` | the InstaPay address customers pay to |
| `VODAFONE_CASH_NUMBER` | the wallet number |
| `BANK_DETAILS` | bank name, account, beneficiary |

Then **Restart** the app once so Passenger picks them up.

## 6. Generate the signing keys

```bash
source /home/cpuser/nodevenv/temo-web/24/bin/activate
cd /home/cpuser/temo-web
npm run keys
```

This writes:

- `secrets/licence-private.pem` — stays on the server, `chmod 600`, never in git.
- `config/licence-public.pem` — commit it and embed it in the desktop app. It is
  what lets a client verify a payload with no network.

If `secrets/` is not writable, create it first:

```bash
mkdir -p ~/temo-web/secrets && chmod 700 ~/temo-web/secrets
```

## 7. Create the schema

```bash
cd /home/cpuser/temo-web
npm run migrate
```

Expected output:

```
schema: 14 statements applied to cpuser_temo
```

It is idempotent: running it twice is harmless.

## 8. Create the first operator

```bash
cd /home/cpuser/temo-web
npm run operator:create -- --user owner --pass 'a long passphrase here'
```

Expected output:

```
created operator owner (#1)
hash prefix: scrypt$16384$8$1$…
```

The password is hashed with scrypt in this process; the plaintext never touches
the database.

## 9. Restart Passenger

```bash
mkdir -p ~/temo-web/tmp
touch ~/temo-web/tmp/restart.txt
```

Passenger restarts on the next request. Check:

```bash
curl -s https://temo.example.com/health
```

```json
{"ok":true,"version":"1.0.0","db":true,"time":"…","uptime_s":1,"query_ms":2,"node":"v24.x","cron_last_run":null}
```

If `db` is `false`, the credentials in step 5 are wrong — the error message is in
the response body and in `~/temo-web/stderr.log` (or the app's log in the panel).

## 10. The five-minute cron

cPanel → **Cron Jobs** → **Add New Cron Job**:

- **Common Settings**: `Once Per Five Minutes (*/5 * * * *)`
- **Command**:

```bash
/home/cpuser/nodevenv/temo-web/24/bin/node /home/cpuser/temo-web/cron.js >> /home/cpuser/logs/temo-cron.log 2>&1
```

Two things matter:

1. The **node path is the venv one**, not `/usr/bin/node`. Copy it from the
   Node.js app page.
2. **Five minutes is the host minimum.** `* * * * *` is not available, and the
   code never assumes a finer tick: expiry is recomputed on read, so a missed run
   can never sell a dead licence.

Verify after five minutes:

```bash
tail -5 ~/logs/temo-cron.log
```

```json
{"ok":true,"run_id":1,"ran_at":"…","licences_expired":0,"sessions_deleted":0,"ms":8,"source":"cron"}
```

and in the panel: **/op/diagnostics** shows the same row. That row is the proof
cron works — if it is there, the scheduler, the node path, the environment and
the database are all correct.

## 11. Post-deploy checks

| Check | Command | Expected |
| --- | --- | --- |
| Health | `curl -s …/health` | `"db":true` |
| Landing | open `/` | Arabic, right-to-left, no console errors |
| Lead | submit the form | row appears in `/op/leads` |
| Operator | `/op/login` | signs in |
| API | `curl -s -X POST …/api/licence/activate -H 'content-type: application/json' -d '{"key":"…","device_fingerprint":"x"}'` | a signed envelope |
| Cron | `/op/diagnostics` | a row in the last five minutes |

## 12. Updating

```bash
cd ~/temo-web
git pull            # or upload the new files
npm ci --omit=dev
npm run migrate     # only if the schema changed
touch tmp/restart.txt
```

## 13. When something is wrong

| Symptom | Cause | Fix |
| --- | --- | --- |
| 503 from Passenger, "Cannot GET /" | startup file wrong, or the app threw at boot | check `stderr.log`; confirm the startup file is `app.js` |
| `/health` returns `db:false` | wrong DB name/user/password | the three names are `cpuser_…`; re-enter them |
| login works, then bounces to `/op/login` | cookie `Secure` while testing over http | use https, or set `PUBLIC_URL` to the https URL |
| cron log says `Cannot find module` | wrong app path in the cron command | use the absolute path from step 10 |
| cron never runs | cPanel cron disabled for the account | check **Cron Jobs** shows the job; ask the host |
| `EACCES` writing `secrets/` | permissions | `chmod 700 secrets` |
| app restarts on every request | a top-level throw, or `listen()` not called | `app.js` must call `app.listen` |

## 14. Mail (password-reset / owner-email codes)

Mail is **not** configured by deploying this code. Production readiness also
needs, in order: an SMTP provider account, DNS for the From domain (MX if
receiving, SPF, DKIM, DMARC aligned with the provider), the env vars from
`.env.example` (`MAIL_MODE=live`, `SMTP_*`) set in cPanel, then proof:
`npm run mail:check -- --verify` (no-send connect/EHLO/STARTTLS/AUTH/QUIT),
a staging send to an allowlisted address (`NODE_ENV=staging`,
`MAIL_MODE=live`, `MAIL_RECIPIENT_ALLOWLIST` with only the owner's own
addresses — the in-process `sink` is development/test only and is refused
in staging, production, and whenever `NODE_ENV` is unset), and one
approved real reset to a verified owner email. Until
then keep `MAIL_MODE=off`: reset answers 503 honestly and requests wait in
`/op/password-resets`. Owner emails recorded before verification existed are
unverified (`owner_email_verified_at` NULL) and are not reset destinations
until re-verified from the account page. Secrets stay in env only — never in
code, git, logs or screenshots.

## 15. What is not in this deploy

No `pm2`, no `systemd`, no Docker, no queue worker, no websocket. If a future
change needs one of those, the host is the wrong host and that is a decision to
make deliberately, not a step to slip in.
