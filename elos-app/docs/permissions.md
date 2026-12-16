# الصلاحيات — ما يفحصه كودهم فعلًا

هذا المستند **مُولَّد**، لا مكتوب: `node tools/authz-map.js --write`.
كل صفٍّ مقروء من كتلة في شجرتهم — `db/middleware.js` و`renderer/spa/app.js`
و`renderer/app.html` — بأرقام أسطر، لا من الذاكرة.

## المحصلة

| البند | العدد |
|---|---|
| **نصوص الصلاحيات — موارد** | **25** |
| مفاتيح صفحات (`pages.includes('x.html')`) | 16 |
| **الإجمالي المفحوص** | **41** |
| قدرات (`permissions.capabilities.*` — حقول لا موارد) | 10 |
| شبه-موارد داخلية (`unknown` · `session` · `setup` · `auth`) | 4 |
| مداخل السجل الصريح `ROUTE_AUTHZ` | 188 |
| منها مرتبط بالجلسة وحدها (`SESSION_SCOPED`) | 5 |
| قواعد بوادئ في `getResourceFromRoute` | 76 |
| عناصر شريط التنقّل | 39 |
| منها بلا صلاحية (ظاهر للجميع بالبناء) | 1 |

**العدّ: 25 موردًا و16 مفتاح صفحة — 41 نصًّا يفحصه كودهم.**
و`*` محرف بدل لا نصّ: `resources['*']` يعني كل الموارد، و`pages: ['*']`
تعني كل الصفحات. لا يُعدّ، ولا يمنحه إلا دور المالك.

## النموذج في سطرين

عندهم **لا** قائمة أسماء صلاحيات مسطّحة. `user.permissions` كائن واحد:

```js
{
  homePage: 'pos.html',
  pages: ['pos.html', 'clients.html'],            // مفاتيح صفحات
  resources: { sales: { read: true, write: true, delete: true } },
  capabilities: { canViewCash: false, maxDiscountPercent: 0 }
}
```

والفحص في مكانين لا ثالث لهما:

- `spa/router.js:357` `checkPermissions(required)` — `resources[perm].read` أو `resources['*']`.
- `db/middleware.js:725` `hasPermission(session, resource, action)` — نفس الكائن، لكن `[action]` لا `read` دائمًا.

فـ«نصّ الصلاحية» = **مفتاح** في `resources` (أو مفتاح صفحة في `pages`). لا شيء غيره.

## جدول الموارد

| # | المورد | يُفحص في | مسارات السجل | عناصر الشريط | يمنحه |
|---|---|---|---|---|---|
| 1 | `accessories` | middleware.js:185 · middleware.js:165 | 4 | accessories, storage-accessories, storage-assets | admin (`*`) · cashier · viewer |
| 2 | `analytics` | middleware.js:185 · middleware.js:165 | — | — | admin (`*`) · viewer |
| 3 | `archive` | app.html:1751 | — | — | admin (`*`) |
| 4 | `blacklist` | middleware.js:185 · middleware.js:165 | — | — | admin (`*`) · cashier |
| 5 | `cash_ledger` | middleware.js:185 · middleware.js:165 | 34 | safe, expenses | admin (`*`) · cashier · viewer |
| 6 | `clients` | middleware.js:185 · middleware.js:165 | 7 | debts | admin (`*`) · cashier · viewer |
| 7 | `dashboard` | middleware.js:185 · middleware.js:165 | 7 | — | admin (`*`) · cashier · viewer |
| 8 | `devices` | middleware.js:185 · middleware.js:165 | 5 | — | admin (`*`) · cashier · viewer |
| 9 | `employees` | middleware.js:277 · middleware.js:627 | 3 | employees | admin (`*`) |
| 10 | `expenses` | middleware.js:185 · middleware.js:165 | 6 | — | admin (`*`) · cashier · viewer |
| 11 | `inventory` | middleware.js:185 · middleware.js:165 | 28 | inventory, repair-parts, damaged-items, storage-devices, branch-transfers, archive, stocktake, shortages | admin (`*`) · cashier · viewer |
| 12 | `marketing` | middleware.js:627 · spa/app.js:260 | — | marketing | admin (`*`) |
| 13 | `partners` | middleware.js:185 · middleware.js:165 | 13 | partners | admin (`*`) · viewer |
| 14 | `purchases` | middleware.js:185 · middleware.js:165 | 22 | purchases, purchases-general, accessory-purchases, repair-parts-purchases | admin (`*`) · cashier · viewer |
| 15 | `reminders` | middleware.js:185 · middleware.js:165 | — | — | admin (`*`) · cashier |
| 16 | `repair_parts` | middleware.js:627 | — | — | admin (`*`) |
| 17 | `repairs` | middleware.js:185 · middleware.js:165 | 7 | repair-parts-sales, repairs | admin (`*`) · cashier |
| 18 | `reports` | middleware.js:185 · middleware.js:165 | 9 | reports | admin (`*`) · viewer |
| 19 | `safe` | app.html:1720 · app.html:1721 | — | — | admin (`*`) |
| 20 | `sales` | middleware.js:185 · middleware.js:165 | 25 | pos, sales, sales-general, accessory-sales, installments | admin (`*`) · cashier · viewer |
| 21 | `settings` | middleware.js:185 · middleware.js:165 | 32 | settings, branches | admin (`*`) · cashier · viewer |
| 22 | `suppliers` | middleware.js:185 · middleware.js:165 | 8 | suppliers | admin (`*`) · viewer |
| 23 | `transfers` | middleware.js:185 · middleware.js:165 | 8 | transfers | admin (`*`) · cashier |
| 24 | `users` | middleware.js:277 · middleware.js:627 | 3 | users | admin (`*`) |
| 25 | `warehouses` | middleware.js:185 · middleware.js:165 | — | warehouses | admin (`*`) · cashier · viewer |

