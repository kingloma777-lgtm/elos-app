# D — مصفوفة التكافؤ الكاملة

ملفان:
- **هذا الملف** — مستوى الوظائف، بمعرّفات ثابتة قابلة للتتبّع في التنفيذ.
- **`D-MATRIX-SCREENS.md`** — مستوى الشاشات، مُولَّد آليًا لـ٤١ شاشة.

**قاعدة الحكم:** لا `EXACT_MATCH` بمجرّد وجود مسار. يشترط: الشاشة تُفتح · عناصرها كاملة · العملية تُنفَّذ · النتيجة صحيحة · الأثر في القاعدة صحيح · حالات الخطأ · التطابق البصري. ما لم يُختبر سلوكيًا لا يتجاوز `PARTIAL`.

**رموز الدليل:** `VERIFIED` جُرِّب · `CODE_CONFIRMED` من الشيفرة · `VISUALLY_CONFIRMED` من لقطة · `INFERRED` استنتاج · `UNVERIFIED` لم يُتحقق.

---

## ١. الرئيسية ولوحة المؤشرات

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-HOME-01` | لوحة الرئيسية | `pages/home.html` | نفسها | **VISUAL_MATCH** | بطاقات تُعرض؛ `statement`/`trends` = `null` | VISUALLY_CONFIRMED |
| `F-HOME-02` | مؤشرات الفترة (اليوم/أسبوع/شهر) | `dashboard-kpis` | مسجَّل | PARTIAL | ٨ حقول `null` لأن `db/statement.js` لم يُنقل | CODE_CONFIRMED |
| `F-HOME-03` | المدبونات / النواقص | `shortages` · `clients` | مسجَّل | PARTIAL | يُقرأ ولا يُدار | CODE_CONFIRMED |
| `F-HOME-04` | مؤشرات الصيانة | `repairs/kpis` | مسجَّل | PARTIAL | واردة/جاهزة/متأخرة | CODE_CONFIRMED |
| `F-HOME-05` | أفضل ٥ عملاء | `clients/top` | مسجَّل | PARTIAL | بلا اختبار سلوكي | CODE_CONFIRMED |
| `F-HOME-06` | تنبيهات | `dashboard-alerts` | مسجَّل | PARTIAL | — | CODE_CONFIRMED |

## ٢. نقطة البيع

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-POS-01` | شاشة POS كاملة | ٦١ مسارًا | ٣٦ موصولة | **PARTIAL** | ٢٥ مسارًا ناقصًا | VISUALLY_CONFIRMED |
| `F-POS-02` | بيع جهاز نقدي | `sell` | `sell` | **PARTIAL** | ينفّذ؛ لا اختبار تكافؤ مالي | CODE_CONFIRMED |
| `F-POS-03` | بيع آجل | `sell` + `paid<price` | — | **MISSING** | `E_DEVICE_CREDIT_NOT_SUPPORTED` | CODE_CONFIRMED |
| `F-POS-04` | خصم بسقف صلاحية | `discount-guard.js` | — | MISSING | لا حارس خصم | CODE_CONFIRMED |
| `F-POS-05` | طرق دفع متعددة | ٩ طرق | نقدًا فقط | **DIFFERENT_BEHAVIOR** | `walletTypeFor` يرفض غير النقد | CODE_CONFIRMED |
| `F-POS-06` | تعليق/استئناف فاتورة | `held-invoices` | مسجَّل GET | PARTIAL | يُقرأ ولا يُعلَّق | CODE_CONFIRMED |
| `F-POS-07` | شراء جهاز من عميل | `buy-device-from-customer` | — | MISSING | — | CODE_CONFIRMED |
| `F-POS-08` | فحص IMEI | `check-imei` | — | MISSING | — | CODE_CONFIRMED |
| `F-POS-09` | درج النقد | `cash-ledger` | — | MISSING | — | CODE_CONFIRMED |
| `F-POS-10` | طباعة إيصال | `receipt-builder` | جسر طباعة | UNVERIFIED | الجسر مُعرَّض؛ لم تُطبع ورقة | UNVERIFIED |

