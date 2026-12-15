# ELOS — مقارنة منطق العمل (الأصل ↔ الجديد)

**الجولة:** ELOS-PARITY-03 · قراءة فقط
**الطريقة:** مقارنة أربعة محاور لكل وظيفة — (أ) المدخلات، (ب) منطق العمل، (ج) عمليات القاعدة، (د) الردّ.

---

## 0. لماذا 9 وظائف لا 514

المصفوفة الكاملة (514 صفًّا) في `MASTER-FUNCTION-MATRIX.csv`. منها **80** حالة
`PRESENT_UNVERIFIED` — أي أن المسار والفعل ومجموعة الجداول المكتوبة متطابقة،
والمنطق لم يُقارن. هذا الملف يُجري المقارنة الفعلية على **تسعة** منها: تلك
التي إمّا تحمل مالًا، أو تكتب بيانات، أو تحرس بيانات حساسة.

**لماذا لا أكثر:** المقارنة السطرية لكل الثمانين تحتاج جلسة كاملة أخرى،
وادّعاء إنجازها بلا فعل هو بالضبط ما منعه الموجز (*«لا تستخدم تقديرات غير
موثقة على أنها نتائج مؤكدة»*). الـ74 الباقية مُدرجة بالاسم في §3، ولكل واحدة
خطوة التحقق التي تحسمها — لا حكم مسبق.

**النتيجة المختصرة:** مسار واحد من التسعة `EXACT_CODE_MATCH`؛ خمسة تنزل إلى
`RESULT_CONTRACT_DIFFERENT` أو `BUSINESS_LOGIC_DIFFERENT`؛ ثلاثة
`PARTIAL_IMPLEMENTATION`. أي أن نسبة «المطابق تمامًا» في العيّنة العميقة
**1 من 9**، لا 80 من 80.

---

## 1. المقارنات العميقة

### 1.1 `GET settings` — `RESULT_CONTRACT_DIFFERENT` (أمني)

| المحور | الأصل (`db.js:23945`) | الجديد (`db-views.js` → `settings`) |
|---|---|---|
| المدخلات | `key`, `category` | `key`, `category` — مطابق |
| منطق | يفلتر المفاتيح الحساسة: `SENSITIVE_SETTING_KEYS = {mobile_link_sync_token, mobile_link_password}` + أي مفتاح يطابق `/_ (token\|secret\|password)$/`. لغير المدير: المفتاح الحساس يُعاد `null`، والقائمة الكاملة تُمرَّر عبر `redactSensitiveSettings` | **لا فلترة ولا تنقيح**. كل إعداد يُعاد لكل مستخدم مصادَق |
| القاعدة | `SELECT key, value FROM settings WHERE branch_id = 0 OR branch_id = ?` — نفس الترتيب (الشركة ثم الفرع) | نفس الاستعلام ونفس الترتيب |
| الردّ | كائن `{key: value}` أو `{[key]: null}` | نفس الشكل |

**الفجوة:** مستخدم بدور «كاشير» يستطيع قراءة `mobile_link_sync_token` و
`mobile_link_password` عبر `GET elos-db://settings`. الأصل يحجبها عنه.

**الدليل:** `db.js:23851-23865` (المجموعة والتنقيح) مقابل غياب أي مطابقة لـ
`sensitive`/`redact` في `src/main/db-views.js` و`src/main/elos-db.js`
(`grep -rn "sensitive\|redact" src/main/` ← صفر نتيجة).

**الأثر:** تصنيف أمني، لا وظيفي. يُصلَح بإضافة `SENSITIVE_SETTING_KEYS` +
`isSensitiveSettingKey` + التنقيح في `db-views.js:settings` وفي بوابة
`elos-db.js` (لأن `session.role` متاح هناك لا في `views`).

---

### 1.2 `GET suppliers` — `EXACT_CODE_MATCH`

مقارنة سطرية كاملة بين `db.js:14104-14203` و`db-views.js:suppliers`.

