'use strict';
// Branch join codes: how a new branch device joins an existing shop.
//
// Flow: the HQ desktop (licence + bound device, is_hq=1 branch only)
// generates a short human-typed code (e.g. ABCD-EFGH), encrypts the join
// payload (sync credentials etc.) on the desktop under a key derived from
// that code, and POSTs {code, local_branch_id, branch_name, shop_name,
// payload_ciphertext} to /api/hub/join-code. The new branch device then
// previews the code (branch/shop names, no consumption) and redeems it
// exactly once to receive the ciphertext, which only it can open because
// only it was told the code.
//
// Server-side rules, mirroring src/password-reset.js:
//  - The code itself is never stored, logged or audited: only
//    HMAC-SHA256(APP_SECRET, code) is kept, so a database leak does not
//    make the (short, human-typed) code space searchable offline.
//  - The payload is opaque ciphertext. The server never sees plaintext
//    or a key, and clears the ciphertext the moment a code is consumed
//    or invalidated.
//  - One live code per (account, local_branch_id): issuing a new code
//    invalidates every prior unused one for that branch.
//  - Codes live 24 hours and redeem exactly once (row lock + conditional
//    update in one transaction).
//  - Preview/redeem are unauthenticated by design (the new device has no
//    licence yet), so they are rate-limited tightly in routes/hub.js and
//    every failure — unknown, malformed, expired, used, invalidated —
//    answers the identical uniform error. A code must not be an oracle.
const crypto = require('node:crypto');
const db = require('./db');
const config = require('./config');
const audit = require('./audit');
const licences = require('./licence');

const ApiError = licences.ApiError;

const JOIN_CODE_TTL_SECONDS = 24 * 60 * 60;
// The join payload is credentials/metadata encrypted on the desktop, not a
// backup: 256 KiB of ciphertext text is generous and bounds abuse.
const MAX_PAYLOAD_CIPHERTEXT_CHARS = 256 * 1024;
const MAX_LOCAL_BRANCH_ID = 999999999;

// ---------------------------------------------------------------------------
// Pure logic (unit tested without MariaDB in test/join-code.test.js).
// ---------------------------------------------------------------------------

/**
 * Canonical form of a human-typed code: upper-case, grouping hyphens and
 * spaces removed, so "abcd-efgh", "ABCD EFGH" and "ABCDEFGH" are the same
 * code at create, preview and redeem. Returns null for anything that is
 * not 8–64 letters/digits once normalised (the desktop issues 8).
 */
function normalizeCode(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase().replace(/[\s-]+/g, '');
  return /^[A-Z0-9]{8,64}$/.test(code) ? code : null;
}

/**
 * HMAC-SHA256 of the normalised code under the server secret, domain-
 * separated like the password-reset hash. Accepts an already-normalised
 * code; callers hashing user input for a lookup use lookupHash() so a
 * malformed code still costs a hash + query and misses uniformly.
 */
function codeHash(normalisedCode) {
  return crypto
    .createHmac('sha256', config.secret)
    .update('temo-branch-join-code:v1:' + normalisedCode)
    .digest('hex');
}

function lookupHash(value) {
  const normalised = normalizeCode(value);
  if (normalised) return { hash: codeHash(normalised), wellFormed: true };
  // Hash the raw (bounded) input anyway: the lookup below then runs and
  // misses exactly like an unknown well-formed code.
  const raw = typeof value === 'string' ? value.slice(0, 256) : '';
  return { hash: codeHash('malformed:' + raw), wellFormed: false };
}

/** Free-text name for screens; control characters never survive. */
function cleanName(value, field) {
  if (typeof value !== 'string') {
    throw new ApiError(400, 'INVALID_JOIN_CODE_REQUEST', 'حقل ' + field + ' مطلوب.', {
      retryable: false,
    });
  }
  const name = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
  if (!name) {
    throw new ApiError(400, 'INVALID_JOIN_CODE_REQUEST', 'حقل ' + field + ' مطلوب.', {
      retryable: false,
    });
  }
  return name;
}

function parseLocalBranchId(value) {
  const n = typeof value === 'string' && /^\d{1,9}$/.test(value.trim())
    ? Number(value.trim())
    : value;
  return Number.isSafeInteger(n) && n > 0 && n <= MAX_LOCAL_BRANCH_ID ? n : null;
}

