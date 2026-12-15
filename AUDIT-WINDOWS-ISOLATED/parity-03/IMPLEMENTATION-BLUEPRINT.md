# ELOS — مخطط التنفيذ (14 مرحلة مرتَّبة بالاعتماديات)

**الجولة:** ELOS-PARITY-03 · قراءة فقط — **لا تنفيذ في هذه الجولة**
**القاعدة:** لا تبدأ مرحلة قبل أن تكتمل سابقتها. الترتيب مشتق من
`TRANSACTION-DEPENDENCIES.md §7`، لا من الأهمية ولا من السهولة.

> **ممنوع بدء التنفيذ قبل موافقة منفصلة.** هذا الملف خريطة، لا أمر شغل.

---

## كيف تُقرأ المرحلة

كل مرحلة فيها ستة عناصر: **الوظائف** (مسارات بأفعالها) · **الملفات** (ما
يُعدَّل) · **الجداول** (ما يُكتب) · **الاعتماديات** (ما يجب أن يعمل قبلها) ·
**اختبارات القبول** (ما يُثبت الإنجاز) · **شرط الإنجاز** (ما يجعلها «تمّت»
لا «كُتبت»).

**قاعدة الاختبار الملزمة:** كل اختبار قبول يعمل على **قاعدة معزولة**، ويكتب
ثم يقرأ ثم يراجع. لا اختبار يمرّ بقيمة ثابتة في الردّ. ولا اختبار يعدّل
`D:/elos-full` أو التنصيب الحقيقي.

---

## المرحلة 0 — الأساس: إصلاح الموجود قبل إضافة الغائب

**لماذا أولًا:** خمسة أخطاء في الكود القائم تُفسد أي ميزة تُبنى فوقها. بناء
الرواتب على رصيد عميل معطوب يعطي رواتب صحيحة على بيانات خاطئة.

**الوظائف:** لا مسارات جديدة. إصلاحات:

| # | الإصلاح | الملف | السطر |
|---|---|---|---|
| 0.1 | `num()` يفحص `Number.isFinite` | `src/main/elos-db.js` | 68 |
| 0.2 | تنقيح الإعدادات الحساسة (`SENSITIVE_SETTING_KEYS` + `redact`) | `src/main/db-views.js` + `elos-db.js` | `settings` |
| 0.3 | `clientBalanceSQL` الكامل (11 مصطلحًا) بدل `_balance` | `src/backend/clients.js` | 81 |
| 0.4 | `opening_balance` و`credit_limit` و`branch_id` في إنشاء العميل | `src/backend/clients.js` | `create` |
| 0.5 | توصيل `DayBackend` بـ`ctx` + 4 مسارات | `src/main/main.js` + `elos-db.js` | 242 |
| 0.6 | `existing_client` في جذر الردّ + `code: 'PHONE_EXISTS'` | `src/backend/clients.js` | `create` |
| 0.7 | تقريب نقدي في `statement.js` | `src/main/statement.js` | `computeStatement` |
| 0.8 | 401 مقابل 403 للحساب المعطَّل | `src/main/elos-db.js` | 1519 |

**الجداول:** `clients`, `safe_transactions`, `shift_closings` (عبر 0.5).

**اختبارات القبول:**
1. عميل برصيد افتتاحي 3,000 يظهر رصيده 3,000 في `GET clients`.
2. عميل عليه فاتورة 10,000 سدّد 4,000 ثم سدّد 3,000 من صفحة العملاء →
   الرصيد 3,000 (لا 6,000).
3. `GET settings` بمستخدم «كاشير» لا يُرجع `mobile_link_sync_token`.
4. `num('abc')` يعطي 0 لا `NaN`.
5. عميل يُنشأ من فرع 3 يحمل `branch_id = 3`.
6. `POST open-shift` ثم `POST expense` ثم `POST close-shift` تنجح،
   و`safe_transactions` فيه 3 صفوف.

**شرط الإنجاز:** الستة تمرّ، و`git status` يُظهر ملفات المرحلة فقط، و271
اختبارًا قائمًا تبقى خضراء.

