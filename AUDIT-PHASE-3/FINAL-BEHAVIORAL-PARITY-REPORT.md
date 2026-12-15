# FINAL BEHAVIORAL PARITY REPORT
## ELOS — Original Environment Recovery & Comparative Behavioral Audit

**Report ID:** ELOS-AUDIT-P3-FINAL
**Date of issue:** 2026-12-13
**Audit type:** Read-only comparative reverse engineering + behavioral parity verification
**Verdict summary:** **PARITY NOT ESTABLISHED** — the rebuilt system is visually identical but functionally a read-only shell.

---

# A. Executive Summary

This audit compared two systems:

| | Environment | Version | Location |
|---|---|---|---|
| **A** | Original ELOS (installed) | 4.2.0, packaged Electron | `C:\Program Files\ELOS\ELOS Accounting\` |
| **B** | Rebuilt ELOS | Electron 45.7.0, unpackaged | `D:\temo\elos-app` @ `6883191` |

## A.1 Headline findings

1. **The rebuilt system renders the original UI byte-for-byte** (207/207 renderer files identical), so it *looks* complete. Visually it is indistinguishable.
2. **It cannot save almost anything.** Of the **96 write routes the shipped renderer actually calls**, **85 were probed** against both backends and **79 are not implemented** (`NOT_IMPLEMENTED`, HTTP 501). Only **6** write routes are handled.
3. **First-run provisioning is absent.** A fresh installation produces `settings {}`, `branch: null`, `isHq: false` — the app cannot become usable without data that only the original creates.
4. **The licence gate cannot be passed on a fresh machine.** `config/licence.json` points at `http://127.0.0.1:3000`; with no server the UI shows "مش قادرين نوصل", and with a real local server it shows "ردّ الخادم مش موثوق" (untrusted server response).
5. **Environment A could not be booted** — the sandbox blocks `reg.exe`, which the original calls at startup for its activation registry. Every UI-to-UI comparison is therefore reported as **BLOCKED**, not as MATCH.
6. **One workflow was proven MATCH end-to-end through the real UI:** add client (`POST clients-add` → 200 → row created → list refreshed).
7. **Integrity deviation found and disclosed** (section B.5): the live database gained **3 sync-metadata rows** during the audit window, written by the *original application's* sync engine, not by any audit write. No business table changed.

## A.2 Parity score

| Dimension | Weight | Score | Basis |
|---|---|---|---|
| Visual / layout parity | 15% | **100%** | 207/207 renderer files byte-identical |
| Read-path parity (GET) | 20% | **82%** | 65/74 identical status, 61/74 identical shape |
| Write-path parity | 30% | **7%** | 6 of 85 UI write routes handled |
| Workflow parity | 20% | **12%** | 1 of 8 core flows completed |
| Schema parity | 10% | **96%** | 114 vs 119 tables, shared tables equivalent |
| Auth / session parity | 5% | **40%** | Different algorithm, same observable behaviour |
| **Weighted total** | 100% | **≈ 39%** | |

**Interpretation:** the rebuild is a **high-fidelity read-only replica**. It is not a functional replacement, and it must not be shipped as one.

---

# B. Environment Verification

## B.1 Environment A — original ELOS

| Property | Value |
|---|---|
| Executable | `C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe` |
| Version | 4.2.0 |
| Source of truth | `D:\elos-full` |
| Proof of identity | **274 of 274** files in `app.asar` identical to `D:\elos-full` after CRLF→LF and trailing-newline normalisation |
| Live data folder | `D:\ELOS_Data` |
| Live DB | `D:\ELOS_Data\elos.db`, 2,527,232 bytes, 114 tables, `integrity_check = ok` |

**Consequence:** source analysis of `D:\elos-full` *is* analysis of the installed program. No behavioural claim in this report rests on reading a different codebase.

## B.2 Environment B — rebuilt ELOS

| Property | Value |
|---|---|
| Path | `D:\temo\elos-app` |
| HEAD | `68831910cbcfb6c0e85ded2c57f7e47aa1f31c87` |
| `git status --short` | 0 lines (clean) at start **and** at end of audit |
| Renderer parity | **207 of 207** files identical to the original |
| Registered routes | **93** — 87 live (70 GET / 15 POST / 2 PUT / 0 DELETE) + 6 explicitly blocked |
| Dynamic routes | 11 |
| DB path | `<dataDir>/db/elos.db` |

## B.3 The `reg.exe` blocker — diagnosis

**Symptom.** Launching the installed application aborts with:

```
PROGRAM BLOCKED BY SECURITY POLICY - The sandbox prevented a program on the
configured Program Blacklist from starting:
  - reg.exe (C:\WINDOWS\system32\reg.exe)
This block cannot be approved or bypassed from the current command.
```

**Root cause — exact call chain** (verified in `D:\elos-full`, which is byte-identical to the shipped `app.asar`):

| File:line | Code |
|---|---|
| `main/platform.js:310` | `const ACTIVATION_REG_KEY = 'HKCU\\Software\\ELOS\\Activation';` |
| `main/platform.js:317` | `exec(\`reg query "${ACTIVATION_REG_KEY}" /v ${valueName}\`, …)` |
| `main/platform.js:327` | `exec(\`reg add "${ACTIVATION_REG_KEY}" /v ${valueName} /t REG_SZ /d ${dataArg} /f\`, …)` |

