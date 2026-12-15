# B2 — النوافذ المنبثقة والحالات التفاعلية (ELOS-PARITY-02)

**الوضع:** قراءة فقط. **الأساس:** `elements.json` + فحص يدوي لـ `safe.js` و`pos.js` و`employees.js` و`app.html`.

---

## ١. السطح

| المقياس | العدد |
|---|---|
| عناصر بصنف `modal/dialog/overlay/popup` | ٨٤٨ |
| منها أغلفة متداخلة بلا معرّف (div داخل div) | ٦٢٧ |
| **نوافذ فعلية بمعرّف فريد** | **٢٢١** |
| ملفات فيها معالج `Escape` | **٤٠** من ٤٩ شاشة |
| إشارات `Escape` في الشجرة | ١٢١ |

---

## ٢. أنماط الفتح والإغلاق — ثلاثة أنماط لا نمط واحد

| النمط | كيف يُفتح | كيف يُغلق | حيث |
|---|---|---|---|
| **أ. صنف `show`** | `el.classList.add('show')` | `classList.remove('show')` | `safe.js:1667` `openDepositModal` · `safe.js:1711` `closeDepositModal` |
| **ب. نمط الشل** | `style.display='flex'` | `closeAllModals()` في `app.html:2930` | نوافذ الشل (بحث، تنقّل، اختصارات) |
| **ج. نافذة داخل صفحة** | `classList.add('show')` | معالج `Escape` محلي | `safe.js:3888` — يغلق **أعلى** نافذة فقط |

**فخّ بنيوي مهم:** `app.html:2930` `closeAllModals` يبحث في `document` — أي **مستند الشل فقط**. الشاشات تعمل داخل `#page-iframe` (`app.html:2940`). فـ`Escape` في الشل **لا يغلق نوافذ الشاشة**. لذلك كل شاشة تحتاج معالجها — و٤٠ منها فقط لديها.

**الشاشات الكبرى بلا معالج `Escape`:** `employees.html` · `settings.html` · `clients.html` (صفر إشارة في ملفاتها). أي: نافذة موظف مفتوحة لا تُغلق بـ`Escape`، وتُغلق بزر فقط.

---

## ٣. الخزينة — ٢٢ نافذة، ماذا يفعل كل منها

`safe.html` أكثر شاشة تعتمد على النوافذ. كل نافذة ومسارها:

| # | النافذة (`id`) | العملية | المسار الذي تناديه | حالته |
|---|---|---|---|---|
| ١ | `depositModal` | إيداع (٧ أنواع) | `safe-transaction-add` (POST) | **ROUTE_MISSING** |
| ٢ | `withdrawModal` | سحب | `safe-transaction-add` (POST) | **ROUTE_MISSING** |
| ٣ | `expenseModal` | مصروف | `safe-transaction-add` (POST) | **ROUTE_MISSING** |
| ٤ | `transfersSweepModal` | كنس التحويلات | `transfer-to-cash-drawer` (POST) | **ROUTE_MISSING** |
| ٥ | `transferModal` | تحويل بين المحافظ | `safe-transfer-add` (POST) | **ROUTE_MISSING** |
| ٦ | `walletHistoryModal` | سجلّ محفظة | `wallet-transactions` (GET) | **ROUTE_MISSING** |
| ٧ | `transactionsModal` | حركات | `safe-transactions` (GET) | ✅ يعمل |
| ٨ | `deleteConfirmModal` | حذف حركة | `safe-transaction-delete` (POST) | **ROUTE_MISSING** |
| ٩ | `shiftClosingsModal` | إغلاق ورديات | `shift-closings` (GET) | ✅ |
| ١٠ | `shiftDetailsModal` | تفاصيل وردية | `shift-closings/:id/details` (GET) | **ROUTE_MISSING** |
| ١١ | `repairClosingsModal` | إغلاق صيانة | `repair-day-closings` (GET) | **ROUTE_MISSING** |
| ١٢ | `repairClosingDetailsModal` | تفاصيل | `repair-day-closings/:id/details` | **ROUTE_MISSING** |
| ١٣ | `dailyReportModal` | تقرير يومي | `safe-report` (GET) | **ROUTE_MISSING** |
| ١٤ | `monthlyReportModal` | تقرير شهري | `safe-month-closings` (GET) | **ROUTE_MISSING** |
| ١٥ | `periodComparisonModal` | مقارنة فترات | `safe-report?compare=1` | **ROUTE_MISSING** |
| ١٦ | `shiftReportModal` | تقرير وردية | `safe-report?group=day` | **ROUTE_MISSING** |
| ١٧ | `editTransactionModal` | تعديل حركة | `safe-transaction-edit` (POST) | **ROUTE_MISSING** |
| ١٨ | `reconciliationModal` | مطابقة | `safe-reconciliation` (GET) | **ROUTE_MISSING** |
| ١٩ | `walletFormModal` | محفظة جديدة/تعديل | `payment-wallets` (POST/PUT) | **WRONG_HTTP_METHOD** |
| ٢٠ | `bankAccountFormModal` | حساب بنكي | `bank-accounts` (POST/PUT) | **ROUTE_MISSING** |
| ٢١ | `manageWalletsModal` | إدارة المحافظ | `bank-accounts/sync-wallets` (POST) | **ROUTE_MISSING** |
| ٢٢ | `moneyTransfersModal` | تحويلات مالية | `money-transfers` (GET) | ✅ |

