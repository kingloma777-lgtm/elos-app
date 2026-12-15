# ELOS — خريطة الاعتماديات وترتيب التنفيذ

**الجولة:** `ELOS-PARITY-RECON-04` · **قراءة فقط**
**السؤال:** ما الترتيب الذي **تفرضه** الاعتماديات الفعلية، لا الترتيب الذي يبدو منطقيًا في تقرير؟

---

## 0. القاعدة الحاكمة

الترتيب أدناه مُشتق من **ثلاثة أنواع من الاعتماد** فقط، لا من تصنيف المجالات:

| نوع الاعتماد | المعنى | مثال |
|---|---|---|
| **اعتماد جدول** | العملية (ب) تقرأ جدولًا تكتبه (أ) | `installment-create` يقرأ `sales` |
| **اعتماد حساب** | العملية (ب) تحتاج صيغة رصيد تُبنى من مخرجات (أ) | `clients?stats=true` يحتاج `clientBalanceSQL` |
| **اعتماد معاملة** | (ب) يجب أن تنفَّذ في نفس المعاملة مع (أ) وإلا اختلّ الرصيد | `shift-close` مع 46 جدولًا |

**تحذير مُثبت:** الترتيب في `IMPLEMENTATION-BLUEPRINT.md` السابق كان **ترتيب مجالات** (SAFE ثم REPAIRS ثم …). هذا الترتيب **يخالف** الاعتماديات في ثلاث نقاط على الأقل، موضّحة في §4.

---

## 1. الطبقات — الترتيب الفعلي

### الطبقة 0 — الأساس (لا اعتماديات)

جداول مرجعية يقرأها الجميع ولا تكتب هي شيئًا:

| الوحدة | الجداول | لماذا أولًا |
|---|---|---|
| `settings` | `settings`, `app_settings` | كل عملية تقرأ `decimal_places` و`vat_*` و`allow_loss_sale` |
| `users` | `users`, `auth_*` | `session.branchId` يحدد كل كتابة فرعية |
| `warehouses` | `warehouses` | `warehouse_id` مفتاح أجنبي في 14 جدولًا |
| `branches` | `branches` | `branch_id` في 20+ جدولًا |
| `counters` | `invoice_counters` | `nextInvoiceNumber` تحتاجه كل فاتورة |

**لا يمكن لأي شيء أن يسبق هذه الخمس.**

### الطبقة 1 — الأصناف والمخزون

| الوحدة | الجداول | يعتمد على |
|---|---|---|
| `inventory` | `devices`, `repair_parts`, `accessories`, `damaged_items` | 0 |
| `inventory` حركات | `accessory_movements`, `repair_parts_movements` | الأصناف نفسها |

**السبب:** كل بيع وكل تذكرة صيانة وكل جرد يقرأ كمية صنف. لو نُقل البيع قبل الأصناف، سيفشل في `SELECT ... FROM devices`.

### الطبقة 2 — الأطراف

| الوحدة | الجداول | يعتمد على |
|---|---|---|
| `clients` | `clients`, `client_adjustments`, `loyalty_*` | 0 (لا يحتاج أصنافًا) |
| `suppliers` | `suppliers`, `supplier_transactions` | 0 |
| `partners` | `partners`, `partner_transactions` | 0 |

**ملاحظة:** الأطراف **لا تعتمد** على الأصناف. يمكن نقلها بالتوازي مع الطبقة 1.

### الطبقة 3 — العمليات التجارية

| الوحدة | الجداول | يعتمد على |
|---|---|---|
| `sales` | `sales`, `cash_ledger`, `payment_wallets` | 0, 1, 2 |
| `returns` | `return_invoices`, `sales` (تعديل) | 3 (بيع) |
| `purchases` | `purchases`, `purchase_invoices`, `purchase_orders` | 0, 1, 2 |
| `repairs` | `repair_tickets`, `repair_events`, `repair_parts_*` | 0, 1, 2 |

**الاعتماد الحرج:** `return-sale` **لا يمكن** أن يسبق `sell` — يعدّل صف البيع الأصلي. وكذلك `purchase-returns` قبل `purchases`.