## ٣. المبيعات

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-SAL-01` | قائمة المبيعات | `sales` | مسجَّل ٤ أوضاع | PARTIAL | `?page/?stats/?facets` كلها | CODE_CONFIRMED |
| `F-SAL-02` | مبيعات الأجهزة | `sales.html` ١٦ مسارًا | ١١ | PARTIAL | — | CODE_CONFIRMED |
| `F-SAL-03` | مبيعات الإكسسوار | `accessory-sales` ١٤ | — | PARTIAL | — | CODE_CONFIRMED |
| `F-SAL-04` | مبيعات قطع الغيار | ١٥ مسارًا | ١١ | PARTIAL | — | CODE_CONFIRMED |
| `F-SAL-05` | تعديل فاتورة | `edit-invoice-item` | PUT مسجَّل | PARTIAL | بلا اختبار | CODE_CONFIRMED |
| `F-SAL-06` | مرتجع سليم | `return-sale` | مسجَّل | **DIFFERENT_BEHAVIOR** | الجديد يرفض فوق السقف؛ الأصل يقصّ صامتًا | CODE_CONFIRMED |
| `F-SAL-07` | مرتجع تالف | `restock=false` | — | **MISSING** | كل مرتجع يعود للمخزون | CODE_CONFIRMED |
| `F-SAL-08` | `return_fee` | يُكتب | لا يُكتب أبدًا | **DIFFERENT_BEHAVIOR** | التقارير تقرأ صفرًا | CODE_CONFIRMED |
| `F-SAL-09` | منع تكرار المرتجع | `return_request_keys` | `E_RETURN_STALE_VIEW` | DIFFERENT_BEHAVIOR | رمز عرض لا مفتاح تكرار | CODE_CONFIRMED |
| `F-SAL-10` | سحب آمن لتغطية مرتجع | `db.js:8774-8800` | — | MISSING | يرفض بـ`E_RETURN_INSUFFICIENT_DRAWER` | CODE_CONFIRMED |

## ٤. المشتريات

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-PUR-01` | فاتورة شراء جهاز | `purchases` | GET فقط | **READ_ONLY** | لا إنشاء | CODE_CONFIRMED |
| `F-PUR-02` | توريد أصناف | `item-purchases` ١٦ | ٩ | PARTIAL | — | CODE_CONFIRMED |
| `F-PUR-03` | مرتجع مشتريات | `purchase-returns` | GET | READ_ONLY | — | CODE_CONFIRMED |
| `F-PUR-04` | حساب المورد | `supplier-transactions` | GET | READ_ONLY | — | CODE_CONFIRMED |
| `F-PUR-05` | دفعة لمورد | `supplier-payment` | — | MISSING | — | CODE_CONFIRMED |

## ٥. المخزون والجرد

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-INV-01` | قائمة المخزون | `inventory` | مسجَّل | PARTIAL | بلا ترقيم ولا نطاق فرع | CODE_CONFIRMED |
| `F-INV-02` | إدخال جهاز | `add-device` | — | MISSING | — | CODE_CONFIRMED |
| `F-INV-03` | أرشفة جهاز | `archive-device` | — | MISSING | — | CODE_CONFIRMED |
| `F-INV-04` | جرد | `stocktake` ٩ | — | MISSING | — | CODE_CONFIRMED |
| `F-INV-05` | هالك | `damaged-items` | GET | READ_ONLY | — | CODE_CONFIRMED |
| `F-INV-06` | تحويل بين مخازن | `warehouse-transfer` | — | MISSING | — | CODE_CONFIRMED |
| `F-INV-07` | حد أدنى للجهاز | `deviceMinStock` | — | MISSING | لا عمود `min_stock` | CODE_CONFIRMED |
| `F-INV-08` | مفتاح SKU | `elos_sku_key` UDF | منقول | **DIFFERENT_BEHAVIOR** | بلا خريطة أسماء تجارية | CODE_CONFIRMED |

## ٦. التحويلات والفروع

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-TRF-01` | إرسال تحويل | `branch-transfers/send` | — | MISSING | — | CODE_CONFIRMED |
| `F-TRF-02` | استلام | `branch-transfers/incoming` | — | MISSING | — | CODE_CONFIRMED |
| `F-TRF-03` | في الطريق | `in-transit` | — | MISSING | — | CODE_CONFIRMED |
| `F-BRN-01` | إدارة الفروع | `branches` ١١ | GET فقط | READ_ONLY | لا إضافة/تعديل/حذف | CODE_CONFIRMED |
| `F-BRN-02` | ربط فرع بالسحابة | `branches/join*` | — | NOT_APPLICABLE | خدمة سحابية — محجوب بقرار | CODE_CONFIRMED |