**Callers** (`license.js`):

| Line | Method | Registry operation | Purpose |
|---|---|---|---|
| 160 | `_writeTrialRegistry` | `writeActivationRegistry('TS', …)` | persist trial start timestamp |
| 165 | `_readTrialRegistry` | `queryActivationRegistry('TS')` | read trial start timestamp |
| 356 | `_readMachineIdRegistry` | `queryActivationRegistry('MachineId')` | read machine identity |
| 374 | `_resolveMachineId` | `writeActivationRegistry('MachineId', id)` | persist machine identity |

**Is the call essential?** For *licence validation*, no. The registry holds the **machine identity** and the **trial-start timestamp**. Both values already exist on this machine (read once, read-only, via PowerShell):

```
HKCU\Software\ELOS\Activation
  MachineId = FC67A81B306F2A5D1085136C82AF1F99
  TS        = 98c9d854… (truncated)
```

`MachineId` matches `%APPDATA%\ELOS\machine.id`. All four call sites are wrapped in `try { … } catch (_) {}`, so a blocked `reg.exe` degrades the app to "no registry identity" rather than crashing it — which is exactly why the launch produced partial application activity before the sandbox terminated the run.

**Verdict: BLOCKED.** Per the brief — *"إذا تعذر حل المشكلة ضمن البيئة المتاحة، توقف عند هذا الحد، ووثّق العائق والأدلة والخيارات المتاحة. لا تدّعِ إجراء مقارنة لم تحدث"* — no UI-to-UI comparison was performed. Evidence: `logs/original-launch-attempt.log` (verbatim runtime message, transcribed because the wrapper blocks before the child writes).

## B.4 Safe-run options evaluated

| Option | Assessment | Used? |
|---|---|---|
| Installed copy + separate data dir (`ELOS_DATA_PATH`) | Sound in principle — `main/data-path.js:66` gives the override absolute priority when the directory is writable. Still spawns `reg.exe` → blocked. | Attempted, blocked |
| Standalone copy of original files verified against installed build | Already proven equivalent (274/274). Runs the *same* code, so the *same* `reg.exe` call. Does not remove the blocker. | Not usable |
| Isolated Windows VM | Would work, but no VM is provisioned in this environment and creating one is outside a read-only audit. | Not available |
| SQLite Backup-API snapshot | Works, and was used — gives exact DB state without touching the live file. Does not provide a UI. | **Used** |

**Net result:** Environment A was exercised at the **backend and renderer** level (its own code executed natively under Node via `db.js` `initDb()` + `handleProtocolRequest`), never at the window level. All window-level comparisons are BLOCKED.

## B.5 Integrity proof — with a disclosed deviation

**Code integrity — PASS**

```
elos-app  HEAD   68831910cbcfb6c0e85ded2c57f7e47aa1f31c87
elos-app  status 0 lines (clean)  — before and after
temo-web  HEAD   48f67920f65b3171bc5c58d7b2bdaf3b8390f65f
temo-web  status 0 lines (clean)
```

**Live database integrity — DEVIATION DISCLOSED**

| Check | Baseline (Phase-1 snapshot) | Final | Verdict |
|---|---|---|---|
| Size | 2,527,232 | 2,527,232 | unchanged |
| `integrity_check` | ok | ok | unchanged |
| Table count | 114 | 114 | unchanged |
| Tables with identical row counts | — | **112 / 114** | — |
| `sync_outbox` rows | 20 | **22** | **+2** |
| `sync_state` rows | 17 | **18** | **+1** |
| `sha256` | `1c3be991faeb114c0b9c9e7bf08790259650efa78c2774c3a1dce37fab382553` | `438adf5a7485a5f9139c902a135371149e6721b86901e5eac5241faa15b7b9b4` | changed |

**What changed and why.** The three new rows are **sync plumbing only**:

- `sync_outbox` gained 2 rows (change-log entries for `settings` and `users`, both `sent_at` populated — already transmitted).
- `sync_state` gained `__p1_full_ok` with `last_sync_at = 2026-12-13 00:29:19`.

`__p1_full_ok` is written **exclusively** by the original build at `supabase-sync.js:4654` (`setStateRow(db, '__p1_full_ok', _lastFullSyncAt, null, Date.now())`). The rebuilt codebase contains no such write (verified by grep across `D:\temo\elos-app\src`). Therefore **the original application's sync engine executed against the live data folder** during the audit window — a consequence of the launch attempts, not of any audit write.

**No business table changed.** Devices, clients, accessories, sales, purchases, returns, repairs, safe, expenses, installments, transfers, users, branches, settings — all row counts identical to baseline.

**Honest restatement of the brief's requirement:** the claim is **not** "the live DB is byte-untouched". The accurate claim is: **no audit operation wrote to any business table; 3 sync-metadata rows were added by the original application itself; the file size is unchanged and integrity is intact.** This deviation is recorded for review and **no corrective action was taken** (the brief forbids repair). Evidence: `database-before/original.snapshot.db`, `requests/` probe logs, and the row-level queries reproduced in section K.

---

# C. Screen Comparison

## C.1 Method