| المحور | النتيجة |
|---|---|
| المدخلات | `id`, `q`, `filter` (debt/credit/zero/new/late), `sort`, `dir`, `page`, `pageSize` — **كلها مدعومة** |
| منطق | نفس `supplierBalanceSQL` + نفس `supplierLiveWhere` + نفس `arNormSQL` للاسم + نفس `last_transaction` بخمسة مصادر بـ`COALESCE` |
| القاعدة | نفس الاستعلام؛ `stats` تُحسب على المجموعة المفلترة بنفس الصيغة |
| الردّ | `{data, pagination:{page,pageSize,total,totalPages,hasNext,hasPrev}, stats:{total_suppliers,total_debt,total_credit}}` — نفس المفاتيح والقيم |

**الفروق الشكلية فقط (لا تغيّر سلوكًا):** الأصل يحسب `totalPages` بـ
`Math.ceil(total/pageSize)` في JS، والجديد بـ`CAST((COUNT(*)+@pageSize-1)/@pageSize AS INTEGER)`
في SQL — نفس الناتج. و`hasNext` عند الأصل `page*pageSize < total`، وعند الجديد
`pageNo < totalPages` — متكافئان.

**الحدّ الأعلى:** الأصل `LIMIT 500` عند غياب `page`؛ الجديد **بلا حدّ** في هذا
الفرع (`if (!page) return ... .all(args)`). فرق سلوكي حقيقي في متجر بأكثر من
500 مورد، لكنه ليس خطأ — الجديد يعيد كل الموردين بدل 500.

---

### 1.3 `GET clients` — `RESULT_CONTRACT_DIFFERENT`

| المحور | الأصل (`db.js:12692`) | الجديد (`elos-db.js:417` → `ClientBackend.list`) |
|---|---|---|
| `stats=true` | استعلام واحد ينتج 12 مفتاحًا: `total_clients, total_debt, debtors_count, total_credit, creditors_count, avg_balance, highest_debt, new_this_month, high_debt_count, no_phone_count, top{name,bal}` + `today_collected` من **ثلاثة مصادر** | **غير مدعوم** — البارامتر يُهمَل ويُعاد مصفوفة |
| `filter` | `debt` مدعوم | **غير مدعوم** |
| ترقيم | `page`/`pageSize` | **غير مدعوم** — `limit: all==='1' ? 100000 : 500` |
| الرصيد لكل عميل | `clientBalanceSQL` داخل الاستعلام | `this._balance(row.id)` — استعلام لكل عميل (N+1) |
| الردّ | مصفوفة أو كائن إحصاءات | مصفوفة دائمًا |

**الأثر على الشاشة:** كروت صفحة العملاء الستة تعتمد `stats=true`. عند غيابه
تحسب الواجهة من المصفوفة المحمّلة — وهي مقطوعة عند 500 — فتعطي **رقمًا ناقصًا
بثقة**. الأصل أصلح هذا صراحةً (تعليق `db.js:12700`). أي أن الجديد يُعيد إنتاج
العيب الذي أُصلح في الأصل.

**الأثر الأدائي:** `_balance()` لكل عميل = 500 استعلامًا لصفحة واحدة. الأصل
استعلام واحد بـ`MATERIALIZED` CTE.

---

### 1.4 `GET profit-statement` — `RESULT_CONTRACT_DIFFERENT`

| المحور | الأصل (`db.js:2200`) | الجديد (`statement.js:computeStatement`) |
|---|---|---|
| المصادر | 13 استعلامًا منفصلًا | CTE واحدة بـ13 فرعًا — نفس المصادر بالحرف |
| معادلة الإيراد | `Σ categories.revenue` | نفسها، مجموع صريح في SQL |
| معادلة التكلفة | `Σ categories.cost` | نفسها |
| صافي | `gross − opex − scrapped − stockDamaged` | نفسها |
| الهامش | `round(net/rev*1000)/10` | `ROUND(ROUND(net*1000.0/NULLIF(rev,0))/10.0, 1)` — متكافئ |
| **التقريب** | `r2()` = `roundMoney` على **كل رقم نقدي** | **لا تقريب** — قيم `SUM` الخام كما هي |
| **المفاتيح** | 12 مفتاحًا | 13 مفتاحًا — زائد `gross_margin` |

**الفجوة الأولى (كمّية):** `dev_rev`, `acc_rev`, `part_rev`, `rep_rev`, `total_revenue`,
`total_cogs`, `gross_profit`, `net_profit`, وكل `categories[*]` تُعاد بكسور عشرية
غير مقرّبة. مثال: بيع بـ`199.99` وخصم `0.333` يعطي `199.657` عند الجديد و
`199.66` عند الأصل. على مدى شهر تتراكم الفروق في مطابقة الخزنة.

