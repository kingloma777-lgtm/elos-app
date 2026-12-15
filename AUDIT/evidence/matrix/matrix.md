| route | ref | new | same status | same shape | missing in rebuilt |
|---|---|---|---|---|---|
| `health` | 404 | 200 | **NO** | **NO** | error |
| `current-user-role` | 200 | 200 | yes | yes | — |
| `clients` | 200 | 200 | yes | yes | — |
| `inventory` | 200 | 200 | yes | yes | — |
| `devices` | 200 | 200 | yes | yes | — |
| `settings` | 200 | 200 | yes | **NO** | auditLogLastPrune, auditLogRetentionDays, autoBackup, autoPrint, companyLogo, companyName, companyShortName, confirmDelete, currency, dateFormat, installmentDefaultAdminFeePct, installmentDefaultRate, installmentEnabled, installmentLateFeePerDay, installmentMonthsOptions, lowStockAlert, loyaltyEgpPerPointAccessories, loyaltyEgpPerPointDevices, loyaltyEgpPerPointRepairs, loyaltyEnabled, loyaltyMaxRedeemPercent, loyaltyMinRedeemPoints, loyaltyPointValueEgp, migration_166_supplier_ledger_reconciled, migration_169_supplier_ledger_signs, migration_171_device_cloud_tombstones, migration_176_devices_resync, migration_179_cloud_tombstones_rescan, migration_190_inventory_codes_resync, migration_191_repair_result_resync, migration_193_missed_repair_commissions, migration_194_accessory_price_columns, migration_195_m193_branch_fix, migration_197_item_location_resync, migration_77_applied, notifications, reminderNotif, repairCommissionTiming, setupCompleted, setupDate, sounds, stockThreshold, transferCommissionRate_etisalat_cash, transferCommissionRate_instapay, transferCommissionRate_orange_cash, transferCommissionRate_other, transferCommissionRate_vodafone_cash, transferCommissionRate_we_pay, transferCommissionType, transferEnabled, whatsappAutoSend, whatsappDailyCap, whatsappEnabled, whatsappFooterText, whatsappInvoiceFormat, whatsappJitterSec, whatsappKeyword, whatsappMinDelaySec, whatsappMode, whatsappNoReplyLimit, whatsappRiskAccepted, whatsappSendWindowEnd, whatsappSendWindowStart, whatsappWarmupEnabled |
| `branches` | 200 | 200 | yes | **NO** | address, code, created_at, id, is_active, is_hq, name, notes, phone, updated_at |
| `branch-scopes` | 200 | 200 | yes | **NO** | multiBranch |
| `payment-wallets` | 200 | 200 | yes | **NO** | account_number, bank_account_name, bank_id, bank_name, branch_id, created_at, id, is_active, is_default, name, notes, provider, type, updated_at |
| `accessories` | 200 | 200 | yes | yes | — |
| `repair-parts` | 200 | 200 | yes | yes | — |
| `sales` | 200 | 200 | yes | yes | — |
| `accessory-movements` | 200 | 200 | yes | yes | — |
| `warehouses` | 200 | 200 | yes | yes | — |
| `device-brands` | 200 | 200 | yes | yes | — |
| `inventory-stats` | 200 | 200 | yes | yes | — |
| `main-safe-balance` | 200 | 200 | yes | yes | — |
| `safe-transactions` | 200 | 200 | yes | yes | — |
| `dashboard-timeseries` | 200 | 200 | yes | yes | — |
| `dashboard-kpis` | 200 | 200 | yes | yes | — |
| `repair-parts-pos-sales` | 200 | 200 | yes | yes | — |
| `repairs` | 200 | 200 | yes | yes | — |
| `purchases` | 200 | 200 | yes | yes | — |
| `shift-closings` | 200 | 200 | yes | yes | — |
| `dashboard-alerts` | 200 | 200 | yes | yes | — |
| `drawer-wallets-balance` | 200 | 200 | yes | yes | — |
| `loyalty-summary` | 200 | 200 | yes | yes | — |
| `money-transfers` | 200 | 200 | yes | yes | — |
| `my-sales-target` | 200 | 200 | yes | yes | — |
| `reminders` | 200 | 200 | yes | yes | — |
| `repair-parts-purchases` | 200 | 200 | yes | yes | — |
| `held-invoices` | 200 | 200 | yes | yes | — |
| `held-settings` | 200 | 200 | yes | yes | — |
| `shortages` | 200 | 200 | yes | yes | — |
| `shortages/summary` | 200 | 200 | yes | yes | — |
| `branches/current` | 200 | 200 | yes | **NO** | — |
| `clients/top` | 200 | 200 | yes | yes | — |
| `repairs/kpis` | 200 | 200 | yes | yes | — |
| `users` | 200 | 200 | yes | yes | — |
| `sessions` | 200 | 200 | yes | yes | — |
| `audit-log` | 200 | 200 | yes | yes | — |
| `safe-balance` | 200 | 200 | yes | yes | — |
| `cash-balance` | 200 | 200 | yes | yes | — |
| `sales-return-fees` | 200 | 200 | yes | yes | — |
| `money-transfers-summary` | 200 | 200 | yes | yes | — |
| `dashboard-extra-profits` | 200 | 200 | yes | yes | — |
| `suppliers` | 200 | 200 | yes | yes | — |
| `supplier-transactions` | 200 | 200 | yes | yes | — |
| `product-search` | 200 | 200 | yes | **NO** | — |
| `damaged-items` | 200 | 200 | yes | yes | — |
| `warehouse-items` | 200 | 200 | yes | yes | — |
| `accessory-purchases` | 200 | 200 | yes | yes | — |
| `purchase-returns` | 200 | 200 | yes | yes | — |
| `repair-parts-purchase-returns` | 200 | 200 | yes | yes | — |
| `purchase-invoices` | 200 | 200 | yes | yes | — |
| `partners` | 200 | 200 | yes | yes | — |
| `partner-distributions` | 200 | 200 | yes | yes | — |
| `sales-general-stats` | 200 | 200 | yes | yes | — |
| `profit-statement` | 200 | 200 | yes | **NO** | — |
| `repair-parts-sales` | 200 | 200 | yes | yes | — |
| `repairs/damaged-parts` | 400 | 400 | yes | yes | — |
| `general-accounts-summary` | 200 | 200 | yes | yes | — |
| `export-csv` | 400 | 400 | yes | yes | — |
| `vat-report` | 200 | 200 | yes | yes | — |
| `zakat-business-snapshot` | 200 | 200 | yes | yes | — |
| `license/status` | 500 | 503 | **NO** | yes | — |
| `license/machine-id` | 500 | 503 | **NO** | yes | — |
| `license/trial-status` | 500 | 503 | **NO** | yes | — |
| `license/addons` | 200 | 503 | **NO** | **NO** | addons |
| `wa-status` | 500 | 503 | **NO** | **NO** | — |
| `update-status` | 200 | 503 | **NO** | **NO** | current, downloadUrl, forceUpdate, latest, notes, offline, updateAvailable |
| `branch-requests/incoming-count` | 200 | 503 | **NO** | **NO** | count, last_id |
| `api/network/current-config` | 200 | 503 | **NO** | **NO** | clientMode, isNetworkMode, mode, port, serverIP |
| `backup-history` | 200 | 200 | yes | yes | — |