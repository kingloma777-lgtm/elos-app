# PHASE 3.1 — Fix the slice, do not extend it

**Verdict:** 53/53 green (`npm test`), slice suite 18/18 green. `baseline.ref` unchanged:
112 tables · 75 FKs · 350 indexes · 514 triggers · 2 views · sqlHash `fbec7703…1b589a6c`.
No new table, no new column, no new feature. Modified: src/backend/slice.js and tests/slice.test.js.
Added: KNOWN-GAPS.md and tests/fixtures/sale-worker.js. Schema and baseline untouched.

## 1. PASS / FAIL per test

Command: `node --test-reporter=tap tests/slice.test.js` (pasted verbatim)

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
# tests 53
# pass 53
# fail 0
── المحصلة: 53 اختبار · نجح 53 · فشل 0 ──
```

| test | what it locks down | result |
|---|---|---|
| t1 | stock before − 3 = after | PASS |
| t2 | movement sum = on-hand | PASS |
| t3 | invoice total = qty × price, 2 dp | PASS |
| t4 | drawer = SUM(cash_ledger) | PASS |
| t5 | report total = invoice total | PASS |
| t6 | two runs → two invoices, −6 | PASS |
| t7 | network gate fails the build | PASS |
| t8 | baseline counts + sqlHash | PASS |
| t9 | ledger row has wallet_id → payment_wallets(cash, branch 1) | PASS |
| t10 | two sales, same wallet_id, no second wallet row | PASS |
| t11 | daily SUM grouped by wallet_id → one row, no NULL bucket | PASS |
| t12 | dp=3 → 59.985, dp=2 → 59.99, by config only | PASS |
| t13 | two concurrent sales → one succeeds, one E_INSUFFICIENT_STOCK, stock never negative | PASS |
| t14 | failure after invoice allocation does not burn the number | PASS |

### The tests are not decorative — the same tests against the pre-fix backend

Command: `git stash` of `src/backend/slice.js` only, then the same command.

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
not ok 13 - t9 — كل قيد نقدي يقف على محفظة حقيقية من نوع cash على الفرع 1
not ok 14 - t10 — بيعان متتاليان يكتبان نفس wallet_id ولا يُنشئان محفظة ثانية
not ok 15 - t11 — مجموع النقد مجمَّعًا بالمحفظة لليوم = إجمالي البيع، صف واحد بلا دلو NULL
not ok 16 - t12 — منازل التقريب تتبع العملة: KWD بثلاث منازل، EGP بمنزلتين
ok 17 - t13 — بيعان متزامنان يتجاوزان المخزون: واحد ينجح وواحد يُرفض، والرصيد لا يصير سالبًا
ok 18 - t14 — فشل بعد حجز رقم الفاتورة لا يحرق الرقم: العدّاد كما هو والتالي يأخذه
# tests 18
# pass 14
# fail 4
```

t9, t10, t11, t12 go red on the old code. t13 and t14 stay green on the old code — the
oversell guard and the rollback were already written correctly; they had simply never been
tested. The new tests do not "fix" them, they pin them.

## 2. The four fixes

### FIX 1 — `cash_ledger.wallet_id` is NOT NULL in practice

`ensureWalletId(walletType, providedId)` returns the provided id only when it exists in
`payment_wallets`, is active, is of that type and belongs to branch 1; otherwise it returns
the branch's default wallet of that type, creating it if absent. The default wallet is
created once inside the first sale's transaction and reused forever after — never per sale.
`wallet_type` comes from `walletTypeFor(paymentMethod)`, a single table
(`{ cash: 'cash' }`); the string `'cash'` no longer appears at the call site, and the
movement's `payment_method` column is now written from the same value instead of a literal.

### FIX 2 — rounding follows the currency, not a constant

`moneyDp()` reads `settings(branch_id = 0, key = 'currency')`, falling back to
`settings(key = 'country')` mapped through `COUNTRY_CURRENCY`, then to the app's default
currency EGP. `roundMoney(x, dp)` uses `10 ** dp`. Every money path in the slice
(`createItem`, `stockIn`, `createSale`, `cashBalance`, `salesReport`) goes through
`this._money()`, which reads dp at call time, so changing the setting changes the next entry.
The exported `MONEY` survives only as `MONEY(x, dp = 2)` for callers that state their own dp;
the slice itself never uses it.

Where 2 still appears it is **EGP's decimal count**, not a rounding constant: with no
currency setting the app's default currency is EGP and EGP has 2. `moneyDpFor('KWD')` returns 3.

### FIX 3 — the oversell guard and the invoice number

t13 runs two real OS processes, each with its own connection, both parked on a barrier and
released in the same tick. Both enter `BEGIN IMMEDIATE`; one wins the write lock, the other
blocks and then reads the post-commit stock. The rejection comes from
`UPDATE … WHERE quantity >= ?` returning `changes === 0`, not from a JavaScript pre-check.

Observed on one run:

```json
{
  "openingQty": 1,
  "results": [
    { "ok": false, "code": "E_INSUFFICIENT_STOCK", "message": "الكمية المتاحة (0) أقل من المطلوبة (1)", "available": 0, "requested": 1 },
    { "ok": true, "invoiceNumber": "ACC-000001", "total": 40, "walletId": 1 }
  ],
  "finalQuantity": 0,
  "cashRows": 1
}
```

t14 allocates the invoice number inside the same transaction as the sale, then aborts after
allocation with a temporary trigger on `accessory_movements`. The counter returns to 0, the
stock returns to 10, and the next sale takes `ACC-000001` — the number is not burned.

### FIX 4 — fixtures are declared

