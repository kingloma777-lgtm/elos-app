# B2 — تتبّع العنصر إلى سلوكه (ELOS-PARITY-02)

**الوضع:** قراءة فقط. لم يُعدَّل أي ملف من التطبيقين.
**الأدوات:** `trace-calls.js` · `trace-elements.js` · `trace-original.js` · `classify.js` · `trace-forms.js` · `trace-reports.js`.
**المخرجات الآلية:** `calls.json` (٧٦٢ نقطة نداء) · `elements-trace.json` (١٬٤٣٣ زرًا) · `original-routes.json` (٥١٤ حارسًا في الأصل) · `route-status.json` (٥١٥ زوج مسار/فعل) · `B2-ELEMENT-STATUS.csv`.

---

## ١. القيد البنيوي الذي يحدّد شكل هذا التتبّع

شجرة `src/renderer` **مطابقة بايتًا** لأصلهم (٢٠٧ ملفًا، ٢٥٬٦٨١٬٠٢٠ بايت — تحقّقت في الجولة السابقة وفي هذه). معنى ذلك أن السلسلة الأولى:

```
عنصر → معالج الحدث → نداء الشبكة
```

**متطابقة في النظامين بالبناء**، لا بالصدفة. لا يمكن أن يختلف زر عن زر بين النظامين، لأن الملف الذي يرسمه ويربطه هو نفس الملف.

فالسؤال ليس «هل العنصر موجود؟» — هو موجود قطعًا. السؤال: **إلى أين يصل؟** والسلسلة الحقيقية التي تنكسر:

```
مسار → دالة خلفية → جدول قاعدة البيانات → الشكل المُعاد → تحديث الواجهة
```

هذا التقرير يقيس الطرف الثاني بدقة، ويستخدم الطرف الأول (المتطابق) لتحديد **أي عنصر يتأثر**.

> **نتيجة منهجية مهمة:** أي جدول «عناصر معطّلة» لا يقيس الواجهة، بل يقيس **سطح المسارات الخلفي**. الواجهة كاملة؛ الخلفية ناقصة. الخلط بينهما كان سيجعل التقرير يطلب إعادة بناء شاشات موجودة أصلًا.

---

## ٢. العدّ الكلي — بمقامات معلنة

### ٢-أ. على مستوى المسارات (المقام: ٥١٥ زوج «مسار + فعل» تناديه الواجهة فعلًا)

| الحالة | العدد | النسبة | الدليل |
|---|---|---|---|
| `PRESENT_AND_WORKING` | **١٧٨** | ٣٤٫٦٪ | `CODE_CONFIRMED` — مسجَّل بالفعل الصحيح |
| `ROUTE_MISSING` | **٢٦٨** | ٥٢٫٠٪ | `CODE_CONFIRMED` — الأصل يخدمه، الجديد لا يسجّله |
| `WRONG_HTTP_METHOD` | **٣٦** | ٧٫٠٪ | `CODE_CONFIRMED` |
| `DATABASE_WRITE_MISSING` | **٧** | ١٫٤٪ | `CODE_CONFIRMED` |
| `BACKEND_OPERATION_MISSING` | **٥** | ١٫٠٪ | `CODE_CONFIRMED` — معالج محجوب يعيد 503 |
| `PARTIAL` | **٤** | ٠٫٨٪ | `INFERRED` |
| `NOT_APPLICABLE` | **١٧** | ٣٫٣٪ | نداء شبكة خارجي أو مسار غير موجود في الأصل أيضًا |

**المقام ٥١٥** = المسارات المتمايزة (مسار+فعل) التي تناديها ٧٦٢ نقطة نداء بعد حذف تكرار الملف الواحد. ليس ٤٥٦ (عدد مسارات الأصل) ولا ١٠٦ (عدد مسارات الجديد): أي نسبة بمقام آخر تقيس شيئًا آخر.

### ٢-ب. على مستوى الأزرار (المقام: ١٬٤٣٣ زرًا — كل `<button>` في ٤٩ شاشة)

| الحالة | العدد | النسبة |
|---|---|---|
| `PRESENT_AND_WORKING` | **١٬٠٣٤** | ٧٢٫٢٪ |
| `PRESENT_BUT_UNCONNECTED` | **١٨٥** | ١٢٫٩٪ |
| `ROUTE_MISSING` | **١٧٠** | ١١٫٩٪ |
| `HANDLER_MISSING` | **٢٠** | ١٫٤٪ |
| `WRONG_HTTP_METHOD` | **١٩** | ١٫٣٪ |
| `PARTIAL` | **٤** | ٠٫٣٪ |
| `DATABASE_WRITE_MISSING` | **١** | ٠٫٠٧٪ |

