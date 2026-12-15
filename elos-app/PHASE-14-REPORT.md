# PHASE 14 — the wiring, the money panel, the users screen

**Result: 163/163 green, exit 0. 46 of 46 boot routes registered, zero stubs.
The statement's ten fields read from the ported module, not recomputed.
One users table (`auth_users`), and the legacy `users` table is empty — not
disagreeing, absent. A seven-step working day runs on a real database and is
checked in SQL. Every seeded role lands on a real page file. Sixteen mutations,
sixteen caught, none survived.**

Five things in the brief needed correcting. They come first because a report
that buries them is arguing with the reader:

1. **`db/statement.js` does not exist in their tree.** `ls db/` has no such
   file. The code the brief names lives in `db.js:2200-2295`
   (`computeProfitStatement`, called by `dashboard-kpis` at `db.js:17876`) plus
   the SQL fragments in `db/stats.js:38-160` and the expense definitions in
   `db/stats.js:196-360`. That is what was ported. §2.
2. **The cashier *can* see cost in their app.** Their own template grants
   `cashier.resources.purchases = {read:true, write:true, delete:true}`
   (`db/middleware.js:203`), and `shortages` gates cost on exactly that
   (`db.js:29466`). My first t158 asserted the opposite — a behaviour their
   code does not have. The gate is now tested with a role that lacks the
   permission (`auditor`), and the cashier's `can_see_cost:true` is asserted
   as their behaviour, named. §3, §7.
3. **The home hero card «صافي حركة الخزينة الرئيسية اليوم» was blank, not
   zero.** `main-safe-balance` returned `{balance}` only; the renderer reads
   `today`/`yesterday` (`pages/home.html:2592-2599`) and returned early. Fixed
   by porting the `days`/`breakdown` branches of `db.js:32274`. This is the
   difference between "the field is wired" and "the screen shows a number". §2.
4. **The users screen calls three more routes than the brief lists**:
   `sessions`, `audit-log`, `api/network/current-config`. They only appeared
   once the screen was actually opened during boot — which is how they were
   found, and why the boot report was green before and red after. Registered
   (two served, one blocked by name). §3.
5. **`audit_log.user_id` is foreign-keyed to their `users` table**
   (`elos-schema.sql:137`), which we are forbidden to write. So an audit row
   we write cannot carry an `auth_users.id`; the FK rejects it. Reading joins
   `auth_users` best-effort and falls back to their own «النظام». Writing
   audit rows needs the FK relaxed — named, not done. §3, `KNOWN-GAPS.md`.

---

## 0. Gate — before and after

**Before this phase**, `npm test` was red: 144 tests, 5 failing (t74, t75, t93,
t95, t134). The cause was uncommitted partial phase-14 work already in the tree
(`statement.js`, `auth.js`, `db-views.js`, `elos-db.js`, timestamps 09:44–09:55).
It was driven back to 144/144 **before** any new work started. A red gate stops
the phase; it does not get carried.

Highest test number was **144**. This phase starts at **145** and ends at
**163**.

**After** — the final block:

```
# tests 163
# suites 0
# pass 163
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 248903.3918

── المحصلة: 163 اختبار · نجح 163 · فشل 0 ──
```

---

## 1. Every route their UI calls

### 1.1 The reconciliation

`tools/route-reconcile.js` scans `src/renderer` with the same three detectors
t74 uses — a literal `elos-db://route`, a helper call `api|apiFn|req|request('route')`,
and a template fetch `${base}/route` — then classifies each unregistered route
into exactly one of three kinds.

| | |
|---|---|
| routes their tree calls | **358** |
| we register | **58** |
| we do not | **300** |
| — not yet implemented | 260 |
| — blocked on a named external service | 32 |
| — not a route at all (print/export) | 8 |
| boot routes on `elos-db` | **46** |
| of them registered | **46** |
| of them stubbed | **0** |

The full table is `docs/route-reconciliation.md` (generated, not hand-edited).
Reasons are the three allowed kinds verbatim; there are no blank reasons and no
fourth kind.