**الفجوة الثانية (عقدية):** `gross_margin` مفتاح لا يعيده الأصل. إضافة مفتاح
لا تكسر قارئًا، لكنها تخالف «نفس شكل الردّ».

**الفجوة الثالثة (مقبولة وموثّقة):** الجديد **لا** ينقل `stats.EXPR.purchases`
و`groupedStatsSelect` و`mergeStats` — وثّق ذلك في رأس `statement.js` صراحةً،
ولا يحتاجها البيان. هذا نقل ناقص **مقصود** لا سهو.

---

### 1.5 `POST sell` — `PARTIAL_IMPLEMENTATION`

أهم عملية في النظام. الأصل `db.js:7309-7570` (261 سطرًا)، الجديد
`devices.js:sellDevice` (~200 سطرًا).

**(أ) المدخلات**

| الحقل | الأصل | الجديد | الأثر |
|---|---|---|---|
| `id`, `price`, `discount` | ✔ | ✔ | — |
| `amount_paid` | ✔ | ✔ (لكن يُرفض إن < الصافي) | لا بيع جزئي |
| `client_id` | ✔ | ✔ (يتحقق من `is_active=1`) | — |
| `payment_method` | 9 قيم مسموحة | `walletTypeFor()` | قيم غير معروفة قد تُسقَط |
| `extra_fees` | ✔ يدخل الصافي | **مفقود** | رسوم إضافية لا تُسجَّل |
| `vat_amount` / `vat_rate` | `resolveVat()` يحسبها | **مفقود** | لا ضريبة على البيع |
| `supplier_id` | ✔ (بيع لمورد) | **مفقود** | — |
| `payment_methods` (تقسيم الدفع) | ✔ JSON | **مفقود** | — |
| `invoice_number` | ✔ خارجي | **مفقود** | — |
| `name`/`phone` (عميل نقدي) | ✔ | **مفقود** | — |
| `is_wholesale` | ✔ | **مفقود** | — |

**(ب) منطق العمل**

| القاعدة | الأصل | الجديد |
|---|---|---|
| الجهاز `in_stock` | ✔ داخل المعاملة | ✔ داخل المعاملة |
| سياسة البيع بالخسارة (`lossSalePolicy='block'`) | ✔ | **مفقودة** |
| حد الائتمان للعميل | ✔ يحسب الرصيد الجاري ويرفض التجاوز | **مفقود** |
| منع «البيع الشبح» | يسمح بالآجل مع عميل، ويرفض غير المدفوع بلا عميل | يرفض أي `paid < net` بكود `CREDIT_NOT_SUPPORTED` |
| آجل / أقساط | ✔ `deferred` و`installment` | **مرفوض** |
| رقم الفاتورة | `nextInvoiceNumber` | ✔ داخل المعاملة (أفضل: لا يُحرق عند الفشل) |

**(ج) القاعدة**

| الجدول | الأصل | الجديد |
|---|---|---|
| `sales` | INSERT | INSERT |
| `devices` | UPDATE status=sold | UPDATE status=sold |
| `cash_ledger` | INSERT (مسارَان: كاش/محفظة) | INSERT |
| `clients` | **UPDATE `last_visit`, `visit_count+1`** | **لا شيء** |
| `payment_wallets` | ✔ | ✔ |
| `invoice_counters` | ✔ | ✔ |

**(د) الردّ:** الأصل `{ok:true, saleId}` — الجديد نفسه. ✔

**الفجوة القابلة للقياس:** إحصاء زيارات العميل (`visit_count`, `last_visit`)
لا يتقدّم أبدًا في الجديد. شاشة العميل تعرض «عدد الزيارات» و«آخر زيارة» —
وكلاهما سيتجمّد عند القيمة الابتدائية. هذا ليس نقصًا في ميزة جانبية: هو
العمود الذي تستخدمه شاشة العملاء للترتيب والتصفية بـ«آخر نشاط».

---

### 1.6 `POST accessory-sale` — `PARTIAL_IMPLEMENTATION`

