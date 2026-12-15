# ELOS — تقرير التنفيذ الفعلي

**المرجع:** `ELOS-PARITY-RECON-05` · **الوضع:** `GO — EXECUTE NOW`
**التاريخ:** 2026-12-14 · **الفرع:** `D:\temo\elos-app` · **HEAD:** `9a9055a`

---

## ٠. ما هذا التقرير وما ليس هو

هذا تقرير **تنفيذ**، لا تقرير جاهزية ولا تقرير مقارنة. كل سطر فيه يقابل
كودًا في الشجرة أو اختبارًا ناجحًا أو مبرّر توقّف مكتوبًا في مكانه.

**الحالة العامة: `IN_PROGRESS` — غير مكتمل.**
المسجَّل من عمليات التصنيف **203/538**. الباقي `NOT_STARTED` أو `BLOCKED`
بمبرّر، ولا شيء منه مُعلَن «جاهز».

**تصحيح قياس (شفافية):** كان `tmp/gap.js` يقرأ عمليات التصنيف من نوع `prefix`
(`branch-requests/` بشرط `ends:/cancel`) فلا يطابقها أي نمط، فيعدّها «ناقصة»
وهي منفَّذة. صُحِّح القياس ليبني عيّنة حقيقية (`branch-requests/0/cancel`)،
فظهرت **١٢ عملية** كانت منفَّذة ومُختبَرة وتُقرأ خطأً على أنها فجوة. الرقم
`203` يقارَن بـ`181` لا بـ`179` إذا أُريد عزل أثر التصحيح.

ما **لم** يُلمس إطلاقًا (شرط الحماية):
`D:\elos-full` · `D:\ELOS_Data\elos.db` · `D:\ELOS_Backups` ·
ملفات الشاشات الـ207 · الترخيص · ACL/Firewall · الحماية.

---

## ١. الدفعات المنفَّذة (أربع وعشرون دفعة · أربعة وعشرون commit)

### دفعة ١ — `db1a5b0` · قطع الصيانة: الإضافة والتعديل والحذف وتعديل الكمية

| العملية | المرجع في الأصل | الحالة |
|---|---|---|
| `POST repair-parts` | `db.js:39559` | `IMPLEMENTED` · `TESTED` |
| `PUT repair-parts/:id` | `db.js:40300` | `IMPLEMENTED` · `TESTED` |
| `DELETE repair-parts/:id` | `db.js:40382` | `IMPLEMENTED` · `TESTED` |
| `POST repair-parts/:id/adjust` | `db.js:40440` | `IMPLEMENTED` · `TESTED` |

القواعد المنقولة: نطاق باركود 90000–99999 (مختلف عن الإكسسوار قصدًا) ·
تكرار الباركود يُفحص **داخل الفرع وحده** · حركة `initial` مقابل `import` ·
الحذف مدير-فقط ويرفض 409 إن استُخدمت القطعة في تذكرة أو بيع POS، ويمرّ من
`deleteWithTombstones` فلا تبقى معدودة على الموبايل · `adjust` يقيّد الحركة
**بالفرق** لا بالكمية الجديدة والكمية لا تسلب.

**الدليل:** `tests/repair-parts.test.js` — ٨ اختبارات، كلها عبر الموزِّع
بجلسات حقيقية (401 · 403 · 404 · 409 · عزل فرع · شاهد سحابي).

### دفعة ٢ — `c476665` · حركات قطع الصيانة (٧ عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET repair-parts-movements` | `db.js:39843` | `IMPLEMENTED` · `TESTED` |
| `POST repair-parts-movements` | `db.js:39941` | `IMPLEMENTED` · `TESTED` |
| `DELETE repair-parts-movements/:id` | `db.js:40204` | `IMPLEMENTED` · `TESTED` |
| `POST repair-parts-bulk-import` | `db.js:39646` | `IMPLEMENTED` · `TESTED` |
| `POST repair-parts/average-prices` | `db.js:39775` | `IMPLEMENTED` · `TESTED` |
| `POST repair-parts/:id/damage` | `db.js:5515` | `IMPLEMENTED` · `TESTED` |
| `GET repair-parts-sales-feed` | `db.js:6102` | `IMPLEMENTED` · `TESTED` |

القاعدة الجوهرية: **التوريد السريع يكتب أربعة أشياء معًا أو لا شيء** —
كمية القطعة وتكلفتها، حركة المخزون، قيد الخزنة للمدفوع، دين المورد للمتبقي.
نقص أحدها = مخزون بلا دين أو دين بلا مخزون.

قرارات نُقلت كما هي:
- الآجل بلا مورد **مرفوض** — وإلا دخلت البضاعة ولم يُسجَّل الدين على أحد.
- حارس الخزنة السالبة يعمل **قبل** أي كتابة ⇒ لا حركة يتيمة.
- المتوسط المرجّح **لا** يُسجَّل كإعادة تقييم (امتزاج لا تغيّر بضربة)؛
  «آخر سعر» يُسجَّل في `inventory_cost_changes`.
- حذف التوريد يرفض 409 إن لم تعد الكمية المورَّدة كلها في المخزون.
- الهالك يكتب حركة `damaged` **و** صفّ `damaged_items` معًا.

**الدليل:** `tests/repair-parts-movements.test.js` — ١٣ اختبارًا.

### دفعة ٣ — `9cb004b` · قراءات المخزون (٤ عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET inventory-cost-changes` | `db.js:32733` | `IMPLEMENTED` · `TESTED` |
| `GET inventory-locations` | `db.js:5019` | `IMPLEMENTED` · `TESTED` |
| `GET meta/accessories-columns` | `db.js:26138` | `IMPLEMENTED` · `TESTED` |
| `GET qr` | `db.js:23901` | `IMPLEMENTED` · `TESTED` |

**الدليل:** `tests/inventory-read.test.js` — ٦ اختبارات.

### دفعة ٤ — `9705214` · الإعدادات وفئات المصروفات (٤ عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `PUT settings/:key` | `db.js:24053` + `db/context.js:442-515` | `IMPLEMENTED` · `TESTED` |
| `GET expense-categories` | `db.js:19133` | `IMPLEMENTED` · `TESTED` |
| `POST expense-category-add` | `db.js:19141` | `IMPLEMENTED` · `TESTED` |
| `POST expense-category-toggle` | `db.js:19152` | `IMPLEMENTED` · `TESTED` |

نُقلت `BRANCH_SCOPED_SETTINGS` (٣٥ مفتاحًا) بنطاقها: مفتاح العتاد على الفرع،
ومفتاح الشركة على `branch_id = 0` — وإلا صار إعداد طابعة فرع واحد إعدادًا
يُزامَن لكل الفروع.

**الدليل:** `tests/settings.test.js` — ٥ اختبارات.

### دفعة ٥ — `e13016d` · سيكل تسجيل الحساب (٣ عمليات + بذر الفرع)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET settings/check-setup` | `db.js:3695` | `IMPLEMENTED` · `TESTED` |
| `POST settings/first-setup` | `db.js:4034` | `IMPLEMENTED` · `TESTED` |
| `POST users/setup-admin` | `users/setup-admin` | `IMPLEMENTED` · `TESTED` |

النسخة الجديدة كانت تفتح معالج التنصيب ثم ترد **501 على كل خطوة فيه** — المسارات
الثلاثة لم تكن منفَّذة أصلًا. ونُقلت معها خطوة لم تكن في القائمة: بذر الفرع
الرئيسي، الذي تفعله الترحيل ١٣٥ في `db/schema.js:7618`. فقاعدة جديدة بلا فروع
تُنتج فاتورةً بلا فرع.

