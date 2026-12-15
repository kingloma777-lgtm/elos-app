# PHASE 5.1 — the two invariants the screen now exposes, plus two screen corrections

No new table, no new column, no new dependency. One new field on one IPC channel (`openQtySeen`), one fallback rule in the ledger, and the screenshots moved out of `npm test`.

| | |
|---|---|
| full suite | **75 / 75** (was 71) |
| new tests | 4 — t29, t30, t35, t36 |
| `tests/returns.test.js` | 16 / 16 |
| `tests/ui.test.js` | 6 / 6 |
| `npm run shots` | 20 / 20 checks, 6 PNGs |
| `npm test` opens a window | **no** |
| baseline | unchanged (t22 green inside the suite) |
| mutations | 7 applied · **7 killed · 0 survived** |

---

## 0. The first answer: `BEGIN IMMEDIATE`, not deferred

`withTransaction` opens the transaction in write mode up front. The line, verbatim from `src/backend/tx.js`:

```
$ grep -n "BEGIN" src/backend/tx.js
5: * BEGIN IMMEDIATE ياخد قفل الكتابة من البداية، فمعاملتان متزامنتان تتراصّان
9:  conn.exec('BEGIN IMMEDIATE');
```

Line 9 is the code. The transaction takes the write lock at `BEGIN`, so two concurrent writers queue on the lock instead of racing to upgrade a read lock — and the loser, once it gets in, reads the *committed* balance and refuses on the domain rule. Section 3 shows what happens when that one word is changed to plain `BEGIN`.

---

## 1. PASS/FAIL

`node --test-reporter=tap tests/returns.test.js`

```
ok 1 - t15 إرجاع 1 من 3: المخزون +1، حركة واحدة، والاسترداد وحدة واحدة
ok 2 - t16 إرجاع آخر قطعة ثم طلب واحدة أخرى: رفض صريح بلا حركة ولا قيد
ok 3 - t17 طلب استرداد 999 على وحدة بـ 40: الاسترداد 40 والرسوم 0
ok 4 - t18 استرداد جزئي 30 على وحدة بـ 40: 30 خروجًا و10 رسومًا
ok 5 - t19 قيد الخروج على نفس wallet_id الذي دخل عليه البيع
ok 6 - t20 مجموع الحركات = الرصيد على الرف بعد المرتجعات أيضًا
ok 7 - t21 بيعة مكررة بنفس رقم الفاتورة والصنف: duplicate بلا كتابة
ok 8 - t22 t1..t14 ما زالت خضراء وخط الأساس لم يتغير
ok 9 - t23 طريقة دفع غير النقد تُرفض صراحةً قبل أي كتابة
ok 10 - t24 سعر الوحدة للاسترداد من المدفوع، لا من سعر الكتالوج
ok 11 - t25 سقف تراكمي: 10.00 على 6 وحدات لا تصير 10.02
ok 12 - t26 المرتجع رقمه RET-000001 والبيعة تبقى ACC-000001
ok 13 - t27 مرتجع يفشل بعد حجز الرقم لا يحرقه
ok 14 - t28 الدرج لا يصير سالبًا: استرداد أكبر من رصيد محفظته يُرفض بلا كتابة
ok 15 - t29 درجان يتسابقان: مرتجع واحد ينجح والآخر يُرفض، والرصيد لا يصير سالبًا
ok 16 - t30 السجلّان يتفقان: refund_amount على صف البيع = مجموع قيود الخروج لرقم RET-
# tests 16
# pass 16
# fail 0
```

`node --test-reporter=tap tests/ui.test.js`

