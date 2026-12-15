# PHASE 4.1 — three money invariants

No new feature, no new table, no new column. `baseline.ref` unchanged.

| | |
|---|---|
| full suite | 67 / 67 |
| returns suite | 14 / 14 (t15–t28) |
| slice suite | 18 / 18 (t1–t14 + 5 steps) |
| baseline | 112 tables · 75 FKs · 350 indexes · 514 triggers · 2 views · same `sqlHash` |
| files changed | 3 — no new file |

---

## 1. PASS/FAIL

`node --test-reporter=tap tests/returns.test.js`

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
ok 11 - t25 — سقف تراكمي: 10.00 على 6 وحدات لا تصير 10.02
ok 12 - t26 — المرتجع رقمه RET-000001 والبيعة تبقى ACC-000001
ok 13 - t27 — مرتجع يفشل بعد حجز الرقم لا يحرقه
ok 14 - t28 — الدرج لا يصير سالبًا: استرداد أكبر من رصيد محفظته يُرفض بلا كتابة
# tests 14
# pass 14
# fail 0
```

`node --test-reporter=tap tests/slice.test.js`

```
# tests 18
# pass 18
# fail 0
```

`npm test`

```
(Use `node --trace-warnings ...` to show where the warning was created)

── المحصلة: 67 اختبار · نجح 67 · فشل 0 ──
```

---

## 2. The same tests against the pre-4.1 code

`git worktree add tmp/pre41 HEAD` (HEAD = `d7cdba7`, phase 4), copy `tests/returns.test.js` in, run it.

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
not ok 11 - t25 — سقف تراكمي: 10.00 على 6 وحدات لا تصير 10.02
not ok 12 - t26 — المرتجع رقمه RET-000001 والبيعة تبقى ACC-000001
not ok 13 - t27 — مرتجع يفشل بعد حجز الرقم لا يحرقه
not ok 14 - t28 — الدرج لا يصير سالبًا: استرداد أكبر من رصيد محفظته يُرفض بلا كتابة
# tests 14
# pass 10
# fail 4
```

Exactly the four new tests go red; t15–t24 stay green, so nothing in phase 4 regressed and nothing in phase 4.1 is asserted by an old test.

The failures, isolated one per fresh database (`node probe41.js` on that worktree):

```json
{
  "t25": { "paid": 10, "refunds": [1.67,1.67,1.67,1.67,1.67,1.67], "sum": 10.02 },
  "t26": { "saleInvoice": "ACC-000001", "returnInvoiceNumber": null,
           "returnRowInvoice": "ACC-000001",
           "counters": [{ "type": "accessory_sale", "last_number": 1 }] },
  "t27": { "returnCounterRow": null, "movements": 0 },
  "t28": { "drawerBefore": 20, "refund": 40, "drawerAfter": -20, "threw": false }
}
```

- **t25** — 1.67 six times on a 10.00 sale: the customer is paid 10.02. The sixth refund should have been 1.65.
- **t26** — there is no `return` counter at all, and the return row carries `ACC-000001`, the sale's number. A return is not a document.
- **t27** — nothing to burn, because nothing is numbered. The counter row does not exist.
- **t28** — the drawer is at 20 and the return pays 40 out of it: it ends at **−20**, and every report after that is false.

---

## 3. Mutation table

One broken behaviour per row. Each mutation is applied alone to the working tree, the returns suite is run, and the file is restored.

| # | broken behaviour | test that must go red | went red | verdict |
|---|---|---|---|---|
| 1 | FIX 1 — السقف بلا حد تراكمي (يعود 10.02) | t25 | t25 | **caught** |
| 2 | FIX 1 — الباقي من المدفوع يُهمَل تمامًا | t25 | t25 | **caught** |
| 3 | FIX 2 — حركة الإرجاع تحمل رقم البيع لا رقم المرتجع | t26 | t26 | **caught** |
| 4 | FIX 2 — حجز الرقم خارج المعاملة (يُحرق عند الفشل) | t27 | t26, t27, t28 | **caught** |
| 5 | FIX 3 — لا حارس على رصيد الدرج | t28 | t28 | **caught** |
| 6 | FIX 3 — الرصيد يُقرأ من كل المحافظ لا من محفظة واحدة | t28 | t28 | **caught** |
| 7 | المرحلة 4 — قصّ الكمية بصمت بدل الرفض | t16 | t16 | **caught** |
| 8 | المرحلة 4 — الاسترداد يتجاهل المبلغ المطلوب ويعطي السقف | t18 | t18 | **caught** |
| 9 | المرحلة 4 — الخروج من المحفظة الافتراضية لا محفظة البيعة | t19 | t19, t28 | **caught** |
| 10 | المرحلة 4 — لا فحص تكرار للبيعة | t21 | t21 | **caught** |

