# ELOS — ما يمكن تنفيذه دون حسم Q2

**الجولة:** `ELOS-PARITY-RECON-05` · **قراءة فقط**
**السؤال:** أي وظيفة يمكن تطويرها فعلًا الآن، وأي وظيفة تحتاج قرارًا قبل كتابة أول سطر؟

---

## 1. خمسة أنواع اعتماد — لا تُدمج

الجولة السابقة دمجت كل اعتماد على المصادقة في كلمة واحدة. هذا خطأ. الفصل الصحيح:

| النوع | التعريف | العدد | هل يحجب التنفيذ؟ |
|---|---|---:|---|
| **D1 اعتماد جلسة** | المسار يحتاج `x-session-id` صالحًا | 411 من 411 | **لا** — مُنفَّذ في البوابة |
| **D2 اعتماد فرع** | المعالج يكتب/يقرأ جدولًا فيه `branch_id` | 274 | **لا** — مُنفَّذ تلقائيًا |
| **D3 اعتماد صلاحية** | المسار يحتاج مدخلًا في `authz.gen.json` | 79 | **نعم — لكنه ميكانيكي** |
| **D4 اعتماد جدول مستخدمين** | المعالج يقرأ/يكتب `users` أو `user_permissions` | 29 | **لا** — الجدول موجود ومقروء |
| **D5 اعتماد قرار Q2** | **موضوع** العملية هو هوية المستخدم/الدور/الجلسة | **15** | **نعم — يحتاج قرار مالك** |

**الفارق الحاسم بين D4 وD5:** `shift-close` يحدّث `users` (آخر ظهور) — هذا D4، ولا يتوقف على Q2. أما `users/:id/permissions` فموضوعه صلاحيات المستخدم — هذا D5، ويتوقف على Q2.

الجولة السابقة حسبت D4+D5 = 383. الصحيح: D5 = 15.

---

## 2. لماذا D1 وD2 وD4 لا تحجب — بالدليل السطري

### D1 — الجلسة: مُنفَّذة لكل مسار

`src/main/elos-db.js:1517-1519`:
```js
if (!isPublic) {
  session = auth.session(request.headers.get('x-session-id'));
  if (!session) return fail('غير مصرح - يرجى تسجيل الدخول', 401);
```
بوابة واحدة تسبق `resolve()`. أي معالج جديد يُضاف إلى `ROUTES` أو `ROUTES_METHOD` **يرث 401 تلقائيًا**. لا يكتب المطوّر سطر مصادقة واحدًا.

### D2 — الفرع: مُنفَّذ تلقائيًا

`src/main/elos-db.js:1541-1543`:
```js
if (ctx.views && typeof ctx.views.useBranch === 'function') {
  ctx.views.useBranch(session ? session.branchId : 0);
}
return await spec.run({ ...ctx, session, params: spec.params || {} }, request, url);
```
و`finally` يعيدها إلى 0 (سطر 1548). فالمعالج يقرأ الفرع من `ctx.session.branchId` بلا أي إعداد.

**دليل إضافي:** `src/main/auth.js:332` — `branchId: Number(user.branch_id) || 0`. الجلسة تحمل الفرع من `auth_users.branch_id`.

### D3 — الصلاحية: 79 مسارًا يحتاج مدخلًا

`src/main/authz.js:78` يعيد `{resource: 'unknown'}` لأي مسار غير مُدرَج. و`check()` في السطر 120-127 يرفضه بـ403 «ليس لديك صلاحية هذه الخدمة».

**لكن هذا ليس قرارًا معماريًا.** `authz.gen.json` ملف ثابت مُولَّد (`tools/authz-map.js`) من `elos-full/db/middleware.js`. إضافة مدخل = سطر في ملف. لا يمسّ `auth.js` ولا قاعدة البيانات.

### D4 — جدول `users`: 29 مسارًا تلمسه، ولا شيء يتوقف عليه

`users` جدول في المخطط (SHA-256 مطابق). يبقى مقروءًا ومكتوبًا. `shift-close` يحدّثه، `repairs` يقرأه، `employees` يربطه. **لا شيء من هذا يحتاج قرار Q2.**

