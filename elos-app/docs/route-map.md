# خريطة المسارات — من شاشتهم إلى مخططنا

مُولَّد بـ`node tools/route-map.js --write` — لا يُحرَّر باليد.
كل صفّ مقروء من كتلة معالجه في `elos-full/db.js`: الجداول من SQL نفسه،
ومفاتيح الردّ من كائن `json({…})` الحرفي. ما لم نجده مكتوبًا لم نخترعه.

## المحصلة

| البند | العدد |
|---|---|
| مسارات على `elos-db` | 48 |
| نملك كل جداولها — قابلة للتوصيل الآن | 36 |
| نملك بعضها (جدول ناقص واحد على الأقل) | 0 |
| لا نملك أي جدول من جداولها | 0 |
| بلا SQL في كتلتها (تفوّض لدالة مساعدة) | 12 |
| جداول مخططنا | 117 |
| جداول ناقصة (اتحاد) | 0 |

## الجدول — مرتّب بعدد نداءات الإقلاع تنازليًا

| # | المسار | الطريقة | نداءات الإقلاع | سطر db.js | الجداول | نملك | الحكم |
|---|---|---|---|---|---|---|---|
| 1 | `license/addons` | GET | 13 | :2942 | — | — | موصول |
| 2 | `settings` | GET | 8 | :23984 | settings | الكل | موصول |
| 3 | `clients` | GET | 7 | :12723 | accessory_movements, cash_ledger, clients, repair_parts_pos_sales, repair_tickets, safe_transactions, sales | الكل | موصول |
| 4 | `sales` | GET | 7 | :5943 | branches, clients, devices, invoice_notes, sales, users | الكل | موصول |
| 5 | `wa-status` | GET | 7 | :28975 | — | — | موصول |
| 6 | `api/sync/check` | POST | 6 | :3579 | — | — | موصول |
| 7 | `accessory-movements` | GET | 5 | :29845 | accessories, accessory_movements, clients, invoice_notes, suppliers, users | الكل | موصول |
| 8 | `held-invoices` | GET | 4 | :4209 | — | — | موصول |
| 9 | `repair-parts-pos-sales` | GET | 4 | :27861 | invoice_notes, repair_parts, repair_parts_pos_sales, users | الكل | موصول |
| 10 | `shift-closings` | GET | 4 | :19766 | shift_closings | الكل | موصول |
| 11 | `accessories` | GET | 3 | :5643 | accessories, accessory_movements, warehouses | الكل | موصول |
| 12 | `auth/verify` | POST | 3 | :4358 | users | الكل | موصول |
| 13 | `branch-scopes` | GET | 3 | :16163 | branches | الكل | موصول |
| 14 | `branches` | GET | 3 | :14959 | branches | الكل | موصول |
| 15 | `branches/current` | GET | 3 | :14967 | branches | الكل | موصول |
| 16 | `device-brands` | GET | 3 | :5592 | devices | الكل | موصول |
| 17 | `inventory` | GET | 3 | :4642 | clients, device_skus, devices, sales, suppliers, users, warehouses | الكل | موصول |
| 18 | `repair-parts` | GET | 3 | :39434 | repair_parts, repair_parts_movements, repair_parts_pos_sales, repair_ticket_parts, suppliers, warehouses | الكل | موصول |
| 19 | `users/update-login` | PUT | 3 | :23290 | users | الكل | موصول |
| 20 | `warehouses` | GET | 3 | :25113 | accessories, branches, devices, repair_parts, warehouse_items, warehouses | الكل | موصول |
| 21 | `branch-requests/incoming-count` | GET | 2 | :16105 | branch_item_request_replies, branch_item_requests | الكل | موصول |
| 22 | `current-user-role` | GET | 2 | :33142 | — | — | موصول |
| 23 | `dashboard-kpis` | GET | 2 | :17749 | accessories, accessory_movements, cash_ledger, clients, devices, purchase_returns, purchases, repair_parts, repair_parts_pos_sales, repair_payments, repair_ticket_parts, repair_tickets, sales | الكل | موصول |
| 24 | `dashboard-timeseries` | GET | 2 | :17934 | accessories, accessory_movements, devices, money_transfers, repair_parts, repair_parts_pos_sales, repair_payments, repair_ticket_parts, safe_transactions, sales | الكل | موصول |
| 25 | `drawer-wallets-balance` | GET | 2 | :31924 | accessory_movements, cash_ledger, payment_wallets | الكل | موصول |
| 26 | `health` | GET | 2 | — | — | — | موصول |
| 49 | `demo/status` | GET | 1 | — | — | — | موصول (بيانات تجريبية مملوكة) |
| 27 | `held-settings` | GET | 2 | :4209 | — | — | موصول |
| 28 | `inventory-stats` | GET | 2 | :5052 | devices, sales | الكل | موصول |
| 29 | `my-sales-target` | GET | 2 | :22982 | employees, users | الكل | موصول |
| 30 | `purchases` | GET | 2 | :10327 | branches, devices, payment_wallets, purchase_returns, purchases, safe_transactions, suppliers | الكل | موصول |
| 31 | `repairs` | GET | 2 | :34460 | branches, client_payment_allocations, clients, repair_day_closings, repair_payments, repair_ticket_parts, repair_tickets, safe_transactions | الكل | موصول |
| 32 | `update-status` | GET | 2 | :33121 | — | — | موصول |
| 33 | `api/network/current-config` | GET | 1 | :3341 | — | — | موصول |
| 34 | `audit-log` | GET | 1 | :23339 | audit_log, users | الكل | موصول |
| 35 | `clients/top` | GET | 1 | :12671 | accessory_movements, clients, repair_parts_pos_sales, repair_tickets, sales | الكل | موصول |
| 36 | `dashboard-alerts` | GET | 1 | :18068 | clients, reminders, repair_tickets | الكل | موصول |
| 37 | `loyalty-summary` | GET | 1 | :13360 | loyalty_transactions | الكل | موصول |
| 38 | `main-safe-balance` | GET | 1 | :32322 | cash_ledger, safe_transactions | الكل | موصول |
| 39 | `money-transfers` | GET | 1 | :28159 | clients, money_transfers, payment_wallets | الكل | موصول |
| 40 | `reminders` | GET | 1 | :18293 | reminders | الكل | موصول |
| 41 | `repair-parts-purchases` | GET | 1 | :39984 | repair_parts, repair_parts_movements, supplier_transactions, suppliers | الكل | موصول |
| 42 | `repairs/kpis` | GET | 1 | :34054 | repair_payments, repair_ticket_parts, repair_tickets, safe_transactions | الكل | موصول |
| 43 | `safe-transactions` | GET | 1 | :18366 | safe_transactions | الكل | موصول |
| 44 | `sessions` | GET | 1 | :4471 | — | — | موصول |
| 45 | `shortages/summary` | GET | 1 | :29500 | — | — | موصول |
| 46 | `store-requests/count` | GET | 1 | — | — | — | موصول |
| 47 | `users` | GET | 1 | :23215 | branches, employees, users | الكل | موصول |
| 48 | `users/active` | GET | 1 | :23202 | users | الكل | موصول |