/** Validate a create request body into storable shape (no code stored). */
function validateCreateInput(input = {}) {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const code = normalizeCode(body.code);
  if (!code) {
    throw new ApiError(400, 'INVALID_JOIN_CODE', 'كود الربط مش صالح.', { retryable: false });
  }
  const localBranchId = parseLocalBranchId(body.local_branch_id);
  if (localBranchId === null) {
    throw new ApiError(400, 'INVALID_BRANCH', 'معرّف الفرع مش صالح.', { retryable: false });
  }
  const payload = body.payload_ciphertext;
  if (typeof payload !== 'string' || payload.length === 0 || payload.includes('\0')) {
    throw new ApiError(400, 'INVALID_PAYLOAD', 'بيانات الربط المشفّرة مطلوبة.', {
      retryable: false,
    });
  }
  if (payload.length > MAX_PAYLOAD_CIPHERTEXT_CHARS) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'بيانات الربط أكبر من الحد المسموح.', {
      retryable: false,
      extra: { max_chars: MAX_PAYLOAD_CIPHERTEXT_CHARS },
    });
  }
  return {
    code,
    localBranchId,
    branchName: cleanName(body.branch_name, 'branch_name'),
    shopName: cleanName(body.shop_name, 'shop_name'),
    payloadCiphertext: payload,
  };
}

/** A code row is usable only while unused, not invalidated and unexpired. */
function isLive(row, now = new Date()) {
  return Boolean(row)
    && !row.used_at
    && !row.invalidated_at
    && Boolean(row.payload_ciphertext)
    && new Date(row.expires_at).getTime() > now.getTime();
}

/**
 * The one and only preview/redeem failure. Unknown, malformed, expired,
 * used and invalidated codes are indistinguishable to the caller.
 */
function invalidCodeError() {
  return new ApiError(404, 'JOIN_CODE_INVALID', 'الكود مش صالح أو انتهت صلاحيته. اطلب كود جديد من جهاز الإدارة.', {
    retryable: false,
  });
}

/** Public metadata for a code row: camelCase (desktop) + snake_case. */
function publicMetadata(row) {
  const expiresAt = new Date(row.expires_at).toISOString();
  return {
    branchId: Number(row.local_branch_id),
    branch_id: Number(row.local_branch_id),
    branchName: row.branch_name,
    branch_name: row.branch_name,
    shopName: row.shop_name,
    shop_name: row.shop_name,
    expiresAt,
    expires_at: expiresAt,
  };
}

function cleanIp(ip) {
  return typeof ip === 'string' && ip.trim() ? ip.trim().slice(0, 64) : null;
}

// ---------------------------------------------------------------------------
// Database operations. account_id / hq branch always come from the licence
// row via hub.authenticate() — never from the request body.
// ---------------------------------------------------------------------------

/**
 * Issue a join code. HQ only: the authenticated licence's branch must be
 * the account's HQ branch (branches.is_hq = 1), checked inside the same
 * transaction that invalidates prior codes and inserts the new one, so a
 * failed insert (e.g. the same code already issued) rolls the
 * invalidation back and the previous code stays live.
 */