```
ok 1 - t31 الواجهة لا تحسب مالًا ولا مخزونًا: الفحص الساكن يرفض الحساب
ok 2 - t32 بيع ثم مرتجع عبر معالجات IPC: القاعدة هي الحكم
ok 3 - t33 مرتجع مرفوض: نص خطأ الـbackend حرفًا، ولا كتابة
ok 4 - t34 أرقام الشاشات الثلاث من نفس المعالجات، بلا نافذة
ok 5 - t35 إرسال من شاشة قديمة: E_RETURN_STALE_VIEW ولا كتابة، والدرج يتحرك مرة واحدة
ok 6 - t36 يوم فارغ: الدفتر يعرض آخر يوم فيه حركة ويقول ذلك، لا صفحة بيضاء
# tests 6
# pass 6
# fail 0
```

`npm test`

```
# tests 75
# pass 75
# fail 0
── المحصلة: 75 اختبار · نجح 75 · فشل 0 ──
```

`npm run shots`

```
✓ electron خرج بالرمز 0
✓ capture.json موجود
✓ رقم فاتورة البيع من الشاشة
✓ رقم المرتجع من الشاشة
✓ البيع: الإجمالي 120.00
✓ البيع: الدرج 0.00 ← 120.00
✓ البيع: الرف 15 ← 12
✓ المرتجع: الاسترداد 40.00
✓ المرتجع: الدرج ينتهي 80.00
✓ المرتجع: الرف 12 ← 13
✓ الدفتر: الصافي 80.00
✓ الدفتر: الملخّص يسمّي الداخل والخارج
✓ الدفتر: التاريخ ظاهر على الشاشة
✓ الصور الست
✓ step1-setup.png ليست فارغة
✓ step2-sale-empty.png ليست فارغة
✓ step3-sale.png ليست فارغة
✓ step4-return-open.png ليست فارغة
✓ step5-return.png ليست فارغة
✓ step6-ledger.png ليست فارغة

── المحصلة: 20 فحص · نجح 20 · فشل 0 ──
   النسخة الدائمة: D:\elos-app\artifacts\phase5
```

---

## 2. t29 — two drawers, one release

**The setup.** One item (cost 25, price 40, 10 on the shelf). Two sales of 3 units each, both into wallet #1 — drawer 240, shelf 4. Then a legitimate withdrawal of 200, so the drawer holds **40**. Two returns of one unit each (40 each) are released at the same instant, on **two different sales**, into the **same wallet**. 40 + 40 > 40.

Two different sales, deliberately: two returns on the same sale would hit the new `E_RETURN_STALE_VIEW` guard from §5 first, and the drawer guard would never be exercised. The worker is `tests/fixtures/return-worker.js`; it opens its own connection, reads `availableToReturn` itself, announces `ready`, and waits for `go` — so both transactions start after both processes are connected. This is real concurrency between two SQLite connections, not two calls on one.

**What it asserts.**

| # | assertion | measured |
|---|---|---|
| 1 | exactly one success | `ok.length === 1` |
| 2 | exactly one rejection | `rejected.length === 1` |
| 3 | the rejection code | `E_RETURN_INSUFFICIENT_DRAWER` |
| 4 | the winner refunded | `40` |
| 5 | drawer after the winner | `0`, not `−40` |
| 6 | final balance | `0`, and `>= 0` |
| 7 | one `out` row, one return movement | `1` / `1` |
| 8 | shelf moved once | `4 → 5` |
| 9 | the loser burned no number | counter `1`, not `2` |

**It failed when I made the transaction deferred, and I fixed nothing in `returns.js`.** Changing `tx.js` line 9 to plain `BEGIN` and re-running:

```
not ok 15 - t29 — درجان يتسابقان: مرتجع واحد ينجح والآخر يُرفض، والرصيد لا يصير سالبًا
  error: |-
    كود الرفض: {"ok":false,"code":"ERR_SQLITE_ERROR","message":"database is locked","details":null}
    + actual - expected
    + 'ERR_SQLITE_ERROR'
    - 'E_RETURN_INSUFFICIENT_DRAWER'
```