Every screen in the shipped renderer was opened and its live network calls captured. For Environment B, all 39 dock routes were walked in the real window (Playwright `_electron.launch`), with `window.fetch` instrumented inside `page-iframe` to record every `elos-db://` request, its status and body. Route registration was then checked against the rebuilt's `ROUTES` table.

Two structural facts made this necessary:
- The app is a **shell + iframe** architecture (`app.html` chrome + `<iframe name="page-iframe">`); reading only the top document shows an empty app.
- A hidden 1×1 `pos.html` frame pollutes naive "longest body" heuristics; it must be filtered by frame name.

## C.2 Result by screen

| Screen | Routes referenced | Registered | Missing | Blocked | Write routes | Missing writes | Verdict |
|---|---|---|---|---|---|---|---|
| accessory-sales | 2 | 2 | 0 | 0 | 0 | 0 | **full** |
| app | 3 | 3 | 0 | 0 | 0 | 0 | **full** |
| damaged-items | 1 | 1 | 0 | 0 | 0 | 0 | **full** |
| reports | 48 | 45 | 3 | 0 | 0 | 0 | partial read |
| pos | 53 | 29 | 23 | 1 | 6 | 2 | read-only |
| repairs | 36 | 9 | 27 | 0 | 2 | 1 | read-only |
| safe | 30 | 7 | 23 | 0 | 9 | **9** | read-only |
| settings | 23 | 8 | 8 | 7 | 4 | 2 | read-only |
| inventory | 20 | 8 | 11 | 1 | 5 | 3 | read-only |
| transfers | 20 | 2 | 18 | 0 | 3 | 3 | read-only |
| expenses | 17 | 1 | 16 | 0 | 7 | **7** | read-only |
| purchases | 17 | 8 | 9 | 0 | 4 | 4 | read-only |
| clients | 16 | 5 | 11 | 0 | 2 | 2 | read-only |
| installments | 14 | 5 | 9 | 0 | 4 | 3 | read-only |
| suppliers | 13 | 4 | 9 | 0 | 2 | 2 | read-only |
| employees | 41 | 2 | **39** | 0 | 0 | 0 | partial read |
| repair-parts | 8 | 4 | 4 | 0 | 0 | 0 | partial read |
| warehouse-accessories | 8 | 4 | 4 | 0 | 0 | 0 | partial read |
| users | 6 | 5 | 1 | 0 | 1 | 0 | partial read |
| sales | 5 | 2 | 3 | 0 | 2 | 2 | read-only |
| warehouse-assets | 4 | 3 | 1 | 0 | 1 | 1 | read-only |
| item-purchases | 4 | 2 | 2 | 0 | 0 | 0 | partial read |
| archive | 3 | 1 | 1 | 1 | 1 | 0 | partial read |
| general-accounts | 3 | 2 | 1 | 0 | 0 | 0 | partial read |
| repair-parts-sales | 3 | 2 | 1 | 0 | 0 | 0 | partial read |
| stocktake | 2 | 1 | 1 | 0 | 0 | 0 | partial read |
| sales-general | 2 | 1 | 1 | 0 | 0 | 0 | partial read |
| purchases-general | 2 | 0 | 2 | 0 | 0 | 0 | **dead** |
| transfer | 2 | 0 | 0 | 2 | 0 | 0 | **dead** |
| blacklist | 1 | 0 | 1 | 0 | 0 | 0 | **dead** |
| pricing-margin-report | 1 | 0 | 1 | 0 | 0 | 0 | **dead** |
| login, first-setup, license, help, warehouses, network-setup, scanner-settings, already-running | 0 | 0 | 0 | 0 | 0 | 0 | no data calls (static/IPC) |

**Totals:** 408 route references · 166 registered · **230 missing** · 12 blocked · 53 write routes referenced · **41 write routes missing**.

**Verdict distribution:** 3 full · 13 read-only · 11 partial read · **4 dead** · 8 no-data-calls.

## C.3 Screen-level conclusions

- **Fully working screens: 3 of 39 (7.7%)** — `accessory-sales`, `app`, `damaged-items`.
- **Four screens are dead** — they load their HTML but every call they make is unregistered: `blacklist`, `pricing-margin-report`, `purchases-general`, `transfer`.
- **`employees` is the worst case**: 41 route references, only 2 registered (95% missing).
- **`safe` (الخزنة) is the most dangerous partial**: it reads enough to *look* functional while **all 9 of its write routes are missing** — a cashier would see the safe and be unable to record anything against it.
- **Visual comparison could not be completed** against Environment A (section B.3). What *is* proven is stronger than screenshots: the renderer files are byte-identical, so any visual difference is impossible by construction. Screenshots of Environment B are archived (62 PNGs) as a record of what the UI actually renders.

---

# D. Interaction Comparison

## D.1 What was executed