| المحور | الأصل (`db.js:27072`) | الجديد (`slice.js:createSale`) |
|---|---|---|
| المدخلات | `accessory_id, quantity, payment_method, client_id, invoice_number, discount, paid_amount, extra_fees, vat_amount` | `itemId, quantity, paymentMethod, clientId, invoiceNumber` |
| آجل/جزئي | ✔ (`remaining`, `paid_amount`) | **كاش كامل فقط** — و`remaining: 0` **بالبناء** |
| الخصم | ✔ | **مفقود** |
| الضريبة | ✔ | **مفقودة** |
| الربح | ✔ `profit` في الردّ | **لا يُرسل** (بدل أن يُختلق) |
| الجداول | `accessories, accessory_movements, cash_ledger, payment_wallets, invoice_counters` | نفسها + `clients` عند وجود عميل |
| المعاملة | ✔ | ✔ |

**ملاحظة إيجابية موثّقة:** إسقاط `profit` من الردّ بدل إرسال صفر هو القرار
الصحيح — الصفر يُقرأ «ربح صفر»، والغياب يُقرأ «لا نعرف». سجّله كودُهم صراحةً
في تعليق `elos-db.js:305`.

**الفجوة:** `remaining: 0` **يُرسَل** رغم أنه ليس صفرًا حقيقيًا — هو صفر
بالبناء لأن البيع كاش. الشاشة تعرضه «0» في فاتورة قد تكون آجلة عند الأصل.
هذا يخالف قاعدة الموجز: *«عمود يعرض صفرًا لأن قيمته غائبة لا يُعدّ منفَّذًا»*.
التصحيح: إمّا رفض `paid_amount < total` برسالة صريحة، أو إرسال `remaining`
الحقيقي.

---

### 1.7 `POST return-sale` — `PARTIAL_IMPLEMENTATION`

| المحور | الأصل (`db.js:9707`) | الجديد (`returns.js:createDeviceReturn`) |
|---|---|---|
| المدخلات | `sale_id, refund_amount, reason, restock, wallet_type, wallet_id, is_deferred_return` | `saleId, refundAmount, reason, openQtySeen` |
| `restock` (إرجاع للمخزون) | ✔ | **مفقود** — قرار ثابت |
| السحب من الخزنة عند نقص الدرج | ✔ `withdrew_from_safe` | **لا يسحب** — و`withdrew_from_safe: 0` **بالبناء** |
| مرتجع جزئي بالكمية | ✔ | ✔ عبر `openQtySeen` |
| الجداول | `sales, devices, safe_transactions, cash_ledger, repair_parts_movements, repair_parts_pos_sales, accessory_movements, return_request_keys` | `sales, devices, cash_ledger, payment_wallets, invoice_counters` |

**الفجوة الأولى:** `safe_transactions` لا يُكتب — الأصل يسجّل حركة خزنة عند
المرتجع. الأثر: تقرير الخزنة لا يرى المرتجعات.

**الفجوة الثانية:** `withdrew_from_safe: 0` يُرسَل كأنه نتيجة، وهو ثابت. نفس
مشكلة `remaining` أعلاه.

**الفجوة الثالثة:** `return_request_keys` (منع تكرار المرتجع) غير موجود —
الأصل يمنع تنفيذ نفس المرتجع مرتين بمفتاح طلب. الجديد يعتمد على
`openQtySeen` وحده؛ إعادة إرسال الطلب قد تُنتج مرتجعًا مزدوجًا. **هذه فجوة
سلامة بيانات، لا فجوة ميزة.**

---

### 1.8 `POST clients-add` — `BUSINESS_LOGIC_DIFFERENT`

| الحقل | الأصل (`db.js:12926`) | الجديد (`clients.js:create`) |
|---|---|---|
| `name` | ✔ (100 حرفًا) | ✔ (`NAME_MAX`) |
| `phone` | `sanitizePhone` | `normalisePhone` + `^\d{6,15}$` — **قد يرفض صيغًا قبلها الأصل** |
| `address` | ✔ (200) | ✔ (`ADDRESS_MAX`) |
| `notes` | ✔ | ✔ |
| `category` | `regular\|vip\|new` | نفسها |
| `client_type` | `sales\|repair\|both` | نفسها |
| **`opening_balance`** | **✔ يُخزَّن في `opening_balance`** | **يُهمَل — يُكتب 0** |
| **`credit_limit`** | **✔ يُخزَّن** | **يُهمَل تمامًا** |
| **`branch_id`** | `ownBranchOnly` — فرع الجهاز | **مثبَّت `1`** |
| تكرار الهاتف | `{error, code:'PHONE_EXISTS', existing_client:{…}}` | `{error, code:'E_CLIENT_PHONE_EXISTS', details:{existingClient:{…}}}` |

