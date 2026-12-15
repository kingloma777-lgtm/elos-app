# CHECKPOINT — مسار التكافؤ الكامل

**آخر تحديث:** 2026-12-15 · **الفرع:** `main`

هذا ملف استئناف: يصف ما أُغلق بدليل، وما بقي مفتوحًا، والخطوة التالية بالضبط.
ليس إعلان اكتمال.

---

## ما أُغلق في هذه الجلسة (بدليل)

### بيع قطعة الغيار من نقطة البيع — `POST repair-part-sale` (db.js:27525-27813) + البيع للمورد

| البند | الأثر المقيس |
| --- | --- |
| المدخل | `RepairBackend.partSale(p, actor)` في `src/backend/repairs.js` — نقل حرفي لمعالج `db.js:27525-27813` (أخطاء `PartSaleError` بشكل `{error}` كما يفعل `err()`، وخام `SupplierNotFoundError` نصّي 404 كما يرميه `supplierBuyerOr400`) |
| البائع والطرف | `resolvePosSeller` (`sales-ops.js` — db.js:1017: «البائع غير صحيح» / «البائع ده مش موظف نشط») قبل أي فحص؛ عميل+مورد معًا 400؛ المورد غير الموجود/الموقوف 404 نصّي؛ القطعة 404 والكمية 400 والمحجوز لتذاكر الصيانة 400 والمحجوز لفواتير معلّقة داخل المعاملة (`held.assertQtyAvailable` — يُغلَّف برسالة «فشل بيع قطعة الغيار: …») |
| الحساب | الضريبة عبر `resolveVat` (`vat.js` — db.js:497، نسبة `vatConfig`)؛ الربح = الإجمالي − الضريبة − التكلفة (بلا تقريب، كما الأصل)؛ `lossSalePolicy='block'` يرفض ما دون التكلفة؛ `quantity || 1` الحرفي (0 تبيع 1) |
| البيعة | خصم محروس + حركة `pos_sale` + صف `repair_parts_pos_sales` + ختم البائع `seller_employee_id/name` + عمولة `recordSalesCommission` (`sale_id = movement_id`) + ولاء `accrueOnSale` (المرجع صف البيع؛ الجملة بلا نقاط) + ملاحظة الفاتورة `invoice_notes` (`sanitizeNotes`) + idempotency برقم الفاتورة والقطعة |
| البيع للمورد | `buyer_supplier_id` على الصف + قيد آجل واحد على دفتر المورد عبر `supplierSaleLedger` (`refType='pos_sale'`, `refId = repair_parts_pos_sales.id`, ملاحظة «بيع للمورد … - فاتورة …») بمقدار `max(0, totalPrice + extraFees − max(0, paidAmount))`؛ الدفع الكامل بلا قيد |
| الدرج | `cash_ledger` لكل دفعة (`repair_part_sale_<movementId>`): دفع مقسوم بنسب `payment_methods` مع تجاهل `trade_in`، والمفرد يقع على `cash` عند `trade_in` (سلوك الأصل)، والمحافظ عبر `ensureWalletId` من `wallet-guard.js` (visa/instapay → mobile_wallet، transfer → bank) |

**الدليل:** `AUDIT/harness/repair-part-sale-parity.js` — 20 نداءً متطابقًا على النظامين
(البائع غير الصحيح/الموقوف، عميل+مورد، المورد الخام 404، القطعة/الكمية/التذكرة/المعلّقة،
سياسة الخسارة، `quantity=0`، بيعة كاملة بضريبة وتقسيم محافظ واستبدال وملاحظة وعمولة وولاء،
التكرار، بيع مورد جزئي ثم كامل، جملة، دفع افتراضي، ومفرد `trade_in`) مع مقارنة الحالة النهائية
(7 صفوف بيع، 7 حركات، 8 قيود درج، عمولتان، ولاء، ملاحظة، قيد مورد واحد، المخزون والمحافظ).
الملف: `AUDIT/evidence/scenarios/repair-part-sale.json` — `differingResponses: []` ·
`statusMismatches: []` · `stateEqual: true`.
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/repair-part-sale-parity.js`.

**البوابة:** `tests/repair-part-sale.test.js` — 5 اختبارات (`r01..r05`). العدد المعلَن في
`t59` رُفع إلى **754**. `docs/route-reconciliation.md` كما هو: **382 مسارًا · مسجَّل 350 ·
غير مسجَّل 32** — **لم تُنفَّذ بعد: 0**.

### نقطة البيع — `POST pos-checkout` (db.js:7666-7945) + دفتر بيع المورد

| البند | الأثر المقيس |
| --- | --- |
| المدخل | `PosCheckoutBackend.checkout(p, session)` في `src/backend/pos-checkout.js` — نقل حرفي لمعالج `db.js:7666-7945` داخل `withTransaction` واحدة، مع وحدات مساعدة جديدة: `src/backend/vat.js` (`vatConfig`/`resolveVat` — db.js:477-505)، `src/backend/wallet-guard.js` (`ensureWalletId` — db/wallet-guard.js:45-80 بنطاق فرع الجهاز والنوع)، `src/backend/supplier-ledger.js` (`supplierBuyerOr400`/`supplierSaleLedger` — db.js:1780-1815) |
| التحقق والأخطاء | «السلة فارغة» · بائع غير صالح/غير نشط · `client_id` غير صحيح (نصّي 400 كما الأصل) · عميل+مورد معًا · مورد غير موجود/غير نشط (نصّي 404) · جهاز غير موجود 404 / مباع 409 · نوع صنف غير معروف · إكسسوار/قطعة غير موجودة أو كمية غير كافية (HeldError `insufficient_stock` 409 للمعلّقات، ورسالة المعاملة للقطع/المحجوز لتذاكر الصيانة) · سياسة `lossSalePolicy='block'` · الحد الائتماني · `posInt`/`posNum` داخل المعاملة (سلوك الأصل: 500 `Cannot read properties of undefined (reading 'startsWith')`) |
| الفاتورة الكاملة | لكل سطر: صف البيع (`sales`/`accessory_movements`/`repair_parts_pos_sales`) + خصم المخزون + دفتر الدرج (`cash_ledger` موزَّعًا على المحافظ مع `ensureWalletId` ولاحقة `(i/n)` للدفع المقسوم) + بائع الفاتورة `stampPosSeller` (M178) + عمولة البائع `recordSalesCommission` + نقاط الولاء `loyalty.accrueOnSale` (الجملة بلا نقاط) + الضريبة `resolveVat`؛ وتحديث زيارة العميل مرة واحدة، وملاحظة الفاتورة `invoice_notes` (M186) بعد تنقية `sanitizeNotes` |
| idempotency | رقم الفاتورة المكرر (retry/double-click) يرجع `{ok:true, sale_ids, count, duplicate:true}` بلا خصم مزدوج — من `sales` + `accessory_movements` + `repair_parts_pos_sales` على فرع الجهاز |
| البيع للمورد | `supplier_id` + `buyer_supplier_id` على السطر + قيد آجل **واحد** للفاتورة كلها على `supplier_transactions` (`type='sale'`, `reference_type='pos_sale'`) وتخفيض رصيد المورد؛ الدفع الكامل لا يقيّد شيئًا |
| الفاتورة المعلّقة | `prepareCheckout` قبل المعاملة (ملكية السحب، مطابقة السلة لسطورها صافيًا، فرض بائعها، تكرار المكتملة → `duplicate`)، `checkoutDeviceOk` (in_stock أو محجوز لهذه الفاتورة)، `assertQtyAvailable` (المحجوز للمعلّقات)، و`completeHeld` جوّه المعاملة (completed + فك الحجز + حدث `completed`/`completed_by_supervisor` + تدقيق `HELD_INVOICE_COMPLETED`) |

**الدليل:** `AUDIT/harness/pos-checkout-parity.js` — 27 نداءً متطابقًا على النظامين
(التحقق والأخطاء الخام، سياسة الخسارة، الحد الائتماني، المحجوز للمعلّقات وتذاكر
الصيانة، فاتورة كاملة بثلاثة أصناف ودفع مقسوم وضريبة وعمولة وولاء، تكرار الفاتورة،
بيع لمورد، معلّقة: عدم تطابق/غير موجودة/إتمام/تكرار، وجملة نقدية) مع مقارنة الحالة
النهائية (sales/accessory_movements/repair_parts_pos_sales/repair_parts_movements/
cash_ledger/sales_commissions/loyalty_transactions/devices/accessories/repair_parts/
clients/suppliers/supplier_transactions/invoice_notes/held_invoices/items/events/audit).
الملف: `AUDIT/evidence/scenarios/pos-checkout.json` — `differingResponses: []` ·
`statusMismatches: []` · `stateEqual: true`.
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/pos-checkout-parity.js`.

