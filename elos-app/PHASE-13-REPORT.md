# PHASE 13 — users, roles, permissions, login

**Result: 144/144 green, exit 0. Three new tables, zero existing tables changed.
Every dock item resolves from a permission string that exists in their code —
41 of them, counted. Two screenshots, one role apart. Eight mutations, eight
caught, none survived.**

Four things in the brief needed correcting. I say them before the evidence,
because a report that buries them is a report that argues with the reader:

1. **There is no flat list of permission names in their code.** Their model is
   `user.permissions = { homePage, pages[], resources{ <res>: {read,write,delete} }, capabilities{} }`.
   So "the permission strings" are the **keys**: 25 resource keys + 16 page
   keys = **41**. `capabilities` are fields, not resources, and are listed
   separately. §2.
2. **The top role has to be named `admin`, not `owner`.** Their code compares
   `user.role === 'admin'` as a string literal in five places; `'admin'` *is*
   the shop owner in their vocabulary. With our first attempt named `owner`,
   their admin bypass never fired and the owner landed on `app.html#pos`
   instead of the dashboard — measured, then fixed. The **user** is still
   `owner`; the **role** is `admin`. §2.
3. **One dock item has no permission at all.** `help` carries no route
   permission, no page family and no `data-permission` (`app.html:1753`). I
   name it unmapped rather than inventing a gate their code does not have. §2.
4. **Login does not go through `fetch`.** It goes over IPC:
   `authBridge.sendLoginAttempt` → `auth:login-attempt` → the same
   `auth.login()` that `POST /login` calls. Both doors are implemented and
   both are tested; the route table in §5 covers the HTTP one.

---

## 1. Gate

**Before this phase** (end of phase 12):

```
── المحصلة: 132 اختبار · نجح 132 · فشل 0 ──
```

Highest test number was **132**. This phase starts at **133**.

**After:**

```
> elos-app@0.1.0 test
> node tools/run-tests.js

── تشغيل الاختبارات ──
  وقت التشغيل: C:\Users\eslam\.workbuddy-ai\binaries\node\versions\22.23.4-6\node.exe

── بوابة التركيب: 74 ملفًا تُحلَّل · 25 م.ث ──

── بوابة الشبكة ──
  المجلد : src
  الملفات: 30
  المستثنى: net/
  الشجرة المُستضافة (لا تُفحص، والضمانة وقت التشغيل): 165 ملفًا
  ✔ لا يوجد أي وصول للشبكة خارج net/
```

```
1..144
# tests 144
# pass 144
# fail 0
# cancelled 0
# skipped 0
# todo 0

── المحصلة: 144 اختبار · نجح 144 · فشل 0 ──
```

The syntax gate went 68 → 74 files — six new ones it parses:
`src/main/auth.js`, `src/main/authz.js`, `tools/authz-map.js`,
`tools/mutation-check.js`, `tools/seed-phase13.js`, `tests/auth.test.js`.
(`src/main/authz.gen.json` is data the runtime reads, not code.)

---

## 2. S1 — their permission model, counted

`docs/permissions.md` is **generated**, not written:
`node tools/authz-map.js --write` parses `db/middleware.js`, `renderer/spa/app.js`,
`renderer/spa/router.js` and `renderer/app.html`, and emits the document plus
`src/main/authz.gen.json` — the same data the runtime reads. t144 asserts the
generated file still matches the tree, so the doc cannot drift from the code.

### The count

| item | count |
|---|---|
| **permission strings — resources** | **25** |
| page keys (`pages.includes('x.html')`) | 16 |
| **total checked** | **41** |
| capabilities (`permissions.capabilities.*` — fields, not resources) | 10 |
| pseudo-resources internal to the resolver (`unknown`·`session`·`setup`·`auth`) | 4 |
| explicit registry entries in `ROUTE_AUTHZ` | 173 |
| of those, session-scoped only (`SESSION_SCOPED`) | 5 |
| prefix rules in `getResourceFromRoute` | 66 |
| dock items | 39 |
| dock items with no permission (visible to everyone by construction) | **1** |

**25 resources + 16 page keys = 41 strings their code checks.**
`*` is a wildcard, not a string: `resources['*']` means every resource and
`pages: ['*']` means every page. It is not counted, and only the owner's role
grants it.