**ثلاث فجوات حقيقية:**

1. **`opening_balance` و`credit_limit` يُسقطان صامتين.** المستخدم يكتب رصيدًا
   افتتاحيًا 5,000 في الشاشة، فيُحفظ صفرًا. لا خطأ، لا تحذير. هذه **خسارة
   بيانات صامتة**.
2. **`branch_id = 1` مثبَّت.** عميل يُنشأ من فرع 3 يُسجَّل في فرع 1. كل
   تقارير الفروع تنحرف من أول عميل.
3. **مفتاح كود الخطأ تغيّر، و`existing_client` انتقل من الجذر إلى `details`.**
   شاشة الصيانة تقرأ `existing_client` لعرض «العميل مسجَّل — اربطه». ستجده
   `undefined`.

---

### 1.9 `GET safe-balance` — `READ_ONLY`

| المحور | الأصل (`db.js:19498`) | الجديد (`db-views.js:safeBalance`) |
|---|---|---|
| الرصيد | `safeTotals` من `db/stats.js` | نفس المعادلة (`SAFE_IN − SAFE_OUT` مع استثناء `internal_transfer`) |
| `days` | ✔ `today`/`yesterday` | ✔ |
| `breakdown=1` | `by_wallet` + `today_by_category` + `drawer_today` | ✔ منقولة |
| **تهيئة المحافظ** | **ينشئ المحافظ الافتراضية الناقصة** (`cash`, `mobile_wallet`, `bank`) بفحص `ownBranchOnly` | **لا شيء** |

**الفجوة:** على تنصيب جديد، أو على فرع أُنشئ ولم تُنسخ محافظه، الأصل يُصلح
نفسه؛ الجديد يعيد `balance: 0` و`by_wallet: []` بلا إشارة إلى السبب. الشاشة
تعرض «لا محافظ» — وهذا صحيح، لكنه لا يقول للمستخدم أن المشكلة في التهيئة لا
في الخزنة.

**ملاحظة دقيقة:** `walletBalanceSql` عندهم يقرأ `payment_wallets` وليس
`safe_transactions` وحده — فإن كانت المحافظ موجودة، الأرقام صحيحة.

---

## 2. جدول نتائج المقارنة العميقة

| # | المسار | الحالة بعد المقارنة | الفجوة في كلمة |
|---|---|---|---|
| 1 | `GET settings` | `RESULT_CONTRACT_DIFFERENT` | لا تنقيح للمفاتيح الحساسة — تسريب أمني |
| 2 | `GET suppliers` | `EXACT_CODE_MATCH` | مطابق (فرق `LIMIT 500` فقط) |
| 3 | `GET clients` | `RESULT_CONTRACT_DIFFERENT` | `stats=true` و`filter` وترقيم غائبة |
| 4 | `GET profit-statement` | `RESULT_CONTRACT_DIFFERENT` | لا تقريب نقدي + مفتاح زائد |
| 5 | `POST sell` | `PARTIAL_IMPLEMENTATION` | كاش فقط؛ لا `clients` write |
| 6 | `POST accessory-sale` | `PARTIAL_IMPLEMENTATION` | كاش فقط؛ `remaining` ثابت |
| 7 | `POST return-sale` | `PARTIAL_IMPLEMENTATION` | لا `safe_transactions`؛ لا منع تكرار |
| 8 | `POST clients-add` | `BUSINESS_LOGIC_DIFFERENT` | إسقاط رصيد افتتاحي وحد ائتمان؛ فرع مثبَّت |
| 9 | `GET safe-balance` | `READ_ONLY` | لا تهيئة تلقائية للمحافظ |

---

## 3. الـ74 الباقية — بأسمائها وخطوة الحسم

هذه تبقى `PRESENT_UNVERIFIED` **بقرار**، لا بإغفال. خطوة الحسم واحدة للجميع:
**مقارنة سطرية بين جسم المعالج عندهم ودالة القراءة عندنا، محورًا محورًا.**
أُدرجت هنا لأنها لم تُقارن بعد، ولأن إسقاطها من الإحصاء ممنوع بالموجز.
القائمة مستخرجة آليًا من `MASTER-FUNCTION-MATRIX.csv` لا مكتوبة يدويًا.

