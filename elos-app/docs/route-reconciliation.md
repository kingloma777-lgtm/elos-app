# مطابقة المسارات — ما تناديه شجرتهم، وما نسجّله

مُولَّد بـ`node tools/route-reconcile.js --write` — لا يُحرَّر باليد.
المصدر: كنس `src/renderer` بنفس كواشف t74 الثلاثة (نصّ `elos-db://`،
دالة مساعدة `api(...)`/`ownerPost(...)`، وعنوان الحلقة المحلية `${base}/route`)،
مع `artifacts/phase14/stub-report.json` لعدد نداءات الإقلاع.

## المحصلة

| البند | العدد |
|---|---|
| مسارات تناديها الشجرة | **396** |
| نسجّلها | **377** |
| لا نسجّلها | **19** |
| — لم تُنفَّذ بعد | 0 |
| — محجوبة على خدمة خارجية | 7 |
| — ليست مسارًا أصلًا (طباعة/تصدير) | 12 |
| مسارات الإقلاع على elos-db | 49 |
| منها مسجَّل | 49 |
| منها بديل (غير مسجَّل) | 0 |

> **مسارات الإقلاع كلها مسجَّلة.** البديل صفر — وهو شرط قبول S1.
> البقية (المذكورة أدناه) تُنادى من شاشات لا تُفتح عند الإقلاع.

## مسارات الإقلاع — بالترتيب التنازلي

| # | المسار | الطريقة | نداءات | الحالة |
|---|---|---|---|---|
| 1 | `license/addons` | GET | 13 | موصول |
| 2 | `settings` | GET | 8 | موصول |
| 3 | `clients` | GET | 7 | موصول |
| 4 | `sales` | GET | 7 | موصول |
| 5 | `wa-status` | GET | 7 | موصول |
| 6 | `accessory-movements` | GET | 5 | موصول |
| 7 | `api/sync/check` | POST | 5 | موصول |
| 8 | `held-invoices` | GET | 4 | موصول |
| 9 | `repair-parts-pos-sales` | GET | 4 | موصول |
| 10 | `shift-closings` | GET | 4 | موصول |
| 11 | `accessories` | GET | 3 | موصول |
| 12 | `branch-scopes` | GET | 3 | موصول |
| 13 | `branches` | GET | 3 | موصول |
| 14 | `branches/current` | GET | 3 | موصول |
| 15 | `device-brands` | GET | 3 | موصول |
| 16 | `inventory` | GET | 3 | موصول |
| 17 | `repair-parts` | GET | 3 | موصول |
| 18 | `warehouses` | GET | 3 | موصول |
| 19 | `auth/verify` | POST | 3 | موصول |
| 20 | `users/update-login` | PUT | 3 | موصول |
| 21 | `current-user-role` | GET | 2 | موصول |
| 22 | `dashboard-kpis` | GET | 2 | موصول |
| 23 | `dashboard-timeseries` | GET | 2 | موصول |
| 24 | `drawer-wallets-balance` | GET | 2 | موصول |
| 25 | `held-settings` | GET | 2 | موصول |
| 26 | `inventory-stats` | GET | 2 | موصول |
| 27 | `my-sales-target` | GET | 2 | موصول |
| 28 | `purchases` | GET | 2 | موصول |
| 29 | `repairs` | GET | 2 | موصول |
| 30 | `update-status` | GET | 2 | موصول |
| 31 | `api/network/current-config` | GET | 1 | موصول |
| 32 | `audit-log` | GET | 1 | موصول |
| 33 | `branch-requests/incoming-count` | GET | 1 | موصول |
| 34 | `clients/top` | GET | 1 | موصول |
| 35 | `dashboard-alerts` | GET | 1 | موصول |
| 36 | `health` | GET | 1 | موصول |
| 49 | `demo/status` | GET | 1 | موصول (بيانات تجريبية مملوكة) |
| 37 | `loyalty-summary` | GET | 1 | موصول |
| 38 | `main-safe-balance` | GET | 1 | موصول |
| 39 | `money-transfers` | GET | 1 | موصول |
| 40 | `reminders` | GET | 1 | موصول |
| 41 | `repair-parts-purchases` | GET | 1 | موصول |
| 42 | `repairs/kpis` | GET | 1 | موصول |
| 43 | `safe-transactions` | GET | 1 | موصول |
| 44 | `sessions` | GET | 1 | موصول |
| 45 | `shortages/summary` | GET | 1 | موصول |
| 46 | `store-requests/count` | GET | 1 | موصول |
| 47 | `users` | GET | 1 | موصول |
| 48 | `users/active` | GET | 1 | موصول |