async function createJoinCode(auth, input, ip) {
  const data = validateCreateInput(input);
  // DATETIME columns store whole seconds; truncate so the expiry returned
  // at creation equals the one preview reads back from the row.
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const expiresAt = new Date(now.getTime() + JOIN_CODE_TTL_SECONDS * 1000);
  try {
    return await db.tx(async (conn) => {
      const [branches] = await conn.query(
        'SELECT id, is_hq FROM branches WHERE id = ? AND account_id = ? FOR UPDATE',
        [auth.branchId, auth.accountId]
      );
      const branch = branches[0];
      if (!branch || Number(branch.is_hq) !== 1) {
        throw new ApiError(403, 'HQ_ONLY', 'كود ربط فرع جديد بيطلع من جهاز الإدارة (الفرع الرئيسي) بس.', {
          retryable: false,
        });
      }
      const [invalidated] = await conn.query(
        `UPDATE branch_join_codes
            SET invalidated_at = ?, payload_ciphertext = NULL
          WHERE account_id = ? AND local_branch_id = ?
            AND used_at IS NULL AND invalidated_at IS NULL`,
        [now, auth.accountId, data.localBranchId]
      );
      const [ins] = await conn.query(
        `INSERT INTO branch_join_codes
           (account_id, hq_branch_id, licence_id, local_branch_id,
            branch_name, shop_name, code_hash, payload_ciphertext,
            created_at, expires_at, created_ip, store_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          auth.accountId, auth.branchId, auth.licenceId, data.localBranchId,
          data.branchName, data.shopName, codeHash(data.code),
          data.payloadCiphertext, now, expiresAt, cleanIp(ip),
          (auth.licence && auth.licence.store_id) || null,
        ]
      );
      await audit.record(conn, {
        actor_type: 'merchant',
        actor_id: auth.accountId,
        account_id: auth.accountId,
        action: 'hub.join_code.created',
        detail: {
          join_code_id: Number(ins.insertId),
          hq_branch_id: Number(auth.branchId),
          licence_id: Number(auth.licenceId),
          local_branch_id: data.localBranchId,
          invalidated_count: Number(invalidated.affectedRows || 0),
          expires_at: expiresAt.toISOString(),
          ip: cleanIp(ip),
        },
        store_id: (auth.licence && auth.licence.store_id) || null,
      });
      return {
        ...publicMetadata({
          local_branch_id: data.localBranchId,
          branch_name: data.branchName,
          shop_name: data.shopName,
          expires_at: expiresAt,
        }),
        expires_in_s: JOIN_CODE_TTL_SECONDS,
        invalidated_count: Number(invalidated.affectedRows || 0),
      };
    });
  } catch (err) {
    // code_hash is UNIQUE across all accounts: a code already issued (by
    // anyone, live or dead) cannot be issued again. The creator already
    // knows the code, so asking them to generate a fresh one leaks
    // nothing they did not send us.
    if (err && err.code === 'ER_DUP_ENTRY') {
      throw new ApiError(409, 'JOIN_CODE_CONFLICT', 'الكود ده مستخدم قبل كده. ولّد كود جديد.', {
        retryable: false,
      });
    }
    throw err;
  }
}

/**
 * Preview: branch/shop names + expiry for a live code, without consuming
 * it. Every failure is invalidCodeError().
 */
async function previewJoinCode(code, ip) {
  const { hash, wellFormed } = lookupHash(code);
  const row = await db.one(
    'SELECT * FROM branch_join_codes WHERE code_hash = ?',
    [hash]
  );
  if (!wellFormed || !isLive(row)) {
    await audit.log({
      actor_type: 'system',
      account_id: row ? Number(row.account_id) : null,
      action: 'hub.join_code.preview_failed',
      detail: { join_code_id: row ? Number(row.id) : null, ip: cleanIp(ip) },
      store_id: row ? row.store_id || null : null,
    });
    throw invalidCodeError();
  }
  await audit.log({
    actor_type: 'system',
    account_id: Number(row.account_id),
    action: 'hub.join_code.previewed',
    detail: {
      join_code_id: Number(row.id),
      local_branch_id: Number(row.local_branch_id),
      ip: cleanIp(ip),
    },
    store_id: row.store_id || null,
  });
  return publicMetadata(row);
}

/**
 * Redeem: consume the code exactly once and return the payload
 * ciphertext + metadata. The row lock serialises concurrent redeems and
 * the conditional UPDATE is the atomic claim: only the transaction that
 * flips used_at from NULL wins, everyone else gets the uniform error.
 * The ciphertext is cleared in the same update that consumes the code.
 */
async function redeemJoinCode(code, ip) {
  const { hash, wellFormed } = lookupHash(code);
  const now = new Date();
  const result = await db.tx(async (conn) => {
    const [rows] = await conn.query(
      'SELECT * FROM branch_join_codes WHERE code_hash = ? FOR UPDATE',
      [hash]
    );
    const row = rows[0] || null;
    const fail = async () => {
      await audit.record(conn, {
        actor_type: 'system',
        account_id: row ? Number(row.account_id) : null,
        action: 'hub.join_code.redeem_failed',
        detail: { join_code_id: row ? Number(row.id) : null, ip: cleanIp(ip) },
        store_id: row ? row.store_id || null : null,
      });
      return { ok: false };
    };
    if (!wellFormed || !isLive(row, now)) return fail();
    const payloadCiphertext = row.payload_ciphertext;
    const [upd] = await conn.query(
      `UPDATE branch_join_codes
          SET used_at = ?, redeemed_ip = ?, payload_ciphertext = NULL
        WHERE id = ? AND used_at IS NULL AND invalidated_at IS NULL
          AND expires_at > ?`,
      [now, cleanIp(ip), row.id, now]
    );
    if (Number(upd.affectedRows || 0) !== 1) return fail();
    await audit.record(conn, {
      actor_type: 'system',
      account_id: Number(row.account_id),
      action: 'hub.join_code.redeemed',
      detail: {
        join_code_id: Number(row.id),
        local_branch_id: Number(row.local_branch_id),
        ip: cleanIp(ip),
      },
      store_id: row.store_id || null,
    });
    return { ok: true, payloadCiphertext, metadata: publicMetadata(row) };
  });
  if (!result.ok) throw invalidCodeError();
  return { payload_ciphertext: result.payloadCiphertext, ...result.metadata };
}

module.exports = {
  // pure logic (unit tested without MariaDB)
  JOIN_CODE_TTL_SECONDS,
  MAX_PAYLOAD_CIPHERTEXT_CHARS,
  normalizeCode,
  codeHash,
  lookupHash,
  validateCreateInput,
  isLive,
  invalidCodeError,
  publicMetadata,
  // operations
  createJoinCode,
  previewJoinCode,
  redeemJoinCode,
};
