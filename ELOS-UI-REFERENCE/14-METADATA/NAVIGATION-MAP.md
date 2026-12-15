# ELOS 4.2.0 — Navigation Map

Derived from `spa/app.js` route registration and `app.html` sidebar markup, verified by clicking each entry in the running original app.

| # | Route | Arabic title | Target | Mode | Permissions | Status | Screenshot folder |
|---|---|---|---|---|---|---|---|
| 1 | home | الرئيسية | pages/home.html | fragment | none | CAPTURED | 03-SCREENS/SCREEN-001-HOME |
| 2 | pos | نقطة البيع | ./pos.html | iframe | sales | CAPTURED | 03-SCREENS/SCREEN-002-POS |
| 3 | inventory | مخزون الأجهزة | ./inventory.html | iframe | inventory | CAPTURED | 03-SCREENS/SCREEN-003-INVENTORY |
| 4 | accessories | الإكسسوارات | ./warehouse-accessories.html?warehouse_id=2 | iframe | accessories | CAPTURED | 03-SCREENS/SCREEN-004-ACCESSORIES |
| 5 | storage-accessories | مخزن الإكسسوارات التخزيني | ./warehouse-accessories.html | iframe | accessories | CAPTURED | 03-SCREENS/SCREEN-005-STORAGE-ACCESSORIES |
| 6 | storage-assets | مخزن الأصول الثابتة | ./warehouse-assets.html | iframe | accessories | CAPTURED | 03-SCREENS/SCREEN-006-STORAGE-ASSETS |
| 7 | warehouses | المخازن | ./warehouses.html | iframe | warehouses | CAPTURED | 03-SCREENS/SCREEN-007-WAREHOUSES |
| 8 | repair-parts | مخزن قطع الغيار | ./repair-parts.html | iframe | inventory | CAPTURED | 03-SCREENS/SCREEN-008-REPAIR-PARTS |
| 9 | damaged-items | تقرير الهالك | ./damaged-items.html | iframe | inventory | CAPTURED | 03-SCREENS/SCREEN-009-DAMAGED-ITEMS |
| 10 | sales | المبيعات | ./sales.html | iframe | sales | CAPTURED | 03-SCREENS/SCREEN-010-SALES |
| 11 | purchases | المشتريات | ./purchases.html | iframe | purchases | CAPTURED | 03-SCREENS/SCREEN-011-PURCHASES |
| 12 | clients | العملاء | ./clients.html | iframe | none | CAPTURED | 03-SCREENS/SCREEN-012-CLIENTS |
| 13 | suppliers | الموردين | ./suppliers.html | iframe | suppliers | CAPTURED | 03-SCREENS/SCREEN-013-SUPPLIERS |
| 14 | safe | الخزينة | ./safe.html | iframe | cash_ledger | CAPTURED | 03-SCREENS/SCREEN-014-SAFE |
| 15 | expenses | المصروفات | ./expenses.html | iframe | cash_ledger | CAPTURED | 03-SCREENS/SCREEN-015-EXPENSES |
| 16 | general-accounts | الحسابات العامة | ./general-accounts.html | iframe | none | CAPTURED | 03-SCREENS/SCREEN-016-GENERAL-ACCOUNTS |
| 17 | employees | الموظفين | ./employees.html | iframe | employees | CAPTURED | 03-SCREENS/SCREEN-017-EMPLOYEES |
| 18 | users | المستخدمين | ./users.html | iframe | users | CAPTURED | 03-SCREENS/SCREEN-018-USERS |
| 19 | reports | التقارير | ./reports.html | iframe | reports | CAPTURED | 03-SCREENS/SCREEN-019-REPORTS |
| 20 | settings | الإعدادات | ./settings.html | iframe | settings | CAPTURED | 03-SCREENS/SCREEN-020-SETTINGS |
| 21 | blacklist | البلاك ليست | pages/blacklist.html | fragment | none | CAPTURED | 03-SCREENS/SCREEN-021-BLACKLIST |
| 22 | storage-devices | مخزن الأجهزة التخزيني | ./inventory.html | iframe | inventory | CAPTURED | 03-SCREENS/SCREEN-022-STORAGE-DEVICES |
| 23 | purchases-general | المشتريات العامة | ./purchases-general.html | iframe | purchases | CAPTURED | 03-SCREENS/SCREEN-023-PURCHASES-GENERAL |
| 24 | accessory-purchases | مشتريات الإكسسوارات | ./item-purchases.html?type=accessories | iframe | purchases | CAPTURED | 03-SCREENS/SCREEN-024-ACCESSORY-PURCHASES |
| 25 | repair-parts-purchases | مشتريات قطع الغيار | ./item-purchases.html?type=repair_parts | iframe | purchases | CAPTURED | 03-SCREENS/SCREEN-025-REPAIR-PARTS-PURCHASES |
| 26 | sales-general | المبيعات العامة | ./sales-general.html | iframe | sales | CAPTURED | 03-SCREENS/SCREEN-026-SALES-GENERAL |
| 27 | accessory-sales | مبيعات الإكسسوارات | ./accessory-sales.html | iframe | sales | CAPTURED | 03-SCREENS/SCREEN-027-ACCESSORY-SALES |
| 28 | repair-parts-sales | مبيعات قطع الغيار | ./repair-parts-sales.html | iframe | repairs | CAPTURED | 03-SCREENS/SCREEN-028-REPAIR-PARTS-SALES |
| 29 | reminders | التذكيرات | pages/reminders.html | fragment | none | CAPTURED | 03-SCREENS/SCREEN-029-REMINDERS |
| 30 | partners | الشركاء | pages/partners.html | fragment | partners | CAPTURED | 03-SCREENS/SCREEN-030-PARTNERS |
| 31 | branches | الفروع | pages/branches.html | fragment | settings | CAPTURED | 03-SCREENS/SCREEN-031-BRANCHES |
| 32 | branch-transfers | تحويلات الفروع | pages/branch-transfers.html | fragment | inventory | CAPTURED | 03-SCREENS/SCREEN-032-BRANCH-TRANSFERS |
| 33 | archive | الأرشيف | ./archive.html | iframe | inventory | CAPTURED | 03-SCREENS/SCREEN-033-ARCHIVE |
| 34 | help | دليل المستخدم | ./help.html | iframe | none | CAPTURED | 03-SCREENS/SCREEN-034-HELP |
| 35 | repairs | الصيانة | ./repairs.html | iframe | repairs | CAPTURED | 03-SCREENS/SCREEN-035-REPAIRS |
| 36 | transfers | التحويلات | ./transfers.html | iframe | transfers | CAPTURED | 03-SCREENS/SCREEN-036-TRANSFERS |
| 37 | installments | الأقساط | ./installments.html | iframe | sales | CAPTURED | 03-SCREENS/SCREEN-037-INSTALLMENTS |
| 38 | stocktake | الجرد | ./stocktake.html | iframe | inventory | CAPTURED | 03-SCREENS/SCREEN-038-STOCKTAKE |
| 39 | marketing | حملات واتساب | pages/marketing.html | fragment | marketing | CAPTURED | 03-SCREENS/SCREEN-039-MARKETING |
| 40 | debts | المديونيات | pages/debts.html | fragment | clients | CAPTURED | 03-SCREENS/SCREEN-040-DEBTS |
| 41 | shortages | النواقص وطلبات التوريد | pages/shortages.html | fragment | inventory | CAPTURED | 03-SCREENS/SCREEN-041-SHORTAGES |

## Shell / lifecycle windows

- `login.html` — CAPTURED
- `first-setup.html`, `license.html`, `already-running.html` — lifecycle-only, not active in the captured session

## Nested navigation

- Reports: 22 tabs captured
- Settings: 9 sidebar sections captured
- Purchases / accessory purchases / repair-parts purchases: 4 tabs each
- Safe: 5 tabs · Employees: 4 tabs · Users: 4 tabs · Reminders: 7 tab definitions (1 distinct captured after load)
- Home: 5 content tabs

## Modals and dialogs

Captured by clicking safe, non-mutating triggers on each screen; see `04-MODALS-DIALOGS/` and per-screen metadata.