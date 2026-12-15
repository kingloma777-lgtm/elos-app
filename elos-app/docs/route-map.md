# خريطة المسارات — من شاشتهم إلى مخططنا

مُولَّد بـ`node tools/route-map.js --write` — لا يُحرَّر باليد.
كل صفّ مقروء من كتلة معالجه في `elos-full/db.js`: الجداول من SQL نفسه،
ومفاتيح الردّ من كائن `json({…})` الحرفي. ما لم نجده مكتوبًا لم نخترعه.

## المحصلة

| البند | العدد |
|---|---|
| مسارات على `elos-db` | 46 |
| نملك كل جداولها — قابلة للتوصيل الآن | 35 |
| نملك بعضها (جدول ناقص واحد على الأقل) | 0 |
| لا نملك أي جدول من جداولها | 0 |
| بلا SQL في كتلتها (تفوّض لدالة مساعدة) | 11 |
| جداول مخططنا | 113 |
| جداول ناقصة (اتحاد) | 0 |

## الجدول — مرتّب بعدد نداءات الإقلاع تنازليًا

| # | المسار | الطريقة | نداءات الإقلاع | سطر db.js | الجداول | نملك | الحكم |
|---|---|---|---|---|---|---|---|
| 1 | `license/addons` | GET | 12 | :2936 | — | — | محجوب |
| 2 | `settings` | GET | 8 | :23945 | settings | الكل | موصول |
| 3 | `clients` | GET | 7 | :12692 | accessory_movements, cash_ledger, clients, repair_parts_pos_sales, repair_tickets, safe_transactions, sales | الكل | موصول |
| 4 | `sales` | GET | 7 | :5923 | branches, clients, devices, invoice_notes, sales, users | الكل | موصول |
| 5 | `wa-status` | GET | 7 | :28928 | — | — | محجوب |
| 6 | `accessory-movements` | GET | 5 | :29797 | accessories, accessory_movements, clients, invoice_notes, suppliers, users | الكل | موصول |
| 7 | `api/sync/check` | POST | 5 | :3573 | — | — | محجوب |
| 8 | `held-invoices` | GET | 4 | :4203 | — | — | موصول |
| 9 | `repair-parts-pos-sales` | GET | 4 | :27816 | invoice_notes, repair_parts, repair_parts_pos_sales, users | الكل | موصول |
| 10 | `shift-closings` | GET | 4 | :19735 | shift_closings | الكل | موصول |
| 11 | `accessories` | GET | 3 | :5623 | accessories, accessory_movements, warehouses | الكل | موصول |
| 12 | `auth/verify` | POST | 3 | :4341 | users | الكل | موصول |
| 13 | `branch-scopes` | GET | 3 | :16132 | branches | الكل | موصول |
| 14 | `branches` | GET | 3 | :14928 | branches | الكل | موصول |
| 15 | `branches/current` | GET | 3 | :14936 | branches | الكل | موصول |
| 16 | `device-brands` | GET | 3 | :5575 | devices | الكل | موصول |
| 17 | `inventory` | GET | 3 | :4625 | clients, device_skus, devices, sales, suppliers, users, warehouses | الكل | موصول |
| 18 | `repair-parts` | GET | 3 | :39358 | repair_parts, repair_parts_movements, repair_parts_pos_sales, repair_ticket_parts, suppliers, warehouses | الكل | موصول |
| 19 | `users/update-login` | PUT | 3 | :23251 | users | الكل | موصول |
| 20 | `warehouses` | GET | 3 | :25068 | accessories, branches, devices, repair_parts, warehouse_items, warehouses | الكل | موصول |
| 21 | `dashboard-kpis` | GET | 2 | :17718 | accessories, accessory_movements, cash_ledger, clients, devices, purchase_returns, purchases, repair_parts, repair_parts_pos_sales, repair_payments, repair_ticket_parts, repair_tickets, sales | الكل | موصول |
| 22 | `dashboard-timeseries` | GET | 2 | :17903 | accessories, accessory_movements, devices, money_transfers, repair_parts, repair_parts_pos_sales, repair_payments, repair_ticket_parts, safe_transactions, sales | الكل | موصول |
| 23 | `drawer-wallets-balance` | GET | 2 | :31876 | accessory_movements, cash_ledger, payment_wallets | الكل | موصول |
| 24 | `held-settings` | GET | 2 | :4203 | — | — | موصول |
| 25 | `inventory-stats` | GET | 2 | :5035 | devices, sales | الكل | موصول |
| 26 | `my-sales-target` | GET | 2 | :22943 | employees, users | الكل | موصول |
| 27 | `purchases` | GET | 2 | :10296 | branches, devices, payment_wallets, purchase_returns, purchases, safe_transactions, suppliers | الكل | موصول |
| 28 | `repairs` | GET | 2 | :34405 | branches, client_payment_allocations, clients, repair_day_closings, repair_payments, repair_ticket_parts, repair_tickets, safe_transactions | الكل | موصول |
| 29 | `update-status` | GET | 2 | :33066 | — | — | محجوب |
| 30 | `api/network/current-config` | GET | 1 | :3335 | — | — | محجوب |
| 31 | `audit-log` | GET | 1 | :23300 | audit_log, users | الكل | موصول |
| 32 | `branch-requests/incoming-count` | GET | 1 | :16074 | branch_item_request_replies, branch_item_requests | الكل | محجوب |
| 33 | `clients/top` | GET | 1 | :12640 | accessory_movements, clients, repair_parts_pos_sales, repair_tickets, sales | الكل | موصول |
| 34 | `current-user-role` | GET | 1 | :33087 | — | — | موصول |
| 35 | `dashboard-alerts` | GET | 1 | :18037 | clients, reminders, repair_tickets | الكل | موصول |
| 36 | `health` | GET | 1 | — | — | — | موصول |
| 37 | `loyalty-summary` | GET | 1 | :13329 | loyalty_transactions | الكل | موصول |
| 38 | `main-safe-balance` | GET | 1 | :32274 | cash_ledger, safe_transactions | الكل | موصول |
| 39 | `money-transfers` | GET | 1 | :28114 | clients, money_transfers, payment_wallets | الكل | موصول |
| 40 | `reminders` | GET | 1 | :18262 | reminders | الكل | موصول |
| 41 | `repair-parts-purchases` | GET | 1 | :39883 | repair_parts, repair_parts_movements, supplier_transactions, suppliers | الكل | موصول |
| 42 | `repairs/kpis` | GET | 1 | :33999 | repair_payments, repair_ticket_parts, repair_tickets, safe_transactions | الكل | موصول |
| 43 | `safe-transactions` | GET | 1 | :18335 | safe_transactions | الكل | موصول |
| 44 | `sessions` | GET | 1 | :4454 | — | — | موصول |
| 45 | `shortages/summary` | GET | 1 | :29452 | — | — | موصول |
| 46 | `users` | GET | 1 | :23176 | branches, employees, users | الكل | موصول |

