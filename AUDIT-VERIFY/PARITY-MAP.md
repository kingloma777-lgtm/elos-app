# Parity map — current-state, evidence-based

Generated: 2026-12-15T09:24:56.759Z

A route is **MATCHED** only when a fresh comparative harness run exercised it
with identical responses, status codes and final database state. Everything
else is labelled UNVERIFIED — not silently counted as complete.

| Status | Count |
|---|---:|
| UNVERIFIED | 264 |
| MATCHED | 86 |
| BLOCKED | 23 |
| NOT_APPLICABLE | 9 |

| Status | Routes |
|---|---|
| UNVERIFIED | `license/addons`, `settings`, `wa-status`, `accessory-movements`, `api/sync/check`, `repair-parts-pos-sales`, `shift-closings`, `branch-scopes`, `branches`, `branches/current`, `device-brands`, `inventory`, `repair-parts`, `warehouses`, `auth/verify`, `users/update-login`, `dashboard-kpis`, `dashboard-timeseries`, `drawer-wallets-balance`, `inventory-stats`, `my-sales-target`, `repairs`, `update-status`, `api/network/current-config`, `audit-log`, `branch-requests/incoming-count`, `clients/top`, `current-user-role`, `dashboard-alerts`, `health`, `loyalty-summary`, `main-safe-balance`, `money-transfers`, `reminders`, `repair-parts-purchases`, `repairs/kpis`, `safe-transactions`, `sessions`, `shortages/summary`, `accessories-bulk-import`, … |
| MATCHED | `clients`, `sales`, `held-invoices`, `accessories`, `held-settings`, `purchases`, `users`, `assets-add`, `auth/verify-admin`, `branches/set-device`, `buy-device-from-customer`, `cash-in-shop`, `cash-ledger`, `check-wallet-balance`, `clear-all-data`, `delete-device`, `delete-sale`, `device`, `devices`, `employees`, `expense-recurring`, `expense-recurring-generate`, `expense-recurring-update`, `expenses-list`, `expenses-summary`, `global-device-search`, `held-invoices/legacy-import`, `held-invoices/mark-paid-manually`, `installment-create`, `installment-plans`, `installment-stats`, `invoice`, `invoice-counters`, `invoice-number/purchase`, `invoice-seller`, `invoices`, `item-ledger`, `item-purchases-stats`, `marketing-audience`, `pos-checkout`, … |
| BLOCKED | `api/network/configure`, `api/network/connected-clients`, `api/network/discover`, `api/network/local-ips`, `api/network/pairing-pin`, `api/network/pairing-pin/regenerate`, `api/network/test-connection`, `branch-sync/now`, `branch-sync/status`, `branches/join`, `branches/join-by-code`, `branches/join-code`, `branches/join-preview`, `cloud-backup/status`, `cloud-backup/upload-now`, `license/transfer`, `license/transfer-info`, `sync/cloud-accuracy`, `update-device`, `wa-campaign-action`, `wa-campaign-add`, `wa-campaigns`, `wa-enqueue` |
| NOT_APPLICABLE | `maintenance`, `repair`, `repairTickets`, `restore/cancel`, `restore/claim`, `restore/cloud-list`, `restore/download`, `restore/reset-confirm`, `restore/reset-request` |

## Fresh evidence used

- expenses.json — clean=true · routes=0 · 2026-12-15T09:20:26.059Z
- held-invoices.json — clean=true · routes=24 · 2026-12-15T09:20:28.111Z
- held-purchases.json — clean=true · routes=28 · 2026-12-15T09:20:30.497Z
- installments.json — clean=true · routes=0 · 2026-12-15T09:20:32.488Z
- misc-ops.json — clean=true · routes=24 · 2026-12-15T09:20:35.178Z
- pos-checkout.json — clean=true · routes=1 · 2026-12-15T09:20:37.236Z
- purchases-feed.json — clean=true · routes=2 · 2026-12-15T09:20:39.370Z
- purchases-writes.json — clean=true · routes=0 · 2026-12-15T09:20:42.661Z
- repair-part-sale.json — clean=true · routes=1 · 2026-12-15T09:20:28.201Z
- sales-ledger.json — clean=true · routes=2 · 2026-12-15T09:20:52.234Z
- sales-ops.json — clean=true · routes=27 · 2026-12-15T09:20:56.950Z
- shift-close.json — clean=true · routes=1 · 2026-12-15T09:21:02.084Z
- transfers.json — clean=true · routes=19 · 2026-12-15T09:21:06.632Z