> **لماذا لا تساوي نسبة الأزرار نسبة المسارات؟** لأن زرًّا واحدًا قد يصل إلى مسار، ومسارًا واحدًا يخدم عشرين زرًا (مثل `renderSalesTable`). القسمة بين المقامَين بلا معنى، ولم تُجرَ.

### ٢-ج. سطح الكتابة — الرقم الأكثر دلالة

| المقياس | القيمة |
|---|---|
| جداول في المخطّط (`elos-schema.sql`) | **١١٣** |
| جداول يكتبها الأصل (INSERT/UPDATE/DELETE) | **٨٩** — منها ١٠ للمزامنة/واتساب/البنية (`sync_*`, `whatsapp_*`, `sqlite_sequence`) |
| جداول يكتبها النظام الجديد | **١٨** |
| منها جداول مصادقة/ترخيص خاصة بالجديد (`auth_*`, `licence_*`) | **٦** |
| **جداول أعمال يكتبها الجديد** | **١٢** |

الجداول الاثنا عشر: `accessories` · `accessory_movements` · `cash_ledger` · `clients` · `devices` · `invoice_counters` · `payment_wallets` · `safe_transactions` · `sales` · `shift_closings` · `supplier_transactions` · `audit_log`.

**ما لا يُكتب إطلاقًا:** `purchases` · `purchase_returns` · `repairs` · `repair_tickets` · `repair_parts` · `repair_parts_movements` · `suppliers` · `employees` · `employee_*` · `expenses` · `settings` · `warehouses` · `stocktakes` · `installments` · `partners` · `branches` · `users`.

هذا هو التفسير الجذري لكل `ROUTE_MISSING` في هذا التقرير: **لا توجد طبقة كتابة لهذه العائلات**، فلم يُسجَّل لها مسار.

---

## ٣. معاني الحالات — كما يطلبها البريف

| حالة البريف | كيف قيست هنا | مثال |
|---|---|---|
| `PRESENT_AND_WORKING` | المسار مسجَّل بالفعل الصحيح، وسلسلة المعالج تصل إليه | زر «تحديث» في المخزون → `GET inventory` |
| `PRESENT_BUT_UNCONNECTED` | الزر موجود، ولا `onclick` ولا مستمع على معرّفه ولا صنفه ولا مساعد محلي | ١٨٥ زرًا — أغلبها أزرار إغلاق داخل نوافذ تُغلق برمجيًا |
| `HANDLER_MISSING` | `onclick` يسمّي دالة غير معرَّفة في حزمة الشاشة | ٢٠ زرًا |
| `ROUTE_MISSING` | المسار غير مسجَّل → `501 NOT_IMPLEMENTED` | «إضافة موظف» → `POST employee-add` |
| `WRONG_HTTP_METHOD` | المسار مسجَّل بفعل آخر | «حفظ الإعدادات» → `POST settings` والمسجَّل `GET` |
| `BACKEND_OPERATION_MISSING` | المعالج موجود لكنه محجوب (`blocked`) يعيد 503 | `wa-status` · `license/addons` · `update-status` |
| `DATABASE_WRITE_MISSING` | المعالج يعمل لكنه لا يكتب الجدول الذي يكتبه الأصل | عائلة `users` — الجديد يكتب `auth_users` |
| `VALIDATION_DIFFERENT` | **لم تُقَس** — تحتاج بيانات مرجعية وتشغيلًا | — |
| `RESULT_HANDLING_BROKEN` | الواجهة تتجاهل رمز الردّ وتعلن النجاح | `first-setup` — انظر §٥-٣ |
| `PRESENT_BUT_READ_ONLY` | مسجَّل `GET` فقط حيث الأصل يكتب | ٩ عائلات: `settings` · `repairs` · `repair-parts` · `accessories` · `accessory-movements` · `payment-wallets` · `warehouses` · `users` · `purchase-invoices` |
| `PARTIAL` | بعض جداول العملية تُكتب وبعضها لا | `return-invoice` |
| `UNVERIFIED` | يحتاج تشغيلًا بكتابة | كل التحقق المالي |

---

## ٤. التوزيع لكل شاشة — ٤٩ شاشة

