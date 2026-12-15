# B2 — تتبّع التقارير: من العمود إلى الاستعلام (ELOS-PARITY-02)

**الوضع:** قراءة فقط. **الأدوات:** `trace-reports.js` → `report-tables.json` · `route-status.json`.

---

## ١. السطح

| المقياس | العدد |
|---|---|
| جداول تقرير في `reports.html` | **٣٧** |
| أعمدة (`<th>`) | **٢٧٥** |
| جداول لها `id` على `<table>` | **٠** |
| جداول لها `id` على `<tbody>` | **٣٧** — التمييز يتم بالـ`tbody` لا بالجدول |
| وحدات JS تغذّي الشاشة | ٦ (`reports-core`, `-daily`, `-finance`, `-inventory`, `-people`, `-purchases`, `-sales`) + ٣ مساندة |
| مسارات تناديها الشاشة | **٦٢** |

**ملاحظة بنيوية:** لا جدول واحد يحمل `id` على `<table>`. أي أن أي محاولة ربط بالجدول نفسه تفشل؛ الربط الصحيح بالـ`tbody`. هذا يفسّر فشل المحاولة الأولى في هذه الجولة قبل التصحيح.

---

## ٢. حالة المسارات التي تناديها شاشة التقارير — ٦٢ مسارًا

| الحالة | العدد | أمثلة |
|---|---|---|
| ✅ `PRESENT_AND_WORKING` | **٥٧** | `inventory` · `sales` · `accessories` · `repair-parts` · `safe-balance` · `vat-report` · `profit-statement` · `general-accounts-summary` · `partner-distributions` · `dashboard-timeseries` |
| ❌ `ROUTE_MISSING` | **٤** | `dashboard-kpis` (`reports-daily.js:983`) · `accessory-purchases` (`reports-purchases.js:25`) · `repairs/:id/total_cost` (`reports-people.js:852`) · `repairs/:id/create-adjustment` (`reports-people.js:948`) |
| ⚠️ `PARTIAL` | ١ | `edit-invoice-item` (PUT) — يكتب ٣ جداول من ٥ |

**الخلاصة:** شاشة التقارير هي **الأكثر تكاملًا في النظام** (٩٥ من ٩٩ زرًا يعمل، ٥٧ من ٦٢ مسارًا يعمل). السبب: التقارير قراءة، وسطح القراءة هو ما نُفِّذ أولًا وأوسع.

---

## ٣. الجداول الـ٣٧ وأعمدتها

| # | الجدول (`tbody`) | أعمدة | أول ٥ أعمدة |
|---|---|---|---|
| 1 | `drSalesTableBody` | 9 | # · النوع · الصنف · الكمية · سعر البيع |
| 2 | `drPurchasesTableBody` | 7 | # · النوع · الصنف · الكمية · سعر الشراء |
| 3 | `drRepairsTableBody` | 9 | # · رقم التذكرة · العميل · الجهاز · المشكلة |
| 4 | `drDamagedTableBody` | 10 | # · الوقت · النوع · الصنف · الكمية |
| 5 | `drExpensesTableBody` | 5 | # · البيان · المبلغ · المحفظة · الوقت |
| 6 | `drCashflowTableBody` | 6 | # · النوع · البيان · المبلغ · المحفظة |
| 7 | `topProductsBody` | 5 | # · المنتج · النوع · الكمية · الإيرادات |
| 8 | `topClientsBody` | 4 | # · العميل · المعاملات · الإجمالي |
| 9 | `devicesTableBody` | 9 | # · الجهاز · IMEI · المخزن · الحالة |
| 10 | `accessoriesTableBody` | 9 | # · المنتج · التصنيف · المخزن · الكمية |
| 11 | `repairPartsTableBody` | 9 | # · القطعة · التصنيف · المخزن · الكمية |
| 12 | `salesTableBody` | 10 | # · التاريخ · رقم الفاتورة · العميل · النوع |
| 13 | `repairsByTechnicianBody` | 3 | الفني · عدد التذاكر · إجمالي الإيراد |
| 14 | `repairsTableBody` | 14 | # · رقم التذكرة · العميل · الجهاز/الموديل · الحالة |
| 15 | `salesReturnsTableBody` | 9 | # · التاريخ · رقم الفاتورة · العميل · النوع |
| 16 | `salesReturnsMonthlyBody` | 6 | الشهر · عدد المرتجعات · أجهزة · إكسسوارات · إجمالي المستردات |
| 17 | `purchaseInvoicesBody` | 10 | # · رقم الفاتورة · التاريخ · المورد · عدد الأصناف |
| 18 | `devicePurchasesBody` | 7 | # · التاريخ · المورد · الجهاز · IMEI |
| 19 | `repairPartsPurchasesBody` | 8 | # · التاريخ · اسم القطعة · التصنيف · الكمية |
| 20 | `purchaseInvoiceItemsBody` | 5 | # · الصنف · الكمية · سعر الوحدة · الإجمالي |
| 21 | `purchaseReturnsTableBody` | 8 | # · التاريخ · المورد · النوع · المنتج |
| 22 | `purchaseReturnsMonthlyBody` | 6 | الشهر · عدد المرتجعات · أجهزة · إكسسوارات · قطع صيانة |
| 23 | `invoicesTableBody` | 12 | # · رقم الفاتورة · النوع · التاريخ · العميل |
| 24 | `partnersTableBody` | 9 | # · الشريك · نوع الشراكة · رأس المال · نسبة الأجهزة |
| 25 | `distributionsTableBody` | 7 | # · الشريك · الشهر · ربح الأجهزة · ربح الإكسسوارات |
| 26 | `cashflowTableBody` | 7 | # · التاريخ · المحفظة · النوع · الوصف |
| 27 | `topClientsTableBody` | 5 | # · العميل · المعاملات · الإجمالي · آخر معاملة |
| 28 | `topSuppliersTableBody` | 5 | # · المورد · التوريدات · الإجمالي · آخر توريد |
| 29 | `debtorsTableBody` | 5 | # · العميل · الهاتف · المبلغ المستحق · آخر معاملة |
| 30 | `creditorsTableBody` | 5 | # · المورد · الهاتف · المبلغ المستحق · آخر معاملة |
| 31 | `profitTransactionsBody` | 8 | # · التاريخ · النوع · المنتج · الكمية |
| 32 | `monthlyProfitBody` | 6 | الشهر · الإيرادات · التكاليف · صافي الربح · هامش الربح |
| 33 | `expensesTableBody` | 7 | # · التاريخ · الوقت · النوع · الوصف |
| 34 | `expensesMonthlyBody` | 5 | الشهر · عدد المعاملات · إجمالي المصروفات · المتوسط اليومي · أعلى مصروف |
| 35 | `mtReportTableBody` | 13 | # · التاريخ · الوقت · النوع · الاتجاه |
| 36 | `mtReportMonthlyBody` | 6 | الشهر · عدد التحويلات · إجمالي المبالغ · إجمالي العمولات · متوسط العمولة |
| 37 | `lowStockTableBody` | 7 | الصنف · الباركود · التصنيف · الكمية الحالية · الحد الأدنى |