**الخلط الذي أُصلح:** البوّابة كانت تسأل سؤالين مختلفين بسؤال واحد. «هل اكتمل
الإعداد؟» علامة، و«هل يوجد مالك؟» عدد. لمّا رُبط الأول بالثاني صار `first-setup`
محميًّا **في منتصف السيكل**: بعد إنشاء الحساب وقبل رفع العلامة، أي 401 على الخطوة
التي ترفع العلامة نفسها. الفصل الآن: البوّابة تقرأ العلامة وحدها، و`checkSetup()`
يقرأ العلامة **أو** وجود مالك (فثقب «حساب بلا علامة» لا يُقفل النسخة)، وحارس
«مدير فقط إن وُجد مستخدم» داخل `users/setup-admin` يمنع فتح باب ثانٍ.

**الدليل — `tests/setup-cycle.test.js` (٤ اختبارات، على قاعدة فارغة حقيقية):**

1. `t-CYC-1` البوّابة قبل التسجيل: `setupCompleted: false` و`redirectTo:
   ./first-setup.html`.
2. `t-CYC-2` السيكل كاملًا: مالك ← إعدادات ← رفع العلامة ← بذر الفرع ←
   `sync_control` ← دخول ← **`GET /users` يعيد الحساب** بـ`role: admin`،
   `is_active: 1`، `last_login` مضبوط، و**بلا `password_hash`**.
3. `t-CYC-3` المدخلات الناقصة تُرفض ولا تُنشئ حسابًا.
4. `t-CYC-4` وجود حساب يكفي ولو ضاعت العلامة.

**الدليل البصري — `artifacts/setup-cycle/`:** `00-boot-registration-point.png`
(الإقلاع على المعالج بعد الإرجاع)، `01-first-setup.png` (الخطوة ١ «ملكك»)،
`02-dashboard.png` (الشريط باسم المالك)، `03-users.png` (الحساب في جدول اللوحة:
«أسامة» / `owner` / مدير / نشط / آخر دخول).

**أداة الإرجاع — `tools/reset-to-setup.js`:** تُرجع النسخة إلى نقطة التسجيل
**بالنقل لا بالحذف** (`data/_reset-<الطابع>/db/`)، وتطبع أمر الاستعادة. ولا تمس
`device.json` ولا `lan-epoch.json`: هما هوية الجهاز لا بيانات حساب.

### دفعة ٦ — `d70bf63` · المسار الأونلاين: المزامنة (نصفها المحلي)

| الوحدة | الأصل | الحالة |
|---|---|---|
| `src/sync/engine.js` — صندوق الصادر والمُطبِّق | `db/sync-engine.js` (546 سطرًا) | `IMPLEMENTED` · `TESTED` |
| `src/sync/touch.js` — triggers «الصفوف الملموسة» | `db/sync-touch.js` (219 سطرًا) | `IMPLEMENTED` · `TESTED` |
| `src/sync/id-ranges.js` — نطاقات المفاتيح وملكيتها | `db/schema.js:1118-1305` | `IMPLEMENTED` · `TESTED` |

هذه هي **البنية التحتية للأونلاين**: ما يُرفع، وما ينزل، وكيف لا يتصادم
مفتاحان من فرعين. ولا تحتاج شبكة ولا Supabase لتُختبر — النقل طبقة فوقها.

ثلاثة أخطاء وقعت فعلًا في الأصل، وكلها محروسة الآن باختبار:

1. **التعليم بالـ`rev` لا بالـ`seq`** — الفهرس الفريد الجزئي يجعل أي تعديل
   جديد على الصف **يدوس على نفس القيد المعلّق**. التعليم بالـ`seq` وحده كان
   يعلّم تعديلًا لم يُرسَل ⇒ **يضيع للأبد بلا أن يلاحظ أحد**.
2. **`applying = 1` طول التطبيق** — بدونه يعود الصف الوارد يُرفع إلى الفرع
   الذي أرسله (حلقة)، ويُرفض التطبيق لأن حارس الملكية يمنع كتابة صفوف فرع آخر.
3. **حارس الملكية على `branch_id` لا على المفتاح** — نفس المفتاح بفرعين
   مختلفين معناه **صفّان تصادما**، لا تحديث. يُرفض ويُعلَن في `skipped`
   بدل أن يُضيّع سجلًا في صمت.

**الدليل:** `tests/sync-engine.test.js` — ٩ اختبارات على قاعدة حقيقية:
صندوق صامت قبل التشغيل · عشرة تعديلات = رفعة واحدة بآخر حالة · تعديل بين
الجمع والتعليم لا يضيع · إضافة ثم حذف = tombstone · التكرار آمن · الملكية
لا تُسرق · لا حلقة · اللمس عند السحب · نطاقات المفاتيح.

---

### دفعة ٧ — `43920c8` · الجهاز بمعرّف (عمليتان)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET devices/:id` | `db.js:5420` | `IMPLEMENTED` · `TESTED` |
| `PATCH devices/:id` | `db.js:5430` | `IMPLEMENTED` · `TESTED` |

الردّ `{ device }` **بأسماء أعمدة القاعدة** (`short_code` · `purchase_cost`)،
لا بالشكل المعياري: شاشتهم تقرأ هذه الأسماء، وتحويلها كان يُرجع undefined في
كل خلية. و`PATCH` يكتب `short_code` وحده ويضبط `updated_at`، وأي حقل آخر
يُتجاهل **بلا خطأ** — دلالة الأصل، لا نقص.

**الدليل:** `tests/devices-id.test.js` — ٧ اختبارات.

### دفعة ٨ — `90a9e7e` · أصناف الأجهزة (ست عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET inventory-groups` | `db.js:4917` | `IMPLEMENTED` · `TESTED` |
| `GET inventory-group-units` | `db.js:4979` | `IMPLEMENTED` · `TESTED` |
| `GET inventory-skus-of` | `db.js:5001` | `IMPLEMENTED` · `TESTED` |
| `GET inventory-sku-by-code` | `db.js:5007` | `IMPLEMENTED` · `TESTED` |
| `GET inventory-min-stock` | `db.js:4963` | `IMPLEMENTED` · `TESTED` |
| `POST inventory-min-stock` | `db.js:4966` | `IMPLEMENTED` · `TESTED` |

المفتاح يُحسب **في SQLite** بدالة `elos_sku_key` مسجّلة على كل اتصال، لا في
JavaScript: فكل فرع يخرج نفس الصنف من نفس الجهاز بلا مزامنة. ونُقل معها
توحيد أسماء الشركات (`db/context.js:117-217`) لأن «ايفون 13» و«Apple 13»
كانا سيكونان صنفين.

**فرق معلن واحد:** الأصل يقرأ قاموس النشاط من `renderer/js/industry.js`
(واجهة لا خلفية)، فنستخدم قائمة الموبايل (١٢ ماركة) دائمًا. الأثر: محل خياطة
بقاموس مختلف يُوحَّد بقائمة الموبايل — تجميع أصناف فقط، لا رقم مال.

**خلل جذري:** `db.function()` كانت **غائبة عن محوّل `node:sqlite`** — بلا هذا
الممر كل استعلام يستدعي الدالة يفشل بـ«no such function»، فلا تجميع أصلًا.

**الدليل:** `tests/inventory-sku.test.js` — ٨ اختبارات.

### دفعة ٩ — `c46fef1` · مرتجع التوريد وتعليم التالف (أربع عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `POST accessory-purchase-return` | `db.js:12080` (شكلان) | `IMPLEMENTED` · `TESTED` |
| `POST repair-parts-purchase-return` | `db.js:12446` | `IMPLEMENTED` · `TESTED` |
| `POST accessory-return` | `db.js:27333` | `IMPLEMENTED` · `TESTED` |
| `POST devices/:id/scrap` | `db.js:5457` | `IMPLEMENTED` · `TESTED` |

هذه العمليات الأربع كانت في `BLOCKED` بسبب حارس الفواتير المعلّقة
(`db/held-invoices.js` — ١٣٨٣ سطرًا) وتسوية المورد (`db/supplier-return.js`).
والمنقول **الحارس وحده** (`held-guard.js`: ثلاث دوال) لا الملف كله، ونقل
`supplier-return` حرفيًا. فما لا تحتاجه هذه الدفعة لم يُنقل.

