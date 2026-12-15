# PHASE 5.2 — stop clamping, show both caps, translate the lock

Three corrections. No new table, no new column, no retry loop, nothing computed in the renderer.

| | |
|---|---|
| full suite | **78 / 78** (was 75) |
| `tests/returns.test.js` | 17 / 17 (t17 rewritten, t37 added) |
| `tests/ui.test.js` | 8 / 8 (t38, t39 added) |
| `npm run shots` | 22 / 22 checks |
| mutations | 8 applied · **7 killed · 1 survived** (N7, and why) |
| baseline | unchanged (t22 green inside the suite) |
| new fields on `return:lookup` | `unitCap`, `invoiceCap` (+ text + label) |
| new error codes | `E_DB_BUSY` |
| renderer arithmetic | still none (t31 green) |

---

## 1. PASS/FAIL

`node --test-reporter=tap tests/returns.test.js`

```
ok 1 - t15 إرجاع 1 من 3: المخزون +1، حركة واحدة، والاسترداد وحدة واحدة
ok 2 - t16 إرجاع آخر قطعة ثم طلب واحدة أخرى: رفض صريح بلا حركة ولا قيد
ok 3 - t17 طلب استرداد 999 على وحدة بـ 40: رفض صريح بلا كتابة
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
ok 17 - t37 الحدّ من الجهتين: 30 رسوم، 999 رفض، 40 بلا رسوم، 40.0000001 بلا رفض
# tests 17
# pass 17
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
ok 7 - t38 سقفان من الـbackend: الوحدة 40 ثابتة، والفاتورة تنقص 120 ← 80
ok 8 - t39 القاعدة مشغولة: E_DB_BUSY للكاشير، لا ERR_SQLITE_ERROR، ولا كتابة
# tests 8
# pass 8
# fail 0
```

`npm test`

```
# tests 78
# pass 78
# fail 0
── المحصلة: 78 اختبار · نجح 78 · فشل 0 ──
```

`npm run shots` — 22 / 22, including the two new checks that read the caps off the screen:

```
✓ المرتجع: سقف الوحدة 40.00
✓ المرتجع: سقف الفاتورة 120.00
── المحصلة: 22 فحص · نجح 22 · فشل 0 ──
```

---

## 2. The clamp is gone

`pickRefund` returned `roundMoney(Math.min(maxRefund, requested), dp)` — a silent cut, taken from db.js:8558-8563. It is now `resolveRefund`, and the `Math.min` only survives for values that are *below* the cap.

| asked vs cap | before | now |
|---|---|---|
| `999` of `40` | refund 40, fee 0, **no complaint** | `E_RETURN_INVALID_AMOUNT`, nothing written |
| `30` of `40` | refund 30, fee 10 | refund 30, fee 10 — unchanged |
| `40` of `40` | refund 40, fee 0 | refund 40, fee 0 — unchanged |
| `40.0000001` of `40` | refund 40, fee 0 | refund 40, fee 0 — unchanged |

The rejection carries both numbers, and the details carry them as fields:

```
CODE: E_RETURN_INVALID_AMOUNT
MSG : مبلغ الاسترداد المطلوب (999) أكبر من سقف هذه الكمية (40) — عدّل المبلغ
DET : {"saleId":2,"requested":999,"cap":40,"quantity":1}
```

One direction only may reduce: `refund < maxRefund` is a fee, `refund == maxRefund` is free, `refund > maxRefund` does not exist.

**The epsilon, and where it actually had to go.** My first version rounded the request and *then* compared: `roundMoney(asked, dp) > maxRefund + eps`. Mutation N3 — replacing the comparison with strict equality — **survived**, which was the useful kind of failure: `roundMoney` had already erased `40.0000001` to `40`, so the epsilon was never consulted and the test was passing for the wrong reason. The comparison now runs on the amount as it arrived, before rounding:

```js
const askedRaw = Math.max(0, n);
const asked = roundMoney(askedRaw, dp);
const over = askedRaw > maxRefund + moneyEpsilon(dp);   // raw, not rounded
```

`moneyEpsilon(dp)` is half the smallest unit — `0.005` at two decimals, `0.0005` at three — so the margin follows the currency, not a constant. With the comparison moved, N3 dies.

---

## 3. Two caps, both from the backend

The screen used to show one cap: the cap for **all open quantity**. The backend caps for the **requested quantity**. On a 3-unit invoice, the cashier saw `120.00`, typed `120` for one unit, and the backend quietly paid `40` — which is exactly what made the clamp look reasonable.

`return:lookup` now returns both:

| field | meaning | before a return | after one unit returns |
|---|---|---|---|
| `unitCap` / `unitCapText` | cap for one unit | `40` / `40.00` | `40` / `40.00` |
| `invoiceCap` / `invoiceCapText` | cap for `openQty` | `120` / `120.00` | `80` / `80.00` |