**البوابة:** `tests/pos-checkout.test.js` — 6 اختبارات (`q01..q06`). العدد المعلَن في
`t59` رُفع إلى **749**. `docs/route-reconciliation.md` أُعيد توليده:
**382 مسارًا · مسجَّل 350 · غير مسجَّل 32** — **لم تُنفَّذ بعد: 0** (الباقي 23 محجوبة
على خدمة خارجية + 9 ليست مسارًا أصلًا).

### تقفيل الشفت الكبير — `POST shift-close` (db.js:20004-21200)

| البند | الأثر المقيس |
| --- | --- |
| المدخل | `ShiftCloseBackend.close(p, session)` في `src/backend/shift-close.js` (1277 سطرًا، منقول حرفيًا من `db.js:20005-21195`) — يحلّ محل معالج `db.js` القديم داخل معاملة واحدة `withTransaction` مع `beginBatch/endBatch/settleBatch` (حارس الرصيد السالب — `db/safe-negative-guard.js:256-273`، وضع الدفعة `__safe_guard_batch`) |
| الحراس | «لا توجد حركات جديدة لتقفيلها منذ آخر تقفيل» (دفتر الدرج مستخدم لكن نافذة المستخدم/الفرع بلا صفوف غير مختومة ولا مبيعات آجلة — 400)، «لا توجد حركات لتقفيلها - الدرج فارغ» (كل الأرقام صفر — 400)، والمبيعات الآجلة في النافذة (`sales`/`accessory_movements`/`repair_parts_pos_sales`) تسمح بتقفيلة بأصفار |
| القراءة من الدفتر | الكاش المتوقع `expectedCash` = صافي `cash_ledger` لمحافظ الكاش في نافذة (آخر تقفيلة لنفس المستخدم على فرع الجهاز) باستثناء المشتريات/مدفوعات الموردين/مرتجعات التوريد وبشرط `shift_id IS NULL`؛ `actual_cash` من `cash_verified`؛ فرق الكاش = زيادة «زيادة كاش» أو عجز «عجز كاش» |
| الكتابة في `safe_transactions` | مبيعات الأجهزة صافيًا (`sale` − `return` − عاكسات تعديل الفاتورة غير الإكسسوار/القطع) لكل محفظة، الإكسسوارات (`accessory_sale_%` − `accessory_return` − عاكس الإكسسوار)، قطع الغيار (`repair_part_sale_%` − `repair_part_return` − عاكس القطع)، عمولات التحويلات، تحصيلات العملاء (`client_payment_%` أو fallback)، التحويلات الداخلية (`wallet_transfer` وارد/صادر)، تحويلات الأموال (`money_transfer_out_/in_`)، الإيداعات/السحوبات (المفصلة أو fallback مع استثناء «ربح صافي»)، فائض سحب الخزنة موزَّعًا نسبيًّا على محافظ `safe_withdraw in`، مصروف مشتريات POS غير الممول من سحب الخزنة (يُخصم من `total_to_safe` أيضًا)، والاحتياطي العكسي (قاعدة بلا دفتر درج) — والسحب الصافي يُؤجَّل لآخر التقفيلة (`flushShiftWithdrawals`) |
| الختم والإغلاق | صف `shift_closings` (`shift_date/closed_by/user_id/...`) ← ختم `cash_ledger.shift_id = closingId` لصفوف المستخدم/الفرع في النافذة (أو `user_id IS NULL` بلا جلسة) ← إغلاق `user_shifts` المفتوح لنفس المستخدم/الفرع (`closing_balance = actual_cash`, `shift_closing_id`) ← `settleBatch` يفحص رصيد كل محفظة اتلمست: سياسة `block` = 500 `shift_close_failed: <رسالة الحارس>` وتراجع كامل، و`allow_warn` = صف في `safe_negative_events` |
| الرد | `{ok:true, id, closed_at, total_to_safe, cash_difference, pos_purchases_total}` — و`total_to_safe` بعد خصم مصروف مشتريات POS |