### Where it is enforced — two places, no third

| file:line | function | what it reads |
|---|---|---|
| `spa/router.js:357` | `checkPermissions(required)` | `resources[perm].read` or `resources['*']` |
| `db/middleware.js:704` | `hasPermission(session, resource, action)` | same object, but `[action]` — the action derived from the HTTP method |

Action from method: `GET → read`, `POST`/`PUT`/`PATCH → write`, `DELETE →
delete`, in `normalizeAction` (`middleware.js:577`). The registry `ROUTE_AUTHZ`
beats the prefix rules; a route not in the registry falls through to
`getResourceFromRoute`'s 66 rules. And the bypass that decides everything:

```js
function hasPermission(sessionOrRole, resource, action) {
  const role = typeof sessionOrRole === 'string' ? sessionOrRole : sessionOrRole?.role;
  ...
  if (role === 'admin') return true;      // middleware.js:708 — a literal
```

That line is why the owner's role is named `admin` and not `owner`.

### The 25 resources

| # | resource | checked at | registry routes | dock items | granted by |
|---|---|---|---|---|---|
| 1 | `accessories` | middleware.js:185 · :165 | 4 | accessories, storage-accessories, storage-assets | admin (`*`) · cashier · viewer |
| 2 | `analytics` | middleware.js:185 · :165 | — | — | admin (`*`) · viewer |
| 3 | `archive` | app.html:1751 | — | — | admin (`*`) |
| 4 | `blacklist` | middleware.js:185 · :165 | — | — | admin (`*`) · cashier |
| 5 | `cash_ledger` | middleware.js:185 · :165 | 34 | safe, expenses | admin (`*`) · cashier · viewer |
| 6 | `clients` | middleware.js:185 · :165 | 7 | debts | admin (`*`) · cashier · viewer |
| 7 | `dashboard` | middleware.js:185 · :165 | 7 | — | admin (`*`) · cashier · viewer |
| 8 | `devices` | middleware.js:185 · :165 | 5 | — | admin (`*`) · cashier · viewer |
| 9 | `employees` | middleware.js:277 · :606 | 3 | employees | admin (`*`) |
| 10 | `expenses` | middleware.js:185 · :165 | 6 | — | admin (`*`) · cashier · viewer |
| 11 | `inventory` | middleware.js:185 · :165 | 21 | inventory, repair-parts, damaged-items, storage-devices, branch-transfers, archive, stocktake, shortages | admin (`*`) · cashier · viewer |
| 12 | `marketing` | middleware.js:606 · spa/app.js:260 | — | marketing | admin (`*`) |
| 13 | `partners` | middleware.js:185 · :165 | 13 | partners | admin (`*`) · viewer |
| 14 | `purchases` | middleware.js:185 · :165 | 22 | purchases, purchases-general, accessory-purchases, repair-parts-purchases | admin (`*`) · cashier · viewer |
| 15 | `reminders` | middleware.js:185 · :165 | — | — | admin (`*`) · cashier |
| 16 | `repair_parts` | middleware.js:606 | — | — | admin (`*`) |
| 17 | `repairs` | middleware.js:185 · :165 | 7 | repair-parts-sales, repairs | admin (`*`) · cashier |
| 18 | `reports` | middleware.js:185 · :165 | 9 | reports | admin (`*`) · viewer |
| 19 | `safe` | app.html:1720 · :1721 | — | — | admin (`*`) |
| 20 | `sales` | middleware.js:185 · :165 | 19 | pos, sales, sales-general, accessory-sales, installments | admin (`*`) · cashier · viewer |
| 21 | `settings` | middleware.js:185 · :165 | 26 | settings, branches | admin (`*`) · cashier · viewer |
| 22 | `suppliers` | middleware.js:185 · :165 | 8 | suppliers | admin (`*`) · viewer |
| 23 | `transfers` | middleware.js:185 · :165 | 8 | transfers | admin (`*`) · cashier |
| 24 | `users` | middleware.js:277 · :606 | 3 | users | admin (`*`) |
| 25 | `warehouses` | middleware.js:185 · :165 | — | warehouses | admin (`*`) · cashier · viewer |

### The 16 page keys