Plus `unitCapLabel: 'سقف الوحدة'` and `invoiceCapLabel: 'سقف الفاتورة (كل المتاح)'`, so the two are labelled at the source rather than by the screen.

The renderer assigns two `textContent`s and computes nothing:

```js
$('ret-i-unit-cap').textContent = d.unitCapText;
$('ret-i-invoice-cap').textContent = d.invoiceCapText;
```

t31 stays green (no `*`, `/`, `+`, `-`, `Number`, `toFixed`, `reduce` in the renderer), and t38 adds static assertions that the two cells exist in `index.html` and are filled from `unitCapText` / `invoiceCapText` — the connection is checked, not assumed. The refund input's placeholder no longer carries a number: the cap for the quantity you type depends on what you type, and computing it in the renderer is forbidden. It reads `فارغ = سقف الكمية المطلوبة`, and the rejection message supplies the number when it matters.

From the running app (`artifacts/phase5/capture.json`):

```json
"open": { "openQty": "3", "unitCap": "40.00", "invoiceCap": "120.00", "drawer": "120.00" }
```

**One thing I had to strengthen.** t38's second case (full refund of one unit) leaves `remainingPaid` at exactly `80`, the same as `openQty × unitPrice`. Mutation N5 — computing `invoiceCap` from `totalQty` instead of `openQty` — **survived**, because the cumulative cap was masking it. I added a third case: a second sale where one unit is refunded only `10` of `40`, leaving `remainingPaid = 110` while `openQty × unitPrice = 80`. The correct answer is `80`; the bug would say `110`. N5 now dies.

---

## 4. `database is locked` is not an answer for a cashier

One function, `asBusyError`, in `src/backend/errors.js`:

```js
function asBusyError(err) {
  if (!isBusyError(err)) return err;
  return new BackendError(CODES.DB_BUSY,
    'القاعدة مشغولة بعملية أخرى — لم يُنفَّذ شيء. أعد المحاولة بعد لحظة.',
    { retryable: true, cause: String(err.message) });
}
```

It recognises the raw shape (`errcode 5`, `ERR_SQLITE_ERROR`, `database is locked`) and the mapped one (`DbError` code `BUSY`), reading `errcode` first because matching on message text alone is fragile.

It is applied at **two** boundaries, both of which needed it:

1. **`withTransaction`** — including `BEGIN IMMEDIATE` itself, which was outside the `try`. That is not a detail: when the lock is held by someone else, `BEGIN` is precisely the statement that fails, so the one path that actually hits a busy database was the one path with no handler.
2. **`failure()` in `src/main/ipc.js`** — the last thing before the envelope leaves the main process, so nothing raw can reach the renderer even from a path that never opens a transaction.

**No retry.** The message tells the cashier to try again, `details.retryable` marks the error as safe to repeat, and nothing loops.

t39 holds the write lock from a second connection and calls `return:submit`:

| assertion | result |
|---|---|
| `ok` | `false` |
| `error.code` | `E_DB_BUSY` |
| `error.message` matches `/ERR_SQLITE_ERROR\|database is locked\|SQLITE_BUSY/i` | **no** — it is the Arabic sentence |
| `error.details.retryable` | `true` |
| movements, cash rows, stock, `returned_quantity`, `RET-` counter | unchanged |
| the same request after the lock is released | succeeds, `RET-000001`, `40.00` |

That last row matters: a failed `BEGIN` must not leave the connection inside a phantom transaction, and the retry proves it doesn't.

The test shortens `busy_timeout` to 300 ms **for its own database** (`new AppDatabase({..., busyTimeout: 300})`) so the suite does not sit for five seconds. Same code path, same error, shorter wait.

---

## 5. Mutation table

One broken behaviour at a time, applied alone, suite re-run, file restored. Runner: `tmp/mutate52.js` (it also normalises line endings — `errors.js` and `money.js` are CRLF from earlier phases, and a `\n` anchor silently matches nothing there).

| # | mutation | result | test that went red |
|---|---|---|---|
| N1 | clamping restored: over-cap silently cut to the cap | **killed** | t17 · t37 |
| N2 | no clamp and no refusal: the asked amount is paid (`999` → `999`) | **killed** | t17 · t37 |
| N3 | strict equality, no currency epsilon | **killed** | t37 |
| N4 | `unitCap` computed for all open quantity (both caps identical) | **killed** | t32 · t34 · t38 |
| N5 | `invoiceCap` computed from `totalQty` instead of `openQty` | **killed** | t38 |
| N6 | `asBusyError` disabled — the raw error passes through | **killed** | t39 |
| N7 | inner translation removed: `BEGIN` back outside the `try` | **survived** | — |
| N8 | fee forced to `0` (the difference silently absorbed) | **killed** | t18 · t30 · t37 |