**A note on the 300.** They are routes on screens that are not opened at boot
(reports, installments, partners, settings tabs, branch sync). They are
*counted and named*, not silently dropped — and t145 now asserts that by
running `build()` and comparing its rows to the file, because a test that only
reads the committed `.md` cannot see a generator that stopped emitting a row.
That was mutation **M14**, which survived the first run and is now caught.

### 1.2 The eleven stubs, wired

Each row: the `db.js` line the handler was ported from, the shape returned, the
test that pins it, and one on-screen value read from a `SELECT`.

| route | `db.js` | shape | test | on-screen value |
|---|---|---|---|---|
| `repair-parts-pos-sales` | 27816 | `{sales, totals, count…}` | t146 | `total_sales` 5200 · `total_profit` 1600 |
| `repairs` | 34405 | `{repairs, totals}` | t147 | delivered ticket paid 2600, parts 1800 |
| `purchases` | 10296 | rows / `{data, pagination}` | t148 | `total_cost` 9000 |
| `shift-closings` | 19735 | rows + `limit` | t149 | `sales_total` 11500 |
| `dashboard-alerts` | 18037 | `{alerts, totals}` | t150 | debt 12900 · late repairs 1 · shortages 1 |
| `drawer-wallets-balance` | 31876 | `{wallets, totals}` | t151 | cash wallet 10000 (non-zero) |
| `loyalty-summary` | 13329 | `{clients, totals}` | t152 | 100 points, min from settings |
| `money-transfers` | 28114 | rows + wallet names | t153 | commission 50 |
| `my-sales-target` | 22943 | `{target, achieved, pct}` | t154 | target 50000, achieved 17250, pct 35 |
| `reminders` | 18262 | rows | t155 | 1 reminder, filtered by status/date |
| `repair-parts-purchases` | 39883 | rows (supply movements only) | t156 | qty 10 · unit_cost 18 |

Line numbers are where the real SQL lives in `db.js` (from `docs/route-map.md`),
which is what was ported — not the line of the route's `if` for the routes that
delegate to helpers.

### 1.3 The three that delegate

| route | `db.js` | helper ported | where |
|---|---|---|---|
| `held-invoices` | 4203 | `getHeldInvoices` + items aggregation | `db-views.js` `heldInvoices` / `heldInvoiceDetail` |
| `held-settings` | 4203 (same block) | `getHeldSettings` | `db-views.js` `heldSettings` |
| `shortages` | 29460 | `shortageItems` + `stripCosts` | `db-views.js` `shortages` / `shortageSummary` |

t157 and t158 pin them, including the detail-by-id path and the cost gate.

### 1.4 Drawer wallets show a real ledger figure

t151 asserts the cash wallet is **10000**, not zero, and that the second wallet
is **0** rather than a copy of the first — the failure mode where a `LEFT JOIN`
without a wallet predicate doubles every row onto every wallet.

**S1 acceptance:** boot stub report has zero stubbed routes (46/46 registered);
the reconciliation covers all 358 with a reason from the three kinds; no blank
reasons.

---

## 2. The money panel

### 2.1 `src/main/statement.js` — what was ported

Ported from `db.js:2200-2295` (`computeProfitStatement`) and
`db/stats.js:38-160, 196-360`. Functions:

`computeStatement` · `statementQuery` · `saleAgg` · `EXPENSE_KEYS` ·
`OWNER_WITHDRAWAL_KEYS` · `safeExpenseWhere` · `ownerWithdrawalWhere` ·
`profitExpenseWhere`

Everything is one SQL statement per category, aggregated in SQL. `finalize()`
at their end subtracts `revenue − cost` in JS; here the subtraction is a column.
No money arithmetic in our code — t94 enforces it on `db-views.js`, and the
statement module follows the same rule by construction (it returns rows).

Two defects found and fixed while porting:

- CTE column references used `dev.rev` / `acc.rev` / `parts.rev` / `tr.rev`
  while the CTEs produce `revenue` — every query threw `no such column`.
- Margin rounding did not match theirs. Theirs is
  `ROUND(ROUND(net*1000.0/NULLIF(rev,0))/10.0, 1)`; a single `ROUND(…,1)` gives
  18.2 where they give 18.1. Matched.