`pages` is a list of file keys, not paths. `spa/app.js:644` warns that
`index.html` and `cash.html` **have no file** — the key survives because
changing it breaks the permissions of every existing user.

| # | key | governs |
|---|---|---|
| 1 | `cash.html` | safe, expenses, general-accounts |
| 2 | `clients.html` | clients, marketing, debts |
| 3 | `employees.html` | employees |
| 4 | `index.html` | home |
| 5 | `inventory.html` | inventory, warehouses, accessories, repair-parts, storage-assets, stocktake, damaged-items, archive, branch-transfers, shortages |
| 6 | `partners.html` | partners |
| 7 | `pos.html` | pos |
| 8 | `purchases.html` | purchases, purchases-general, accessory-purchases, repair-parts-purchases |
| 9 | `reminders.html` | reminders |
| 10 | `repairs.html` | repairs |
| 11 | `reports.html` | reports |
| 12 | `sales.html` | sales, sales-general, accessory-sales, repair-parts-sales, installments |
| 13 | `settings.html` | settings, users, branches |
| 14 | `suppliers.html` | suppliers |
| 15 | `transfers.html` | transfers |
| 16 | `users.html` | users.html |

### All 39 dock items mapped — and the one that is not

| # | item | route permission | page family |
|---|---|---|---|
| 1 | `home` | `dashboard` | index.html |
| 2 | `pos` | `sales` | pos.html |
| 3 | `repairs` | `repairs` | repairs.html |
| 4 | `transfers` | `transfers` | transfers.html |
| 5 | `installments` | `sales` | sales.html |
| 6 | `warehouses` | `warehouses` | inventory.html |
| 7 | `inventory` | `inventory` | inventory.html |
| 8 | `accessories` | `accessories` | inventory.html |
| 9 | `repair-parts` | `inventory` | inventory.html |
| 10 | `storage-assets` | `accessories` | inventory.html |
| 11 | `stocktake` | `inventory` | inventory.html |
| 12 | `damaged-items` | `inventory` | inventory.html |
| 13 | `sales-general` | `sales` | sales.html |
| 14 | `sales` | `sales` | sales.html |
| 15 | `accessory-sales` | `sales` | sales.html |
| 16 | `repair-parts-sales` | `repairs` | sales.html |
| 17 | `purchases-general` | `purchases` | purchases.html |
| 18 | `purchases` | `purchases` | purchases.html |
| 19 | `accessory-purchases` | `purchases` | purchases.html |
| 20 | `repair-parts-purchases` | `purchases` | purchases.html |
| 21 | `general-accounts` | `cash_ledger` | cash.html |
| 22 | `safe` | `cash_ledger` | cash.html |
| 23 | `expenses` | `cash_ledger` | cash.html |
| 24 | `clients` | `clients` | clients.html |
| 25 | `marketing` | `marketing` | clients.html |
| 26 | `debts` | `clients` | clients.html |
| 27 | `shortages` | `inventory` | inventory.html |
| 28 | `suppliers` | `suppliers` | suppliers.html |
| 29 | `employees` | `employees` | employees.html |
| 30 | `users` | `users` | settings.html |
| 31 | `partners` | `partners` | partners.html |
| 32 | `branches` | `settings` | settings.html |
| 33 | `branch-transfers` | `inventory` | inventory.html |
| 34 | `reports` | `reports` | reports.html |
| 35 | `settings` | `settings` | settings.html |
| 36 | `reminders` | `reminders` | reminders.html |
| 37 | `archive` | `inventory` | inventory.html |
| 38 | `blacklist` | `blacklist` | — (route only) |
| 39 | **`help`** | **— none —** | **— none —** |

38 resolve to a permission their code checks. **One does not:**

| item | label | line | why |
|---|---|---|---|
| `help` | دليل المستخدم | `app.html:1753` | no `permissions:`, no page family, no `data-permission` |

Their code checks nothing for it, so it is visible to every user. That is their
design; naming it is honest, guessing a gate for it would not be. t133 asserts
the unmapped set is exactly `['help']`, so a second one appearing is a failure.

Two others are thin, and the map says where their gate actually lives rather
than inventing one: `blacklist` has no page family and no `data-permission` — it
resolves through the registered route permission alone; `archive` is gated by
`data-permission="archive"` on the element (`app.html:1751`) on top of its route
permission `inventory`.

