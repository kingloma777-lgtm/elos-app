# B2 — النماذج وحفظ البيانات (ELOS-PARITY-02)

**الوضع:** قراءة فقط. **الأداة:** `trace-forms.js` + فحص يدوي لـ ١٥ معالجًا.
**السؤال المطلوب:** لكل نموذج — الحقول، المطلوب، التحقق، الافتراضي، المعالج، العملية الخلفية، الكتابة، النجاح/الفشل، وهل تبقى القيمة بعد إعادة التحميل وإعادة التشغيل.

---

## ١. السطح

| المقياس | العدد |
|---|---|
| عناصر `<form>` | **٤٢** |
| شاشات فيها نماذج | **١٧** |
| نماذج لها `onsubmit` صريح | ٣٠ |
| نماذج بلا `onsubmit`/`action` (تُرسل بزر `onclick`) | **١٢** |
| نماذج لها `action=` (إرسال تقليدي) | **٠** — كلها JS |
| حقول إجمالًا داخل النماذج | ٣١٢ |
| حقول `required` | ٤١ |

**لا يوجد نموذج واحد يُرسل إرسالًا تقليديًا** (`action=`). كل الحفظ عبر `fetch('elos-db://…')`. لذلك «فشل الحفظ» لا يظهر كصفحة خطأ، بل كـ`!res.ok` في JS — وإن لم يُفحص، يظهر كنجاح.

---

## ٢. جدول النماذج الرئيسية — من الحقل إلى الجدول

| النموذج | الشاشة | حقول | المعالج | المسار (فعل) | الجدول في الأصل | حالة المسار في الجديد | فحص الردّ |
|---|---|---|---|---|---|---|---|
| `#employeeForm` | employees | 34 | `employees.js:1021` | `employee-add` / `employee-update/:id` (POST) | `employees` | **ROUTE_MISSING** | ✅ `throw` + toast |
| `#salaryForm` | employees | 17 | `employees.js:2373` | `employee-salary-add`, `employee-salary-pay/:id` (POST) | `employee_salaries` | **ROUTE_MISSING** | ✅ |
| `#advanceForm` | employees | 7 | `employees.js:2754` | `employee-advance-add` (POST) | `employee_advances` | **ROUTE_MISSING** | ✅ |
| `#paymentForm` | suppliers | 9 | `suppliers.js:1638` | `suppliers-payment` (POST) | `supplier_transactions`, `suppliers` | **ROUTE_MISSING** | ❌ لا فحص |
| `#quickPurchaseForm` | item-purchases | 22 | `item-purchases.js:1379` | `purchase-add` / `pos-purchase` (POST) | `purchases`, `devices`, `safe_transactions` | **ROUTE_MISSING** | ❌ |
| `#invoiceForm` | item-purchases | 15 | `item-purchases.js:2011` | `purchase-invoices/:id` (PUT), `invoice-number/purchase` | `purchase_invoices`, `purchase_invoice_items` | **ROUTE_MISSING** | ❌ |
| `#addWarehouseForm` | warehouses | 8 | `warehouses.html:1264` | `warehouses` (POST) عبر `dbFetch` | `warehouses` | **WRONG_HTTP_METHOD** (المسجَّل GET) | ✅ |
| `#editWarehouseForm` | warehouses | 6 | `warehouses.html:1427` | `warehouses/:id` (PUT/DELETE) | `warehouses` | **ROUTE_MISSING** | ✅ |
| `#transferForm` | warehouses | 5 | `warehouses.html:2593` | `warehouse-transfers` (POST) | `warehouse_transfers` | **ROUTE_MISSING** | ✅ |
| `#partnerForm` | pages/partners | 20 | `partners.html:1351` | `partners-add` / `partners-update` (POST) | `partners` | **ROUTE_MISSING** | ✅ |
| `#blacklistForm` | blacklist | 8 | `blacklist.html:624` | `blacklist` (POST) / `blacklist/:id` (DELETE) | `device_blacklist` | **ROUTE_MISSING** | ✅ |
| `#walletForm` (safe) | safe | 7 | `safe.js:4066` | `payment-wallets` (POST) / `payment-wallets/:id` (PUT) | `payment_wallets` | **WRONG_HTTP_METHOD** | ✅ |
| `#bankAccountForm` (safe) | safe | 7 | `safe.js:4158` | `bank-accounts` (POST) / `bank-accounts/:id` (PUT) | `bank_accounts` | **ROUTE_MISSING** | ✅ |
| `#walletForm` (settings) | settings | 10 | `settings.js:2303` | `payment-wallets`, `invoice-counters/:type` | `payment_wallets` | **WRONG_HTTP_METHOD** | ✅ |
| `#clientForm` | clients | 9 | (بلا onsubmit — زر) | `clients-add` (POST) | `clients` | ✅ **مسجَّل** | ✅ |
| إعدادات الشركة | settings | 131 حقلًا | `settings.js:686` | `settings` (POST) | `settings` | **WRONG_HTTP_METHOD** | ❌ **يتجاهل الفشل** |
| الإعداد الأولي | first-setup | — | `first-setup-screen.js:280` | `users/setup-admin`, `settings/first-setup` | `users`, `settings` | الأول ✅ / الثاني **MISSING** | ❌ **لا فحص إطلاقًا** |