### 2.2 The ten fields

| field | source |
|---|---|
| `cash.net` | `cash_ledger` in/out, SQL |
| `totals.gross_profit` | `statement.gross_profit` |
| `totals.operating_expenses` | `statement.operating_expenses` |
| `totals.gross_margin` | `statement.gross_margin` |
| `repairs.profit` | `statement.categories.repairs.profit` |
| `repairs.deferred` | delivered tickets − payments, SQL |
| `transfers.commissions` | `statement.categories.transfers.revenue` |
| `expenses.operating` | `statement.operating_expenses` |
| `trends.revenue_change_pct` | current vs previous window, SQL |
| `statement` | the whole object, not `null` |

### 2.3 The test

t159 seeds a ledger and asserts each of the ten against a literal **written in
the test file**, with the arithmetic shown in a comment block (devices
11500−9000=2500, accessories 120−54=66, parts 5200−3600=1600, repairs
2600−1800=800, revenue 19470, cogs 14454, gross 5016, net 3516, margin 18.1,
gross margin 25.8, deferred 1400, cash net 10000, change 100%). The function
under test produces none of those literals.

### 2.4 `docs/route-map.md`

Regenerated. `dashboard-kpis` is **موصول**, not partial. The
«ما أُوصِل جزئيًا» section is empty; the verdict counts are 40 موصول · 6 محجوب ·
0 بديل · 0 جزئيًا.

### 2.5 The screen

`artifacts/phase14/home.png` shows all four hero cards filled:
مبيعات اليوم 20,680 · ربح اليوم 3,854 · رصيد الخزينة 18,000 ·
**صافي حركة الخزينة الرئيسية اليوم +18,000** with «داخل 20,000 · خارج 2,000»
and «أمس: 0». Before the `days` branch was ported the fourth card was `--`.

**S2 acceptance:** a scan of `dashboard-kpis` returns no null in the ten; the
home screenshot shows صافي حركة الخزينة with every total filled; ten literals
are visible in the test file.

---

## 3. One users table

### 3.1 Their route, our table

`GET /users` is served by `ctx.auth.listUsers()` (`auth.js:453`), which selects
from `auth_users` joined to `auth_roles` and `employees`:

```
u.id, u.username, u.full_name AS display_name, r.name AS role,
u.is_active, u.last_login_at AS last_login, u.created_at,
u.employee_id, e.name AS employee_name,
COALESCE(u.branch_id,0) AS work_branch_id,
(SELECT b.name FROM branches b WHERE b.id = u.branch_id) AS work_branch_name
```

The mapping `display_name ← full_name` is the only rename; their column is
`display_name` on their `users` table, ours is `full_name` on `auth_users`.

### 3.2 Create / edit / delete

- `POST /users` → `adminCreateUser` (role resolved from `auth_roles`, never a
  hardcoded list)
- `PUT /users/:id` → `adminUpdateUser`; a password change goes through the same
  `scrypt` path as login (`hashPassword` + fresh salt)
- `DELETE /users/:id` → `adminDeleteUser`, which refuses deleting yourself and
  deleting the last admin

### 3.3 `user_permissions` untouched

No code path writes it. `GET /users/:id/permissions` returns the **role's**
template with `isCustom:false`; `PUT`/`DELETE` return **409**
`ROLE_BASED_PERMISSIONS` with an Arabic message naming the alternative (change
the role). t163 asserts the table still has zero rows after both calls.

### 3.4 Test

t160 creates a user through their own route, logs in as that user, finds the
row in the list with the right role and branch, deactivates it, and asserts the
login is refused. t163 covers the screen's other two tabs.

**S3 acceptance:** the Users screen lists every account that can log in,
including the first admin — `artifacts/phase14/users.png` shows three rows
(`owner` / مدير النظام, `manager` / مدير الفرع, `cashier` / كاشير), and
`auth_users` has exactly 3 rows while legacy `users` has **0**. No two tables
disagree because only one has rows.

---

## 4. One working day

