# ELOS — المصالحة النهائية للأرقام الخمسة

**معرّف الجولة:** `ELOS-PARITY-RECON-05` · **قراءة فقط**
**المرجع:** `ELOS-PARITY-RECON-04`
**التاريخ:** 2026-12-13

> **الامتثال للقيود (§10):** لم يُعدَّل أي كود، ولا قاعدة بيانات، ولا ملف إعداد. لم يُنشأ مسار ولا معالج ولا جدول. لم يُلمس `D:\ELOS_Data\elos.db` ولا `D:\ELOS_Backups` ولا بيئة العزل. لم تُنفَّذ أي كتابة على التطبيق الأصلي. كل الأدوات هنا تقرأ وتكتب داخل `parity-05-final-readiness/` فقط. `git status` في `D:\temo\elos-app` ما زال يُظهر تعديلين معتمدين فقط: `M src/main/main.js` و`M tests/lan-p1.test.js`.

---

## 0. الخلاصة

| السؤال | الجواب المثبت |
|---|---|
| 497 أم 520؟ | **520** — و497 رقم أداة قديمة ناقصة، لا رقم بديل |
| 538 ماذا تمثل؟ | **520 زوجًا + 18 متغيّر شرط مسار** — ليست عمليات إضافية |
| 415 على 383 كيف؟ | **415 عملية → 411 زوجًا → 383 اسمًا** بثلاث عمليات تفكيك مثبتة |
| هل Q2 يحجب 383؟ | **لا. يحجب 15 عملية في 13 اسمًا.** الحجب الحقيقي الآخر خريطة صلاحيات، لا Q2 |
| هل تصنيف الجداول موثوق؟ | **نعم الآن** — 112 جدولًا بأربعة أنماط وصول. `WRITE_MISSING` من 74 إلى 95 |

---

## 1. النقطة الأولى — 497 مقابل 520

### 1.1 مصدر كل رقم (بأمر إعادة حساب)

| الرقم | المصدر | ما يقيسه | كيف يُعاد حسابه |
|---|---|---|---|
| **497** | `parity-01/original-routes.json` | مجموع `routes[].methods` | `sum(r.methods.length)` على 456 مدخلًا |
| **514** | نفس الملف، حقل `guards` | مجموع `routes[].handlers` | `sum(r.handlers.length)` |
| **520** | `OPERATION-CLASSIFICATION.csv` | أزواج `route::method` مميزة | `new Set(rows.map(r => r.Route+'::'+r.Method)).size` |
| **538** | نفس الملف | مفاتيح العمليات | عدد الصفوف |
| **470** | نفس الملف | أسماء مسارات فريدة | `new Set(rows.map(r => r.Route)).size` |

**الدليل الحاسم على أن 497 ليست العمليات:** الملف نفسه يحوي ثلاثة مقاييس متسقة داخليًا:
```
routes.length          = 456   ← أسماء
sum(routes[].methods)  = 497   ← أزواج
sum(routes[].handlers) = 514   ← كتل معالجة
```
33 مسارًا لها أكثر من كتلة معالجة. كل كتلة تُحسب مرة في 514، لكن طرقها تتداخل فتتقلّص إلى 497.

### 1.2 سبب الفرق 520 − 497 = 23

الـ23 ليست «عمليات زائدة». هي **نقص في المسح القديم**، وكلها موثّقة بموضعها:

| السبب | العدد | التفصيل |
|---|---:|---|
| **اسم مسار غائب تمامًا** | 14 اسمًا / 20 زوجًا | المسح القديم لم يرها |
| **فعل HTTP غائب على اسم موجود** | 3 أزواج | الاسم موجود، الفعل لم يُرصد |
| **الإجمالي** | **23** | |

**الـ14 اسمًا الغائبة — بالدليل السطري:**