After restoring, the suite is back to 14 pass / 0 fail.

### Which mutation survived, and what I changed

The first pass had one survivor: **«الرصيد يُقرأ من كل المحافظ لا من محفظة واحدة»** — reading the drawer balance across all wallets instead of the sale's wallet.

It survived because t28 as written had **one wallet**. With a single wallet, `SUM over wallet_id` and `SUM over the table` are the same number, so the test could not tell a per-wallet guard from a global one — the same shape of blindness as t4 in phase 3.1.

What changed: t28 now creates **two wallets** (the default and a second one), sells on the second, withdraws 100 from it, and deposits 500 into the first. The drawer under test is at 20 while the table-wide sum is 520. A global guard sees 520 > 40 and pays out; the per-wallet guard sees 20 < 40 and rejects. The mutation is now caught, and t28's own assertions prove the scope: `balanceOf(wallet2) = 20`, `balanceOf(wallet1) = 500`, `balanceAll() = 520`.

---

## 4. FIX 2 — every field, and the db.js line it came from

| field on the `return` movement row | value | db.js |
|---|---|---|
| `invoice_number` | `RET-000001` from `nextReturnInvoiceNumber()` — **not** the sale's `ACC-` | definition **1734**, call site **8692**, written to the row **9024** |
| `unit_price` | `refund_amount / qtyToReturn`, no rounding | **9004** (`unitPriceForDisplay`) → **9017** |
| `total_price` | `-refund` | **9018** |
| `paid_amount` | `-refund` | **9019** |
| `payment_method` | from the sale's method (`cash`) | **9020** |
| `notes` | `مرتجع من فاتورة#<ACC>` + `qtyNote` | `qtyNote` **9001**, `notes` **9025** |
| `reason` | `مرتجع` | **9026** |
| `status` | `'completed'` | **9011** |
| `quantity` / `quantity_before` / `quantity_after` | `+qty` / before / after | **9014–9016** |
| restock | `UPDATE accessories SET quantity = quantity + ?` | **8980** |
| drawer | `cash_ledger(kind='out', ref='accessory_return')` | **9041** |
| drawer guard | `getDrawerBalance(walletType, walletId)` then `if (totalRefund > currentBalance)` | **8775**, **8778** |

Where we deliberately differ from the original, and why:

- **The number is allocated inside the transaction.** The original allocates at 8692, *before* `db.transaction(...)` opens at 8749, so any failure after that burns the number. t27 pins our order.
- **A short drawer is rejected, not topped up from the safe.** 8775–8800 withdraws the shortfall from the safe and pays anyway. We have no safe in this slice, so we refuse with `E_RETURN_INSUFFICIENT_DRAWER` before writing anything. The safe withdrawal stays in KNOWN-GAPS.
- **No `return_request_keys`.** The original writes an idempotency key at 8751–8755 and rejects a replay with `E_DUPLICATE_RETURN_REQUEST`. Listed in KNOWN-GAPS, not built.

---

## 5. KNOWN-GAPS.md

```md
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
- Returns have no idempotency key. The original writes `return_request_keys` (db.js:8753) and rejects a replayed request with `E_DUPLICATE_RETURN_REQUEST`; here a retried return is simply a second return.
- `restock=false` (damaged return) is not supported: every return goes back to stock. The original records a damage entry instead, and the cost stays in P&L.
```

Two lines were replaced by three, and only because the code moved under them: the "return carries the original invoice_number" line is now false (it has its own `RET-`), the drawer line now states the guard exists and only the **safe withdrawal** is deferred, and the idempotency-key gap is new.

---

## 6. Files changed