**الدليل:** `AUDIT/harness/shift-close-parity.js` — 6 نداءات متطابقة على النظامين
(درج فارغ، تقفيلة كاملة بكل بنود الدفتر بما فيها توزيع الفائض على محفظتين ومصروف POS
وفرق كاش وزيادة، تقفيلة مكررة مرفوضة، حارس الرصيد السالب منعًا بتراجع كامل، ثم `allow_warn`،
ثم شفت بمبيعات آجلة فقط) مع مقارنة الحالة النهائية (shift_closings/cash_ledger بما فيه
`shift_id`/user_shifts/safe_transactions/safe_negative_events/السياسة/المحافظ). الملف:
`AUDIT/evidence/scenarios/shift-close.json` — `differingResponses: []` ·
`statusMismatches: []` · `stateEqual: true`.
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/shift-close-parity.js`.

**البوابة:** `tests/shift-close.test.js` — 7 اختبارات (`s01..s07`) تشمل البوابة (403 لصلاحية
`cash_ledger` كتابة و501 لغير POST)، الحراس، التقفيلة الكاملة وترتيب صفوف الخزنة، حارس
الرصيد السالب (منع/تحذير)، المبيعات الآجلة، التفاصيل المفصلة والعجز، الاحتياطي العكسي،
وعزل الفرع/المستخدم ومسار بلا جلسة. العدد المعلَن في `t59` رُفع إلى **743**.
`docs/route-reconciliation.md` أُعيد توليده: **382 مسارًا · مسجَّل 349 · غير مسجَّل 33**
(لم تُنفَّذ بعد: 1 — `pos-checkout`).

### الشراء من البائع — معلّقات الشراء كاملة (db/held-purchases.js:1-640)

| المسار | الأثر المقيس |
| --- | --- |
| `GET/POST held-purchases` | القائمة عبر `listHeld(kind='purchase')` مع العدّادات والفلاتر، والإنشاء داخل معاملة واحدة: تحقق كامل (نوع/موديل/سعر>0/اسم وتليفون البائع/IMEI متطابقين/بطارية 0-100/حالة/بائع نشط)، idempotency بـ`client_request_id` (من الجسم أو من `mobileRequest`)، فحص البلاك ليست أولًا (`blacklisted` 409 + تدقيق `HELD_PURCHASE_BLACKLISTED` + إشعار المالك) وتعارض IMEI مع المخزون/طلب مفتوح (`imei_exists` 409 مع `{device_id}` أو `{held_id,number}`)، ترقيم `HP-0001` من عدّاد `held_purchase`، `purchase_meta` كاملًا (بما فيه خانات الماكينة ودورات البطارية بلا تصفيرها)، `expires_at = now + ttl` من `held-settings`، حدث `created` وتدقيق `HELD_PURCHASE_CREATED`؛ ومسارات الموبايل: `member_inactive`/`seller_invalid`/`stale_hold` وربط `seller_employee_local_id` |
| `GET held-purchases/:id` · `:id/context` | التفاصيل `{ok, held, meta, events}` مع استبعاد `owner_notify`؛ 404 «طلب الشراء مش موجود» لنوع sale/فرع آخر/غير موجود و400 «رقم الطلب غير صحيح» لـ≤0؛ السياق: `blacklisted` + `imei_exists` (يُصفَّر للطلبات المقفولة) + `last_purchases`/`last_sales` لآخر 3 لنفس (نوع/موديل/سعة) على فرع الجهاز (البيع المرتجع/الملغي مستبعد) |
| `POST :id/pay` | «دفع واستلام» بصلاحية `purchases.write` (`forbidden` 403 للمعالج، والبوابة 403 بشكل `{error}`)، تكرار آمن `{duplicate:true, invoice_number, device_id, purchase_id, ledger_id, short_code}`، `already_final`/`held_not_claimed_by_you` (إلا للمدير)/`held_expired`، تحقق السعر والطريقة (cash/mobile_wallet|wallet|transfer|card/bank) والمتوقع والحالة، إعادة فحص البلاك ليست (حدث `pay_blocked` + إشعار `stage:'pay'` + 409 بلا أي كتابة) وتعارض IMEI (`imei_exists`)، ثم معاملة واحدة: `insertDeviceRow` (توحيد الماركة، باركود تلقائي بعد آخر رقم، مخزن الفرع، `source='customer'`) ← `insertPurchaseRow` (`source_type/purchase_type='customer'`، `payment_method` مشتق، `invoice_number='PUR-<id>'`) ← `insertDrawerOut` (درج الكاشير `pos_purchase`، وعند عجز درج الكاش: سحب الفرق من الخزنة `safe_withdraw` مع `safe_transactions` فئة «سحب لدرج الكاش») ← إغلاق الطلب بـ`result_ref` وأحداث `repriced`/`completed` وإشعار `owner_notify` في الطابور وتدقيق `HELD_PURCHASE_PAID`؛ أي فشل = تراجع كامل (`insufficient_funds` 409 من حارس الخزنة السالبة، `pay_failed` 500 عند نقاط الفشل) |
| `POST :id/cancel` | سبب إلزامي للديسكتوب (`validation` 400 `{field:'reason'}`)، والموبايل بلا سبب؛ المنطق نفسه `cancelHeld` (ملكية/`already_final`/تدقيق `HELD_INVOICE_CANCELLED`)، بعد التحقق من نوع purchase وفرع الجهاز |
| إشعارات المالك | `enqueueOwnerNotification` (حدث `owner_notify` بحالة `sent:false` + تدقيق `HELD_OWNER_NOTIFY`)، `pendingOwnerNotifications`، `markOwnerNotified`، و`setOwnerNotifier` للتسليم غير المتزامن؛ لا push حقيقي في الخلفية (فرق معلن، الطابور جاهز لربطه) |

**الدليل:** `AUDIT/harness/held-purchases-parity.js` — 74 نداءً متطابقًا على النظامين
(التحقق والرفض، البلاك ليست والتعارضات، إنشاء/تكرار/قائمة/تفاصيل/سياق، البلاك ليست
وقت الدفع، تعارض IMEI وقت الدفع، الإلغاء، الدفع النقدي مع سحب الخزنة، المحافظ/البنك/
البطاقة و`wallet_id`، عجز الخزنة، توحيد الماركة، عزل نوع sale) مع مقارنة الحالة النهائية
للجداول (held_invoices/events/devices/purchases/cash_ledger/safe_transactions/
payment_wallets/invoice_counters/audit). الملف:
`AUDIT/evidence/scenarios/held-purchases.json` — `differingResponses: []` ·
`statusMismatches: []` · `stateEqual: true`.
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/held-purchases-parity.js`.

**البوابة:** `tests/held-purchases.test.js` — 10 اختبارات (`p01..p10`) تشمل نقاط الفشل
الثلاث وتراجعها الكامل وإشعارات المالك والبوابة و501. العدد المعلَن في `t59` رُفع إلى **736**.
`docs/route-reconciliation.md` أُعيد توليده يومها: **382 مسارًا · مسجَّل 348 · غير مسجَّل 34**
(لم تُنفَّذ بعد: 2 — `pos-checkout` و`shift-close`)؛ صارت بعد `shift-close` **349/33** والباقي 1.

### الفاتورة المعلّقة — العقد الكامل + حارس الخصم (db/held-invoices.js:1-1383 · db/discount-guard.js:1-133)

| المسار | الأثر المقيس |
| --- | --- |
| `GET/POST held-invoices` | القائمة بعدّادات `{open,claimed,purchase}` وفلاتر status/kind/mine/since/today/q/qr_token (بصيغة `ELOSH1:<branch>:<token>` مع `other_branch`)، والإنشاء داخل معاملة واحدة: تحقق كامل (نوع/رقم/كمية/خصم/فرع/مخزون/بلاك ليست/عميل/بائع نشط)، حجز الجهاز `reserved` + `held_invoice_id`، حجز الكميات محسوبًا من السطور، إجماليات `subtotal/discount_total/total`، idempotency بـ`client_request_id`، حدث `created` وتدقيق `HELD_INVOICE_CREATED` |
| `GET held-invoices/:id` | `{ok, held, lines, events}` مع السطور المسقطة (`dropped_at`) و`priceInfo` لكل سطر (`current_base_price`/`price_changed`) وصفّ الكتالوج، و404 «الفاتورة مش موجودة» |
| `GET/PUT/POST held-settings` | الافتراضي من الإعداد (120/3/20/15 + sound) مع قصّ الخارج عن الحدود، والتعديل بصلاحية `capabilities.canEditSettings` (أو admin) و400 خارج الحدود |
| `POST :id/claim` · `takeover` · `unclaim` | lease السحب (`claim_minutes`)، ملكية الكاشير، `claimed_by_other` مع اسم الساحب، الاستحواذ للمدير فقط مع حدث `claim_taken_over`، فك السحب مع مهلة 15 دقيقة تلقائية إن انتهت الفاتورة |
| `POST :id/lines` · `PATCH/POST/PUT :id/lines/:lineNo` · `reprice` | تعديل السعر/الخصم/الإسقاط/الإضافة بحد 50 سطرًا ومنع تكرار الجهاز، حارس الخصم (`discount_over_limit`/`price_edit_denied`/`price_mismatch`) و403، أحداث `line_*`، إعادة التسعير من الكتالوج مع `changed[]` وحدث `repriced` |
| `POST :id/cancel` · `extend` · `convert` | الإلغاء (سبب إلزامي لفاتورة الموبايل، الملكية للمدير، فك كل الأجهزة، تدقيق `HELD_INVOICE_CANCELLED`)، التمديد +60 دقيقة بحد `max_extends` (`extend_limit`)، التحويل لسلة عادية (`reserved=0` + فك الأجهزة) |
| `POST mark-paid-manually` · `legacy-import` | الإغلاق برقم فاتورة بيع موجود (400 إن لم يوجد) مع `result_ref {manual:true}`؛ واستيراد معلّقات localStorage مع إسقاط غير المتاح (`legacy_unavailable`) واحترام التكرار `legacy:<branch>:<id>` |
| دوال `pos-checkout` | `prepareCheckout` (مطابقة السلة أصنافًا وصافيًا + فرض بائع الفاتورة + duplicate)، `checkoutDeviceOk` (in_stock أو محجوز لهذه الفاتورة)، `completeHeld` (إتمام + فك الحجز + حدث + تدقيق)، `assertQtyAvailable`/`heldReservedQty`/`decrementError`/`deviceHeldError` |
| `db/discount-guard.js` | نقل حرفي لـ`assertLineWithinLimits`: إعفاء المدير (إلا جلسة منتحَلة لبائع)، تطابق السعر الأساسي ±0.01، `canEditPrices`، حد `maxDiscountPercent` (و5% افتراضي لبائع منتحَل) |