---

## المرحلة 1 — الإعداد والفروع

**الوظائف (9):** `POST settings` · `PUT settings/:key` · `POST branches-add` ·
`POST branches-update` · `POST branches-delete` · `POST branches/set-device` ·
`POST branches/join*` (6) — يُنفَّذ منها ما يلزم محليًا.

**الملفات:** `src/main/db-views.js` (كتابة إعداد)، `src/backend/branches.js` (جديد)،
`src/main/elos-db.js` (`ROUTES_METHOD`).

**الجداول:** `settings`, `branches`, `sync_control`, `invoice_counters`,
`barcode_config`.

**الاعتماديات:** المرحلة 0 (تنقيح الإعدادات يجب أن يسبق كتابتها).

**اختبارات القبول:**
1. حفظ إعداد ثم إعادة تشغيل التطبيق → القيمة باقية.
2. حفظ إعداد بفرع 2 لا يغيّر قيمة فرع 1.
3. تبديل فرع الجهاز يكتب `sync_control.branch_id`، و`GET branch-scopes`
   يعكس التغيير بعد إعادة التشغيل.
4. حذف فرع لا يحذف صفوفه المالية (الأصل يكتب `is_active=0`).

**شرط الإنجاز:** الإعدادات تُحفظ وتبقى بعد إعادة التشغيل — وهو أول شرط في
موجز الجولة السابقة («هل تبقى القيم بعد إعادة تحميل الشاشة وإعادة تشغيل
التطبيق؟»).

---

## المرحلة 2 — البيانات المرجعية: موردون، أصناف، عملاء

**الوظائف (12):** `POST suppliers-add` · `POST suppliers-update` ·
`POST suppliers-delete` · `POST accessories` · `PUT accessories/:id` ·
`DELETE accessories/:id` · `POST repair-parts` · `PUT repair-parts/:id` ·
`DELETE repair-parts/:id` · `PUT clients/:id` · `DELETE clients/:id` ·
`GET clients?stats=true&filter=`

**الملفات:** `src/backend/suppliers.js` (جديد), `accessories.js` (جديد),
`repair-parts.js` (جديد), `clients.js` (توسيع).

**الجداول:** `suppliers`, `accessories`, `repair_parts`, `clients`,
`client_adjustments`.

**الاعتماديات:** المرحلة 1 (الفرع يجب أن يُحدَّد قبل أن تُنسب الأصناف إليه).

**اختبارات القبول:**
1. إضافة صنف بكمية 10 ثم قراءته → 10.
2. تعديل سعر صنف لا يغيّر كميته.
3. حذف صنف له حركات → رفض (أو حذف ناعم) برسالة صريحة.
4. `GET clients?stats=true` يعيد 12 مفتاحًا بنفس أسماء الأصل.
5. مورد برصيد افتتاحي 5,000 يظهر 5,000 في `GET suppliers`.

**شرط الإنجاز:** `DATABASE-COVERAGE-MATRIX` تنتقل من `WRITE_MISSING` إلى
`WRITTEN_BOTH` لأربعة جداول: `suppliers`, `accessories`, `repair_parts`, `clients`.

---

## المرحلة 3 — المخازن

**الوظائف (7):** `GET/POST warehouses` · `PUT/DELETE warehouses/:id` ·
`GET warehouse-items` · `POST warehouse-items` (نقل صنف لمخزن).

**الملفات:** `src/backend/warehouses.js` (جديد).

**الجداول:** `warehouses`, `warehouse_items`, `warehouse_movements`.

**الاعتماديات:** المرحلة 2 (لا مخزن بلا أصناف).

**اختبارات القبول:** إنشاء مخزن · إضافة صنف إليه · نقل صنف بين مخزنين
ينتج صفَّي حركة متعاكسين · حذف مخزن فيه أصناف يُرفض.

**شرط الإنجاز:** `warehouse_movements` يُكتب، و`GET warehouse-items` يعكس
الكميات بعد كل نقل.

---

## المرحلة 4 — المشتريات والتوريد