| المجال | العدد | المسارات |
|---|---:|---|
| INVENTORY | 7 | `damaged-items` · `product-search` · `repair-parts-pos-sales` · `shortages/summary` · `shortages` · `repair-parts` · `repair-parts-sales` |
| PURCHASES | 7 | `purchase-returns` · `repair-parts-purchase-returns` · `purchases` · `accessory-purchases` · `purchase-invoices` · `purchase-invoices/:id` · `repair-parts-purchases` |
| SAFE | 7 | `safe-transactions` · `cash-balance` · `shift-closings` · `shift-closings/:id` · `money-transfers` · `money-transfers-summary` · `drawer-wallets-balance` |
| DEVICES | 5 | `inventory` · `inventory-stats` · `device-brands` · `devices` · `device-history/:id` |
| LICENCE | 5 | `license/status` · `license/machine-id` · `license/activate` · `license/start-trial` · `license/trial-status` |
| REPAIRS | 5 | `repair-part-history/:id` · `repairs/kpis` · `repairs/damaged-parts` · `repairs` · `repairs/:id` |
| USERS | 5 | `auth/verify` · `session/keepalive` · `sessions` · `session-terminate` · `current-user-role` |
| REPORTS | 4 | `dashboard-kpis` · `dashboard-timeseries` · `dashboard-alerts` · `dashboard-extra-profits` |
| SALES | 4 | `held-invoices` · `sales-return-fees` · `sales-general-stats` · `invoice/:n` |
| WAREHOUSES | 4 | `warehouses` · `warehouses/:id` · `warehouse-items` · `warehouse-items/:id` |
| ACCESSORIES | 3 | `accessory-history/:id` · `accessories` · `accessory-movements` |
| ACCOUNTS | 3 | `vat-report` · `zakat-business-snapshot` · `general-accounts-summary` |
| BRANCHES | 3 | `branches` · `branches/current` · `branch-scopes` |
| PARTNERS | 3 | `partners` · `partner-calculate-profits` · `partner-distributions` |
| BACKUP | 2 | `create-backup` · `backup-history` |
| CLIENTS | 2 | `clients/top` · `loyalty-summary` |
| AUDIT | 1 | `audit-log` |
| EMPLOYEES | 1 | `my-sales-target` |
| NOTIFICATIONS | 1 | `reminders` |
| OTHER | 1 | `main-safe-balance` |
| SUPPLIERS | 1 | `supplier-transactions` |
| **الإجمالي** | **74** | |

**ما يجعل الحسم ممكنًا بسرعة:** الأدوات موجودة. `new-functions.json` يحمل لكل
مسار جدول `chain` — سلسلة النداءات حتى العمق 6 مع الملف والدالة. فمقارنة
مسار واحد = قراءة جسم الأصل (سطر معلوم في المصفوفة) + قراءة `chain` +
الدالة النهائية. لا بحث.

---

## 4. نمط متكرر عبر الـ9

ثلاثة أنماط تكرّرت في المقارنات التسع، ويُتوقّع تكرارها في الباقي:

**النمط 1 — «قيمة ثابتة تُرسَل كأنها نتيجة».** `remaining: 0` و
`withdrew_from_safe: 0`. القيمة صحيحة بالبناء لحالتنا، لكنها ليست نتيجة حساب.
الشاشة لا تفرّق. الإصلاح: إرسال القيمة الحقيقية أو حذف المفتاح.

**النمط 2 — «عمود يُكتب صفرًا/ثابتًا بدل القيمة المُدخلة».** `opening_balance`,
`credit_limit`, `branch_id`. هذه أخطر من النمط 1 لأنها **تفقد إدخال المستخدم**
بلا إشارة.

**النمط 3 — «فلتر/بارامتر يُهمَل فيُعاد جواب أعمّ».** `stats=true`,
`filter=debt`, `page`. لا خطأ، لكن الشاشة تعرض رقمًا مختلف المعنى.

الأنماط الثلاثة قابلة للفحص الآلي لاحقًا: ابحث عن `: 0` و`: false` في كائنات
الردّ، وعن بارامترات `url.searchParams.get` غير المستخدمة. هذا ما تفعله
المرحلة 0 من المخطط.