## ما لا نسجّله — والسبب

| المسار | أول ملف يناديه | السبب |
|---|---|---|
| `auth/owner-reset/apply` | js/login-screen.js | not a route — not a route — implemented via owned-ui IPC override (resetBridge), not elos-db |
| `auth/owner-reset/request` | js/login-screen.js | not a route — not a route — implemented via owned-ui IPC override (resetBridge), not elos-db |
| `auth/owner-reset/verify` | js/login-screen.js | not a route — not a route — implemented via owned-ui IPC override (resetBridge), not elos-db |
| `cloud-backup/status` | settings-2.js | blocked on an external service — cloud backup |
| `cloud-backup/upload-now` | settings-2.js | blocked on an external service — cloud backup |
| `maintenance` | reports-people.js | not a route — not a route — probe for an endpoint their own server does not implement |
| `repair` | reports-people.js | not a route — not a route — fragment of `repair_tickets` (their probe list, no handler) |
| `repairTickets` | reports-people.js | not a route — not a route — probe for an endpoint their own server does not implement |
| `restore/cancel` | js/license-screen.js | not a route — file restore path |
| `restore/claim` | js/license-screen.js | not a route — file restore path |
| `restore/cloud-list` | settings-2.js | not a route — file restore path |
| `restore/download` | js/license-screen.js | not a route — file restore path |
| `restore/reset-confirm` | js/license-screen.js | not a route — file restore path |
| `restore/reset-request` | js/license-screen.js | not a route — file restore path |
| `sync/cloud-accuracy` | settings-2.js | blocked on an external service — cloud sync |
| `wa-campaign-action` | pages/debts.html | blocked on an external service — whatsapp |
| `wa-campaign-add` | pages/marketing.html | blocked on an external service — whatsapp |
| `wa-campaigns` | pages/marketing.html | blocked on an external service — whatsapp |
| `wa-enqueue` | pos.js | blocked on an external service — whatsapp |

## ما نسجّله ولم يُنادَ عند الإقلاع