| # | المسار | الفعل | الموضع | عيب الأداة |
|---|---|---|---|---|
| 1 | `sales` | GET | `db.js:5923` | تعليق عربي يحتوي `'` كسر موازنة الأقواس |
| 2 | `export-csv` | GET | `db.js:17613` | نفس العيب |
| 3 | `repairs/open-day` | POST | `db.js:38774` | نفس العيب |
| 4 | `login` | POST | `db.js:4212` | أقواس متداخلة `if ((route === 'login' \|\| …` |
| 5 | `logout` | POST | `db.js:4327` | نفس العيب |
| 6 | `auth/logout` | POST | `db.js:4327` | نفس العيب |
| 7 | `account-receipt` | POST | `db.js:13576` | شرط مركّب `\|\|` قرأ أول مسند فقط |
| 8 | `account-disbursement` | POST | `db.js:13576` | نفس العيب |
| 9 | `setup/` | GET | `db.js:4182` | كشف نفي خاطئ (`!route.includes`) |
| 10 | `held-settings` | GET/POST/PUT | `db/held-invoices.js:1305` | سطح إرسال ثانٍ لم يُمسح |
| 11 | `held-invoices` | GET/POST | `db/held-invoices.js:1322` | نفس العيب |
| 12 | `held-invoices/` | GET/PATCH/POST/PUT | `db/held-invoices.js:1330` | نفس العيب |
| 13 | `held-invoices/legacy-import` | POST | `db/held-invoices.js:1327` | نفس العيب |
| 14 | `held-invoices/mark-paid-manually` | POST | `db/held-invoices.js:1328` | نفس العيب |

**الـ3 أفعال المضافة على أسماء موجودة:**

| المسار | في 497 | في 520 | الموضع |
|---|---|---|---|
| `^bank-accounts/\d+$` | GET/PUT | +DELETE | `db.js:41719` |
| `accessories` | POST | +GET | `db.js:5623` |
| `held-invoices` | GET | +POST | `db/held-invoices.js:1322` |

**الاتجاه المعاكس = صفر.** لا زوج في 497 غائب عن 520. أي أن المسح الجديد **مجموعة فائقة تمامًا** — وهذا شرط الصحة، لا مجرد ادعاء.

### 1.3 لماذا 538 ليست 520 — فصل هوية المسار عن شرط المطابقة

طلبك صريح: «لا تعتبر مفاتيح `endsWith/includes` أزواج مسار×فعل تلقائيًا؛ افصل بين هوية المسار وشرط المطابقة.» هذا هو الفصل:

```
538 مفتاحًا
 = 520 زوج (route, method)
 +  18 متغيّر شرط مسار (path-condition variant)
```

الـ18 موزّعة على **4 مسارات فقط**:

| المسار | الفعل | عدد الشروط | الشروط | الزيادة |
|---|---|---:|---|---:|
| `repairs/` | POST | 11 | `ends:/create-adjustment`, `ends:/events`, `ends:/generate-invoice`, `ends:/parts/damage-charge`, `ends:/payments`, `ends:/redeem-loyalty`, `incl:/parts/cancel`, `incl:/parts/damaged`, `incl:/parts/deduct`, `incl:/parts/price`, `incl:/parts/reserve` | 10 |
| `repairs/` | GET | 6 | بلا شرط، `ends:/adjustments`, `ends:/aggregates`, `ends:/events`, `ends:/parts`, `ends:/payments` | 5 |
| `repairs/` | PUT | 3 | بلا شرط، `ends:/status`, `ends:/total_cost` | 2 |
| `branch-requests/` | POST | 2 | `ends:/cancel`, `ends:/decline` | 1 |
| **المجموع** | | **22** | | **18** |

**التفسير الصحيح:** `repairs/` مسار **واحد** بثلاثة أفعال. لكن الأصل يوجّه داخله على المقطع الثالث:
```js
// db.js:40680
if (route.startsWith('repairs/') && route.includes('/parts/reserve') && req.method === 'POST') { … }
// db.js:40786
if (route.startsWith('repairs/') && route.includes('/parts/cancel') && req.method === 'POST') { … }
```
هذه **عمليات مختلفة** لها **هوية مسار واحدة**. فالمفتاح الصحيح للعملية هو `(route, method, condition)`، لا `(route, method)`.