`src/backend/day.js` (`DayBackend`) plus `tools/day-script.js` (`runDay`). The
same `runDay` is used by t161 and by `tools/seed-phase14.js`, so the screenshot
and the test are the same seven steps with the same constants.

The seven steps: open shift (1000) · sell device (11500, paid in full) · sell
accessory (2×40) · return the device · purchase stock (10×18) · record an
expense (250) · close the shift.

Afterwards t161 asserts, **in SQL**:

- treasury = Σ movements with sign = **−350** (11500 + 80 − 11500 − 180 − 250)
- closing `expected_cash` **650**, `cash_difference` **0**, `sales_total`
  **11580**, `withdraws_total` **11930**
- sales screen shows **0** rows (the only sale is returned) and **1** with
  `include_returned=true`
- the buyer exists with balance **0**
- accessories fell by 2 and rose by 10 ⇒ **18**; devices `in_stock` **1**
- Σ cash_ledger by sign == the treasury figure

**The mutation table inside the test**: 14 rows — seven skips and seven
one-unit amount shifts. Skipping any one of the seven steps, or moving any one
amount by a single unit, must make `check()` return a non-empty problem list.
It does, for all 14.

**S4 acceptance:** the test passes, and the mutation table shows it failing
when any step is skipped or an amount moves by one.

---

## 5. A real landing page for every role

`src/main/entry-page.js`, extracted from `main.js` so it is testable without
Electron:

- `pageFileFor(route)` → `<route>.html` then `pages/<route>.html`, else `null`
- `landingRoute(user, catalogue)` → walks `authz.gen.json.dock` in their order;
  requires the page key in `permissions.pages` (or `*`), the resource `read`
  (or `*`), **and** a file on disk
- `entryPage` → `app.html#<route>`; if nothing qualifies, `app.html#pos` plus a
  line on stderr naming the user — never a blank frame

Measured, and printed by the test:

```
admin   → home   (pages/home.html)
manager → home   (pages/home.html)
cashier → pos    (pos.html)
```

The cashier has both `home` and `sales` hidden by their template, so it lands
on `pos` — a named, real page. `index.html` and `cash.html` are permission keys
with no file, and `pageFileFor` returns `null` for both (asserted).

**S5 acceptance:** the cashier lands on a named real page and the test prints
which.

---

## 6. Mutations

`node tools/mutation-check.js` — each mutation edits one line of **our** code,
runs the named test, then restores the file and verifies its sha256 is
unchanged. M1–M8 are phase 13's, kept because they still run. M9–M16 are this
phase's; M9–M14 are the six the brief makes mandatory.

| # | mutation | guard | result |
|---|---|---|---|
| — | baseline, no mutation | all | green |
| M1 | `branch_id` ignored — `useBranch` always zero | branch binding (t143) | caught |
| M2 | permission check passes everyone | direct bridge call (t141) | caught |
| M3 | session expiry ignored | session expiry (t138) | caught |
| M4 | password verification accepts anything | password (t136) | caught |
| M5 | the gate serves without a session | no session (t137) | caught |
| M6 | `current-user-role` returns a fixed permission set | its shape (t140) | caught |
| M7 | fixed salt — same password, same hash | password (t136) | caught |
| M8 | logout does not destroy the session | logout (t139) | caught |
| **M9** | a stubbed route returns a plausible value instead of a query (`my-sales-target` → `{target:50000, achieved:0, pct:0}`) | seller target (t154) | caught |
| **M10** | a statement field recomputed from the CTE instead of read (`gross_profit: row.pr`) | the ten literals (t159) | caught |
| **M11** | the users route reads their `users` table instead of `auth_users` | created user can log in (t160) | caught |
| **M12** | the treasury equation skips the subtraction (`balance = flow_in`) | `main-safe-balance` (t90) | caught |
| **M13** | `entryPage` falls back blindly (no page-permission check) | every role lands on a permitted page (t162) | caught |
| **M14** | the reconciliation silently drops unregistered routes | reconciliation covers every route (t145) | caught |
| M15 | `shortages` passes cost to everyone (gate removed) | cost needs permission (t158) | caught |
| M16 | `held-invoices` returns an array where the type is an object | its shape (t157) | caught |