**النتيجة الصريحة:** من ١٧ نموذجًا رئيسيًا، **نموذج واحد فقط** (`#clientForm`) يصل إلى مسار مسجَّل بفعل صحيح. الباقي إمّا مسار مفقود، أو فعل خاطئ.

---

## ٣. الإعدادات — ١٣١ حقلًا، أين تذهب

### ٣-أ. العدّ الدقيق

| المقياس | العدد |
|---|---|
| حقول بمعرّف في `settings.html` | **١٣١** |
| حقول يجمعها `saveAllSettings` مباشرة | **٦٨** |
| حقول يجمعها عبر دوال مساعدة (`clampLoyaltyInput`, `readAutoPricing`, `readExtraContacts`) | **٨** |
| **إجمالي ما يُحفظ** | **٧٦** |
| حقول لا يجمعها هذا المعالج (تُحفظ من وحدات أخرى أو للعرض فقط) | **٥٥** |

الـ٥٥ موزّعة: `wa*` (١٣ حقلًا — وحدة واتساب)، `transferRate_*` (٧ — وحدة التحويلات)، `loyalty*` (يُجمع ٦ منها عبر `clampLoyaltyInput`)، `autoPricing*` (٥ عبر `readAutoPricing`)، `industry`/`settingsSearch`/`companyLogoFile`/`fontScaleSlider` (عرض/ملف)، `newLicenseKey`/`link-code-input` (شاشة الترخيص)، `personal-*` (بريد المحل).

### ٣-ب. المسار الكامل — وثلاثة أعطال متتالية

```
١٣١ حقلًا → ٧٦ يُجمع → localStorage (ينجح) → POST /settings (٥٠١) → console.warn → يكمل
                                                              ↓
                              إعادة تحميل → GET /settings = {} → localStorage يُكتب فوقه {}
                                                              ↓
                                            كل الحقول تعود لافتراضي HTML
```

| # | العطل | الموضع | الأثر |
|---|---|---|---|
| ١ | المسار `POST settings` غير مسجَّل | `elos-db.js:491` (`GET` فقط) | ٥٠١ |
| ٢ | الفشل يُكتب في الكونسول فقط | `settings.js:841` | المستخدم يرى «تم الحفظ» |
| ٣ | `loadSettings` يكتب `{}` فوق `localStorage` | `settings.js:931` | **فقدان ما حُفظ محليًا** |

العطل الثالث هو الأخطر، وهو **في كودهم لا كودنا** — لكنه لا يُستثار إلا لأن ردّنا `{}` بدل خريطة كاملة. في الأصل، `GET /settings` يُعيد الخريطة كاملة، فلا يقع.

