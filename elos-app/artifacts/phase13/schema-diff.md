# فرق المخطّط — phase 13

مقروء من `sqlite_master` قبل `auth.provision()` وبعده، على قاعدة مبنية
من `src/db/schema/elos-schema.sql` كما هي. مُولَّد بـ `node tmp/schema-diff.js`.

| | قبل | بعد | الفرق |
|---|---|---|---|
| جداول | 112 | 115 | +3 |
| فهارس | 318 | 320 | +2 |
| كائنات | 946 | 951 | +5 |

**المضاف (5):** `index:idx_auth_sessions_exp` · `index:idx_auth_sessions_user` · `table:auth_roles` · `table:auth_sessions` · `table:auth_users`

**المحذوف (0):** لا شيء

**المتغيّر نصًّا (0):** لا شيء

```sql
CREATE INDEX idx_auth_sessions_exp ON auth_sessions(expires_at);

CREATE INDEX idx_auth_sessions_user ON auth_sessions(user_id);

CREATE TABLE auth_roles (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     name         TEXT NOT NULL UNIQUE,
     permissions  TEXT NOT NULL,
     is_system    INTEGER NOT NULL DEFAULT 0,
     created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
   );

CREATE TABLE auth_sessions (
     id           TEXT PRIMARY KEY,
     user_id      INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
     created_at   INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     expires_at   INTEGER NOT NULL
   );

CREATE TABLE auth_users (
     id              INTEGER PRIMARY KEY AUTOINCREMENT,
     username        TEXT NOT NULL UNIQUE,
     password_hash   TEXT NOT NULL,
     password_salt   TEXT NOT NULL,
     full_name       TEXT,
     role_id         INTEGER NOT NULL REFERENCES auth_roles(id),
     branch_id       INTEGER NOT NULL DEFAULT 0,
     is_active       INTEGER NOT NULL DEFAULT 1,
     failed_attempts INTEGER NOT NULL DEFAULT 0,
     locked_until    INTEGER,
     created_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
     last_login_at   TEXT
   );

```

`users` و`user_permissions` القائمان لم يُلمسا: نصّهما في `sqlite_master`
مطابق بايتًا قبل وبعد — وهو ما يؤكده `git status src/db/schema` الفارغ أيضًا.