**16 mutations · 16 caught · 0 survivors.** Raw output:
`artifacts/phase14/mutation.md`.

M14 is worth a sentence: it **survived the first run**. The reason was that
t145 read the committed `docs/route-reconciliation.md`, so a generator that
stopped emitting rows still left a green test. t145 now runs `build()` and
compares its rows to the file. The test was fixed, not the mutation.

---

## 7. Tests added, and tests retargeted

**Added (19), all in `tests/phase14.test.js`:**

t145 reconciliation · t146 repair-parts-pos-sales · t147 repairs · t148
purchases · t149 shift-closings · t150 dashboard-alerts · t151
drawer-wallets-balance · t152 loyalty-summary · t153 money-transfers · t154
my-sales-target · t155 reminders · t156 repair-parts-purchases · t157
held-invoices/detail/settings · t158 shortages · t159 the ten literals · t160
a user created through their route · t161 the working day + 14 mutations ·
t162 landing page per role · t163 the users screen's other tabs

**Retargeted (11) — each named with its reason:**

| test | change | reason |
|---|---|---|
| t59 | declared count 144 → **163** | the count is declared per phase on purpose; this phase adds 19 |
| t72 | boot href `app.html` → `app.html#home` | S5: the app now lands on the user's entry page; the admin's is home |
| t74 | scanner gained 3 detectors + a named `held-invoices/detail` exception | routes are called through helpers and template strings, not only literals |
| t75 | stub example `purchases` → `damaged-items` | `purchases` is wired now and cannot serve as the stub example |
| t78 | "one row per boot route, no more" → "no invented rows" | the map is built from `ROUTES`, which now has 4 more routes than boot calls |
| t93 | `totals.profit` 3566 → **3458** | it now reads `statement.net_profit`; the old number was the section arithmetic, whose accessory cost ignores quantity |
| t95 | counter kind `unregistered` → `stub` | the dispatcher now counts an unregistered route as the stub it is |
| t134 | `auth_users` column list gained `employee_id` | phase 14 added the column in `provision()` for `my-sales-target` |
| t145 | doc-row counting across two tables; `build()` instead of the file | M14: a test that reads the artifact cannot see the generator break |
| t150 | debt literal 11500 → **12900** | `clientBalanceSQL` (`db.js:967`) includes repair-ticket balances; the fixture's ticket belongs to the same client (1400) |
| t158 | cashier premise corrected; `auditor` role added | their cashier template grants `purchases.read`; the gate is real but needs a role without it |

No test was widened to silence a defect. Two were *narrowed* in effect
(t145, t78) because the old assertions encoded facts that stopped being true.

---

## 8. The boot stub report, pasted

`artifacts/phase14/stub-report.json` — `distinct 54 · stubbed 4 · implemented 44
· blocked 6 · stubbedRoutes 0 · blockedRoutes 6`. The four `stub` entries are
preload bridge methods with no local implementation (`printBridge.getPrinters`,
`printBridge.onPrintError`, `authBridge.checkAppUpdate`,
`authBridge.deviceCheckin`) — not `elos-db` routes, and excluded by
`stubbedRoutes`.