---

## ٤. ما استُطيع ربطه آليًا — وما لا

`trace-reports.js` حلّ سلسلة «الجدول → دالة الرسم → دالة الجلب → المسار» لـ **١٣ جدولًا** من ٣٧. الباقي (٢٤) لا يُحلّ آليًا لأن:

- الدالة تستقبل الصفوف **وسيطًا** من محمّل أكبر لا يسمّيها بالاسم الحرفي، أو
- الصفوف تُخزَّن في كائن حالة مشترك ثم تُرسم لاحقًا.

**لذلك لن أقدّم جدولًا كاملًا «الجدول → المسار»**. الأرقام التي أستطيع الدفاع عنها:

| الجدول | المسار المؤكَّد | حالته |
|---|---|---|
| `devicesTableBody` | `GET inventory?${params}` | ✅ |
| `accessoriesTableBody` | `GET accessories` + `GET warehouses` | ✅ |
| `repairPartsTableBody` | `GET repair-parts` + `GET warehouses` | ✅ |
| `lowStockTableBody` | `GET accessories?low_stock=true` · `GET repair-parts?low_stock=true` | ✅ |
| `invoicesTableBody` | `GET repair-parts-pos-sales?include_returned=true` | ✅ |
| `cashflowTableBody` | `GET safe-balance` + `GET safe-transactions` | ✅ |
| `debtorsTableBody` / `creditorsTableBody` | ٧ مسارات: `inventory-stats` · `accessories?report_summary` · `repair-parts?capital_summary` · `warehouses` · `cash-balance` · `safe-balance` · `general-accounts-summary` | ✅ كلها |
| `repairsTableBody` | `PUT repairs/:id/total_cost` (تعديل) + `GET repairs` | ⚠️ الكتابة مفقودة |

الـ٢٤ الباقية: **`UNVERIFIED`** — تحتاج التقاط شبكة وقت التشغيل (سجلّ `elos-db://` أثناء فتح كل تقرير). هذا اختبار معزول محدد وقابل للتنفيذ، لا «غير معروف» مطلق.

---

## ٥. ثلاث سلاسل موثَّقة بالكامل — عمودًا بعمود

### ٥-١. قائمة الدخل (`profit-statement`)

| الخطوة | الموضع |
|---|---|
| النداء | `general-accounts.js:136` `GET profit-statement?from=&to=` |
| المسار الجديد | `elos-db.js:883` → `views.profitStatement` (`db-views.js:2932`) |
| الحساب | `computeStatement` (`statement.js`) |
| المصدر | `sales` · `accessory_movements` · `repair_parts_pos_sales` · `repair_payments` · `repair_ticket_parts` · `money_transfers` · `safe_transactions` · `devices` · `damaged_items` |

