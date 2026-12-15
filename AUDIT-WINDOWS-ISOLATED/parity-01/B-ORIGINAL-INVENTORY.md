# B — جرد النظام الأصلي

**المصدر:** `D:/elos-full` — نسخة حرفية من التطبيق المثبَّت (V4.20).
**الطريقة:** استخراج آلي من `db.js` (٣٨٩ مسارًا)، ومن شجرة `renderer` (١١٠ ملف JS · ٤٩ شاشة HTML).
**ليس مصدرًا:** أسماء الملفات وحدها — كل رقم هنا مقروء من الشجرة.

---

## ١. الشاشات — ٤١ شاشة تنادي مسارات

مرتّبة بعدد المسارات تنازليًا. عمود «سكربتات» = عدد ملفات JS التي تحمّلها الشاشة، وهو مؤشر كثافة الوظائف.

| الشاشة | العنوان | مسارات | سكربتات |
|---|---|---|---|
| `pos.html` | نقطة البيع (POS) | 61 | 25 |
| `reports.html` | التقارير والتحليلات | 52 | 26 |
| `repairs.html` | الصيانة | 42 | 22 |
| `safe.html` | الخزينة | 37 | 14 |
| `employees.html` | إدارة الموظفين | 33 | 14 |
| `inventory.html` | المخزون | 31 | 26 |
| `settings.html` | الإعدادات | 30 | 21 |
| `transfers.html` | التحويلات | 30 | 15 |
| `expenses.html` | المصروفات | 26 | 20 |
| `purchases.html` | مشتريات الأجهزة | 26 | 29 |
| `clients.html` | إدارة العملاء | 25 | 24 |
| `app.html` | الشِل | 23 | 25 |
| `installments.html` | الأقساط | 23 | 15 |
| `pages/home.html` | الرئيسية | 21 | 0 |
| `suppliers.html` | إدارة الموردين | 20 | 17 |
| `users.html` | إدارة المستخدمين | 18 | 14 |
| `item-purchases.html` | توريدات الأصناف | 16 | 28 |
| `sales.html` | مبيعات الأجهزة | 16 | 19 |
| `repair-parts-sales.html` | مبيعات قطع الغيار | 15 | 22 |
| `warehouse-accessories.html` | مخزون الإكسسوارات | 15 | 23 |
| `pages/partners.html` | كشف حساب شريك | 15 | 2 |
| `accessory-sales.html` | مبيعات الإكسسوار | 14 | 18 |
| `repair-parts.html` | مخزن قطع الغيار | 14 | 26 |
| `sales-general.html` | المبيعات العامة | 11 | 16 |
| `general-accounts.html` | الحسابات العامة | 10 | 14 |
| `purchases-general.html` | المشتريات العامة | 10 | 15 |
| `warehouse-assets.html` | مخزن الأصول الثابتة | 10 | 11 |
| `archive.html` | الأرشيف | 9 | 10 |
| `network-setup.html` | إعداد الشبكة | 9 | 5 |
| `stocktake.html` | الجرد | 9 | 12 |
| `blacklist.html` | البلاك ليست | 8 | 8 |
| `damaged-items.html` | تقرير الهالك | 8 | 12 |
| `warehouses.html` | إدارة المخازن | 7 | 15 |
| `pages/marketing.html` | التسويق | 6 | 0 |
| `pages/reminders.html` | التذكيرات | 5 | 0 |
| `pages/shortages.html` | النواقص | 5 | 0 |
| `pages/debts.html` | المديونيات | 3 | 0 |
| `first-setup.html` | إعداد النظام | 2 | 2 |
| `pricing-margin-report.html` | هامش الجملة والقطاعي | 2 | 5 |
| `scanner-settings.html` | إعدادات السكانر | 1 | 4 |
| `pages/blacklist.html` | — | 1 | 1 |

**شاشات بلا نداءات مسار (٨):** `already-running.html` · `help.html` · `license.html` · `login.html` · `app.html` (الشِل نفسه) · `pages/accessories.html` · `pages/branches.html`\* · `pages/branch-transfers.html`\*