**الوظائف (14):** `POST purchase-add` · `POST purchase-edit` ·
`DELETE purchases/:id` · `POST purchase-return` ·
`POST accessory-purchase-return` · `POST repair-parts-purchase-return` ·
`GET purchases-feed` · `GET item-ledger` · `GET accessory-purchases` ·
`POST purchase-invoices` · `PUT/DELETE purchase-invoices/:id` ·
`POST accessory-movements` (توريد) · `POST inventory-add` ·
`POST inventory-bulk-add`.

**الملفات:** `src/backend/purchases.js` (جديد), `accessories.js` (توسيع),
`day.js` (توصيل `purchaseStock`).

**الجداول:** `purchases`, `purchase_invoices`, `purchase_invoice_items`,
`purchase_returns`, `accessory_movements`, `repair_parts_movements`,
`devices`, `supplier_transactions`, `cash_ledger`, `safe_transactions`.

**الاعتماديات:** المرحلة 3 + المرحلة 0.5 (`purchaseStock`).

**اختبارات القبول:**
1. توريد 10 إكسسوارات بتكلفة 100 → `accessories.quantity` +10،
   `accessory_movements` صف `type='in'`، `cash_ledger` صف `kind='out'` بـ1000.
2. مرتجع مورد 2 وحدة → الكمية −2، ورصيد المورد يعود.
3. شراء جهاز → `devices` صف جديد بحالة `in_stock`.
4. فشل في منتصف توريد (صنف غير موجود) → **لا صف واحد مكتوب** (اختبار التراجع).

**شرط الإنجاز:** `accessories` و`repair_parts` تُورَّد عبر التطبيق، فيصير
البيع ممكنًا على تنصيب جديد بلا استيراد.

---

## المرحلة 5 — إكمال البيع

**الوظائف (4 موجودة، تُوسَّع):** `POST sell` · `POST accessory-sale` ·
`POST pos-checkout` (جديد) · `GET held-invoices` + حفظ/استرجاع.

**ما يُضاف إلى `sell`:**
- `extra_fees`, `vat_amount`/`vat_rate` عبر `resolveVat`
- `supplier_id` (بيع لمورد)
- `payment_methods` (تقسيم الدفع)
- `name`/`phone` لعميل نقدي
- `is_wholesale`
- سياسة البيع بالخسارة (`lossSalePolicy`)
- حد الائتمان للعميل
- آجل/أقساط (`deferred`, `installment`)
- **`UPDATE clients.visit_count, last_visit`**

**الملفات:** `src/backend/devices.js`, `slice.js`, `money.js` (نقل `resolveVat`).

**الجداول:** `sales`, `clients`, `settings` (قراءة السياسة).

**الاعتماديات:** المرحلة 4 (لا بيع بلا مخزون) + المرحلة 0.3 (الرصيد).

**اختبارات القبول:**
1. بيع بـ`extra_fees=50` → الإيراد في البيان يزيد 50.
2. بيع بـ`vat_amount` مطابق للنسبة → `vat_amount` مخزَّن، والإيراد يُطرح منه.
3. بيع بخصم يجعل السعر تحت التكلفة مع `lossSalePolicy='block'` → رفض 400.
4. بيع آجل 10,000 مدفوع 4,000 لعميل بحد ائتمان 5,000 → رفض.
5. بيع آجل 10,000 مدفوع 4,000 لعميل بحد 20,000 → نجاح، ورصيد العميل 6,000.
6. بعد البيع: `clients.visit_count` زاد 1 و`last_visit` تغيّر.

**شرط الإنجاز:** `POST sell` ينتقل من `PARTIAL_IMPLEMENTATION` إلى
`EXACT_CODE_MATCH` في المصفوفة، مع 6 اختبارات تمرّ.

---

## المرحلة 6 — إكمال المرتجع

**الوظائف (2 موجودة، تُوسَّع):** `POST return-sale` · `POST return-invoice`.

**ما يُضاف:** `safe_transactions` عند المرتجع · `restock` · منع التكرار
بمفتاح طلب (`return_request_keys`) · `repair_parts_movements` ·
`repair_parts_pos_sales` · `accessory_movements`.

