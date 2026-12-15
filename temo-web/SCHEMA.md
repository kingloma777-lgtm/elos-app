# SCHEMA.md

MariaDB 11.4 / MySQL 8.4. All tables `InnoDB`, `utf8mb4_unicode_ci`. All
timestamps are `DATETIME` in UTC; the app formats them for display.

`npm run migrate` applies `src/schema.sql`; every statement is
`CREATE TABLE IF NOT EXISTS`, so it is safe to re-run.

## Tables

### operators
`id`, `username` (unique), `pass_hash`, `role` (`owner`|`support`), `disabled`,
`created_at`, `last_login_at`.
`pass_hash` is `scrypt$N$r$p$salt$hash` from `node:crypto` — no bcrypt, because
bcrypt is a native addon and the host forbids compiling.

### sessions
`token` (PK, 43 chars), `actor_type` (`operator`|`merchant`), `actor_id`,
`created_at`, `expires_at`, `ip`, `user_agent`.
The cookie carries a random token; the authority is this row, so a Passenger
restart or a second worker process loses nothing. Expired rows are deleted by the
five-minute cron.

### accounts
`id`, `shop_name`, `owner_name`, `whatsapp` (**unique — the primary identity**),
`governorate`, `plan` (`trial`|`annual`|`lifetime`), `status`
(`active`|`suspended`|`closed`), `created_at`, `store_id`.

**There is no `expires_at` here, on purpose.** An account's expiry is derived from
its branches in `src/domain.js` and never stored twice; a second copy would drift
the first time a branch was extended.

### branches
`id`, `account_id`, `name`, `licence_id`, `pairing_code` (unique), `is_hq`,
`created_at`, `store_id`.

### licences
`id`, `branch_id` (**UNIQUE — one licence per branch**), `plan`, `started_at`,
`expires_at` (NULL = lifetime), `update_entitlement_until`, `status`
(`active`|`expired`|`suspended`|`revoked`), `licence_key` (unique), `activated_at`,
`device_fingerprint`, `store_id`.

### addons
`id`, `account_id`, `kind` (`mobile_seat`), `seats`, `expires_at`, `status`,
`created_at`, `store_id`.

### payments
`id`, `account_id`, `branch_id`, `amount_egp` `DECIMAL(10,2)`, `method`
(`instapay`|`vodafone_cash`|`bank`), `reference`, `received_at`, `recorded_by`,
`state` (`pending`|`confirmed`|`refunded`), `note`, `store_id`.

### audit
`id`, `actor_type` (`operator`|`merchant`|`system`), `actor_id`, `account_id`,
`action`, `detail` (JSON), `reason`, `at`, `store_id`.
Append-only. Written inside the same transaction as the change it describes, so an
action without a row is impossible rather than merely unlikely.

### releases
`id`, `version` (unique), `released_at`, `min_supported`, `forced`, `url`,
`sha256`, `notes`, `created_at`.

### leads
`id`, `shop_name`, `whatsapp`, `governorate`, `source`, `created_at`, `state`
(`new`|`contacted`|`won`|`dropped`), `note`, `store_id`.

### merchant_credentials / login_codes
`merchant_credentials`: `account_id` (PK), `pass_hash`, `set_at`, `last_login_at`.
`login_codes`: `id`, `account_id`, `code_hash` (sha256), `expires_at`, `used_at`,
`issued_by`, `created_at`.

### cron_runs
`id`, `job`, `ran_at`, `detail`. One row per run; this is the proof cron works on
the host, and the operator diagnostics page reads it.

### rate_limits
`bucket` (PK), `window_start`, `hits`. A counter table, not Redis.

## Deviations from the brief, and why

| Brief | Here | Why |
| --- | --- | --- |
| `licences.key` | `licences.licence_key` | `KEY` is a reserved word in both engines; a column named `key` needs backticks in every query and breaks `SELECT l.key` |
| `audit.detail` | `detail` JSON **+** `reason` | the reason for a suspension is queried directly by the panel and the tests; burying it in JSON makes both awkward |
| `payments` columns | **+** `state`, `branch_id`, `note` | a merchant-declared payment is not money until a human confirms it (`pending` → `confirmed`), a refund needs a terminal state, and a receipt needs the branch |
| — | `store_id` on 7 tables | reserved so a mobile app later is additive, not a rewrite |
| — | `operators`, `sessions`, `merchant_credentials`, `login_codes`, `cron_runs`, `rate_limits` | authentication, cron bookkeeping and rate limiting need somewhere to live |

## Derived values (never stored)

Computed in `src/domain.js` from a single SQL rollup used by every screen:

| Value | Definition |
| --- | --- |
| `branch state` | `suspended`/`revoked` if the licence says so, `lifetime` if no expiry, else `active` if `expires_at > now`, else `expired` |
| `account expiry` | the furthest `expires_at` among active branches; `lifetime` if any active branch is lifetime; otherwise none |
| `account derived_status` | `suspended`/`closed` if stored so, else `active` if any branch is selling, else `expired` |
| `selling_branches` | branches with a valid licence **and** an account that is not administratively suspended |

`assertConsistent()` checks that every branch lands in exactly one bucket
(unlicensed, blocked, lifetime, paid, lapsed) and that the buckets sum to the
branch count. The operator list and the tests both call it, so two screens cannot
disagree about the same account.

## Portability fixes, proven on MariaDB 11.4

Each row is a change made *because* the engine disagreed, with the reason. The
proof is the migration run twice on MariaDB 11.4.5 and the full suite green on
both engines — see `MARIADB-RISK.md` for the current status of every construct.

| Fix | Where | One-line reason |
| --- | --- | --- |
| `detail` normalised to an object on read | `src/db.js` | MySQL returns a `JSON` column as a parsed object, MariaDB returns the same column as a string because `JSON` is only an alias for `LONGTEXT`; every caller doing `row.detail.x` worked on one engine and broke on the other. |
| `VALUES()` removed from the upsert | `src/routes/merchant.js` | Deprecated on MySQL 8.0.20+ and its behaviour has already changed once; the replacement binds the value twice, which is valid on both engines. |
| No row-alias form (`AS new`) anywhere | all upserts | MariaDB does not support it at all, so it would trade a MySQL deprecation warning for a hard MariaDB syntax error. |

The first was found by running the suite on the real engine, not by reading the
SQL: it passed 53/53 on MySQL while failing 2 tests on MariaDB. That is the whole
argument for proving rather than reasoning.