**الدليل:** `AUDIT/harness/held-invoices-parity.js` — 85 نداءً متطابقًا على النظامين
(الإعدادات، 21 حالة رفض، إنشاء + تكرار، قائمة بكل الفلاتر وqr، تفاصيل، claim/takeover/
unclaim، patch/drop/add/reprice مع تغيير الكتالوج، convert، cancel، mark-paid-manually،
legacy-import، كتابة الإعدادات) مع مقارنة الحالة النهائية للجداول (held_invoices/items/
events/devices/counters/audit). الملف: `AUDIT/evidence/scenarios/held-invoices.json` —
`differingResponses: []` · `statusMismatches: []` · `stateEqual: true`.
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/held-invoices-parity.js`.

**البوابة:** `tests/held-invoices.test.js` — 13 اختبارًا (`h01..h13`) تشمل حارس الخصم
مباشرةً وصلاحيات البوابة وأشكال الأخطاء. العدد المعلَن في `t59` رُفع إلى **726**.
**توسيع الماسح:** `tools/route-reconcile.js` صار يفكّ القوالب النصية
(قالب `held-invoices/${id}/claim` المنادى عبر `api(...)` → `held-invoices/:p/claim`، والقالب الشرطي إلى
مسارين)، و`isRegistered` يبدّل `:p` بـ0؛ فأُضيفت 24 عائلة قالب (منها 10 لـheld-invoices
مسجَّلة و3 لـheld-purchases غير منفَّذة) وأُعيد توليد `docs/route-reconciliation.md`
(382 مسارًا · مسجَّل 345 · غير مسجَّل 37 يومها؛ صارت بعد إغلاق معلّقات الشراء 348/34 ثم بعد `shift-close` 349/33). `t145` قُبِل بشرط توسيع صنف الحروف ليضمّ `:`.

### سجل الصنف والفواتير المجمّعة — مساران (db.js:6861 · 7949)

| المسار | الأثر المقيس |
| --- | --- |
| `GET item-ledger` | ستة تركيبات: أجهزة (مفتاح `نوع\|موديل\|سعة`) وإكسسوارات وقطع غيار (بمعرّف الصنف) × مبيعات/مشتريات. المبيعات: `NET` (المرتجع الكامل صفر والجزئي بنسبة `returned_quantity`) + رسوم المرتجع في الإيراد، والمشتريات: `due_amount` موزَّع من الفاتورة على السطر بنسبة قيمته و`null` لقطع الغيار. صلاحية القراءة تتبع نوع الصنف (devices/accessories/repairs) فوق بوابة المسار؛ المعرّف إلزامي للصنف (400)؛ التاريخ غير المطابق يسقط للمدى المفتوح؛ الرد 501 للتركيبة غير المبنية (لا تركيبة متبقية بعد الستة) |
| `GET invoices` | اتحاد ثلاثة مصادر (مبيعات أجهزة · `accessory_movements` sale · `repair_parts_pos_sales`) مجمّعة برقم الفاتورة: `customer_name` من أول سطر وإلا «عميل نقدي»، `devices_count`/`accessories_count`/`repair_parts_count`، `status` = `returned` لو كل السطور مرتجعة و`partially_returned` لو بعضها، ترتيب بالأحدث ثم حدّ 200 بلا بحث و500 معه، وفلاتر `from`/`to`/`search` ونطاق الفرع |

**الدليل:** `AUDIT/harness/sales-ledger-parity.js` — 25 نداءً على النظامين (15 لسجل
الصنف تشمل الستة تركيبات والحالات الحدّية، و10 للفواتير بالفلاتر والنطاق). الملف:
`AUDIT/evidence/scenarios/sales-ledger.json` — `differingResponses: []` ·
`statusMismatches: []` · `readOnly.ok: true` (لا كتابة).
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/sales-ledger-parity.js`.

**البوابة:** `tests/sales-ledger.test.js` — 9 اختبارات (`l01..l09`). العدد المعلَن في
`t59` رُفع إلى **713**. وأُصلح معه مثالان قديمان في `tests/phase9.test.js` (t75: مثال
الكتابة غير المنفَّذة انتقل من `trade-in-device` المنفَّذ إلى `cloud-backup/upload-now`
المحجوب سحابيًا) و`tests/auth.test.js` (t137: `users/active` العام أُضيف للقائمة المكتوبة
بيد استنادًا إلى `db/middleware.js:729`).

### الأقساط — كل المسارات (db.js:24106-25060)

| المسار | الأثر المقيس |
| --- | --- |
| `POST installment-plans` | خطة + أقساط + تذكيرات في معاملة واحدة، آخر قسط يأخذ فرق التقريب |
| `GET installment-plans` | مصفوفة بلا limit (لصفحة العملاء) وكائن مع limit/offset/q/client_id/status |
| `GET installment-plans/:id` | الخطة مع أقساطها وملخص paid_count/paid_total |
| `POST installment-pay/:id` | دفعة كاملة/جزئية، غرامة تأخير تُحصَّل مع الدفعة التي تقفل القسط فقط، `carry_forward` للزيادة بحركة تحصيل لكل قسط، درج `from_pos` أو خزنة، تقليل `sales.paid_now` بالأصل فقط، قفل التذكير والخطة |
| `POST installment-update/:id` | بيانات العقد دائمًا؛ إعادة الجدول قبل أول تحصيل فقط (مع tombstones للأقساط القديمة) |
| `POST installment-delete/:id` | أدمن فقط؛ مرفوض مع أي تحصيل؛ يعكس الجهاز والبيعة والدرج والعمولة والنقاط ويكتب tombstones |
| `POST installment-create` | بيع جهاز + بيعة + درج (مقدم + مصاريف) + خطة + جدول + عمولة البائع، idempotency_key يمنع التكرار |
| `POST installment-settle/:id` | تسوية مبكرة: ردّ خطّي للفائدة، تحصيل الصافي، تصفير دين العميل، إغلاق الخطة |
| `GET installment-stats` | due_today/overdue/collected_month/active_contracts/interest_profit/outstanding من نفس تعريف الأصل |
| `GET installment-due` | طابور التحصيل بنطاقات overdue/today/week/month/all مع غرامة محسوبة |
| `GET installment-breakdown` | تفكيك due_today/overdue/outstanding/collected/interest/active |

**الدليل:** `AUDIT/harness/installments-parity.js` — نفس الطلبات على `D:/elos-full/db.js`
وعلى موزِّعنا. الملف: `AUDIT/evidence/scenarios/installments.json` —
`differingSections: []` · `differingResponses: []` (عشر أقسام صفوف: الخطط، الأقساط،
التحصيلات، التذكيرات، المبيعات، الأجهزة، الدرج، الخزنة، العمولات، tombstones).
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/installments-parity.js`.

**البوابة:** `tests/installments.test.js` — 15 اختبارًا. العدد المعلَن في `t59` رُفع إلى **652**.

### المصروفات — العرض الموحّد والملخص والمتكرر (db.js:19057-19280 · db/stats.js:656)

| المسار | الأثر المقيس |
| --- | --- |
| `GET expenses-list` | تعريف واحد للمصروف: `safeExpenseWhere` + `reference_type='salary'`، ونفس `EXPENSE_KIND_SQL` (رواتب/سلف/فئات المستخدم ← salary · سحب شخصي/مسحوبات/فئة owner ← owner_withdrawal · الباقي operating)، و`editable=1` للحركات اليدوية فقط، `ORDER BY id DESC LIMIT 5000` |
| `GET expenses-summary` | نفس الـWHERE ونفس الفلاتر حرفًا: `total/operating/salary/owner/count` + `by_category` + `expense_keys` و`owner_withdrawal_keys` (الثابتة + فئات المستخدم)، كلها مقرّبة بـ`roundMoney(dp)` |
| `GET expense-recurring` | قوالب `is_recurring=1 AND type='expense'` مع `is_due` من يوم الشهر و`last_generated_month` |
| `POST expense-recurring-update` | قصّ `day_of_month` إلى 1..31 أو null، و404 لقالب غير موجود |
| `POST expense-recurring-generate` | ذرّي: صف `safe_transactions('expense')` + تعليم `last_generated_month` معًا؛ فئة السحب الشخصي `affects_capital=1, affects_profit=0`؛ رفض قالب بلا مبلغ (400) ومرة ثانية في الشهر (400) و409/404 لغير المتكرر؛ المحفظة الافتراضية للنوع على فرع الجهاز |
| فلترة التاريخ | `dateParam` الصارم: `from`/`to` بصيغة غير صحيحة ← 400 (نفس `DATE_PARAM_RE`) |

**إضافي في التزويد:** `SliceBackend.provision()` صار يزرع فئات المصروف الافتراضية الـ16
(نفس الترحيل 98 عند الأصل — db/schema.js:5955) بـ`INSERT OR IGNORE`؛ بلا زرعها تفتح
الشاشة على قائمة فارغة و«مشتريات» تخرج من تعريف المصروف. (اختبار `t-SET-4` صار يبدأ من
مجموعة محكومة بـ`DELETE` بعد التزويد.)

**الدليل:** `AUDIT/harness/expenses-parity.js` — 27 نداءً على النظامين (القائمة بكل
الفلاتر، الملخص بكل الفلاتر، تاريخ غير صالح 400، المتكرر: قائمة/تحديث/قصّ/توليد/تكرار/
صفر/غير متكرر/سحب شخصي، ثم القائمة والملخص بعد التوليد). الملف:
`AUDIT/evidence/scenarios/expenses.json` — `differingSections: []` (أقسام: `safe`،
`templates`) · `differingResponses: []` · كل الـ27 حالة متطابقة.
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/expenses-parity.js`.

