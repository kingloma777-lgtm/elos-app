# ELOS parity map — official, evidence-based (target 4.3.1)

Generated: 2026-12-15T13:27:02Z · Repo main: `0f42658e1f6f98e4a34d35e2d24c6a972fd3d65a` · Denominator: **395 routes**

## Totals

| Status | Count |
|---|---:|
| MATCHED | 134 |
| MATCHED-pending-security-fix | 2 |
| PARTIAL | 2 |
| UNVERIFIED | 225 |
| BLOCKED | 23 |
| NOT_APPLICABLE | 9 |
| **Total** | **395** |

Previous official map (4.2.0 scope): 86 MATCHED / 264 UNVERIFIED / 23 BLOCKED / 9 NOT_APPLICABLE of 382. That 86 was an upper bound: routes were credited for quoted strings in harness source. This rebuild credits only routes actually called in a clean comparative evidence `log[]`.

## Methodology

- **Exercised-only attribution.** A route is MATCHED only if it appears in the `log[]` of a clean comparative harness (no differing responses, no status mismatches, final DB state equal). Source-string mentions, seed intent, HTTP 200 alone, and unit tests earn nothing.
- Parameterised calls are normalised to their denominator route (e.g. `held-invoices/1/claim` → `held-invoices/:p/claim`; `installment-pay/101` → `installment-pay`). Calls with no denominator route (`device/<id>`, `held-purchases[/<id>]`) earn no credit.
- Prior evidence: the 13 `AUDIT/evidence/scenarios/*.json` files from the repo at the main SHA above (previous map byte-identical there). Batch evidence: batch5–batch8 merged harness logs; every candidate route was verified present in its batch log.
- Reference version is recorded per route. Batch 8 was compared against official 4.3.1; batches 5–7 and prior evidence against 4.2.0, with delta-map handler-identity carrying credit to 4.3.1 (batch5 23/23 and batch6 18/18 handlers identical; batch7 22/24 identical, `installment-pay`/`installment-update` sync_touch-only delta flagged for re-verification).
- Scope is 395 = 382 + 13 new local 4.3.1 routes (store core 6, store requests 5, `client-returnable-items`, `repair-parts/:id/restore`), all UNVERIFIED. Live store externals are tracked in the BLOCKED register below, outside the local-route denominator.
- **Branch isolation beats bug parity** (user directive 2026-12-15): intentional isolation is PARTIAL, replicated leaks are MATCHED-pending-security-fix, never clean MATCHED.

## Prior 86, honestly recomputed

- Exercised in prior evidence logs: **59** of 86.
- Surviving MATCHED: **59** (58 exercised prior routes + `installment-create`, source-string-only before, re-earned by actual exercised calls in clean batch7 evidence).
- `shift-close` was exercised clean vs 4.2.0 but credit is **suspended**: 4.3.1 changed its logic (`wallet_transfer_rollback` counting). It sits in UNVERIFIED pending delta re-check.
- Demoted (27): `accessories`, `clients`, `device`, `devices`, `employees`, `expense-recurring`, `expense-recurring-generate`, `expense-recurring-update`, `expenses-list`, `expenses-summary`, `installment-plans`, `installment-stats`, `invoice`, `invoice-number/purchase`, `purchase-add`, `purchase-attachments`, `purchase-edit`, `purchase-orders`, `purchase-orders-delete`, `purchase-orders-mark-sent`, `purchase-orders-save`, `purchase-return`, `purchases`, `sales`, `shift-close`, `suppliers`, `users`.
  Of these, 26 were never exercised in any clean log (expenses/installments/purchases-writes evidence logs carry no route rows; seed names like `clients`/`sales`/`devices` were string mentions only) and 1 is the suspended `shift-close`.

## Batch credit applied

| Batch | Group | Reference | Credit in this map |
|---|---|---|---|
| 5 | cash/safe (23) | 4.2.0 | 22 MATCHED + 1 PARTIAL (`main-safe-balance`, intentional isolation) |
| 6 | sales/returns (18) | 4.2.0 | 18 MATCHED |
| 7 | clients/installments (24) | 4.2.0 | 22 MATCHED + 1 MATCHED-pending-security-fix (`installment-due`) + 1 PARTIAL (`debtors/remind`) |
| 8 | purchases/suppliers (14) | 4.3.1 | 13 MATCHED + 1 MATCHED-pending-security-fix (`supplier-payments`) |

Candidate classifications were 22+1 / 18 / 23+1 / 14; the two replicated cross-branch leaks were reclassified under the branch-isolation directive, not silently kept clean.

## Totals by group

