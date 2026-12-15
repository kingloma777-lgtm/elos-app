# Independent parity verification — ELOS-FULL-PARITY-EXECUTION-01

Generated 2026-12-15 · scope: `D:\temo\elos-app` vs `D:\elos-full`.
Read-only against the original tree, the original database and `D:\ELOS_Backups`.

## 1. Isolation gate — PASSED before any write test

| Check | Result |
|---|---|
| `icacls D:\ELOS_Backups` | `LOMAUX\eslam:(OI)(CI)(DENY)(DE,WD,AD,WEA,DC,WA)` still active |
| ELOS/Electron processes before tests | none |
| Backup file count | 32 unchanged (last file 2026-12-13 01:53) |
| Original `D:\elos-full` source | no source diff; only its own `.workbuddy-ai/memory` notes |
| Harness data paths | `os.tmpdir()` + `mkdtempSync` in `harness/lib/boot-ref.js` and `boot-new.js` — no production path |
| UI verification data path | `ELOS_DATA_DIR=D:\temo\AUDIT-VERIFY\ui-data`, separate `--user-data-dir` |

Cause of the earlier breach is confirmed in `D:\elos-full\main\platform.js:139`
(`secondaryBackupLocations()` is hard-coded to `D:\ELOS_Backups` / `E:\ELOS_Backups`,
independent of `ELOS_DATA_PATH`) and `db.js:42864` (silent copy). The deny ACE
closes the write path; no file in the original backup folder was touched.

## 2. Backend comparative harnesses — all clean

14 harnesses rerun fresh against throwaway databases:
`asar · expenses · held-invoices · held-purchases · installments · misc-ops ·
pos-checkout · purchases-feed · purchases-writes · repair-writes · sales-ledger ·
sales-ops · shift-close · transfers`.

All 14 exited 0 with `differingResponses: []`, `differingSections: []` where
present, `statusMismatches: []` where present and `stateEqual: true` where
present. Raw log: `D:\temo\AUDIT-VERIFY\harness-results.log`.
Expected negative cases (`[DB] Error`, 500 `startsWith` on the reference side)
are part of the scenarios, not failures.

`repair-part-sale-parity.js` was excluded from this run because that route was
being implemented by a parallel session at the same time; its own evidence
file exists at `D:\temo\AUDIT\evidence\scenarios\repair-part-sale.json` and is
also clean (20 calls, zero differences). Total clean comparative harnesses
visible in this session: **15**.

## 3. Evidence-based parity map

`D:\temo\AUDIT-VERIFY\parity-map.json` and `PARITY-MAP.md`, generated from the
current `docs/route-reconciliation.md` plus only evidence files produced in
this verification run:

| Status | Count |
|---|---:|
| MATCHED (fresh comparative evidence) | 86 |
| UNVERIFIED (registered, no fresh comparative evidence) | 264 |
| BLOCKED (external service) | 23 |
| NOT_APPLICABLE (not a real route) | 9 |
| **Total** | **382** |

This deliberately does **not** claim full parity. A route is MATCHED only when
a clean harness actually exercised it; a unit test or a route name is not
enough.

## 4. Real UI sweep — 41/41 routes rendered

Drove the running Electron app over CDP, logging in through its own form:
`D:\temo\AUDIT-VERIFY\ui-verify.js` → `ui-verification.json` and 41 genuine
screenshots in `ui-shots\`.

- 41/41 registered SPA routes navigated and captured.
- 0 navigation errors, 0 runtime exceptions, 0 visible error banners,
  0 «قيد التنفيذ» markers.
- **Before the font fix:** 67 console errors — 38 documented 503 external-service
  calls, 14 font CORS/network failures, plus others.
- **After the fix (final sweep):** 41/41 captured, 0 exceptions, 46 console
  errors — **0 CORS, 0 404**. The remaining 46 are documented external-service
  responses (28 × `license/addons` 503, 15 × `wa-status` 503, 1 × `api/sync/check`
  503, 1 × `branch-sync/status` 501) and **1 genuine offline gap**: the vendored
  `settings.html` loads `qrcode-generator` from `cdn.jsdelivr.net`, which the
  network gate blocks. That library is absent locally (only a different,
  API-incompatible `qrcode` package is installed), so it is recorded rather
  than replaced with a fake.

## 5. Defect found and fixed — Arabic fonts never loaded

**Measured before:** `document.fonts.check('16px Tajawal') === false`; 14 CORS
errors such as `Access to font at 'app://assets/fonts/tajawal-arabic-700.woff2'
from origin 'app://elos' has been blocked by CORS policy`, plus `net::ERR_FAILED`.
Chromium does not allow cross-origin font requests for custom schemes at all,
so a CORS header alone cannot fix it.

**Fix (in `src/main/main.js`):**
1. `fontsCss()` now points at `app://elos/assets/fonts/...` — same origin as
   the page.
2. `protocol.handle('app')` maps only `/assets/fonts/...` under the `elos` host
   to `src/assets`; other `/assets/...` paths still resolve inside the vendored
   renderer (`src/renderer/assets`), so the logo/icon URLs were not broken.
3. `Access-Control-Allow-Origin` is emitted for the legacy `app://assets` host.

**Measured after:** `font.main === true`, `corsErrors: []`, no `404` on
`app://elos/assets/...`. Evidence: `D:\temo\AUDIT-VERIFY\font-check.json`.

**Regression gate:** `tests/font-loading.test.js` (t-FONT) boots Electron in an
isolated directory, seeds through the app's own auth module, logs in through
the UI, navigates to `repairs`, and asserts the font loads with zero CORS/404
errors. Registered in `tests/run.js`; declared count raised 754 → 755.

## 6. Disk-maintenance note

`D:` reached 100% usage while the full suite was running — the known leak of
generated `tmp/elos-*` directories documented in `tests/helpers.js` and
`KNOWN-GAPS.md`. Following the policy written in `tests/helpers.js` ("مَن يجد
tmp/ منتفخًا يحذف tmp/elos-* بلا خوف"), only generated `elos-*` directories
under `D:\temo\elos-app\tmp` were removed; no source, database, backup or
personal file was touched. Space went from 202 MB to about 3 GB free. 1,107
directories resisted deletion (locked/long paths) and remain, recorded in
`D:\temo\AUDIT-VERIFY\tmp-cleanup.log`.

## 7. Remaining gaps

- 264 registered routes have no fresh comparative evidence in this run — they
  are UNVERIFIED, not claimed complete.
- 23 routes are blocked on external services (network discovery, cloud sync,
  cloud backup, licensing transfer, updater, WhatsApp) and 9 are not routes.
- Gate 5 (multi-screen workflow parity), Gate 9 (printer/scanner hardware) and
  Gate 10 (packaged build) were not exercised in this verification pass.
- `D:\temo\AUDIT-VERIFY\ui-verification.json` still lists the documented 503
  calls; they are visible in the console but not as UI error banners.