```
M	KNOWN-GAPS.md
M	src/backend/returns.js
M	tests/returns.test.js

KNOWN-GAPS.md          |   5 +-
 src/backend/returns.js | 151 ++++++++++++++++++++++++++++++++--------
 tests/returns.test.js  | 185 ++++++++++++++++++++++++++++++++++++++++++++++++-
 3 files changed, 308 insertions(+), 33 deletions(-)
```

---

## 7. Appendix — diff

### `src/backend/returns.js`

```diff
diff --git a/src/backend/returns.js b/src/backend/returns.js
index 78627c1..81a5b06 100644
--- a/src/backend/returns.js
+++ b/src/backend/returns.js
@@ -17,12 +17,21 @@
  *   feeNow            = roundMoney(maxRefund - refundAmount) db.js:8623
  *
+ *   رقم المرتجع       = nextReturnInvoiceNumber()           db.js:1734، النداء 8692
+ *   وحدة حركة الإرجاع = refund_amount / qtyToReturn          db.js:9004
+ *   ملاحظة الحركة     = «مرتجع من فاتورة#<ACC>» + qtyNote    db.js:9001 + 9024
+ *   حركة الإرجاع      = type='return'، total/paid سالبان     db.js:9011-9026
+ *   رصيد الدرج        = getDrawerBalance(type, wallet_id)   db.js:8774-8800
  *   صف البيع: status/return_reason/refund_amount/return_fee/returned_quantity/returned_at
  *                                                            db.js:8955-8972
  *   المخزون يعود: UPDATE accessories SET quantity = quantity + ?   db.js:8980
- *   حركة الإرجاع: accessory_movements.type = 'return'        db.js:9011
  *   الدرج: cash_ledger kind='out', ref='accessory_return'    db.js:9041
  *
- * ما لا يفعله هذا الملف، لأنه خارج النطاق: مرتجع آجل، سحب من الخزنة، عكس عمولة،
- * نقاط ولاء، إرجاع تالف (restock=false)، فاتورة مرتجع مستقلة برقمها.
+ * ثلاث ثوابت نقدية تُفرَض هنا ولا تُترك للحسن:
+ *   1) سقف تراكمي: مجموع ما خرج لا يتجاوز المدفوع — آخر مرتجع يمتص فرق التقريب.
+ *   2) رقم RET- من عدّاده، يُحجز داخل المعاملة فلا يُحرق عند الفشل.
+ *   3) الدرج لا يصير سالبًا: صرف أكبر من الرصيد يُرفض قبل أي كتابة.
+ *
+ * ما لا يفعله هذا الملف، لأنه خارج النطاق: مرتجع آجل، سحب من الخزنة عند العجز،
+ * عكس عمولة، نقاط ولاء، إرجاع تالف (restock=false)، مفتاح تكرار للمرتجع.
  */
 
@@ -44,4 +53,5 @@ const RETURN_CODES = Object.freeze({
   INVALID_AMOUNT: 'E_RETURN_INVALID_AMOUNT',
   NOT_RETURNABLE: 'E_RETURN_NOT_RETURNABLE',
+  INSUFFICIENT_DRAWER: 'E_RETURN_INSUFFICIENT_DRAWER',
 });
 
@@ -91,4 +101,51 @@ class ReturnBackend {
   }
 
+  /**
+   * رصيد محفظة واحدة: مجموع الداخل ناقص مجموع الخارج (db.js:8774-8800 —
+   * الأصل يستدعي getDrawerBalance(walletType, walletId) بنفس هذا المعنى،
+   * لكنه يُدخل الخزنة لتغطية العجز. نحن نرفض؛ السحب من الخزنة خارج النطاق).
+   *
+   * الحصر بـ wallet_id لا بـ wallet_type: درج فرع آخر أو محفظة أخرى ليست
+   * درجًا ندفع منه. والصفوف القديمة بلا wallet_id غير موجودة في هذا المخطط.
+   */
+  _walletBalance(walletId) {
+    const r = this.conn.prepare(
+      `SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b
+         FROM cash_ledger WHERE wallet_id = ?`
+    ).get(walletId);
+    return this._money(r.b);
+  }
+
+  /**
+   * رقم المرتجع من عدّاد 'return' — db.js:1734، والنداء db.js:8692.
+   *
+   * يختلف عن الأصل في موضع واحد مقصود: الأصل يستدعيه **قبل** فتح المعاملة
+   * (8692 قبل 8750)، فأي فشل بعد ذلك يحرق الرقم. هنا يُستدعى داخل المعاملة،
+   * فالفشل يرجعه مع بقية الكتابة.
+   *
+   * الصف يُنشأ عند أول مرتجع إن لم يكن مزروعًا، وبنفس بادئة الأصل 'RET-'.
+   */
+  _nextReturnInvoiceNumber() {
+    const db = this.conn;
+    let row = db.prepare(
+      "SELECT prefix, padding, last_number FROM invoice_counters WHERE branch_id = 1 AND type = 'return'"
+    ).get();
+
+    if (!row) {
+      db.prepare(
+        `INSERT INTO invoice_counters (branch_id, type, prefix, last_number, padding)
+         VALUES (1, 'return', 'RET-', 0, 6)`
+      ).run();
+      row = { prefix: 'RET-', padding: 6, last_number: 0 };
+    }
+
+    const n = Number(row.last_number) + 1;
+    db.prepare(
+      "UPDATE invoice_counters SET last_number = ?, updated_at = datetime('now','localtime') WHERE branch_id = 1 AND type = 'return'"
+    ).run(n);
+
+    return String(row.prefix) + String(n).padStart(Number(row.padding) || 6, '0');
+  }
+
   /**
    * يرجع كمية من بيعة إكسسوار، ويعيد المال من المحفظة التي دخلت فيها.
@@ -136,7 +193,16 @@ class ReturnBackend {
       }
 
-      // سعر الوحدة من المدفوع فعليًا، لا من سعر الكتالوج (db.js:8619)
-      const unitPrice = (Number(sale.paid_amount) || Number(sale.total_price) || 0) / totalQty;
-      const maxRefund = roundMoney(unitPrice * requestedQty, dp);
+      // ── سعر الوحدة من المدفوع فعليًا، لا من سعر الكتالوج (db.js:8619) ──
+      const paidTotal = Number(sale.paid_amount) || Number(sale.total_price) || 0;
+      const unitPrice = paidTotal / totalQty;
+
+      // ── السقف التراكمي ────────────────────────────────────────────
+      // تقريب كل مرتجع على حدة يتجاوز المدفوع: 10.00 على 6 وحدات تعطي
+      // 1.67 ست مرات = 10.02. السقف هنا محدود بالباقي من المدفوع، فيمتص
+      // آخر مرتجع فرق التقريب بدل أن يدفعه العميل.
+      const alreadyRefunded = Number(sale.refund_amount) || 0;
+      const remainingPaid = Math.max(0, roundMoney(paidTotal - alreadyRefunded, dp));
+
+      const maxRefund = Math.min(roundMoney(unitPrice * requestedQty, dp), remainingPaid);
       const refund = pickRefund(refundAmount, maxRefund, dp);
       const fee = roundMoney(maxRefund - refund, dp);
@@ -146,9 +212,39 @@ class ReturnBackend {
           RETURN_CODES.INVALID_AMOUNT,
           `مبلغ المرتجع يجب أن يكون أكبر من صفر (السقف ${maxRefund})`,
-          { saleId: id, maxRefund, requested: refundAmount }
+          { saleId: id, maxRefund, requested: refundAmount, remainingPaid }
         );
       }
 
-      // ── المخزون يعود ─────────────────────────────────────────
+      // ── المحفظة التي خرج منها البيع ────────────────────────────────
+      const walletType = walletTypeFor(sale.payment_method || 'cash');
+
+      const saleCash = db.prepare(
+        "SELECT wallet_id FROM cash_ledger WHERE ref = ? AND kind = 'in' ORDER BY id LIMIT 1"
+      ).get(`accessory_sale_${sale.id}`);
+
+      const cashWalletId = ensureWalletId(
+        db,
+        walletType,
+        walletId !== null && walletId !== undefined && String(walletId).trim() !== ''
+          ? walletId
+          : (saleCash ? saleCash.wallet_id : null)
+      );
+
+      // ── الدرج لا يصير سالبًا (db.js:8774-8800) ──────────────────────
+      // الأصل يسحب العجز من الخزنة ويكمل الصرف. نحن لا نملك خزنة في هذه
+      // الشريحة، فنرفض قبل أي كتابة: لا حركة، لا مخزون، لا قيد، لا رقم محروق.
+      const balance = this._walletBalance(cashWalletId);
+      if (refund > balance) {
+        throw new BackendError(
+          RETURN_CODES.INSUFFICIENT_DRAWER,
+          `رصيد الدرج (${balance}) لا يكفي لاسترداد ${refund} — السحب من الخزنة غير مدعوم بعد`,
+          { saleId: id, walletId: cashWalletId, balance, refund }
+        );
+      }
+
+      // ── رقم المرتجع: داخل المعاملة، فلا يُحرق عند الفشل (db.js:1734/8692) ──
+      const returnInvoiceNumber = this._nextReturnInvoiceNumber();
+
+      // ── المخزون يعود (db.js:8980) ──────────────────────────────────
       const acc = db.prepare('SELECT id, name, quantity FROM accessories WHERE id = ?').get(sale.accessory_id);
       if (!acc) throw new NotFoundError('returns', `الصنف #${sale.accessory_id}`);