That is the whole argument for `IMMEDIATE` in one line. A deferred transaction lets both connections take a read lock, both see 40, both decide the refund is affordable, and then the second one collides at the moment it tries to upgrade to a write lock — the caller gets a raw `database is locked` instead of a refusal it can explain to a cashier. With `IMMEDIATE` the second waits, gets in, reads 0, and refuses on the rule. The fix belongs in `tx.js`, and that is where I would put it if this ever regressed.

It also settles a fair objection: is the race real, or are the two workers quietly running one after the other? `database is locked` is only reachable if both transactions were open at the same time on two connections. The overlap is real; that is what M1 measured.

---

## 3. t30 — the two records agree

`accessory_movements.refund_amount` on the sale row and the `cash_ledger` `out` rows are two records of the same money. t30 pins them to each other **by the `RET-` number**, not by amount — two equal amounts would pass by luck.

Three stages on one sale of 3 × 40 = 120:

| stage | return | refund | fee | `sale.refund_amount` | `SUM(out)` for that `RET-` |
|---|---|---|---|---|---|
| أ | full | 40.00 | 0.00 | 40 | 40 |
| ب | partial, asked 25 | 25.00 | 15.00 | 65 | 25 |
| ج | full, last unit | 40.00 | 0.00 | 105 | 40 |

Then the closing assertions, which are the ones with teeth:

- **every `out` row names exactly one return** — `retNos.filter(n => note.endsWith(n)).length === 1` for each row. No cash row without a return number.
- **the per-number sums add up to the total** — `Σ outSum(retNo) === Σ all out amounts`. No row counted twice, no row left out.
- **the return movements agree with the drawer** — `|Σ paid_amount| on `type='return'` rows` equals the same 105.00.

The join key is the `RET-` number appended to the cash note in `createReturn`. That suffix is the only thing in the database that says *which* return a cash row belongs to; without it the two records can only be matched by guessing at amounts. That is exactly what mutation M5 removes, and t30 is what dies.

---

## 4. t35 — the screen must not write on a stale view

`return:submit` now accepts `{invoiceNumber, quantity, refundAmount, openQtySeen}`. The backend recomputes the open quantity **inside the transaction**, under the write lock, and compares it to what the caller says it saw.

The guard is not optional, and the reason is worth stating: **a guard that is bypassed by omitting a field is a disabled guard.** So `openQtySeen` is mandatory — missing, `null`, or non-numeric is `E_INVALID_INPUT` before any transaction opens. Every call site passes it explicitly: 19 in `tests/returns.test.js`, 8 in `tests/ui.test.js`, the worker, and `return:submit`. There is still exactly one write path.

**The test.** Sale of 3. The screen opens the invoice and sees `openQty = 3`. A return is then written through another path (direct `createReturn`, so the difference is the *view*, not the channel), leaving `openQty = 2` and the drawer at 80. The first screen then submits what it saw:

```
stale.error.code    === 'E_RETURN_STALE_VIEW'
stale.error.message contains '3' (what it saw) and '2' (what it is now)
stale.error.details === {saleId, seen: 3, available: 2}
```

and the snapshot is byte-identical before and after: same movements, same cash rows, same stock, same counter, same `refund_amount`. Then the drawer check: **one** `out` row of 40, balance 80 (120 − 40, once), shelf 8 (7 + 1, once), counter 1.

**Echoing a backend value back is not computing.** The renderer stores `d.openQty` from `return:lookup` into `seenOpenQty` and sends `openQtySeen: seenOpenQty` — an assignment and a round trip, no arithmetic. t31 stays green (it forbids `Number`, `toFixed`, `*`, `/`, `+`, `-`, `++`, `--` and `reduce` in the renderer), and t35 adds three static assertions so the echo cannot quietly become a derivation:

```js
assert.match(renderer, /seenOpenQty\s*=\s*d\.openQty/);       // stored from the lookup
assert.match(renderer, /openQtySeen\s*:\s*seenOpenQty\b/);    // sent back as-is
assert.strictEqual((renderer.match(/openQtySeen\s*:/g) || []).length, 1);  // one path only
```