| global | call | kind | count |
|---|---|---|---|
| elos-db | GET license/addons | blocked | 12 |
| elos-db | GET settings | implemented | 8 |
| elos-db | GET clients | implemented | 7 |
| elos-db | GET sales | implemented | 7 |
| elos-db | GET wa-status | blocked | 7 |
| elos-db | GET accessory-movements | implemented | 5 |
| elos-db | POST api/sync/check | blocked | 5 |
| elos-db | GET held-invoices | implemented | 4 |
| elos-db | GET repair-parts-pos-sales | implemented | 4 |
| elos-db | GET shift-closings | implemented | 4 |
| elos-db | GET accessories | implemented | 3 |
| elos-db | GET branch-scopes | implemented | 3 |
| elos-db | GET branches | implemented | 3 |
| elos-db | GET branches/current | implemented | 3 |
| elos-db | GET device-brands | implemented | 3 |
| elos-db | GET inventory | implemented | 3 |
| elos-db | GET repair-parts | implemented | 3 |
| elos-db | GET warehouses | implemented | 3 |
| elos-db | POST auth/verify | implemented | 3 |
| elos-db | PUT users/update-login | implemented | 3 |
| printBridge | getPrinters | stub | 3 |
| elos-db | GET dashboard-kpis | implemented | 2 |
| elos-db | GET dashboard-timeseries | implemented | 2 |
| elos-db | GET drawer-wallets-balance | implemented | 2 |
| elos-db | GET held-settings | implemented | 2 |
| elos-db | GET inventory-stats | implemented | 2 |
| elos-db | GET my-sales-target | implemented | 2 |
| elos-db | GET purchases | implemented | 2 |
| elos-db | GET repairs | implemented | 2 |
| elos-db | GET update-status | blocked | 2 |
| printBridge | onPrintError | stub | 2 |
| authBridge | checkAppUpdate | stub | 1 |
| authBridge | deviceCheckin | stub | 1 |
| authBridge | getAppVersion | implemented | 1 |
| authBridge | onLoginError | implemented | 1 |
| authBridge | onLoginSuccess | implemented | 1 |
| authBridge | sendLoginAttempt | implemented | 1 |
| elos-db | GET api/network/current-config | blocked | 1 |
| elos-db | GET audit-log | implemented | 1 |
| elos-db | GET branch-requests/incoming-count | blocked | 1 |
| elos-db | GET clients/top | implemented | 1 |
| elos-db | GET current-user-role | implemented | 1 |
| elos-db | GET dashboard-alerts | implemented | 1 |
| elos-db | GET health | implemented | 1 |
| elos-db | GET loyalty-summary | implemented | 1 |
| elos-db | GET main-safe-balance | implemented | 1 |
| elos-db | GET money-transfers | implemented | 1 |
| elos-db | GET reminders | implemented | 1 |
| elos-db | GET repair-parts-purchases | implemented | 1 |
| elos-db | GET repairs/kpis | implemented | 1 |
| elos-db | GET safe-transactions | implemented | 1 |
| elos-db | GET sessions | implemented | 1 |
| elos-db | GET shortages/summary | implemented | 1 |
| elos-db | GET users | implemented | 1 |

---

## 9. Invariants

| invariant | how it was checked | result |
|---|---|---|
| `config/baseline.ref.json` unchanged | sha256 | `3ad9a2f9…3f769c` — same as phase 13 |
| `src/db/schema` untouched | `git status` on the directory | 0 entries |
| `users` / `user_permissions` SQL identical | sha256 of each `CREATE TABLE` in the frozen dump | `users` `014b87f7…` · `user_permissions` `281c837d…`, unchanged |
| their tree byte-identical | `node tools/verify-vendor.js` | 207 files · 25,681,020 bytes · every file matches, none extra, none missing |
| zero network outside `src/net/` | `npm run check:network` | ✔ 33 files scanned, 0 violations |
| no money arithmetic in our code | t94 on `db-views.js`; statement returns rows | 0 violations |
| no new runtime dependency | `package.json` | `devDependencies: {electron}` only; the single diff is a `shots` script |
| every gate green | `npm test` | 163/163 |

---

## 10. What is still open, by name

- **`users/:id/permissions` writes return 409.** Per-user overrides are not in
  our model (role-based, phase 13) and `user_permissions` is not written.
- **Audit rows cannot be written with an author.** `audit_log.user_id` FKs
  their `users` table, which stays empty. Reading works; writing needs the FK
  relaxed — a schema change, out of this phase.
- **260 routes their tree calls are still unimplemented.** They are listed with
  a reason in `docs/route-reconciliation.md`; none is a boot route.
- **The two KPI *sections* (`sales.profit`, `accessories.profit`) still use
  section arithmetic**, not `stats.EXPR`'s quantity multiplication. Named in
  `KNOWN-GAPS.md`; the statement is correct and is what the hero cards read.
- **`purchase_attachments` and `repair_parts.is_active` do not exist** in their
  schema; the queries that would use them were rewritten and the divergence is
  commented in place.