Every test in `tests/slice.test.js` opens with a `FIXTURE` / `ADDS` block: item, cost, price,
opening quantity, and what the test adds on top. The 40 / 19.995 / 20 / 80 that appeared
without a stated fixture in the last report are now each anchored: 40 is the sale price of the
Type-C cable, 19.995 the screen protector's price, 20 an opening quantity, and 80 is 2 × 40 —
the second sale in t4.

## 3. Diff, file by file

### `src/backend/slice.js`

```diff
diff --git a/src/backend/slice.js b/src/backend/slice.js
index 6646adc..db6d80b 100644
--- a/src/backend/slice.js
+++ b/src/backend/slice.js
@@ -5,12 +5,18 @@
  *
  * كل الاستعلامات على مخطط المرجع المعتمد كما هو — لا جدول مُخترع ولا عمود مُضاف.
  * الجداول: accessories · accessory_movements · cash_ledger · invoice_counters
+ *          · payment_wallets (المحفظة التي يقف عليها القيد النقدي)
  *
  * دلالة الحركات مأخوذة حرفيًا من الأصل:
  *   إنشاء صنف بكمية افتتاحية  → accessory_movements.type = 'adjustment'  (db.js:26408)
  *   إدخال مخزون               → accessory_movements.type = 'in'          (db.js:26912)
  *   بيع                       → accessory_movements.type = 'sale' و quantity سالبة (db.js:27166)
  *   قيد الدرج                 → cash_ledger(kind='in', ref='accessory_sale_<movementId>') (db.js:27269)
+ *
+ * المرحلة 3.1 — إصلاحات لا إضافات:
+ *   1) كل قيد نقدي يحمل wallet_type و wallet_id من payment_wallets (ensureWalletId).
+ *   2) عدد المنازل العشرية يتبع إعداد العملة، لا الثابت 2.
+ *   3) حارس البيع الزائد مُختبر بتزامن حقيقي، ورقم الفاتورة لا يُحرق عند الفشل.
  */
 
 const {
@@ -20,7 +26,73 @@ const {
   NotFoundError,
 } = require('./errors');
 
-const MONEY = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;
+// ══════════════════════════════════════════════════════════════
+// العملة — عدد المنازل العشرية يتبع إعداد الدولة/العملة، لا ثابتًا.
+//
+// المصدر هو نفس ما يقرأه الأصل: settings(branch_id = 0, key = 'currency')،
+// ومعه settings(key = 'country') كبديل عندما تُخزَّن الدولة لا العملة.
+// عند غياب الإعداد تُستخدم عملة التطبيق الافتراضية (EGP) — ومنازلها 2،
+// لا لأن 2 ثابت، بل لأنها منازل EGP. لا شيء في مسار التقريب يفترض 2.
+//
+// EGP · SAR · AED بمنزلتين، KWD بثلاث. أي عملة أخرى → منازل EGP.
+// ══════════════════════════════════════════════════════════════
+const DEFAULT_CURRENCY = 'EGP';
+const DEFAULT_MONEY_DP = 2;   // منازل العملة الافتراضية، لا ثابت تقريب
+
+const CURRENCY_DP = Object.freeze({
+  EGP: 2,
+  SAR: 2,
+  AED: 2,
+  KWD: 3,
+});
+
+const COUNTRY_CURRENCY = Object.freeze({
+  EG: 'EGP',
+  SA: 'SAR',
+  AE: 'AED',
+  KW: 'KWD',
+});
+
+function moneyDpFor(currencyCode) {
+  const code = currencyCode ? String(currencyCode).trim().toUpperCase() : '';
+  return Object.prototype.hasOwnProperty.call(CURRENCY_DP, code)
+    ? CURRENCY_DP[code]
+    : CURRENCY_DP[DEFAULT_CURRENCY];
+}
+
+/** roundMoney — 10^dp لا 100. */
+function roundMoney(x, dp = DEFAULT_MONEY_DP) {
+  const f = 10 ** dp;
+  return Math.round((Number(x) + Number.EPSILON) * f) / f;
+}
+
+/**
+ * توافق خلفي للقراء الذين يعرفون منازلهم صراحةً.
+ * الشريحة نفسها لا تستخدمه: كل تقريب داخلها يمر عبر this._money() الذي يقرأ dp.
+ */
+const MONEY = (x, dp = DEFAULT_MONEY_DP) => roundMoney(x, dp);
+
+// ══════════════════════════════════════════════════════════════
+// المحفظة — نوعها من طريقة الدفع، لا من نص مكتوب في موضع النداء.
+// ══════════════════════════════════════════════════════════════
+const WALLET_TYPE_BY_METHOD = Object.freeze({
+  cash: 'cash',
+});
+
+const DEFAULT_WALLET_NAME = Object.freeze({
+  cash: 'الخزنة النقدية',
+});
+
+function walletTypeFor(method) {
+  const m = String(method === undefined || method === null || method === '' ? 'cash' : method)
+    .trim()
+    .toLowerCase();
+  const t = WALLET_TYPE_BY_METHOD[m];
+  if (!t) {
+    throw new ValidationError('slice', 'paymentMethod', `طريقة الدفع «${m}» غير مدعومة بعد`);
+  }
+  return t;
+}
 
 function reqString(field, v) {
   if (v === undefined || v === null || String(v).trim() === '') {
@@ -60,6 +132,79 @@ class SliceBackend {
     }
   }
 
+  // ══════════════════════════════════════════════════════════════
+  // منازل العملة — تُقرأ عند كل استخدام، لا مرة واحدة عند التحميل،
+  // حتى يتبع التغيير في الإعداد القيدَ التالي مباشرةً.
+  // ══════════════════════════════════════════════════════════════
+  moneyDp() {
+    const db = this.conn;
+    if (!db) return moneyDpFor(DEFAULT_CURRENCY);   // القاعدة غير مفتوحة بعد
+    try {
+      const pick = (key) => {
+        const row = db.prepare('SELECT value FROM settings WHERE branch_id = 0 AND key = ?').get(key);
+        return row && row.value !== null && row.value !== undefined ? String(row.value).trim() : '';
+      };
+      const currency = pick('currency');
+      if (currency) return moneyDpFor(currency);
+
+      const country = pick('country').toUpperCase();
+      if (country && COUNTRY_CURRENCY[country]) return moneyDpFor(COUNTRY_CURRENCY[country]);
+
+      return moneyDpFor(DEFAULT_CURRENCY);          // لا إعداد ⇒ عملة التطبيق الافتراضية
+    } catch (_) {
+      return moneyDpFor(DEFAULT_CURRENCY);          // جدول الإعدادات غير موجود بعد
+    }
+  }
+
+  /** كل تقريب نقدي في الشريحة يمر من هنا. */
+  _money(x) {
+    return roundMoney(x, this.moneyDp());
+  }
+
+  // ══════════════════════════════════════════════════════════════
+  // المحفظة الافتراضية — تُنشأ مرة واحدة وتُعاد للأبد.
+  // ══════════════════════════════════════════════════════════════
+  _defaultWalletId(walletType) {
+    const db = this.conn;
+    const found = db.prepare(
+      `SELECT id FROM payment_wallets
+        WHERE type = ? AND branch_id = 1 AND is_active = 1
+        ORDER BY is_default DESC, id
+        LIMIT 1`
+    ).get(walletType);
+    if (found) return Number(found.id);
+
+    const name = DEFAULT_WALLET_NAME[walletType] || `خزنة ${walletType}`;
+    const ins = db.prepare(
+      `INSERT INTO payment_wallets (name, type, is_active, is_default, notes, branch_id)
+       VALUES (?, ?, 1, 1, 'محفظة افتراضية — تُنشأ مرة واحدة عند أول قيد', 1)`
+    ).run(name, walletType);
+    return Number(ins.lastInsertRowid);
+  }
+
+  /**
+   * يعيد معرّف محفظة صالحًا لهذا النوع: المعرّف المُمرَّر إن كان موجودًا
+   * ونشطًا ومن نفس النوع وعلى الفرع 1، وإلا محفظة الفرع الافتراضية لهذا النوع
+   * (تُنشأ إن لم تكن موجودة).
+   */
+  ensureWalletId(walletType, providedId = null) {
+    const type = reqString('walletType', walletType);
+    const db = this.conn;
+
+    if (providedId !== null && providedId !== undefined && String(providedId).trim() !== '') {
+      const id = Number(providedId);
+      if (Number.isInteger(id) && id > 0) {
+        const w = db.prepare(
+          `SELECT id FROM payment_wallets
+            WHERE id = ? AND type = ? AND is_active = 1 AND branch_id = 1`
+        ).get(id, type);
+        if (w) return Number(w.id);
+      }
+    }
+
+    return this._defaultWalletId(type);
+  }
+
   // ══════════════════════════════════════════════════════════════
   // التهيئة: عدّاد الفواتير
   // الأصل يزرعه في الكتلة الأساسية للمخطط (db/schema.js:797-803) بقيم
@@ -107,7 +252,7 @@ class SliceBackend {
              (accessory_id, type, quantity, quantity_before, quantity_after,
               unit_price, total_price, reference_type, notes, branch_id)
            VALUES (?, 'adjustment', ?, 0, ?, ?, ?, 'manual', 'كمية افتتاحية', 1)`
