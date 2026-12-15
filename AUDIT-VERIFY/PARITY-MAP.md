# ELOS parity map — final rebuild #3 (target 4.3.1)

Generated 2026-12-15T16:04:58Z · main 3cac2ac (batches 2,5–19 + security-fix-1 + E2E safe fix, PR #31) · denominator **395** · **UNVERIFIED 0 · DIVERGENT 0**

| Status | Count | Meaning |
|---|---:|---|
| MATCHED | 225 | Exercised in clean comparative evidence, identical incl. final state |
| MATCHED-local | 2 | Local behaviour matched; external part not complete |
| PARTIAL-security | 126 | Intentional branch-isolation divergence; original cross-branch leak never replicated, HQ/same-branch identical, no-leak asserted |
| PARTIAL-external | 9 | Local matched to external boundary; integration NOT complete |
| PARTIAL-surface | 1 | health surface difference |
| BLOCKED | 23 | External service unavailable, never faked |
| NOT_APPLICABLE | 9 | Not routes |
| **Total** | **395** | |

Method: exercised-only attribution. Every credited route verified in evidence
log[]/exercised[] of its batch harness (batches 9–19 + security-fix-1).
Source-string mentions earn nothing.

Rebuild #3 change vs #2: leftover-10 routes (`sales`, `accessories`,
`purchases`, `users`, `device`, `devices`, `employees`, `invoice`,
`purchase-return`, `suppliers`) were DIVERGENT in rebuild #2; batch19 fixed
them (596 extended paired calls vs 4.3.1, unexpectedDiffs [], 90 declared
security diffs, 7 replicated cross-branch leaks closed) and integration-6
re-ran them on main 3cac2ac with identical metrics, plus E2E day-in-shop
47 calls clean (safe-transfer created_by fix). All 10 are now
PARTIAL-security: DIVERGENT 10→0, PARTIAL-security 116→126.

## PARTIAL-security register (126 intentional divergences)
`settings`, `clients`, `sales`, `accessory-movements`, `shift-closings`, `accessories`, `branch-scopes`, `branches/current`, `inventory`, `repair-parts`, `warehouses`, `auth/verify`, `dashboard-kpis`, `dashboard-timeseries`, `my-sales-target`, `purchases`, `repairs`, `audit-log`, `current-user-role`, `dashboard-alerts`, `main-safe-balance`, `reminders`, `sessions`, `users`, `accessories-bulk-import`, `accessory-history`, `auth/logout`, `backup-history`, `branch-search`, `check-imei`, `create-backup`, `damaged-items`, `dashboard-extra-profits`, `device`, `device-history`, `devices`, `drawer-employee-advance`, `employee-add`, `employee-advance-add`, `employee-attendance`, `employee-attendance-add`, `employee-availability`, `employee-bonus-add`, `employee-bonuses`, `employee-clock`, `employee-day-summary`, `employee-deduction-add`, `employee-deductions`, `employee-delete`, `employee-salaries`, `employee-salary-add`, `employee-salary-deduction-add`, `employee-salary-deduction-delete`, `employee-salary-deductions`, `employee-salary-delete`, `employee-salary-pay`, `employee-sales-summary`, `employee-statement`, `employee-update`, `employee-vacation-add`, `employee-vacation-approve`, `employee-vacation-delete`, `employee-vacation-reject`, `employees`, `employees-basic`, `expenses-list`, `expenses-summary`, `export-csv`, `general-accounts-summary`, `installment-breakdown`, `installment-due`, `installment-plans`, `installment-stats`, `inventory-add`, `inventory-bulk-add`, `inventory-cost-changes`, `inventory-group-units`, `inventory-skus-of`, `invoice`, `invoice-number/purchase`, `partner-distribution-pay`, `partner-draw-pay`, `partner-transaction-add`, `partners-add`, `partners-delete`, `profit-statement`, `purchase-attachments`, `purchase-edit`, `purchase-orders`, `purchase-orders-delete`, `purchase-orders-mark-sent`, `purchase-orders-save`, `purchase-return`, `repair-day-closings`, `repair-part-history`, `repair-parts-bulk-import`, `repair-parts-movements`, `repairs-batch`, `repairs/attachments`, `repairs/by-barcode`, `repairs/client-batch-payment`, `repairs/invoices`, `repairs/stats`, `return-lookup`, `sales-general-stats`, `sales-return-fees`, `session-terminate`, `session/keepalive`, `settings/first-setup`, `stocktakes`, `stocktakes/:p`, `stocktakes/:p/commit-counted`, `stocktakes/:p/complete`, `stocktakes/:p/count`, `stocktakes/:p/items`, `stocktakes/:p/items/:p`, `stocktakes/:p/status`, `stocktakes/:p/zero-uncounted`, `supplier-payments`, `suppliers`, `users/setup-admin`, `vat-report`, `warehouse-items`, `warehouse-transfers/bulk`, `zakat-business-snapshot`, `client-returnable-items`