> الجدول الغليظ = جدول لا نملكه.

## ما أُوصِل جزئيًا


## المسارات بلا SQL في كتلتها

- `wa-status` — **محجوب** — db.js:28928 يقرأ حالة عميل واتساب — لا مقابل محلي
- `update-status` — **محجوب** — db.js:33066 يقرأ حالة المُحدِّث — لا مُحدِّث عندنا

## مفاتيح الردّ كما في كتلتهم

- `license/addons` (db.js:2942) — `addons`
- `settings` (db.js:23984) — —
- `clients` (db.js:12723) — `total_clients` · `total_debt` · `debtors_count` · `total_credit` · `creditors_count` · `avg_balance` · `highest_debt` · `highest_debt_name` · `new_this_month` · `today_collected` · `high_debt_count` · `no_phone_count` · `tiers`
- `sales` (db.js:5943) — —
- `wa-status` (db.js:28975) — `ok` · `connected`
- `api/sync/check` (db.js:3579) — `hasUpdates` · `updates` · `serverTimestamps` · `error`
- `accessory-movements` (db.js:29845) — `categories`
- `held-invoices` (db.js:4209) — —
- `repair-parts-pos-sales` (db.js:27861) — `totals` · `count` · `total_sales` · `total_paid` · `total_remaining` · `total_profit` · `total_quantity`
- `shift-closings` (db.js:19766) — —
- `accessories` (db.js:5643) — `lastCode` · `itemCount` · `totalQty` · `avgPrice` · `count`
- `auth/verify` (db.js:4358) — `success` · `user` · `id` · `username` · `display_name` · `role` · `permissions` · `sessionId`
- `branch-scopes` (db.js:16163) — `isHq` · `current` · `options` · `value` · `label` · `multiBranch`
- `branches` (db.js:14959) — —
- `branches/current` (db.js:14967) — `branchId`
- `device-brands` (db.js:5592) — —
- `inventory` (db.js:4642) — —
- `repair-parts` (db.js:39434) — `totalItems` · `totalQty` · `totalCost` · `itemCount` · `avgPrice` · `count`
- `users/update-login` (db.js:23290) — `success`
- `warehouses` (db.js:25113) — —
- `branch-requests/incoming-count` (db.js:16105) — `count` · `last_id`
- `current-user-role` (db.js:33142) — `role` · `userId` · `username` · `permissions`
- `dashboard-kpis` (db.js:17749) — `period` · `days` · `sales` · `count` · `revenue` · `profit` · `accessories` · `repair_parts` · `repairs` · `total` · `delivered` · `active` · `deferred` · `purchases` · `cash` · `in` · `out` · `net` · `clients` · `new` · `transfers` · `commissions` · `expenses` · `operating` · `totals` · `gross_profit` · `operating_expenses` · `avg` · `margin` · `gross_margin` · `trends` · `revenue_change_pct`
- `dashboard-timeseries` (db.js:17934) — `days`
- `drawer-wallets-balance` (db.js:31924) — `wallets` · `transactions_count` · `cash` · `mobile_wallet` · `bank`
- `health` — —
- `held-settings` (db.js:4209) — —
- `inventory-stats` (db.js:5052) — —
- `my-sales-target` (db.js:22982) — `target` · `achieved` · `scope` · `pct`
- `purchases` (db.js:10327) — —
- `repairs` (db.js:34460) — `stamp`
- `update-status` (db.js:33121) — `updateAvailable` · `offline`
- `api/network/current-config` (db.js:3341) — `mode` · `port` · `serverIP` · `clientMode` · `isNetworkMode`
- `audit-log` (db.js:23339) — `rows` · `id` · `user_id` · `action` · `timestamp` · `details` · `username` · `display_name`
- `clients/top` (db.js:12671) — `clients`
- `dashboard-alerts` (db.js:18068) — `checked_at`
- `loyalty-summary` (db.js:13360) — `enabled` · `point_value` · `max_redeem_percent` · `min_redeem_points` · `rates` · `client_id` · `can_redeem` · `has_activity`
- `main-safe-balance` (db.js:32322) — —
- `money-transfers` (db.js:28159) — —
- `reminders` (db.js:18293) — —
- `repair-parts-purchases` (db.js:39984) — —
- `repairs/kpis` (db.js:34054) — `revenue` · `parts_cost` · `damaged_parts_loss` · `net_profit` · `repair_expenses` · `net_after_expenses` · `tickets_count` · `open_tickets` · `ready_tickets` · `tickets`
- `safe-transactions` (db.js:18366) — `transactions` · `pagination` · `total_pages` · `has_next` · `has_prev`
- `sessions` (db.js:4471) — —
- `shortages/summary` (db.js:29500) — —
- `store-requests/count` — —
- `users` (db.js:23215) — —
- `users/active` (db.js:23202) — `success`