**البوابة:** `tests/expenses.test.js` — 7 اختبارات. العدد المعلَن في `t59` رُفع إلى **659**.

### المشتريات — القراءة والكتابة (db.js:6506-6820 · 11140-12080 · 23570 · 29440-29570)

| المسار | الأثر المقيس |
| --- | --- |
| `GET purchases-feed` | اتحاد ثلاثي (أجهزة `purchases` · إكسسوار `accessory_movements type='purchase'` مع توزيع المدفوع بنسبة `paid_amount × total_price / total_amount` · قطع غيار `repair_parts_movements type='in'` مع مدفوع `safe_transactions reference_type='repair_parts_movement'`)، فلترة type/supplier/status/search، `stats=true` يرجع `{count,qty,total,paid,remaining,returned_count,by_kind,by_supplier}` والمرتجع مستثنى من المجاميع، وترقيم 1..500 |
| `GET purchases-feed-details` | تفاصيل كل نوع مع المدفوع والمتبقي والمورد؛ 404 «التوريدة غير موجودة»/«الحركة غير موجودة»، 400 «نوع غير معروف» |
| `POST purchase-add` | تحقق كامل + منع التوريد الآجل بلا مورد/اسم (400)، حارس رصيد الخزنة عبر `SafeReportBackend.walletBalance`، ثم معاملة واحدة: `purchases` + تحديث الجهاز/المخزن + `safe_transactions('purchase')` + رصيد المورد أو إنشاؤه تلقائيًا + `supplier_transactions` (شراء + دفعة) + المرفقات + تدقيق |
| `POST purchase-edit` | إعادة توزيع المدفوع، إزالة صفوف (عكس دفتر المورد والخزنة + tombstones)، تعديل الأجهزة (سعر/مورد/حقول هوية للغير مباع فقط)، رفض 409 (جهاز مباع/محجوز/شهر مقفول/فرق مدفوع)، حارس الرصيد السالب |
| `POST purchase-return` | مرتجع جهاز: `purchase_returns` + حالة `returned` + تسويات المورد (دائن/استرداد كاش/محفظة/بنك) + استرداد للخزنة بمرجع `purchase_return_settlement` + تدقيق |
| `GET/POST purchase-attachments` | قراءة بالعملية أو بالجهاز، استبدال كامل لمجموعة الصور المشتركة (حد 6 صور/6MB)، رفض فرع آخر 403، تدقيق |
| `POST purchase-orders-save` | مسودة/طلب بتكلفة الكتالوج من `shortages`، ترقيم `PO-`/`PO-Bxx-`، تحقق كامل و409 «الطلب اتبعت» |
| `POST purchase-orders-mark-sent` | إرسال واتساب/خدمة + تدقيق |
| `POST purchase-orders-delete` | حذف المسودة أو إلغاء المرسل (`{deleted,cancelled}`) |
| `GET purchase-orders` | قائمة/طلب واحد مع `stripCosts` لمن لا يملك صلاحية قراءة المشتريات |
| `GET invoice-number/:type` | عدّاد الفرع لكل نوع مع زيادة ذرية، 404 لنوع غير معرّف |

**إضافي في التزويد:** `SliceBackend.provision()` صار يزرع عدّادات الفواتير الافتراضية الخمسة
(sale/return/purchase/accessory_sale/expense — نفس الترحيل 98/797). تبعته تحديثات اختبارات
تفترض غياب العدّاد الافتراضي: `returns.test.js` (t17/t28)، `ui.test.js` (t39)،
`branches.test.js` (t-BR-1/t-BR-8).

**الدليل:** `AUDIT/harness/purchases-feed-parity.js` (24 نداءً — `differingResponses: []` مع
انحراف مسجَّل واحد: `purchases-feed-details?kind=device` بلا id — الأصل يرد 500 «تعذّر جلب
التفاصيل: undefined» لأن حارسه داخل try، وموزِّعنا يرد 400 «رقم العملية مطلوب») و
`AUDIT/harness/purchases-writes-parity.js` (~34 نداءً + 10 أقسام صفوف: purchases/devices/safe/
suppliers/supplierTransactions/purchaseReturns/purchaseOrders/purchaseOrderItems/attachments/
attachmentLinks — `differingSections: []` · `differingResponses: []`). الملفات:
`AUDIT/evidence/scenarios/purchases-feed.json` · `purchases-writes.json`.

**البوابة:** `tests/purchases.test.js` (4) + `tests/purchases-writes.test.js` (6) = 10 اختبارات.
العدد المعلَن في `t59` رُفع إلى **669**.

### التحويلات والمحافظ والبنوك — 19 مسارًا (db.js:28196-28920 · 29569-29790 · 18383-18461)

