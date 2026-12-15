# PHASE 4 — Accessory sale return (vertical slice #2)

**Verdict:** 63/63 green (`npm test`). Returns suite 10/10, slice suite 18/18. `baseline.ref`
unchanged: 112 tables · 75 FKs · 350 indexes · 514 triggers · 2 views · sqlHash `fbec7703…1b589a6c`.
No new table, no new column. Two commits: `9c99c47` (carry from 3.1), `9978088` (the return + duplicate guard).

## 0. Carry from 3.1

- **`MONEY` is deleted.** Not deprecated, not aliased. `grep -rn MONEY src/` returns only
  `DEFAULT_MONEY_DP` — and that constant is gone too: the only decimal counts left are the rows of
  the `CURRENCY_DP` table. `grep -rn "Math.round\|\* 100\|10 \*\*" src/backend/` returns exactly two
  lines, both inside `money.js`. `roundMoney(x, dp)` now **requires** `dp` and throws `TypeError`
  without it, because a rounding function with a default of 2 is the same bug with a longer fuse.
- **`src/backend/money.js`** — `moneyDp(db)`, `moneyDpFor(code)`, `moneyScale(dp)`, `roundMoney(x, dp)`,
  `CURRENCY_DP`, `COUNTRY_CURRENCY`.
- **`src/backend/wallets.js`** — `ensureWalletId(db, type, id)`, `defaultWalletId(db, type)`,
  `walletTypeFor(method)`.
- **`src/backend/tx.js`** — `withTransaction(conn, fn)`, so the return path did not copy `_tx`.
  `SliceBackend._tx` delegates to it; behaviour identical (t13 still passes).
- **KNOWN-GAPS** gains the cash-only line, plus four gaps this phase exposed (below).
- **t23** asserts `walletTypeFor('card')` throws `E_INVALID_INPUT` and that a sale with
  `paymentMethod: 'card'` writes no movement, no cash row, no wallet, and leaves stock at 10.

## 1. PASS / FAIL per test

Command: `node --test-reporter=tap tests/returns.test.js`

```
ok 1 - t15 — إرجاع 1 من 3: المخزون +1، حركة واحدة، والاسترداد وحدة واحدة
ok 2 - t16 — إرجاع آخر قطعة ثم طلب واحدة أخرى: رفض صريح بلا حركة ولا قيد
ok 3 - t17 — طلب استرداد 999 على وحدة بـ 40: الاسترداد 40 والرسوم 0
ok 4 - t18 — استرداد جزئي 30 على وحدة بـ 40: 30 خروجًا و10 رسومًا
ok 5 - t19 — قيد الخروج على نفس wallet_id الذي دخل عليه البيع
ok 6 - t20 — مجموع الحركات = الرصيد على الرف بعد المرتجعات أيضًا
ok 7 - t21 — بيعة مكررة بنفس رقم الفاتورة والصنف: duplicate بلا كتابة
ok 8 - t22 — t1..t14 ما زالت خضراء وخط الأساس لم يتغير
ok 9 - t23 — طريقة دفع غير النقد تُرفض صراحةً قبل أي كتابة
ok 10 - t24 — سعر الوحدة للاسترداد من المدفوع، لا من سعر الكتالوج
# tests 10
# pass 10
# fail 0
```

Command: `node --test-reporter=tap tests/slice.test.js` — carried from phase 3, untouched in behaviour:

```
ok 1 - t2 — مجموع حركات الصنف = الرصيد على الرف
ok 2 - الخطوة 2 — إدخال المخزون يزيد الرصيد ويكتب حركة قبل/بعد
ok 3 - t1 — المخزون قبل − 3 = المخزون بعد
ok 4 - t3 — إجمالي الفاتورة = مجموع (الكمية × سعر الوحدة) بمنزلتين
ok 5 - t6 — تشغيل الشريحة مرتين: فاتورتان والمخزون −6 (حتمية لا تكرار)
ok 6 - الخطوتان 3 و4 — حركة البيع سالبة وتحمل رقم الفاتورة، والرصيد يُرفض عند النقص
ok 7 - t4 — رصيد الدرج = مجموع قيود النقد
ok 8 - الخطوة 5 — قيد نقدي بإجمالي الفاتورة، ومرجعه رقم الحركة
ok 9 - t5 — إجمالي التقرير = إجمالي الفاتورة
ok 10 - t7 — بوابة الشبكة تُفشل البناء عند أي محاولة
ok 11 - t8 — خط الأساس المرجعي لم يتغير: الأعداد + بصمة المحتوى
ok 12 - الخطوة 1 — الصنف يُنشأ بسعر تكلفة وسعر بيع وكمية افتتاحية
ok 13 - t9 — كل قيد نقدي يقف على محفظة حقيقية من نوع cash على الفرع 1
ok 14 - t10 — بيعان متتاليان يكتبان نفس wallet_id ولا يُنشئان محفظة ثانية
ok 15 - t11 — مجموع النقد مجمَّعًا بالمحفظة لليوم = إجمالي البيع، صف واحد بلا دلو NULL
ok 16 - t12 — منازل التقريب تتبع العملة: KWD بثلاث منازل، EGP بمنزلتين
ok 17 - t13 — بيعان متزامنان يتجاوزان المخزون: واحد ينجح وواحد يُرفض، والرصيد لا يصير سالبًا
ok 18 - t14 — فشل بعد حجز رقم الفاتورة لا يحرق الرقم: العدّاد كما هو والتالي يأخذه
# tests 18
# pass 18
# fail 0
```

Full suite, `npm test`:

```
# tests 63
# pass 63
# fail 0
── المحصلة: 63 اختبار · نجح 63 · فشل 0 ──
```

| test | what it pins | result |
|---|---|---|
| t15 | return 1 of 3: stock +1, one movement, refund = one unit, `ref='accessory_return'` | PASS |
| t16 | return the last unit, then ask for one more → `E_RETURN_QUANTITY_EXCEEDED`, no movement, no cash row | PASS |
| t17 | refund 999 on a 40 unit → refund 40, fee 0 | PASS |
| t18 | refund 30 on a 40 unit → 30 out, fee 10, drawer ends at 10 | PASS |
| t19 | `out` carries the same `wallet_id` as the sale's `in` | PASS |
| t20 | sum(movements) = on hand after returns, not only after sales | PASS |
| t21 | duplicate sale on same invoice_number + accessory → `duplicate:true`, one movement, one cash row | PASS |
| t22 | slice suite still 18/18 and baseline unchanged | PASS |
| t23 | non-cash payment rejected before any write | PASS |
| t24 | refund unit price comes from `paid_amount`, not the catalogue price | PASS |

## 2. Every semantic, and the line it came from

| semantic | their code | db.js line | where it lives here |
|---|---|---|---|
| `returned_quantity` يتراكم على صف البيعة | `UPDATE accessory_movements SET … returned_quantity=?, returned_at=…` | **db.js:8955-8961 (كامل) · 8965-8970 (جزئي)** | `returns.js` — `newReturned = alreadyReturned + requestedQty` |
| `available = abs(quantity) − returned_quantity` | `const availableQty = totalQty - returnedQty;` | **db.js:8606 (و 8602-8603)** | `createReturn` — `const available = totalQty - alreadyReturned` |
| `qtyToReturn > available` ⇒ رفض صريح، بلا قصّ | `if (qtyToReturn > availableQty) { overQuantity = …; return; }` ثم `return err(…, 400)` | **db.js:8613-8616 (الخطأ عند 8674-8678)** | `throw BackendError(E_RETURN_QUANTITY_EXCEEDED)` |
| سعر وحدة الاسترداد = `(paid_amount \|\| total_price) / totalQty` | `const unitPrice = Number(item.paid_amount || item.total_price || 0) / totalQty;` | **db.js:8619** | `const unitPrice = (paid_amount || total_price) / totalQty` |
| `maxRefund = unitPrice × qtyToReturn` مقرّبة بمنازل العملة | `const maxRefund = roundMoney(unitPrice * qtyToReturn);` | **db.js:8621 (+ db/money.js:41)** | `roundMoney(unitPrice * requestedQty, dp)` |
| `refundAmount ≤ maxRefund`، والفرق رسوم | `pickRefund(...)` + `const feeNow = roundMoney(maxRefund - refundAmount);` | **db.js:8558-8563 · 8622-8623** | `pickRefund()` + `const fee = roundMoney(maxRefund - refund, dp)` |
| المخزون يعود، وتُكتب حركة | `UPDATE accessories SET quantity = quantity + ?` ثم `INSERT INTO accessory_movements` | **db.js:8980 (المخزون) · 9011 (الحركة)** | `UPDATE accessories` + `INSERT … type='return'` |
| **نوع حركة الإرجاع** | `VALUES (?, 'return', ?, ?, ?, ?, ?, ?, …)` | **db.js:9011** | `type = 'return'` — لا `'in'` ولا `'adjustment'` |
| الدرج: `kind='out'` و`ref='accessory_return'` | `INSERT INTO cash_ledger(kind,amount,ref,…) VALUES ('out',?,'accessory_return',…)` | **db.js:9041 (و 9051 لغير النقد)** | `INSERT … VALUES ('out', ?, 'accessory_return', …)` |
| نفس `wallet_type`/`wallet_id` الذي دخل عليه البيع | `اشتقاق المحفظة من مستندات البيع` ثم المحفظة الافتراضية | **db.js:8710-8744** | `saleCash.wallet_id` ← `ensureWalletId()` |
| صف البيعة يأخذ `status/returned_at/return_reason/refund_amount/return_fee` | `SET status='returned', return_reason=?, refund_amount=COALESCE(…)+?, return_fee=COALESCE(…)+?, returned_quantity=?, returned_at=…` | **db.js:8955-8972** | `UPDATE accessory_movements SET status, return_reason, refund_amount, return_fee, returned_quantity, returned_at` |
| منع تكرار البيعة: `invoice_number + accessory_id + type='sale'` | `SELECT id FROM accessory_movements WHERE … invoice_number = ? AND accessory_id = ? AND type = 'sale'` | **db.js:27143 (الرد عند 27146-27147)** | `_findDuplicateSale()` → `duplicate: true` |