---

## 3. ما يمكن بناؤه الآن — بلا أي تغيير في المصادقة

### 3.1 P1 — الأصناف والمخزون: 51 من 53 عملية

| المسار | الأفعال | الحاجز | الجداول |
|---|---|---|---|
| `accessories` | POST/DELETE/PUT | NONE | accessories |
| `accessories-bulk-import` | POST | NONE | accessories, accessory_movements |
| `accessories/:id/add-quantity` | POST | NONE | accessories, accessory_movements |
| `accessories/:id/damage` | POST | NONE | accessories, accessory_movements, damaged_items |
| `accessories/:id/movements` | GET | NONE | — |
| `accessories/average-prices` | POST | NONE | accessories |
| `accessory-movements` | POST | NONE | accessories, accessory_movements, cash_ledger, … |
| `accessory-movements/:id` | DELETE | NONE | accessories, suppliers |
| `accessory-return` | POST | NONE | accessories, accessory_movements, cash_ledger |
| `accessory-sales` | GET | NONE | — |
| `archive-device` | POST | NONE | devices |
| `assets-add` | POST | NONE | accessories, accessory_movements, safe_transactions |
| `barcode-config` | GET/PUT | NONE | barcode_config |
| `blacklist` | GET/POST/DELETE/PUT | NONE | device_blacklist |
| `devices/:id` | GET/PATCH | NONE | devices |
| `devices/:id/scrap` | POST | NONE | damaged_items, devices |
| `devices/average-prices` | POST | NONE | devices |
| `fix-old-returns` | POST | NONE | cash_ledger |
| `integrity-check` | GET | NONE | — |
| `inventory-add` | POST | NONE | devices |
| `inventory-bulk-add` | POST | NONE | devices, purchases |
| `inventory-cost-changes` | GET | NONE | — |
| `inventory-group-units` | GET | NONE | — |
| `inventory-groups` | GET | NONE | — |
| `inventory-locations` | GET | NONE | — |
| `inventory-min-stock` | GET/POST | NONE | — |
| `inventory-sku-by-code` | GET | NONE | — |
| `inventory-skus-of` | GET | NONE | — |
| `meta/accessories-columns` | GET | NONE | — |
| `old-returns-status` | GET | NONE | — |
| `qr` | GET | NONE | — |
| `repair-parts` | POST/DELETE/PUT | NONE | repair_parts, repair_parts_movements |
| `repair-parts-bulk-import` | POST | NONE | repair_parts, repair_parts_movements |
| `repair-parts-movements` | GET/POST | NONE | repair_parts, repair_parts_movements, safe… |
| `repair-parts-movements/:id` | DELETE | NONE | repair_parts, repair_parts_movements, supp… |
| `repair-parts-sales-feed` | GET | NONE | — |
| `repair-parts/:id/adjust` | POST | NONE | — |
| `repair-parts/:id/damage` | POST | NONE | damaged_items, repair_parts, repair_parts_… |
| `repair-parts/average-prices` | POST | NONE | repair_parts |
| `shortages/catalog-search` | GET | NONE | — |
| **`check-imei`** | GET | **AUTHZ_MAP_MISSING** | — |
| **`device`** | DELETE | **AUTHZ_MAP_MISSING** | purchases |

**41 مسارًا / 51 عملية جاهزة.** العمليتان المحجوبتان تحتاجان سطرًا في `authz.gen.json` — لا أكثر.

### 3.2 P2 — الأطراف: 37 من 37 عملية، **نظيفة 100%**