| المسار | الأثر المقيس |
| --- | --- |
| `GET transfer-wallets` | محافظ الفرع مع الرصيد و`used_month`/`remaining` وحدود الشهر (monthly_limit + used) وحالة التعطيل |
| `POST transfer-wallet` | إنشاء/تعديل: اسم مطلوب، نوع معروف، حد شهري غير سالب، تحقق تكرار الاسم |
| `POST transfer-wallet-adjust` | إيداع/سحب float: حركة `transfer_wallet_movements` (float_in/float_out) بـ`balance_after`، من الخزنة (withdrawal `transfer_float_funding`) وإليها (deposit `transfer_float_return`) مع حارس رصيد الخزنة |
| `POST transfer-create` | تحويل إيداع/سحب/آجل: عمولة per_1000/percent/fixed، `commission_included` (خصم من المبلغ + ملاحظة)، حركتا out/in، الآجل عميل + حركة out فقط، idempotency_key |
| `POST transfer-delete` | عكس التحويل: 3 حركات void + `voided_by/void_reason`، منع الإلغاء إن كان العميل سدّد، قفل اليومية لغير الأدمن |
| `POST transfer-wallet-delete` | حذف محفظة فارغة (tombstone `sync_transfer_wallets`) أو تعطيل محملة، رفض المحفظة ذات الرصيد/محفظة الكاش |
| `GET transfers-list` | فلاتر type/direction/q/phone/range/page مع `has_more` والمجاميع |
| `GET transfer-breakdown` | تفكيك العمولات والإيداعات والسحب والأرصدة للفترة |
| `GET transfers-daily-report` | تقرير يوم/تقفيلة/وردية: counts/مجاميع/كاش افتتاحي وإغلاق/عمولات آجلة ومحصّلة |
| `GET transfers-closing-preview` | `sweep_default`/`sweep_max`/`default_safe_wallet_id`/`safe_wallets` |
| `POST transfers-close-shift` | تقفيلة وردية: `prev_closing_id` إلزامي، idempotency، 409 للتقفيلة الأحدث، `transfer_closings` + أسطر + حركة sweep + إيداع خزنة `transfer_float_return` |
| `GET transfers-closings` · `transfers-closing` | قائمة التقفيلات بتصفية التاريخ + تفصيل تقفيلة بأسطرها وإيداعاتها (400/404) |
| `GET transfers-deferred-debtors` | مدينو التحويلات الآجلة: رصيد العميل، `deferred_total`, `max_repayable`, المسدَّد والدفعات |
| `POST transfers-deferred-repay` | سداد آجل: `client_adjustments` سالب + حركة `deferred_repay_N` + `return_request_keys` idempotency + منع الزيادة عن المسموح |
| `POST transfers-deferred-repay-void` | عكس السداد: إرجاع رصيد العميل والمحفظة + حذف ناعم للقيد + حركة `void_deferred_repay_N` |
| `GET wallet-sms-list` | رسائل المحافظ مع مطابقة المحفظة/الاقتراح/الثقة + عدّادات الحالة |
| `POST wallet-sms-resolve` | ignore / link لتحويل قائم / create (تحويل جديد + محفظة مطابقة + عمولة + ربط الرسالة) |
| `GET wallet-transactions` | حركات محفظة افتراضية/محددة/بنك مع الفلاتر |

**إضافي في التزويد:** `SliceBackend.provision()` صار يزرع 5 محافظ تحويل افتراضية
(الترحيل 83: كاش التحويلات/cash/default، فودافون كاش، انستاباي، اتصالات كاش، أورنج كاش)
و8 إعدادات تحويل (الترحيل 56: عمولة per_1000 لـ vodafone/etisalat/orange/we_pay/other=10
وinstapay=5، `transferCommissionType`، `transferEnabled`)؛ المحافظ الآمنة الافتراضية
تُزرع كسولًا في `TransfersBackend._ensureSafeDefaults()`. أصلحنا كذلك صرامة
المعاملات المسمّاة في `node:sqlite` داخل `transfer-closings.js` (كائنات معاملات لكل استعلام)
وتمرير `ValidationError` بلا تغليف في `_wrapTc` مطابقًا لـ`Response` النصي عند الأصل.
تحديثات اختبارات: `settings-country.test.js` (t-SET-6/t-SET-8 تبدأ من مجموعة محكومة بعد الزرع).

**الدليل:** `AUDIT/harness/transfers-parity.js` — 107 نداءً على النظامين وتسعة أقسام صفوف
(`wallets` 5 · `movements` 42 · `transfers` 13 · `safe` 3 · `clientAdjustments` 1 ·
`closings` 1 · `closingLines` 5 · `sms` 8 · `returnRequestKeys` 1). الملف:
`AUDIT/evidence/scenarios/transfers.json` — `differingSections: []` · `differingResponses: []` ·
`statusMismatches: []`. التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" node harness/transfers-parity.js`.

**البوابة:** `tests/transfers.test.js` — 9 اختبارات (`t-TRF-1..9`). العدد المعلَن في `t59` رُفع إلى **678**.

### عمليات المبيعات والتقارير — 10 مسارات (db.js:5112 · 19492 · 8143 · 8192 · 7603 · 9921 · 22762 · 22879 · 7242 · 6726)

| المسار | الأثر المقيس |
| --- | --- |
| `GET check-wallet-balance` | رصيد محفظة **بفرع الجهاز** (لا نطاق الرؤية) + فلتر `user_id` اختياري، `{walletId, balance, requestedAmount, sufficient, shortfall}`، 400 «wallet_id مطلوب» |
| `GET cash-in-shop` | الكاش في المحل = خزنة + درج (حركات `cash_ledger` بعد آخر تقفيلة شفت للفرع) عبر `views.cashInShopView` |
| `GET return-lookup/:code` | بحث فقط: جهاز (imei1/imei2/short_code/barcode) · إكسسوار (barcode/short_code/sku) · قطعة غيار (barcode/sku) → آخر بيعة مفتوحة؛ `not_found`/`never_sold`/`fully_returned` + `last_invoice_number`، 400 «الكود مطلوب» |
| `GET invoice-by-code/:code` | الباركود المطبوع: رقم كامل (upper) ← بلا فواصل ← آخر ≥3 أرقام؛ التباس ⇒ `{ok:false, ambiguous:true, candidates}`، 404 «مفيش فاتورة بالكود» |
| `POST invoice-seller` | مدير/مشرف فقط (403 «تغيير البائع للمدير بس»): تحديث البائع على `sales`/`accessory_movements`/`repair_parts_pos_sales`، عكس العمولة القديمة، وتسجيل عمولة البائع الجديد للأسطر الحيّة فقط (المرتجع يُعكس بلا تسجيل) |
| `POST delete-sale` | حذف نهائي بشواهد: إرجاع الجهاز `in_stock`، عكس نقاط الولاء، حذف قيود الدرج (`فاتورة#id` + `return`/`cancel`)، عكس «فرق الاستبدال» (حذف إن لم يُقفل عليه شفت، وصفّ `in` عكسي برقم الفاتورة إن أُقفل)، حذف البيعة، تدقيق `SALE_DELETED` بلا مستخدم كما الأصل |
| `GET technician-commissions` | فلاتر employee_id/month/month_to/date_to/status/available مع join التذكرة؛ `totalAmount` (غير المعكوس + القيود العكسية) و`totalTickets` (commission فقط) |
| `GET sales-commissions` | نفس الفلاتر + `attachSalesCommissionItems` (اسم/كود/كمية/سعر الصنف لجهاز/إكسسوار/قطعة بما فيها صفوف العكس)؛ `totalAmount` مقرّب و`totalSales` بلا القيود العكسية |
| `GET reports-pricing-margin` | هامش تجزئة/جملة لكل نوع بنفس شظايا `stats.js` (`statsSelect`/`finalize`): صافي المرتجع الجزئي، الضريبة تُطرح من الإيراد، تكلفة اللقطة أولًا ثم الحالية؛ إجماليات retail/wholesale (الربح = الإيراد − التكلفة) |
| `GET item-purchases-stats` | تلخيص التوريدات: توريد سريع (استثناء `reference_type='invoice'` وملاحظة «فاتورة توريد%») + فواتير (النوع من أصنافها، بلا الملغى/المرتجع) + مرتجعات + تفكيك بالمورد؛ `month_cost` للشهر الحالي؛ نوع غير معروف ⇒ إكسسوارات |

**إصلاح صلاحيات مقيس:** مولّد `tools/authz-map.js` كان يقرأ `getResourceFromRoute` بـregex مفردة
فيسقط الشروط المركّبة (`route === 'a' || route === 'b'` / `|| route.startsWith(...)`) إلى `unknown`.
صار يقرأ كل سطر `return 'res'` ويجمع شروطه بالترتيب (نفس ترتيب دالتهم). النتيجة بعد التوليد:
`technician-commissions` ← `employees` · `marketing-audience` ← `marketing` ·
`transfer-create/delete/breakdown` ← `transfers` (كانت `unknown` ⇒ 403 لصاحب الصلاحية الصحيحة).

**الدليل:** `AUDIT/harness/sales-ops-parity.js` — 76 نداءً على النظامين وثمانية أقسام صفوف
(`devices` 6 · `sales` 4 · `cash_ledger` 7 · `loyalty_transactions` 2 · `sales_commissions` 9 ·
`audit_log` 3 · `tombstones` 6 · `technician_commissions` 6). الملف:
`AUDIT/evidence/scenarios/sales-ops.json` — `differingSections: []` · `differingResponses: []` ·
`statusMismatches: []`.