القاعدة المنقولة — وهي سبب وجود `supplier-return` أصلًا: **المرتجع يخصم من
آجل نفس الفاتورة/التوريدة أولًا، والمدفوع فعلًا وحده يُسترد**. الحساب على رصيد
المورد الإجمالي كان يُنتج «قبضًا من المورد» وإيداعًا في الخزنة لفلوس لم تُدفع.

**دلالتان محفوظتان حرفيًا لا تُحسَّنان:**
- الشكل القديم (`movement_id`) يبقى على حسابه على **رصيد المورد الإجمالي**،
  ويُبلّغ `settlementRefund` في الردّ حتى مع `keep_credit` بلا أي نقد يخرج
  (اختبار `t-PR-13` يثبّت ذلك: ١٥٠٠ في الردّ · ٠ في الخزنة).
- مرتجع الإكسسوار المباع **كامل لا جزئي**، ويُقيَّد في الخزنة `withdrawal`
  لا `refund` (الثانية خارج `CHECK type` فكان المسار يفشل دائمًا عندهم).

**إصلاحان جذريان ظهرا في التنفيذ لا في القراءة:**
1. `accessory_movements.user_id` و`audit_log.user_id` مفتاحهما الخارجي إلى
   `users`، وحساباتنا في `auth_users` (و`users` فارغة). تمرير معرّف الجلسة
   كان يُسقط المرتجع كله بـ`FOREIGN KEY constraint failed` (500). صار
   `_userIdOrNull` — نفس قرار `accessories.js`.
2. `isRegistered` كان يفحص `ROUTES` وحدها، فكل مسار **بطريقة واحدة**
   (`POST settings/first-setup` · `POST expense-category-add`) يُقرأ «غير
   مسجَّل» وهو منفَّذ ومُختبَر. القياس الخاطئ كان يضخّم فجوة المطابقة ويقيس
   شريحتنا بالخطأ. صار يفحص `ROUTES_METHOD` و`DYNAMIC` كذلك.

**الدليل:** `tests/device-scrap.test.js` (٦) · `tests/purchase-returns.test.js`
(١٣) · `tests/accessory-return.test.js` (٦) = ٢٥ اختبارًا، كلها عبر الموزِّع
بجلسة حقيقية وتقرأ الأثر في القاعدة (كمية · حركة · دفتر مورد · خزنة · درج ·
`damaged_items` · `audit_log` · عمولة · نقاط).

### دفعتا ١٠ و١١ — `c06738a` · توحيد الأسعار والمخازن (عشر عمليات)

`commit` واحد لأنهما يعدّلان نفس سجل المسارات فلا يُفصلان بلا كسر بناء.

| العملية | المرجع | الحالة |
|---|---|---|
| `POST devices/average-prices` | `db.js:11068` | `IMPLEMENTED` · `TESTED` |
| `GET warehouses/:id` | `db.js:25299` | `IMPLEMENTED` · `TESTED` |
| `POST warehouses` | `db.js:25325` | `IMPLEMENTED` · `TESTED` |
| `PUT warehouses/:id` | `db.js:25431` | `IMPLEMENTED` · `TESTED` |
| `DELETE warehouses/:id` | `db.js:25473` | `IMPLEMENTED` · `TESTED` |
| `GET warehouse-transfers` | `db.js:25527` | `IMPLEMENTED` · `TESTED` |
| `POST warehouse-transfers` | `db.js:25555` | `IMPLEMENTED` · `TESTED` |
| `POST warehouse-transfers/bulk` | `db.js:25819` | `IMPLEMENTED` · `TESTED` |
| `GET warehouse-transfers/:id` | `db.js:26106` | `IMPLEMENTED` · `TESTED` |
| `GET warehouse-items/:id` | `db.js:30337` | `IMPLEMENTED` · `TESTED` |

**عدد المخازن من الكود لا من التقدير.** الموجز قال «٨ عمليات متبقية»؛ جرد
معالجات العائلة في `db.js` يعطي **١١**، منها اثنتان منفذتان قبل هذه الدفعة
(`GET warehouses` · `GET warehouse-items`)، فالمتبقي **٩**. الوحدة الآن
`11/11` في أداة الفجوة.

القواعد المنقولة: الاسم فريد داخل الفرع (`UNIQUE(branch_id,name)`) فإضافة اسم
محذوف **تُعيد تفعيله** · لا تحويل بين مخزنين مختلفي نوع المحتوى (والتخزيني
نوعه `storage_type` لا `type`، و`spare_parts` = `repair_parts`) · نقل الجهاز
**يمسح الرفّ** (`location = NULL`) لأن للوجهة رفوفها · الدفعة الواحدة لا تفشل
كلها لصنف واحد (الفاشل في `errors` والناجح في `transfers`) · حارس الفواتير
المعلّقة قبل أي خصم · حذف المخزن الأساسي 403، ووجود أصناف يردّ
`needs_confirmation` ثم `?force=1` ينفّذ الحذف الناعم.

**إصلاحان ظهرا في التنفيذ:** `GET warehouse-transfers` سُجّل أول الأمر في
`ROUTES_METHOD` بمفتاح مجرّد ⇒ 501 (المفتاح المجرّد مكانه `ROUTES`) ·
`PUT warehouses/:id` كان يمرّر `p.icon` خامًا و`node:sqlite` يرفض ربط
`undefined` ⇒ 500 على طلب ناقص.

**الدليل:** `tests/devices-average-prices.test.js` (٧) ·
`tests/warehouses.test.js` (١٣) = ٢٠ اختبارًا.

### دفعة ١٢ — `4bbd0d3` · الإعدادات كدفعة وتجهيزات الدولة (اثنتا عشرة عملية اختبارًا)

| العملية | المرجع | الحالة |
|---|---|---|
| `POST settings` | `db.js:23987` | `IMPLEMENTED` · `TESTED` |
| `PUT settings/:key` (إصلاح) | `db.js:24053` · `875` | `IMPLEMENTED` · `TESTED` |
| `POST settings/first-setup` (إصلاح) | `db.js:4034` · `735` | `IMPLEMENTED` · `TESTED` |
| `applyCountryDefaults` | `db.js:735` | `IMPLEMENTED` · `TESTED` |
| ملف الدولة (PROFILES) | `renderer/js/country.js` | `IMPLEMENTED` · `TESTED` |

**الوحدة `settings` صارت `8/8`** في أداة الفجوة.

ثلاثة أشياء كانت ناقصة في المعالجات القائمة، لا في مسار جديد:

1. **`POST /settings` لم يكن موجودًا أصلًا** — وبدونه لا تُحفظ أي إعدادات من
   شاشة الإعدادات. نُقل بعقد الأصل: كل مفتاح في نطاقه (`branch_id = 0` للشركة،
   ورقم الفرع للعتاد)، ومفاتيح `sync*` **للمدير وحده**، والدفعة كلها في معاملة
   واحدة، ثم `companyName → اسم الفرع الرئيسي`، ثم تجهيزات الدولة عند تغيّرها.
2. **`PUT /settings/:key` لم يكن يسمّي الفرع الرئيسي** عند تغيير `companyName`
   (`db.js:24084`)، فيبقى اسم الفرع قديمًا في ترويسة الفاتورة بعد تغيير الاسم.
3. **`first-setup` لم يكن يزرع محافظ الدولة** (`db.js:4066`): محل كويتي يسجّل
   أول مرة كان يخرج بلا `K-NET` ولا «تحويل بنكي»، فيقف البيع بالبنك من أول يوم.

**خطأ مالي حقيقي اكتُشف وأُصلح (`src/backend/money.js`):** كان `moneyDp` يقرأ
`currency` **أولًا** ويبحث عنها في جدول أكواد ISO، والإعداد عندهم يُخزَّن بالرمز
العربي («د.ك»). محل كويتي كان يُقرأ بمنزلتين ويُقرَّب `12.125` إلى `12.13` —
فلس يضيع في كل فاتورة. صار الترتيب ترتيب الأصل حرفًا:
`ElosCountry.get({country, currency}).moneyDecimals` (الدولة أولًا).