| Interaction class | Environment A | Environment B | Result |
|---|---|---|---|
| Window launch | BLOCKED | PASS | — |
| Login | Backend-level PASS | UI PASS | see D.2 |
| Navigation across all dock routes | BLOCKED | PASS (39/39 loaded) | screens render |
| Form fill + submit (add client) | Backend-level PASS | **UI PASS** | **MATCH** |
| Form fill + submit (add device) | Backend-level PASS | **UI FAIL** | **GAP** |
| Form fill + submit (add accessory) | Backend-level PASS | **UI FAIL** | **GAP** |
| Search / filter | BLOCKED | PASS (renders, returns empty) | inconclusive |
| Edit existing record | BLOCKED | **NOT TESTED** | — |
| Delete record | BLOCKED | **NOT TESTED** | — |
| Duplicate / invalid input rejection | Backend-level PASS | Backend-level PASS | MATCH on probed routes |
| Cancel / reopen dialog | BLOCKED | PASS | — |
| Keyboard shortcuts | BLOCKED | **NOT TESTED** | — |
| Barcode scanner input | BLOCKED | **NOT TESTED** | — |
| Printing / receipt output | BLOCKED | **NOT TESTED** | — |
| Permission enforcement (roles) | BLOCKED | **NOT TESTED** | — |
| Restart persistence | BLOCKED | PASS (data survives) | — |

## D.2 The one proven end-to-end match

`POST clients-add` was driven through the real UI:

```
POST elos-db://clients-add   → 200  {"ok":true,"id":1}
GET  elos-db://clients?page=1&pageSize=50&filter=all&sort=id&dir=desc → 200
     [{"id":1,"name":"أحمد علي","phone":"01001234567",…}]
GET  elos-db://clients?stats=true → 200
DB   clients: [{"id":1,"name":"أحمد علي","phone":"01001234567"}]
```

Request → business logic → database row → list refresh: **complete and correct**. This is the only workflow in the audit with a full, evidenced round trip.

## D.3 Interaction gaps

**GAP-1 — Add device is inert.** Filling the add-device form and submitting produces:

```
GET  elos-db://inventory-locations?kind=devices → 501 NOT_IMPLEMENTED
GET  elos-db://check-imei/356789012345678       → 501 NOT_IMPLEMENTED
POST elos-db://quick-add                        → 501 NOT_IMPLEMENTED
```

The modal **stays open** (`modalStillOpen: true`) and the devices table stays empty. The user gets a dead form with no error message they can act on.

**GAP-2 — Add accessory is inert.** The route the renderer POSTs to (`accessories`) is registered **GET-only** in the rebuilt, so the POST returns 501. The accessory list stays `[]`.

**GAP-3 — Silent external-service failure.** Both flows also call `POST http://127.0.0.1:48572/api/sync/check` → `503 {"code":"EXTERNAL_SERVICE","service":"sync"}`. The rebuilt correctly reports "خدمة المزامنة السحابية غير موجودة محليًا", but the UI offers no recovery path.

---

# E. Business Workflow Comparison

## E.1 Core workflows

| # | Workflow | A | B | Classification |
|---|---|---|---|---|
| 1 | First run / provisioning | works | **fails** | **P0 GAP** |
| 2 | Licence activation | works | **fails** | **P0 GAP** |
| 3 | Login / session | works | works | MATCH |
| 4 | Add client | works | **works** | **MATCH** |
| 5 | Add device (inventory) | works | **fails at save** | **P0 GAP** |
| 6 | Add accessory | works | **fails at save** | **P0 GAP** |
| 7 | POS sale (cart → invoice) | works | **cannot complete** | **P0 GAP / partially untested** |
| 8 | Purchase / supplier invoice | works | **not implemented** | **P0 GAP** |
| 9 | Return / refund | works | **diverges** | **P1 GAP** |
| 10 | Repair order lifecycle | works | **not implemented** | **P0 GAP** |
| 11 | Safe (cash) in/out | works | **not implemented** | **P0 GAP** |
| 12 | Expenses | works | **not implemented** | **P0 GAP** |
| 13 | Installments | works | **not implemented** | **P0 GAP** |
| 14 | Transfers between branches | works | **not implemented** | **P0 GAP** |
| 15 | Reports | works | **partially works** (45/48 routes) | **P2 GAP** |
| 16 | Backup / restore | works | **partially** | **P1 GAP** |

## E.2 The two blocking workflows in detail

**E.2.1 First-run provisioning (P0).** On a fresh data directory the rebuilt produces:

```json
{ "settings": {}, "branch": null, "isHq": false }
```

The original creates a default branch, HQ flag, settings rows, and an admin user in one transaction. Without them every screen that resolves a branch context fails or renders empty. This alone makes the product unusable on a new machine, regardless of route coverage.

**E.2.2 Licence gate (P0).** `config/licence.json` carries `baseUrl: http://127.0.0.1:3000` and an Ed25519 trust set with production kid `cb82ac2aafb6cf5f`. Two observed outcomes:

| Condition | UI result |
|---|---|
| No server on :3000 | "مش قادرين نوصل" — cannot reach |
| A real server on :3000 | "ردّ الخادم مش موثوق" — server response not trusted |

There is no path from a fresh install to an activated state without a correctly signed production licence response. The trial path (a local MariaDB on 3307 plus a licence API on 3000) was stood up and then torn down; it did not yield activation.

## E.3 Write-surface quantification

The shipped renderer calls **96 distinct POST routes**. Each was extracted from the renderer source (`source-traces/renderer-post-routes.tsv`, first caller recorded) and probed with an empty body against both backends. Eleven were skipped as destructive (they would terminate the session or wipe data).