| الشاشة | أزرار | يعمل | غير موصول | مسار مفقود | فعل خاطئ | كتابة مفقودة | معالج مفقود | أخرى |
|---|---|---|---|---|---|---|---|---|
| `pos.html` | 157 | 142 | 1 | 9 | 0 | 0 | 2 | 3 |
| `repairs.html` | 121 | 93 | 19 | 3 | 0 | 0 | 6 | 0 |
| `reports.html` | 99 | 95 | 1 | 3 | 0 | 0 | 0 | 0 |
| `safe.html` | 84 | 61 | 6 | 17 | 0 | 0 | 0 | 0 |
| `clients.html` | 75 | 61 | 5 | 9 | 0 | 0 | 0 | 0 |
| `inventory.html` | 59 | 46 | 3 | 10 | 0 | 0 | 0 | 0 |
| `settings.html` | 57 | 39 | 5 | 6 | 4 | 0 | 3 | 0 |
| `warehouse-accessories.html` | 55 | 10 | 27 | 3 | 15 | 0 | 0 | 0 |
| `transfers.html` | 54 | 35 | 6 | 13 | 0 | 0 | 0 | 0 |
| `employees.html` | 50 | 29 | 8 | 13 | 0 | 0 | 0 | 0 |
| `installments.html` | 47 | 19 | 8 | 20 | 0 | 0 | 0 | 0 |
| `repair-parts.html` | 42 | 24 | 2 | 16 | 0 | 0 | 0 | 0 |
| `suppliers.html` | 36 | 30 | 3 | 3 | 0 | 0 | 0 | 0 |
| `warehouses.html` | 34 | 30 | 4 | 0 | 0 | 0 | 0 | 0 |
| `pages/partners.html` | 31 | 21 | 2 | 8 | 0 | 0 | 0 | 0 |
| `item-purchases.html` | 30 | 25 | 3 | 2 | 0 | 0 | 0 | 0 |
| `license.html` | 28 | 28 | 0 | 0 | 0 | 0 | 0 | 0 |
| `stocktake.html` | 24 | 15 | 9 | 0 | 0 | 0 | 0 | 0 |
| `pages/branches.html` | 23 | 17 | 5 | 1 | 0 | 0 | 0 | 0 |
| `pages/home.html` | 22 | 11 | 7 | 2 | 0 | 0 | 2 | 0 |
| `pages/shortages.html` | 22 | 21 | 1 | 0 | 0 | 0 | 0 | 0 |
| `login.html` | 20 | 18 | 2 | 0 | 0 | 0 | 0 | 0 |
| `app.html` | 19 | 15 | 0 | 1 | 0 | 0 | 3 | 0 |
| `help.html` | 18 | 0 | 18 | 0 | 0 | 0 | 0 | 0 |
| `users.html` | 18 | 13 | 1 | 2 | 0 | 1 | 0 | 1 |
| `expenses.html` | 16 | 7 | 0 | 9 | 0 | 0 | 0 | 0 |
| `pages/reminders.html` | 16 | 10 | 1 | 5 | 0 | 0 | 0 | 0 |
| `purchases.html` | 15 | 12 | 0 | 2 | 0 | 0 | 1 | 0 |
| `warehouse-assets.html` | 14 | 1 | 12 | 0 | 0 | 0 | 1 | 0 |
| `accessory-sales.html` | 13 | 9 | 4 | 0 | 0 | 0 | 0 | 0 |
| `pages/branch-transfers.html` | 13 | 9 | 4 | 0 | 0 | 0 | 0 | 0 |
| `pages/marketing.html` | 12 | 7 | 0 | 5 | 0 | 0 | 0 | 0 |
| `repair-parts-sales.html` | 12 | 8 | 4 | 0 | 0 | 0 | 0 | 0 |
| `sales.html` | 12 | 8 | 4 | 0 | 0 | 0 | 0 | 0 |
| `pages/debts.html` | 10 | 9 | 0 | 0 | 0 | 0 | 1 | 0 |
| `sales-general.html` | 10 | 8 | 2 | 0 | 0 | 0 | 0 | 0 |
| `purchases-general.html` | 9 | 9 | 0 | 0 | 0 | 0 | 0 | 0 |
| `pages/blacklist.html` | 8 | 6 | 1 | 1 | 0 | 0 | 0 | 0 |
| `blacklist.html` | 7 | 4 | 1 | 2 | 0 | 0 | 0 | 0 |
| `first-setup.html` | 7 | 4 | 0 | 2 | 0 | 0 | 1 | 0 |
| `damaged-items.html` | 6 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |
| `general-accounts.html` | 6 | 2 | 4 | 0 | 0 | 0 | 0 | 0 |
| `pricing-margin-report.html` | 6 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |
| `network-setup.html` | 5 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| `archive.html` | 4 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| `transfer.html` | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| `scanner-settings.html` | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| `already-running.html` | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| `pages/accessories.html` | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |

**قراءة الجدول:**

- `warehouse-accessories.html`: ١٠ يعمل من ٥٥ — لأن كل عمليات الإكسسوار (`POST/PUT/DELETE accessories`) تصطدم بمسار مسجَّل `GET` فقط. أسوأ شاشة في النظام.
- `installments.html`: ٢٠ مسارًا مفقودًا من ٤٧ — عائلة الأقساط غائبة كليًا.
- `help.html` و`already-running.html`: «غير موصول» هنا **ليست عيبًا** — أزرار إغلاق/تنقّل تُدار من الشل.
- `license.html`: ٢٨/٢٨ يعمل — لأن مسارات الترخيص مسجَّلة كاملة.

---

## ٥. آثار كاملة — أربع سلاسل من العنصر إلى قاعدة البيانات

### ٥-١. زر «حفظ» في الإعدادات → لا شيء

| الخطوة | الموضع | الحالة |
|---|---|---|
| الزر | `settings.html` — `#saveSettings` (onclick) | موجود |
| المعالج | `settings.js:686` `saveAllSettings()` | موجود |
| جمع الحقول | ٦٨ حقلًا مباشرًا + ٨ عبر دوال (`clampLoyaltyInput`, `readAutoPricing`) | يعمل |
| الكتابة المحلية | `settings.js:815` `localStorage.setItem('appSettings', …)` | ينجح |
| نداء الخادم | `settings.js:836` `fetch('elos-db://settings', {method:'POST'})` | **يفشل** |
| المسار في الجديد | `settings` مسجَّل `GET` فقط (`elos-db.js:491`) | `WRONG_HTTP_METHOD` |
| الردّ | `501 {code:'NOT_IMPLEMENTED'}` (`elos-db.js:1243`) | — |
| معالجة الفشل | `settings.js:841` `console.warn(...)` ثم **يكمل** | `RESULT_HANDLING_BROKEN` |
| الجدول | `settings` — لا كتابة في الجديد | `DATABASE_WRITE_MISSING` |

**الأثر المركّب:** ليس مجرد «لا يُحفظ». عند إعادة تحميل الشاشة، `loadSettings` (`settings.js:919`) يقرأ `GET settings` → `{}` (الجدول فارغ) → ثم **يكتب `{}` فوق `localStorage`** (`settings.js:931`) → يفقد ما حفظه محليًا → كل الحقول تعود لافتراضي HTML. أي: **الإعدادات تُفقد عند كل تحديث للصفحة، لا عند إعادة تشغيل البرنامج فقط**. `CODE_CONFIRMED`، ويحتاج تأكيدًا تشغيليًا (انظر `J-UNVERIFIED`).

### ٥-٢. «إضافة موظف» → خطأ ظاهر

| الخطوة | الموضع |
|---|---|
| النموذج | `employees.html` — `#employeeForm` `onsubmit="handleEmployeeSubmit(event)"` (٣٤ حقلًا، ٤ مطلوبة) |
| المعالج | `employees.js:1021` |
| المسار | `employees.js:1074` — `id ? employee-update/${id} : employee-add` (POST) |
| الجديد | `employee-add` و`employee-update/` **غير مسجَّلين** |
| الردّ | 501 |
| المعالجة | `employees.js:1080` `if (!res.ok) throw` → `showToast('حدث خطأ أثناء الحفظ','error')` |

**فرق جوهري عن الإعدادات:** هنا الفشل **صريح** للمستخدم. لا يُوهم بالنجاح. هذا يخفف الخطر لكنه لا يحقق التكافؤ.

### ٥-٣. الإعداد الأولي → نجاح كاذب

| الخطوة | الموضع |
|---|---|
| الزر | `first-setup.html` — زر «ابدأ» |
| المعالج | `js/first-setup-screen.js:280` |
| نداء ١ | `users/setup-admin` (POST) — **مسجَّل**، وينجح |
| نداء ٢ | `settings/first-setup` (POST) — **غير مسجَّل** → 501 |
| فحص الردّ | **لا يوجد** — النداءان `await` بلا فحص `res.ok` |
| النتيجة | `console.log('✅ … saved successfully')` + `showToast('✅ تم حفظ الإعدادات بنجاح')` |
| الأثر | الأدمن يُنشأ، الإعدادات لا تُحفظ، وعلامة `setupCompleted` لا تُرفع أبدًا |

هذا أخطر بند في التقرير: **رسالة نجاح كاذبة**، وشاشة إعداد تُعرض كأنها اكتملت. `CODE_CONFIRMED`.

### ٥-٤. «إيداع» في الخزينة → خطأ ظاهر