**الدليل:** `tests/settings-country.test.js` (١٢): النطاق · الجسم الفارغ ·
دور بصلاحيات كاملة وليس admin يُرفض على مفاتيح المزامنة · زرع محافظ KW ·
idempotency · إقفال محافظ التحويلات المصرية بشرطي الرصيد والحركة · إعادة تسمية
محفظة البنك الافتراضية في صفّها · لا عكس عند العودة لمصر · اسم الفرع الرئيسي ·
التنصيب الأول بدولة الكويت · المنازل والضريبة في الملفات الأربعة · ذرّية الدفعة.

---

### دفعة ١٣ — `ac66577` · الفروع: الإدارة والبحث والتوكن (ست عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `POST branches-add` | `db.js:14942` | `IMPLEMENTED` · `TESTED` |
| `POST branches-update` | `db.js:14978` | `IMPLEMENTED` · `TESTED` |
| `POST branches-delete` | `db.js:15202` | `IMPLEMENTED` · `TESTED` |
| `GET branch-search` | `db.js:15957` | `IMPLEMENTED` · `TESTED` |
| `GET branches/join-token` | `db.js:15028` | `IMPLEMENTED` · `TESTED` |
| `POST branches/set-sync-token` | `db.js:15046` | `IMPLEMENTED` · `TESTED` |

القواعد المنقولة: الفرع يُولد **كاملًا** في معاملة واحدة (صفّ + عدّاداته
ببادئة `B02-` + مخازنه الأربعة)، و`sync_enabled` يُفتح عند أول فرع إضافي ·
الرئيسي وفرع الجهاز لا يُحذفان ولا يُوقَفان · الحذف للفرع **الفاضي** وحده،
والسقّالة المزروعة (٤ مخازن · ٣ محافظ · ٥ محافظ تحويلات) لا تُحسب بيانات، وصفّ
واحد فوقها ⇒ `409` مع اقتراح «إيقاف» · الحذف يترك قيود `sync_outbox` وشواهد
`pending_supabase_deletes` لأن `applying` يُسكِت المُشغِّل · البحث لا يرى فرع
الجهاز، و`cost` يُحجب عن غير المدير/المدير التنفيذي · كل مسارات الإدارة تُفحص
بالدور لا بالصلاحية (`adminOnly` = `requireAdmin` عندهم).

**`branches/set-device` (`db.js:15658`) لم يُنفَّذ بعد** — ينقل **بيانات الجهاز**
إلى فرعه الجديد ويحتاج `restampOwnedRows` في محرّك المزامنة ونسخة احتياطية قبل
النقل. يُنفَّذ مع حِزمة المزامنة، ومكتوب في `BLOCKED` لا في `DONE`.

**الدليل:** `tests/branches.test.js` (١٣).

### دفعة ١٤ — `6c28791` · طلبات الأصناف بين الفروع (ست عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `POST branch-requests/create` | `db.js:16020` | `IMPLEMENTED` · `TESTED` |
| `GET branch-requests/outgoing` | `db.js:16061` | `IMPLEMENTED` · `TESTED` |
| `GET branch-requests/incoming` | `db.js:16067` | `IMPLEMENTED` · `TESTED` |
| `GET branch-requests/incoming-count` | `db.js:16074` | `IMPLEMENTED` · `TESTED` |
| `POST branch-requests/:id/cancel` | `db.js:16084` | `IMPLEMENTED` · `TESTED` |
| `POST branch-requests/:id/decline` | `db.js:16097` | `IMPLEMENTED` · `TESTED` |

**التصميم المنقول:** الطلب صفّ يملكه الطالب، والردّ صفّ يملكه الفرع المطلوب
منه، والشحنة صفّ ثالث — فلا أحد يكتب في صفّ غيره، و**الحالة تُحسب وقت
القراءة** (`BIR_STATUS_SQL`): `open` ← `cancelled` / `declined` / `sent` /
`received` / `unavailable`. كتابة الحالة في الطلب كانت ستجعل فرعًا يكتب في
صفّ فرع آخر، وهو ما يمنعه حارس الملكية — وعليه قام التصميم كله.

**خلل حقيقي اكتُشف:** `branch-requests/incoming-count` كان **مسجَّلًا مرتين**:
مسارًا محجوبًا (503) في سجل المسارات الخارجية، ومسارًا منفَّذًا في سجل
القراءة. المفتاح المكرّر في نفس الكائن يعني أن **الأخير يفوز** — فالمسار
المنفَّذ كان يردّ 503 ولا أحد يرى ذلك في الكود. أُزيل المسار المحجوب.

**الدليل:** `tests/branch-requests.test.js` (٩): الطلب والرفض والكمية
والملكية والقوائم والعدّ والإلغاء المزدوج وحالة `unavailable` بعد خروج
الجهاز من المخزون.

### دفعات ١٥–١٧ — `e481d65` · `e3e3380` · العملاء (خمس عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `POST clients-update` | `db.js:13047` | `IMPLEMENTED` · `TESTED` |
| `POST clients-delete` | `db.js:13125` | `IMPLEMENTED` · `TESTED` |
| `POST clients-bulk-import` | `db.js:12978` | `IMPLEMENTED` · `TESTED` |
| `GET client-recent` | `db.js:13870` | `IMPLEMENTED` · `TESTED` |
| `GET account-adjustments` | `db.js:13774` | `IMPLEMENTED` · `TESTED` |

**القواعد المنقولة:** الحقول المُرسلة وحدها تتغيّر · تزامن تفاؤلي بـ`rev`
(`AUTH-004`) فحفظ من جلسة قديمة 409 · الهاتف فريد بين النشطين · **الحذف ناعم
إن كانت له مبيعات** (الفاتورة لا تفقد مرجعها) **وفعلي إن لم تكن** (وتسوياته
تُمحى معه) · الحذف الناعم يخرج شاهدًا سحابيًا لأن `syncClients` تفلتر
`is_active = 1` · الاستيراد الجماعي لا يُفشل الملف لسطر واحد (خمسة عدّادات
والفاشل في `errors`).

**`account-adjustments`:** فرقان مقصودان — قيود العميل من `client_adjustments`
بلا المحذوف ناعمًا، وقيود المورد من `supplier_transactions` **باستثناء**
`reference_type = 'safe_tx_delete'` (ذاك قيد عكس مسح حركة خزنة لا قيد يدوي؛
عرضه يجعل حذفه يُرجع الرصيد الأصلي فيظهر المورد مستلمًا والفلوس في الخزنة).

**نُقلت معها** `sanitizeName` · `sanitizePhone` · `sanitizeEnum` إلى
`src/backend/text.js` (context.js:309-338) — كانت غائبة، والاستيراد يحتاجها.

**الدليل:** `tests/clients-crud.test.js` (١١).

### دفعة ١٨ — `bacc01e` · الموردون (أربع عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `POST suppliers-add` | `db.js:14206` | `IMPLEMENTED` · `TESTED` |
| `POST suppliers-update` | `db.js:14312` | `IMPLEMENTED` · `TESTED` |
| `POST suppliers-delete` | `db.js:14359` | `IMPLEMENTED` · `TESTED` |
| `POST suppliers-bulk-import` | `db.js:14247` | `IMPLEMENTED` · `TESTED` |

**القاعدة الحاكمة:** رصيد المورد **مشتق** (`opening_balance + الدفتر`)،
والعمود المخزّن يجب أن يبقى مقفولًا عليه — وإلا افترقت قائمة الموردين عن
«مستحق الموردين» بصمت.