### Who supplies it

| what | who | citation |
|---|---|---|
| the permission object itself | **the server** — computed per user from the role template and returned on every `current-user-role` call | `db.js:33093` → `getUserPermissions(authCheck.session.userId, authCheck.session.role)` |
| the session's role name | the server, at login | `db.js:33097` (`role: authCheck.session.role`) |
| the five admin bypasses | **the client**, by string comparison | `router.js:348`, `router.js:364`, `spa/app.js:309`, `:356`, `:623` |
| dock visibility | **the client** — `applyNavPermissions()` reads the same object | `spa/app.js` (`ELOS_PERMISSION_ROUTE_MAP`) |
| route-level denial | **the server** — `hasPermission` before the handler runs | `middleware.js:704`, enforced at `:805` and `:822` |

So: the *data* is the server's, the *decoration* is the client's. Both read the
same object. That is why hiding a menu item and blocking the route are two
different things, and why §6 proves the second.

---

## 3. S2 — the data model

Three new tables, prefixed so nothing collides with their schema:

```sql
CREATE TABLE IF NOT EXISTS auth_roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  permissions TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  full_name TEXT,
  role_id INTEGER NOT NULL REFERENCES auth_roles(id),
  branch_id INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_exp  ON auth_sessions(expires_at);
```

`branch_id = 0` means "no binding — use the device's branch", which is what
their `sync_control.branch_id` already does. A non-zero value overrides it (§7).

### The schema diff, read from `sqlite_master`

Generated by `node tmp/schema-diff.js` → `artifacts/phase13/schema-diff.md`,
comparing the database before and after `auth.provision()`:

| | before | after | delta |
|---|---|---|---|
| tables | 112 | 115 | **+3** |
| indexes | 318 | 320 | +2 |
| objects | 946 | 951 | **+5** |

- **added (5):** `table:auth_roles` · `table:auth_sessions` · `table:auth_users` · `index:idx_auth_sessions_exp` · `index:idx_auth_sessions_user`
- **removed (0)**
- **changed textually (0)**

And the two tables the brief named, hashed from their `sql` in `sqlite_master`:

```
users:            718a92ae557df685 → 718a92ae557df685   identical
user_permissions: dcd775ccc62e28ce → dcd775ccc62e28ce   identical
```

`git status src/db/schema` is empty too — the schema file was never opened for
writing. t134 asserts all of this again inside the suite.

### Seeded roles

| role | permissions | why this shape |
|---|---|---|
| `admin` | their `admin` template verbatim: `pages: ['*']`, `resources: {'*': {read,write,delete}}` | five `role === 'admin'` literals in their code; anything else disables their own bypass |
| `manager` | all 25 resources **read-only**, all 16 page keys, `canDeleteRecords: false` | not named `viewer`: `applySidebarPermissions` hides the dock for ≤2 pages, so a viewer-shaped role would show a manager an empty bar |
| `cashier` | their `cashier` template verbatim | it is the one role they already define; copying it means the screenshot in §6 shows *their* policy, not ours |

The first-run flow: `entryPage()` in `main.js` returns `first-setup.html` while
`auth.userCount() === 0`, else `login.html`. `POST /users/setup-admin` is public
**only** while the count is zero — after that it answers 401 like everything
else (§5).

### The bidirectional test

t135 walks both directions:

- every permission string in `auth_roles.permissions` exists in `docs/permissions.md`;
- every resource and page key in `docs/permissions.md` appears in at least one role.

A typo in either direction fails the gate. It also pins the three shapes
(`admin` = `['*']`, `manager` = 25 read-only, `cashier` = 5 pages / 15 resources)
so a template silently shrinking is a red test, not a quiet loss of access.

---

## 4. S3 — passwords

scrypt from `node:crypto` — no dependency added (`dependencies: {}` still):

```js
const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });  // 16 MiB, <100 ms
const SALT_BYTES = 16;
// newSalt() → crypto.randomBytes(16).toString('hex')
// verify   → crypto.timingSafeEqual(...)  — constant time, not ===
```