**مقارنة المفاتيح مع الأصل (`db.js:2196`):** متطابقة بالكامل — `period` · `categories` (٧ فئات: devices, accessories, repair_parts, repairs, transfers, other_revenue, manual_profit) · `sales_revenue` · `sales_count` · `total_revenue` · `total_cogs` · `gross_profit` · `operating_expenses` · `damaged` (٨ حقول) · `net_profit` · `margin` · `owner_withdrawals` · `capital_expenses`. الجديد يزيد `gross_margin` فقط.

**الحكم:** `FUNCTIONAL_MATCH` على الشكل، **`UNVERIFIED` على الأرقام** — تحتاج فاتورة مرجعية ومقارنة صافية.

### ٥-٢. تقرير الضريبة (`vat-report`)

| الخطوة | الموضع |
|---|---|
| النداء | `vat-report.js:52` |
| المسار | `elos-db.js:935` → `views.vatReport` (`db-views.js:4370`) |
| الحساب | داخل SQL: `returned_ratio = 1 - ta.net` · `taxable = taxable_gross × net` · `vat = vat_gross × net` · `vat_returned = vat_gross × (1 - net)` |
| المصدر | `sales` ⋈ `devices` ⋈ `clients` + `accessory_movements` + `repair_parts_pos_sales` |

**نقطة دقيقة:** `net` يأتي من `EXPR.devices.net` — نفس تعبير الأصل في `db/stats.js`. أي أن معامل المرتجع الجزئي محسوب بالطريقة نفسها. `FUNCTIONAL_MATCH`، `CODE_CONFIRMED` على الصيغة.

### ٥-٣. تقرير النواقص (`lowStock`)

| الخطوة | الموضع |
|---|---|
| النداء | `reports-inventory.js:786-787` |
| المسارات | `accessories?low_stock=true` · `repair-parts?low_stock=true` |
| الفلتر | في SQL: `quantity <= min_stock` |
| الأعمدة | الصنف · الباركود · التصنيف · الكمية الحالية · الحد الأدنى · النقص · الإجراء |

**الحكم:** `PRESENT_AND_WORKING`. العمودان «النقص» و«الإجراء» محسوبان في JS من عمودين مُعادَين — لا حساب مالي، فلا يخالف قاعدة «لا حساب في الجديد».

---

## ٦. قاعدة «الصفر ليس إنجازًا» — أين تنطبق

البريف: «عمود يعرض صفرًا لأن قيمته مفقودة لا يُعدّ منفَّذًا».

| الحالة | أين توجد | الحكم |
|---|---|---|
| عمود يُحسب من حقل غير مُعاد | `damaged.repair_parts_in_cogs` — يُعاد من `rep_damaged` في SQL | ✅ يُحسب، لا صفر ثابت |
| عمود يُحسب من جدول لا يكتبه الجديد | `repairsTableBody` — «إجمالي التكلفة» من `repair_tickets.total_cost` | ⚠️ الجدول لا يُكتب → العمود صفر دائمًا في التشغيل الجديد |
| عمود يعتمد على `expense_categories` | تقارير المصروفات | ⚠️ الجدول لا يُكتب → التصنيف فارغ |
| عمود يعتمد على `partner_profit_distributions` | `distributionsTableBody` | ⚠️ لا يُكتب → الجدول فارغ دائمًا |
| عمود يعتمد على `money_transfers.commission` | `mtReportTableBody` | ⚠️ `money-transfers` قراءة فقط → لا تحويلات جديدة |

**أي أن ٤ جداول من ٣٧ ستعرض أصفارًا أو فراغًا دائمًا في التشغيل الجديد** — لا لأن الاستعلام خاطئ، بل لأن الجدول الذي يغذّيه لا يُكتب. هذه هي الحالة التي حذّر منها البريف بالضبط، وقد حُدِّدت.

---

## ٧. الطباعة والتصدير

| الوظيفة | التنفيذ | الحالة |
|---|---|---|
| طباعة | `window.print()` عبر جسر `preload.js` (`contextBridge`) | `PRESENT_AND_WORKING` — لا يمرّ بمسار |
| تصدير CSV | `GET export-csv?table=…` — `db-views.js:2942` | ✅ مسجَّل، ٨ جداول مدعومة (`sales`, `clients`, `suppliers`, `accessories`, `repair_tickets`, `cash_ledger`, `purchases`, `employees`) |
| تصدير Excel | `libs/xlsx.full.min.js` محلي | محلي |
| PDF | `libs/html2pdf.min.js` محلي | محلي |

**التصدير لا يمرّ بـ`elos-db` في Excel/PDF** — يبني الملف في المتصفح من صفوف محمّلة. فحالته تابعة لحالة الجدول الذي يصدّره، لا لمسار مستقل.