-        ).run(itemId, qty, qty, cost, MONEY(cost * qty));
+        ).run(itemId, qty, qty, cost, this._money(cost * qty));
         movementId = Number(mv.lastInsertRowid);
       }
 
@@ -139,7 +284,7 @@ class SliceBackend {
            (accessory_id, type, quantity, quantity_before, quantity_after,
             unit_price, total_price, notes, branch_id)
          VALUES (?, 'in', ?, ?, ?, ?, ?, ?, 1)`
-      ).run(id, qty, before, after, cost, MONEY(cost * qty), String(notes || ''));
+      ).run(id, qty, before, after, cost, this._money(cost * qty), String(notes || ''));
 
       return {
         itemId: id,
@@ -173,10 +318,17 @@ class SliceBackend {
   // ══════════════════════════════════════════════════════════════
   // الخطوة 3 + 4 — فاتورة بيع: خصم مخزون + حركة تشير للفاتورة
   // الاثنان في معاملة واحدة: فاتورة بلا خصم ليست ناقصة، بل خاطئة.
+  //
+  // رقم الفاتورة يُحجز داخل نفس المعاملة، فالفشل بعده (أي فشل) يرجعه:
+  // العدّاد لا يُحرق أبدًا.
   // ══════════════════════════════════════════════════════════════
-  createSale({ itemId, quantity, unitPrice = null, customerName = '' } = {}) {
+  createSale({ itemId, quantity, unitPrice = null, customerName = '', paymentMethod = 'cash', walletId = null } = {}) {
     const id = reqNumber('itemId', itemId, { min: 1 });
     const qty = reqNumber('quantity', quantity, { min: 1, allowZero: false });
+    const method = String(paymentMethod === null || paymentMethod === undefined || paymentMethod === ''
+      ? 'cash'
+      : paymentMethod).trim().toLowerCase();
+    const walletType = walletTypeFor(method);   // النوع من طريقة الدفع، لا نص في موضع النداء
 
     return this._tx(() => {
       const db = this.conn;
@@ -186,6 +338,9 @@ class SliceBackend {
       const price = unitPrice === null || unitPrice === '' ? Number(item.sale_price) : reqNumber('unitPrice', unitPrice, { min: 0 });
       const before = Number(item.quantity);
 
+      // المحفظة تُحسم قبل أي كتابة: محفظة غير صالحة تُفشل البيع كله
+      const cashWalletId = this.ensureWalletId(walletType, walletId);
+
       // خصم مشروط: لو المخزون نقص بين القراءة والكتابة، changes=0 فنرفض
       const dec = db.prepare(
         "UPDATE accessories SET quantity = quantity - ?, updated_at = datetime('now','localtime') WHERE id = ? AND quantity >= ?"
@@ -199,7 +354,7 @@ class SliceBackend {
       }
 
       const after = before - qty;
-      const total = MONEY(qty * price);
+      const total = this._money(qty * price);
       const invoiceNumber = this._nextInvoiceNumber();
 
       // حركة البيع: quantity سالبة، وتربط الفاتورة برقمها (db.js:27166)
@@ -208,16 +363,17 @@ class SliceBackend {
            (accessory_id, type, quantity, quantity_before, quantity_after,
             unit_price, total_price, paid_amount, discount, vat_amount, vat_rate,
             client_name, payment_method, invoice_number, branch_id, created_at)
-         VALUES (?, 'sale', ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 'cash', ?, 1, datetime('now','localtime'))`
-      ).run(id, -qty, before, after, price, total, total, String(customerName || ''), invoiceNumber);
+         VALUES (?, 'sale', ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, 1, datetime('now','localtime'))`
+      ).run(id, -qty, before, after, price, total, total, String(customerName || ''), method, invoiceNumber);
 
       const movementId = Number(mv.lastInsertRowid);
 
-      // قيد الدرج — نفس مرجع الأصل (db.js:27269)
+      // قيد الدرج — نفس مرجع الأصل (db.js:27269)، وعلى محفظة حقيقية
       const cash = db.prepare(
-        `INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, branch_id, created_at)
-         VALUES ('in', ?, ?, ?, 'cash', 1, datetime('now','localtime'))`
-      ).run(total, `accessory_sale_${movementId}`, `بيع ${item.name} - ${qty} قطعة`);
+        `INSERT INTO cash_ledger
+           (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
+         VALUES ('in', ?, ?, ?, ?, ?, 1, datetime('now','localtime'))`
+      ).run(total, `accessory_sale_${movementId}`, `بيع ${item.name} - ${qty} قطعة`, walletType, cashWalletId);
 
       return {
         invoiceNumber,
@@ -230,6 +386,8 @@ class SliceBackend {
         quantityAfter: after,
         cashEntryId: Number(cash.lastInsertRowid),
         cashAmount: total,
+        walletType,
+        walletId: cashWalletId,
       };
     });
   }
@@ -277,7 +435,7 @@ class SliceBackend {
       `SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b
          FROM cash_ledger WHERE wallet_type = 'cash'`
     ).get();
-    return MONEY(r.b);
+    return this._money(r.b);
   }
 
   /** تقرير المبيعات — يقرأ من القاعدة، لا من ذاكرة */
@@ -291,7 +449,7 @@ class SliceBackend {
         WHERE m.type = 'sale'
         ORDER BY m.id`
     ).all();
