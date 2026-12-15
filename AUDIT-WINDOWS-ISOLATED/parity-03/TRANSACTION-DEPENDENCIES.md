# ELOS — خريطة الاعتماديات والمعاملات

**الجولة:** ELOS-PARITY-03 · قراءة فقط
**السؤال:** أي عملية عندهم تُنفَّذ ذرّيًا، وممّن تتكوّن، وبأي ترتيب، وماذا يحدث لو فشلت خطوة في وسطها — وهل لذلك مقابل عندنا؟

---

## 1. دلالة المعاملة في الطرفين

| | الأصل | الجديد |
|---|---|---|
| الأداة | `db.transaction(fn)` — `better-sqlite3` | `withTransaction(conn, fn)` — `src/backend/tx.js` |
| بداية | `BEGIN` (مؤجَّل) | **`BEGIN IMMEDIATE`** — يأخذ قفل الكتابة من البداية |
| تأكيد | `COMMIT` تلقائيًا عند خروج `fn` بلا رمي | `COMMIT` صريح |
| تراجع | **تلقائي** عند الرمي — لا كلمة `ROLLBACK` في أي من 128 دالة (`hasRollback: false` في كلها) | `ROLLBACK` صريح داخل `catch` |
| خطأ «مشغولة» | يخرج خامًا `SQLITE_BUSY` | يُترجم إلى `E_DB_BUSY` عند حدّين (بداية المعاملة وأي أمر داخلها) |
| مواقع المعاملة | **213** (`db.transaction(`) | **13** عملية فعلية (11 عبر `_tx` + 2 مباشرة) |
| دوال ذرّية | **128** من 514 | 13 |

**الفرق الجوهري ليس في الذرّية — كلاهما ذرّي — بل في `IMMEDIATE`.** الجديد
يأخذ قفل الكتابة قبل أول قراءة، فيمنع نمط «قراءة رصيد قديم ثم الكتابة عليه»
بين عمليتين متزامنتين. الأصل يبدأ `BEGIN` مؤجَّلًا، فيقرأ أولًا ويأخذ القفل
عند أول كتابة — وهو أخفّ لكنه يسمح بفشل `SQLITE_BUSY` في منتصف العملية.
هذا **تحسين** في الجديد لا فجوة، ويجب ألا يُلغى أثناء نقل الباقي.

---

## 2. توزيع الذرّية في الأصل

| المجال | دوال ذرّية | منها كاتبة | بـ3 جداول كتابة أو أكثر |
|---|---:|---:|---:|
| REPAIRS | 21 | 21 | 14 |
| SAFE | 19 | 17 | 12 |
| SALES | 11 | 11 | 8 |
| CLIENTS | 9 | 8 | 5 |
| PURCHASES | 9 | 9 | 6 |
| BRANCHES | 8 | 7 | 4 |
| INVENTORY | 8 | 8 | 6 |
| EMPLOYEES | 7 | 7 | 5 |
| ACCESSORIES | 6 | 6 | 4 |
| INSTALLMENTS | 6 | 6 | 3 |
| PARTNERS | 6 | 5 | 2 |
| WAREHOUSES | 5 | 5 | 3 |
| DEVICES | 4 | 4 | 2 |
| SETTINGS | 3 | 3 | 1 |
| NOTIFICATIONS | 2 | 2 | 1 |
| SUPPLIERS | 2 | 2 | 2 |
| USERS | 1 | 1 | 0 |
| OTHER | 1 | 1 | 1 |
| **الإجمالي** | **128** | **122** | **69** |

**128 − 122 = 6** دوال ذرّية لا تكتب شيئًا: تقرأ عدة جداول وتحتاج صورة
متّسقة. هذه لا تُنقل كمعاملة عندنا لأن قراءاتنا متزامنة داخل عملية واحدة.

---

## 3. العمليات المركّبة — 44 عملية تكتب 4 جداول أو أكثر