## ٧. العملاء والموردون والشركاء

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-CLI-01` | قائمة العملاء | `clients` ٢٥ | ١٤ | PARTIAL | — | CODE_CONFIRMED |
| `F-CLI-02` | إضافة عميل | `clients-add` | مسجَّل | PARTIAL | — | CODE_CONFIRMED |
| `F-CLI-03` | كشف حساب | `client-statement` | — | MISSING | — | CODE_CONFIRMED |
| `F-CLI-04` | تسوية حساب | `account-adjustment-*` | — | MISSING | — | CODE_CONFIRMED |
| `F-CLI-05` | رصيد العميل | `clientBalanceSQL` | حسابيًا | **PARTIAL** | جدولان من ستة | CODE_CONFIRMED |
| `F-SUP-01` | موردون | `suppliers` ٢٠ | ١٠ | PARTIAL | — | CODE_CONFIRMED |
| `F-PTR-01` | كشف شريك | `partner-calculate-profits` | POST مسجَّل | PARTIAL | ٣/١٥ مسارًا | CODE_CONFIRMED |
| `F-PTR-02` | توزيعات | `partner-distributions` | GET | READ_ONLY | — | CODE_CONFIRMED |

## ٨. الحسابات والخزينة والمصروفات

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-SAFE-01` | رصيد الخزينة | `main-safe-balance` | مسجَّل | PARTIAL | — | CODE_CONFIRMED |
| `F-SAFE-02` | سحب/إيداع | `safe` ٣٧ | ١٣ | **READ_ONLY** | لا كتابة | CODE_CONFIRMED |
| `F-SAFE-03` | تحويل بين خزائن | `money-transfers` | GET | READ_ONLY | — | CODE_CONFIRMED |
| `F-SAFE-04` | حساب بنكي | `bank-accounts` | — | MISSING | — | CODE_CONFIRMED |
| `F-SAFE-05` | إقفال وردية | `shift-closings` | GET | READ_ONLY | `cash_ledger.shift_id` فارغ | CODE_CONFIRMED |
| `F-EXP-01` | تسجيل مصروف | `expenses` ٢٦ | ١٠ | **MISSING** | لا إنشاء | CODE_CONFIRMED |
| `F-ACC-01` | الحسابات العامة | `general-accounts` ١٠ | ١ | MISSING | — | CODE_CONFIRMED |

## ٩. الموظفون والرواتب

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-EMP-01` | إدارة الموظفين | `employees` ٣٣ | ٨ (٢٤٪) | **MISSING** | القسم كله | CODE_CONFIRMED |
| `F-EMP-02` | راتب وخصم ومكافأة | `salary-*` | — | MISSING | — | CODE_CONFIRMED |
| `F-EMP-03` | سلف | `employee-advance-*` | — | MISSING | — | CODE_CONFIRMED |
| `F-EMP-04` | حضور وانصراف | `attendance-*` | — | MISSING | — | CODE_CONFIRMED |

## ١٠. الصيانة

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-REP-01` | تذكرة صيانة | `repairs` ٤٢ | ١٦ (٣٨٪) | **PARTIAL** | لا إنشاء/تعديل | CODE_CONFIRMED |
| `F-REP-02` | قطع على التذكرة | `repair-ticket-parts` | — | MISSING | — | CODE_CONFIRMED |
| `F-REP-03` | دفعات صيانة | `repair-payments` | — | MISSING | — | CODE_CONFIRMED |
| `F-REP-04` | تسليم | `repair-deliver` | — | MISSING | — | CODE_CONFIRMED |
| `F-REP-05` | قطع الغيار | `repair-parts` ١٤ | ٩ | PARTIAL | — | CODE_CONFIRMED |