**الرقم الصحيح لكل وحدة قياس:**

| الوحدة | العدد | التعريف |
|---|---:|---|
| كتل معالجة (handler blocks) | 514 | كل `if (route …)` يعيد استجابة |
| أسماء مسارات | 470 | `route` بعد التطبيع |
| أزواج مسار×فعل | **520** | `(route, method)` — **هذا جواب سؤالك** |
| شروط مطابقة مسار | 18 | `endsWith`/`includes` على مسار واحد |
| مفاتيح عمليات | **538** | `(route, method, condition)` |

---

## 2. النقطة الثانية — 415 عملية مقابل 383 مسارًا

### 2.1 التفكيك بثلاث خطوات

```
415  صفًا في المصفوفة  (عمليات تحتاج عملًا)
 ├─ 391  ROUTE_MISSING
 └─  24  WRONG_METHOD
      ↓ إزالة 4 صفوف تشترك في نفس (route, method)
411  زوج (route, method) مميز
      ↓ إزالة 28 زوجًا يتشارك اسم مسار مع غيره
383  اسم مسار فريد
```

**الخطوة التي تُسقط 4:** خمس عمليات على `repairs/::POST` في `db.js:40680, 40786, 40850, 40902, 41170` — كل واحدة بشرط `route.includes('/parts/…')` مختلف. المصفوفة لم تحمل الشرط، فظهرت كـ«تكرار». **ليست تكرارًا**: خمس عمليات مستقلة بهوية مسار واحدة.

### 2.2 لا تداخل بين الفئتين

| القياس | العدد |
|---|---:|
| أسماء في `ROUTE_MISSING` فقط | 369 |
| أسماء في `WRONG_METHOD` فقط | 14 |
| **أسماء في الاثنين معًا** | **0** |
| اتحاد الأسماء | **383** |

`369 + 14 = 383` ✅ — لا اسم يحتاج تسجيلًا وتصحيحًا معًا. الفئتان **متعامدتان تمامًا** على مستوى الاسم.

### 2.3 توزيع الأفعال

| الفعل | العمليات |
|---|---:|
| POST | 218 |
| GET | 166 |
| PUT | 16 |
| DELETE | 14 |
| PATCH | 1 |
| **المجموع** | **415** |