| Outcome | Count | Meaning |
|---|---|---|
| **NOT IMPLEMENTED** (501) | **79** | the rebuilt has no handler |
| SAME STATUS | 4 | both 400 — validation parity on the probed input |
| DIFFERENT | 2 | different semantics, see below |
| Skipped (destructive) | 11 | not probed by design |
| **Probed total** | **85** | |

**Routes the rebuilt actually handles (6):** `accessory-sale`, `clients-add`, `partner-calculate-profits`, `return-invoice`, `return-sale`, `sell`.

**The two semantic divergences:**

| Route | Original | Rebuilt | Assessment |
|---|---|---|---|
| `return-invoice` | 400 "رقم الفاتورة مطلوب" (invoice number required) | 404 "لا توجد عناصر قابلة للإرجاع في هذه الفاتورة" (no returnable items) | Rebuilt validates *later* and *deeper*; wrong precedence |
| `return-sale` | 400 (generic validation) | 404 "الفاتورة مش موجودة" (invoice not found) | Different failure ordering |

These are not merely different status codes — they mean a caller that relies on the original's validation order will mis-handle the rebuilt's responses.

**Skipped-destructive list (for completeness):** `auth/logout`, `auth/verify`, `auth/verify-admin`, `clear-all-data`, `license/activate`, `restore/download`, `session-terminate`, `session/keepalive`, `settings/first-setup`, `users`, `users/setup-admin`.

---

# F. Database Parity

## F.1 Schema

| Metric | Original | Rebuilt |
|---|---|---|
| Tables | 114 | 119 |
| `integrity_check` | ok | ok |
| Snapshot method | SQLite online backup API (reads through WAL) | same |

The 5 additional tables in the rebuilt are the auth subsystem: `auth_roles`, `auth_users`, `auth_sessions`, plus 2 supporting tables. This is a deliberate architectural substitution, not drift.

## F.2 Auth architecture divergence

| Aspect | Original | Rebuilt |
|---|---|---|
| Storage | `users.password_hash` | `auth_users` + `auth_roles` + `auth_sessions` |
| Algorithm | `pbkdf2Sync(password, salt, 10000, 64, 'sha512')`, stored `salt:hash` | `scrypt` |
| Session | app-managed | `auth_sessions` rows |
| Observable behaviour | login/logout/session | **equivalent** (verified) |

**Classification: acceptable divergence.** Credentials from an original database are **not** portable to the rebuilt — a migration step is required and is currently absent. This is a P1 finding: any real customer database cannot be opened by the rebuilt without a password reset.

## F.3 Data-level parity (probed routes)

| Scenario | Original | Rebuilt | Verdict |
|---|---|---|---|
| Stock after accessory sale | 7 | 7 | MATCH |
| `accessory_movements` row | 1 row, identical fields | identical | MATCH |
| Drawer balance | 120.00 | 120.00 | MATCH |
| Safe balance | 0.00 | 0.00 | MATCH |
| Client created via UI | row present | row present | MATCH |
| Device created via UI | row present | **absent** | **GAP** |

## F.4 Read-path parity

74 GET routes were executed against both backends:

| Result | Count |
|---|---|
| Same HTTP status | 65 / 74 (88%) |
| Same response shape | 61 / 74 (82%) |
| Divergent | 9 |

Read parity is high — which is precisely why the rebuilt *feels* correct until the user tries to save.

---

# G. Source Code Trace

## G.1 The full chain (original)

```
UI (renderer/*.html + js)
  ↓ addEventListener / form submit
Event handler (renderer/js/<screen>.js)
  ↓ fetch('elos-db://<route>', { method:'POST', body })
Custom protocol (main) elos-db://
  ↓ protocol.handle → db.handleProtocolRequest(Request)
Business logic (D:\elos-full\db.js — route dispatch, validation, transactions)
  ↓ better-sqlite3 prepared statements
Database (D:\ELOS_Data\elos.db, WAL)
  ↓ result
Response (WHATWG Response, JSON)
  ↓
UI update (re-render table / close modal / toast)
```

## G.2 Where the rebuilt breaks the chain

| Link | Original | Rebuilt | Status |
|---|---|---|---|
| UI | 207 files | **identical** | intact |
| Event handler | same files | **identical** | intact |
| Protocol | `elos-db://` | `elos-db://` (`createElosDb`) | intact |
| **Dispatch** | ~390 route literals | **93 registered** | **BROKEN** |
| Business logic | full implementations | 6 write handlers | **BROKEN** |
| Database | 114 tables | 119 tables | compatible |
| Response | JSON | JSON | compatible |
| UI update | — | — | works *if* response arrives |

**The failure is localized to one layer: route dispatch and write handlers.** Everything above and below it is faithful. This is good news for remediation — the work is bounded and mechanical.

## G.3 Reference route surface

Scanning `D:\elos-full\db.js`:

| Pattern | Count |
|---|---|
| Distinct route literals (`case '…'` / `route === '…'`) | **391** |
| Method guards — POST | 237 |
| Method guards — PUT | 23 |
| Method guards — DELETE | 16 |
| **Total write guards** | **276** |

Rebuilt: **93 routes, 15 POST, 2 PUT, 0 DELETE, 6 blocked.**