-    const total = MONEY(rows.reduce((s, r) => s + Number(r.total), 0));
+    const total = this._money(rows.reduce((s, r) => s + Number(r.total), 0));
     return { invoices: rows, count: rows.length, total };
   }
 
@@ -308,4 +466,12 @@ class SliceBackend {
   }
 }
 
-module.exports = { SliceBackend, MONEY };
+module.exports = {
+  SliceBackend,
+  MONEY,
+  roundMoney,
+  moneyDpFor,
+  walletTypeFor,
+  CURRENCY_DP,
+  DEFAULT_MONEY_DP,
+};
```

### `tests/slice.test.js`

```diff
diff --git a/tests/slice.test.js b/tests/slice.test.js
index 4868043..ed66fdb 100644
--- a/tests/slice.test.js
+++ b/tests/slice.test.js
@@ -1,16 +1,19 @@
 'use strict';
 
 /**
- * الاختبارات الرقمية للشريحة — t1..t8.
+ * الاختبارات الرقمية للشريحة — t1..t14.
  * كل اختبار يعمل على قاعدة مبنية من الصفر داخل مجلد مؤقت، ويقيس القاعدة نفسها
  * باستعلام مستقل عن الكود الذي كتبها. الرقم لا يُؤخذ من مخرجات الدالة المدروسة.
+ *
+ * كل اختبار يبدأ بكتلة «FIXTURE / ADDS»: الصنف وتكلفته وسعره وكميته،
+ * وما يضيفه الاختبار فوق ذلك. لا رقم في متن الاختبار بلا أصل مذكور هنا.
  */
 
 const test = require('node:test');
 const assert = require('node:assert');
 const fs = require('fs');
 const path = require('path');
-const { spawnSync } = require('child_process');
+const { spawnSync, fork } = require('child_process');
 
 const { AppDatabase } = require('../src/db');
 const { SliceBackend, MONEY } = require('../src/backend/slice');
@@ -41,9 +44,21 @@ function raw(dbPath, sql, params = []) {
   try { return db.prepare(sql).get(...params); } finally { db.close(); }
 }
 
+/** نفس الاستقلال، لصفوف متعددة */
+function rawAll(dbPath, sql, params = []) {
+  const db = new DatabaseSync(dbPath, { readOnly: true });
+  try { return db.prepare(sql).all(...params); } finally { db.close(); }
+}
+
 const SEED = { name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 };
 