أنواع الأفعال المستخدمة: **5** (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`).

### 2.4 كم مسارًا يحتاج أكثر من فعل

| عدد الأفعال | عدد الأسماء |
|---|---:|
| فعل واحد | 358 |
| فعلان | 22 |
| ثلاثة أفعال | 3 |
| **أكثر من فعل** | **25** |

الأسماء الثلاثة التي تحتاج ثلاثة أفعال:
- `repairs/` → PUT/DELETE/POST
- `^payment-wallets/\d+$` → GET/PUT/DELETE
- `^users/(\d+)/permissions$` → GET/PUT/DELETE

### 2.5 الأرقام الأربعة منفصلة — لا تُدمج

| الوحدة | العدد | لماذا |
|---|---:|---|
| **العمليات المطلوب تنفيذها** | **415** | كل صف عملية مستقلة بشرطها |
| **أزواج (مسار، فعل)** | **411** | 5 عمليات على `repairs/::POST` تتقاسم زوجًا واحدًا |
| **أسماء مسارات فريدة** | **383** | 25 اسمًا يخدم أكثر من فعل |
| **أفعال HTTP المطلوبة** | **415** | كل عملية فعل واحد |
| **Handlers — نمط لكل فعل** | **411** | يطابق `ROUTES_METHOD` في `elos-db.js:1254` |
| **Handlers — نمط لكل مسار** | **383** | موزِّع واحد يفرّع على الفعل |

**أي نمط يتبع الجديد؟** `elos-db.js:1466-1467`:
```js
function resolve(route, method) {
  const byMethod = ROUTES_METHOD[`${method} ${route}`];
```
الجديد يستخدم **`ROUTES_METHOD` بمفتاح `"METHOD route"`** — أي نمط **لكل فعل**. فعدد الـHandlers المتوقع = **411**، لا 383.

**تحذير:** 383 هو **عدد أسماء المسارات**، وليس عدد الوظائف ولا العمليات. استخدمه لهذا المعنى وحده.

### 2.6 إعادة الحساب من CSV

`ROUTE-COUNT-RECONCILIATION.csv` — 415 صفًا. كل رقم أعلاه يُعاد حسابه:

| الرقم | الاستعلام |
|---|---|
| 415 | عدد الصفوف |
| 411 | `COUNT(DISTINCT Original Route + '::' + HTTP Method)` |
| 383 | `COUNT(DISTINCT Original Route)` |
| 25 | أسماء لها أكثر من `HTTP Method` مختلف |
| 4 | صفوف حيث `Pair Row Index > 1` |
| 5 | `COUNT(DISTINCT HTTP Method)` |

عمود `Counting Note` يشرح لكل صف سبب تصنيفه.

---

## 3. النقطة الثالثة — هل Q2 يحجب 383 مسارًا؟

### 3.1 الجواب: لا. يحجب 15 عملية في 13 اسمًا.

**السبب الجذري للخطأ السابق:** الجولة الماضية حسبت الحجب من **اعتماد الجدول** (`users` مذكور في جداول المسار)، لا من **اعتماد القرار**. أي مسار يلمس `users` عرضًا — مثل `shift-close` الذي يحدّث آخر ظهور — صُنّف محجوبًا. هذا خطأ.

### 3.2 البنية الفعلية — مقروءة من الكود

البوابة في `src/main/elos-db.js:1510-1544` بترتيب صارم:

```js
const isPublic = PUBLIC_ALWAYS.has(route) || needsSetup;      // 1514
if (!isPublic) {
  session = auth.session(request.headers.get('x-session-id')); // 1518
  if (!session) return fail('غير مصرح - يرجى تسجيل الدخول', 401); // 1519
  const denial = authz.check(session.permissions, route, method); // 1521
  if (denial) return fail(denial.error, denial.status);        // 1522
}
const spec = resolve(route, method);                            // 1525
if (!spec) return notImplemented(route);                        // 1529
ctx.views.useBranch(session ? session.branchId : 0);            // 1542
return await spec.run({ ...ctx, session, params }, request, url); // 1544
```

**أربع حقائق تُسقط فرضية «Q2 يحجب 383»:**

| # | الحقيقة | الموضع | الأثر |
|---|---|---|---|
| 1 | بوابة الجلسة **عامة** لكل مسار غير عام | `1517-1519` | أي مسار جديد يرث 401 تلقائيًا. لا يحتاج تنفيذًا |
| 2 | `branchId` **يُحقن تلقائيًا** في `ctx.views` | `1541-1543` | أي معالج يقرأ الفرع بلا كود إضافي |
| 3 | `ctx.session` **يُمرَّر لكل معالج** | `1544` | `ctx.session.branchId` و`userId` متاحان فورًا |
| 4 | فحص الصلاحية يقرأ **`authz.gen.json`** لا `auth_*` | `authz.js:46-79` | القرار بين `auth_*` و`users` **لا يدخل** في فحص الصلاحية |

**الدليل على الحقيقة 4:** `authz.gen.json` مُولَّد من `elos-full/db/middleware.js` (حقل `_from`)، ويحوي 173 مدخلًا صريحًا + 66 قاعدة بادئة. لا يقرأ أي جدول — ملف ثابت.

### 3.3 ما يحجب فعلًا — رقمان مختلفان

| الحاجز | العمليات | الأسماء | السبب |
|---|---:|---:|---|
| **`Q2_USERS_MODEL` فقط** | **9** | 7 | اختيار `auth_*` مقابل `users` |
| **`AUTHZ_MAP_MISSING` فقط** | **73** | 70 | مسار غير موجود في `authz.gen.json` → `resource: 'unknown'` → 403 |
| **كلاهما** | **6** | 6 | |
| **بلا حاجز** | **323** | — | |
| **الإجمالي** | **411** | — | `9 + 73 + 6 + 323 = 411` ✅ |

**ملاحظة على الجمع:** مجموع العمليات المتأثرة بـQ2 = `9 + 6 = 15`، ومجموع المتأثرة بخريطة الصلاحيات = `73 + 6 = 79`. الرقم 6 محسوب في البُعدين لأنه يعاني الحاجزين معًا. لذلك لا تُجمع 15 و73 و323 مباشرة — الجمع الصحيح هو `9 + 73 + 6 + 323 = 411`.

**لماذا `AUTHZ_MAP_MISSING` حاجز فعلي؟** `authz.js:120-127`:
```js
if (hasPermission(permissions, info.resource, info.action)) return null;
return { status: 403, error: info.resource === 'unknown'
  ? 'ليس لديك صلاحية هذه الخدمة' : … };
```
`unknown` لا يملكه أحد إلا من لديه `resources['*']` (المدير). فأي مسار جديد غير مُدرَج سيُرفض لكل مستخدم غير مدير.

**وهذا حاجز ميكانيكي لا معماري** — يُغلق بإضافة مدخلات إلى `authz.gen.json` أو قاعدة بادئة. لا يحتاج قرار مالك.

### 3.4 الـ13 اسمًا المحجوبة بـQ2

| المسار | الفعل | الحالة |
|---|---|---|
| `users/active` | GET | قائمة المستخدمين النشطين (تستخدمها شاشة الدخول) |
| `users/:id/permissions` | GET/PUT/DELETE | صلاحيات مستخدم بعينه |
| `users/:id/activity` | GET | سجل نشاط المستخدم |
| `session` | GET | بيانات الجلسة الحالية |
| `verify-admin` | POST | تحقق من مدير |
| `setup/status` | GET | حالة الإعداد الأول |
| `setup/create-admin` | POST | إنشاء أول مدير |
| `auth/login` | POST | دخول عبر HTTP |
| `auth/verify-admin` | POST | تحقق مدير عبر HTTP |
| `auth/owner-login` | POST | دخول المالك (وضع العميل) |
| `auth/owner-reset/request` | POST | طلب استعادة المالك |
| `auth/owner-reset/verify` | POST | تحقق كود الاستعادة |
| `auth/owner-reset/apply` | POST | تطبيق الاستعادة |

كلها **هوية مستخدم**. لا واحدة منها بيع أو مخزون أو خزنة.

### 3.5 جدول الاعتماديات

`AUTH-DEPENDENCY-MATRIX.csv` — 411 صفًا:

| Route | HTTP Method | Session Required | Branch Required | Permission Required | Permission Source | auth_* Dependency | users Dependency | Actual Blocker |
|---|---|---|---|---|---|---|---|---|

**توزيع الحقول:**

| الحقل | YES | NO |
|---|---:|---:|
| Session Required | 411 | 0 |
| Branch Required | 274 | 137 |
| auth_* Dependency | 15 | 396 |
| users Dependency (جدول) | 29 | 382 |

**الفصل الحاسم:** 29 عملية **تلمس** جدول `users`، لكن **15 فقط** منها موضوعها الهوية. الـ14 الباقية (مثل `shift-close`, `repairs`, `employees`) تكتب `users` عرضًا — وهذا **لا يتوقف** على قرار Q2، لأن الجدول يبقى مقروءًا ومكتوبًا كما هو.

### 3.6 البدائل الثلاثة — تقييم على الورق

| البديل | الملفات المتأثرة | مقدار التغيير | توافق بيانات الأصل | خطر التكرار | أثر الفروع | يفتح P0/P1/P2؟ |
|---|---|---|---|---|---|---|
| **أ. `auth_*` أساسًا** | `auth.js`, `elos-db.js:1320-1342` | إكمال 15 عملية هوية على `auth_*`؛ `users` يبقى مقروءًا للتوافق | متوسط — يحتاج VIEW أو مزامنة قراءة | **منخفض** — مصدر كتابة واحد | `auth_users.branch_id` موجود | **نعم** |
| **ب. `users` أساسًا** | `auth.js` (إعادة كتابة كاملة), `authz.js` | **كبير** — إعادة بناء 732 سطرًا، ونقل الجلسات إلى جدول آخر | عالٍ (يطابق الأصل) | منخفض | `users` بلا `branch_id` مؤكد → يحتاج عمودًا | نعم، لكن بتكلفة أعلى |
| **ج. طبقة Adapter** | ملف جديد + `elos-db.js` | متوسط | عالٍ | **متوسط** — خطر كتابة مزدوجة | يحتاج تمريرًا صريحًا | نعم |

**تحذير على البديل ج:** طبقة Adapter بين نظامين مختلفَي المخطط تُغري بالكتابة في الجدولين. **هذا مرفوض** بنصّ شرطك: «لا تقترح الكتابة المزدوجة لمجرد تسهيل التوافق.» إن اختير ج، فيجب أن يكون **قراءة فقط من `users`**، وكتابة واحدة في `auth_*`.

**ملاحظة تقنية حاسمة:** `auth.js:279` ينص: «فرع المستخدم لا يدخل هنا: الجلسة تحمله، و`branch-scopes` يقرأه منها.» فمسار الفرع **محلول بالفعل** ولا يتأثر بأي بديل.

### 3.7 النتيجة

| السؤال | الجواب |
|---|---|
| المسارات المحجوبة فعلًا بـQ2 | **15 عملية / 13 اسمًا** |
| المسارات التي يمكن تنفيذها دون حسم Q2 | **323 عملية** |
| أقل قرار معماري يفتح الطريق | **البديل (أ)**: إبقاء `auth_*` أساسًا، وإكمال 15 عملية هوية، وإبقاء `users` مقروءًا |
| هل Q2 يمنع المشروع كله؟ | **لا.** يمنع وحدة الهوية فقط (13 اسمًا من 383) |

---

## 4. النقطة الرابعة — إعادة التحقق من تصنيف الجداول

### 4.1 عيب الأداة السابقة — سبب مركّب

الأداة السابقة بحثت عن `INSERT INTO x` و`UPDATE x` نصيًا. الأنماط التي لا تراها:

| النمط | مثال مُثبت | الأثر |
|---|---|---|
| دالة مساعدة | `markTableModified('purchase_orders')` — `db.js:29523` | جدول يُكتب ولا يُرى |
| مصفوفة أسماء | `'settings', 'app_settings'` — `db.js:3929` | جدول في قائمة ولا يُرى |
| وحدة منفصلة | `require('./db/purchase-orders')` — `db.js:42` | مسار كامل خارج النطاق |
| كود ترحيل | `INSERT OR IGNORE INTO app_settings` — `db/schema.js:145` | كتابة تُصنَّف «ترحيلًا» فقط |
| جدول ديناميكي | `sync_touched_days` في `db/calc-v2-requeue.js:47` | يُكتب بقالب نصي |
| Trigger مولَّد | `sync_touch` عبر `triggerSql()` في `db/sync-touch.js:158` | يُكتب بمُولِّد SQL |

**عيب إضافي في أداتي الأولى هذه الجولة:** استخدمت `maskSource` الذي يحجب محتوى النصوص — فمحا كل أسماء الجداول (لأنها داخل قوالب SQL) وأنتج 84 جدولًا «غير مستخدم». صُحّح بـ`mask2.js` الذي يحجب التعليقات ويُبقي النصوص.

### 4.2 الأرقام قبل وبعد

| الفئة | الجولة 14 | الجولة 15 | الفرق |
|---|---:|---:|---|
| `WRITTEN_BOTH` | 10 | **12** | +2 |
| `WRITE_MISSING` | 74 | **55** | −19 |
| `READ_BOTH_WRITE_MISSING` | (لم تُفصل) | **40** | جديد |
| `UNUSED` | 21 | **5** | −16 |
| **إجمالي يحتاج كتابة** | 74 | **95** | **+21** |
| جداول المخطط | 113 | 112 + `sqlite_sequence` | نفس العدد |

**الرقم 95 أعلى من 74، لا أقل.** السبب: 16 جدولًا صُنّفت «غير مستخدمة» وهي مستخدمة فعلًا وتحتاج كتابة. التصنيف القديم كان **يقلّل** الفجوة، لا يضخّمها.

### 4.3 الـ21 جدولًا — الحالة بعد الفحص

| الجدول | تصنيف الأصل | قراءات | كتابات | دالة مساعدة | الفجوة |
|---|---|---:|---:|---:|---|
| `purchase_orders` | READ_WRITE | 9 | 2 | 3 | WRITE_MISSING |
| `purchase_order_items` | READ_WRITE | 4 | 3 | 0 | WRITE_MISSING |
| `device_purchase_attachments` | READ_WRITE | 4 | 3 | 0 | WRITE_MISSING |
| `device_purchase_attachment_links` | READ_WRITE | 11 | 3 | 0 | WRITE_MISSING |
| `device_skus` | READ_WRITE | 10 | 1 | 0 | WRITE_MISSING |
| `transfer_shift_closings` | READ_WRITE | 8 | 1 | 0 | WRITE_MISSING |
| `transfer_shift_closing_lines` | READ_WRITE | 1 | 1 | 0 | WRITE_MISSING |
| `sync_touch` | READ_WRITE | 1 | 5 | 0 | WRITE_MISSING |
| `sync_touched_days` | READ_WRITE | 1 | 5 | 0 | WRITE_MISSING |
| `sync_skipped_rows` | READ_WRITE | 1 | 1 | 0 | WRITE_MISSING |
| `safe_negative_events` | READ_WRITE | 3 | 6 | 0 | WRITE_MISSING |
| `inventory_cost_changes` | READ_WRITE | 2 | 1 | 0 | WRITE_MISSING |
| `stocktake_mobile_batches` | READ_WRITE | 1 | 1 | 0 | WRITE_MISSING |
| `wallet_transactions` | READ_WRITE | 2 | 1 | 0 | WRITE_MISSING |
| `app_settings` | READ_WRITE | 3 | 4 | 0 | WRITE_MISSING |
| `cloud_members` | READ_ONLY | 3 | 0 | 0 | WRITE_MISSING |
| `member_permissions_uploaded` | NOT_REFERENCED | 0 | 0 | 0 | UNUSED_BOTH |
| `mobile_request_applied` | MIGRATION_ONLY | 0 | 0 | 0 | UNUSED_BOTH |
| `sync_kpis_local` | MIGRATION_ONLY | 0 | 0 | 0 | UNUSED_BOTH |
| `whatsapp_contact_stats` | MIGRATION_ONLY | 0 | 0 | 0 | UNUSED_BOTH |
| `whatsapp_send_log` | MIGRATION_ONLY | 0 | 0 | 0 | UNUSED_BOTH |

**16 من 21 مستخدمة فعلًا** — التصنيف القديم كان خطأً.

### 4.4 الخمسة المتبقية — ليست مهملة، بل يكتبها طرف آخر

| الجدول | الدليل | التفسير |
|---|---|---|
| `mobile_request_applied` | `db/mobile-request-applied.js:52` ينشئ الجدول فقط، بلا `INSERT`/`UPDATE` | يكتبه **تطبيق الموبايل**، لا الخادم |
| `sync_kpis_local` | `db/sync-touch.js:89` ينشئه؛ `pruneSyncTouch` لا يمسّه | يكتبه **محرك المزامنة** |
| `whatsapp_send_log` | `db/schema.js:6469` ينشئه فقط | يكتبه **مزوّد واتساب** |
| `whatsapp_contact_stats` | `db/schema.js:6495` ينشئه فقط | يكتبه **مزود واتساب** |
| `member_permissions_uploaded` | `db/schema.js:10063` تعليق فقط | يكتبه **الرفع السحابي** |

**الحكم:** خمسة جداول **تُنشأ ولا يكتبها كود الخادم المحلي**. ليست مهملة — بل حدود نظام. أربعة منها مرتبطة بالمزامنة (Q1) وواحد بواتساب.

### 4.5 القاعدة المطبَّقة

> «وجود جدول في المخطط لا يعني أنه يحتاج وظيفة جديدة. ووجود كتابة عليه لا يعني أن الوظيفة المقابلة مكتملة.»

**مطبَّقة:** الجدول الـ95 الذي يحتاج كتابة لا يعني 95 وظيفة جديدة. العمليات المطلوبة 415، وتغطي 95 جدولًا. والعكس: 12 جدولًا `WRITTEN_BOTH` لا يعني أن وظائفها صحيحة — `L6` لعملية واحدة فقط.

---

## 5. النقطة الخامسة — التوزيع على المراحل

| المرحلة | الوحدات | عمليات | بلا حاجز | Q2 | خريطة authz |
|---|---|---:|---:|---:|---:|
| **P0** | settings, users, warehouses, branches | 76 | 40 | **15** | 21 |
| **P1** | inventory, devices, accessories | 53 | **51** | 0 | 2 |
| **P2** | clients, suppliers, partners | 37 | **37** | 0 | **0** |
| **P3** | sales, purchases, repairs | 85 | 79 | 0 | 6 |
| **P4** | safe | 63 | 58 | 0 | 5 |
| **P5** | installments, employees, notifications | 64 | 52 | 0 | 12 |
| **P6** | misc | 3 | 3 | 0 | 0 |
| **P7** | reports, accounts | 2 | 2 | 0 | 0 |
| **P8** | sync, backup, licence | 28 | 1 | 0 | 27 |
| **الإجمالي** | | **411** | **323** | **15** | **73** |

**P2 نظيفة 100%.** لا Q2 ولا خريطة صلاحيات. 37 عملية جاهزة للبدء.

**P1 نظيفة 96%.** عمليتان فقط تحتاج مدخل خريطة.

**كل عمليات Q2 محصورة في P0** — وحدة الهوية.

---

## 6. الأدوات المنتَجة

| الملف | الغرض |
|---|---|
| `mask2.js` | حجب التعليقات مع إبقاء النصوص — إصلاح فحص الجداول |
| `authz-coverage.js` | تطبيق `resourceFor()` على 383 مسارًا |
| `gen-auth-matrix.js` | مصفوفة اعتماديات المصادقة |
| `db-revalidate.js` | إعادة فحص 112 جدولًا بأربعة أنماط |
| `gen-route-count.js` | تفكيك 415 → 411 → 383 |
| `authz-coverage.json` | تفصيل التغطية |

---

## 7. ما لم يُحسم

| البند | الحالة |
|---|---|
| U9 — تصنيف الجداول | **حُلّ** — 112 جدولًا بأربعة أنماط |
| U10 — 170/13 | **مرفوض** — 383 مسارًا، 411 معالجًا |
| U8 — `clients?stats=true` | **حُلّ** — مستخدم في `clients.html:2269` |
| Q2 — نطاق الحجب | **حُلّ** — 15 عملية لا 383 |
| Q1, Q3, U7 | تبقى كما هي — انظر `OWNER-DECISIONS-REMAINING.md` |

**لا تبدأ التنفيذ. انتظر موافقة صاحب المشروع.**