**One survived: N7.** Removing the translation from `withTransaction` changes nothing observable, because `failure()` translates the same error a few frames later. I checked the reverse direction too — disabling `failure()` instead, leaving only the transaction wrapper — and t39 still passes (`ok 8`, 8/8). Each boundary is individually sufficient for this path.

I kept both anyway, and I would rather say why than hide it behind a green table: the IPC boundary must not depend on every future write path remembering to go through `withTransaction`. If you would rather have exactly one place, delete the `failure()` call and N7 becomes a killer — at the cost of letting a raw SQLite error out of any path that doesn't use the wrapper.

Two of the eight were only killed after I fixed something the first run exposed:

- **N3** survived because my first epsilon was dead code (comparison after rounding). Fixed in `resolveRefund`.
- **N5** survived because the fixture masked it (`remainingPaid` equalled `openQty × unitPrice`). Fixed by adding the partial-refund case to t38.

Both are worth stating plainly: the first version of this phase would have shipped a test that could not fail.

---

## 6. Does any test now assert a fee the operator did not intend?

**No.** Every fee assertion in the suite follows a `refundAmount` the caller typed explicitly:

| test | typed | cap | refund | fee | intended? |
|---|---|---|---|---|---|
| t18 | `30` | 40 | 30 | **10** | yes — the cashier chose to keep 10 |
| t30 (ب) | `25` | 40 | 25 | **15** | yes |
| t37 (أ) | `30` | 40 | 30 | **10** | yes |
| t38 (partial) | `10` | 40 | 10 | **30** | yes |
| t37 (ج) | `40` | 40 | 40 | 0 | yes — at the cap |
| t37 (د) | `40.0000001` | 40 | 40 | 0 | yes — below the smallest unit |
| t25 (six returns) | — | shrinking | full cap each time | 0 | yes — absent request means the cap |

The old t17 was the only test that relied on the clamp (`999` → refund `40`, fee `0`), and it now asserts the rejection instead. There is no test whose fee is a by-product of the code deciding for the cashier.

One residual, stated rather than glossed: the epsilon means a request up to half a minor unit above the cap is treated as the cap. In t37 (د) the customer asked `40.0000001` and receives `40.00` — a difference of `0.0000001`, which no currency can represent. That is the only remaining place where the amount paid can differ from the amount typed, and it is bounded by design at less than half a cent. The alternative — strict equality — would reject a request that is, in every representable sense, exactly the cap.

---

## 7. Files changed

Phase 5.1 was never committed, so the working tree carries both phases. The 5.2 diff is:

```
 M src/backend/errors.js        E_DB_BUSY, isBusyError, asBusyError
 M src/backend/money.js         moneyEpsilon(dp)
 M src/backend/returns.js       resolveRefund; unitCap + invoiceCap
 M src/backend/tx.js            BEGIN guarded; both catch paths translate
 M src/main/ipc.js              failure() translates as the last boundary
 M src/main/presenter.js        unitCapText, invoiceCapText, labels
 M src/main/main.js             capture reads both cap cells
 M src/renderer/index.html      one cap row -> two labelled rows
 M src/renderer/renderer.js     two assignments; placeholder without a number
 M tests/returns.test.js        t17 rewritten, t37 added
 M tests/ui.test.js             t38, t39 added; harness takes busyTimeout
 M tools/shots.js               asserts both caps off the screen
 M KNOWN-GAPS.md                clamp entry added, busy entry rewritten
 M artifacts/phase5/*.png       regenerated (step4 shows both caps)
 M artifacts/phase5/capture.json
?? PHASE-5.2-REPORT.md
```

Still uncommitted from 5.1, untouched by this phase: `src/backend/ledger.js`, `package.json` (the `shots` script), `tests/fixtures/return-worker.js`, `tools/shots.js`, `PHASE-5.1-REPORT.md`.

| file | change |
|---|---|
| `src/backend/returns.js` | `pickRefund` → `resolveRefund` (reject over cap, no clamp); `unitCap` + `invoiceCap` in the lookup; rejection carries `{requested, cap, quantity}` |
| `src/backend/money.js` | `moneyEpsilon(dp)` = half the smallest unit |
| `src/backend/errors.js` | `E_DB_BUSY`; `isBusyError` / `asBusyError` |
| `src/backend/tx.js` | `BEGIN` moved inside a guarded block; both catch paths translate |
| `src/main/ipc.js` | `failure()` translates as a last boundary |
| `src/main/presenter.js` | `unitCapText`, `invoiceCapText`, both labels |
| `src/renderer/index.html` | one cap row → two labelled rows |
| `src/renderer/renderer.js` | two `textContent` assignments; placeholder carries no number |
| `src/main/main.js` | capture reads both cap cells |
| `tests/returns.test.js` | t17 rewritten; t37 added |
| `tests/ui.test.js` | t38, t39 added; harness takes `busyTimeout` |
| `tools/shots.js` | asserts both caps off the screen |