هذه هي التي يستحيل نقلها «مسارًا واحدًا في كل مرة». الترتيب أدناه بالحجم:

| # | العملية | جداول الكتابة | خطوات | ذرّية |
|---|---|---:|---:|---|
| 1 | `POST shift-close` | **46** | 12 مجالًا | ✔ |
| 2 | `POST repairs/` — إضافة قطع للتذكرة | 13 | 5 | ✔ |
| 3 | `POST repairs/` — تقفيل/دفعة ورشة | 10 | 4 | ✔ |
| 4 | `POST return-invoice` | 10 | 6 | ✔ |
| 5 | `POST pos-checkout` | 9 | 4 | ✔ |
| 6 | `POST stocktakes/:id/commit-counted` | 9 | 5 | ✔ |
| 7 | `POST repairs/:id/refund` | 8 | 4 | ✔ |
| 8 | `POST warehouse-transfers` | 8 | 5 | ✔ |
| 9 | `POST warehouse-transfers/bulk` | 8 | 5 | ✔ |
| 10 | `POST stocktakes/:id/complete` | 8 | 5 | ✔ |
| 11 | `POST employee-salary-pay/` | 7 | 4 | ✔ |
| 12 | `POST installment-pay/:id` | 7 | 4 | ✔ |
| 13 | `POST suppliers-delete` | 7 | 3 | ✔ |
| 14 | `POST accessory-movements` | 6 | 4 | ✔ |
| 15 | `POST branches-delete` | 6 | 4 | ✔ |
| 16 | `POST employee-salary-add` | 6 | 4 | ✔ |
| 17 | `POST employee-salary-delete/` | 6 | 4 | ✔ |
| 18 | `POST installment-create` | 6 | 5 | ✔ |
| 19–44 | 26 عملية أخرى | 4–5 | 2–4 | ✔ |

---

## 4. الحالة القصوى: `shift-close` — 46 جدولًا في معاملة واحدة

هذه ليست «وظيفة». هي **نقطة تلاقي 12 مجالًا**. تفكيكها كما يقرأه الكود:

```
POST shift-close  (db.js — داخل db.transaction)
│
├─ 1. الدرج والخزنة
│    safe_transactions (INSERT — حركة تقفيل)
│    shift_closings   (INSERT — صف التقفيل)
│    cash_ledger      (UPDATE — ختم صفوف الشفت بـ shift_id)
│    transfer_wallets, transfer_wallet_movements, wallet_sms_transfers
│
├─ 2. الرواتب والأجور  ← يعتمد على 3
│    employee_salaries (INSERT/UPDATE)
│    employee_targets, employee_salary_deductions, employee_bonuses
│    employee_deductions, employee_advances
│    technician_commissions, sales_commissions
│
├─ 3. الحضور
│    employee_attendance, attendance_sessions
│    employee_vacations
│
├─ 4. الموظفون والمستخدمون
│    employees (UPDATE), users (UPDATE), user_permissions (UPDATE)
│    user_shifts
│
├─ 5. الأقساط  ← يعتمد على 6
│    installment_plans (UPDATE), installment_payments (INSERT)
│    installment_collections (INSERT)
│
├─ 6. المبيعات والمخزون
│    sales (UPDATE — ترحيل)
│    devices, accessories, repair_parts
│    accessory_movements, repair_parts_movements, repair_parts_pos_sales
│
├─ 7. المخازن
│    warehouses, warehouse_items, warehouse_movements
│    warehouse_transfers
│
├─ 8. الصيانة
│    repair_events (INSERT — إغلاق أحداث)
│
├─ 9. الإشعارات والواتساب
│    reminders, whatsapp_inbound_pending, whatsapp_send_queue
│    whatsapp_campaigns, whatsapp_campaign_recipients
│
├─ 10. الأمان والحماية
│    device_blacklist (UPDATE)
│
├─ 11. الإعداد والعدّادات
│    settings (UPDATE), invoice_counters (UPDATE)
│
└─ 12. التدقيق
     audit_log (INSERT)
```