**الملفات:** `src/backend/returns.js`.

**الجداول:** `safe_transactions`, `return_request_keys`,
`repair_parts_movements`, `repair_parts_pos_sales`, `accessory_movements`.

**الاعتماديات:** المرحلة 5 (لا مرتجع بلا بيع كامل الحقول).

**اختبارات القبول:**
1. مرتجع كامل → `sales.status='returned'`، الجهاز يعود `in_stock`،
   `safe_transactions` صف، رصيد العميل يعود صفرًا.
2. إرسال نفس الطلب مرتين بنفس المفتاح → الثانية تُرفض 409 ولا تُنشئ صفًّا.
3. مرتجع جزئي 2 من 5 → معامل الصافي 0.6 في البيان.
4. `withdrew_from_safe` يعكس قيمة حقيقية لا صفرًا ثابتًا.

**شرط الإنجاز:** `return-sale` و`return-invoice` ينتقلان إلى
`EXACT_CODE_MATCH`؛ و`return_request_keys` من `WRITE_MISSING` إلى `WRITTEN_BOTH`.

---

## المرحلة 7 — الصيانة

**الوظائف (24):** إنشاء/تعديل/حذف تذكرة · إضافة قطع · تحصيل دفعة ·
تغيير حالة · `GET repairs/kpis` · `GET repairs/:id` · `GET repair-part-history/:id` ·
`POST repairs/:id/refund` · `GET repairs/:id/events` · `POST repairs/:id/events` ·
`GET repairs/:id/adjustments` · `POST repairs/:id/create-adjustment` ·
`POST repairs/:id/aggregates` · `POST repair-part-sale`.

**الملفات:** `src/backend/repairs.js` (جديد، ~1,200 سطر متوقَّع).

**الجداول:** `repair_tickets`, `repair_ticket_parts`, `repair_payments`,
`repair_events`, `repair_status_history`, `repair_parts`,
`repair_parts_movements`, `repair_parts_pos_sales`, `technician_commissions`,
`invoice_counters`.

**الاعتماديات:** المرحلة 2 (قطع الغيار) + المرحلة 4 (توريدها) + المرحلة 6
(منطق المرتجع مشترك).

**اختبارات القبول:**
1. تذكرة جديدة → رقم تذكرة من العدّاد، حالة `pending`.
2. إضافة قطعة → `repair_parts.quantity` ينقص، `repair_parts_movements` صف.
3. تحصيل دفعة → `repair_payments` صف + `safe_transactions` صف + `cash_ledger` صف.
4. تذكرة برصيد صفر → لا تظهر في ديون العميل.
5. استرداد → `technician_commissions` صف سالب.
6. فشل تحصيل (مبلغ سالب) → لا صف في أي من الجداول الثلاثة.

**شرط الإنجاز:** 14 جدول صيانة تنتقل من `WRITE_MISSING` إلى `WRITTEN_BOTH`،
و`GET repairs` يعيد تذاكر حقيقية بدل قائمة فارغة.

---

## المرحلة 8 — الخزنة الكاملة

**الوظائف (22):** `POST safe-transaction-add` · `POST safe-transaction-edit` ·
`POST safe-transaction-delete` · `POST safe-transactions-bulk-delete` ·
`POST safe-transfer-add` · `POST transfer-to-cash-drawer` ·
`GET/POST safe-transaction-templates` · `GET expense-recurring` ·
`POST/PUT/DELETE payment-wallets` · `GET wallet-transactions` ·
`GET cash-ledger` + `POST` · `GET/POST bank-accounts` ·
`POST safe-month-close`.

**الملفات:** `src/backend/safe.js` (جديد), `day.js` (توصيل `recordExpense`),
`wallets.js` (توسيع).

**الجداول:** `safe_transactions`, `safe_transaction_edits`,
`safe_transaction_templates`, `safe_month_closings`, `payment_wallets`,
`bank_accounts`, `cash_ledger`, `money_transfers`, `transfer_wallets`,
`transfer_wallet_movements`, `expense_categories`.