Their reference used pbkdf2-sha512. The brief says scrypt, so it is scrypt, and
the divergence is recorded in `KNOWN-GAPS.md` rather than glossed.

### The four assertions, from t136

| # | assertion | how |
|---|---|---|
| 1 | the same password hashed twice gives different hashes | `hashPassword(secret)` twice → `one.salt !== two.salt` **and** `one.hash !== two.hash` |
| 2 | a wrong password fails | `verifyPassword(secret + 'x', …) === false`, and `login({password: 'nope-nope'})` → `ok:false, status:401` |
| 3 | the correct password passes | `verifyPassword(secret, …) === true`, and `login` → `ok:true` with a session id |
| 4 | the plain password appears nowhere in the database file | the test **reads every `elos.db*` file off disk** and asserts `buf.includes(Buffer.from(secret)) === false` |

The fourth one is the one that matters, so it is a byte grep over the real file,
`-wal` included:

```js
const files = fs.readdirSync(f.dir).filter((n) => n.startsWith('elos.db'));
for (const name of files) {
  const buf = fs.readFileSync(path.join(f.dir, name));
  assert.strictEqual(buf.includes(Buffer.from(secret, 'utf8')), false,
    `النصّ الصريح ظاهر في ${name}`);
}
```

Plus the column shapes, so "hash" cannot quietly become "base64 of the
password": `password_hash` matches `/^[0-9a-f]{128}$/` (64 bytes), `salt`
matches `/^[0-9a-f]{32}$/` (16 bytes).

A fifth assertion rides along and is worth naming: mixing one user's salt with
another user's hash fails — so the salt is actually used, not stored and ignored.

---

## 5. S4 — login and session

### The session is a row with an expiry, not a flag

```
auth_sessions(id, user_id, created_at, last_seen_at, expires_at)
```

- `SESSION_IDLE = 12h` — sliding, refreshed on `session/keepalive`;
- `MAX_SESSION_AGE = 7 days` — hard cap, `expires_at` never moves past it;
- the numbers are theirs (`middleware.js:12`), not invented;
- **expired rows are deleted on read** — `session(id)` compares `at >= expires_at`, deletes, returns `null`.

t138 injects a clock and proves the session dies at the boundary; it does not
trust a boolean. Mutation M3 (`if (false)` in place of the expiry check) is
caught by it.

### Lockout

`MAX_FAILED = 5`, `LOCK_MS = 30 min`. `failed_attempts` and `locked_until` are
columns, so a restart does not clear a lockout. A correct password resets both.

### Login reaches the app over IPC

`authBridge.sendLoginAttempt` → `ipcMain.on('auth:login-attempt')` →
`auth.login()` → `auth:login-success` / `auth:login-error`. On success `main.js`
waits for the renderer to store the session id (60 × 50 ms poll on
`localStorage.sessionId`) and only then loads `app.html` — otherwise the first
`current-user-role` call races the store and bounces the user back to login.

`POST /login` exists as well, with the identical body and the identical result,
because their `api.js` uses it on some paths. Both call one function.

Logout: `elos-db://auth/logout` deletes the row, and the console-message hook
catches `logout-request` and loads `login.html`. Note the URL shape — `auth` is
the **hostname** and `logout` the **pathname**, so the dispatcher joins them
before matching; a naive `url.pathname` parse would look for `/logout`.

### Every route, with no session

Generated by `node tmp/unauth-table.js` → `artifacts/phase13/unauth-routes.md`.
Same fixture t137 uses: a database with one user (so setup is complete), the
request carries no `x-session-id`.

**30 routes: 28 × 401, 2 named exceptions.**

