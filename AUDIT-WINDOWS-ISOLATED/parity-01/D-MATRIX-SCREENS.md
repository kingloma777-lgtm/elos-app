# D — مصفوفة التكافؤ: مستوى الشاشات

> مُولَّد آليًا من `screens.json` و`routes.json`. كل رقم مقروء من الشجرة نفسها، لا من تقدير.
> «موصول» = المسار مسجَّل في `src/main/elos-db.js`. التسمية `EXACT_MATCH` هنا تعني **تغطية مسارات كاملة فقط**، ولا تعني تطابقًا بصريًا أو سلوكيًا — انظر العمود الأخير.

## المحصلة

| البند | العدد |
|---|---|
| شاشات HTML على القرص | 49 |
| منها تنادي مسارات | 41 |
| بلا أي نداء مسار (شِل/دخول/تفعيل) | 8 |
| مسارات متمايزة تناديها الشجرة | 307 |
| مسجَّل في الجديد | 105 |
| شاشات مكتملة التوصيل (100%) | 1 |
| شاشات نصفها فأكثر | 26 |
| شاشات أقل من النصف | 14 |

## الجدول

| ID | الشاشة | مسارات | موصول | التغطية | الحالة | ملاحظة الدليل |
|---|---|---|---|---|---|---|
| S-01 | `pos.html` | 61 | 36 | 59% | PARTIAL | 25 مسارًا غير مسجَّل (501) |
| S-02 | `reports.html` | 52 | 47 | 90% | PARTIAL | 5 مسارًا غير مسجَّل (501) |
| S-03 | `repairs.html` | 42 | 16 | 38% | PARTIAL | 26 مسارًا غير مسجَّل (501) |
| S-04 | `safe.html` | 37 | 13 | 35% | PARTIAL | 24 مسارًا غير مسجَّل (501) |
| S-05 | `employees.html` | 33 | 8 | 24% | PARTIAL | 25 مسارًا غير مسجَّل (501) |
| S-06 | `inventory.html` | 31 | 15 | 48% | PARTIAL | 16 مسارًا غير مسجَّل (501) |
| S-07 | `settings.html` | 30 | 12 | 40% | PARTIAL | 18 مسارًا غير مسجَّل (501) |
| S-08 | `transfers.html` | 30 | 10 | 33% | PARTIAL | 20 مسارًا غير مسجَّل (501) |
| S-09 | `expenses.html` | 26 | 10 | 38% | PARTIAL | 16 مسارًا غير مسجَّل (501) |
| S-10 | `purchases.html` | 26 | 14 | 54% | PARTIAL | 12 مسارًا غير مسجَّل (501) |
| S-11 | `clients.html` | 25 | 14 | 56% | PARTIAL | 11 مسارًا غير مسجَّل (501) |
| S-12 | `app.html` | 23 | 18 | 78% | PARTIAL | 5 مسارًا غير مسجَّل (501) |
| S-13 | `installments.html` | 23 | 12 | 52% | PARTIAL | 11 مسارًا غير مسجَّل (501) |
| S-14 | `pages/home.html` | 21 | 20 | 95% | PARTIAL | 1 مسارًا غير مسجَّل (501) |
| S-15 | `suppliers.html` | 20 | 10 | 50% | PARTIAL | 10 مسارًا غير مسجَّل (501) |
| S-16 | `users.html` | 18 | 14 | 78% | PARTIAL | 4 مسارًا غير مسجَّل (501) |
| S-17 | `item-purchases.html` | 16 | 9 | 56% | PARTIAL | 7 مسارًا غير مسجَّل (501) |
| S-18 | `sales.html` | 16 | 11 | 69% | PARTIAL | 5 مسارًا غير مسجَّل (501) |
| S-19 | `repair-parts-sales.html` | 15 | 11 | 73% | PARTIAL | 4 مسارًا غير مسجَّل (501) |
| S-20 | `warehouse-accessories.html` | 15 | 9 | 60% | PARTIAL | 6 مسارًا غير مسجَّل (501) |
| S-21 | `pages/partners.html` | 15 | 3 | 20% | PARTIAL | 12 مسارًا غير مسجَّل (501) |
| S-22 | `accessory-sales.html` | 14 | 11 | 79% | PARTIAL | 3 مسارًا غير مسجَّل (501) |
| S-23 | `repair-parts.html` | 14 | 8 | 57% | PARTIAL | 6 مسارًا غير مسجَّل (501) |
| S-24 | `sales-general.html` | 11 | 8 | 73% | PARTIAL | 3 مسارًا غير مسجَّل (501) |
| S-25 | `general-accounts.html` | 10 | 8 | 80% | PARTIAL | 2 مسارًا غير مسجَّل (501) |
| S-26 | `purchases-general.html` | 10 | 7 | 70% | PARTIAL | 3 مسارًا غير مسجَّل (501) |
| S-27 | `warehouse-assets.html` | 10 | 8 | 80% | PARTIAL | 2 مسارًا غير مسجَّل (501) |
| S-28 | `archive.html` | 9 | 7 | 78% | PARTIAL | 2 مسارًا غير مسجَّل (501) |
| S-29 | `network-setup.html` | 9 | 4 | 44% | PARTIAL | 5 مسارًا غير مسجَّل (501) |
| S-30 | `stocktake.html` | 9 | 7 | 78% | PARTIAL | 2 مسارًا غير مسجَّل (501) |
| S-31 | `blacklist.html` | 8 | 6 | 75% | PARTIAL | 2 مسارًا غير مسجَّل (501) |
| S-32 | `damaged-items.html` | 8 | 7 | 88% | PARTIAL | 1 مسارًا غير مسجَّل (501) |
| S-33 | `warehouses.html` | 7 | 6 | 86% | PARTIAL | 1 مسارًا غير مسجَّل (501) |
| S-34 | `pages/marketing.html` | 6 | 2 | 33% | PARTIAL | 4 مسارًا غير مسجَّل (501) |
| S-35 | `pages/reminders.html` | 5 | 1 | 20% | PARTIAL | 4 مسارًا غير مسجَّل (501) |
| S-36 | `pages/shortages.html` | 5 | 1 | 20% | PARTIAL | 4 مسارًا غير مسجَّل (501) |
| S-37 | `pages/debts.html` | 3 | 0 | 0% | MISSING | 3 مسارًا غير مسجَّل (501) |
| S-38 | `first-setup.html` | 2 | 1 | 50% | PARTIAL | 1 مسارًا غير مسجَّل (501) |
| S-39 | `pricing-margin-report.html` | 2 | 1 | 50% | PARTIAL | 1 مسارًا غير مسجَّل (501) |
| S-40 | `scanner-settings.html` | 1 | 1 | 100% | EXACT_MATCH | كل مسار مسجَّل — لم يُختبر سلوكه بعد |
| S-41 | `pages/blacklist.html` | 1 | 0 | 0% | MISSING | 1 مسارًا غير مسجَّل (501) |

## الشاشات بلا نداءات مسار

- `already-running.html`
- `help.html`
- `license.html`
- `login.html`
- `transfer.html`
- `pages/accessories.html`
- `pages/branch-transfers.html`
- `pages/branches.html`

هذه لا تُقاس بتغطية المسارات: الشِل (`app.html`) والدخول والتفعيل وشاشات ثابتة.

## تغطية المسارات الخام

| البند | العدد |
|---|---|
| مسارات الأصل المتمايزة (من `db.js`) | 389 |
| مداخل الطريقة عندهم | 462 |
| بوادئ ديناميكية (`route.startsWith`) | 47 |
| مطابق كامل (نفس المسار ونفس الطريقة) | 73 |
| فرق طريقة (مسار موجود، كتابة ناقصة) | 18 |
| ناقص تمامًا | 298 |
| زائد في الجديد | 14 |
| **نسبة التغطية بالمسار+الطريقة** | **18.8%** |