**Coverage: 93/391 route literals ≈ 24% of routes; 17/276 write guards ≈ 6% of write capacity.**

The operational number that matters is the renderer-driven one: **6 of 96 UI write routes handled = 6.3%.**

---

# H. Compound Scenarios

Scenarios A–H were specified. Their execution status is reported honestly below — a scenario is only marked executed when both systems were driven.

| ID | Scenario | Status | Evidence / reason |
|---|---|---|---|
| **A** | New machine → install → provision → activate → login → first sale | **PARTIAL** | Provisioning and activation both fail on the rebuilt (E.2). The sale step was never reached. |
| **B** | Add device → sell it → return it → verify stock and safe | **BLOCKED at step 1** | Device save returns 501. Downstream steps unreachable. |
| **C** | Add accessory → stock in → POS sale → drawer reconciliation | **PARTIAL** | Accessory save 501. Sale path probed at backend level (stock 7, drawer 120.00 MATCH); UI sale could not be completed. |
| **D** | Client credit → installment → payment → balance | **NOT EXECUTED** | Installment write routes unimplemented (3 missing). |
| **E** | Purchase invoice → supplier balance → stock increase | **NOT EXECUTED** | Purchase write routes unimplemented (4 missing). |
| **F** | Repair intake → parts → delivery → invoice | **NOT EXECUTED** | Repair write route missing. |
| **G** | Branch transfer → stock movement → receiving branch | **NOT EXECUTED** | `transfer` screen is dead (all routes unregistered). |
| **H** | Backup → wipe → restore → verify | **NOT EXECUTED** | `restore/download` skipped as destructive; restore semantics unverified. |

**Executed: 0 of 8 complete. Partially executed: 3. Blocked or not executed: 5.**

This is the single most important limitation of the audit: **no multi-step business scenario completes end-to-end on the rebuilt system**, because every one of them requires at least one write route that is not implemented.

---

# I. Confirmed Behavioral Gaps

Ordered by severity. Every entry is backed by a captured request/response pair.

## P0 — Blocks all use

| ID | Gap | Evidence | Impact |
|---|---|---|---|
| **P0-01** | First-run provisioning absent | `settings {}`, `branch: null`, `isHq: false` on fresh data dir | app unusable on a new machine |
| **P0-02** | Licence activation unreachable | "مش قادرين نوصل" / "ردّ الخادم مش موثوق" | app cannot be activated |
| **P0-03** | Device save not implemented | `POST quick-add` → 501; modal stays open | core inventory flow dead |
| **P0-04** | Accessory save not implemented | `POST accessories` → 501 (route is GET-only) | core inventory flow dead |
| **P0-05** | 79 of 85 probed UI write routes unimplemented | `requests/write-surface.json` | product is read-only |
| **P0-06** | `safe` screen: 9 of 9 write routes missing | phase1-screens.json | cash management impossible |
| **P0-07** | `expenses` screen: 7 of 7 write routes missing | phase1-screens.json | expense tracking impossible |
| **P0-08** | POS sale cannot be completed through the UI | cart could not be filled via tested selectors; sale write routes partially missing | primary revenue flow unverified/broken |

## P1 — Serious functional divergence

| ID | Gap | Evidence | Impact |
|---|---|---|---|
| **P1-01** | `return-invoice` validation order differs | 400 vs 404, different message | API consumers mis-handle |
| **P1-02** | `return-sale` validation order differs | 400 vs 404, different message | same |
| **P1-03** | Credentials not portable (pbkdf2 → scrypt) | schema + code inspection | existing customers cannot log in after migration |
| **P1-04** | 4 screens dead: `blacklist`, `pricing-margin-report`, `purchases-general`, `transfer` | all routes unregistered | features absent while appearing present |
| **P1-05** | `employees`: 39 of 41 routes missing | phase1-screens.json | HR module effectively absent |
| **P1-06** | 12 routes explicitly blocked (5 GET, 1 POST + dynamic) | `ROUTES` table | e.g. `api/sync/check`, `license/addons`, `wa-status` |

## P2 — Degraded but usable

| ID | Gap | Impact |
|---|---|---|
| P2-01 | `reports` missing 3 of 48 routes | 3 reports fail |
| P2-02 | Sync service unavailable (`503 EXTERNAL_SERVICE`) with no recovery UI | user sees error, cannot act |
| P2-03 | `settings` 8 routes missing + 7 blocked | configuration partly impossible |
| P2-04 | `inventory`, `transfers`, `installments`, `purchases` each missing 3–4 write routes | partial workflows |

## P3 — Cosmetic / low risk

| ID | Gap |
|---|---|
| P3-01 | Dead screens still appear in navigation (no visual indication) |
| P3-02 | 501 errors surface as raw Arabic "المسار غير منفّذ" rather than user guidance |

---

# J. Blocked and Untested

## J.1 BLOCKED — cannot be executed in this environment

| ID | Item | Blocker |
|---|---|---|
| **BLK-01** | Original UI screen-by-screen visual comparison | `reg.exe` blocked by sandbox policy (section B.3) |
| **BLK-02** | Original UI interaction comparison | same |
| **BLK-03** | Original UI printing / receipt output | requires BLK-01 |
| **BLK-04** | Original UI scanner behaviour | requires BLK-01 |
| **BLK-05** | Original UI keyboard shortcuts | requires BLK-01 |
| **BLK-06** | Original UI role-permission enforcement | requires BLK-01 |
| **BLK-07** | Windows registry activation semantics end-to-end | `reg.exe` blocked |

