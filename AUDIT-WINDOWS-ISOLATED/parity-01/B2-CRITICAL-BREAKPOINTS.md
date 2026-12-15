# B2 — نقاط الانكسار الحرجة وقائمة التنفيذ (ELOS-PARITY-02)

**الوضع:** قراءة فقط. لا كود تغيّر في هذه الجولة.
**الغرض:** تحويل ٥١٥ زوج «مسار/فعل» و١٬٤٣٣ زرًا إلى **قائمة مهام مرتّبة بتبعياتها**، لا إلى تقرير آخر.

---

## ١. الاختناق الواحد الذي يفسّر ٥٢٪ من النقص

ليست ٢٦٨ مسارًا ناقصًا ٢٦٨ قرارًا مستقلًا. هي **١٢ عائلة وظيفية** غابت طبقة كتابتها:

| العائلة | جداولها | المسارات المفقودة | الشاشات المتأثرة |
|---|---|---|---|
| الموظفون | `employees`, `employee_*` (٨ جداول) | ~٣٥ | `employees.html` · `pages/home` |
| المصروفات | `expense_categories`, `safe_transactions` (كتابة) | ~٨ | `expenses.html` · `safe.html` |
| المشتريات | `purchases`, `purchase_invoices`, `purchase_invoice_items`, `purchase_returns` | ~١٥ | `item-purchases.html` · `purchases.html` |
| الصيانة (كتابة) | `repair_tickets`, `repair_parts`, `repair_payments`, `repair_events` | ~٢٥ | `repairs.html` · `repair-parts.html` |
| الخزينة (كتابة) | `safe_transactions`, `safe_transaction_templates`, `money_transfers` | ~٢٠ | `safe.html` · `transfers.html` |
| الأقساط | `installment_plans`, `installment_payments` | ~١٢ | `installments.html` |
| المخازن (كتابة) | `warehouses`, `warehouse_transfers`, `warehouse_items` | ~١٢ | `warehouses.html` · `warehouse-accessories.html` |
| الشركاء | `partners`, `partner_transactions`, `partner_profit_distributions` | ~٨ | `pages/partners.html` |
| الموردون (كتابة) | `suppliers`, `supplier_transactions` | ~٦ | `suppliers.html` |
| الجرد | `stocktakes`, `stocktake_items`, `stocktake_adjustments` | ~١٠ | `stocktake.html` |
| الإعدادات | `settings` | ١ (POST) | `settings.html` · كل شاشة تقرأ إعدادًا |
| المستخدمون | `users`, `user_permissions` | ٣ | `users.html` |

**قراءة مهمة:** تسجيل مسار واحد (`POST settings`) يفتح ٧٦ حقلًا وكل شاشة تعتمد على إعداد. وتسجيل عائلة الخزينة يفتح ١٦ نافذة. الأثر مضاعِف، والترتيب أدناه مبني عليه.

---

## ٢. سبع نقاط انكسار حرجة — مرتّبة بالأثر لا بالسهولة

### 🔴 C1 — الإعدادات تُفقد عند كل تحميل

| | |
|---|---|
| **الأثر** | ٧٦ حقلًا × كل شاشة تقرأ إعدادًا (الطباعة، العملة، الضريبة، نقاط الولاء، الحد الأدنى للمخزون…) |
| **السبب المركّب** | `POST settings` غير مسجَّل (٥٠١) **+** `loadSettings` يكتب `{}` فوق `localStorage` (`settings.js:931`) |
| **الدليل** | `CODE_CONFIRMED` — `settings.js:836`, `:841`, `:931` · `elos-db.js:491` |
| **لماذا حرجة** | لا تُفقد عند إعادة التشغيل فقط، بل عند **كل تحديث للصفحة**. أي إعداد يضبطه المستخدم يُمحى أمام عينيه |
| **ما يلزم** | تسجيل `POST settings` (كتابة `settings` بمفاتيح `key/value/category/branch_id`) |
| **التبعية** | لا شيء — أول ما يُنفَّذ |

### 🔴 C2 — مصادقة المدير معطّلة