+// ══════════════════════════════════════════════════════════════════
+// الأساس — t1..t8 (بقيت كما هي، وأُضيف لها بيان التجهيزة)
+// ══════════════════════════════════════════════════════════════════
+
 test('t2 — مجموع حركات الصنف = الرصيد على الرف', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     إدخال مخزون 5 بسعر تكلفة 25  →  على الرف 15 · حركتان (افتتاحية + إدخال)
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem(SEED);                              // +10
     slice.stockIn({ itemId: it.itemId, quantity: 5, unitCost: 25 }); // +5
@@ -51,13 +66,15 @@ test('t2 — مجموع حركات الصنف = الرصيد على الرف', (
     const sum = Number(raw(dbPath, 'SELECT COALESCE(SUM(quantity),0) s FROM accessory_movements WHERE accessory_id = ?', [it.itemId]).s);
     const onHand = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
 
-    assert.strictEqual(sum, 15, 'مجموع الحركات');
+    assert.strictEqual(sum, 15, 'مجموع الحركات = 10 + 5');
     assert.strictEqual(onHand, 15, 'الرصيد على الرف');
     assert.strictEqual(sum, onHand);
   });
 });
 
 test('الخطوة 2 — إدخال المخزون يزيد الرصيد ويكتب حركة قبل/بعد', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     إدخال مخزون 5 بتكلفة 25  →  قبل 10 · بعد 15 · سعر الوحدة 25
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem(SEED);
     const r = slice.stockIn({ itemId: it.itemId, quantity: 5, unitCost: 25 });
@@ -75,6 +92,8 @@ test('الخطوة 2 — إدخال المخزون يزيد الرصيد ويك
 });
 
 test('t1 — المخزون قبل − 3 = المخزون بعد', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 بسعر 40  →  10 − 3 = 7
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem(SEED);
     const before = slice.stock(it.itemId);
@@ -89,11 +108,14 @@ test('t1 — المخزون قبل − 3 = المخزون بعد', () => {
 });
 
 test('t3 — إجمالي الفاتورة = مجموع (الكمية × سعر الوحدة) بمنزلتين', () => {
+  // FIXTURE  الصنف: واقي شاشة · التكلفة 12.345 · سعر البيع 19.995 · الكمية الافتتاحية 8
+  // ADDS     بيع 3 بسعر 19.995  →  59.985 مقرّبة لمنزلتين = 59.99
+  //          لا يوجد إعداد عملة في هذه القاعدة ⇒ الافتراضي منزلتان
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem({ name: 'واقي شاشة', purchasePrice: 12.345, salePrice: 19.995, openingQty: 8 });
     const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 19.995 });
 
-    const expected = MONEY(3 * 19.995);
+    const expected = MONEY(3 * 19.995);          // MONEY(x) = منزلتان
     assert.strictEqual(sale.total, expected, 'ما أعادته الدالة');
     assert.strictEqual(sale.total, 59.99, 'التقريب لمنزلتين');
 
@@ -104,6 +126,8 @@ test('t3 — إجمالي الفاتورة = مجموع (الكمية × سعر
 });
 
 test('t6 — تشغيل الشريحة مرتين: فاتورتان والمخزون −6 (حتمية لا تكرار)', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 20
+  // ADDS     بيعان، كل منهما 3 بسعر 40  →  المخزون 20 − 6 = 14 · ACC-000001 ثم ACC-000002
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem({ ...SEED, openingQty: 20 });
 
@@ -121,6 +145,8 @@ test('t6 — تشغيل الشريحة مرتين: فاتورتان والمخز
 });
 
 test('الخطوتان 3 و4 — حركة البيع سالبة وتحمل رقم الفاتورة، والرصيد يُرفض عند النقص', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 بسعر 40  →  قبل 10 · بعد 7 · ثم محاولة بيع 99 (أكبر من المتاح 7) تُرفض
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem(SEED);
     const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
@@ -142,6 +168,8 @@ test('الخطوتان 3 و4 — حركة البيع سالبة وتحمل رق
 });
 
 test('t4 — رصيد الدرج = مجموع قيود النقد', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 × 40 = 120 · بيع 2 × 40 = 80  →  رصيد الدرج 200
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem(SEED);
     slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });  // 120