## مفاتيح الصفحات

`pages` قائمة مفاتيح ملفات، لا مسارات. `spa/app.js:644` ينبّه أن
`index.html` و`cash.html` **ليس لهما ملف** — المفتاح باقٍ لأن تغييره
يكسر صلاحيات كل مستخدم قائم.

| # | المفتاح | الصفحة التي يحكمها |
|---|---|---|
| 1 | `cash.html` | safe, expenses, general-accounts |
| 2 | `clients.html` | clients, marketing, debts |
| 3 | `employees.html` | employees |
| 4 | `index.html` | home |
| 5 | `inventory.html` | inventory, warehouses, accessories, repair-parts, storage-assets, stocktake, damaged-items, archive, branch-transfers, shortages |
| 6 | `partners.html` | partners |
| 7 | `pos.html` | pos |
| 8 | `purchases.html` | purchases, purchases-general, accessory-purchases, repair-parts-purchases |
| 9 | `reminders.html` | reminders |
| 10 | `repairs.html` | repairs |
| 11 | `reports.html` | reports |
| 12 | `sales.html` | sales, sales-general, accessory-sales, repair-parts-sales, installments |
| 13 | `settings.html` | settings, users, branches |
| 14 | `suppliers.html` | suppliers |
| 15 | `transfers.html` | transfers |
| 16 | `users.html` | users.html |

## شبه-موارد لا تُمنح

ترجعها `getResourceFromRoute` كتصنيف داخلي، ولا يمنحها أي قالب دور:

- `auth` — الدخول والخروج (`auth/`)
- `session` — بيانات الجلسة نفسها (`SESSION_SCOPED`)
- `setup` — مسارات التنصيب (`setup/`)، و`requireAuth` يعفيها قبل فحص الصلاحية
- `unknown` — مسار غير مصنّف — يُسجَّل تحذيرًا ويُرفض لغير المالك

## الشريط: ٣٩ عنصرًا ← صلاحيتهم

العمود «الصلاحية» هو **ما يقرّره كودهم**: مورد المسار المسجّل في
`spa/app.js`، وإلا مورد صفحته في `ELOS_PERMISSION_ROUTE_MAP`، وإلا
`data-permission` على العنصر نفسه. العمود الأخير شرط **إضافي** يفحصه
`applyNavPermissions` (`spa/app.js:366`).