The return screen was not otherwise touched: same fields, same layout, one more value carried.

---

## 5. t36 — the ledger opens on a day that has rows, and says which

The rule: open on **today**; if today has no rows, show the **most recent day that has rows**, and put the date on the screen rather than implying it.

`dayLedger` returns `{date, today, fallback, rows, totals, dp}`, and the presenter turns that into `dateLabel`:

```js
dateLabel: result.fallback === true ? `${result.date} — آخر يوم فيه حركة` : result.date
```

t36 walks the three cases:

| case | request | `date` | `fallback` | `dateLabel` |
|---|---|---|---|---|
| أ — only yesterday has rows | `{}` | yesterday | `true` | `«<yesterday> — آخر يوم فيه حركة»` |
| ب — explicit date | `{date: yesterday}` | yesterday | `false` | yesterday, no explanation |
| ب — explicit, empty day | `{date: '2000-01-01'}` | `2000-01-01` | `false` | `2000-01-01`, 0 rows |
| ج — today now has a row | `{}` | today | `false` | today |

Two things this pins down. The fallback is for the **default only** — a date the user asked for is never silently replaced, and an empty day stays empty rather than jumping somewhere else. And `fallback` is not decoration: it changes the label, so the screen cannot show yesterday's rows while looking like today's.

The badge is real on the window, not just in the payload — `npm run shots` now reads `ledger-badge` off the screen and asserts it is a `YYYY-MM-DD` date with no fallback suffix (today has rows in that scenario):

```json
"ledger": {
  "date": "2026-12-10",
  "net": "80.00",
  "summary": "داخل 120.00 · خارج 40.00 · الصافي 80.00 · 2 قيد"
}
```

---

## 6. Screenshots out of `npm test` — and what still runs headless

`npm test` no longer launches Electron. The evidence:

```
$ grep -rn "require('electron')\|--capture-steps" tests/
(none)
$ grep -rln "require('electron')\|--capture-steps" tools/
tools/shots.js
```

The split is by *what needs a window*, not by what is important:

| was t34 | now |
|---|---|
| spawn Electron, drive the DOM, assert the numbers off `capture.json` | **t34** in `tests/ui.test.js`: the same numbers, through the same IPC handlers, no window |
| six PNGs exist and are > 5000 bytes | **`npm run shots`** (`tools/shots.js`), 20 checks |

**Assertions that still run headless** (t34, every run of `npm test`): invoice number shape `ACC-\d{6}`, return number shape `RET-\d{6}`, sale total `120.00`, stock `15 → 12`, drawer `0.00 → 120.00`, refund `40.00`, fee `0.00`, return stock `12 → 13`, drawer after `80.00`, ledger rows `2`, net `80.00`, summary names both `داخل 120.00` and `خارج 40.00`, and the shared `app:state` agreeing (`stock 13`, `drawer 80.00`).

**Assertions that moved behind `npm run shots`**: the six files exist under those names, each is larger than 5 KB, `electron` exited 0, and the ledger badge is a rendered date with no fallback suffix.

So a headless box still fails the build on a wrong number, and only the pixels are optional. The trade is honest: if the renderer stopped painting, `npm test` would not notice; `npm run shots` would.

---

## 7. Mutation table

One broken behaviour at a time, applied alone, suite re-run, file restored. Script: `tmp/mutate51.js`.

| # | mutation | result | test that went red |
|---|---|---|---|
| M1 | `BEGIN IMMEDIATE` → `BEGIN` (deferred) | **killed** | t29 (and t22, via the sale race) |
| M2 | stale-view guard disabled (`if (false && seen !== available)`) | **killed** | t35 |
| M3 | `openQtySeen` made optional (missing field no longer throws) | **killed** | t35 |
| M4 | drawer guard disabled (`if (false && refund > balance)`) | **killed** | t28 · t29 · t33 |
| M5 | `RET-` number dropped from the cash note | **killed** | t30 |
| M6 | ledger never looks for the last day with rows | **killed** | t36 |
| M7 | `fallback` flagged even for an explicit date | **killed** | t36 |