@@ -156,6 +184,8 @@ test('t4 — رصيد الدرج = مجموع قيود النقد', () => {
 });
 
 test('الخطوة 5 — قيد نقدي بإجمالي الفاتورة، ومرجعه رقم الحركة', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 بسعر 40  →  قيد نقدي 120 · مرجعه accessory_sale_<movementId> · نوعه cash
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem(SEED);
     const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
@@ -170,6 +200,8 @@ test('الخطوة 5 — قيد نقدي بإجمالي الفاتورة، وم
 });
 
 test('t5 — إجمالي التقرير = إجمالي الفاتورة', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 بسعر 40  →  فاتورة واحدة · إجمالي التقرير 120
   fresh(({ slice }) => {
     const it = slice.createItem(SEED);
     const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
@@ -182,6 +214,8 @@ test('t5 — إجمالي التقرير = إجمالي الفاتورة', () =>
 });
 
 test('t7 — بوابة الشبكة تُفشل البناء عند أي محاولة', () => {
+  // FIXTURE  لا قاعدة ولا صنف — ملفان نصيان فقط داخل مجلد مؤقت
+  // ADDS     ملف فيه fetch (يجب أن يفشل) · نفس الملف بلا شبكة (يجب أن يمر) · src الحقيقي (يجب أن يمر)
   const dir = tempDir('elos-t7-');
   try {
     fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
@@ -204,6 +238,8 @@ test('t7 — بوابة الشبكة تُفشل البناء عند أي محا
 });
 
 test('t8 — خط الأساس المرجعي لم يتغير: الأعداد + بصمة المحتوى', () => {
+  // FIXTURE  لا صنف ولا بيع — قاعدة مبنية من المخطط المرجعي فقط
+  // ADDS     لا شيء: القراءة من config/baseline.ref.json مباشرة
   fresh(({ app }) => {
     const s = app.status(BASELINE);
     assert.strictEqual(s.tables, 112);
@@ -219,6 +255,8 @@ test('t8 — خط الأساس المرجعي لم يتغير: الأعداد +
 });
 
 test('الخطوة 1 — الصنف يُنشأ بسعر تكلفة وسعر بيع وكمية افتتاحية', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     لا شيء فوق الإنشاء: حركة افتتاحية واحدة (adjustment) من 0 إلى 10
   fresh(({ slice, dbPath }) => {
     const it = slice.createItem(SEED);
 
@@ -236,3 +274,219 @@ test('الخطوة 1 — الصنف يُنشأ بسعر تكلفة وسعر بي
     assert.strictEqual(Number(mv.a), 10);
   });
 });
+
+// ══════════════════════════════════════════════════════════════════
+// المرحلة 3.1 — t9..t14
+// ══════════════════════════════════════════════════════════════════
+
+test('t9 — كل قيد نقدي يقف على محفظة حقيقية من نوع cash على الفرع 1', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 بسعر 40  →  قيد نقدي واحد بمبلغ 120 على محفظة cash/الفرع 1
+  fresh(({ slice, dbPath }) => {
+    const it = slice.createItem(SEED);
+    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
+
+    const c = raw(dbPath, 'SELECT amount, wallet_type wt, wallet_id wid FROM cash_ledger WHERE id = ?', [sale.cashEntryId]);
+    assert.notStrictEqual(c.wid, null, 'wallet_id ليس NULL');
+    assert.strictEqual(c.wt, 'cash');
+
+    const w = raw(dbPath, 'SELECT type, branch_id b, is_active a FROM payment_wallets WHERE id = ?', [c.wid]);
+    assert.ok(w, 'المعرّف يُحل إلى صف في payment_wallets');
+    assert.strictEqual(w.type, 'cash');
+    assert.strictEqual(Number(w.b), 1);
+    assert.strictEqual(Number(w.a), 1, 'محفظة نشطة');
+    assert.strictEqual(Number(c.amount), 120, 'مبلغ القيد = إجمالي الفاتورة');
+  });
+});
+
+test('t10 — بيعان متتاليان يكتبان نفس wallet_id ولا يُنشئان محفظة ثانية', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 × 40 = 120 ثم بيع 2 × 40 = 80  →  محفظة واحدة · معرّف واحد للقيدين
+  fresh(({ slice, dbPath }) => {
+    const it = slice.createItem(SEED);
+    const s1 = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
+    const s2 = slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40 });
+
+    const c1 = raw(dbPath, 'SELECT wallet_id w FROM cash_ledger WHERE id = ?', [s1.cashEntryId]);
+    const c2 = raw(dbPath, 'SELECT wallet_id w FROM cash_ledger WHERE id = ?', [s2.cashEntryId]);
+
+    assert.notStrictEqual(c1.w, null);
+    assert.strictEqual(c2.w, c1.w, 'نفس المحفظة للقيدين');
+
+    const wallets = rawAll(dbPath, "SELECT id FROM payment_wallets WHERE type = 'cash' AND branch_id = 1");
+    assert.strictEqual(wallets.length, 1, 'محفظة نقدية واحدة فقط — لم تُنشأ ثانية');
+    assert.strictEqual(Number(wallets[0].id), Number(c1.w));
+  });
+});
+
+test('t11 — مجموع النقد مجمَّعًا بالمحفظة لليوم = إجمالي البيع، صف واحد بلا دلو NULL', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 × 40 = 120 · بيع 2 × 40 = 80  →  صف تجميع واحد بإجمالي 200
+  fresh(({ slice, dbPath }) => {
+    const it = slice.createItem(SEED);
+    const s1 = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
+    const s2 = slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40 });
+    const expected = 200;   // 120 + 80
+
+    const rows = rawAll(dbPath,
+      `SELECT wallet_id AS walletId,
+              SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END) AS total
+         FROM cash_ledger
+        WHERE date(created_at) = date('now','localtime')
+        GROUP BY wallet_id`);
+
+    assert.strictEqual(rows.length, 1, 'صف تجميع واحد لا أكثر');
+    assert.notStrictEqual(rows[0].walletId, null, 'لا دلو NULL — القيد يحمل محفظة');
+    assert.strictEqual(Number(rows[0].total), expected);
+    assert.strictEqual(Number(rows[0].total), s1.total + s2.total);
+  });
+});
+
+test('t12 — منازل التقريب تتبع العملة: KWD بثلاث منازل، EGP بمنزلتين', () => {
+  // FIXTURE  الصنف: واقي شاشة · التكلفة 12.345 · سعر البيع 19.995 · الكمية الافتتاحية 12
+  // ADDS     إعداد العملة في القاعدة (لا في الكود):
+  //            currency=KWD ⇒ بيع 3 × 19.995 = 59.985  (ثلاث منازل)
+  //            currency=EGP ⇒ بيع 3 × 19.995 = 59.99   (منزلتان)
+  fresh(({ app, slice, dbPath }) => {
+    const it = slice.createItem({ name: 'واقي شاشة', purchasePrice: 12.345, salePrice: 19.995, openingQty: 12 });
+    const setCurrency = (code) => {
+      app.db.prepare(
+        `INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'currency', ?, 'currency')
+         ON CONFLICT(branch_id, key) DO UPDATE SET value = excluded.value`
+      ).run(code);
+    };
+
+    setCurrency('KWD');
+    const kwd = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 19.995 });
+    assert.strictEqual(kwd.total, 59.985, 'KWD: 3 × 19.995 بثلاث منازل');
+
+    setCurrency('EGP');
+    const egp = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 19.995 });
+    assert.strictEqual(egp.total, 59.99, 'EGP: 3 × 19.995 بمنزلتين');
+
+    // والقاعدة تحمل نفس الرقمين، لا ما قالته الدالة فقط
+    const rows = rawAll(dbPath, "SELECT total_price t FROM accessory_movements WHERE type = 'sale' ORDER BY id");
+    assert.deepStrictEqual(rows.map((r) => Number(r.t)), [59.985, 59.99]);
+  });
+});
+
+test('t13 — بيعان متزامنان يتجاوزان المخزون: واحد ينجح وواحد يُرفض، والرصيد لا يصير سالبًا', async () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 1
+  // ADDS     عمليتان منفصلتان (اتصالان مستقلان) تبيعان 1 كلٌّ منهما في نفس اللحظة
+  //          مجموعهما 2 > المتاح 1  →  نجاح واحد · رفض E_INSUFFICIENT_STOCK واحد · الرصيد 0
+  const dir = tempDir('elos-slice-');
+  const { dbPath, metaPath } = dbPaths(dir);
+  const app = new AppDatabase({ dbPath, metaPath });
+  app.open();
+  const slice = new SliceBackend({ db: app });
+  slice.provision();
+
+  try {
+    const it = slice.createItem({ ...SEED, openingQty: 1 });
+
+    const results = await raceSales(dbPath, it.itemId, 1);
+
+    const ok = results.filter((r) => r.ok);
+    const rejected = results.filter((r) => !r.ok);
+    assert.strictEqual(ok.length, 1, 'نجاح واحد بالضبط');
+    assert.strictEqual(rejected.length, 1, 'رفض واحد بالضبط');
+    assert.strictEqual(rejected[0].code, 'E_INSUFFICIENT_STOCK', `كود الرفض: ${JSON.stringify(rejected[0])}`);
+    assert.strictEqual(rejected[0].requested, 1, 'المرفوض طلب 1');
+    assert.ok(
+      rejected[0].available === 0 || rejected[0].available === 1,
+      `الحارس قرأ رصيدًا حقيقيًا (0 أو 1)، لا قيمة مخترعة: ${rejected[0].available}`
+    );
+    assert.ok(ok[0].invoiceNumber, 'البيع الناجح حمل رقم فاتورة');
+
+    const q = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
+    assert.strictEqual(q, 0, '1 − 1 = 0');
+    assert.ok(q >= 0, 'الرصيد لم يصبح سالبًا');
+
+    const cashRows = rawAll(dbPath, 'SELECT amount FROM cash_ledger');
+    assert.strictEqual(cashRows.length, 1, 'قيد نقدي واحد فقط — للبيع الناجح');
+  } finally {
+    app.close();
+    cleanup(dir);
+  }
+});
+
+test('t14 — فشل بعد حجز رقم الفاتورة لا يحرق الرقم: العدّاد كما هو والتالي يأخذه', () => {
+  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
+  // ADDS     بيع 3 يُفشل عمدًا بعد حجز الرقم (مُشغِّل مؤقت على حركة البيع)
+  //          ثم بيع 3 سليم  →  العدّاد 0 بعد الفشل · الرقم ACC-000001 يعود للتالي
+  fresh(({ app, slice, dbPath }) => {
+    const it = slice.createItem(SEED);
+
+    // مُشغِّل مؤقت داخل قاعدة الاختبار فقط — يفشل بعد أن يكون الرقم قد حُجز
+    app.db.exec(
+      `CREATE TRIGGER t14_fail_after_invoice AFTER INSERT ON accessory_movements
+         WHEN NEW.type = 'sale'
+       BEGIN
+         SELECT RAISE(ABORT, 't14: فشل متعمد بعد حجز الرقم');
+       END`
+    );
+
+    assert.throws(
+      () => slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 }),
+      (e) => /t14:/.test(String(e.message)),
+      'البيع يجب أن يفشل'
+    );
+
+    const c1 = raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE branch_id = 1 AND type = 'accessory_sale'");
+    assert.strictEqual(Number(c1.n), 0, 'العدّاد لم يتقدم — الرقم لم يُحرق');
+
+    const stockAfterFail = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
+    assert.strictEqual(stockAfterFail, 10, 'المخزون عاد كما كان بالتراجع');
+
+    app.db.exec('DROP TRIGGER t14_fail_after_invoice');
+
+    const s = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
+    assert.strictEqual(s.invoiceNumber, 'ACC-000001', 'نفس الرقم الذي كان سيُحرق');
+
+    const c2 = raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE branch_id = 1 AND type = 'accessory_sale'");
+    assert.strictEqual(Number(c2.n), 1);
+  });
+});
+
+// ══════════════════════════════════════════════════════════════════
+// مساعد t13 — عمليتان منفصلتان على نفس ملف القاعدة، تُطلقان معًا
+// ══════════════════════════════════════════════════════════════════
+function raceSales(dbPath, itemId, quantity) {
+  const worker = path.join(__dirname, 'fixtures', 'sale-worker.js');
+  const spawnOne = () => {
+    const child = fork(worker, [JSON.stringify({ dbPath, itemId, quantity })], {
+      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
+    });
+    const st = { child, result: null, stderr: '' };
+    child.stderr.on('data', (d) => { st.stderr += d.toString(); });
+    child.stdout.resume();
+
+    const ready = new Promise((resolve, reject) => {
+      child.once('message', (m) => {
+        if (m && m.ready) resolve();
+        else reject(new Error('استجابة غير متوقعة من العامل: ' + JSON.stringify(m)));
+      });
+      child.once('error', reject);
+      child.once('exit', (code) => {
+        if (!st.result) reject(new Error(`العامل خرج مبكرًا (${code}) ${st.stderr}`));
+      });
+    });
+
+    const done = new Promise((resolve) => {
+      child.on('message', (m) => { if (m && !m.ready) st.result = m; });
+      child.once('exit', () => resolve(st.result || { ok: false, code: 'E_WORKER_NO_RESULT' }));
+    });
+
+    return { child, ready, done };
+  };
+
+  const a = spawnOne();
+  const b = spawnOne();
+
+  return Promise.all([a.ready, b.ready]).then(async () => {
+    // كلاهما فتح اتصاله بالفعل — الآن أطلق البيعين معًا
+    a.child.send('go');
+    b.child.send('go');
+    return Promise.all([a.done, b.done]);
+  });
+}
```

### `tests/fixtures/sale-worker.js` (new)

```js
'use strict';