\* تنادي عبر سكربتاتها لا عبر وسوم `src`.

---

## ٢. الأقسام الوظيفية — كما تظهر في الشريط

الشريط السفلي عندهم: **١١ عنصرًا رئيسيًا**، أربعة منها بقوائم منسدلة، تغطي **٣٩ مسارًا**:

| العنصر | المسارات | القائمة المنسدلة |
|---|---|---|
| الرئيسية | `home` | — |
| نقطة البيع | `pos` | — |
| الصيانة | `repairs` | — |
| التحويلات | `transfers` | — |
| الأقساط | `installments` | — |
| المخزون | `warehouses` · `inventory` · `accessories` · `repair-parts` · `storage-assets` · `stocktake` · `damaged-items` | ✅ |
| المبيعات | `sales-general` · `sales` · `accessory-sales` · `repair-parts-sales` | ✅ |
| المشتريات | `purchases-general` · `purchases` · `accessory-purchases` · `repair-parts-purchases` | ✅ |
| الحسابات | `general-accounts` · `safe` · `expenses` · `clients` · `marketing` · `debts` · `shortages` · `suppliers` | ✅ |
| الإدارة | `employees` · `users` · `partners` · `branches` · `branch-transfers` · `reports` · `settings` · `reminders` · `archive` · `blacklist` | — |
| أدوات | `help` | — |

---

## ٣. تفكيك الوظائف — لا يُعدّ القسم وظيفة واحدة

### المبيعات (٤ شاشات · ٥٦ مسارًا)

| الوظيفة | المعرّف | المسار/السلوك |
|---|---|---|
| بيع جهاز نقدي | `F-SAL-01` | `POST sell` — يخصم من المخزون، يكتب `sales`، يحرّك الخزنة |
| بيع بالآجل | `F-SAL-02` | `sell` مع `paid < price` — الفرق يصبح دَينًا على العميل |
| بيع إكسسوار | `F-SAL-03` | `POST accessory-sale` — حركة `accessory_movements` |
| بيع قطعة غيار | `F-SAL-04` | `POST repair-parts-pos-sale` |
| خصم | `F-SAL-05` | `discount` + `discount-guard.js` (سقف حسب الصلاحية) |
| طرق دفع | `F-SAL-06` | `cash · visa · instapay · mixed · mobile_wallet · bank · transfer · deferred · installment` |
| تعليق فاتورة | `F-SAL-07` | `held-invoices` — تُستأنف لاحقًا |
| مرتجع سليم | `F-SAL-08` | `return-sale` — يرجع للمخزون |
| مرتجع تالف | `F-SAL-09` | `restock=false` — قيد تلف، التكلفة تبقى في الأرباح |
| إلغاء فاتورة | `F-SAL-10` | حذف/إلغاء مع عكس الأثر |
| طباعة | `F-SAL-11` | `receipt-builder.js` |

### الصيانة (٤٢ مسارًا)

`F-REP-01` إنشاء تذكرة · `F-REP-02` إسناد فني · `F-REP-03` إضافة قطع من المخزن · `F-REP-04` تسعير · `F-REP-05` دفعات (`repair_payments`) · `F-REP-06` تسليم · `F-REP-07` مرتجع · `F-REP-08` مؤشرات (واردة/جاهزة/متأخرة) · `F-REP-09` بيع قطعة من نقطة البيع مباشرة.

### الخزينة (٣٧ مسارًا)

`F-SAFE-01` سحب · `F-SAFE-02` إيداع · `F-SAFE-03` تحويل بين خزائن · `F-SAFE-04` رصيد رئيسي · `F-SAFE-05` حركة (`cash_ledger`) · `F-SAFE-06` حساب بنكي · `F-SAFE-07` مطابقة الوردية (`shift_closings`).

### المخزون (٧ شاشات)