| Group | Total | MATCHED | Pending sec-fix | PARTIAL | UNVERIFIED | BLOCKED | N/A |
|---|---:|---:|---:|---:|---:|---:|---:|
| branch_requests | 19 | 1 | 0 | 0 | 18 | 0 | 0 |
| cash_safe | 45 | 44 | 0 | 1 | 0 | 0 | 0 |
| clients_installments_collections | 28 | 23 | 1 | 1 | 3 | 0 | 0 |
| dashboard_reports | 17 | 3 | 0 | 0 | 14 | 0 | 0 |
| employees_hr | 40 | 1 | 0 | 0 | 39 | 0 | 0 |
| expenses_closing | 11 | 0 | 0 | 0 | 11 | 0 | 0 |
| inventory_transfers | 41 | 3 | 0 | 0 | 38 | 0 | 0 |
| licensing | 8 | 0 | 0 | 0 | 6 | 2 | 0 |
| partners | 15 | 0 | 0 | 0 | 15 | 0 | 0 |
| purchases_suppliers | 26 | 15 | 1 | 0 | 10 | 0 | 0 |
| repairs_parts | 40 | 2 | 0 | 0 | 35 | 0 | 3 |
| sales_returns | 32 | 29 | 0 | 0 | 3 | 0 | 0 |
| settings_backup | 22 | 11 | 0 | 0 | 5 | 0 | 6 |
| store_core | 6 | 0 | 0 | 0 | 6 | 0 | 0 |
| store_requests | 5 | 0 | 0 | 0 | 5 | 0 | 0 |
| store_returnable | 1 | 0 | 0 | 0 | 1 | 0 | 0 |
| sync_external | 27 | 0 | 0 | 0 | 6 | 21 | 0 |
| users_permissions | 12 | 2 | 0 | 0 | 10 | 0 | 0 |

Group for previously-unverified routes is the batch1 business-coverage grouping; group for previously-matched/blocked routes is inferred from route name (label only, no status effect).

## Security-fix register (branch isolation)

- `main-safe-balance` — **fixed-intentional-divergence**: Rebuild branch-scopes today_by_category; original leaks other-branch totals. PARTIAL.
- `installment-due` — **pending-fix**: Cross-branch leak replicated (other branches due rows with client name/phone). User directive 2026-12-15: never replicate cross-branch leaks; branch-isolation security fix required, then re-verify. Not clean MATCHED.
- `supplier-payments` — **pending-fix**: Cross-branch leak replicated (primary query has no branch scope; branch-2 payments leak to branch-1). User directive 2026-12-15: branch-isolation security fix required, then re-verify. Not clean MATCHED.
- `purchase-invoices` — **adjacent-finding-unclassified**: purchase-invoices/:id header branch scope + rebuild returns all items (batch8).

## External BLOCKED register

Denominator BLOCKED (23): `api/network/configure`, `api/network/connected-clients`, `api/network/discover`, `api/network/local-ips`, `api/network/pairing-pin`, `api/network/pairing-pin/regenerate`, `api/network/test-connection`, `branch-sync/now`, `branch-sync/status`, `branches/join`, `branches/join-by-code`, `branches/join-code`, `branches/join-preview`, `cloud-backup/status`, `cloud-backup/upload-now`, `license/transfer`, `license/transfer-info`, `sync/cloud-accuracy`, `update-device`, `wa-campaign-action`, `wa-campaign-add`, `wa-campaigns`, `wa-enqueue`.

Store/live externals outside the local-route denominator (BLOCKED class, fake-transport testable client-side where noted in delta map):
- /api/store/status
- /api/store/catalog
- /api/store/photos/check
- /api/store/photo
- /api/store/photo/<name>
- /api/store/listings
- /api/store/requests/pull
- /api/store/requests/decide
- visitor storefront + reservation + tracking page
- slug provisioning/entitlement (store_not_active)
- store_listing_set mobile type
- debtors/remind connected-WhatsApp enqueue (route itself PARTIAL in denominator)

PARTIAL-external is not complete: `debtors/remind` local behaviour is matched, the connected-WhatsApp enqueue remains unverified.

## What remains

UNVERIFIED by group: branch_requests 18, clients_installments_collections 3, dashboard_reports 14, employees_hr 39, expenses_closing 11, inventory_transfers 38, licensing 6, partners 15, purchases_suppliers 10, repairs_parts 35, sales_returns 3, settings_backup 5, store_core 6, store_requests 5, store_returnable 1, sync_external 6, users_permissions 10 — total 225.

Plus: 2 security fixes + re-verification, `shift-close` 4.3.1 delta re-check, `installment-pay`/`installment-update` sync_touch re-verification, `transfers-daily-report` new range mode, 23 BLOCKED externals, store live externals, and Windows/Electron/hardware gates. Per-route status, evidence pointers, batch and reference version are in `parity-map.json`.