**حادثة الازدواج منقولة كقاعدة:** الأصل كان يكتب في وضع التحديث
`opening_balance` و`balance` من الملف معًا، والتصدير يضع الرصيد **الحالي** في
عمود «الافتتاحي» — فدورة تصدير→استيراد واحدة تُضاعف المستحقات والدفتر لسه
موجود. الآن: الافتتاحي يُكتب كما ورد، والمخزّن **يُشتق** بعده. الاختبار
`t-SUP-5` يثبتها رقمًا: ١٢٠٠ افتتاحي + ١٠٠٠ دفتر ⇒ ٢٢٠٠ لا ٣٤٠٠.

**إصلاحان أثناء التنفيذ:** `expected_rev` القديم كان يرمي `ValidationError`
(400) بدل `ConflictError` (409) — نفس رسالة الأصل ورمز مختلف ·
`supplierBalanceSQL` كانت محليّة في `db-views.js` فصُدِّرت، لأن نسخة ثانية في
`suppliers.js` تعني رقمين لنفس المورد.

**الدليل:** `tests/suppliers.test.js` (١٠).

---

### دفعة ١٩ — `612eb07` · دفتر نقاط الولاء والسلف القائمة (عمليتان)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET loyalty-transactions` | `db.js:13354` | `IMPLEMENTED` · `TESTED` |
| `GET loans-outstanding` | `db.js:18537` | `IMPLEMENTED` · `TESTED` |

**القاعدة:** رصيد نقاط الولاء = **مجموع الدفتر** لا العمود المخزّن
`clients.loyalty_points`. الاختبار `t-CL-10` يزرع عمودًا متأخرًا (١٠٠) ودفترًا
يقول ٤٠ ويتحقق أن الرد ٤٠ — أي أن العمود المخزّن لا يُقرأ في هذا المسار.

**إصلاح فرضيّ أثناء التنفيذ:** `loansOutstanding` كانت تحسب المتبقّي في JS
(`Number(amount) - Number(paid)`)، فأسقطها الفحص `t94` — «لا حساب مال في
`db-views.js`: كل مجموع من `SELECT`». نُقل الطرح والترشيح (`> 0.005`) إلى
SQL بنفس الدلالة، وبقي `paid` في الشكل لأن الأصل يعيده.

**الدليل:** `t-CL-10` + `tests/loans-outstanding.test.js` (٢).

---

### دفعة ٢٠ — `7ea0176` · الشحنات بين الفروع ونطاق العرض (تسع عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET branch-transfers/items` | `db.js:15743` | `IMPLEMENTED` · `TESTED` |
| `GET branch-transfers/my-warehouses` | `db.js:15775` | `IMPLEMENTED` · `TESTED` |
| `POST branch-transfers/send` | `db.js:15841` | `IMPLEMENTED` · `TESTED` |
| `POST branch-transfers/send-sku` | `db.js:15790` | `IMPLEMENTED` · `TESTED` |
| `GET branch-transfers/incoming` | `db.js:16166` | `IMPLEMENTED` · `TESTED` |
| `GET branch-transfers/in-transit` | `db.js:16181` | `IMPLEMENTED` · `TESTED` |
| `POST branch-transfers/:id/receive` | `db.js:16195` | `IMPLEMENTED` · `TESTED` |
| `GET branch-scope` | `db.js:16126` | `IMPLEMENTED` · `TESTED` |
| `POST branch-scope` | `db.js:16118` | `IMPLEMENTED` · `TESTED` |

**القواعد المنقولة كما هي:**
· البضاعة تخرج من مخزن الراسل **فورًا** (جهاز `reserved` بلا مخزن، إكسسوار
تُخصم كمًّا) وتبقى مسؤوليته حتى الاستلام — ومخزن المستقبل لا يُلمس عند الإرسال.
· المستلم يعمل **صفّه هو**؛ صف الراسل لا يُعدَّل (حارس الملكية M141 يرفض أصلًا).
· الجهاز الراجع لفرعه **يُصحّى لا يُنسخ**: نفس الكود ونفس الـIMEI ⇒ نفس الصف
يرجع `in_stock` بلا ملصق جديد (`returned_home: true`).
· الملصق يفضل يقرأ: الباركود/الكود يُنقل لو فاضي عند المستلم، ويُولَّد جديد
عند التصادم فقط، والرد يقول `code_changed`.

**القياس:** `in-transit` كان يجمع `total_value` بـ`reduce` في JS — نُقل الجمع
إلى SQL (المجموع مبلغ مالي، و`reduce` على عوائم عشرية يفقد الدقة).

**نطاق العرض:** `backend/view-scope.js` — على **الجلسة** لا على المتصفح (صفحات
`file://` لا تتشارك `localStorage`)، ويُعلَّق على كائن الـ`url` لكل طلب
(`url.__scope`) لأن الراوتس فيها `await`. `GET` يُرجع `{scope, branchId}`،
و`POST` للمدير وحده (403 لغيره، وهو ما تفعله بوابة الصلاحية قبل المعالج أيضًا).

**الدليل:** `tests/branch-transfers.test.js` (١٣) — منها `t-BTR-11` (الجهاز
الراجع) و`t-BTR-12` (جلسة لا ترى تبديل جلسة أخرى).

---

### دفعة ٢١ — `e9de9a7` · كشف حساب العميل (عملية واحدة، ٤٠٣ سطر منقولة)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET client-statement` | `db.js:13859` + `db/client-statement.js` | `IMPLEMENTED` · `TESTED` |

**لماذا نقل حرفي:** نفس الدالة تبني الكشف في الشاشة وفي تذكير المديونية
(`main/whatsapp-service.js`) عندهم — أي فرق يعني رقمين لنفس العميل في شاشتين.

**الدليل الأقوى في هذه الدفعة:** `t-CS-5` يشغّل **الدالة الأصلية** من
`D:/elos-full/db/client-statement.js` (قراءة فقط) على **نفس القاعدة** ويقارن
الناتج كاملًا (`deepStrictEqual`) — بالمدى وبلا مدى، وفي حالتي الرفض (400/404).
أي فرق = فشل. الاختبار يُعلن `skipped` وحده لو غابت شجرة الأصل.

**تثبيت سلوك مالي:** الرصيد `client.balance` من `clientBalanceSQL` (رقم مطلق)،
ومجاميع المدى في `period_debits/credits/adjustments` — فلتر التاريخ يقلّص
الحركة ولا يمسّ الرصيد. `t-CS-3` يثبتها رقمًا.

**الدليل:** `tests/client-statement.test.js` (٥).

---

### دفعة ٢٢ — `36cf15a` · قراءات الموردين والإكسسوارات (أربع عمليات)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET supplier-payments` | `db.js:14729` | `IMPLEMENTED` · `TESTED` |
| `GET supplier-sales-report` | `db.js:14761` | `IMPLEMENTED` · `TESTED` |
| `GET accessory-sales` | `db.js:26997` | `IMPLEMENTED` · `TESTED` |
| `GET accessory-purchase-returns` | `db.js:10197` | `IMPLEMENTED` · `TESTED` |

**`dateRangeSargable` صارت وحدة مشتركة** (`backend/date-range.js`): نسختان
منها تعني مدى زمنيًا مختلفًا في تقريرين لنفس الفترة. ودلالتها ليست
`date(col) BETWEEN`: الأصل `col >= date(?)` و`col < date(?, '+1 day')`.

**سلوك مختلف مقصود:** `accessory-sales` **لا** يستخدمها — الأصل يستعمل
`date(col) >= date(?)` و`<=` على الطرفين في هذا المسار وحده. وُحِّد ما كان
موحَّدًا وأُبقي ما كان مختلفًا.

**عيب محفوظ بقصد (لا سهو):** `supplier-sales-report` يربط `sales` بـ`purchases`
على الجهاز، فبيع واحد لجهاز له **شراءان** يظهر **مرتين** ويُحسب ربحه مرتين،
و`Map` تختار **أحدث** شراء (أول ظهور في `created_at DESC`). `t-SR-3` يثبّت
النتيجة (٦٠٠ ربح و«٢ مبيعة» لبيع واحد) بدل تصحيحها: التصحيح يغيّر عقد الشاشة،
وهو قرار مالك لا قرار نقل.