## PARTIAL-external register (9, not complete)
`wa-status`, `update-status`, `branches/join-token`, `debtors/remind`, `license/activate`, `license/machine-id`, `license/start-trial`, `license/status`, `license/trial-status`

External boundaries: valid licence activation, server trial, paid licence
states, WhatsApp connected/QR + debtors/remind enqueue, updater
manifest/signature, join-token provisioning, sync transport, cloud backup,
store live storefront/proxy/provisioning. BLOCKED denominator routes and
store live externals are listed in parity-map.json externalBlockedRegister.

## Quirks replicated (flagged, identical to original)
- batch9: invoice-path purchase-return no stock guard (qty -8); duplicate consume movements double-count sales/feed/stats; feed unit_cost = sale price; settlementRefund always 0; shift no idempotency (dup fund/expense/supplier/batch/close repost, dup close = zero closing); batch remaining ignores discount, total_cost=0 uncapped; expense/supplier amount in (safeCash, safe+drawer] passes guard then 500 negative trigger; corrupt short payment date counts shift-cash/close not shift-details; average-prices 200 {success:false} + NaN 500. Adjacent flagged (not in 35): repairs/:id/parts/reserve rebuild 501 vs ref 404. Known gap: PERMISSION_DENIED audit rows ref>0/new 0 (batch7/PR#4 tree). No PARTIAL-external in batch9 (no WhatsApp path).
- batch10: bulk null-row 500+rollback; average-prices 200 success:false/NaN 500; rebuy sold/archived IMEI; movement qty0/damage negative stock/no idempotency (bulk transfers too); stocktake authz gap (no non-admin count/commit), stale counters, status->completed bypass, qty 0/abc->1; archived qty still in warehouse stats value (badges only excluded); materializeSkus global derived records. accessory-movements DELETE leg MATCHED, route PARTIAL-security via GET/POST. No PARTIAL-external.
- batch11: schema package M204-M207 proven separately (89 assertions, evidence-merged/schema.json, no routes; M205 adopted from batch9 not duplicated). Store assertItem publishable quirks replicated; designed 403 existence confirmation for other-branch ids; returnable device returned_quantity:0 hardcode, client header company-wide, IMEI to sales-read (flagged); tech-notify no caller yet in rebuild (lazy table); foreign DB user_version=0 refused pre-migration (pre-existing). BLOCKED-external: store provisioning/catalogue upload/storefront/proxy (S4/S5) - store/settings local MATCHED with honest offline reasons.
- batch12: store-requests accept creates/matches NO client (client_id null), inactive accessory accept succeeds, bare authz entries, accept tx orphan-hold only under concurrent race; duplicate accept/reject idempotent. BLOCKED-external: live storefront/proxy pull-decide/slug provisioning; requests seeded in ingest shape, push_pending only. New delta item flagged (not in entries): return-lookup/invoice-by-code case handling vs 4.3.1 (10 diffs, pre-existing on unmodified main, not batch12 regression).
- batch12 batchCredit double-count warning: 5 store-requests are new MATCHED; shift-close restores suspended credit (UNVERIFIED in prior map); transfers-daily-report and installment-pay/update were already MATCHED in prior map (delta-closed, no net gain); installment-breakdown moves MATCHED->PARTIAL-security (net -1 MATCHED, +1 PARTIAL). Apply entries as overrides, do not sum batch12 credit on top of prior counts.
- Evidence field naming: batch11 store.json and batch12 store-requests.json/delta-money.json carry calls under exercised[] not log[]; verification used log[] or exercised[] (route field) equivalently. Baseline/spot evidence files (store-baseline, returnable-baseline, held-spot*, store-s1-spot, batch11 devices/returns/sell-accessory spot-regress, batch9 repair-writes) not cited as primary evidence.
- Denominator naming: repairs/by-barcode, repair-part-history, check-imei, device-history, accessory-history, warehouse-items, installment-pay, installment-update use base route in denominator (evidence carries param segment); repair-parts/:id/restore and stocktakes/:p... keep :param segments exactly as in denominator. stocktakes GET+POST, store/settings GET+POST/PUT, store/photos GET+POST each single denominator route.
- 13
- 14
- 15
- batch16: login device gate PARTIAL-security (no denominator route): bound-branch account must match device branch, checked AFTER password verification in rebuild (original pre-auth check leaks branch name); same 403 + LOGIN_BLOCKED_WRONG_BRANCH audit for correct-password wrong-device, generic 401 wrong password. Login audit exactly once; lockout 5/30min replicated.
- batch16 replicated: password/username trim, terminate String-coerced key/parseInt user_id/precedence/null-body 500, sessions insertion order + snapshot display/role vs verify fresh, keepalive remainingHours floor, audit LIKE wildcards + limit clamp, setup-admin full_name snake_case ignored, update-login body fields ignored, installment-update/:id unknown-resource matrix quirk, reserve wholesale/held/add_to_total semantics.
- batch16 flagged: full-token sessionKey exposure kept for in-scope admins; reserve siblings cancel|price|damaged|damage-charge|deduct still 501 (not exercised as classified routes); settings/<key> case fixed as same root cause as return-lookup (settings-update not a denominator route; settings entry is batch17); GET/POST users adminOnly fixed in permission matrix and bound-session sales body scope kept PARTIAL-security — users/sales denominator verdicts belong to their own batches, not overwritten here.
- batch16: sync replication of users/audit BLOCKED-external, not exercised/faked.
- batch17 flagged: public sync-check/current-config LAN exposure replicated; bound admin sync-token read/overwrite both sides (by-design joining); ref 402 licence gate on data routes has no elos-db equivalent (outside scope); health surface difference; backup format .temo vs raw .db + duplicate custom path refused vs silent overwrite; no licensing/security disabled, no real licence/account/keys, tokens/machine-ids masked.
- batch18 flagged: CSV formula injection verbatim both sides; overdue-repairs alert dead in 4.3.1 (missing expected_date); cancelled sales count in revenue; bound purchase-add stamps device branch (no exposure); original branchScope follows device branch so bound branch-2 users on HQ device read branch-1 money/clients/stock — rebuild scopes to bound branch, HQ oversight identical (the PARTIAL-security pattern).
- security-fix-1 adjacent flagged at the time: installment-breakdown non-HQ client name/phone join leak (subsequently PARTIAL-security batch12); purchase-invoices list item subqueries/EXISTS probes unscoped in original (verify rebuild exposure follow-up); purchase-invoices/0 ref 400 posInt vs rebuild 404.
- Windows-only gates unchanged across 16-18: packaged Electron/UI, hardware, PR npm test.

- batch19: any-method lists, stockValue 0, `{}` 500, HQ delete branch-2 archived device 500, password <4 / unknown role stricter retained in users create (flagged in cluster CHANGES). E2E: safe-transfer-add without created_by writes 'system' both sides after fix; repair payment on fully-cancelled ticket succeeds both sides (product decision, identical).

Non-denominator findings: repairs/:id/parts/reserve PARTIAL-security
(siblings still 501), purchase-invoices/:id detail PARTIAL-security,
login device gate PARTIAL-security.

Windows/Electron/hardware/packaged-build gates remain separate from this
route map. Per-route evidence pointers, batch and notes in parity-map.json.
