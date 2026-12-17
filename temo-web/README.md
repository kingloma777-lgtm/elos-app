# Temo web

The web side of Temo: an Arabic landing page, a merchant panel, an operator panel,
and the licensing API the desktop app calls. **It stores no shop sales data.**

## Quick start (development)

```bash
npm install
cp .env.example .env          # then edit the database and secrets
npm run keys                  # Ed25519 keypair for signing licence payloads
npm run migrate               # create the tables
npm run operator:create -- --user owner --pass 'a long passphrase'
npm run seed:demo             # optional: a few accounts, payments and leads
npm start                     # http://127.0.0.1:3000
```

Run the tests against a real database (create `temo_test` first), or use
the disposable MariaDB 11.4 in `docker-compose.test.yml` (loopback-only,
tmpfs, no production data):

```bash
docker compose -f docker-compose.test.yml up -d --wait
DB_PORT=3307 npm test
docker compose -f docker-compose.test.yml down -v
npm run preflight             # the host-facing checks
```

The harness forces `DB_HOST=127.0.0.1` and refuses a database name that
does not end in `_test`; `TEST_DB_NAME` / `TEST_DB_USER` /
`TEST_DB_PASSWORD` / `DB_PORT` point it at your instance.

Scripted sessions, each booting the real app on a random port and printing what
happened:

```bash
npm run session:api
npm run session:operator
npm run session:merchant
```

## Documentation

| File | What it covers |
| --- | --- |
| `REPORT.md` | the whole build: acceptance status, sessions, tests, decisions |
| `DEPLOY.md` | exact cPanel / Passenger steps, including the five-minute cron |
| `API.md` | the licensing contract and the offline rule |
| `SCHEMA.md` | every table, the derived values, and the deviations |
| `NOT-BUILT.md` | what is deliberately absent, one line each |
| `docs/MERCHANT-AUTH.md` | why the first credential is an operator-issued code |
| `docs/SYNC.md` | same-network direct sync, and why there is no relay |

## Rules this code keeps

- Every operation finishes inside one HTTP request. No queue, no worker, no
  websocket, no Redis.
- Nothing periodic runs more often than the host's five-minute cron, and expiry is
  recomputed on read so a missed run cannot sell a dead licence.
- A failed heartbeat never locks the till. Only a signature-verified answer can.
- Prices live in `config/prices.json` and in no template.
- An account's expiry is derived from its branches and never stored twice.
- Suspension and revocation need a confirmation and a written reason, and every
  action writes an audit row naming the operator.

## Before any phase report

The work is committed **and pushed to its remote** before a phase is reported as
done. A commit on one machine is not a copy; a phase report is a claim about
what exists, and what exists only on one disk is one failed drive from not
existing.

The rule, in order:

1. `git status` is clean — no modified file, no untracked file that the suite
   needs.
2. `git push` succeeds, and `git log origin/master..master` is empty.
3. The suite runs green **from a fresh clone**, not from the working tree. A
   tree can pass because of a file that was never committed; a clone cannot.

If there is no remote yet, the phase is reported with that as a blocker — named,
with the exact command that failed — and never as "done".