**الدليل:** `tests/supplier-accessory-reads.test.js` (٥).

---

### دفعة ٢٣ — `b35af84` · فحص سلامة الدفتر والنواقص وتشخيص المرتجعات (ثلاث عمليات + عيبان مُصلَحان)

| العملية | المرجع | الحالة |
|---|---|---|
| `GET integrity-check` | `db.js:5133` → `db/wallet-guard.js:281` | `IMPLEMENTED` · `TESTED` |
| `GET shortages/catalog-search` | `db.js:29477` → `db/purchase-orders.js:64` | `IMPLEMENTED` · `TESTED` |
| `GET old-returns-status` | `db.js:31830` | `IMPLEMENTED` · `TESTED` |

**`runIntegrityCheck` — والسماحية ليست `moneyEpsilon`.** الأصل يستخدم
`moneyEps()` (`db/money.js:47`) وهي **وحدة نقدية كاملة** = `1/moneyScale`
= 0.01 لمصر. أما `moneyEpsilon(dp)` في هذا المشروع فهي **نصف وحدة** = 0.005.
استبدال إحداهما بالأخرى يقلب النتيجة: محفظة برصيد **-0.006** تُبلَّغ في
الثانية ولا تُبلَّغ في الأصل. `t-IC-3` يثبّت الحدّ من الجهتين (‎-0.006 لا،
‎-0.026 نعم) حتى لا يُعاد «تصحيحها» لاحقًا بلا قصد.

**الفحص على فرع الجهاز لا نطاق الرؤية** (`MINE()` عندهم): لو تبع نطاق العرض
لعدّ رصيد فرع آخر سالبًا في فرعنا. و`t-IC-7` يكتب صفوف فرع ثانٍ سالبة
وبلا `wallet_id` ويتأكد أن التقرير يبقى `ok:true`.

**`old-returns-status` — مصدر المستخدمين مختلف بقرار مكتوب.** الأصل يقرأ
`users.full_name`؛ جدول `users` باقٍ في مخططنا لكنه **فارغ بالتصميم**
(الحسابات في `auth_users`، والدور عبر `auth_roles.name`). قراءته كانت
ستردّ `users: []` دائمًا — أي شاشة إصلاح بلا خيار. الشكل الخارجي نفسه
(`{id, username, full_name, role}`) فالشاشة لا تتغيّر.

**عيبان حقيقيان في `views.shortages` القائمة (لا في الجديد):**

1. **`?kind=repair_part` كان يعيد كل قطع الصيانة لا الناقص منها** — الشرط
   كان `'1=1'` حين يكون `kind` محدَّدًا، بينما الأصل يطبّق `PART_OUT/PART_LOW`
   دائمًا و`kind` تختار **الأنواع** لا **الشرط**. `t-SH-4` يمسك الحالتين
   (بلا حد أدنى ⇒ ليست ناقصة · تحت الحد ⇒ `low` · صفر ⇒ `out`).
2. **`supplier` و`last_cost` كانا `null` دائمًا** (مكتوب في `KNOWN-GAPS`).
   النتيجة العملية: طلب التوريد يخرج **بلا مورّد وبلا سعر** — نقص سلوك لا
   نقص شكل. الآن من `lastCostSql` حرفًا: آخر حركة شراء **بمورّد**، ثم مورّد
   الصنف، و`supplier_source` يفرّق بينهما. `t-SH-2` يثبت أن **الأحدث**
   (14) يُقرأ لا الأقدم (12.5).

و`shortageSummary` صار يقرأ **نفس** تعريفات النقص (`ACC_SHORT_BASE` ·
`ACC_OUT` · `ACC_LOW` · `PART_OUT` · `PART_LOW`) ويعدّ الأجهزة من
`deviceStockStatus` بدل عمود `quantity` غير الموجود في `devices` — وإلا
افترق الكارت عن القائمة بعد أول تعديل على أحد التعريفين.

**سلوك محفوظ بصراحة:** `stripCosts` (حجب التكلفة عن غير صاحب
`purchases:read`) **لا يُنفَّذ عبر أي جلسة حقيقية**، لأن قوالب الأدوار
الثلاثة كلها تمنح `purchases:read` — وهذا هو حال الأصل أيضًا
(`hasPermission(session,'purchases','read')`). فهو مسار دفاعي لعضو دور
مخصّص، ويُغطّى على مستوى الوحدة في `t-SH-6`، و`t-SH-7` يوثّق أن الكاشير
يرى التكلفة **عمدًا** لا سهوًا.

**الدليل:** `tests/integrity-check.test.js` (٨) ·
`tests/shortages-old-returns.test.js` (٩).

---

### دفعة ٢٤ — `9a9055a` · أرشفة جهاز مباع وإصلاح المرتجعات القديمة (عمليتان)

| العملية | المرجع | الحالة |
|---|---|---|
| `POST archive-device` | `db.js:10000` | `IMPLEMENTED` · `TESTED` |
| `POST fix-old-returns` | `db.js:31751` | `IMPLEMENTED` · `TESTED` |

**رسالتا الأرشفة حرفيتان** (`only_sold_can_be_archived` · `device_not_found`)
لا مترجمتين: عميل خارجي قد يقرأهما كرمز. والحالة تأتي من الكود
(`E_NOT_FOUND` ⇒ 404) لا من نصّ الرسالة، فترجمة الرسالة كانت ستكسر العقد.
و`updated_at = COALESCE(updated_at, …)` كما عندهم — لا نطمس وقت تعديل
حقيقي، ونملأ الفراغ فقط (`t-ARC-3`).

**`backend/old-returns.js` يحمل القراءة والكتابة معًا**: نفس تعريف المرتجع
(`RETURN_REFS`) ونفس فرع الجهاز، فلا تعدّ الشاشة ما لا يُصلحه الزر. والكتابة
في معاملة واحدة: إصلاح نصف المرتجعات يترك دفترًا مختلطًا يصعب تمييز ما تمّ
منه. و`username` يُكتب **نصًّا** مع `user_id` كما عندهم — الدفتر يشهد بما كان
وقت الإصلاح لا بما صار إليه الاسم بعد سنة.

**الخطأ المتكرر أُمسك بالاختبار:** أُضيف `'archive-device'` أول مرة بمفتاح
عارٍ داخل `DYNAMIC_ROUTES`، فردّ المسار **501 «غير منفّذ»** رغم وجود المعالج.
القاعدة التي يفرضها الموزِّع:

| الموضع | المفتاح | الحالة |
|---|---|---|
| `ROUTES` | `'archive-device'` + `method` | مسار ثابت بفعل واحد ← **هو الصحيح هنا** |
| `ROUTES_METHOD` | `'POST archive-device'` | فعل **ثانٍ** على مسار مسجَّل |
| `DYNAMIC_ROUTES` | مفتاح يُطابق `DYNAMIC` regex | مسار بمعرّف في العنوان |

والمسار هنا ثابت بلا معرّف في العنوان (المعرّف في الجسم)، فلا يدخل
`DYNAMIC_ROUTES` أصلًا.

**الدليل:** `tests/device-archive-old-returns-fix.test.js` (٧).

---

## ٢. أخطاء جذرية اكتُشفت وأُصلحت (لم تكن في قائمة المهام)

1. **`db.inTransaction` غائبة عن محوّل `node:sqlite`** — خاصية `better-sqlite3`
   التي يسألها `deleteWithTombstones`. غيابها جعل الشرط كاذبًا دائمًا، فيُنادى
   `db.transaction` غير الموجود ⇒ **500 على كل حذف حقيقي**. الحل: getter يقرأ
   `isTransaction` من المحرّك نفسه، و`withTransaction` بدل `db.transaction`.