| المسار | الأفعال | الجداول |
|---|---|---|
| `account-adjustment-add` | POST | client_adjustments, supplier_transactions |
| `account-adjustment-delete` | POST | client_adjustments, suppliers |
| `account-adjustments` | GET | — |
| `client-recent` | GET | — |
| `client-statement` | GET | — |
| `clients-bulk-import` | POST | clients |
| `clients-delete` | POST | clients, pending_supabase_deletes |
| `clients-payment` | POST | cash_ledger, safe_transactions |
| `clients-payout` | POST | safe_transactions |
| `clients-update` | POST | clients |
| `debtors` | GET | — |
| `debtors/remind` | POST | whatsapp_campaign_recipients, … |
| `loans-outstanding` | GET | — |
| `loyalty-adjust` | POST | — |
| `loyalty-redeem` | POST | — |
| `loyalty-transactions` | GET | — |
| `partner-confirm-distribution` | POST | partner_profit_distributions, partner_tra… |
| `partner-distribution-cancel` | POST | partner_profit_distributions, partner_tra… |
| `partner-distribution-pay` | POST | partner_profit_distributions, partners, sa… |
| `partner-draw-cancel` | POST | partner_transactions, partners, safe_trans… |
| `partner-draw-pay` | POST | partner_transactions, partners, safe_trans… |
| `partner-draws` | GET | — |
| `partner-draws-due` | GET | — |
| `partner-monthly-draw-set` | POST | partners |
| `partner-statement` | GET | — |
| `partner-transaction-add` | POST | partner_transactions, partners, safe_trans… |
| `partner-transactions` | GET | — |
| `partners-add` | POST | partner_transactions, partners, safe_trans… |
| `partners-delete` | POST | partner_profit_distributions, partner_tra… |
| `partners-update` | POST | partners |
| `supplier-payments` | GET | — |
| `supplier-sales-report` | GET | — |
| `suppliers-add` | POST | suppliers |
| `suppliers-bulk-import` | POST | suppliers |
| `suppliers-delete` | POST | accessory_transactions, devices, purchases… |
| `suppliers-payment` | POST | — |
| `suppliers-update` | POST | supplier_transactions, suppliers |

**لا حاجز واحد.** لا Q2 ولا خريطة صلاحيات. 37 عملية جاهزة بالكامل.

**لكن** — انظر §6: العمليات المالية في P2 تحتاج B1 أولًا.

---

## 4. ما يمكن اختباره في بيئة معزولة دون نظام دخول

الاختبار المعزول ممكن لأن البوابة **خارج** منطق المعالج. يمكن استدعاء `spec.run()` مباشرة بـ`ctx` مُصنَّع:

```js
// اختبار معزول — لا جلسة، لا HTTP، لا شاشة
const ctx = {
  app, slice, returns, devices, clients, inventory, views,
  session: { userId: 1, branchId: 1, permissions: { resources: { '*': { read: true, write: true, delete: true } } } },
};
await ROUTES['clients-update'].run({ ...ctx, params: {} }, fakeRequest({ id: 3, name: 'x' }), fakeUrl);
```

| ما يُختبر معزولًا | لماذا ممكن |
|---|---|
| كل معالج قراءة | لا يعتمد على الجلسة إلا في `branchId`، ويُمرَّر يدويًا |
| كل معالج كتابة | المنطق داخل `withTransaction` مستقل عن المصادقة |
| الحسابات المالية | `clientBalanceSQL`, `supplierBalanceSQL`, `computeStatement` دوال نقية |
| الذرّية والتراجع | `withTransaction` يُختبر بحقن خطأ — لا علاقة له بالمصادقة |
| مقارنة السلوك بالأصل | تشغيل الأصل والجديد على نفس قاعدة معزولة |

**ما لا يُختبر معزولًا:** سلوك 401/403 نفسه، وشاشة الدخول، وتدفق الجلسة. هذه تحتاج J2 مكتملًا — لكنها **ليست** ما نبنيه في P1/P2.

---

## 5. ما يحتاج Q2 قبل كتابة الكود — 15 عملية