| | |
|---|---|
| **الأثر** | فتح الدرج، تجاوز حد الخصم، إلغاء فاتورة، أي إجراء يحتاج موافقة مدير |
| **السبب** | `auth/verify-admin` (POST) غير مسجَّل — `pos.js:10553` |
| **الدليل** | `CODE_CONFIRMED` |
| **الفشل مغلق** | `data.success` يبقى `undefined` → يُرفض. **لا ثغرة**، لكن الوظيفة معطّلة |
| **ما يلزم** | تسجيل المسار + مقارنة `password_hash` من `auth_users` |
| **التبعية** | يعتمد على C6 (نموذج المستخدمين) |

### 🔴 C3 — الخزينة: ١٦ نافذة من ٢٢ معطّلة

| | |
|---|---|
| **الأثر** | كل إيداع/سحب/مصروف/تحويل/مطابقة/تقرير خزينة |
| **السبب** | `safe-transaction-add` · `safe-transaction-edit` · `safe-transaction-delete` · `safe-transfer-add` · `safe-to-drawer-transfer` · `safe-reconciliation` · `safe-report` · `safe-month-*` — كلها غير مسجَّلة |
| **الدليل** | `CODE_CONFIRMED` — `safe.js:1869`, `:415`, `:474`, `:2863`, `:5221` |
| **ما يلزم** | عائلة الخزينة كاملة + قواعد `safe-negative-guard` (٢٧٨ سطرًا) و`safe-period-lock` (٧٩) و`wallet-guard` (٣٧٩) — ثلاثة ملفات مستقلة في `db/` عندهم |
| **التبعية** | `payment-wallets` كتابة (C4) لأن كل حركة تشير إلى محفظة |

### 🟠 C4 — المحافظ والبنوك: قراءة فقط

| | |
|---|---|
| **الأثر** | ١٥ زرًا في `safe.html` + نوافذ `walletFormModal` و`bankAccountFormModal` |
| **السبب** | `payment-wallets` مسجَّل `GET` فقط؛ `bank-accounts` غائب كليًا |
| **الدليل** | `elos-db.js:509` (`GET` فقط) · `safe.js:4066`, `:4158` |
| **ملاحظة** | `payment_wallets` **يُكتب فعلًا** في `backend/wallets.js` — أي أن الطبقة موجودة والمسار غير موصول. أرخص إصلاح في القائمة |
| **التبعية** | لا شيء |

### 🟠 C5 — الإكسسوارات: كل كتابة تفشل

| | |
|---|---|
| **الأثر** | ٤٥ زرًا من ٥٥ في `warehouse-accessories.html` |
| **السبب** | `accessories` مسجَّل `GET` فقط؛ `POST/PUT/DELETE` كلها `WRONG_HTTP_METHOD` |
| **الدليل** | `elos-db.js:515` · `warehouse-accessories.js:1074`, `:1307`, `:1366` |
| **ملاحظة** | جدول `accessories` و`accessory_movements` **يُكتبان فعلًا** في `backend/slice.js` و`backend/day.js` (البيع يخصم منهما). أي أن الكتابة موجودة لمسار البيع فقط، لا لإدارة الأصناف |
| **التبعية** | لا شيء |

### 🟠 C6 — الموظفون: العائلة كاملة غائبة

| | |
|---|---|
| **الأثر** | ٥٠ زرًا · ٣ نماذج (٣٤+١٧+٧ حقلًا) · الرواتب والسلف والحضور والعمولات |
| **السبب** | لا مسار `employee*` مسجَّل إطلاقًا |
| **الدليل** | `elos-db.js` — `Object.keys(ROUTES).filter(k=>k.startsWith('employee'))` = `[]` |
| **ما يلزم** | ٣٥ مسارًا + ٨ جداول. أكبر عائلة |
| **التبعية** | C6b (نموذج `users` — انظر أدناه) لأن ربط الموظف بحساب مستخدم يمرّ به |

### 🟡 C6b — المستخدمون: جدول موازٍ