**البوابة:** `tests/sales-ops.test.js` — 10 اختبارات (`t-SOP-1..10`). العدد المعلَن في `t59` رُفع إلى **688**.

### المسارات المتنوعة — 23 مسارًا (db.js:3716 · 3906 · 4386 · 4562 · 5810 · 6237 · 10020 · 10068 · 13965 · 14042 · 15658 · 18253-18326 · 23163 · 23610 · 23921 · 26457 · 29050 · 33109 · 33313)

| المسار | الأثر المقيس |
| --- | --- |
| `GET system-info` | نسخة `V 2.1` + حجم القاعدة + آخر نسخة احتياطية وعددها (`.db`/`.temo` في `backups/daily`، `backups/manual`، `backups`) + `stats{devices,sales(completed),clients}`؛ متاح لأي جلسة (بوّابة PRE_GATE) |
| `POST clear-all-data` | مدير فقط (403)، تأكيد لفظي «حذف جميع البيانات»، نسخة إجبارية `pre-wipe` مع `BACKUP_CREATED`، مسح كل الجداول إلا قائمة KEEP + جداول الدخول `auth_*`، `applying=1` حول المسح، تصفير `invoice_counters`/`transfer_wallets`، حذف `sync_state`/`notification_counts`، `wal_checkpoint(TRUNCATE)` + `VACUUM`، تدقيق `ALL_DATA_CLEARED` |
| `POST auth/verify-admin` | 400 «أدخل اسم المستخدم وكلمة المرور» · 401 «بيانات المدير غير صحيحة أو المستخدم ليس مديراً» · نجاح `{success,isAdmin}`؛ معفى من فحص الصلاحية (أداة الكاشير) |
| `GET global-device-search` | 3 أحرف على الأقل (400)، بحث `imei1/imei2/model` داخل نطاق الرؤية، المطابق حرفيًا أولًا ثم `id DESC`، حد 20، مع `warehouse_display_name` |
| `POST quick-add` | `model_required` 400 · IMEI مكرر (غير المباع/المؤرشف) 409 · `short_code` تلقائي 1000–4999 أو يدوي مكرر 409 · الماركة الافتراضية `Android` + `autoSellPrice` + `ownWarehouseId` |
| `GET sales-general-feed` | اتحاد رباعي (أجهزة · إكسسوار sale/return · بنود صيانة `type='part'` مع تكلفة حركة الصرف · `repair_parts_pos_sales`) بالربح والمرتجع، فلاتر type/status/search/from/to وترقيم 1..500 |
| `POST delete-device` | `invalid_id` 400 · 404 `device_not_found` · مباع/محجوز 400 · عليه مبيعات ← أرشفة + `DEVICE_ARCHIVED_INSTEAD_OF_DELETE` · نظيف ← فصل `purchases` + حذف بشواهد + `DEVICE_DELETED_FROM_INVENTORY` |
| `DELETE device/:id` | أرشيف فقط (`only_archived_can_be_deleted`)، مرفوض مع مبيعات، وإلا حذف بشواهد + `DEVICE_DELETED` |
| `GET cash-ledger` | نطاق فرع الجهاز + `user_id`/`current` + `wallet_id` + `from`/`to` + `after` + `limit`؛ `client_id` يدمج `safe_transactions` (client_payment) مع `cash_ledger` |
| `POST cash-ledger` | مبلغ > 0، محفظة محقَّقة/افتراضية، `category='ربح صافي'` مع `kind='in'` يكتب `safe_transactions` deposit (`cash_ledger_profit`) |
| `POST branches/set-device` | مدير فقط؛ تحقق الفرع (404/موقوف 400)؛ نفس الفرع `changed:false`؛ نسخة `pre-join` إجبارية عند وجود بيانات على الفرع 1 + `BACKUP_CREATED`؛ `restampOwnedRows` + `seedBranchIdRanges` + عدّادات ومخازن الفرع الجديد + `BRANCH_DEVICE_SET` |
| `POST shop-email/snooze` | مدير فقط؛ تأجيل 14 يومًا في `settings` + `SHOP_EMAIL_NOTICE_SNOOZED` |
| `POST reminders-add/update/complete/delete` | إلزام title/date، تحديث جزئي مع 404 `not_found`، إكمال يضبط `completed_at`، حذف بلا 404 |
| `GET users/active` | عام (شاشة الدخول)؛ حتى 5 نشطين من فرع الجهاز مرتبين بآخر دخول |
| `GET invoice-counters` | عدّادات الفرع مرتبة بالنوع |
| `POST repair-track/enable` | مدير فقط؛ `provisioned` من توكن المزامنة وإلا رسالة عدم ضبط الوسيط |
| `POST assets-add` | تحقق كامل (اسم/مخزن/قيمة/نوع اقتناء)، مخزن `fixed_assets` فقط، محفظة صالحة، حارس رصيد الخزنة، أصل في `accessories` + حركة `adjustment` (`asset_acquisition`) + شراء ← `safe_transactions` withdrawal `asset_purchase` + `FIXED_ASSET_CREATED` |
| `GET marketing-audience` | توحيد الهواتف بملف الدولة، دمج العملاء/المبيعات/الصيانة/الإكسسوار/القطع، `registered` و`sources` وآخر نشاط، ترتيب بالأحدث، `skippedInvalid` |
| `POST buy-device-from-customer` | تحقق كامل، تكرار IMEI/IMEI2 409، إنشاء/إعادة استخدام عميل عند `save_as_client`، جهاز `customer_purchase` + `purchases` + `cash_ledger` out `pos_purchase` + مرفقات + `CUSTOMER_DEVICE_PURCHASE` |
| `POST trade-in-device` | تحقق كامل، جهاز `trade_in` + `purchases` (`trade_in`, `paid_now=0`) بلا حركة درج + `TRADE_IN_DEVICE` |

**إصلاحات مقيسة مع المجموعة:**
- **بوّابة الصلاحيات:** `AUTHZ_SKIP` يعفي `auth/verify` · `auth/verify-admin` · `session/keepalive` ·
  `users/update-login` · `users/active` · `system-info` · `clear-all-data` (إعفاءات الأصل `db.js:4179-4187`
  وبوّابة PRE_GATE) — بلاها كان الكاشير يُرفض 403 في `auth/verify-admin`، و`users/active` أُضيف إلى
  `PUBLIC_ALWAYS` (شاشة الدخول تناديها قبل أي جلسة).
- **زرع العدّادات:** `SliceBackend.provision()` صار يزرع 9 عدّادات كالأصل (أُضيفت `repair REP-` ·
  `stocktake ST-` · `held H-` · `held_purchase HP-` — ترحيلات 30/44/185). تبعه تحديث توقعات
  `devices.test.js` (t46) و`returns.test.js` (t26) و`repairs-read.test.js` (تحديث عدّاد repair).
- **أخطاء 500:** `_fail(msg, 500)` يرمي `Error` عاديًا ليخرج `{error}` بحالة 500 كما الأصل (لا 400).
- **تدقيق النسخ:** `BACKUP_CREATED` يُسجَّل قبل `pre-join` و`pre-wipe` مثل `createBackup` عند الأصل.

**الدليل:** `AUDIT/harness/misc-ops-parity.js` — 90 نداءً على النظامين و12 قسم صفوف
(`devices` · `purchases` · `sales` · `clients` · `cash_ledger` · `safe_transactions` · `accessories` ·
`accessory_movements` · `reminders` · `audit_log` · `tombstones` · `invoice_counters` · `sync_control`)
+ 6 فحوص بعد المسح. الملف: `AUDIT/evidence/scenarios/misc-ops.json` —
`differingSections: []` · `differingResponses: []` · `postWipeDiffs: []` · `statusMismatches: []`.
الفروق المعلنة في `declaredNotes` (حجم ملف القاعدة · `id` صفوف العدّادات المزروعة · مسار النسخة ·
جداول `auth_*` و`sync_id_blocks` عند المسح · قراءة `auth_users` بدل `users` · لا تسجيل سحابي في
`repair-track/enable`).