@@ -161,5 +257,7 @@ class ReturnBackend {
       ).run(requestedQty, acc.id);
 
-      // ── حركة الإرجاع: type='return'، كمية موجبة، قيمة سالبة (db.js:9011)
+      // ── حركة الإرجاع: رقم RET-، كمية موجبة، قيمة سالبة (db.js:9001-9026) ──
+      const qtyNote = requestedQty < totalQty ? ` (${requestedQty} من ${totalQty})` : '';
+
       const mv = db.prepare(
         `INSERT INTO accessory_movements
@@ -173,10 +271,10 @@ class ReturnBackend {
         qtyBefore,
         qtyAfter,
-        roundMoney(refund / requestedQty, dp),
-        -refund,
-        -refund,
+        refund / requestedQty,                                   // db.js:9004 — بلا تقريب
+        -refund,                                                 // db.js:9018 — سالب
+        -refund,                                                 // db.js:9019 — سالب
         String(sale.payment_method || 'cash'),
-        sale.invoice_number,
-        `مرتجع من فاتورة#${sale.invoice_number}`,
+        returnInvoiceNumber,                                     // db.js:9024 — رقم المرتجع
+        `مرتجع من فاتورة#${sale.invoice_number}${qtyNote}`,       // db.js:9025 — يسمّي فاتورة البيع
         String(reason || 'مرتجع')
       );