| # | المسار | النصّ الظاهر | الصلاحية | صفحة العائلة | شرط إضافي |
|---|---|---|---|---|---|
| 1 | `home` | الرئيسية | `dashboard` | `index.html` | — |
| 2 | `pos` | نقطة البيع | `sales` | `pos.html` | — |
| 3 | `repairs` | الصيانة | `repairs` | `repairs.html` | — |
| 4 | `transfers` | التحويلات | `transfers` | `transfers.html` | — |
| 5 | `installments` | الأقساط | `sales` | `sales.html` | — |
| 6 | `warehouses` | المخازن | `warehouses` | `inventory.html` | — |
| 7 | `inventory` | الأجهزة | `inventory` | `inventory.html` | — |
| 8 | `accessories` | الإكسسوارات | `accessories` | `inventory.html` | — |
| 9 | `repair-parts` | مخزن قطع الغيار | `inventory` | `inventory.html` | **admin** (مالك كل الموارد) |
| 10 | `storage-assets` | الأصول الثابتة | `accessories` | `inventory.html` | — |
| 11 | `stocktake` | الجرد | `inventory` | `inventory.html` | — |
| 12 | `damaged-items` | تقرير الهالك | `inventory` | `inventory.html` | — |
| 13 | `sales-general` | المبيعات العامة | `sales` | `sales.html` | — |
| 14 | `sales` | مبيعات الأجهزة | `sales` | `sales.html` | — |
| 15 | `accessory-sales` | مبيعات الإكسسوارات | `sales` | `sales.html` | — |
| 16 | `repair-parts-sales` | مبيعات قطع الغيار | `repairs` | `sales.html` | — |
| 17 | `purchases-general` | المشتريات العامة | `purchases` | `purchases.html` | — |
| 18 | `purchases` | مشتريات الأجهزة | `purchases` | `purchases.html` | — |
| 19 | `accessory-purchases` | مشتريات الإكسسوارات | `purchases` | `purchases.html` | — |
| 20 | `repair-parts-purchases` | مشتريات قطع الغيار | `purchases` | `purchases.html` | — |
| 21 | `general-accounts` | الحسابات العامة | `cash_ledger` | `cash.html` | **admin** (مالك كل الموارد) |
| 22 | `safe` | الخزينة | `cash_ledger` | `cash.html` | `safe` |
| 23 | `expenses` | المصروفات | `cash_ledger` | `cash.html` | `safe` |
| 24 | `clients` | العملاء | `clients` | `clients.html` | — |
| 25 | `marketing` | حملات واتساب | `marketing` | `clients.html` | — |
| 26 | `debts` | المديونيات | `clients` | `clients.html` | — |
| 27 | `shortages` | النواقص | `inventory` | `inventory.html` | — |
| 28 | `suppliers` | الموردين | `suppliers` | `suppliers.html` | `suppliers` |
| 29 | `employees` | الموظفين | `employees` | `employees.html` | — |
| 30 | `users` | المستخدمين | `users` | `settings.html` | — |
| 31 | `partners` | الشركاء | `partners` | `partners.html` | — |
| 32 | `branches` | الفروع | `settings` | `settings.html` | — |
| 33 | `branch-transfers` | تحويلات الفروع | `inventory` | `inventory.html` | — |
| 34 | `reports` | التقارير | `reports` | `reports.html` | — |
| 35 | `settings` | الإعدادات | `settings` | `settings.html` | — |
| 36 | `reminders` | التذكيرات | `reminders` | `reminders.html` | — |
| 37 | `archive` | الأرشيف | `inventory` | `inventory.html` | `archive` |
| 38 | `blacklist` | البلاك ليست | `blacklist` | — | — |
| 39 | `help` | دليل المستخدم | — (بلا صلاحية) | — | — |

**المحصلة: 39 عنصرًا، 38 منها لها نصّ صلاحية، 1 بلا نصّ.**

### غير مُسنَدة

عناصر لا يحمل مسارها نصًّا ولا صفحتها ولا `data-permission`:

- `help` (دليل المستخدم) — سطر app.html:1753

هذه **ليست خطأً في الخريطة**: كودهم لا يفحص لها شيئًا، فتظهر لكل
مستخدم. أسمّيها كما هي بدل أن أخمّن لها صلاحية.

## القدرات — ليست موارد

| القدرة | تُفحص في |
|---|---|
| `canDeleteRecords` | pos.js:10487 · 11330 · 11644 |
| `canEditPrices` | pos.js:10487 · 11330 · 11644 |
| `canEditSettings` | pos.js:10487 · 11330 · 11644 |
| `canExport` | pos.js:10487 · 11330 · 11644 |
| `canManageUsers` | pos.js:10487 · 11330 · 11644 |
| `canViewCash` | pos.js:10487 · 11330 · 11644 |
| `canViewCashDrawer` | pos.js:10487 · 11330 · 11644 |
| `canViewPosInvoices` | pos.js:10487 · 11330 · 11644 |
| `canViewReports` | pos.js:10487 · 11330 · 11644 |
| `maxDiscountPercent` | pos.js (حدّ الخصم) |

`canManageUsers` وأخواتها لا تُمرَّر إلى `checkPermissions` ولا إلى
`hasPermission`. الواجهة تقرأها مباشرة من `permissions.capabilities`.
لذلك لا تدخل عدّ النصوص أعلاه.

## من يوفّرها

**الخادم:** `GET /current-user-role` (`db.js:33087`) يرجّع
`{role, userId, username, permissions}`، و`permissions` من
`getUserPermissions(userId, role)` (`middleware.js:915`):
صفّ `user_permissions.permissions_json` إن وُجد، وإلا قالب الدور من
`DEFAULT_ROLE_TEMPLATES`. أي أن **الموارد والصفحات والقدرات كلها من الخادم**.

**محليًا:** لا شيء يُحسب في الواجهة. `spa/app.js:440` يقرأ
`localStorage.currentUser` كنسخة أولية، ثم `:457` يستبدلها بما يرجعه
الخادم — و«الأولوية للسيرفر» مكتوبة هناك صراحةً. ولو فشل النداء يبقى
`{username:'مستخدم', role:'admin'}` (`:472`) — وهذا سقوطٌ إلى الأعلى لا إلى الأسفل.

## ما لا تجده هنا

- لا صلاحية باسم `settings.write` أو `sales.create`. الأفعال ثلاثة فقط:
  `read` · `write` · `delete`، وتُشتق من الطريقة: `GET`→`read`،
  `DELETE`→`delete`، وما بينهما `write`.
- لا دور باسم `manager` في كودهم. الأدوار ثلاثة: `admin` · `cashier` · `viewer`.
  فمن يطلب دور «مدير» يبني على أحد القوالب الثلاثة، لا على قائمة مخترعة.