The restock movement type is **`'return'`** — db.js:9011, the accessory branch's own INSERT, with
`quantity` positive, `total_price` and `paid_amount` negative. It is not `'in'` and not
`'adjustment'`; I read it out of the source rather than guessing, and t15/t20 read it back from
the table.

## 3. The same tests against the pre-phase-4 code

Command, in a worktree at `4abd10d` with only `tests/returns.test.js` copied in:

```
$ node --test-reporter=tap tests/returns.test.js
Error: Cannot find module '../src/backend/returns'
```

So the coarse answer is: **all of t15–t24 are red**, because there is no return path to test —
the suite does not even load. That is not a useful signal, so here is the fine-grained one.

### 3a. What the old code actually did, probed directly

```json
{
  "t21": { "first": "ACC-000001", "second": "ACC-000002", "secondDuplicate": false, "sales": 2, "cash": 2 },
  "t23": { "rejected": true, "code": "E_INVALID_INPUT" }
}
```

- **t21 is red on pre-phase-4 code**: the second sale with the same `invoiceNumber` produced a
  second movement and a second cash row — and note the old code ignored the number entirely and
  minted `ACC-000002`. t21 is the test that closes that.
- **t23 is green on pre-phase-4 code**: 3.1's `walletTypeFor` already rejected `'card'`. t23 does
  not claim new behaviour — it pins existing behaviour and follows the function into `wallets.js`.

### 3b. Mutation table — one broken behaviour at a time, on phase-4 code

Each row is a single string replacement, the suite re-run, the file restored. `caught` means the
named test went red.

| broken behaviour | file | caught? | tests that went red |
|---|---|---|---|
| قصّ الكمية بصمت بدل الرفض | `returns.js` | **caught** | t16 |
| الاسترداد يتجاهل المبلغ المطلوب ويعطي السقف | `returns.js` | **caught** | t18 |
| الرسوم لا تُسجَّل | `returns.js` | **caught** | t18 |
| الخروج من المحفظة الافتراضية لا محفظة البيعة | `returns.js` | **caught** | t19 |
| سعر الوحدة من الكتالوج لا من المدفوع | `returns.js` | **caught** | t24 |
| البضاعة لا تعود للمخزون | `returns.js` | **caught** | t15, t20 |
| قيد الدرج دخل لا خروج | `returns.js` | **caught** | t15, t17, t18, t19 |
| لا فحص تكرار للبيعة | `slice.js` | **caught** | t21 |