`F-INV-01` إدخال جهاز (IMEI) · `F-INV-02` أرشفة · `F-INV-03` جرد (`stocktake`) · `F-INV-04` هالك · `F-INV-05` تحويل بين مخازن · `F-INV-06` حد أدنى · `F-INV-07` SKU وتجميع (`device-sku.js`).

### الموظفون (٣٣ مسارًا)

`F-EMP-01` إضافة · `F-EMP-02` راتب · `F-EMP-03` خصم · `F-EMP-04` مكافأة · `F-EMP-05` سلفة (طلب/موافقة/رفض/صرف) · `F-EMP-06` حضور وانصراف · `F-EMP-07` ربط بمستخدم.

---

## ٤. دورات العمل — الأثر الفعلي في القاعدة

**فاتورة شراء** (`F-PUR-01`):
`purchases` ← `purchase_items` ← `devices`/`accessories` (زيادة كمية) ← `suppliers` (رصيد المورد) ← `safe_transactions` (نقدًا) أو التزام ← `purchase_returns` عند الإرجاع ← تظهر في `reports` و`inventory-stats`.

**بيع جهاز** (`F-SAL-01`):
`devices.status → sold` ← `sales` صف جديد ← `cash_ledger` ← `clients` (إن آجل) ← `invoice_counters` (رقم الفاتورة) ← `audit_log`.

**مرتجع** (`F-SAL-08/09`):
`sales` صف `type='return'` ← `devices.status → in_stock` أو قيد تلف ← `cash_ledger` عكسي ← `return_request_keys` (منع التكرار) ← `sales.refund_amount` تراكمي.

**تذكرة صيانة** (`F-REP-01`):
`repair_tickets` ← `repair_ticket_parts` (خصم من `repair_parts`) ← `repair_payments` ← `cash_ledger` ← عند التسليم: `repair_tickets.status` + إيراد.

**تحويل مخزون** (`F-INV-05`): `branch_transfers` ← خصم من المصدر ← إضافة للهدف ← حالتان: في الطريق / مستلَم.

---

## ٥. التقارير — ٥٢ مسارًا في `reports.html`

التقارير مفكّكة في ١٤ ملفًا: `reports-core` · `reports-daily` · `reports-inventory` · `reports-sales` · `reports-purchases` · `reports-finance` · `reports-people` · `vat-report` · `tax-estimator` · `receipt-builder` · `stock-excel` · `daily-report-excel` · `wh-row-menu` · `invoice-edit`.

التصدير: Excel (`stock-excel` · `daily-report-excel`) · طباعة (`receipt-builder`) · PDF ضمنيًا عبر الطباعة.

التفصيل في `H-REPORTS-PRINTING.md`.

---

## ٦. الصلاحيات والإعدادات

- **٢٥ موردًا + ١٦ مفتاح صفحة = ٤١ نصًّا** يفحصه كودهم فعلًا، و**١٠ قدرات** (`capabilities`) ليست صلاحيات.
- **١٧٣ مدخلًا صريحًا** في `ROUTE_AUTHZ`، و**٦٦ قاعدة بادئة** في `getResourceFromRoute`.
- الإعدادات: ٣٠ مسارًا في `settings.html` تشمل عام، طباعة، نسخ احتياطي، صلاحيات، تشغيل، تكامل، اتصال، فروع، ترخيص.

---

## ٧. ما لا يعمل عندهم — عيوب موثَّقة (منفصلة عن الوصف)

هذه عيوب في الأصل نفسه، لا في فهمنا له. لا تُنسخ:

| العيب | الموضع |
|---|---|
| فلتر فرع بلا أقواس يُسرّب صفوفًا من فروع أخرى | `db.js:5683` |
| `pickRefund` يقصّ المبلغ صامتًا بـ`Math.min` — الكاشير لا يعلم | `db.js:8558-8563` |
| بيع آجل بلا عميل يُسقط الفرق صامتًا | `sell` |
| `accessories.html` شاشة يتيمة بلا مسار | شجرة `pages/` |
| `partners.html` مستند كامل يُحقن كجزء | `pages/partners.html` |