**الاعتماديات:** المرحلة 5 و6 و7 (كل مصدر حركة نقدية يجب أن يكون مغلقًا
قبل تعديل الحركة يدويًا — وإلا فُقد أثر التعديل).

**اختبارات القبول:**
1. إضافة مصروف → `safe_transactions` + `cash_ledger`، ورصيد الخزنة ينقص.
2. تعديل مبلغ حركة → `safe_transaction_edits` يحفظ القيمة القديمة.
3. حذف حركة (ناعم) → `deleted_at`، والرصيد يعود، والسجل يبقى.
4. تحويل بين محفظتين → رصيد الأولى ينقص والثانية يزيد بنفس المبلغ،
   والإجمالي لا يتغيّر (`internal_transfer`).
5. إنشاء محفظة → `payment_wallets` صف `is_default`.

**شرط الإنجاز:** `safe_transactions` (42 كتابة عندهم) يصبح قابلًا للكتابة من
6 مصادر مختلفة على الأقل، و`GET safe-balance` يعكس كل تغيير.

---

## المرحلة 9 — الموظفون والرواتب

**الوظائف (26):** `GET/POST employees` · `GET employee-statement` ·
`POST employee-salary-add` · `POST employee-salary-pay` ·
`POST employee-salary-delete` · `POST employee-salary-deduction-*` ·
`GET/POST employee-attendance` · `POST employee-clock` ·
`POST attendance-session-*` · `POST employee-advance-*` ·
`POST employee-bonus-*` · `POST employee-vacation-*` · `GET/POST employee-targets` ·
`GET my-sales-target`.

**الملفات:** `src/backend/employees.js` (جديد، الأكبر في المخطط).

**الجداول (11):** `employees`, `employee_salaries`, `employee_salary_deductions`,
`employee_deductions`, `employee_bonuses`, `employee_advances`,
`employee_attendance`, `attendance_sessions`, `employee_vacations`,
`employee_targets`, `sales_commissions`, `technician_commissions`.

**الاعتماديات:** المرحلة 7 (عمولات الفنيين) + المرحلة 8 (الدفع من الخزنة).

**اختبارات القبول:**
1. موظف براتب 5,000 + مكافأة 500 + خصم 200 + سلفة 1,000 → صافي 4,300.
2. صرف الراتب → `safe_transactions` + `cash_ledger`، والسلفة تُصفَّر.
3. بصمة حضور → `attendance_sessions` صف، والتأخير يُحسب من الإعداد.
4. صرف نفس الراتب مرتين → رفض 409.

**شرط الإنجاز:** 11 جدولًا تنتقل إلى `WRITTEN_BOTH`؛ وصافي الراتب يطابق
المعادلة `EQ-21` في `FINANCIAL-CALCULATIONS-MATRIX.csv`.

---

## المرحلة 10 — الأقساط

**الوظائف (11):** `POST installment-create` · `POST installment-pay/:id` ·
`GET installment-plans` · `GET installment/:id` · `POST installment-cancel` ·
`GET installment-overdue` · `POST installment-reschedule` ·
`GET installment-collections`.

**الملفات:** `src/backend/installments.js` (جديد).

**الجداول:** `installment_plans`, `installment_payments`,
`installment_collections`, `reminders`, `sales`, `safe_transactions`, `cash_ledger`.

**الاعتماديات:** المرحلة 5 (البيع الآجل) + المرحلة 8 (الخزنة).

**اختبارات القبول:**
1. خطة 12,000 على 6 أقساط → كل قسط 2,000، ومجموع الأقساط = الإجمالي بالضبط.
2. تحصيل قسط → `installment_payments` + `safe_transactions` + `cash_ledger`،
   والمتبقي ينقص.
3. قسط متأخر → يظهر في `installment-overdue` ويُنشئ `reminders`.
4. تحصيل زائد → يُرفض أو يُسجَّل كدفعة مقدّمة (قرار مالك).

**شرط الإنجاز:** `installment_plans` و`installment_payments` تُكتب،
ومعادلة `EQ-22` تُثبت بالاختبار.