| # | route | method | no session | verdict |
|---|---|---|---|---|
| 1 | `accessories` | GET | 401 | refused |
| 2 | `accessory-movements` | GET | 401 | refused |
| 3 | `accessory-sale` | POST | 401 | refused |
| 4 | `auth/logout` | POST | 401 | refused |
| 5 | `auth/verify` | POST | 401 | refused |
| 6 | `branch-scopes` | GET | 401 | refused |
| 7 | `branches` | GET | 401 | refused |
| 8 | `clients` | GET | 401 | refused |
| 9 | `clients-add` | POST | 401 | refused |
| 10 | `current-user-role` | GET | 401 | refused |
| 11 | `dashboard-kpis` | GET | 401 | refused |
| 12 | `dashboard-timeseries` | GET | 401 | refused |
| 13 | `device-brands` | GET | 401 | refused |
| 14 | `devices` | GET | 401 | refused |
| 15 | **`health`** | GET | **200** | **`PUBLIC_ALWAYS`** |
| 16 | `inventory` | GET | 401 | refused |
| 17 | `inventory-stats` | GET | 401 | refused |
| 18 | **`login`** | POST | **400** | **`PUBLIC_ALWAYS`** (empty body → 400, not 401) |
| 19 | `main-safe-balance` | GET | 401 | refused |
| 20 | `payment-wallets` | GET | 401 | refused |
| 21 | `repair-parts` | GET | 401 | refused |
| 22 | `return-invoice` | POST | 401 | refused |
| 23 | `return-sale` | POST | 401 | refused |
| 24 | `safe-transactions` | GET | 401 | refused |
| 25 | `sales` | GET | 401 | refused |
| 26 | `sell` | POST | 401 | refused |
| 27 | `session/keepalive` | POST | 401 | refused |
| 28 | `settings` | GET | 401 | refused |
| 29 | `users/setup-admin` | POST | 401 | refused — public **only** while `userCount() === 0` |
| 30 | `warehouses` | GET | 401 | refused |

The two exceptions are declared in code, not implied:
`PUBLIC_ALWAYS = new Set(['login', 'health'])` and
`PUBLIC_UNTIL_SETUP = new Set(['users/setup-admin'])`, both exported and
asserted by t137. **Only login and health are exceptions** — the brief's rule.

`health` is 200 by construction: a liveness probe that demands an identity is
not a liveness probe. `login` with an empty body is 400 because the door is
open and the payload is wrong — the measure is "was a session demanded", not
"did it return 200", and t137 compares the **not-401 set** against the declared
exceptions for exactly that reason.

### Every route reads identity from the session

The dispatcher is the only place a session is resolved:

```js
if (!isPublic) {
  session = auth.session(request.headers.get('x-session-id'));
  if (!session) return fail('غير مصرح - يرجى تسجيل الدخول', 401);
  const denial = authz.check(session.permissions, route, method);
  if (denial) return fail(denial.error, denial.status);
}
```

Handlers receive `session` through `ctx`; none of them can reach a default.
t137's mutation (M5, the `&& false` that lets everything through) is caught, so
the guard is load-bearing rather than decorative.

---

## 6. S5 — `current-user-role` in their exact shape

`db.js:33087` returns four keys and nothing else:

```js
return json({
  role: authCheck.session.role,
  userId: authCheck.session.userId,
  username: authCheck.session.username,
  permissions: freshPerms
});
```

Ours returns the same four, with `permissions` being the role's stored JSON
**unchanged** — no extra key, no reshaped object:

```json
{
  "role": "admin",
  "userId": 1,
  "username": "owner",
  "permissions": {
    "homePage": "index.html",
    "pages": ["*"],
    "resources": { "*": { "read": true, "write": true, "delete": true } },
    "capabilities": { "canManageUsers": true, "canViewReports": true, "canEditSettings": true,
      "canDeleteRecords": true, "canViewCash": true, "canExport": true, "canViewCashDrawer": true,
      "canViewPosInvoices": true, "canEditPrices": true, "maxDiscountPercent": 0 }
  }
}
```