`src/backend/money.js` and `src/backend/errors.js` are CRLF (unchanged by this phase — they were written that way earlier); every file touched here is internally consistent, and the mutation runner now accounts for the difference.

---

## 8. KNOWN-GAPS, in full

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
- The refund cap is a hard limit, not a rounding target. Asking for more than `unitPrice × quantity`, bounded by what is left of the paid amount, is rejected with `E_RETURN_INVALID_AMOUNT`, and the message carries both numbers: what was asked and the cap for that quantity. Asking for less is allowed and the difference is recorded as `return_fee`. The original clamps silently (`Math.min` in `pickRefund`, db.js:8558-8563), so it never refuses and the cashier never learns the amount was cut. Consequence: a goodwill refund above the cap — a price adjustment, compensation — has no path in this slice. It needs its own adjustment entry, not a bigger return.
- Safe withdrawal is not implemented. A refund larger than the drawer balance is rejected with `E_RETURN_INSUFFICIENT_DRAWER`; the original instead withdraws the shortfall from the safe and pays it out (db.js:8774-8800). Blocked on safe/shifts.
- Returns still have no idempotency key. What exists instead is a **view token**: `openQtySeen` is mandatory, and a return whose token no longer equals the open quantity recomputed inside the transaction is rejected with `E_RETURN_STALE_VIEW` and writes nothing. That catches a replay of a request that already succeeded on the same sale — the open quantity moved, so the token is stale. It is not at-most-once: a client that re-reads the invoice and submits again is making a second legitimate return. The original writes `return_request_keys` (db.js:8753) and rejects a replayed key with `E_DUPLICATE_RETURN_REQUEST`.
- `database is locked` no longer reaches the caller. SQLite's `SQLITE_BUSY` is translated to `E_DB_BUSY` by one function, `asBusyError` (`src/backend/errors.js`), applied at the transaction boundary (including `BEGIN` itself) and again when an error leaves the main process, so nothing raw crosses into the renderer. There is **no retry**: the cashier reads a message and submits again. The `E_DB_BUSY` code and `details.retryable` exist so a retry with backoff can be added in one place later. Until then, a write that loses the lock is a write that did not happen — and the caller has to know to repeat it.
- `restock=false` (damaged return) is not supported: every return goes back to stock. The original records a damage entry instead, and the cost stays in P&L.
- The ledger never opens on an empty page: when today has no rows it falls back to the most recent day that has any, and says so on the date badge. Consequence: the rows on screen are not necessarily today's, so the badge is the only thing that says which day you are reading. A cashier who assumes "these are today's rows" is reading the wrong day whenever the shop has not sold anything yet.
```

**Two entries changed meaning this phase.** The clamp entry is new — there was nothing in KNOWN-GAPS about it, because the clamp was undocumented behaviour rather than a stated gap; it now records what replaced it and what that costs (no goodwill refund above the cap). The `busy_timeout` entry changed from "a raw SQLite error escapes" to "it is translated, and there is still no retry" — the gap moved from *presentation* to *behaviour*, which is a smaller gap but a real one.

---

## 9. Open questions

1. **The cap is now absolute, including for goodwill.** A shop that wants to refund more than the unit price — a price drop the next day, a compensation — has no path; the return screen will refuse. Do we want an explicit "adjustment" entry (its own movement type, its own approval), or should a return carry an override flag that only a manager can set? Both are bigger than a field, which is why I stopped here.

2. **`unitCap` is capped by `remainingPaid`, which can make it smaller than the unit price.** On a sale with prior partial refunds, one unit's cap can legitimately read `12.50` instead of `40.00`. That is correct — you cannot refund money you already paid back — but it looks wrong to a cashier who knows the item costs 40. Should the screen explain *why* (a note when `unitCap < unitPrice`), or is the number alone enough?

3. **No retry means the cashier does the retrying.** With one terminal and one connection this will essentially never fire; the first time it does, the cashier sees an Arabic sentence and a submit button. When the retry lands, should it be inside `withTransaction` (transparent, bounded attempts) or at the IPC boundary (one place, but the caller waits)? I built the error code so either is a small change.

4. **The rejection message names the cap but not the quantity.** It reads "…the cap for this quantity (40)". When `quantity` is 3 and the cap is 120, the number is unambiguous; when it is 1, it repeats what the unit cap already says. Should the message spell out `3 × 40 = 120`, or is that the presenter's job and therefore a formatted string on the error?