/**
 * عامل اختبار التزامن t13 — ليس جزءًا من المنتج.
 *
 * يُشغَّل كعملية منفصلة، فيفتح اتصاله المستقل بملف القاعدة، ثم ينتظر كلمة «go»
 * حتى يبدأ البيع في نفس لحظة العملية الأخرى. بهذا يُمارَس حارس المخزون فعليًا:
 * معاملتان متداخلتان على اتصالين، لا نداءان متتاليان على اتصال واحد.
 *
 * الإدخال (argv[2]): { dbPath, itemId, quantity }
 * المخرجات عبر IPC: { ready: true } ثم { ok, invoiceNumber } أو { ok:false, code, message }
 */

const { openDb } = require('../../src/db/connection');
const { SliceBackend } = require('../../src/backend/slice');

const cfg = JSON.parse(process.argv[2]);

let db = null;
try {
  // اتصال مباشر: لا نعيد بناء المخطط، القاعدة جاهزة بالفعل من العملية الأم.
  db = openDb(cfg.dbPath);
} catch (err) {
  process.send({ ok: false, code: 'E_WORKER_OPEN', message: String(err && err.message) });
  process.exit(0);
}

const slice = new SliceBackend({ db: { db } });

process.send({ ready: true });

process.on('message', (msg) => {
  if (msg !== 'go') return;
  try {
    const r = slice.createSale({ itemId: cfg.itemId, quantity: cfg.quantity });
    process.send({ ok: true, invoiceNumber: r.invoiceNumber, total: r.total, walletId: r.walletId });
  } catch (err) {
    // available = ما رآه الحارس فعلًا عند الرفض — دليل أن الرفض من الحارس لا من شيء آخر
    process.send({
      ok: false,
      code: err && err.code ? err.code : 'E_WORKER_UNKNOWN',
      message: String(err && err.message),
      available: err && err.details && typeof err.details.available === 'number' ? err.details.available : null,
      requested: err && err.details && typeof err.details.requested === 'number' ? err.details.requested : null,
    });
  } finally {
    try { db.close(); } catch (_) { /* تجاهل */ }
    process.exit(0);
  }
});
```

### `KNOWN-GAPS.md` (new)

```markdown
# KNOWN-GAPS

