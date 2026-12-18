-- Temo web — schema v1
-- Target: MariaDB 11.4 (Namecheap Stellar) and MySQL 8.4 (local verification).
-- Every statement is idempotent so `npm run migrate` is safe to re-run.
-- All timestamps are stored in UTC as DATETIME; the app formats them.

-- ---------------------------------------------------------------------------
-- Operators (the person who runs the business). Passwords are scrypt hashes
-- produced by node:crypto — never plaintext, never reversible.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS operators (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  username      VARCHAR(64)  NOT NULL,
  pass_hash     VARCHAR(255) NOT NULL,
  role          ENUM('owner','support') NOT NULL DEFAULT 'owner',
  disabled      TINYINT(1)   NOT NULL DEFAULT 0,
  created_at    DATETIME     NOT NULL,
  last_login_at DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_operators_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Server-side sessions. The cookie carries a random token; only its SHA-256
-- (64 hex chars) is stored here, so a database leak yields no live sessions.
-- A Passenger restart or a second process loses nothing.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sessions (
  token       CHAR(64)     NOT NULL,
  actor_type  ENUM('operator','merchant') NOT NULL,
  actor_id    INT UNSIGNED NOT NULL,
  created_at  DATETIME     NOT NULL,
  expires_at  DATETIME     NOT NULL,
  ip          VARCHAR(64)  NULL,
  user_agent  VARCHAR(255) NULL,
  PRIMARY KEY (token),
  KEY ix_sessions_expiry (expires_at),
  KEY ix_sessions_actor (actor_type, actor_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Accounts — one shop. WhatsApp is the primary identity (unique).
-- No expiry column on purpose: an account's expiry is derived from its
-- branches in src/domain.js and never stored twice.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounts (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  shop_name     VARCHAR(160) NOT NULL,
  owner_name    VARCHAR(160) NOT NULL,
  whatsapp      VARCHAR(24)  NOT NULL,
  -- Shop owner's email, registered by the operator (or at account creation).
  -- WhatsApp stays the primary identity; this exists for exactly one thing:
  -- the desktop password-reset code (src/password-reset.js). NULL until the
  -- operator records it — a reset for an unregistered email is a no-op that
  -- looks identical to a real one. Stored normalised (trimmed, lower-case).
  -- Live DBs get it from migrate.js COLUMNS + INDEXES, not from here.
  owner_email   VARCHAR(254) NULL,
  -- Set only when the owner proved control of owner_email through
  -- owner_email_verifications. A non-NULL owner_email with NULL here is a
  -- legacy/operator-typed address and is NOT a reset destination.
  owner_email_verified_at DATETIME NULL,
  governorate   VARCHAR(64)  NULL,
  plan          ENUM('trial','annual','lifetime') NOT NULL DEFAULT 'trial',
  status        ENUM('active','suspended','closed') NOT NULL DEFAULT 'active',
  created_at    DATETIME     NOT NULL,
  -- reserved so a mobile app later is additive, not a rewrite
  store_id      VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_accounts_whatsapp (whatsapp),
  UNIQUE KEY uq_accounts_owner_email (owner_email),
  KEY ix_accounts_status (status),
  KEY ix_accounts_store (store_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS branches (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id   INT UNSIGNED NOT NULL,
  name         VARCHAR(160) NOT NULL,
  licence_id   INT UNSIGNED NULL,
  pairing_code VARCHAR(16)  NULL,
  is_hq        TINYINT(1)   NOT NULL DEFAULT 0,
  created_at   DATETIME     NOT NULL,
  store_id     VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  KEY ix_branches_account (account_id),
  UNIQUE KEY uq_branches_pairing (pairing_code),
  KEY ix_branches_store (store_id),
  CONSTRAINT fk_branches_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One licence belongs to exactly one branch: branch_id is UNIQUE.
-- `key` is a reserved word in both engines, so the column is licence_key.
CREATE TABLE IF NOT EXISTS licences (
  id                      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  branch_id               INT UNSIGNED NOT NULL,
  plan                    ENUM('trial','annual','lifetime') NOT NULL,
  started_at              DATETIME     NOT NULL,
  expires_at              DATETIME     NULL,
  update_entitlement_until DATETIME    NULL,
  status                  ENUM('active','expired','suspended','revoked') NOT NULL DEFAULT 'active',
  licence_key             CHAR(28)     NOT NULL,
  activated_at            DATETIME     NULL,
  device_fingerprint      VARCHAR(128) NULL,
  device_install_id       VARCHAR(64)  NULL,
  device_parts            VARCHAR(512) NULL,
  store_id                VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_licences_branch (branch_id),
  CONSTRAINT chk_licences_expiry CHECK (plan = 'lifetime' OR expires_at IS NOT NULL),
  UNIQUE KEY uq_licences_key (licence_key),
  KEY ix_licences_status (status),
  KEY ix_licences_expiry (expires_at),
  KEY ix_licences_store (store_id),
  CONSTRAINT fk_licences_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS addons (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id INT UNSIGNED NOT NULL,
  kind       ENUM('mobile_seat') NOT NULL,
  seats      INT UNSIGNED NOT NULL DEFAULT 1,
  expires_at DATETIME     NULL,
  status     ENUM('active','expired','cancelled') NOT NULL DEFAULT 'active',
  created_at DATETIME     NOT NULL,
  store_id   VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  KEY ix_addons_account (account_id),
  KEY ix_addons_store (store_id),
  CONSTRAINT fk_addons_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Manual money only: InstaPay, Vodafone Cash, bank transfer. No gateway.
CREATE TABLE IF NOT EXISTS payments (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id  INT UNSIGNED NOT NULL,
  amount_egp  DECIMAL(10,2) NOT NULL,
  method      ENUM('instapay','vodafone_cash','bank') NOT NULL,
  reference   VARCHAR(120) NOT NULL,
  received_at DATETIME     NOT NULL,
  recorded_by VARCHAR(80)  NOT NULL,
  state       ENUM('pending','confirmed','refunded') NOT NULL DEFAULT 'pending',
  note        VARCHAR(255) NULL,
  branch_id   INT UNSIGNED NULL,
  -- What the payment buys: 'annual' | 'lifetime' | 'addon:mobile_seat'.
  -- Confirming applies it to the licence/addon in the same transaction
  -- (src/domain.js applyPayment); refund reverses it. NULL only on legacy
  -- rows recorded before the column existed (plan then parsed from note).
  -- Live DBs: CREATE TABLE IF NOT EXISTS will not add this — migrate.js
  -- COLUMNS needs ['payments','plan','VARCHAR(32) NULL AFTER branch_id']
  -- (see DASHBOARD-CHECKPOINT.md); code tolerates the missing column.
  plan        VARCHAR(32)  NULL,
  store_id    VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  KEY ix_payments_account (account_id),
  UNIQUE KEY uq_payments_method_reference (method, reference),
  KEY ix_payments_state (state),
  KEY ix_payments_branch (branch_id),
  KEY ix_payments_store (store_id),
  CONSTRAINT fk_payments_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_type ENUM('operator','merchant','system') NOT NULL,
  actor_id   INT UNSIGNED NULL,
  account_id INT UNSIGNED NULL,
  action     VARCHAR(64)  NOT NULL,
  detail     JSON         NULL,
  reason     VARCHAR(500) NULL,
  `at`       DATETIME     NOT NULL,
  store_id   VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  KEY ix_audit_account (account_id, `at`),
  KEY ix_audit_action (action, `at`),
  KEY ix_audit_actor (actor_type, actor_id),
  KEY ix_audit_store (store_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS releases (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  version       VARCHAR(32)  NOT NULL,
  released_at   DATETIME     NOT NULL,
  min_supported VARCHAR(32)  NOT NULL,
  forced        TINYINT(1)   NOT NULL DEFAULT 0,
  url           VARCHAR(255) NOT NULL,
  sha256        CHAR(64)     NOT NULL,
  sha512        CHAR(128)    NULL,
  size          BIGINT       NULL,
  channel       VARCHAR(32)  NOT NULL DEFAULT 'stable',
  file_name     VARCHAR(120) NULL,
  notes         VARCHAR(500) NULL,
  created_at    DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_releases_version (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS leads (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  shop_name   VARCHAR(160) NOT NULL,
  whatsapp    VARCHAR(24)  NOT NULL,
  governorate VARCHAR(64)  NULL,
  source      VARCHAR(40)  NOT NULL DEFAULT 'landing',
  created_at  DATETIME     NOT NULL,
  state       ENUM('new','contacted','won','dropped') NOT NULL DEFAULT 'new',
  note        VARCHAR(255) NULL,
  store_id    VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  KEY ix_leads_state (state, created_at),
  KEY ix_leads_whatsapp (whatsapp),
  KEY ix_leads_store (store_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Merchant credentials. There is no email infrastructure, so the first
-- credential is an operator-issued one-time code; the merchant then sets a
-- password. See MERCHANT-AUTH.md for the reasoning.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS merchant_credentials (
  account_id    INT UNSIGNED NOT NULL,
  pass_hash     VARCHAR(255) NOT NULL,
  set_at        DATETIME     NOT NULL,
  last_login_at DATETIME     NULL,
  PRIMARY KEY (account_id),
  CONSTRAINT fk_mcred_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_codes (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id INT UNSIGNED NOT NULL,
  code_hash  CHAR(64)     NOT NULL,
  expires_at DATETIME     NOT NULL,
  used_at    DATETIME     NULL,
  issued_by  INT UNSIGNED NULL,
  created_at DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY ix_codes_account (account_id, used_at),
  CONSTRAINT fk_codes_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Five-minute cron bookkeeping. Each run writes exactly one row, which is the
-- proof that cron works on the host.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cron_runs (
  id      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  job     VARCHAR(40) NOT NULL,
  ran_at  DATETIME    NOT NULL,
  detail  JSON        NULL,
  PRIMARY KEY (id),
  KEY ix_cron_job (job, ran_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Rate limiting without Redis. One row per bucket, atomic upsert.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket       VARCHAR(180) NOT NULL,
  window_start DATETIME     NOT NULL,
  hits         INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket),
  KEY ix_rate_window (window_start)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Login throttling. Distinct from rate_limits on purpose: a rate limit forgets
-- on a fixed window, a lockout has to *grow* while an attacker keeps guessing.
-- Two rows per attempt — `user:<name>` and `ip:<addr>` — either can lock.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS login_throttle (
  bucket       VARCHAR(180) NOT NULL,
  failures     INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until DATETIME     NULL,
  updated_at   DATETIME     NOT NULL,
  PRIMARY KEY (bucket),
  KEY ix_throttle_locked (locked_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- TOTP second factor. One row per operator; `confirmed_at` NULL means the
-- secret exists but the operator has not proved they can read a code from it,
-- and an unconfirmed secret must never be enforced.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS operator_totp (
  operator_id  INT UNSIGNED NOT NULL,
  secret_b32   VARCHAR(64)  NOT NULL,
  confirmed_at DATETIME     NULL,
  last_step    BIGINT       NULL,
  created_at   DATETIME     NOT NULL,
  PRIMARY KEY (operator_id),
  CONSTRAINT fk_totp_operator FOREIGN KEY (operator_id) REFERENCES operators (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Recovery codes. Only the SHA-256 of a code is stored, so a database leak does
-- not hand anyone a way past the second factor. `used_at` makes each single-use.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS operator_recovery_codes (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  operator_id INT UNSIGNED NOT NULL,
  code_hash   CHAR(64)     NOT NULL,
  used_at     DATETIME     NULL,
  created_at  DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY ix_recovery_operator (operator_id, used_at),
  CONSTRAINT fk_recovery_operator FOREIGN KEY (operator_id) REFERENCES operators (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Trials. One row per trial ever granted, and the two UNIQUE keys are the whole
-- policy: one per account, and one per fingerprint. "Per account" stops a shop
-- taking a second trial by adding a branch; "per fingerprint" stops it by
-- reinstalling, because the fingerprint comes from the hardware and survives a
-- reinstall while an install id would not.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS trial_claims (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id    INT UNSIGNED NOT NULL,
  licence_id    INT UNSIGNED NOT NULL,
  fingerprint   VARCHAR(128) NOT NULL,
  started_at    DATETIME     NOT NULL,
  trial_ends_at DATETIME     NOT NULL,
  converted_at  DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_trial_fingerprint (fingerprint),
  UNIQUE KEY uq_trial_account (account_id),
  UNIQUE KEY uq_trial_licence (licence_id),
  KEY ix_trial_ends (trial_ends_at),
  CONSTRAINT fk_trial_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_trial_licence FOREIGN KEY (licence_id) REFERENCES licences (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- محتوى الصفحة. صفّ واحد فقط (id = 1) يحمل نسختين: المسوّدة والمنشور.
--
-- العمودان `LONGTEXT` لا `JSON` عن قصد. ماريا على الخادم تجعل `JSON` مرادفًا
-- لـ`LONGTEXT` فترجع نصًّا، وماي إس كيو إل ترجع كائنًا — نفس الاستعلام بنتيجتين
-- حسب المحرّك. النوع الصريح يجعل المحرّكين يتصرّفان تصرّفًا واحدًا، والتحويل
-- إلى كائن يحدث في `site-content.js` الذي يعرف الفرق أصلًا.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS site_content (
  id           TINYINT UNSIGNED NOT NULL,
  draft        LONGTEXT     NOT NULL,
  published    LONGTEXT     NOT NULL,
  version      INT UNSIGNED NOT NULL DEFAULT 1,
  draft_at     DATETIME     NULL,
  published_at DATETIME     NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- سجلّ النسخ: سطر واحد لكل نشر ولكل استرجاع. `data` هي الصورة الكاملة المنشورة
-- وقتها، فلا يعتمد الاسترجاع على إعادة بناء الحالة من فروق.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS site_content_versions (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  version    INT UNSIGNED NOT NULL,
  data       LONGTEXT     NOT NULL,
  action     VARCHAR(16)  NOT NULL,
  actor      VARCHAR(64)  NULL,
  created_at DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY ix_versions_version (version, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Sync hub + encrypted backups (src/hub.js, src/routes/hub.js).
--
-- The server never holds plaintext and never holds a key: every blob is
-- AES-256-GCM ciphertext encrypted on the desktop, and these tables are
-- metadata only. The ciphertext itself lives on disk under
-- data/hub/<account_id>/<branch_id>/ (config.hub.dataDir), never under a
-- statically served directory, and `storage_name` is a server-generated
-- basename (<uuid>.bin) — no client-supplied path segment is ever stored.
-- iv/tag are stored base64 (canonical, validated to 12/16 bytes in hub.js);
-- they are not secret, but without the client's key they open nothing. For
-- self-describing TMOHUB1 chunked blobs tag is NULL (each frame carries its
-- own tag inside the blob) and iv holds the header's base nonce.
-- account_id is denormalised onto every row so every hub query can scope by
-- account without a join, and cross-account ids answer 404, not 403.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hub_backups (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id         INT UNSIGNED NOT NULL,
  branch_id          INT UNSIGNED NOT NULL,
  licence_id         INT UNSIGNED NOT NULL,
  branch_label       VARCHAR(80)  NULL,
  device_fingerprint VARCHAR(128) NOT NULL,
  idempotency_key    VARCHAR(128) NULL,
  enc                VARCHAR(32)  NOT NULL DEFAULT 'aes-256-gcm',
  iv                 VARCHAR(64)  NULL,
  tag                VARCHAR(64)  NULL,
  sha256             CHAR(64)     NOT NULL,
  size_bytes         BIGINT UNSIGNED NOT NULL,
  storage_name       VARCHAR(80)  NOT NULL,
  client_created_at  DATETIME     NULL,
  -- Sync pull cursor the uploading branch had applied when this snapshot
  -- was taken (client-reported, NULL for older clients). A branch that
  -- restores this backup adopts it as its cursor and pulls only newer
  -- envelopes — the snapshot fallback for history already compacted.
  sync_cursor        BIGINT UNSIGNED NULL,
  created_at         DATETIME     NOT NULL,
  store_id           VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hub_backups_storage (storage_name),
  UNIQUE KEY uq_hub_backups_branch_idem (branch_id, idempotency_key),
  KEY ix_hub_backups_account (account_id, created_at),
  KEY ix_hub_backups_branch (branch_id, created_at, id),
  KEY ix_hub_backups_store (store_id),
  CONSTRAINT fk_hub_backups_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_hub_backups_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE CASCADE,
  CONSTRAINT fk_hub_backups_licence FOREIGN KEY (licence_id) REFERENCES licences (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per encrypted change envelope a branch pushed. `seq` is monotonic
-- per origin branch (client-assigned, server-enforced); the row id is the
-- account-wide pull cursor. The two UNIQUE keys are the idempotency policy:
-- a retried push with the same key (or the same seq and identical bytes) is
-- a duplicate, never a second copy.
CREATE TABLE IF NOT EXISTS hub_sync_envelopes (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id      INT UNSIGNED NOT NULL,
  branch_id       INT UNSIGNED NOT NULL,
  licence_id      INT UNSIGNED NOT NULL,
  seq             BIGINT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  enc             VARCHAR(32)  NOT NULL DEFAULT 'aes-256-gcm',
  iv              VARCHAR(64)  NULL,
  tag             VARCHAR(64)  NULL,
  sha256          CHAR(64)     NOT NULL,
  size_bytes      BIGINT UNSIGNED NOT NULL,
  storage_name    VARCHAR(80)  NOT NULL,
  created_at      DATETIME     NOT NULL,
  store_id        VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hub_sync_branch_seq (branch_id, seq),
  UNIQUE KEY uq_hub_sync_branch_idem (branch_id, idempotency_key),
  UNIQUE KEY uq_hub_sync_storage (storage_name),
  KEY ix_hub_sync_account_cursor (account_id, id),
  KEY ix_hub_sync_account_size (account_id, size_bytes),
  KEY ix_hub_sync_store (store_id),
  CONSTRAINT fk_hub_sync_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_hub_sync_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE CASCADE,
  CONSTRAINT fk_hub_sync_licence FOREIGN KEY (licence_id) REFERENCES licences (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Branch health: metadata only (app version, last sync, database size).
-- One row per branch, upserted by POST /api/hub/heartbeat. No sales data,
-- no ciphertext, nothing a dashboard could turn into shop contents.
CREATE TABLE IF NOT EXISTS hub_branch_health (
  branch_id          INT UNSIGNED NOT NULL,
  account_id         INT UNSIGNED NOT NULL,
  licence_id         INT UNSIGNED NOT NULL,
  branch_label       VARCHAR(80)  NULL,
  app_version        VARCHAR(32)  NULL,
  device_fingerprint VARCHAR(128) NULL,
  last_sync_at       DATETIME     NULL,
  last_sync_seq      BIGINT UNSIGNED NULL,
  db_size_bytes      BIGINT UNSIGNED NULL,
  last_ip            VARCHAR(64)  NULL,
  last_seen_at       DATETIME     NOT NULL,
  store_id           VARCHAR(64)  NULL,
  PRIMARY KEY (branch_id),
  KEY ix_hub_health_account (account_id, last_seen_at),
  KEY ix_hub_health_store (store_id),
  CONSTRAINT fk_hub_health_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE CASCADE,
  CONSTRAINT fk_hub_health_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_hub_health_licence FOREIGN KEY (licence_id) REFERENCES licences (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sync lifecycle state, one row per branch (src/hub.js ack/cleanup).
-- acked_cursor: highest envelope id this branch has APPLIED and persisted
-- locally (POST /api/hub/sync/ack, monotonic, clamped server-side to the
-- account's current max envelope id so a branch can never ack envelopes
-- that do not exist yet). An envelope may be deleted only when every
-- OTHER branch of the account has acked past it (plus the retention
-- grace) — undelivered data for a required branch is never deleted.
-- pushed_max_seq: per-origin seq high-water, kept after the envelopes
-- themselves are cleaned up so seq monotonicity/idempotency survive
-- cleanup (a regressed client cannot reuse an old seq for new bytes).
CREATE TABLE IF NOT EXISTS hub_sync_branch_state (
  branch_id      INT UNSIGNED NOT NULL,
  account_id     INT UNSIGNED NOT NULL,
  acked_cursor   BIGINT UNSIGNED NOT NULL DEFAULT 0,
  pushed_max_seq BIGINT UNSIGNED NOT NULL DEFAULT 0,
  acked_at       DATETIME     NULL,
  updated_at     DATETIME     NOT NULL,
  store_id       VARCHAR(64)  NULL,
  PRIMARY KEY (branch_id),
  KEY ix_hub_sync_state_account (account_id, acked_cursor),
  KEY ix_hub_sync_state_store (store_id),
  CONSTRAINT fk_hub_sync_state_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE CASCADE,
  CONSTRAINT fk_hub_sync_state_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Post-cleanup tombstones: seq + idempotency key + ciphertext hash of a
-- deleted envelope, no ciphertext. Lets an origin branch whose push
-- response was lost retry after cleanup and still get an exact
-- duplicate:true (verified identical bytes) instead of a seq conflict
-- that would jam its offline queue forever. Pruned after
-- HUB_SYNC_TOMBSTONE_DAYS; after that the seq high-water alone answers
-- SYNC_SEQ_CONFLICT/seq-already-consumed.
CREATE TABLE IF NOT EXISTS hub_sync_tombstones (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id      INT UNSIGNED NOT NULL,
  branch_id       INT UNSIGNED NOT NULL,
  envelope_id     BIGINT UNSIGNED NOT NULL,
  seq             BIGINT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  sha256          CHAR(64)     NOT NULL,
  size_bytes      BIGINT UNSIGNED NOT NULL,
  consumed_at     DATETIME     NOT NULL,
  store_id        VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hub_sync_tomb_branch_seq (branch_id, seq),
  UNIQUE KEY uq_hub_sync_tomb_branch_idem (branch_id, idempotency_key),
  KEY ix_hub_sync_tomb_account (account_id, consumed_at),
  KEY ix_hub_sync_tomb_store (store_id),
  CONSTRAINT fk_hub_sync_tomb_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE CASCADE,
  CONSTRAINT fk_hub_sync_tomb_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Per-account compaction floor: highest envelope id cleanup has deleted.
-- Pull answers it so a branch whose cursor is behind the floor knows its
-- history has a gap and must restore a snapshot (backup sync_cursor)
-- instead of silently applying newer changes on a stale base.
CREATE TABLE IF NOT EXISTS hub_sync_compaction (
  account_id        INT UNSIGNED NOT NULL,
  compacted_through BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at        DATETIME     NOT NULL,
  store_id          VARCHAR(64)  NULL,
  PRIMARY KEY (account_id),
  KEY ix_hub_sync_compaction_store (store_id),
  CONSTRAINT fk_hub_sync_compaction_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Desktop password-reset codes (src/password-reset.js).
--
-- One row per request. The 6-digit code itself is never stored: code_hash is
-- HMAC-SHA256(APP_SECRET, email + code), so a database leak yields no usable
-- code and the hash cannot be replayed against a different account's email.
-- code_hash is NULL while no code has been issued — that is the honest
-- "SMTP not configured / send failed" state: the request is parked as
-- 'pending'/'send_failed' for the operator panel, and verify can never
-- succeed against it. Issuing (or re-issuing) a code sets the hash, a
-- 10-minute expiry and resets attempts; a successful verify burns the hash.
-- The operator panel lists these rows (email, time, status) and may resend
-- or mark handled — it never sees a code, because none exists to see.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS password_reset_requests (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id    INT UNSIGNED NOT NULL,
  email         VARCHAR(254) NOT NULL,
  licence_id    INT UNSIGNED NULL,
  code_hash     CHAR(64)     NULL,
  status        ENUM('pending','sending','sent','send_failed','verified','exhausted','superseded','cancelled','handled')
                NOT NULL DEFAULT 'pending',
  -- Send claim (CAS): exactly one sender may move a row to 'sending' and
  -- only that claim may move it to 'sent'. A crash after SMTP accept leaves
  -- 'sending' with a stale sending_started_at; the code is unusable until
  -- an operator/cron recovery parks it as send_failed and a fresh code is
  -- issued, so a possibly-delivered code is never silently live.
  claim_token   CHAR(64)     NULL,
  sending_started_at DATETIME NULL,
  attempts      INT UNSIGNED NOT NULL DEFAULT 0,
  ip            VARCHAR(64)  NULL,
  created_at    DATETIME     NOT NULL,
  sent_at       DATETIME     NULL,
  expires_at    DATETIME     NULL,
  verified_at   DATETIME     NULL,
  handled_by    INT UNSIGNED NULL,
  handled_at    DATETIME     NULL,
  -- Exactly one LIVE request per account, enforced by the database, not
  -- only by the account-row lock in password-reset.js: the generated
  -- column is the account id while the row is live and NULL once it is
  -- closed, and UNIQUE ignores NULLs on both MySQL and MariaDB.
  -- VIRTUAL, not STORED: MySQL 8.4 refuses (ERROR 1215) a STORED
  -- generated column based on a foreign-key column that carries a
  -- referential action (fk_pwreset_account ON DELETE CASCADE below).
  -- MariaDB accepts both. Existing MariaDB databases keep their STORED
  -- column (migrate only adds it when missing) — semantics identical.
  live_account_id INT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN status IN ('pending','sending','sent','send_failed')
          THEN account_id ELSE NULL END) VIRTUAL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pwreset_live_account (live_account_id),
  KEY ix_pwreset_account (account_id, id),
  KEY ix_pwreset_status (status, id),
  KEY ix_pwreset_email (email, id),
  CONSTRAINT fk_pwreset_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_pwreset_licence FOREIGN KEY (licence_id) REFERENCES licences (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Owner-email verification (src/owner-email.js).
--
-- accounts.owner_email is the reset destination ONLY when
-- owner_email_verified_at is set. A new/changed address lives here as
-- pending_email until its 6-digit code (HMAC hash only, never the code) is
-- verified; the old verified address keeps working until that moment.
-- Initiation is operator-owner only (the secure setup path for accounts
-- with no registered email); branch managers / normal users have no route
-- to this table. Same claim/CAS sending discipline as reset requests.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS owner_email_verifications (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id    INT UNSIGNED NOT NULL,
  pending_email VARCHAR(254) NOT NULL,
  code_hash     CHAR(64)     NULL,
  status        ENUM('pending','sending','sent','send_failed','verified','exhausted','superseded','cancelled')
                NOT NULL DEFAULT 'pending',
  attempts      INT UNSIGNED NOT NULL DEFAULT 0,
  claim_token   CHAR(64)     NULL,
  sending_started_at DATETIME NULL,
  requested_by  INT UNSIGNED NULL,
  ip            VARCHAR(64)  NULL,
  created_at    DATETIME     NOT NULL,
  sent_at       DATETIME     NULL,
  expires_at    DATETIME     NULL,
  verified_at   DATETIME     NULL,
  -- Exactly one LIVE pending verification per address across ALL accounts,
  -- enforced by the database: two operators initiating the same address
  -- for two accounts concurrently cannot both mail a code (the account-row
  -- lock alone cannot see the other account). NULL once closed.
  live_pending_email VARCHAR(254) GENERATED ALWAYS AS
    (CASE WHEN status IN ('pending','sending','sent','send_failed')
          THEN pending_email ELSE NULL END) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_owner_email_live_pending (live_pending_email),
  KEY ix_owner_email_verif_account (account_id, id),
  KEY ix_owner_email_verif_email (pending_email, id),
  KEY ix_owner_email_verif_status (status, id),
  CONSTRAINT fk_owner_email_verif_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Branch join codes (src/join-code.js, POST /api/hub/join-code*).
--
-- A new branch device joins a shop with a short human-typed code issued by
-- the HQ desktop. The code itself is never stored: code_hash is
-- HMAC-SHA256(APP_SECRET, normalised code), so a database leak does not
-- make the short code space searchable offline. payload_ciphertext is
-- opaque ciphertext encrypted on the HQ desktop under a code-derived key;
-- the server holds no key and clears the ciphertext when the code is
-- consumed or invalidated. code_hash is UNIQUE across all accounts so a
-- code can only ever point at one shop. One live code per
-- (account_id, local_branch_id): issuing a new code invalidates prior
-- unused ones. local_branch_id is the branch number inside the shop's
-- local database (what the desktop screens call فرع رقم), not a branches.id;
-- hq_branch_id/licence_id record which HQ licence issued the code.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS branch_join_codes (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id         INT UNSIGNED NOT NULL,
  hq_branch_id       INT UNSIGNED NOT NULL,
  licence_id         INT UNSIGNED NOT NULL,
  local_branch_id    INT UNSIGNED NOT NULL,
  branch_name        VARCHAR(160) NOT NULL,
  shop_name          VARCHAR(160) NOT NULL,
  code_hash          CHAR(64)     NOT NULL,
  payload_ciphertext MEDIUMTEXT   NULL,
  created_at         DATETIME     NOT NULL,
  expires_at         DATETIME     NOT NULL,
  used_at            DATETIME     NULL,
  invalidated_at     DATETIME     NULL,
  created_ip         VARCHAR(64)  NULL,
  redeemed_ip        VARCHAR(64)  NULL,
  store_id           VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_branch_join_codes_hash (code_hash),
  KEY ix_branch_join_codes_account_branch (account_id, local_branch_id, used_at, invalidated_at),
  KEY ix_branch_join_codes_expiry (expires_at),
  KEY ix_branch_join_codes_store (store_id),
  CONSTRAINT fk_branch_join_codes_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_branch_join_codes_branch FOREIGN KEY (hq_branch_id) REFERENCES branches (id) ON DELETE CASCADE,
  CONSTRAINT fk_branch_join_codes_licence FOREIGN KEY (licence_id) REFERENCES licences (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