**الحالة:** `RESULT_HANDLING_BROKEN` + `WRONG_HTTP_METHOD` + `DATABASE_WRITE_MISSING` في بند واحد.
**الدليل:** `CODE_CONFIRMED`. **التحقق التشغيلي:** يحتاج تشغيلًا: احفظ إعدادًا، أعد تحميل الشاشة، اقرأ `localStorage.appSettings`. متوقَّع: `{}`.

---

## ٤. هل تبقى القيم بعد إعادة التحميل / إعادة التشغيل؟

| النموذج | بعد إعادة تحميل الشاشة | بعد إعادة تشغيل البرنامج | لماذا |
|---|---|---|---|
| الإعدادات (٧٦ حقلًا) | **لا** | **لا** | العطل ٣ أعلاه يمحو localStorage |
| العملاء (`clients-add`) | **نعم** | **نعم** | يُكتب في جدول `clients` فعلًا (`backend/clients.js`) |
| الموظفون | لا | لا | المسار مفقود |
| الموردون | لا | لا | المسار مفقود |
| المخازن | لا | لا | فعل خاطئ |
| المحافظ/البنوك | لا | لا | مسار مفقود |
| الشراكات | لا | لا | مسار مفقود |
| البلاك ليست | لا | لا | مسار مفقود |
| المشتريات | لا | لا | مسار مفقود |
| الإعداد الأولي | لا | لا | `first-setup` مفقود |

**نموذج واحد من ١٠ يحفظ فعلًا.** هذا هو الجواب المباشر على سؤال البريف في §5.9.

> **ملاحظة على `clients-add`:** الحفظ ينجح لأن `backend/clients.js` يكتب `clients`. لكن **التعديل والحذف** (`clients-update`, `clients-delete`) غير مسجَّلين — أي العميل يُضاف ولا يُعدَّل ولا يُحذف. نصف دورة حياة.

---

## ٥. التحقق (Validation) — أين يقع

| الطبقة | موجودة؟ | الدليل |
|---|---|---|
| HTML (`required`, `min`, `max`, `type`) | نعم — ٤١ حقلًا `required` | `trace-forms.js` |
| JS في المعالج (قبل الإرسال) | نعم — في `confirmDeposit` (`safe.js:1797-1815`)، `handleEmployeeSubmit` | فحص يدوي |
| خلفي (في الشريحة) | **غير قابل للقياس هنا** | المسارات مفقودة أصلًا، فلا تحقق خلفي ليُقارن |

`VALIDATION_DIFFERENT` **لم تُقيَّم** لأي نموذج: لا معنى لمقارنة تحقق خلفي لمسار غير موجود. تُقيَّم بعد التسجيل.

---

## ٦. الحماية من الإرسال المزدوج

| النموذج | تعطيل الزر أثناء الإرسال | الدليل |
|---|---|---|
| `#employeeForm` | **لا** | `handleEmployeeSubmit` لا يمسّ `disabled` |
| `#walletForm` (safe) | **لا** | `saveWalletFromSafe` |
| `#partnerForm` | **لا** | `handleSubmit` |
| زر «مزامنة الآن» في `pages/branches.html` | **نعم** | `btn.disabled = true` … `finally { btn.disabled = false }` |

**نمط واحد فقط في الشاشات المفحوصة يحمي من التكرار** (`branches.html`). الباقي يعتمد على سرعة الشبكة. مع مسار ٥٠١ الفشل سريع فلا يتضاعف؛ لكن بعد تسجيل المسارات سيصبح هذا عيبًا حقيقيًا (نقرتان = سجلّان).

---

## ٧. ما يلزم لتحويل هذا الملف إلى قياس كامل

1. تسجيل المسارات الناقصة (انظر `B2-CRITICAL-BREAKPOINTS.md`).
2. تشغيل معزول بكتابة: لكل نموذج — أرسل، أعد تحميل الشاشة، أعد تشغيل التطبيق، اقرأ الجدول.
3. مقارنة التحقق: أرسل قيمة حدّية لكل حقل `required` وقارن نص الخطأ بنص الأصل.