@@ -185,4 +283,5 @@ class ReturnBackend {
 
       // ── صف البيع: التراكم على returned_quantity (db.js:8955-8972) ──
+      // رقم الفاتورة ACC- لا يُلمس: المرتجع وثيقة أخرى برقمها.
       const newReturned = alreadyReturned + requestedQty;
       const isFull = newReturned >= totalQty;
@@ -198,19 +297,5 @@ class ReturnBackend {
       ).run(status, String(reason || 'مرتجع'), refund, fee, newReturned, sale.id);
 
-      // ── الدرج: خروج من نفس المحفظة التي دخل فيها البيع ──────────
-      const walletType = walletTypeFor(sale.payment_method || 'cash');
-
-      const saleCash = db.prepare(
-        "SELECT wallet_id FROM cash_ledger WHERE ref = ? AND kind = 'in' ORDER BY id LIMIT 1"
-      ).get(`accessory_sale_${sale.id}`);
-
-      const cashWalletId = ensureWalletId(
-        db,
-        walletType,
-        walletId !== null && walletId !== undefined && String(walletId).trim() !== ''
-          ? walletId
-          : (saleCash ? saleCash.wallet_id : null)
-      );
-
+      // ── الدرج: خروج من نفس المحفظة التي دخل فيها البيع (db.js:9041) ──
       const cash = db.prepare(
         `INSERT INTO cash_ledger
@@ -219,5 +304,5 @@ class ReturnBackend {
       ).run(
         refund,
-        `مرتجع فاتورة#${sale.invoice_number} - ${acc.name} (${requestedQty} من ${totalQty})`,
+        `مرتجع فاتورة#${sale.invoice_number} - ${acc.name}${qtyNote}`,
         walletType,
         cashWalletId
@@ -227,4 +312,5 @@ class ReturnBackend {
         saleId: Number(sale.id),
         invoiceNumber: sale.invoice_number,
+        returnInvoiceNumber,
         itemId: Number(acc.id),
         quantity: requestedQty,
@@ -233,4 +319,7 @@ class ReturnBackend {
         availableAfter: totalQty - newReturned,
         unitPrice: roundMoney(unitPrice, dp),
+        paidTotal,
+        alreadyRefunded,
+        remainingPaid,
         maxRefund,
         refundAmount: refund,
@@ -241,4 +330,6 @@ class ReturnBackend {
         walletType,
         walletId: cashWalletId,
+        drawerBalanceBefore: balance,
+        drawerBalanceAfter: this._money(balance - refund),
       };
     });
```

### `KNOWN-GAPS.md`

```diff
diff --git a/KNOWN-GAPS.md b/KNOWN-GAPS.md
index eb2ea29..f7cd29f 100644
--- a/KNOWN-GAPS.md
+++ b/KNOWN-GAPS.md
@@ -9,5 +9,6 @@
 - `accessories` has both `sell_price` and `sale_price`. `sell_price` is the reference; always write both identical; never rely on a `COALESCE` fallback.
 - Only cash is a supported payment method: `walletTypeFor` rejects anything else with `ValidationError`. Card/transfer/bank need their own mapping and their own tests before they can be sold or refunded.
-- A return row carries the original `invoice_number`. The original app mints a separate `RET-` number from its own counter; we do not, so a return is not a standalone document and cannot be printed as one.
-- No drawer-balance guard on refunds. The original checks the wallet balance and withdraws from the safe when the drawer is short; we pay out whatever the return says. Blocked on safe/shifts.
+- A return row carries its own `RET-` number from `invoice_counters.type='return'`, and names the source `ACC-` invoice in `notes`. A return has no header row: its total is SUM of `type='return'` rows sharing the `RET-` number. Multi-item returns are not supported; the header question must be decided before any report is built on them.
+- Safe withdrawal is not implemented. A refund larger than the drawer balance is rejected with `E_RETURN_INSUFFICIENT_DRAWER`; the original instead withdraws the shortfall from the safe and pays it out (db.js:8774-8800). Blocked on safe/shifts.
+- Returns have no idempotency key. The original writes `return_request_keys` (db.js:8753) and rejects a replayed request with `E_DUPLICATE_RETURN_REQUEST`; here a retried return is simply a second return.
 - `restock=false` (damaged return) is not supported: every return goes back to stock. The original records a damage entry instead, and the cost stays in P&L.
```

### `tests/returns.test.js`

Not diffed here: +185 lines, four whole tests (t25–t28), each opening with a `FIXTURE` / `ADDS` block. Read it as a file.

---

## 8. Open questions

1. **`unit_price` on the return row is unrounded** (`refund / qty`), matching db.js:9004. On a 3-unit partial return of 100 that stores 33.333333333333336 in a money column. Should it be rounded to the currency dp, or does the row need the raw quotient to make `unit_price × quantity = total_price` hold exactly?
2. **The cumulative cap uses `paid_amount - refund_amount`**, both read from the sale row. If someone edits `refund_amount` by hand, the cap moves with it. Is the sale row the right source of truth, or should the cap read `SUM(cash_ledger.amount) WHERE ref LIKE 'accessory_return%'`?
3. **t25 needs a 10.00 sale of 6 units**, which no product screen produces (unit price 1.6666…). The test states it explicitly; the same is true of t24's forced `paid_amount`. Both are reachable only through credit/partial payment. Do you want them kept as-is, or should they be marked as fixtures that assert an invariant rather than a user flow?
4. **A rejected return does not create the `return` counter row** — it does not touch it at all. That is the strongest reading of "no counter burned", but it means the counter appears only on the first *successful* return. Acceptable?
5. **Return numbering is per branch and per type**, keyed `(branch_id=1, type='return')`. When branches land, the return number will be branch-local, so two branches will both issue `RET-000001`. Same question as sales numbering, and the same answer is needed once.