**ما يحدث لو فشلت خطوة:** لا شيء — `db.transaction` يتراجع عن الـ46 كلها.
هذا سبب وجود المعاملة أصلًا: التقفيل إمّا تمّ بالكامل أو لم يبدأ.

**لماذا هذا يهمّ المخطط:** لو نُقلت `shift-close` كمسار واحد في مرحلة مبكرة،
فسيفشل في كل خطوة تعتمد على جدول لم يُنقل بعد (`employee_salaries`،
`installment_plans`، `repair_events`…). لهذا هي **آخر** مرحلة في
`IMPLEMENTATION-BLUEPRINT.md`، وليست الأولى رغم أنها الأكثر استخدامًا يوميًا.

---

## 5. خريطة الاعتماديات لخمس عمليات حرجة

### 5.1 `POST sell` — منفَّذ جزئيًا

```
sell
├─ [✔] قراءة الجهاز داخل المعاملة        devices (SELECT)
├─ [✔] التحقق in_stock
├─ [✔] INSERT sales                       sales
├─ [✔] UPDATE devices.status='sold'       devices
├─ [✔] INSERT cash_ledger                 cash_ledger
├─ [✔] ensureWalletId                     payment_wallets
├─ [✔] nextInvoiceNumber                  invoice_counters
├─ [✘] UPDATE clients.visit_count         clients          ← مفقود
├─ [✘] سياسة البيع بالخسارة              settings (SELECT)
└─ [✘] حد الائتمان                        sales (SUM) + clients
```
**ذرّي:** ✔ كل الخطوات المنفَّذة داخل `BEGIN IMMEDIATE`.
**الفجوة:** خطوتان معطوبتان في السلسلة لا في المعاملة.

### 5.2 `POST installment-create` / `installment-pay/:id` — غائبتان

```
installment-create
├─ [✘] INSERT installment_plans
├─ [✘] INSERT installment_payments (الدفعة الأولى)
├─ [✘] INSERT reminders
├─ [✘] INSERT cash_ledger
├─ [✘] UPDATE sales (ربط الخطة بالفاتورة)
└─ [✘] UPDATE devices
```
**الاعتماد:** يحتاج `sales` و`devices` و`reminders` — الثلاثة موجودة كجداول.
لا يحتاج وحدة جديدة. قابل للتنفيذ في مرحلة مبكرة نسبيًا.

### 5.3 `POST accessory-movements` — توريد إكسسوار، غائب

```
accessory-movements (توريد)
├─ [✘] INSERT accessory_movements (type='in')
├─ [✘] UPDATE accessories.quantity
├─ [✘] INSERT cash_ledger (kind='out')
├─ [✘] INSERT safe_transactions (type='purchase')
├─ [✘] INSERT supplier_transactions
└─ [✘] UPDATE suppliers.balance (أو حسابه اشتقاقًا)
```
**موجود في الجديد لكنه غير موصول:** `DayBackend.purchaseStock` في
`src/backend/day.js:139` ينفّذ هذه السلسلة بالضبط، ولا مسار يناديه. أرخص
مكسب في المخطط: توصيل مسار واحد بدل كتابة الوحدة.

### 5.4 `POST expense` (مصروف) — غائب

```
recordExpense
├─ [✘] INSERT safe_transactions (type='expense')
├─ [✘] INSERT cash_ledger (kind='out')
└─ [✘] (اختياري) expense_categories
```
**موجود في الجديد:** `DayBackend.recordExpense` (`day.js:202`)، غير موصول.

### 5.5 `POST stocktakes/:id/commit-counted` — غائب