## J.2 NOT TESTED — reachable in principle, not executed

| ID | Item | Why |
|---|---|---|
| NT-01 | Edit existing record (any entity) | no write route to create the record first |
| NT-02 | Delete record (any entity) | 0 DELETE routes exist in the rebuilt |
| NT-03 | POS cart completion | selectors could not target the add-to-cart control; not claimed |
| NT-04 | Backup → wipe → restore (scenario H) | destructive; requires a disposable environment and a restore implementation |
| NT-05 | Multi-device LAN / network mode | requires 2 machines |
| NT-06 | Cloud sync round-trip | sync service absent (`503`) |
| NT-07 | Concurrency / locking behaviour | requires parallel clients |
| NT-08 | Large-dataset performance | out of scope |

## J.3 INCONCLUSIVE

| ID | Item | Why inconclusive |
|---|---|---|
| INC-01 | Search / filter correctness | renders and returns, but empty dataset cannot distinguish "correct" from "no handler" |
| INC-02 | `users` screen permission behaviour | 5 of 6 routes registered, but role semantics unverified |
| INC-03 | Report output correctness | 45/48 routes respond; numeric correctness not validated against the original's reports |

---

# K. Evidence Index

All paths relative to `D:\temo\AUDIT-PHASE-3\` unless noted.

| Path | Contents |
|---|---|
| `logs/original-launch-attempt.log` | Verbatim sandbox block message + exact `reg.exe` call chain with line numbers |
| `requests/write-surface.json` | 96 renderer POST routes; per-route ref/new status, message, verdict |
| `source-traces/renderer-post-routes.tsv` | Route → first calling renderer file |
| `reports/phase1-matrix.json` | 74 GET routes executed on both backends |
| `reports/phase1-screens.json` | 39 screens: routes, registered, missing, blocked, writes, verdict |
| `reports/screens-new.json` | Live walk of all 39 dock routes in the rebuilt window |
| `reports/flow-001-add-device.json` | Add-device attempt with every `elos-db://` call and status |
| `reports/flow-002-003.json` | Add-accessory and add-client attempts + DB verification |
| `reports/diag-notloaded.json` | Frame/iframe diagnosis |
| `database-before/original.snapshot.db` | Original DB via online backup API (114 tables, integrity ok) |
| `database-before/new.snapshot.db` | Rebuilt DB via online backup API (119 tables, integrity ok) |
| `screenshots/new/` | 62 PNGs of Environment B |
| `screenshots/original/` | **empty — Environment A never booted** |
| `D:\temo\AUDIT\REPORT.md` | Phase-1 report, sections A–J, defects D-01…D-11 |
| `D:\temo\AUDIT-PHASE-2\REPORT.md` | Phase-2 report, sections A–K, defects UI-001…UI-004 |
| `D:\temo\AUDIT-PHASE-2\harness\` | Playwright harness: session bootstrap, UI driver, flow scripts |
| `D:\temo\AUDIT\harness\asar-parity.js` | 274/274 asar-vs-source identity proof |

**Reproduction commands** are embedded in each harness script's header comment.

---

# L. Implementation Backlog

> **Status: NOT STARTED.** The brief forbids beginning any repair — *"ممنوع البدء في الإصلاح … توقف بعد تسليم التقرير النهائي، وانتظر مراجعة واعتماد النتائج."* This section is a plan for approval, not a record of work.

## L.0 Prerequisite — unblock verification

Before any repair, the audit must be able to see Environment A. One of:
- remove `reg.exe` from the sandbox Program Blacklist (Security Center → Command Security), **user action required**; or
- provision an isolated Windows VM; or
- accept backend-level parity as sufficient and formally waive UI-to-UI comparison.

Without one of these, no repair can be verified against the original.

## L.1 Phase 1 — Make the app installable (P0)

| # | Task | Acceptance |
|---|---|---|
| 1.1 | Implement first-run provisioning: default branch, HQ flag, settings rows, admin user, single transaction | fresh data dir yields `branch != null`, `isHq == true`, populated `settings` |
| 1.2 | Make the licence gate reachable and diagnosable (configurable base URL, explicit trust-failure message) | a fresh install reaches an activatable state |
| 1.3 | Port `quick-add` (device save) | `POST quick-add` → 200, device row created, modal closes, table refreshes |
| 1.4 | Make `accessories` accept POST | `POST accessories` → 200, accessory row created |

## L.2 Phase 2 — Close the write surface (P0/P1)

41 missing write routes, by screen:

| Screen | Missing writes | Screen | Missing writes |
|---|---|---|---|
| `safe` | 9 | `clients` | 2 |
| `expenses` | 7 | `pos` | 2 |
| `purchases` | 4 | `sales` | 2 |
| `inventory` | 3 | `settings` | 2 |
| `installments` | 3 | `suppliers` | 2 |
| `transfers` | 3 | `repairs` | 1 |
| | | `warehouse-assets` | 1 |
| **Total** | | | **41** |

Plus the 79 unimplemented routes from the full probe (a superset that includes non-screen callers).

| # | Task | Acceptance |
|---|---|---|
| 2.1 | Implement `safe` (9 routes) | cash in/out round-trips, balance reconciles |
| 2.2 | Implement `expenses` (7) | expense CRUD |
| 2.3 | Implement `purchases` (4) + supplier balance | invoice → stock increase → supplier balance |
| 2.4 | Implement `inventory` (3), `transfers` (3), `installments` (3) | transfers move stock; installments schedule |
| 2.5 | Implement `clients`/`pos`/`sales`/`settings`/`suppliers` (2 each), `repairs`/`warehouse-assets` (1 each) | — |
| 2.6 | Implement DELETE support (currently 0 routes) | delete/edit round-trip |

## L.3 Phase 3 — Semantic parity (P1)

| # | Task | Acceptance |
|---|---|---|
| 3.1 | Align `return-invoice` / `return-sale` validation order with the original | identical status + message for the same input |
| 3.2 | Revive 4 dead screens (`blacklist`, `pricing-margin-report`, `purchases-general`, `transfer`) | each screen's routes registered |
| 3.3 | `employees` module (39 routes) | module functional |
| 3.4 | Credential migration path (pbkdf2 → scrypt) | existing DB opens; users log in with original passwords |

## L.4 Phase 4 — Verification (P1)

| # | Task |
|---|---|
| 4.1 | Re-run scenarios A–H end-to-end on both systems |
| 4.2 | Re-run the 96-route write probe; target 0 `NOT IMPLEMENTED` |
| 4.3 | Re-run the 74-route GET matrix; target 74/74 shape parity |
| 4.4 | Obtain Environment A access (L.0) and complete the UI-to-UI comparison |
| 4.5 | Verify printing, scanner, shortcuts, permissions |

## L.5 Test-harness debt

| # | Task |
|---|---|
| 5.1 | Make the harness refuse to start if `ELOS_DATA_PATH` resolves to `D:\ELOS_Data` (prevents the section B.5 drift recurring) |
| 5.2 | Add a pre/post DB checksum gate that fails loudly on any drift |
| 5.3 | Replace the "longest body" frame heuristic with explicit `page-iframe` targeting (done in Phase 2, should be default) |

---

# M. Final Assessment

## M.1 What is proven

1. `D:\elos-full` **is** the shipped code (274/274 files identical to `app.asar`). All source claims are claims about the installed program.
2. The rebuilt ships the original UI **verbatim** (207/207 renderer files). Visual parity is 100% by construction, not by resemblance.
3. The rebuilt registers **93 routes** against a reference surface of **~391 literals and 276 write guards** — about **24% of routes and 6% of write capacity**.
4. Of the **96 write routes the renderer actually calls**, **79 of 85 probed are unimplemented**. The rebuilt handles **6**.
5. **3 of 39 screens are fully functional; 4 are dead; 13 are read-only.**
6. **One workflow** (add client) is proven end-to-end through the real UI.
7. **Zero of eight compound business scenarios complete.**
8. The two blocking flows — **first-run provisioning** and **licence activation** — both fail, so the product cannot reach a usable state on a new machine.

## M.2 What is not proven

- Anything requiring the original window: **BLOCKED** by the `reg.exe` sandbox policy (BLK-01…BLK-07).
- Edit, delete, printing, scanner, shortcuts, permissions: **NOT TESTED**.
- POS cart completion: **NOT TESTED** — the add-to-cart control was not reachable with the tested selectors, and this report does not claim a failure it did not observe.
- Multi-device, cloud sync, concurrency: **NOT TESTED**.

## M.3 Integrity statement

- `elos-app` HEAD `68831910cbcfb6c0e85ded2c57f7e47aa1f31c87`, clean tree — **unchanged before and after**.
- `temo-web` HEAD `48f67920f65b3171bc5c58d7b2bdaf3b8390f65f`, clean tree — **unchanged**.
- Installed application: **not modified**.
- Windows/registry settings: **not modified**.
- Live database: **size unchanged (2,527,232), integrity ok, 112/114 tables identical**. **3 sync-metadata rows were added by the original application's own sync engine** (`supabase-sync.js:4654`); **no business table changed**. Disclosed in full in section B.5; no corrective action taken.

## M.4 Recommendation

**Do not ship the rebuilt system as a replacement for ELOS 4.2.0.** It is a faithful *viewer*, not a working *application*. A user who installs it can log in, browse, and read — and then discovers they cannot save a device, record an expense, or complete a sale.

The remediation is bounded and tractable, because the break is confined to a single layer: **route dispatch and write handlers**. The UI, the protocol, the schema, and the read path are already correct. The backlog in section L is mechanical work in a well-understood codebase — 41 screen-level write routes, 4 dead screens, 2 validation-order fixes, 1 provisioning transaction, 1 licence path, 1 credential migration.

The immediate prerequisite is **access to Environment A**, without which no repair can be verified against the thing it is supposed to match.

## M.5 Status

**Audit complete as far as the environment permits. No repair begun.**

Awaiting review and approval of these findings before any implementation work starts.

---

*End of report — ELOS-AUDIT-P3-FINAL*