**البوابة:** `tests/misc-ops.test.js` — 16 اختبارًا (`m01..m16`). العدد المعلَن في `t59` رُفع إلى **704**.

### الصيانة — كل الكتابات (db.js:34635-39234)

| المسار | الأثر المقيس |
| --- | --- |
| `POST repairs` | صفّ + باركود + `scan_code` + `public_token` + عربون في `repair_payments` + تاريخ حالة + حدث؛ تكرار IMEI مفتوح ⇒ 409 |
| `POST repairs-batch` | N تذكرة + `group_no` + عربون واحد؛ كلها أو لا شيء |
| `POST repairs/attachments` | استبدال المصفوفة بالحارس نفسه |
| `PUT repairs/:id` | تعديل الحقول مع حارس الحالة النهائية (واستثناء النتيجة وحدها) وربط العميل |
| `DELETE repairs/:id` | أدمن فقط؛ عكس المدفوعات المرحّلة، إعادة القطع، معالجة العمولات، كاسكيد للتعديلات |
| `POST repairs/:id/payments` | تصنيف deposit/partial/final، سقف المتبقي، نقاط الولاء، أحداث |
| `POST repairs/client-batch-payment` | معاملة واحدة لكل التذاكر، أو لا شيء |
| `PUT repairs/:id/total_cost` | خصم نسبة/مبلغ؛ رفض الإجمالي تحت المحصّل |
| `POST repairs/:id/events` | ملاحظة مع قفل اليوم |
| `PUT repairs/:id/status` | ماكينة حالات، إلغاء بمرحلتين، فاتورة `REP-`، استهلاك/فك حجز القطع، عمولة الفني (commission + target)، استرداد |
| `POST repairs/close-day` | تقفيلة + ترحيل كل محفظة + استرداد التمويل + `parts_cost` |
| `POST repairs/open-day` | عكس حركات التقفيلة + تعليم `reopened_*` |
| `POST repairs/shift/close` · `shift-fund` · `shift-expense` · `shift-supplier-payment` · `pay-tech-commission` | كلها بمرجع `repair_shift`، وتخصم من درج الصيانة |
| `POST repair-part-sale` | خصم محروس، حركة `pos_sale`، قيد درج (مع تقسيم المحافظ)، ضريبة، عمولة بائع، نقاط، idempotency برقم الفاتورة — ومن الجولة 18: البيع للمورد (`supplierSaleLedger`) والتحقق الكامل والبائع والملاحظة |

**الدليل:** `AUDIT/harness/repair-writes-parity.js` — نفس الطلبات على `D:/elos-full/db.js`
وعلى موزِّعنا، وثمانية أقسام صفوف متطابقة حرفيًا: التذكرة، الدفعات، الفاتورة،
العمولة، القطعة، الخزنة، التقفيلة، وبيع قطعة الغيار. الملف الناتج:
`AUDIT/evidence/scenarios/repair-writes.json` — `differing sections: none`.
التشغيل: `cd AUDIT && NODE_PATH="D:/ELOS_Data/node_modules" "C:/laragon/bin/nodejs/node-v22/node.exe" harness/repair-writes-parity.js`.

**البوابة:** `npm test` ⇒ **637/637 ناجح** (بعد 9 اختبارات صيانة جديدة في
`tests/repairs-write.test.js`).

**المندوبون:** الريندرر لم يُمسّ (207/207). ت64/ت70 يظلان أخضر.

---

## العدّ الحالي (مولَّد)

| البند | العدد |
| --- | --- |
| مسارات تناديها الشجرة | 382 |
| نسجّلها | **350** |
| لا نسجّلها | **32** |
| — لم تُنفَّذ بعد | 0 |
| — محجوبة على خدمة خارجية | 23 |
| — ليست مسارًا أصلًا (طباعة/تصدير) | 9 |

الأرقام من `docs/route-reconciliation.md` (مولَّد، لا يُحرَّر باليد).

---

## الخطوة التالية — بالترتيب

1. ✅ **الأقساط (9 مسارات)** — أُغلقت أعلاه.
2. ✅ **المصروفات (5)** — أُغلقت أعلاه.
3. ✅ **المشتريات (12 مسارًا)** — أُغلقت أعلاه.
4. ✅ **التحويلات والبنوك (19 مسارًا)** — أُغلقت أعلاه.
5. ✅ **المتفرقات المالية والإدارة والكتابات المتنوعة (23 مسارًا)** — أُغلقت أعلاه
   (منها `trade-in-device` · `buy-device-from-customer` · `sales-general-feed` · `cash-ledger` ·
   `users/active` · `system-info` · `invoice-counters` · `clear-all-data` · `branches/set-device` ·
   `auth/verify-admin` · `repair-track/enable` · `assets-add` · `quick-add` · `delete-device` ·
   `global-device-search` · `device` · `marketing-audience` · `shop-email/snooze` · `reminders-*`).
6. ✅ **سجل الصنف والفواتير (مساران)** — أُغلق أعلاه.
7. ✅ **الفاتورة المعلّقة — العقد الكامل + حارس الخصم** — أُغلقت أعلاه (مع توسيع ماسح القوالب).
8. ✅ **الشراء من البائع — معلّقات الشراء كاملة** (`db/held-purchases.js`) — أُغلق أعلاه
   (إنشاء/قائمة/تفاصيل/سياق/دفع واستلام/إلغاء + الدرج والخزنة وإشعارات المالك).
9. ✅ **تقفيل الشفت الكبير — `POST shift-close`** (db.js:20004-21200) — أُغلق أعلاه
   (`src/backend/shift-close.js` + الحراس + حارس الرصيد السالب + الختم و`user_shifts`).
10. ✅ **نقطة البيع — `POST pos-checkout`** (db.js:7666-7945) — أُغلق أعلاه،
    ومعَه نُقل `supplierSaleLedger` (دفتر بيع المورد). **لم تُنفَّذ بعد: 0.**
11. ✅ **بيع قطعة الغيار من نقطة البيع — `POST repair-part-sale` + البيع للمورد**
    (db.js:27525-27813) — أُغلق أعلاه (نقل حرفي + `supplierSaleLedger` + 5 اختبارات + تكافؤ 20 نداءً).
12. **الخطوة التالية:** مراجعة مسارات المرتجع/التعديل للمورد مقابل `supplierSaleLedger`/
    `supplierSaleEditAdjust` · ثم المزامنة السحابية الحقيقية End-to-End (لا 503) · فتح
    الشاشات واختبار الواجهات وسير العمل والطباعة والسكانر · الهوية والصلاحيات ونقل الأجهزة
    (أُضيف `branches/set-device`).

**قاعدة الاستئناف:** لكل مجموعة — مرجع `db.js`، ثم اختبار أثر في قاعدة البيانات،
ثم سكربت تكافؤ على النظامين، ثم Commit، ثم التالي.

---

## قيود مقيسة تبقى مسجَّلة

- `repair-part-sale` أُغلق في الجولة 18 (كان يرفض `supplier_id` برسالة «غير مدعوم بعد»)
  والآن يقيّد على دفتر المورد عبر `supplierSaleLedger` — تكافؤ 20 نداءً وحالة متطابقة.
- رفضان صريحان آخران مسجَّلان خارج دفتر المورد: `devices.js:276` («البيع الآجل غير مدعوم بعد»
  في مسار أجهزة) و`returns.js:341/734` («السحب من الخزنة غير مدعوم بعد» عند عجز الدرج) —
  يُراجعان مقابل المرجع في الجولات القادمة، وليسا صمتًا ولا صفرًا.
- التزامن السحابي (`api/sync/*`, `branch-requests/*`, `cloud-backup/*`) محجوب
  بالتصميم على 503 كما هو مسجَّل.