> الجدول الغليظ = جدول لا نملكه.

## ما أُوصِل جزئيًا


## المسارات بلا SQL في كتلتها

- `wa-status` — **محجوب** — db.js:28928 يقرأ حالة عميل واتساب — لا مقابل محلي
- `update-status` — **محجوب** — db.js:33066 يقرأ حالة المُحدِّث — لا مُحدِّث عندنا

## مفاتيح الردّ كما في كتلتهم

- `license/addons` (db.js:2936) — `addons`
- `settings` (db.js:23945) — —
- `clients` (db.js:12692) — `total_clients` · `total_debt` · `debtors_count` · `total_credit` · `creditors_count` · `avg_balance` · `highest_debt` · `highest_debt_name` · `new_this_month` · `today_collected` · `high_debt_count` · `no_phone_count` · `tiers`
- `sales` (db.js:5923) — —
- `wa-status` (db.js:28928) — `ok` · `connected`
- `accessory-movements` (db.js:29797) — `categories`
- `api/sync/check` (db.js:3573) — `hasUpdates` · `updates` · `serverTimestamps` · `error`
- `held-invoices` (db.js:4203) — —
- `repair-parts-pos-sales` (db.js:27816) — `totals` · `count` · `total_sales` · `total_paid` · `total_remaining` · `total_profit` · `total_quantity`
- `shift-closings` (db.js:19735) — —
- `accessories` (db.js:5623) — `lastCode` · `itemCount` · `totalQty` · `avgPrice` · `count`
- `auth/verify` (db.js:4341) — `success` · `user` · `id` · `username` · `display_name` · `role` · `permissions` · `sessionId`
- `branch-scopes` (db.js:16132) — `isHq` · `current` · `options` · `value` · `label` · `multiBranch`
- `branches` (db.js:14928) — —
- `branches/current` (db.js:14936) — `branchId`
- `device-brands` (db.js:5575) — —
- `inventory` (db.js:4625) — —
- `repair-parts` (db.js:39358) — `totalItems` · `totalQty` · `totalCost` · `itemCount` · `avgPrice` · `count`
- `users/update-login` (db.js:23251) — `success`
- `warehouses` (db.js:25068) — —
- `dashboard-kpis` (db.js:17718) — `period` · `days` · `sales` · `count` · `revenue` · `profit` · `accessories` · `repair_parts` · `repairs` · `total` · `delivered` · `active` · `deferred` · `purchases` · `cash` · `in` · `out` · `net` · `clients` · `new` · `transfers` · `commissions` · `expenses` · `operating` · `totals` · `gross_profit` · `operating_expenses` · `avg` · `margin` · `gross_margin` · `trends` · `revenue_change_pct`
- `dashboard-timeseries` (db.js:17903) — `days`
- `drawer-wallets-balance` (db.js:31876) — `wallets` · `transactions_count` · `cash` · `mobile_wallet` · `bank`
- `held-settings` (db.js:4203) — —
- `inventory-stats` (db.js:5035) — —
- `my-sales-target` (db.js:22943) — `target` · `achieved` · `scope` · `pct`
- `purchases` (db.js:10296) — —
- `repairs` (db.js:34405) — `stamp`
- `update-status` (db.js:33066) — `updateAvailable` · `offline`
- `api/network/current-config` (db.js:3335) — `mode` · `port` · `serverIP` · `clientMode` · `isNetworkMode`
- `audit-log` (db.js:23300) — `rows` · `id` · `user_id` · `action` · `timestamp` · `details` · `username` · `display_name`
- `branch-requests/incoming-count` (db.js:16074) — `count` · `last_id`
- `clients/top` (db.js:12640) — `clients`
- `current-user-role` (db.js:33087) — `role` · `userId` · `username` · `permissions`
- `dashboard-alerts` (db.js:18037) — `checked_at`
- `health` — —
- `loyalty-summary` (db.js:13329) — `enabled` · `point_value` · `max_redeem_percent` · `min_redeem_points` · `rates` · `client_id` · `can_redeem` · `has_activity`
- `main-safe-balance` (db.js:32274) — —
- `money-transfers` (db.js:28114) — —
- `reminders` (db.js:18262) — —
- `repair-parts-purchases` (db.js:39883) — —
- `repairs/kpis` (db.js:33999) — `revenue` · `parts_cost` · `damaged_parts_loss` · `net_profit` · `repair_expenses` · `net_after_expenses` · `tickets_count` · `open_tickets` · `ready_tickets` · `tickets`
- `safe-transactions` (db.js:18335) — `transactions` · `pagination` · `total_pages` · `has_next` · `has_prev`
- `sessions` (db.js:4454) — —
- `shortages/summary` (db.js:29452) — —
- `users` (db.js:23176) — —