## ١١. الأقساط والتقسيط

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-INS-01` | خطة تقسيط | `installments` ٢٣ | ١٢ | PARTIAL | — | CODE_CONFIRMED |
| `F-INS-02` | قسط مستحق | `installment-due` | — | MISSING | — | CODE_CONFIRMED |
| `F-INS-03` | تحصيل قسط | `installment-pay` | — | MISSING | — | CODE_CONFIRMED |

## ١٢. الإعدادات والمستخدمون

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-SET-01` | حفظ إعدادات المحل | `settings` POST | GET فقط | **READ_ONLY** | الشاشة تُعلن نجاحًا كاذبًا | CODE_CONFIRMED |
| `F-SET-02` | إعدادات التنصيب | `settings/first-setup` | **غير مسجَّل** | **BROKEN** | ٥٠١؛ `setupCompleted` لا يُرفع | CODE_CONFIRMED |
| `F-SET-03` | نسخ احتياطي | `create-backup` | مسجَّل | PARTIAL | — | CODE_CONFIRMED |
| `F-USR-01` | إدارة المستخدمين | `users` ١٨ | ١٤ | PARTIAL | GET/POST/PUT | CODE_CONFIRMED |
| `F-USR-02` | الصلاحيات | ٤١ نصًّا | مولَّدة | **FUNCTIONAL_MATCH** | مطابقة بالبناء | CODE_CONFIRMED |
| `F-USR-03` | سجل التدقيق | `audit-log` | GET | READ_ONLY | لا PUT/DELETE | CODE_CONFIRMED |

## ١٣. التقارير والطباعة

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-RPT-01` | شاشة التقارير | ٥٢ مسارًا | **٤٧ (٩٠٪)** | **PARTIAL** | أفضل شاشة تغطيةً | CODE_CONFIRMED |
| `F-RPT-02` | تقرير ضريبي | `vat-report` | مسجَّل | PARTIAL | — | CODE_CONFIRMED |
| `F-RPT-03` | زكاة | `zakat-business-snapshot` | مسجَّل | PARTIAL | — | CODE_CONFIRMED |
| `F-RPT-04` | تصدير CSV | `export-csv` | مسجَّل | PARTIAL | — | CODE_CONFIRMED |
| `F-RPT-05` | تصدير Excel | `stock-excel` · `daily-report-excel` | — | **MISSING** | لا مصدّر Excel | CODE_CONFIRMED |
| `F-RPT-06` | طباعة | `receipt-builder` | جسر | **UNVERIFIED** | لم تُطبع ورقة | UNVERIFIED |
| `F-RPT-07` | بيان الأرباح | `profit-statement` | مسجَّل | PARTIAL | `db/statement.js` لم يُنقل | CODE_CONFIRMED |

## ١٤. الدخول والتشغيل

| ID | الوظيفة | الأصلي | الجديد | الحالة | الفجوة | الدليل |
|---|---|---|---|---|---|---|
| `F-AUTH-01` | شاشة دخول | `login.html` | نفسها | **VISUAL_MATCH** | — | VISUALLY_CONFIRMED |
| `F-AUTH-02` | مصادقة | `login` | مسجَّل | PARTIAL | scrypt لا pbkdf2 (مقصود) | CODE_CONFIRMED |
| `F-AUTH-03` | قائمة مستخدمي الدخول | `users/active` | **غير مسجَّل** | **BROKEN** | يسقط لخانة اسم المستخدم | CODE_CONFIRMED |
| `F-AUTH-04` | إعداد أولي | `first-setup.html` | يُفتح | **BROKEN** | الحفظ ٥٠١ | CODE_CONFIRMED |
| `F-BOOT-01` | بوابة التفعيل | شاشة ترخيص | **أُزيلت من الإقلاع** | NOT_APPLICABLE | التفعيل باقٍ في الإعدادات | VERIFIED |

---

## ١٥. إحصاء المصفوفة

| الحالة | العدد |
|---|---|
| `EXACT_MATCH` | **٠** — لا وظيفة استوفت الشروط الثمانية |
| `FUNCTIONAL_MATCH` | ١ (الصلاحيات) |
| `VISUAL_MATCH` | ٢ (الرئيسية، الدخول) |
| `PARTIAL` | ٢٧ |
| `READ_ONLY` | ٩ |
| `DIFFERENT_BEHAVIOR` | ٥ |
| `MISSING` | ٢٢ |
| `BROKEN` | ٣ |
| `NOT_APPLICABLE` | ٢ |
| `UNVERIFIED` | ٢ |

**لماذا صفر `EXACT_MATCH`:** الشرط السادس (صحة الأثر في القاعدة) لم يُختبر لأي وظيفة، لأن المهمة قراءة فقط. أي ادعاء بتطابق تام اليوم سيكون بلا دليل.