| | |
|---|---|
| **الأثر** | شاشة `users.html` · الصلاحيات · ربط الموظف بحساب |
| **السبب** | الجديد يكتب `auth_users`/`auth_roles`/`auth_sessions` — جداول **خاصة به** غير موجودة في مخطّط ELOS الـ١١٣. جدول `users` الأصلي لا يُكتب أبدًا |
| **الدليل** | `auth.js:94` `CREATE TABLE IF NOT EXISTS auth_users` · `elos-db.js:721` `GET users` → `auth.listUsers()` |
| **الأثر العملي** | `PUT users/:id`, `DELETE users/:id`, `users/:id/permissions` تُرجع `DATABASE_WRITE_MISSING`. أي: **لا يمكن تعديل مستخدم أو صلاحياته** |
| **قرار مطلوب** | إمّا توحيد الجدولين، أو جعل `auth_users` مرآة لـ`users`. هذا **قرار معماري** لا مهمة تنفيذ — يجب حسمه قبل C2 وC6 |

---

## ٣. ترتيب التنفيذ مع التبعيات

```
C1 (settings POST)
 └─ لا تبعية — يفتح ٧٦ حقلًا وكل شاشة

C4 (payment-wallets write + bank-accounts)
 └─ لا تبعية — الطبقة موجودة في backend/wallets.js

C5 (accessories CRUD)
 └─ لا تبعية — الطبقة موجودة في backend/slice.js

C6b (قرار جدول المستخدمين)   ← قرار، لا كود
 ├─ C2 (auth/verify-admin)
 └─ C6 (employees)

C3 (safe family)
 ├─ يعتمد على C4 (كل حركة تشير لمحفظة)
 └─ يعتمد على قرار: نقل safe-negative-guard و safe-period-lock

ثم: expenses → purchases → repairs(write) → installments → warehouses(write) → partners → suppliers(write) → stocktake
```

**ملاحظة على الترتيب:** C1 أولًا ليس لأنه الأهم وظيفيًا، بل لأنه **الأرخص والأوسع أثرًا** (مسار واحد يفتح ٧٦ حقلًا). ثم C4 وC5 لأن طبقة الكتابة موجودة بالفعل — إيصالها بمسار أرخص من بناء طبقة جديدة.

---

## ٤. ما لا يجوز فعله في التنفيذ — مستخرج من الكود نفسه

| القاعدة | لماذا | الدليل |
|---|---|---|
| لا تحسب مالًا في الكود | كل طرح وجمع في SQL | `statement.js` تعليق صريح: «لا حساب على المال في كودنا» |
| لا تُعدّل `src/renderer` | الشجرة بايت-مطابقة للأصل؛ أي تعديل يهدم التكافؤ البصري | بصمة ٢٠٧ ملفًا |
| لا تُرجع `[]` لمسار غير منفَّذ | `[]` تُقرأ «صفر»، و٥٠١ تُقرأ «غير متاح» | `elos-db.js:1243` `notImplemented` |
| احترم `scope()` و`branchScope()` | كل استعلام في الأصل مقيَّد بفرع | `db-views.js` — كل دالة تستخدم `scope()` |
| أطلق سلسلة إعادة الرسم بعد كل كتابة | `loadBalance → loadTransactions → initCharts → notifyWalletsChanged` | `safe.js:1858-1862` |

---

## ٥. أرقام تُثبَّت للمقارنة بعد التنفيذ

| المقياس | الآن | كيف يُعاد قياسه |
|---|---|---|
| مسارات ناقصة | ٢٦٨ من ٥١٥ | `node trace-calls.js && node classify.js` |
| أزرار بمسار مفقود | ١٧٠ من ١٤٣٣ | نفس الأمر |
| جداول أعمال يكتبها الجديد | ١٢ من ٧٩ | فحص `INSERT/UPDATE/DELETE` في `src/main`+`src/backend` |
| نماذج تحفظ فعلًا | ١ من ١٧ | `trace-forms.js` + دورة تشغيل |
| نوافذ الخزينة العاملة | ٣ من ٢٢ | `B2-MODAL-INTERACTION.md` §٣ |

**هذه الأرقام هي خط الأساس.** أي تقرير لاحق يقارن بها، لا يبدأ من الصفر.