2. **`node:sqlite` يرفض وسيطًا مسمّى لا يظهر في الاستعلام** بخلاف
   `better-sqlite3` ⇒ مسار `facets` في سجل مبيعات القطع كان يفشل. الحل: إخراج
   شرط الفئة من SQL وحذف وسيطه معه (نفس دلالة الأصل).
3. **تعريف حارس الخزنة كان مكرّرًا** في الأصل (`db.js:30038` و`:39986`) —
   صار تعريفًا واحدًا في `src/backend/safe-balance.js`، و`day.js` يفوّض إليه.
4. **حارس ترميز الملف** (`db/import-text.js`) كان ناقصًا في استيراد
   الإكسسوار (`db.js:26600`) — نُقل ووُصل بالمسارين.
5. **أداة قياس الفجوة كانت تكذب**: `tmp/gap.js` يقرأ صفوف التصنيف المكتوبة
   كتعبير نمطي (`^repair-parts/\d+$`) على أنها «ناقصة». صُحّحت بـ`probeOf()`،
   فارتفع القياس الصادق من 121 إلى 136.
6. **حَمالتا الإقلاع كانتا تكتبان في قاعدة التطبيق الحقيقية** — `phase9` و
   `frames` تشغّلان Electron بلا `ELOS_DATA_DIR`، والبذر التجريبي
   (`ensureDemoUsers`) يزرع `owner`/`manager`/`cashier` في `data/db/elos.db`.
   النتيجة التي رآها المالك بعينه: فتح التطبيق فوجد **ثلاثة حسابات لم يسجّلها**
   — «الحساب ظهر في لوحة التحكم» بلا تسجيل. ومعها قفل النسخة الواحدة: تطبيق
   مفتوح عند الإنسان كان يجعل الحَمالة تخرج بصفر بلا عمل، فيسقط t72 وt76 بلا
   سبب ظاهر. الحل: `ELOS_DATA_DIR` لمجلد مؤقت + `--user-data-dir` لكل حَمالة.

---

## ٣. الأدلة الكمّية

| المقياس | القيمة |
|---|---|
| الاختبارات الناجحة | **538** (`full18.log`) |
| الاختبارات الفاشلة | **0** |
| المسجَّل من عمليات التصنيف (538) | **203** |
| مسارات قابلة للنداء في الموزِّع | 165 (113 ثابت · 19 بفعل · 33 ديناميكي) + 1 alias |
| مسارات في تقرير المطابقة | 144 من 358 (`docs/route-reconciliation.md`) |
| وحدات المزامنة المنقولة | 3 (`engine` · `touch` · `id-ranges`) — ثم 2 للمسار الموازي (`registry` · `id-blocks`) |
| ملفات الاختبار | 59 (بينها ٤ من المسار الموازي للمزامنة) |

لكل وحدة:

| الوحدة | مُسجَّل | الحالة |
|---|---|---|
| `accessories` | **16/16** | `COMPLETE` |
| `warehouses` | **11/11** | `COMPLETE` |
| `settings` | **8/8** | `COMPLETE` |
| `suppliers` | 8/9 | `IN_PROGRESS` (المتبقي مالي) |
| `clients` | 12/20 | `IN_PROGRESS` (الباقي مالي/واتساب) |
| `branches` | 24/31 | `IN_PROGRESS` (الباقي مزامنة) |
| `partners` | 3/17 | `NOT_STARTED` |
| `inventory` (يشمل devices وrepair-parts) | 35/45 | `IN_PROGRESS` |
| بقية الوحدات | 86/381 | `NOT_STARTED` |

---

## ٤. `BLOCKED` — بمبرّر مكتوب، لا مؤجَّل بصمت

| العملية | السبب | ما يلزم لفتحها |
|---|---|---|
| ~~`POST /settings` دفعة~~ | ~~كان محجوبًا بنقل `country.js`~~ | ✅ `4bbd0d3` |
| ١٣ عملية هوية | محجوبة بـ`Q2` أصلًا في تقرير الجاهزية | قرار `Q2` |
| `branch-sync/status` · `branch-sync/now` · `branches/join*` (٤) · `branches/set-device` (٧ عمليات) | كلها تمرّ على `main/branch-sync.js` الذي يكلّم الـhub عبر `db/sync-engine.js`. المحرّك موجود في الشجرة (`src/sync/`) لكنه **غير مُودَع بعد** (عمل متوازٍ). إيداع راوت يعتمد على ملف غير مُودَع يجعل `HEAD` لا يُبنى — وهو ما يخالف شرط §٩ (بناء ناجح عند نقطة الإيداع) | إيداع محرّك المزامنة أولًا، ثم `branch-sync` في دفعة واحدة |
| `GET debtors` · `POST debtors/remind` | تعتمدان `db/debt-reminder.js` (٣٨٨ سطرًا) + `main/whatsapp-service` (`getStatus`). تذكير المديونية يبني الكشف من نفس دالة `client-statement` (المنقولة) — فالأساس جاهز، والمتبقي هو طبقة واتساب | نقل `debt-reminder.js` + سطح حالة واتساب |
| ٧ عمليات مالية في `P2-B` | تحتاج تحقّق `B1` أولًا + تطابق رصيد الشريك قبل `partner-*-pay` | إثبات التطابق |
| `repairs/::POST` (٥ عمليات) | تشترك في Route/Method واحد بشروط `/parts/…` مختلفة — لا تُدمج في معالج واحد | دفعة مستقلة |

**استثناء واحد خرج من `Q2` بقرار صريح من المالك:** سيكل التسجيل
(`users/setup-admin` · `settings/first-setup` · `settings/check-setup`). `Q2`
يحجب **إدارة** الهوية (مصفوفة الأدوار، تعديل الصلاحيات، تعطيل حساب)، لا
**إنشاء أول مالك** — وبدونه لا يُقلع التطبيق أصلًا: كل مسار يرد 401. فالحجب
هنا لم يكن تأجيلًا لتحسين، بل تعطيلًا للنسخة كلها.

---

## ٥. `NOT_STARTED` — أول ٢٠ بترتيب التنفيذ

`POST inventory-add` · `POST inventory-bulk-add` · `POST assets-add` ·
`POST suppliers-payment` ·
`POST account-adjustment-add` · `POST account-adjustment-delete` ·
`POST clients-payment` · `POST clients-payout` · `POST loyalty-adjust` ·
`POST loyalty-redeem` · `POST partners-add` · `POST partner-transaction-add` ·
`POST stocktake` · `POST stocktake-save` · `GET analytics` ·
`GET drawer-wallets-balance` · `POST purchase-orders-save`.

(خمس عمليات أصناف + `devices/:id` + `devices/:id/scrap` +
`devices/average-prices` + `accessory-return` + `accessory-purchase-return` +
`repair-parts-purchase-return` + عائلة `warehouses` كاملة نُقلت في الدفعات
٧–١١ — أُزيلت من هنا. و`integrity-check` · `shortages/catalog-search` ·
`old-returns-status` نُقلت في `b35af84`.)

**ملاحظة قياس واحدة بصراحة:** `POST repair-parts/` يظهر «ناقصًا» في الأداة
لأنه صفّ **عائلة شروط** في التصنيف (يشمل `damage` و`adjust`)، وكلاهما منفَّذ
ومُختبَر. ليس فجوة حقيقية.

---

## ٦. الدفعة التالية (بترتيب ملزم)

1. ~~`renderer/js/country.js` + `applyCountryDefaults` ⇒ فتح `POST /settings`~~
   ✅ `4bbd0d3`.
2. ~~`branches` — `branch-transfers` (٧) · `branch-scope` (٢)~~ ✅ `7ea0176`.
   المتبقي منها: `branch-sync` (٢) · `branches/join*` (٤) · `set-device` (١)
   — كلها محجوبة بمحرّك المزامنة غير المُودَع (انظر §٤).