- `cash_ledger.shift_id` is NULL: entries are not attached to any shift, so a shift close will not include them. Blocked on auth/shifts.
- `cash_ledger.user_id` and `username` are NULL: blocked on auth. One UPDATE will backfill when auth lands.
- `branch_id` is the literal 1 everywhere. `currentBranchId()` falls back to 1 when `sync_control` is empty, so 1 is correct today, but it must move behind a single `branchId()` helper.
- Credit sales are not supported. When they are: reject a sale where `paid < total` and no client is set, because the original silently loses that difference.
- An accessory invoice has no header row. Total = SUM of `accessory_movements` rows sharing `invoice_number`. Multi-item invoices must decide the header question before any report is built on top.
- `invoice_counters` is keyed by `branch_id`. The seeded row relies on the column default.
- `accessories` has both `sell_price` and `sale_price`. `sell_price` is the reference; always write both identical; never rely on a `COALESCE` fallback.
```

## 4. Would t4 have caught the wallet defect?

**No. t4 would not have caught it, and it never could.**

t4 sums the whole `cash_ledger` table and compares the total to `cashBalance()`. Both sides
read the same rows, and both ignore `wallet_id`. A NULL wallet produces exactly the same
total as a correct one — the defect is invisible to an aggregate over a table that never
mentions the column. That is why t9, t10 and t11 exist: they ask the question t4 cannot ask,
which is not "how much" but "on which wallet".

The empirical proof is in section 1: with the old backend, t1–t8 including t4 are all green
while t9, t10 and t11 are red.

## 5. Screenshots

The first six are the real UI driven by `electron . --capture-steps`; the last one is the
database itself, rendered from live queries.

```
D:\elos-app\artifacts\phase3.1\step0-empty.png
D:\elos-app\artifacts\phase3.1\step1-item.png
D:\elos-app\artifacts\phase3.1\step2-stock-in.png
D:\elos-app\artifacts\phase3.1\step3-invoice.png
D:\elos-app\artifacts\phase3.1\step4-5-stock-cash.png
D:\elos-app\artifacts\phase3.1\step6-report.png
D:\elos-app\artifacts\phase3.1\db-proof.png
```