```
commit-counted
├─ [✘] UPDATE stocktakes.status
├─ [✘] UPDATE stocktake_items (الكميات المعدودة)
├─ [✘] INSERT stocktake_adjustments (فرق لكل صنف)
├─ [✘] UPDATE accessories.quantity
├─ [✘] UPDATE repair_parts.quantity
├─ [✘] UPDATE devices.status
├─ [✘] INSERT accessory_movements (type='adjust')
├─ [✘] INSERT repair_parts_movements
└─ [✘] INSERT damaged_items (للناقص)
```
**أعقد من التوريد:** يمسّ ثلاثة أنواع أصناف بثلاث معادلات مختلفة.

---

## 6. العمليات الذرّية في الجديد — 13

| # | العملية | المسار | الجداول المكتوبة |
|---|---|---|---|
| 1 | بيع جهاز | `POST sell` | sales, devices, cash_ledger, payment_wallets, invoice_counters |
| 2 | بيع إكسسوار | `POST accessory-sale` | accessories, accessory_movements, cash_ledger, payment_wallets, invoice_counters |
| 3 | مرتجع جهاز | `POST return-sale` | sales, devices, cash_ledger, payment_wallets, invoice_counters |
| 4 | مرتجع فاتورة | `POST return-invoice` | sales, devices, accessories, accessory_movements, cash_ledger, payment_wallets, invoice_counters |
| 5 | تعديل بند فاتورة (جهاز) | `PUT edit-invoice-item` | sales, cash_ledger, supplier_transactions, audit_log |
| 6 | تعديل بند فاتورة (إكسسوار/قطعة) | `PUT edit-invoice-item` | نفسها |
| 7–13 | عمليات `DayBackend` | **بلا مسار** | safe_transactions, shift_closings, cash_ledger, accessory_movements |

**الملاحظة الحاسمة:** البنود 7–13 ذرّية ومُختبَرة، لكنها **غير قابلة للنداء**.
الميزانية الحقيقية للجديد ليست 13 عملية متاحة، بل **6**.

---

## 7. الترتيب الذي تفرضه الاعتماديات

الرسم أدناه ليس اختياريًا: كل سهم يعني «لا تعمل B قبل A».

```
        [settings, branches, users/auth]      ← موجودة
                    │
        ┌───────────┼────────────┐
        ▼           ▼            ▼
   [clients]   [suppliers]   [warehouses]
        │           │            │
        └─────┬─────┘            │
              ▼                  ▼
        [purchases / stock-in]  [warehouse_items]
              │                  │
              ▼                  ▼
        [accessories, repair_parts]  ← المخزون
              │
      ┌───────┼────────┬──────────┐
      ▼       ▼        ▼          ▼
   [sell] [repairs] [stocktake] [transfers]
      │       │        │          │
      ▼       ▼        ▼          ▼
   [installments] [technician_commissions] [damaged_items]
      │       │
      └───┬───┘
          ▼
    [employee_salaries, payroll]
          │
          ▼
    [safe_transactions, cash_ledger]   ← كل حركة نقدية تمرّ هنا
          │
          ▼
    [shift_closings]  ← تحتاج كل ما سبق
          │
          ▼
    [profit statement, reports]
```

**ثلاث قواعد مستخلصة من الرسم:**

1. **`safe_transactions` عقدة عنق.** 42 دالة في الأصل تكتب فيها. لا تقرير
   مالي ولا تقفيل شفت يصحّ قبل أن تُكتب من كل مصدر (بيع، مرتجع، مصروف،
   توريد، تحويل، راتب، قسط).
2. **`accessories`/`repair_parts` قبل كل شيء يبيع.** بيع إكسسوار يعمل اليوم
   لأنه يقرأ مخزونًا لم يُورَّد عبر التطبيق. على تنصيب جديد بلا استيراد،
   `quantity` صفر وكل بيع يفشل بـ`E_INSUFFICIENT_STOCK`.
3. **`shift_closings` آخر عقدة قبل التقارير.** لا يمكن اختبارها قبل أن تعمل
   كل مصادر الحركة النقدية.