| الخطوة | الموضع |
|---|---|
| النافذة | `safe.html` — `#depositModal` |
| الفتح | `safe.js:1666` `openDepositModal()` |
| التحقق | `safe.js:1792` `confirmDeposit()` — نوع، مبلغ، عميل |
| المسار | `safe.js:1869` `POST safe-transaction-add` |
| الجديد | غير مسجَّل → 501 |
| المعالجة | `throw` → `showToast(...,'error')` |

المسار البديل `clients-payment` (تحصيل دين) مفقود أيضًا (`safe.js:1836`). أي **كل إيداع في الخزينة معطّل**، بنوعيه.

---

## ٦. حالات «غير موصول» — ١٨٥ زرًا، ما هي فعلًا

ليست كلها عيوبًا. التصنيف بعد الفحص:

| الصنف | العدد التقريبي | لماذا غير موصولة | هل عيب؟ |
|---|---|---|---|
| أزرار إغلاق/إلغاء داخل نوافذ تُدار برمجيًا | ~٩٠ | تُغلق عبر `classList.remove('show')` من معالج النافذة لا من الزر | لا |
| أزرار في شاشات مساعدة (`help.html` ١٨، `already-running.html` ١) | ١٩ | تُدار من الشل أو لا تفعل شيئًا | لا |
| أزرار `type="submit"` بلا `id` تُرسل نموذجًا بـ`onsubmit` | ~٤٠ | الربط عبر النموذج لا الزر | لا |
| أزرار فعلية بلا ربط | ~٣٦ | تحتاج فحصًا فرديًا | **نعم — تحتاج تأكيدًا** |

**لم أستطع الفصل الحاسم بين الصنفين الأخيرين آليًا**؛ لهذا الحالة `PRESENT_BUT_UNCONNECTED` بدليل `INFERRED` في الـCSV، لا `CODE_CONFIRMED`. الفصل يحتاج تشغيلًا أو فحصًا يدويًا لكل زر — ٣٦ حالة، قابلة للتنفيذ.

### عيّنة مؤكَّدة من الميت الحقيقي

`pos.js:4605` — `const btnCheckout = document.getElementById('btnCheckout')` مع تعليق في السطر ٤٦٠٣ يقول حرفيًا إن الزر غير موجود في `pos.html` وأن الفعلي `btnOpenCart`. أي **مرجع ميت موثَّق في الكود نفسه**. هذا مثال على أن بعض «الميت» ميت في الأصل أيضًا — ولا يُحسب عيبًا في التكافؤ.

---

## ٧. ما لم يُقس — بصراحة

| البند | لماذا | ما يلزم |
|---|---|---|
| `VALIDATION_DIFFERENT` | يحتاج إرسال قيم حدّية ومقارنة الردّ | تشغيل بكتابة على قاعدة معزولة |
| `RESULT_HANDLING_BROKEN` لكل نموذج | ٤٢ نموذجًا؛ فُحص ٤ منها بعمق | فحص يدوي للباقي |
| حفظ القيم بعد إعادة التشغيل | يحتاج دورة تشغيل كاملة | تشغيل معزول |
| الحالات التفاعلية (hover/focus/disabled) | ليست سلوك بيانات | لقطات — خارج نطاق هذه الجولة |
| الأزرار الـ٣٦ المشكوك فيها | تحتاج فحصًا فرديًا | ٣٦ فحصًا يدويًا |

---

## ٨. تصحيح لتقرير سابق

`G-DB-BUSINESS-LOGIC-GAP.md` ذكر أن `db/statement.js` «لم يُنقل» وأن ٨ حقول تُعرض صفرًا. **هذا غير دقيق:**

- `db/statement.js` **غير موجود في شجرة الأصل أصلًا** (`ls D:/elos-full/db/` لا يحويه).
- الحساب الحقيقي في `db.js:2196` (`computeProfitStatement`) و`db/stats.js`.
- وقد نُقل الاثنان إلى `src/main/statement.js` (٣٦٢ سطرًا)، ويُعيد **كل** مفاتيح الأصل: `period`, `categories` (٧ فئات), `sales_revenue`, `sales_count`, `total_revenue`, `total_cogs`, `gross_profit`, `operating_expenses`, `damaged` (٨ حقول), `net_profit`, `margin`, `owner_withdrawals`, `capital_expenses` — وزيادة `gross_margin`.

فالبند يُرفع من «ناقص» إلى `PRESENT_AND_WORKING` على مستوى الشكل، ويبقى `UNVERIFIED` على مستوى **صحة الأرقام** (تحتاج بيانات مرجعية).
