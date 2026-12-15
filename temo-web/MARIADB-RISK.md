# MARIADB-RISK.md — portability, now proven on the real engine

**Status: PROVEN.** MariaDB 11.4.5 was brought up as a disposable portable
server on this machine (no Docker available), the migration ran from empty, ran
a second time to prove idempotency, and the full suite ran green against it.

```
mariadbd Ver 11.4.5-MariaDB for Win64 on AMD64 (mariadb.org binary distribution)
sql_mode: STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION

$ node src/migrate.js          (first run, empty database)
schema: 17 statements applied to temo_maria

$ node src/migrate.js          (second run, idempotency)
schema: 17 statements applied to temo_maria

$ npm test                     (against MariaDB 11.4.5)
# tests 53 · # pass 53 · # fail 0
```

It was **not** green on the first attempt — 51/53, with two failures that were
real and that reading the SQL would never have found. See "What the real engine
found" below. That is the difference between proven and reasoned.

The table below is kept as the record of what was *assumed* before the run, and
each row now carries its outcome.

| # | Construct | Where | Risk | Outcome on MariaDB 11.4.5 |
| --- | --- | --- | --- | --- |
| 1 | `JSON` column type | `audit.detail`, `cron_runs.detail` | was **Medium** | **Broke.** Not the DDL — the *read*. `JSON` is an alias for `LONGTEXT`, so the driver returns a string where MySQL returns an object. Fixed in `src/db.js`. |
| 2 | `INTERVAL ? SECOND` with a placeholder | `src/ratelimit.js` | Low | Fine. `pool.query` interpolates client-side. |
| 3 | `ON DUPLICATE KEY UPDATE` with repeated parameters | `login-throttle.js`, `operator.js`, `merchant.js` | Low | Fine. No `VALUES()` and no row alias remains anywhere. |
| 4 | `IF(cond, a, b)` in an upsert | `src/ratelimit.js` | Low | Fine. |
| 5 | `SUM(status = 'suspended')` | `operator.js`, `domain.js` | Low | Fine, under `STRICT_TRANS_TABLES`. |
| 6 | `utf8mb4_unicode_ci` on every table | `schema.sql` | Low | Fine — and being explicit is what kept it fine. |
| 7 | Index key length | `rate_limits.bucket`, `login_throttle.bucket` | Low | Fine; InnoDB defaults to `DYNAMIC` on 11.4. |
| 8 | `SET FOREIGN_KEY_CHECKS = 0/1` | `src/migrate.js` (reset only) | None | Fine. |
| 9 | `CHAR(43)` primary key on `sessions` | `schema.sql` | None | Fine. |
| 10 | `ENUM` columns | throughout | None | Fine. |

## What the real engine found

Two tests failed on MariaDB that passed 53/53 on MySQL 8.4:

```
not ok 4  - S0.4 the cron tick writes a row
            row.detail.source  →  undefined   (expected 'test')
not ok 26 - S3.2 re-keying a replaced PC records why
            auditRow.detail.old_fingerprint → undefined (expected 'fp-old-machine')
```

One cause for both. On MySQL the driver parses a `JSON` column into an object, so
`row.detail.source` works. On MariaDB the column is `LONGTEXT`, the driver returns
the raw string, and `row.detail.source` is `undefined` — silently, with no error.

The fix is at the data-access boundary (`src/db.js`): known JSON columns are
parsed on read when they arrive as strings, so no caller has to know which engine
answered. It also means the operator diagnostics page cannot render
`[object Object]` on one host and raw JSON on the other.

This is precisely the class of bug the phase existed to catch: invisible locally,
invisible in review, and live in production on the only engine that matters.

## The rest of the original audit

These are the constructs that most often break MySQL→MariaDB moves. None of them
appears anywhere in this repository, which is why the run above was clean:

- no `JSON_TABLE`, `JSON_EXTRACT`, `->` or `->>` operators
- no generated or virtual columns
- no window functions (`OVER`, `ROW_NUMBER`)
- no CTEs (`WITH`)
- no `RETURNING`
- no `CHECK` constraints
- no `utf8mb4_0900_*` collations (MySQL-8-only; these would fail outright)
- no `INVISIBLE` indexes, no functional indexes
- no `TIMESTAMP` columns at all — every time is `DATETIME`, so there is no
  timezone conversion and no 2038 boundary
- no stored procedures, triggers or events
- no `VALUES()` and no row-alias upsert anywhere

## The DDL added in this phase

Three tables — `login_throttle`, `operator_totp`, `operator_recovery_codes` — were
written against the strictest reading of "portable", and all three created cleanly
on MariaDB 11.4.5:

- no `JSON` column (risk 1 avoided entirely, not merely survived)
- `utf8mb4_unicode_ci` stated on each
- no generated columns, no `CHECK`, no window function
- `DATETIME` only
- one `BIGINT` (`last_step`), which both engines store identically
- primary keys well under the index length limit

`operator_totp.last_step` holds a TOTP *step number* (`floor(epoch / 30)`), not a
timestamp, so it is immune to any timezone or `DATETIME` difference between the
engines. That was deliberate.

## What is still not proven

The host itself. This run used a portable MariaDB 11.4.5 on Windows; the host is
MariaDB 11.4 on Linux behind cPanel/Passenger. The engine version matches, so the
SQL portability question is answered. What remains unproven is the *deployment*:
the node binary, the venv, Passenger's startup, and the cron path. Those need
`D:\temo\.deploy\host.local.json`, which is still empty.