| المسار | الفعل | لماذا ينتظر |
|---|---|---|
| `users/active` | GET | يقرأ قائمة المستخدمين — من `auth_users` أم `users`؟ |
| `users/:id/permissions` | GET/PUT/DELETE | يكتب `user_permissions` — والجديد **يمنع الكتابة فيه** (`elos-db.js:1342`) |
| `users/:id/activity` | GET | سجل نشاط من جدول المستخدمين |
| `session` | GET | بيانات الجلسة |
| `verify-admin` | POST | تحقق مدير |
| `setup/status` | GET | حالة الإعداد الأول |
| `setup/create-admin` | POST | إنشاء أول مدير |
| `auth/login` | POST | دخول HTTP — يحتاج أن يكون **عامًا** (غير مُدرَج في `PUBLIC_ALWAYS`) |
| `auth/verify-admin` | POST | تحقق مدير |
| `auth/owner-login` | POST | دخول المالك |
| `auth/owner-reset/request` | POST | طلب استعادة |
| `auth/owner-reset/verify` | POST | تحقق كود |
| `auth/owner-reset/apply` | POST | تطبيق استعادة |

**ملاحظة حرجة على `auth/login`:** `PUBLIC_ALWAYS` في `elos-db.js:1442-1451` يحوي `login` فقط، لا `auth/login`. فمسار `auth/login` عبر HTTP يُرجع **401 قبل أن يصل إلى معالجه**. هذا خلل مستقل عن Q2 ويجب إصلاحه في أي بديل.

---

## 6. هل يمكن فصل B1 وB5؟

### B1 — رصيد العميل: **نعم، منفصل تمامًا**

| البند | التفصيل |
|---|---|
| الملف | `src/backend/clients.js:81-93` — `ClientBackend._balance` |
| الحالة | يجمع **حدّين**؛ الأصل `clientBalanceSQL` (`db.js:967-1003`) يجمع **11** |
| الاعتماد على المصادقة | **صفر** — دالة حسابية |
| الاعتماد على وحدة أخرى | لا — تقرأ جداول موجودة |
| قابل للاختبار معزولًا | **نعم** — يُقارن ناتج الاستعلامين على نفس البيانات |
| **الحكم** | **منفصل.** يمكن إصلاحه واختباره قبل أي قرار |

**لكن:** إصلاح B1 **شرط** لـ7 عمليات في P2:
`debtors`, `client-statement`, `clients?stats=true`, `clients-payment`, `clients-payout`, `account-adjustments`, `account-adjustment-add`.
لأن كلها تعرض أو تحسب رصيد عميل.

### B5 — `day.js` الميت: **نعم، لكنه ينقسم**

| البند | التفصيل |
|---|---|
| الملف | `src/backend/day.js` — `purchaseStock:139`, `recordExpense:202` |
| الحالة | **صفر نداء** — `grep -rn "recordExpense\|purchaseStock" src/` لا يجد إلا التعريف |
| الاعتماد على المصادقة | **صفر** |
| **الحكم** | **منفصل** |

**الانقسام:**

| الدالة | المسار المقابل | المرحلة | جاهز؟ |
|---|---|---|---|
| `purchaseStock` | `POST accessory-movements` | P1 | ✅ بلا حاجز |
| `recordExpense` | `POST safe-transactions` (type=expense) أو `repairs/shift-expense` | P4 | ✅ بلا حاجز |

**ملاحظة دقيقة:** لا يوجد مسار اسمه `expense` في الأصل. مسارات المصروف هي `expense-recurring`, `expense-recurring-update`, `expense-recurring-generate`, `expense-categories`, `repairs/shift-expense`. و`recordExpense` في `day.js` يقابل كتابة `safe_transactions` بنوع `expense` — أي `POST safe-transactions`.

---

## 7. مراجعة الاعتماديات المالية قبل تشغيل أي وظيفة

10 عمليات مالية في P1/P2، كلها بلا حاجز مصادقة. لكنها **ليست كلها آمنة التشغيل**:

| العملية | تكتب | تعتمد على | جاهزة؟ |
|---|---|---|---|
| `accessory-movements` (توريد) | `cash_ledger`, `safe_transactions`, `supplier_transactions` | `supplierBalanceSQL` (منقول ✅) | ✅ |
| `accessory-return` | `cash_ledger`, `accessory_movements` | — | ✅ |
| `assets-add` | `safe_transactions`, `accessory_movements` | — | ✅ |
| `clients-payment` | `cash_ledger`, `safe_transactions` | **B1** + `safeWalletBalances` (منقول ✅) | ⚠️ بعد B1 |
| `clients-payout` | `safe_transactions` | **B1** | ⚠️ بعد B1 |
| `suppliers-payment` | `supplier_transactions`, `suppliers` | `supplierBalanceSQL` ✅ | ✅ |
| `partner-draw-pay` | `partner_transactions`, `safe_transactions` | رصيد الشريك | ⚠️ يحتاج فحص رصيد الشريك |
| `partner-distribution-pay` | `partner_profit_distributions`, `safe_transactions` | البيان | ⚠️ يحتاج بيان صحيح |
| `partner-transaction-add` | `partner_transactions`, `partners`, `safe_transactions` | رصيد الشريك | ⚠️ |
| `partners-add` | `partner_transactions`, `partners`, `safe_transactions` | رصيد الشريك | ⚠️ |

**القاعدة المطبَّقة:** لا تُشغَّل عملية مالية قبل أن يكون **مصدر رصيدها** مطابقًا للأصل. `supplierBalanceSQL` منقول حرفيًا ✅. `clientBalanceSQL` **ليس** كذلك ❌ (B1). رصيد الشريك **لم يُقارن بعد** ⚠️.

**النتيجة:** 4 عمليات مالية في P2 آمنة الآن (`accessory-movements`, `accessory-return`, `assets-add`, `suppliers-payment`)، و6 تنتظر B1 أو مقارنة رصيد الشريك.

---

## 8. المسار التنفيذي الموصى به

```
الخطوة 1 — فورًا، بلا قرارات
  ├─ B1: نقل clientBalanceSQL حرفيًا (11 حدًّا) + اختبار مقارنة
  ├─ B5أ: توصيل POST accessory-movements → purchaseStock
  └─ إضافة مدخلَي authz لـ check-imei و device DELETE

الخطوة 2 — P1 (41 مسارًا / 51 عملية)
  └─ يبدأ بعد الخطوة 1؛ لا يحتاج Q2

الخطوة 3 — P2 (37 عملية، نظيفة 100%)
  └─ يبدأ بعد B1؛ يتوازى مع P1 بلا تصادم جداول

الخطوة 4 — قرار Q2 (15 عملية)
  └─ عند الحاجة إلى وحدة الهوية فقط
```

**هل P1 وP2 متوازيان فعلًا؟** نعم، بشرط واحد: **لا تصادم جداول**.
- P1 يكتب: `accessories`, `devices`, `repair_parts`, `*_movements`, `damaged_items`, `barcode_config`, `device_blacklist`
- P2 يكتب: `clients`, `suppliers`, `partners`, `partner_*`, `client_adjustments`, `supplier_transactions`, `loyalty_transactions`
- **التقاطع:** `safe_transactions` و`cash_ledger` — مشتركان في `clients-payment`, `clients-payout`, `accessory-movements`, `assets-add`, `suppliers-payment`.

**التوصية:** تنفيذ P1 أولًا، ثم P2. التوازي ممكن لكنه يتطلب تنسيقًا على `safe_transactions` و`cash_ledger` (مصدر كتابة واحد، لا كتابة متزامنة على نفس الصف).

---

## 9. الخلاصة

| السؤال | الجواب |
|---|---|
| كم مسارًا يحجبه Q2 فعلًا؟ | **15 عملية / 13 اسمًا** |
| كم مسارًا يمكن تنفيذه دون Q2؟ | **323 عملية** |
| هل P1 جاهزة؟ | **51 من 53** — عمليتان تحتاجان سطر authz |
| هل P2 جاهزة؟ | **37 من 37** — نظيفة، لكن بعد B1 |
| هل B1 منفصل؟ | **نعم** — دالة حسابية بلا اعتماد مصادقة |
| هل B5 منفصل؟ | **نعم** — وينقسم إلى P1 وP4 |
| هل يمكن الاختبار بلا نظام دخول؟ | **نعم** — البوابة خارج المعالج |

**لا تبدأ التنفيذ. انتظر موافقة صاحب المشروع.**