---

## المرحلة 11 — الشركاء والحسابات العامة

**الوظائف (12):** `GET/POST partners` · `PUT/DELETE partners/:id` ·
`POST partner-transaction-add` · `POST partner-profit-distribute` ·
`GET partner-distributions` · `POST partner-calculate-profits` ·
`GET partner-draws` · `POST partner-draw` · `GET general-accounts-summary`.

**الملفات:** `src/backend/partners.js` (جديد).

**الجداول:** `partners`, `partner_transactions`, `partner_profit_distributions`,
`general_accounts`.

**الاعتماديات:** المرحلة 8 (السحوبات من الخزنة) + المرحلة 4/5/7 (الأرباح
المحسوبة).

**اختبارات القبول:**
1. شريك بنسبة 30% على ربح 10,000 → استحقاق 3,000.
2. توزيع الأرباح → صف في `partner_profit_distributions` وحركة خزنة.
3. سحب شريك يقلّل رصيده ولا يُحسب مصروفًا في البيان (الأصل يستثنيه).
4. مجموع أنصبة الشركاء = صافي الربح القابل للتوزيع.

**شرط الإنجاز:** معادلة توزيع الأرباح موثَّقة في
`FINANCIAL-CALCULATIONS-MATRIX.csv` ومُختبَرة.

---

## المرحلة 12 — الجرد والتحويلات والهالك

**الوظائف (17):** `GET/POST stocktakes` · `GET stocktakes/:id` ·
`GET/PUT stocktakes/:id/items` · `POST stocktakes/:id/count` ·
`POST stocktakes/:id/complete` · `POST stocktakes/:id/commit-counted` ·
`POST warehouse-transfers` · `POST warehouse-transfers/bulk` ·
`GET warehouse-transfers` · `POST warehouse-transfers/:id/receive` ·
`GET damaged-items` · `POST damaged-items` · `GET shortages` ·
`GET shortages/summary` · `POST branch-transfers/*`.

**الملفات:** `src/backend/stocktake.js` (جديد), `warehouses.js` (توسيع).

**الجداول:** `stocktakes`, `stocktake_items`, `stocktake_adjustments`,
`damaged_items`, `warehouse_transfers`, `warehouse_transfer_receipts`,
`warehouse_movements`, `warehouse_items`, `accessory_movements`,
`repair_parts_movements`.

**الاعتماديات:** المرحلة 3 و4 (المخازن والمخزون) + المرحلة 8 (الخزنة، لأن
الجرد يكتب فروق قيمة).

**اختبارات القبول:**
1. جرد 10 أصناف، 8 مطابق و2 ناقص → `stocktake_adjustments` صفان فقط.
2. إتمام الجرد → كميات الأصناف تُصحَّح، وحركات `adjust` تُكتب.
3. الناقص يظهر في `damaged_items` بقيمة الخسارة.
4. تحويل بين مخزنين → صفّا حركة متعاكسان، والإجمالي ثابت.

**شرط الإنجاز:** `stocktakes` و`stocktake_items` و`stocktake_adjustments`
و`damaged_items` تُكتب؛ ومعادلة الخسارة تدخل البيان (`EQ-12`).

---

## المرحلة 13 — فتح الشفت وتقفيله

**الوظائف (6):** `POST open-shift` · `POST close-shift` · `GET shift-closings` ·
`GET shift-closings/:id` · `GET expected-cash` · `POST shift-reopen`.

**الملفات:** `src/backend/day.js` (موجود — يُوسَّع), `elos-db.js` (مسارات).

**الجداول:** `shift_closings` + **كل ما سبق** (46 جدولًا في `shift-close`).

**الاعتماديات:** **كل المراحل 0–12.** هذه آخر مرحلة لأنها تجمع الجميع.