**Nothing survived.** For the record, three of the seven are only caught by one test each, which is the point of writing them separately:

- **M1 is caught by t29 alone** among the return tests. It also reddens t22, because `t22` re-runs `slice.test.js` and the sale race there (t13) depends on the same `BEGIN` mode — the same defect surfacing on the other write path, which is reassuring rather than redundant.
- **M2 and M3 are caught by t35 alone.** No other test opens the same invoice twice.
- **M5 is caught by t30 alone.** Every other test reads `refund_amount` or the cash rows separately and would happily accept a cash row that belongs to no named return.
- **M4 is caught by three tests** (t28, t29, t33). t29 adds the concurrent case; it is not the only witness, and I am not claiming it is.

The one mutation I expected to be weak — M3, "make the field optional" — turned out to be caught cleanly: without the mandatory check, `Number(null)` is `0`, which never equals the real open quantity, so the request fails as `E_RETURN_STALE_VIEW` instead of `E_INVALID_INPUT`. It is still refused, but the contract (missing field is a caller bug, not a stale screen) is broken, and t35 asserts the code, not just the refusal.

---

## 8. Files changed

```
 M KNOWN-GAPS.md
 M artifacts/phase5/capture.json
 M artifacts/phase5/step6-ledger.png
 M package.json
 M src/backend/ledger.js
 M src/backend/returns.js
 M src/main/ipc.js
 M src/main/main.js
 M src/main/presenter.js
 M src/renderer/renderer.js
 M tests/returns.test.js
 M tests/ui.test.js
?? tests/fixtures/return-worker.js
?? tools/shots.js
?? PHASE-5.1-REPORT.md
```

What changed in each, in one line:

| file | change |
|---|---|
| `src/backend/returns.js` | `E_RETURN_STALE_VIEW` code; mandatory `openQtySeen`; in-transaction stale check; `· RET-…` appended to the cash note |
| `src/backend/ledger.js` | today → last-day-with-rows fallback, returns `today` and `fallback` |
| `src/main/presenter.js` | `dateLabel` |
| `src/main/ipc.js` | forwards `openQtySeen` |
| `src/main/main.js` | capture log reads `ledger-badge` (date visible on screen) |
| `src/renderer/renderer.js` | `seenOpenQty` echo; ledger badge uses `dateLabel` |
| `tests/returns.test.js` | t29, t30; `raceReturns`; 16 call sites pass the token |
| `tests/ui.test.js` | t34 rewritten headless; t35, t36; no Electron |
| `tests/fixtures/return-worker.js` | new — the racing return process |
| `tools/shots.js` | new — the capture, 20 checks |
| `package.json` | `"shots": "node tools/shots.js"` |

---

## 9. KNOWN-GAPS, in full