| المسار | أول ملف يناديه |
|---|---|
| `accessories-bulk-import` | warehouse-accessories.js |
| `accessories/average-prices` | warehouse-accessories.js |
| `accessory-history` | reports-inventory.js |
| `accessory-purchases` | reports-purchases.js |
| `accessory-sale` | pos.js |
| `account-adjustment-add` | clients.html |
| `account-adjustment-delete` | clients.html |
| `api/network/configure` | network-discovery.js |
| `api/network/connected-clients` | settings.js |
| `api/network/discover` | js/license-screen.js |
| `api/network/local-ips` | network-discovery.js |
| `api/network/pairing-pin` | settings.js |
| `api/network/pairing-pin/regenerate` | settings.js |
| `api/network/test-connection` | network-discovery.js |
| `archive-device` | inventory.js |
| `assets-add` | warehouse-assets.html |
| `auth/logout` | spa/app.js |
| `auth/owner-login` | js/login-screen.js |
| `auth/verify-admin` | pos.js |
| `backup-history` | settings.js |
| `bank-accounts` | safe.js |
| `bank-accounts/sync-wallets` | safe.js |
| `blacklist` | blacklist.html |
| `branch-requests/:p/cancel` | js/branch-search.js |
| `branch-requests/:p/decline` | pages/branch-transfers.html |
| `branch-requests/create` | js/branch-search.js |
| `branch-requests/incoming` | pages/branch-transfers.html |
| `branch-requests/outgoing` | js/branch-search.js |
| `branch-scope` | spa/app.js |
| `branch-search` | js/branch-search.js |
| `branch-sync/now` | pages/branches.html |
| `branch-sync/status` | pages/branches.html |
| `branch-transfers/:p/receive` | pages/branch-transfers.html |
| `branch-transfers/in-transit` | pages/branch-transfers.html |
| `branch-transfers/incoming` | pages/branch-transfers.html |
| `branch-transfers/send` | pages/branch-transfers.html |
| `branch-transfers/send-sku` | pages/branch-transfers.html |
| `branches-delete` | pages/branches.html |
| `branches-update` | pages/branches.html |
| `branches/join` | pages/branches.html |
| `branches/join-by-code` | pages/branches.html |
| `branches/join-code` | pages/branches.html |
| `branches/join-preview` | pages/branches.html |
| `branches/join-token` | pages/branches.html |
| `branches/set-device` | pages/branches.html |
| `branches/set-sync-token` | pages/branches.html |
| `buy-device-from-customer` | pos.js |
| `cash-balance` | pos.js |
| `cash-in-shop` | safe.js |
| `cash-ledger` | pos.js |
| `check-imei` | inventory.js |
| `check-wallet-balance` | pos.js |
| `clear-all-data` | settings.js |
| `client-recent` | pos.js |
| `client-statement` | clients.html |
| `clients-add` | installments.js |
| `clients-bulk-import` | clients.js |
| `clients-delete` | clients.html |
| `clients-payment` | clients.js |
| `clients-payout` | clients.js |
| `create-backup` | settings.js |
| `damaged-items` | damaged-items.js |
| `dashboard-extra-profits` | reports-finance.js |
| `debtors` | pages/debts.html |
| `debtors/remind` | pages/debts.html |
| `delete-device` | inventory.js |
| `delete-sale` | sales.js |
| `device` | archive.html |
| `device-history` | inventory.html |
| `devices` | barcode-generator.js |
| `devices/average-prices` | inventory.js |
| `drawer-employee-advance` | pos.js |
| `edit-invoice-item` | js/invoice-edit.js |
| `employee-add` | employees.js |
| `employee-advance-add` | employees.js |
| `employee-advance-approve` | employees.js |
| `employee-advance-delete` | employees.js |
| `employee-advance-pay` | employees.js |
| `employee-advance-reject` | employees.js |
| `employee-advances` | employees.js |
| `employee-attendance` | employees.js |
| `employee-attendance-add` | employees.js |
| `employee-attendance-delete` | employees.js |
| `employee-availability` | employees.js |
| `employee-bonus-add` | employees.js |
| `employee-bonus-delete` | employees.js |
| `employee-bonuses` | employees.js |
| `employee-clock` | employees.js |
| `employee-day-summary` | employees.js |
| `employee-deduction-add` | employees.js |
| `employee-deduction-delete` | employees.js |
| `employee-deductions` | employees.js |
| `employee-delete` | employees.js |
| `employee-salaries` | employees.js |
| `employee-salary-add` | employees.js |
| `employee-salary-deduction-add` | employees.js |
| `employee-salary-deduction-delete` | employees.js |
| `employee-salary-deductions` | employees.js |
| `employee-salary-delete` | employees.js |
| `employee-salary-pay` | employees.js |
| `employee-sales-summary` | employees.js |
| `employee-statement` | employees.js |
| `employee-update` | employees.js |
| `employee-vacation-add` | employees.js |
| `employee-vacation-approve` | employees.js |
| `employee-vacation-delete` | employees.js |
| `employee-vacation-reject` | employees.js |
| `employee-vacations` | employees.js |
| `employees` | employees.js |
| `employees-basic` | expenses.js |
| `employees-stats` | employees.js |
| `expense-categories` | expenses.js |
| `expense-category-add` | expenses.js |
| `expense-category-toggle` | expenses.js |
| `expense-recurring` | expenses.js |
| `expense-recurring-generate` | expenses.js |
| `expense-recurring-update` | expenses.js |
| `expenses-list` | expenses.js |
| `expenses-summary` | expenses.js |
| `export-csv` | reports-sales.js |
| `general-accounts-summary` | general-accounts.js |
| `global-device-search` | inventory.html |
| `held-invoices/:p` | pos-held.js |
| `held-invoices/:p/cancel` | pos-held.js |
| `held-invoices/:p/claim` | pos-held.js |
| `held-invoices/:p/convert` | pos-held.js |
| `held-invoices/:p/extend` | pos-held.js |
| `held-invoices/:p/lines` | pos-held-core.js |
| `held-invoices/:p/lines/:p` | pos-held-core.js |
| `held-invoices/:p/reprice` | pos-held.js |
| `held-invoices/:p/takeover` | pos-held.js |
| `held-invoices/:p/unclaim` | pos-held.js |
| `held-invoices/legacy-import` | pos-held.js |
| `held-invoices/mark-paid-manually` | pos-held.js |
| `held-purchases/:p/cancel` | pos-held.js |
| `held-purchases/:p/context` | pos-held.js |
| `held-purchases/:p/pay` | pos-held.js |
| `installment-breakdown` | installments.js |
| `installment-create` | installments.js |
| `installment-delete` | installments.js |
| `installment-due` | installments.js |
| `installment-pay` | clients.html |
| `installment-plans` | clients.html |
| `installment-settle` | installments.js |
| `installment-stats` | installments.js |
| `installment-update` | installments.js |
| `inventory-add` | inventory.html |
| `inventory-bulk-add` | inventory.js |
| `inventory-cost-changes` | general-accounts.js |
| `inventory-group-units` | pos.js |
| `inventory-groups` | pages/branch-transfers.html |
| `inventory-locations` | js/item-location.js |
| `inventory-min-stock` | inventory.js |
| `inventory-skus-of` | inventory.js |
| `invoice` | accessory-sales.js |
| `invoice-by-code` | pos.js |
| `invoice-counters` | settings.js |
| `invoice-number/purchase` | item-purchases.js |
| `invoice-number/sale` | pos.js |
| `invoice-seller` | pos.js |
| `invoices` | pos.js |
| `item-ledger` | js/item-ledger.js |
| `item-purchases-stats` | item-purchases.js |
| `license/activate` | js/license-screen.js |
| `license/machine-id` | js/license-screen.js |
| `license/start-trial` | js/license-screen.js |
| `license/status` | js/license-screen.js |
| `license/transfer` | transfer.html |
| `license/transfer-info` | transfer.html |
| `license/trial-status` | js/license-screen.js |
| `loans-outstanding` | safe.js |
| `loyalty-adjust` | clients.html |
| `loyalty-redeem` | pos.js |
| `loyalty-transactions` | clients.html |
| `marketing-audience` | pages/marketing.html |
| `money-transfers-summary` | reports-daily.js |
| `partner-calculate-profits` | pages/partners.html |
| `partner-confirm-distribution` | pages/partners.html |
| `partner-distribution-cancel` | pages/partners.html |
| `partner-distribution-pay` | pages/partners.html |
| `partner-distributions` | pages/partners.html |
| `partner-draw-pay` | pages/partners.html |
| `partner-draws-due` | pages/partners.html |
| `partner-monthly-draw-set` | pages/partners.html |
| `partner-statement` | pages/partners.html |
| `partner-transaction-add` | pages/partners.html |
| `partner-transactions` | pages/partners.html |
| `partners` | pages/partners.html |
| `partners-add` | pages/partners.html |
| `partners-delete` | pages/partners.html |
| `partners-update` | pages/partners.html |
| `payment-wallets` | clients.html |
| `pos-checkout` | pos.js |
| `product-search` | reports-inventory.js |
| `profit-statement` | general-accounts.js |
| `purchase-add` | purchases.js |
| `purchase-attachments` | js/purchase-photos.js |
| `purchase-edit` | purchases.js |
| `purchase-invoices` | item-purchases.js |
| `purchase-orders` | pages/shortages.html |
| `purchase-orders-delete` | pages/shortages.html |
| `purchase-orders-mark-sent` | pages/shortages.html |
| `purchase-orders-save` | pages/shortages.html |
| `purchase-return` | purchases.js |
| `purchase-returns` | purchases.js |
| `purchases-feed` | purchases-general.js |
| `purchases-feed-details` | purchases-general.js |
| `qr` | repairs.js |
| `quick-add` | inventory.js |
| `reminders-add` | pages/reminders.html |
| `reminders-complete` | pages/reminders.html |
| `reminders-delete` | pages/reminders.html |
| `reminders-update` | pages/reminders.html |
| `repair-day-closings` | safe.js |
| `repair-part-history` | repair-parts.js |
| `repair-part-sale` | pos.js |
| `repair-parts-bulk-import` | repair-parts.html |
| `repair-parts-movements` | repairs.js |
| `repair-parts-purchase-return` | repairs.js |
| `repair-parts-purchase-returns` | reports-purchases.js |
| `repair-parts-sales` | repair-parts-sales.js |
| `repair-parts-sales-feed` | repair-parts-sales.js |
| `repair-parts/average-prices` | repair-parts.js |
| `repair-track/enable` | settings.js |
| `repairs-batch` | repairs.js |
| `repairs-customer-suggest` | repairs.js |
| `repairs-warranty-check` | repairs.js |
| `repairs/attachments` | repairs.js |
| `repairs/by-barcode` | repairs.js |
| `repairs/client-batch-payment` | repairs.js |
| `repairs/close-day` | repairs.js |
| `repairs/damaged-parts` | reports-daily.js |
| `repairs/day-report` | repairs.js |
| `repairs/invoices` | repairs.js |
| `repairs/open-day` | repairs.js |
| `repairs/pay-tech-commission` | repairs.js |
| `repairs/pending-commissions` | repairs.js |
| `repairs/shift-cash` | repairs.js |
| `repairs/shift-details` | repairs.js |
| `repairs/shift-expense` | repairs.js |
| `repairs/shift-fund` | repairs.js |
| `repairs/shift-supplier-payment` | repairs.js |
| `repairs/shift-suppliers` | repairs.js |
| `repairs/stats` | repairs.js |
| `reports-pricing-margin` | pricing-margin-report.html |
| `return-invoice` | js/inline-return.js |
| `return-lookup` | pos.js |
| `return-sale` | js/inline-return.js |
| `safe-balance` | clients.js |
| `safe-month-close` | safe.js |
| `safe-month-closings` | safe.js |
| `safe-month-reopen` | safe.js |
| `safe-reconciliation` | safe.js |
| `safe-report` | safe.js |
| `safe-to-drawer-transfer` | pos.js |
| `safe-transaction-add` | expenses.js |
| `safe-transaction-delete` | expenses.js |
| `safe-transaction-edit` | expenses.js |
| `safe-transaction-templates` | expenses.js |
| `safe-transactions-bulk-delete` | safe.js |
| `safe-transfer-add` | safe.js |
| `sales-commissions` | employees.js |
| `sales-general-feed` | sales-general.js |
| `sales-general-stats` | reports-daily.js |
| `sales-return-fees` | reports-finance.js |
| `sell` | inventory.js |
| `session-terminate` | users-manager.js |
| `session/keepalive` | api.js |
| `settings/first-setup` | js/first-setup-screen.js |
| `shift-close` | pos.js |
| `shop-email/snooze` | pages/home.html |
| `shortages` | pages/shortages.html |
| `shortages/catalog-search` | pages/shortages.html |
| `stocktakes` | stocktake.js |
| `stocktakes/:p` | stocktake.js |
| `stocktakes/:p/commit-counted` | stocktake.js |
| `stocktakes/:p/complete` | stocktake.js |
| `stocktakes/:p/count` | stocktake.js |
| `stocktakes/:p/items` | stocktake.js |
| `stocktakes/:p/items/:p` | stocktake.js |
| `stocktakes/:p/status` | stocktake.js |
| `stocktakes/:p/zero-uncounted` | stocktake.js |
| `store-requests` | owned-ui/store/store.js |
| `store-requests/candidates` | owned-ui/store/store.js |
| `store/items` | owned-ui/store/store.js |
| `store/photos` | owned-ui/store/store.js |
| `store/settings` | owned-ui/store/store.js |
| `store/summary` | owned-ui/store/store.js |
| `storefront/catalog` | owned-ui/store/store.js |
| `storefront/order` | owned-ui/store/store.js |
| `storefront/orders` | owned-ui/store/store.js |
| `supplier-payments` | suppliers.js |
| `supplier-sales-report` | suppliers.js |
| `supplier-transactions` | reports-core.js |
| `suppliers` | inventory.js |
| `suppliers-add` | js/supplier-picker.js |
| `suppliers-bulk-import` | suppliers.js |
| `suppliers-delete` | suppliers.js |
| `suppliers-payment` | safe.js |
| `suppliers-update` | suppliers.js |
| `system-info` | settings.js |
| `technician-commissions` | employees.js |
| `trade-in-device` | pos.js |
| `transfer-breakdown` | transfers.js |
| `transfer-create` | transfers.js |
| `transfer-delete` | transfers.js |
| `transfer-to-cash-drawer` | safe.js |
| `transfer-wallet` | transfers.js |
| `transfer-wallet-adjust` | safe.js |
| `transfer-wallet-delete` | transfers.js |
| `transfer-wallets` | safe.js |
| `transfers-close-shift` | transfers.js |
| `transfers-closing` | transfers.js |
| `transfers-closing-preview` | transfers.js |
| `transfers-closings` | transfers.js |
| `transfers-daily-report` | transfers.js |
| `transfers-deferred-debtors` | transfers.js |
| `transfers-deferred-repay` | transfers.js |
| `transfers-deferred-repay-void` | transfers.js |
| `transfers-list` | transfers.js |
| `update-device` | archive.html |
| `users/setup-admin` | js/first-setup-screen.js |
| `vat-report` | vat-report.js |
| `wallet-sms-list` | transfers.js |
| `wallet-sms-resolve` | transfers.js |
| `wallet-transactions` | safe.js |
| `warehouse-items` | reports-inventory.js |
| `warehouse-transfers/bulk` | inventory.js |
| `zakat-business-snapshot` | tax-estimator.js |