**اختبارات القبول:**
1. فتح شفت بـ1,000 → `shift_closings` صف مفتوح.
2. بيع نقدي 500 + مصروف 200 → النقد المتوقع 1,300.
3. تقفيل بـ1,250 → فرق −50 مسجَّل وموثَّق.
4. تقفيل ثم محاولة بيع في نفس الشفت → رفض.
5. **اختبار التراجع:** فشل في خطوة 40 من 46 → لا صف واحد مكتوب في الـ46.
6. تقفيل شفت يكتب `employee_salaries` و`installment_*` و`repair_events`
   إن كانت لتلك الفترة مستحقات.

**شرط الإنجاز:** `shift_closings` يُكتب، و`GET shift-closings` يعرض تقفيلات
حقيقية، وتقرير البيان لليوم يطابق مجموع حركات الشفت.

---

## ما بعد المرحلة 13 — ليس نقصًا في النواة

| البند | التصنيف | لماذا خارج المراحل |
|---|---|---|
| `sync` و`api/network/*` (18) | قرار منتج | مزامنة سحابية/شبكة — تحتاج جواب مالك (`UNRESOLVED` U2) |
| `whatsapp_*` (4 جداول) | تكامل خارجي | يحتاج خدمة خارجية واعتمادًا |
| `create-backup` / `restore` (7) | موجود جزئيًا | `backup-archive.js` يعمل؛ المسار ناقص |
| `license/*` (3) | موجود 5/9 | الترخيص يعمل؛ الناقص إضافات |
| `audit_log` | جزئي | يُكتب في `edit-invoice-item` فقط؛ يجب أن يُكتب في كل كتابة |
| 21 جدولًا «غير مستخدم» | مراجعة | بعضها مهجور في الأصل نفسه (`UNRESOLVED` U5) |

---

## تقدير حجم العمل — بعدد المسارات لا بعدد الأيام

| المرحلة | مسارات | ملفات جديدة | جداول تُكتب | المخاطرة |
|---|---:|---:|---:|---|
| 0 | 4 (موجودة) | 0 | 3 | **عالية** — تمسّ شغّالًا |
| 1 | 9 | 1 | 5 | متوسطة |
| 2 | 12 | 3 | 5 | متوسطة |
| 3 | 7 | 1 | 3 | منخفضة |
| 4 | 14 | 1 | 10 | **عالية** — مال ومخزون |
| 5 | 4 | 0 | 3 | **عالية** — تمسّ البيع الشغّال |
| 6 | 2 | 0 | 5 | **عالية** — تمسّ المرتجع الشغّال |
| 7 | 24 | 1 | 10 | **عالية** |
| 8 | 22 | 1 | 11 | **عالية** |
| 9 | 26 | 1 | 12 | **عالية** |
| 10 | 11 | 1 | 7 | متوسطة |
| 11 | 12 | 1 | 4 | متوسطة |
| 12 | 17 | 2 | 10 | **عالية** |
| 13 | 6 | 0 | 46 (مشتركة) | **الأعلى** |
| **الإجمالي** | **170** | **13** | **76** | |

**170 مسارًا** مقابل 391 غائبة: الفرق (221) يقع في البنود الخارجة عن النواة
(§ أعلاه) وفي الأفعال الفرعية التي تُغطّى بمسار واحد.

---

## قواعد إلزامية خلال كل مرحلة

1. **لا تُعَد كتابة ما يعمل.** `suppliers`, `statement.js`, `safeWalletBalances`,
   `supplierBalanceSQL` منقولة نصًّا — تُستدعى لا تُنسخ.
2. **لا يُغيَّر المخطط.** 113 جدولًا تكفي. أي حاجة لجدول جديد = توقّف واسأل.
3. **لا تُغيَّر الشاشة.** إن احتاج مسار جديد شكل ردّ مختلفًا، فالمشكلة في
   المسار لا في الشاشة.
4. **كل كتابة داخل `withTransaction`.** لا استثناء.
5. **كل مسار جديد يدخل `ROUTES` + `authz.gen.json`** — وإلا صار 501 أو 403.
6. **كل مرحلة تُغلق بـ`DATABASE-COVERAGE-MATRIX` محدَّثة** — الجداول التي
   انتقلت من `WRITE_MISSING` إلى `WRITTEN_BOTH` هي مقياس التقدّم الحقيقي،
   لا عدد المسارات.