```
# KNOWN-GAPS

- `cash_ledger.shift_id` is NULL: entries are not attached to any shift, so a shift close will not include them. Blocked on auth/shifts.
- `cash_ledger.user_id` and `username` are NULL: blocked on auth. One UPDATE will backfill when auth lands.
- `branch_id` is the literal 1 everywhere. `currentBranchId()` falls back to 1 when `sync_control` is empty, so 1 is correct today, but it must move behind a single `branchId()` helper.
- Credit sales are not supported. When they are: reject a sale where `paid < total` and no client is set, because the original silently loses that difference.
- An accessory invoice has no header row. Total = SUM of `accessory_movements` rows sharing `invoice_number`. Multi-item invoices must decide the header question before any report is built on top.
- `invoice_counters` is keyed by `branch_id`. The seeded row relies on the column default.
- `accessories` has both `sell_price` and `sale_price`. `sell_price` is the reference; always write both identical; never rely on a `COALESCE` fallback.
- Only cash is a supported payment method: `walletTypeFor` rejects anything else with `ValidationError`. Card/transfer/bank need their own mapping and their own tests before they can be sold or refunded.
- A return row carries its own `RET-` number from `invoice_counters.type='return'`, and names the source `ACC-` invoice in `notes`. A return has no header row: its total is SUM of `type='return'` rows sharing the `RET-` number. Multi-item returns are not supported; the header question must be decided before any report is built on them.
- Safe withdrawal is not implemented. A refund larger than the drawer balance is rejected with `E_RETURN_INSUFFICIENT_DRAWER`; the original instead withdraws the shortfall from the safe and pays it out (db.js:8774-8800). Blocked on safe/shifts.
- Returns still have no idempotency key. What exists instead is a **view token**: `openQtySeen` is mandatory, and a return whose token no longer equals the open quantity recomputed inside the transaction is rejected with `E_RETURN_STALE_VIEW` and writes nothing. That catches a replay of a request that already succeeded on the same sale — the open quantity moved, so the token is stale. It is not at-most-once: a client that re-reads the invoice and submits again is making a second legitimate return. The original writes `return_request_keys` (db.js:8753) and rejects a replayed key with `E_DUPLICATE_RETURN_REQUEST`.
- A transaction that cannot get the write lock within `busy_timeout` (5000 ms) fails with the raw SQLite error `ERR_SQLITE_ERROR: database is locked`, not a domain code. That is fine for one cashier and one connection; it must become a retry with backoff, or a translated error, before two terminals write to the same file.
- `restock=false` (damaged return) is not supported: every return goes back to stock. The original records a damage entry instead, and the cost stays in P&L.
- The ledger never opens on an empty page: when today has no rows it falls back to the most recent day that has any, and says so on the date badge. Consequence: the rows on screen are not necessarily today's, so the badge is the only thing that says which day you are reading. A cashier who assumes "these are today's rows" is reading the wrong day whenever the shop has not sold anything yet.
```

Three entries are new this phase: the reconciled idempotency line (the view token is not an idempotency key, and I would rather say so than let the guard look like one), the `busy_timeout` surface (seen in M1), and the ledger fallback's trap. The safe-withdrawal entry is still there, untouched.

---

## 10. Open questions

1. **The view token protects the wrong party in one case.** `openQtySeen` stops a stale screen from writing. It does not stop a *retried* request: if the reply is lost after commit, the client re-reads (getting a fresh token), submits, and gets a second legitimate return. Closing that needs a request key, which needs a table — out of scope, and now written down in KNOWN-GAPS. Do you want it in the next phase, or after shifts?

2. **`busy_timeout` is a cliff, not a slope.** At 5 s the caller gets `database is locked`. In this slice the worst case is two returns, so it never happens; with a report running a long read it could. Translate it to `E_RETURN_BUSY` and retry, or leave it raw until there is a second terminal?

3. **The ledger fallback can hide a closed day.** A shop that has not sold anything since Tuesday opens the ledger on Tuesday's rows, labelled as Tuesday. That is honest, but it means "the ledger looks fine" is not the same as "today is fine". Should the badge turn a warning colour when `fallback` is true, rather than the current green? That is a styling decision, so I left it green and asked.

4. **t34 no longer proves the renderer paints.** It proves the numbers, and `npm run shots` proves the pixels — but nothing in `npm test` would notice a renderer that stopped rendering. If you want that in the build, the honest option is a headless DOM harness, which is a dependency this phase does not have. Worth it, or is "green numbers + a manual `npm run shots`" enough?

5. **`return:submit` still resolves the invoice number twice** (lookup, then submit). The stale guard now makes the second resolution safe — that was the open question from Phase 5, and this phase answers it. The remaining cost is one extra query per return. Leave it, or pass `saleId` from the lookup?
