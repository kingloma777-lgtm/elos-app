# elos-app

The desktop side of Temo/ELOS: an Electron shell over a local SQLite database,
with a licence gate in front of the shell.

```
npm install
npm start          # the app
npm test           # the suite (204 tests, plain Node)
npm run shots      # phase-8 screenshots
node tools/shots-licence.js   # the three licence screens
```

## What this repo is, and is not

It is **our** code: the backend slices, the bridge (`elos-db://`), the auth and
licensing layers, and the tests.

It is **not** their renderer. `src/renderer/` is the vendor tree, taken as-is.
Its pages and scripts are byte-identical to what they shipped, and two tests
police that (`t204` for `license.html`, `t144` for the reference routes). When
their shapes and ours disagree, the mapping happens on our side — in
`src/main/licence-shapes.js` for the licence screen — never by editing theirs.

## Before any phase report

The work is committed **and pushed to its remote** before a phase is reported as
done. A commit on one machine is not a copy; a phase report is a claim about
what exists, and what exists only on one disk is one failed drive from not
existing.

The rule, in order:

1. `git status` is clean — no modified file, no untracked file that the suite
   needs.
2. `git push` succeeds, and `git log origin/main..main` is empty.
3. The suite runs green **from a fresh clone**, not from the working tree. A
   tree can pass because of a file that was never committed; a clone cannot.

If there is no remote yet, the phase is reported with that as a blocker — named,
with the exact command that failed — and never as "done".

## Layout

| path | what it is |
|---|---|
| `src/backend/` | the slices: sale, returns, devices, clients, inventory, ledger |
| `src/backend/licence-client.js` | the only bridge to the licence server; decides sell / do-not-sell |
| `src/backend/clock.js` | the monotonic clock mark; a rollback freezes the trial, never a sale |
| `src/backend/trust.js` | the packaged public keys, selected by `kid` |
| `src/backend/device-id.js` | the install id and the hardware fingerprint |
| `src/main/elos-db.js` | the `elos-db://` route table |
| `src/main/licence*.js` | the licence client wiring, the screen's shapes, the page's CSP token |
| `config/licence-keys.json` | the trust anchor, packaged. Production only in a shipping build |
| `tests/` | the suite. `tests/run.js` is the list; `tests/shell.test.js` declares the count |