### الطبقة 4 — المال

| الوحدة | الجداول | يعتمد على |
|---|---|---|
| `safe` | `safe_transactions`, `cash_ledger` (كتابة) | 3 |
| `wallets` | `payment_wallets`, `wallet_transactions` | 3 |
| `ledger` | `cash_ledger` | 3 |

**لماذا بعد العمليات التجارية:** `safe_transactions` يُكتب نتيجة بيع أو مصروف أو تقفيل — لا العكس.

### الطبقة 5 — الالتزامات

| الوحدة | الجداول | يعتمد على |
|---|---|---|
| `installments` | `installment_plans`, `installment_payments`, `installment_collections` | 3 (بيع), 4 (خزنة) |
| `employees` | `employees`, `employee_*`, `technician_commissions` | 3 (تذاكر), 4 |
| `notifications` | `reminders`, `whatsapp_*` | 5 (أقساط) |

**الاعتماد الحرج:** `installment-create` يحتاج `sales` و`devices` و`reminders` — الثلاثة موجودة كجداول لكن `reminders` تُكتب في الطبقة 5 نفسها، فالتسلسل داخلي.

### الطبقة 6 — التقفيل والتجميع

| الوحدة | الجداول | يعتمد على |
|---|---|---|
| `shift-close` | **46 جدولًا** | 0–5 **كلها** |
| `partners` توزيع | `partner_distributions` | 3, 4, والبيان |
| `reports` / `accounts` | قراءة فقط | كل ما سبق |
| `audit` | `audit_log` | كل ما سبق |

---

## 2. لماذا `shift-close` آخر مرحلة — بالدليل

`POST shift-close` تكتب 46 جدولًا موزّعة على 12 مجالًا:

```
shift-close
├─ 1. الدرج والخزنة     safe_transactions, shift_closings, cash_ledger,
│                        transfer_wallets, transfer_wallet_movements, wallet_sms_transfers
├─ 2. الرواتب           employee_salaries, employee_targets, employee_salary_deductions,
│                        employee_bonuses, employee_deductions, employee_advances,
│                        technician_commissions, sales_commissions     ← يعتمد على 3
├─ 3. الحضور            employee_attendance, attendance_sessions, employee_vacations
├─ 4. الموظفون          employees, users, user_permissions, user_shifts
├─ 5. الأقساط           installment_plans, installment_payments, installment_collections ← يعتمد على 6
├─ 6. المبيعات          sales, devices, accessories, repair_parts,
│                        accessory_movements, repair_parts_movements, repair_parts_pos_sales
├─ 7. المخازن           warehouses, warehouse_items, warehouse_movements, warehouse_transfers
├─ 8. الصيانة           repair_events
├─ 9. الإشعارات         reminders, whatsapp_inbound_pending, whatsapp_send_queue,
│                        whatsapp_campaigns, whatsapp_campaign_recipients
├─ 10. الأمان           device_blacklist
├─ 11. الإعداد          settings, invoice_counters
└─ 12. التدقيق          audit_log
```

**إذا نُقلت مبكرًا:** تفشل عند أول `INSERT INTO employee_salaries` أو `UPDATE installment_plans` لجدول لم يُنقل بعد — والتراجع يعيد الـ46، فيبدو النظام «لا يحفظ التقفيل» بينما السبب جدول غائب.

**قاعدة:** `shift-close` لا تُفتح إلا بعد أن تصل الطبقات 0–5 إلى `L4 DATABASE_WRITE_PRESENT`.

---

## 3. العمليات السبع التي لا تُجزَّأ

هذه يجب أن تنفَّذ في **معاملة واحدة**. تفكيكها يُنتج أرصدة غير متوازنة:

| # | العملية | الجداول | ما يختلّ لو جُزّئت |
|---|---|---:|---|
| 1 | `POST shift-close` | 46 | تقفيل بلا رواتب، أو رواتب بلا حضور |
| 2 | `POST repairs/` إضافة قطع | 13 | كمية تُخصم بلا حركة مخزنية → عجز وهمي |
| 3 | `POST return-invoice` | 10 | مرتجع بلا استرداد خزنة → رصيد مضاعف |
| 4 | `POST pos-checkout` | 9 | بيعة بلا `cash_ledger` → خزنة أقل من الواقع |
| 5 | `POST stocktakes/:id/commit-counted` | 9 | كمية معدودة بلا تسوية → جرد لا يطابق المخزون |
| 6 | `POST installment-pay/:id` | 7 | دفعة بلا `cash_ledger` → خزنة ناقصة |
| 7 | `POST suppliers-delete` | 7 | حذف مورد بلا تصفية دفتره → رصيد معلّق |

**ملاحظة عن التراجع:** في الأصل **لا كلمة `ROLLBACK` في أي من الدوال الـ128** — التراجع تلقائي عند الرمي (`db.transaction`). في الجديد `withTransaction` يكتب `ROLLBACK` صريحًا. **كلاهما ذرّي**؛ الفرق في `BEGIN IMMEDIATE` (الجديد) مقابل `BEGIN` مؤجَّل (الأصل). هذا **تحسين** لا فجوة، ويجب ألا يُلغى أثناء النقل.

---

## 4. أين يخالف ترتيب `IMPLEMENTATION-BLUEPRINT` الاعتماديات

| النقطة | الترتيب السابق | الاعتمادية الفعلية | التصحيح |
|---|---|---|---|
| 1 | SAFE قبل SALES | `safe_transactions` تُكتب **نتيجة** البيع | SALES قبل SAFE |
| 2 | REPAIRS قبل INVENTORY | التذكرة تقرأ `repair_parts.quantity` | INVENTORY قبل REPAIRS |
| 3 | EMPLOYEES قبل SALES | `technician_commissions` تُحسب من التذاكر | SALES وREPAIRS قبل EMPLOYEES |
| 4 | shift-close في المرحلة الأولى | يعتمد على 12 مجالًا | آخر مرحلة |

**السبب الجذري للانحراف:** الترتيب السابق رُتِّب بحسب **حجم المجال** (SAFE 72 دالة، REPAIRS 56) لا بحسب تدفّق البيانات. المجال الأكبر ليس الأساس.

---

## 5. الترتيب النهائي المعتمد

| # | الطبقة | الوحدات | شرط الدخول | شرط الخروج |
|---|---|---|---|---|
| 1 | الأساس | settings, users, warehouses, branches, counters | — | `L4` لكل مسار قراءة/كتابة |
| 2 | الأصناف | inventory, accessories, repair-parts | 1 | حركة مخزنية واحدة مُثبتة |
| 3 | الأطراف | clients, suppliers, partners | 1 | رصيد طرف واحد يطابق الأصل |
| 4 | العمليات | sales, returns, purchases, repairs | 2, 3 | بيعة + مرتجع + شراء + تذكرة |
| 5 | المال | safe, wallets, ledger | 4 | خزنة متوازنة بعد بيعة |
| 6 | الالتزامات | installments, employees, notifications | 4, 5 | قسط + راتب + تذكير |
| 7 | التقفيل | shift-close, distributions | 1–6 | تقفيل كامل يطابق الأصل |
| 8 | التقارير | reports, accounts, audit | 1–7 | بيان أرباح يطابق الأصل |

**الطبقتان 2 و3 متوازيتان** — لا اعتماد بينهما، ويمكن تنفيذهما بالتوازي.

---

## 6. اختبارات الاعتماد المطلوبة

| الاختبار | يثبت |
|---|---|
| تقفيل على قاعدة بها جداول الطبقات 0–3 فقط | يفشل بخطأ «جدول غير موجود»، لا بنجاح جزئي |
| بيعة ثم مرتجع في نفس الجلسة | الخزنة تعود للقيمة الابتدائية بالضبط |
| قطع غيار في تذكرة ثم إلغاء | الكمية تعود، ولا صف `repair_parts_movements` معلّق |
| جرد ثم تقفيل | `stocktake_adjustments` يظهر في التقفيل |
| قسط ثم تقفيل | `installment_payments` داخل مجموع الدرج |

**لا تُنفَّذ الآن** — هذه اختبارات مرحلة التنفيذ المعزولة (§12).