t140 asserts the key set is exactly `['permissions','role','userId','username']`
— a fifth key fails. Mutation M6 (constant permissions instead of the user's)
is caught by it.

### The two screenshots

| file | role | dock visible | evidence |
|---|---|---|---|
| `artifacts/phase13/dock-owner.png` | `admin` (user `owner`) | **39 / 39** | `dock-owner.json` |
| `artifacts/phase13/dock-cashier.png` | `cashier` | **15 / 39** | `dock-cashier.json` |

Both 1440×900, both the same build, same database, same machine — the only
difference is which session is in the header.

**Owner:** every group open — `inventoryDropdown`, `salesDropdown`,
`purchasesDropdown`, `accountsDropdown`, `adminDropdown`, `toolsDropdown`. The
accounts menu lists all eight: الحسابات العامة · الخزينة · المصروفات · العملاء ·
حملات واتساب · المديونيات · النواقص · الموردين. Bottom dock: الرئيسية · نقطة البيع
· الصيانة · التحويلات · الأقساط · المخزون · المبيعات · المشتريات · الحسابات ·
الإدارة · أدوات · تسجيل خروج. The user chip reads **مدير النظام**.

**Cashier:** 15 items. Hidden: `home, installments, repair-parts, sales-general,
sales, accessory-sales, repair-parts-sales, purchases-general, purchases,
accessory-purchases, repair-parts-purchases, general-accounts, safe, expenses,
marketing, suppliers, employees, users, partners, branches, reports, settings,
reminders, archive`. The accounts menu drops to three: العملاء · المديونيات ·
النواقص. `salesDropdown` and `purchasesDropdown` are gone; `inventoryDropdown`
stays (the cashier may look at stock but not write it).

**Every hidden item is attributed, and the attribution is a gate from their
code** — t142 walks all 24 and requires each to have at least one reason among:

- `pageBlocked` — its page family key is not in `permissions.pages`
  (`ROUTE_PERMISSION_FAMILY` + `pages.includes`);
- `resBlocked` — its route permission is not `read` in `permissions.resources`;
- `dpBlocked` — its `data-permission` is not granted.

An item hidden with **none** of the three would fail the test. So the difference
between the two screenshots is the role, item by item, not "the menu got
shorter".

**One honest artifact of their design:** the `الإدارة` group button is still
visible for the cashier, with an empty menu. Its toggle (`app.html:1731`) carries
no `data-permission` — only the six items inside it do. Their own gating leaves
the shell of the group. We did not add a gate their code does not have; it is
named here so it is not mistaken for ours.

### The cashier is refused by the server, not by the menu

t141 does not hide a menu and call it a day. It logs in as the cashier and calls
the bridge **directly**, bypassing the UI entirely — the resource comes from
their registry, not from a list we write:

```js
const info = authz.resourceFor('users', 'GET');
assert.strictEqual(info.resource, 'users', 'the resource is from their registry');
```

| call, session = cashier | result |
|---|---|
| `GET /users` | **403** — `users` is not in the cashier template |
| `GET /employees` | **403** |
| `GET /partners` | **403** |
| `GET /users`, session = owner | 200 — the same route, the same server |

The error message names the resource and the action (`users` appears in it), so
a refusal is diagnosable rather than a generic "error". A hidden menu item is a
courtesy; a 403 from the dispatcher is the control. Mutation M2 (making
`hasPermission` return `true`) is caught by this test and by nothing else, which
is the point of having it.

---

## 7. S6 — branch binding

`main.js` no longer reads the branch from the device:

```js
if (ctx.views && typeof ctx.views.useBranch === 'function') ctx.views.useBranch(session ? session.branchId : 0);
// …
finally { if (ctx.views && typeof ctx.views.useBranch === 'function') ctx.views.useBranch(0); }
```

and `db-views.js`:

```js
function currentBranch() {
  if (branchOverride) return branchOverride;          // the user's branch wins
  const row = conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
  return row && row.branch_id ? row.branch_id : 1;    // else the device's
}
```

`branchScopes()` with an override returns `{ isHq: false, current: me, options:
[{ value: String(me), label: mine.name }] }` — one option, their own branch.
A user with `branch_id = 0` keeps the old behaviour, which is what the seeded
accounts use and what a single-shop install expects.

t143, on a database whose device is in branch **1** (HQ):

| login | `branch-scopes.current` | `isHq` | options |
|---|---|---|---|
| `hq` (branch_id 0) | **1** | `true` | device scope |
| `tanta` (branch_id 2) | **2** | `false` | `[{value:'2', label:'فرع طنطا'}]` |

The test then asserts `asTanta.body.current !== 1` with the comment "if the
binding were ignored this would be 1" — and mutation M1 (zeroing the override)
is caught by exactly that line. It also calls the view layer directly
(`useBranch(2)` → `current: 2`, `useBranch(0)` → `current: 1`), so the proof does
not depend on the HTTP path.

---

## 8. Mutations

`node tools/mutation-check.js` → `artifacts/phase13/mutation.md`. Each mutation
edits one line of **our** code, runs the targeted test, restores the file and
verifies its sha256 is byte-identical to before. A survivor would be a hole in
the test; the tool exits non-zero if one appears.

| # | mutation | guard | result | evidence |
|---|---|---|---|---|
| — | baseline (no mutation) | all | green | — |
| M1 | `branch_id` ignored — `useBranch` always zeroes the scope | branch binding (t143) | **caught** | 1 failed |
| M2 | the permission check passes everyone | direct call cannot bypass (t141) | **caught** | 1 failed |
| M3 | session expiry ignored | session expires (t138) | **caught** | 1 failed |
| M4 | password verification accepts anything | password (t136) | **caught** | 1 failed |
| M5 | the gateway serves without a session | no session (t137) | **caught** | 1 failed |
| M6 | `current-user-role` returns constant permissions | shape of `current-user-role` (t140) | **caught** | 1 failed |
| M7 | constant salt — same password gives the same hash | password (t136) | **caught** | 1 failed |
| M8 | logout does not delete the session | logout (t139) | **caught** | 1 failed |

**Mutations: 8 · caught: 8 · survived: 0.** Survivors to name: **none.**

Every restore was sha-verified inside the tool (`after !== before` throws), so
"caught" cannot be an artifact of a half-restored file.

---

## 9. Invariants

| invariant | status |
|---|---|
| `config/baseline.ref.json` unchanged | ✔ `git status` empty |
| existing `src/db/schema` tables untouched | ✔ `git status src/db/schema` empty; `sqlite_master` text of `users` and `user_permissions` hashes identical before/after |
| new tables only | ✔ +3 tables, +2 indexes, 0 removed, 0 changed |
| their tree byte-identical | ✔ 207/207 files, 25,681,020 bytes, 0 mismatches (`tools/verify-vendor.js`, t70) |
| zero network outside `src/net/` | ✔ gate clean, 30 files scanned; `blockedHosts: []` |
| no money arithmetic in our code | ✔ t54 (main/preload) + t94 (db-views); `remainingHours` moved into `auth.js` so the bridge only transports |
| no new runtime dependency | ✔ `dependencies: {}`, `devDependencies: {electron: 45.7.0}`; `node:crypto` only |
| every gate green | ✔ 144/144, exit 0 |

---

## 10. Final suite output

```
> elos-app@0.1.0 test
> node tools/run-tests.js

── تشغيل الاختبارات ──
  وقت التشغيل: …\node.exe

── بوابة التركيب: 74 ملفًا تُحلَّل · 25 م.ث ──

── بوابة الشبكة ──
  المجلد : src
  الملفات: 30
  المستثنى: net/
  الشجرة المُستضافة (لا تُفحص، والضمانة وقت التشغيل): 165 ملفًا
  ✔ لا يوجد أي وصول للشبكة خارج net/

… 144 اختبار …

1..144
# tests 144
# pass 144
# fail 0
# cancelled 0
# skipped 0
# todo 0

── المحصلة: 144 اختبار · نجح 144 · فشل 0 ──
```

### New tests, t133–t144

| test | what it holds |
|---|---|
| t133 | the count is declared (25 + 16 = 41); all 39 dock items have a row; `help` is the only unmapped one; every string traces to their code |
| t134 | schema diff — three `auth_*` tables, `users`/`user_permissions` SQL byte-identical |
| t135 | roles ↔ doc, both directions; the three template shapes |
| t136 | the four password assertions, including the byte grep over the DB file |
| t137 | every registered route refuses without a session; exceptions declared, not implied |
| t138 | expiry with an injectable clock |
| t139 | logout deletes the row and the id stops working |
| t140 | `current-user-role` key set is exactly their four |
| t141 | the cashier is refused by the server on a direct bridge call |
| t142 | two screenshots, 39 vs 15, and all 24 hidden items attributed |
| t143 | branch binding, proven to fail if `branch_id` is ignored |
| t144 | the generated map matches the tree it was generated from |

Retargeted, not deleted: **t59** count 132 → 144; **t75** now counts full route
paths and names `login` as a `VIA_IPC` exception; **t78** reads the newest stub
report (phase 13) so `health` and `current-user-role` stop being described as
blocked; **t95** carries a session header now that routes demand one.
