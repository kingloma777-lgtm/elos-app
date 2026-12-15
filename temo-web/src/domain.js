'use strict';
// The domain rules. Everything about "when does this account end" is computed
// here from branches, never stored on the account row.
const crypto = require('node:crypto');
const db = require('./db');
const config = require('./config');
const audit = require('./audit');

const DAY = 24 * 60 * 60 * 1000;

// Crockford-ish base32: no I, L, O, U — a key read over the phone has no
// ambiguous characters.
const KEY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function newLicenceKey() {
  const bytes = crypto.randomBytes(20);
  let out = 'TMO-';
  for (let i = 0; i < 20; i += 1) {
    if (i > 0 && i % 4 === 0) out += '-';
    out += KEY_ALPHABET[bytes[i] % 32];
  }
  return out; // TMO-XXXX-XXXX-XXXX-XXXX-XXXX = 28 chars
}

function newPairingCode() {
  // 8 chars = 40 bits. 4 chars (20 bits) is brute-forceable on a LAN and
  // collides by birthday bound after ~1k branches (pairing_code is UNIQUE).
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (const b of bytes) out += KEY_ALPHABET[b % 32];
  return out; // 8 chars, shown in the desktop app
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------
function addDays(date, days) {
  return new Date(new Date(date).getTime() + days * DAY);
}

function planDays(plan) {
  const p = Object.prototype.hasOwnProperty.call(config.prices.plans, plan)
    ? config.prices.plans[plan]
    : null;
  if (!p) throw new Error('unknown plan: ' + plan);
  return p.days; // null for lifetime
}

function amountFor(plan) {
  const p = Object.prototype.hasOwnProperty.call(config.prices.plans, plan)
    ? config.prices.plans[plan]
    : null;
  if (!p) throw new Error('unknown plan: ' + plan);
  return Number(p.amount_egp);
}

function addonAmount(kind) {
  const a = Object.prototype.hasOwnProperty.call(config.prices.addons, kind)
    ? config.prices.addons[kind]
    : null;
  if (!a) throw new Error('unknown addon: ' + kind);
  return Number(a.amount_egp);
}

// ---------------------------------------------------------------------------
// Branch / licence state — the single definition every view uses.
// ---------------------------------------------------------------------------
function branchState(licence, now = new Date()) {
  if (!licence) return 'unlicensed';
  if (licence.status === 'suspended') return 'suspended';
  if (licence.status === 'revoked') return 'revoked';
  if (licence.status === 'expired') return 'expired';
  if (licence.plan === 'lifetime') return 'lifetime';
  // Fail closed: only lifetime may have no expiry. A dated plan with a NULL
  // expiry is corrupt data, not a free lifetime licence.
  if (!licence.expires_at) return 'expired';
  return new Date(licence.expires_at).getTime() > now.getTime() ? 'active' : 'expired';
}

const SELLABLE = new Set(['active', 'lifetime']);

function stateLabelAr(state) {
  return (
    {
      active: 'سارية',
      lifetime: 'مدى الحياة',
      expired: 'منتهية',
      suspended: 'موقوفة',
      revoked: 'ملغاة',
      unlicensed: 'بدون ترخيص',
    }[state] || state
  );
}

// ---------------------------------------------------------------------------
// Account rollup. One SQL shape, used by the list, the detail page, the
// merchant dashboard and the tests, so no two screens can disagree.
// ---------------------------------------------------------------------------
const ROLLUP_SELECT = `
SELECT a.id, a.shop_name, a.owner_name, a.whatsapp, a.governorate, a.plan, a.status,
       a.created_at, a.store_id,
       COUNT(b.id) AS branch_count,
       SUM(CASE WHEN l.id IS NULL THEN 1 ELSE 0 END) AS unlicensed_branches,
       SUM(CASE WHEN l.status IN ('suspended','revoked') THEN 1 ELSE 0 END) AS blocked_branches,
       SUM(CASE WHEN l.status = 'active' AND l.plan = 'lifetime' THEN 1 ELSE 0 END) AS lifetime_branches,
       SUM(CASE WHEN l.status = 'active' AND l.expires_at IS NOT NULL AND l.expires_at > UTC_TIMESTAMP() THEN 1 ELSE 0 END) AS paid_branches,
       SUM(CASE WHEN l.status = 'active' AND l.expires_at IS NOT NULL AND l.expires_at <= UTC_TIMESTAMP() THEN 1 ELSE 0 END) AS lapsed_branches,
       MAX(CASE WHEN l.status = 'active' AND l.expires_at IS NOT NULL THEN l.expires_at END) AS max_expiry,
       MIN(CASE WHEN l.status = 'active' AND l.expires_at IS NOT NULL AND l.expires_at > UTC_TIMESTAMP() THEN l.expires_at END) AS next_expiry
FROM accounts a
LEFT JOIN branches b ON b.account_id = a.id
LEFT JOIN licences l ON l.branch_id = b.id
`;

// Group by every non-aggregated column rather than relying on MySQL's
// functional-dependency detection: MariaDB and MySQL disagree there, and this
// SQL has to behave identically on both.
const ROLLUP_GROUP =
  ' GROUP BY a.id, a.shop_name, a.owner_name, a.whatsapp, a.governorate, a.plan, a.status, a.created_at, a.store_id ';

function num(v) {
  return v === null || v === undefined ? 0 : Number(v);
}

// Turn a rollup row into the single answer the UI shows. `expiry` is the
// furthest paid-through date across branches; lifetime wins over any date.
function deriveAccount(row) {
  const lifetime = num(row.lifetime_branches);
  const paid = num(row.paid_branches);
  const lapsed = num(row.lapsed_branches);
  const blocked = num(row.blocked_branches);
  const unlicensed = num(row.unlicensed_branches);
  const branches = num(row.branch_count);
  const sellable = lifetime + paid;
  const stored = row.status;
  const derivedStatus =
    stored === 'suspended' || stored === 'closed'
      ? stored
      : sellable > 0
        ? 'active'
        : 'expired';
  return {
    ...row,
    branch_count: branches,
    unlicensed_branches: unlicensed,
    blocked_branches: blocked,
    lifetime_branches: lifetime,
    paid_branches: paid,
    lapsed_branches: lapsed,
    // Licence-level count: how many branches hold a valid licence.
    sellable_branches: sellable,
    // What is actually selling: an administrative suspension silences every
    // branch, so this is the number a screen may show as "working".
    selling_branches: derivedStatus === 'active' ? sellable : 0,
    derived_status: derivedStatus,
    expiry: lifetime > 0 ? null : row.max_expiry || null,
    expiry_kind: lifetime > 0 ? 'lifetime' : row.max_expiry ? 'dated' : 'none',
    next_expiry: row.next_expiry || null,
  };
}

// A rollup is internally consistent when every branch is in exactly one bucket.
// The tests call this; the operator list calls it in development.
function assertConsistent(account) {
  const sum =
    account.unlicensed_branches +
    account.blocked_branches +
    account.lifetime_branches +
    account.paid_branches +
    account.lapsed_branches;
  if (sum !== account.branch_count) {
    throw new Error(
      `rollup mismatch for account ${account.id}: buckets=${sum} branches=${account.branch_count}`
    );
  }
  if (account.sellable_branches > account.branch_count) {
    throw new Error(`rollup mismatch for account ${account.id}: sellable exceeds branches`);
  }
  return true;
}

async function accountRollup(accountId) {
  const row = await db.one(ROLLUP_SELECT + ' WHERE a.id = ? ' + ROLLUP_GROUP, [accountId]);
  return row ? deriveAccount(row) : null;
}

async function accountList({ search = '', status = '', limit = 100, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (search) {
    where.push('(a.shop_name LIKE ? OR a.whatsapp LIKE ? OR a.owner_name LIKE ?)');
    const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    params.push(like, like, like);
  }
  if (status) {
    where.push('a.status = ?');
    params.push(status);
  }
  const sql =
    ROLLUP_SELECT +
    (where.length ? ' WHERE ' + where.join(' AND ') : '') +
    ROLLUP_GROUP +
    ' ORDER BY a.id DESC LIMIT ? OFFSET ?';
  params.push(Number(limit), Number(offset));
  const rows = await db.all(sql, params);
  return rows.map(deriveAccount);
}

// Branches of one account with their licence state attached. Used by the
// operator detail page and by the merchant dashboard.
async function branchesOf(accountId) {
  const rows = await db.all(
    `SELECT b.id, b.name, b.is_hq, b.pairing_code, b.created_at,
            l.id AS licence_id, l.plan, l.status AS licence_status, l.started_at,
            l.expires_at, l.update_entitlement_until,
            RIGHT(l.licence_key, 9) AS licence_key_suffix,
            l.activated_at, l.device_fingerprint
     FROM branches b
     LEFT JOIN licences l ON l.branch_id = b.id
     WHERE b.account_id = ?
     ORDER BY b.is_hq DESC, b.id ASC`,
    [accountId]
  );
  const now = new Date();
  return rows.map((r) => ({
    ...r,
    licence: r.licence_id
      ? {
          id: r.licence_id,
          plan: r.plan,
          status: r.licence_status,
          started_at: r.started_at,
          expires_at: r.expires_at,
          update_entitlement_until: r.update_entitlement_until,
          licence_key_suffix: r.licence_key_suffix,
          activated_at: r.activated_at,
          device_fingerprint: r.device_fingerprint,
        }
      : null,
    state: branchState(
      r.licence_id
        ? { status: r.licence_status, plan: r.plan, expires_at: r.expires_at }
        : null,
      now
    ),
  }));
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

// Update entitlement: how long the buyer may install new versions. A lifetime
// licence never expires but only carries one year of updates, which is what the
// landing page promises.
function entitlementFor(plan, startedAt, expiresAt) {
  if (plan === 'lifetime') return addDays(startedAt, 365);
  if (expiresAt) return addDays(expiresAt, config.graceDays);
  return null;
}

async function issueLicence(conn, { branchId, plan, actor, reason = null }) {
  const started = new Date();
  const days = planDays(plan);
  const expires = days === null ? null : addDays(started, days);
  const licenceKey = newLicenceKey();
  const entitlement = entitlementFor(plan, started, expires);

  const [res] = await conn.query(
    `INSERT INTO licences
       (branch_id, plan, started_at, expires_at, update_entitlement_until, status, licence_key)
     VALUES (?,?,?,?,?,'active',?)`,
    [branchId, plan, started, expires, entitlement, licenceKey]
  );
  const licenceId = res.insertId;
  await conn.query('UPDATE branches SET licence_id = ? WHERE id = ?', [licenceId, branchId]);
  return {
    id: licenceId,
    branch_id: branchId,
    plan,
    started_at: started,
    expires_at: expires,
    update_entitlement_until: entitlement,
    licence_key: licenceKey,
  };
}

async function extendLicence(conn, licence, days) {
  // Extending must never resurrect a stopped licence or turn a lifetime
  // licence into a dated one (expires_at NULL -> now+days did exactly that).
  if (licence.plan === 'lifetime') throw new Error('lifetime licence cannot be extended');
  if (licence.status === 'suspended' || licence.status === 'revoked') {
    throw new Error('stopped licence cannot be extended; reactivate explicitly first');
  }
  if (!Number.isFinite(days) || days <= 0) throw new Error('invalid extension days');
  const from =
    licence.expires_at && new Date(licence.expires_at).getTime() > Date.now()
      ? new Date(licence.expires_at)
      : new Date();
  const expires = addDays(from, days);
  const entitlement = addDays(expires, config.graceDays);
  // Conditional: extending must never silently reactivate a suspended or
  // revoked licence (that is the separate, reasoned reactivate action), and
  // must never date a lifetime licence.
  const [res] = await conn.query(
    `UPDATE licences SET expires_at = ?, update_entitlement_until = ?, status = 'active'
      WHERE id = ? AND plan <> 'lifetime' AND status IN ('active','expired')`,
    [expires, entitlement, licence.id]
  );
  if (!res.affectedRows) {
    const err = new Error('licence is suspended, revoked or lifetime; not extendable');
    err.code = 'LICENCE_NOT_EXTENDABLE';
    throw err;
  }
  return { from, expires, entitlement };
}

// ---------------------------------------------------------------------------
// WhatsApp helpers. Egyptian numbers are stored as digits only (01xxxxxxxxx).
// ---------------------------------------------------------------------------
function normalizeWhatsapp(input) {
  const digits = String(input || '').replace(/[^\d+]/g, '');
  if (!digits) return null;
  let d = digits.replace(/^\+/, '');
  if (d.startsWith('0020')) d = d.slice(4);
  if (d.startsWith('20') && d.length >= 12) d = '0' + d.slice(2);
  if (!/^0\d{9,11}$/.test(d)) return null;
  return d;
}

function waLink(whatsapp, text) {
  let d = String(whatsapp || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '20' + d.slice(1);
  else if (!d.startsWith('20')) d = '20' + d;
  return `https://wa.me/${d}${text ? '?text=' + encodeURIComponent(text) : ''}`;
}

// ---------------------------------------------------------------------------
// Small formatters used by every view.
// ---------------------------------------------------------------------------
function iso(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function dateOnly(value) {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().slice(0, 10);
}

function dateTime(value) {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

/**
 * الأرقام العربية-الهندية (٠١٢…) للعرض في الصفحة العربية.
 * الأرقام اللاتينية تبقى في الأرقام التي تُنسخ أو تُطابق (الأسعار في اللوحة،
 * أكواد الترخيص) — التحويل هنا للعرض وحده.
 */
const ARABIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

function arabicDigits(value) {
  return String(value).replace(/[0-9]/g, (d) => ARABIC_DIGITS[Number(d)]);
}

function money(amount) {
  const n = Number(amount || 0);
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

module.exports = {
  DAY,
  arabicDigits,
  newLicenceKey,
  newPairingCode,
  addDays,
  planDays,
  amountFor,
  addonAmount,
  branchState,
  stateLabelAr,
  SELLABLE,
  ROLLUP_SELECT,
  ROLLUP_GROUP,
  deriveAccount,
  assertConsistent,
  accountRollup,
  accountList,
  branchesOf,
  issueLicence,
  extendLicence,
  entitlementFor,
  normalizeWhatsapp,
  waLink,
  iso,
  dateOnly,
  dateTime,
  money,
  audit,
};