After restore: **10 pass / 0 fail**. One mutation initially survived — dropping the sale's wallet
in favour of the default — because t19 was inserting its "second" wallet into an empty table and
getting id 1, which *was* the default. t19 now creates the default wallet first, asserts the ids
are 1 and 2, and fails when the wallet is not inherited. That is the whole reason this table exists.

## 4. Files changed

```
M	KNOWN-GAPS.md
A	src/backend/money.js
A	src/backend/returns.js
M	src/backend/slice.js
A	src/backend/tx.js
A	src/backend/wallets.js
A	tests/returns.test.js
M	tests/run.js
M	tests/slice.test.js

 KNOWN-GAPS.md          |   4 +
 src/backend/money.js   |  92 ++++++++++++++
 src/backend/returns.js | 255 ++++++++++++++++++++++++++++++++++++++
 src/backend/slice.js   | 222 +++++++++------------------------
 src/backend/tx.js      |  20 +++
 src/backend/wallets.js |  92 ++++++++++++++
 tests/returns.test.js  | 323 +++++++++++++++++++++++++++++++++++++++++++++++++
 tests/run.js           |   4 +-
 tests/slice.test.js    |   9 +-
 9 files changed, 853 insertions(+), 168 deletions(-)
```

## 5. KNOWN-GAPS.md

```markdown
# KNOWN-GAPS

- `cash_ledger.shift_id` is NULL: entries are not attached to any shift, so a shift close will not include them. Blocked on auth/shifts.
- `cash_ledger.user_id` and `username` are NULL: blocked on auth. One UPDATE will backfill when auth lands.
- `branch_id` is the literal 1 everywhere. `currentBranchId()` falls back to 1 when `sync_control` is empty, so 1 is correct today, but it must move behind a single `branchId()` helper.
- Credit sales are not supported. When they are: reject a sale where `paid < total` and no client is set, because the original silently loses that difference.
- An accessory invoice has no header row. Total = SUM of `accessory_movements` rows sharing `invoice_number`. Multi-item invoices must decide the header question before any report is built on top.
- `invoice_counters` is keyed by `branch_id`. The seeded row relies on the column default.
- `accessories` has both `sell_price` and `sale_price`. `sell_price` is the reference; always write both identical; never rely on a `COALESCE` fallback.
- Only cash is a supported payment method: `walletTypeFor` rejects anything else with `ValidationError`. Card/transfer/bank need their own mapping and their own tests before they can be sold or refunded.
- A return row carries the original `invoice_number`. The original app mints a separate `RET-` number from its own counter; we do not, so a return is not a standalone document and cannot be printed as one.
- No drawer-balance guard on refunds. The original checks the wallet balance and withdraws from the safe when the drawer is short; we pay out whatever the return says. Blocked on safe/shifts.
- `restock=false` (damaged return) is not supported: every return goes back to stock. The original records a damage entry instead, and the cost stays in P&L.
```

## 6. Open questions

1. **Should a return mint its own invoice number?** The original generates `RET-` from a separate
   counter (db.js:8692 `nextReturnInvoiceNumber()`). I did not, because that means a new counter
   row and a new document concept. Consequence: a return is not a printable document, and it
   shares the sale's `invoice_number`. Which do you want before the first report reads returns?
2. **Is `paid_amount` ever different from `total_price` in this slice?** Today `createSale` writes
   both identically, so `(paid_amount || total_price)` and `unit_price` are the same number. t24
   forces `paid_amount = 90` directly on the row to prove the fallback is wired, but nothing in
   the product produces that state — it needs credit sales, which are out of scope. Is that an
   acceptable proof, or should the semantic wait for credit?
3. **Should a refund be blocked when the drawer cannot cover it?** The original checks the wallet
   balance and pulls the shortfall from the safe (db.js:8774-8800). We pay out unconditionally.
   That is a real hole the moment a return exceeds the drawer, and it is listed in KNOWN-GAPS.
4. **`restock=false`** — the original can mark a returned unit as damaged and keep it out of stock
   (db.js:8991). We always restock. Is damaged-return in scope for slice #3, or does it belong
   with the damage register?
5. **Should `createReturn` be reachable from the UI?** No IPC channel, no button, no screenshot:
   the phase asked for the path, not the screen. Say the word and it is a channel plus a form.

## 7. Screenshots

None this phase — the return path has no UI yet, and a screenshot of a form that does not exist
would be a picture of nothing.