**الحصيلة:** ١٦ نافذة من ٢٢ لا تعمل، ٣ تعمل، ١ بفعل خاطئ، ٢ تحتاج تأكيدًا تشغيليًا. أي **٧٣٪ من نوافذ الخزينة معطّلة**.

---

## ٤. دورة حياة النافذة — ما هو موجود فعلًا

| المرحلة | موجودة؟ | مثال |
|---|---|---|
| فتح | ✅ | `openDepositModal(walletType)` — يضبط النوع ويصفّر الحقول ويُظهر/يُخفي حقل العميل |
| إغلاق صريح | ✅ | `closeDepositModal()` |
| إلغاء | ✅ | زر `إلغاء` ينادي نفس دالة الإغلاق |
| إغلاق بـ`Escape` | جزئي | ٤٠ شاشة من ٤٩ |
| إغلاق بنقر الخلفية | ✅ في الخزينة | `safe.js:3881` `if (e.target === modal) closeSafeModal(modal)` |
| تركيز أول حقل | ✅ | `safe.js:1683` `setTimeout(() => depositType.focus(), 100)` |
| تحقق قبل الإرسال | ✅ | `safe.js:1797-1815` — نوع، مبلغ، عميل |
| حالة تحميل | ❌ | لا يوجد مؤشر انتظار في `confirmDeposit` |
| نجاح | ✅ | `showToast('✅ تم …','success')` + `loadBalance()` + `loadTransactions()` + `initCharts()` |
| فشل | ✅ | `throw` → `catch` → `showToast(...,'error')` |
| حماية من الإرسال المزدوج | ❌ | الزر لا يُعطَّل |
| إعادة الضبط بعد الفشل | ✅ جزئيًا | النافذة تبقى مفتوحة والقيم محفوظة (سلوك مقبول) |

**نمط إعادة الرسم بعد النجاح** موحّد ومهم للتكافؤ: كل عملية ناجحة تنادي `loadBalance → loadTransactions → initCharts → notifyWalletsChanged`. أي أن أي مسار جديد يجب أن يُطلق نفس السلسلة، وإلا بقيت الأرقام قديمة بعد نجاح العملية. هذا شرط تنفيذ يجب تسجيله، لا مجرد ملاحظة.

---

## ٥. نقطة البيع — ١٩ نافذة (بالمعرّفات الفعلية)

`safe.html` فيها ٢٢ و`pos.html` فيها ١٩ — الرقم السابق (١٦) كان خطأ في العدّ الآلي. المعرّفات الفعلية:

| النافذة | الوظيفة | المسار (من الكود) | حالته |
|---|---|---|---|
| `adminAuthModal` | مصادقة مدير (فتح الدرج، تجاوز) | `auth/verify-admin` (POST) — `pos.js:10553` | **ROUTE_MISSING** — التجاوز معطّل |
| `checkoutModal` | إتمام البيع | `sell` (POST) | ✅ مسجَّل |
| `returnModal` | مرتجع | `return-sale` (POST) | ✅ مسجَّل |
| `salesHistoryModal` | سجلّ المبيعات | `sales` (GET) | ✅ |
| `saleDetailsModal` | تفاصيل فاتورة | `invoice-seller`, `employees-basic` | **ROUTE_MISSING** |
| `cashDepositModal` | إيداع نقدي | `cash-ledger` (POST) + `employees-basic` | **ROUTE_MISSING** |
| `cashWithdrawModal` | سحب نقدي | `cash-ledger` + `drawer-employee-advance` + `check-wallet-balance` | **ROUTE_MISSING** |
| `safeToDrawerModal` | من الخزينة إلى الدرج | `safe-to-drawer-transfer` (POST) + `safe-balance` | **ROUTE_MISSING** |
| `drawerWithdrawalModal` | سحب من الدرج | `drawer-employee-advance` | **ROUTE_MISSING** |
| `purchaseModal` | شراء سريع من نقطة البيع | `drawer-wallets-balance` ثم `pos-purchase` | **ROUTE_MISSING** |
| `paySupplierModal` | دفع لمورّد | `drawer-wallets-balance` ثم `suppliers-payment` | **ROUTE_MISSING** |
| `drawerHistoryModal` | سجلّ الدرج | `drawer-wallets-balance` (GET) | ✅ |
| `closeCashDrawerModal` | إغلاق الدرج | `shift-closings` (GET/POST) | جزئي |
| `walletTransferModal` | تحويل بين المحافظ | **لم يُحلّ آليًا** — النداء عبر غلاف خارج نافذة الفحص | `UNVERIFIED` |
| `receiveClientModal` | تحصيل من عميل | **لم يُحلّ آليًا** | `UNVERIFIED` |
| `walletTransactionModal` | حركة محفظة | **لم يُحلّ آليًا** | `UNVERIFIED` |
| `cashDrawerModal` | فتح الدرج فعليًا | جسر `window` (IPC) لا مسار | لا يخصّ التكافؤ |
| `barcodePrintModal` | طباعة باركود | محلي + `barcode-service.js` | محلي |
| `printPreviewModal` | معاينة طباعة | محلي + `receipt-builder.js` | محلي |

**الحصيلة المؤكَّدة:** ٤ تعمل · ٩ معطّلة · ١ جزئية · ٣ لم تُحلّ · ٢ محليتان.
أي أن **٩ من ١٤ نافذة قابلة للقياس معطّلة (٦٤٪)** — والثلاث غير المحلولة تحتاج تتبّعًا أعمق، لا تُحسب لا نجاحًا ولا فشلًا.

> **ملاحظة أمنية:** `auth/verify-admin` مفقود يعني أن **تجاوز المدير** (فتح الدرج، إلغاء فاتورة، خصم يتجاوز الحد) لا يعمل. الفشل «مغلق» (يرفض) لا «مفتوح»، فلا ثغرة — لكن الوظيفة معطّلة. تُسجَّل في `B2-CRITICAL-BREAKPOINTS.md` كبند عالي الأولوية لأنها تُستخدم يوميًا.

---

## ٦. ما لم يُفحص تشغيليًا

كل ما فوق مبني على قراءة الكود. **لم يُفتح نافذة ولا أُغلق واحد** في هذه الجولة (قراءة فقط). البنود التي تحتاج تشغيلًا:

1. هل يُغلق `Escape` النافذة العلوية فقط أم كل النوافذ؟ (الكود يقول العلوية؛ يحتاج تأكيدًا)
2. هل يبقى التركيز داخل النافذة (focus trap)؟ — لا يوجد كود يمنع الخروج بـ`Tab`، فالأرجح **لا**، لكنه استنتاج.
3. هل يُعطَّل الزر فعليًا عند الإرسال؟ — لا كود يفعل ذلك؛ مؤكَّد سلبيًا.
4. سلوك النافذة عند فشل ٥٠١: تبقى مفتوحة + توست خطأ. مؤكَّد بالكود، ويحتاج لقطة للتأكيد البصري.