3. ~~`clients` — `client-statement`~~ ✅ `e9de9a7`.
4. ~~`suppliers`/`accessories` — أربع قراءات~~ ✅ `36cf15a`.
5. ~~`integrity-check` · `shortages/catalog-search` · `old-returns-status`~~
   ✅ `b35af84` (مع عيبين مُصلَحين في `views.shortages`).
6. ~~`POST archive-device` · `POST fix-old-returns`~~ ✅ `9a9055a`.
7. **التالي مباشرة (غير محجوب):** `POST inventory-add` ·
   `POST inventory-bulk-add` — يحتاجان ثلاثة نقلات صغيرة أولًا:
   `db/battery-cycles.js` (٣٦ سطرًا) · `machineFields` (`db/context.js:169`) ·
   `ownWarehouseId` المشتركة (`db.js:1623`). الثلاثة دوال نقية بلا حالة.
   ثم `POST assets-add` (يحتاج فحص رصيد محفظة قبل الكتابة).
8. ثم `partners` (١٤) بعد `B1`، ثم المالي، ثم المحجوب بـ`Q2` بعد قراره.

---

## ٧. كيف يُعاد إنتاج هذه الأرقام

```
# ⚠️ قرص D: ممتلئ (٠٫٥ م.ب حرة) — مجلد الاختبارات المؤقت على C:
ELOS_TEST_TMP=C:/Users/eslam/AppData/Local/Temp/elos-run node tools/run-tests.js
node tmp/gap.js                        # 198/538 مُسجَّل · 334 ناقص · 6 فعل خاطئ
node tmp/authz-coverage.js             # تغطية الصلاحيات
node tools/route-reconcile.js --write  # docs/route-reconciliation.md
node tools/reset-to-setup.js           # إرجاع النسخة إلى نقطة التسجيل
```

**ملاحظة تشغيل لازمة:** اختبارات Electron (`t72`–`t77`) و`lan-p3` تنشئ مجلدات
مؤقتة ~١٦ م.ب لكل واحد. على قرص ممتلئ تفشل بـ`ENOENT`/`fetch failed` بلا
علاقة بالكود — وقع ذلك فعلًا وأُعيد التحقق منه معزولًا (انظر §٩).

---

## ٩. عوائق بيئية (خارج الكود) — مُشخَّصة بالدليل

### أ) قرص `D:` ممتلئ — يوقف الاختبارات و`git` لا الكود

| القياس | القيمة |
|---|---|
| سعة `D:` | ١٢٨ ج.ب |
| المستخدم | ١٢٧٫٦ ج.ب |
| **الحرة** | **٠٫٥ م.ب** (`Get-PSDrive D` → `FreeMB = 0.5`) |

**ما حدث فعلًا:** `git restore` و`git commit` فشلا بـ
`fatal: sha1 file '…/.git/index.lock' write error. Out of diskspace`، وكتابة
ملف واحد (`src/backend/wallets.js`) انتهت بـ`OSError: No space left on device`
وتركته **صفر بايت**. استُعيد من `git cat-file -p HEAD:…` (١٦٧ سطرًا) وتحقّق
`node --check`. **لا فقد عمل.**

**ما نُظِّف من أثرنا وحده (لا ملف مستخدم):** مجلدات اختبار مؤقتة
(`tmp-focus/elos-*` ١٣٤١ مجلدًا · `tmp/elos-*` ٤٢٩ مجلدًا · `_testtmp*`) +
٥٤ ملف `.log` — نحو **١٫٣ ج.ب**. لكن الحرة بقيت ٠٫٥ م.ب، وهو ما يرجّح أن
المساحة تُستهلك بسرعة الفتح (لقطات ظلّ `System Volume Information` على `D:`
مرشّح قوي). **لم يُلمس أي ملف من ملفات المستخدم.**

**الحلّ المطبَّق للاختبار:** مجلد الاختبارات المؤقت على `C:` (فيه ٩٦ ج.ب حرة):
`ELOS_TEST_TMP=C:/Users/eslam/AppData/Local/Temp/elos-run`. بهذا تعمل المجموعة
كاملةً على قرص فيه مساحة.

**ما يلزم من المالك (اختياري لكنه مطلوب لراحة العمل):** تفريغ
`D://$RECYCLE.BIN`، أو مراجعة لقطات الظل على `D:`، أو نقل أرشيف كبير (مثل
صورة `kali-linux-…-virtualbox`) إلى `C:`.

### ب) أخطاء «عشوائية» سببها القرص لا الكود

ثلاثة إخفاقات ظهرت ثم اختفت وحدها عند إعادة التشغيل معزولة:

| الاختبار | العَرَض | الحقيقة |
|---|---|---|
| `P3.10` (LAN HTTP) | `fetch failed` بعد ٣٠٤ ث | ناجح **١١/١١ في ٢٧ ث** معزولًا |
| `t76` (إطار Electron) | `ENOENT … boot-pos.json` | ناجح معزولًا |
| `t74` | مسارات «بلا مستهلك» | كان نقص تصنيف حقيقيًا — صُحِّح (٧ إعلانات) |

السبب: اختبارات Electron والـLAN تنشئ مجلدات ~١٦ م.ب لكل حالة، وعلى قرص
ممتلئ تفشل في منتصف الكتابة. **لا تُقرأ هذه الأخطاء كنجاح ولا كفشل وظيفي** —
تُقرأ «لم تُشغَّل».

---

## ٨. إقرار صريح

لم يُعلَن أي مسار «جاهزًا» لأنه موجود في ملف. كل مسار في §١ له اختبار يندَه
عبر الموزِّع بجلسة حقيقية ويقرأ الأثر في القاعدة. وكل ما ليس كذلك مذكور في
§٤ و§٥ بحالته الحقيقية.

### ثلاثة أشياء تُقال بصراحة، لا تُخفى

1. **`tests/shell.test.js` في `c46fef1` يحمل تعديلين لمسارين.** تعليق المسار
   الموازي (٣٨٣ ← ٣٨٨) وتعديلي (٣٨٨ ← ٤١٣) في نفس المقتطف، ولا يُفصلان بلا
   محو توثيقهم. مُعلَن في نصّ الـ`commit`.
2. **`t72` و`t76` فشلا في تشغيل كامل واحد ثم نجحا.** في التشغيل الأول
   (٩:٠٠ دقيقة، ٤١٣ اختبارًا) فشل الاثنان في خطوة **تنقّل نقطة البيع** داخل
   حَمالة Electron، وكلٌّ منهما ينجح منفردًا، والتشغيل الكامل التالي
   (٣:٢٦ دقيقة، ٤٣٣ اختبارًا) مرّ بهما. الفشل تنازع موارد على جهاز مشغول،
   لا انحدار من هذه الدفعات — لكنه **فشل حقيقي في ذلك التشغيل**، لا «عيب
   بيئة» يُطوى.
3. **مقياسان لا مقياس واحد، ولا يُخلطان.**
   - `tmp/gap.js` (المصدر: `OPERATION-CLASSIFICATION.csv`): **146 → 160**.
     الفرق ١٤ هو بالضبط ١٤ مسارًا نُقلت في هذه الجولة (٣ + ١ + ١ + ٩)،
     والأداة تحلّ المسار بنفسها (`ROUTES` ← `ROUTES_METHOD` ← `DYNAMIC`) فلا
     تتأثر بإصلاح `isRegistered`.
   - `tools/route-reconcile.js` (المصدر: شجرة الريندرر — ٣٥٨ صفًّا):
     **111 → 117**. هذه الأداة تعدّ ما تناديه الشجرة فقط، فتتحرك لمسارات
     مناداة لا لكل مسار منفَّذ. وإصلاح `isRegistered` (فحص `ROUTES_METHOD`
     بعد `ROUTES`) يخصّها هي، لأنها تسأله «هل هذا المسار مسجَّل؟».

   ولا يُستدل بأحدهما على الآخر: الأول يقيس **التصنيف**، والثاني يقيس
   **ما تستدعيه الواجهة**.
