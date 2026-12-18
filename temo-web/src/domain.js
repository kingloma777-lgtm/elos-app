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

// Whole days since a payment was received, for the refund window.
// DATETIME has second precision and the engines disagree on fractional
// seconds: MariaDB truncates, MySQL 8.4 rounds. A payment recorded "now"
// with >=500ms therefore reads back up to half a second in the future on
// MySQL, and a naive floor() makes its age -1 day — refund refused on the
// day it was paid, intermittently. A sub-two-second future timestamp is
// that rounding (or trivial clock skew), age 0. Anything further in the
// future is a genuinely future-dated payment and stays negative, so the
// eligibility guard still refuses it.
function refundAgeDays(receivedAt, now = new Date()) {
  const ageMs = new Date(now).getTime() - new Date(receivedAt).getTime();
  if (ageMs < 0 && ageMs > -2000) return 0;
  return Math.floor(ageMs / DAY);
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
SELECT a.id, a.shop_name, a.owner_name, a.whatsapp, a.owner_email, a.owner_email_verified_at, a.governorate, a.plan, a.status,
       a.created_at, a.store_id,
       COUNT(b.id) AS branch_count,
       SUM(CASE WHEN l.id IS NULL THEN 1 ELSE 0 END) AS unlicensed_branches,
       SUM(CASE WHEN l.status IN ('suspended','revoked') THEN 1 ELSE 0 END) AS blocked_branches,
       SUM(CASE WHEN l.status = 'active' AND l.plan = 'lifetime' THEN 1 ELSE 0 END) AS lifetime_branches,
       SUM(CASE WHEN l.status = 'active' AND l.expires_at IS NOT NULL AND l.expires_at > UTC_TIMESTAMP() THEN 1 ELSE 0 END) AS paid_branches,
       SUM(CASE WHEN l.status = 'expired' OR (l.status = 'active' AND l.plan <> 'lifetime' AND (l.expires_at IS NULL OR l.expires_at <= UTC_TIMESTAMP())) THEN 1 ELSE 0 END) AS lapsed_branches,
       MAX(CASE WHEN l.status IN ('active','expired') AND l.expires_at IS NOT NULL THEN l.expires_at END) AS max_expiry,
       MIN(CASE WHEN l.status = 'active' AND l.expires_at IS NOT NULL AND l.expires_at > UTC_TIMESTAMP() THEN l.expires_at END) AS next_expiry
FROM accounts a
LEFT JOIN branches b ON b.account_id = a.id
LEFT JOIN licences l ON l.branch_id = b.id
`;

// Group by every non-aggregated column rather than relying on MySQL's
// functional-dependency detection: MariaDB and MySQL disagree there, and this
// SQL has to behave identically on both.
const ROLLUP_GROUP =
  ' GROUP BY a.id, a.shop_name, a.owner_name, a.whatsapp, a.owner_email, a.owner_email_verified_at, a.governorate, a.plan, a.status, a.created_at, a.store_id ';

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

// Pure filter builders: routes and unit tests share exactly one definition of
// what a filter means, and every value stays a bound parameter.
function likeParam(search) {
  return `%${String(search).replace(/[\\%_]/g, '\\$&')}%`;
}

function buildAccountFilter({ search = '', status = '', plan = '' } = {}) {
  const where = [];
  const params = [];
  if (search) {
    where.push('(a.shop_name LIKE ? OR a.whatsapp LIKE ? OR a.owner_name LIKE ?)');
    const like = likeParam(search);
    params.push(like, like, like);
  }
  if (['active', 'suspended', 'closed'].includes(status)) {
    where.push('a.status = ?');
    params.push(status);
  }
  if (['trial', 'annual', 'lifetime'].includes(plan)) {
    where.push('a.plan = ?');
    params.push(plan);
  }
  return { where, params };
}

function buildPaymentFilter({ state = '', method = '', plan = '', search = '', planColumn = false } = {}) {
  const where = [];
  const params = [];
  if (['pending', 'confirmed', 'refunded'].includes(state)) {
    where.push('p.state = ?');
    params.push(state);
  }
  if (Object.prototype.hasOwnProperty.call(config.prices.payment_methods, method)) {
    where.push('p.method = ?');
    params.push(method);
  }
  if (isPaymentPlan(plan)) {
    // plan column may not exist on a not-yet-migrated DB; the note fallback
    // written by insertPayment keeps legacy rows findable either way.
    where.push(planColumn ? '(p.plan = ? OR p.note LIKE ?)' : '(p.note LIKE ?)');
    if (planColumn) params.push(plan);
    params.push(likeParam(plan));
  }
  if (search) {
    where.push('(a.shop_name LIKE ? OR a.whatsapp LIKE ? OR p.reference LIKE ?)');
    const like = likeParam(search);
    params.push(like, like, like);
  }
  return { where, params };
}

function buildLeadFilter({ state = '', search = '' } = {}) {
  const where = [];
  const params = [];
  if (['new', 'contacted', 'won', 'dropped'].includes(state)) {
    where.push('state = ?');
    params.push(state);
  }
  if (search) {
    where.push('(shop_name LIKE ? OR whatsapp LIKE ? OR governorate LIKE ?)');
    const like = likeParam(search);
    params.push(like, like, like);
  }
  return { where, params };
}

function buildAuditFilter({ action = '', actorType = '', accountId = '', search = '' } = {}) {
  const where = [];
  const params = [];
  if (/^[a-z0-9_.-]{1,64}$/i.test(action)) {
    where.push('au.action = ?');
    params.push(action);
  }
  if (['operator', 'merchant', 'system'].includes(actorType)) {
    where.push('au.actor_type = ?');
    params.push(actorType);
  }
  if (/^\d+$/.test(String(accountId))) {
    where.push('au.account_id = ?');
    params.push(Number(accountId));
  }
  if (search) {
    where.push('(au.action LIKE ? OR acc.shop_name LIKE ? OR au.reason LIKE ?)');
    const like = likeParam(search);
    params.push(like, like, like);
  }
  return { where, params };
}

function buildLicenceFilter({ state = '', plan = '', expiringDays = '', search = '' } = {}) {
  const where = [];
  const params = [];
  if (['active', 'expired', 'suspended', 'revoked'].includes(state)) {
    where.push('l.status = ?');
    params.push(state);
  }
  if (['trial', 'annual', 'lifetime'].includes(plan)) {
    where.push('l.plan = ?');
    params.push(plan);
  }
  if (search) {
    // Search needs the account/branch joins the licences list already has.
    // The key itself is searchable by suffix/full value, but list views only
    // ever render the suffix; revealing the full key is an owner-only POST.
    where.push('(a.shop_name LIKE ? OR a.whatsapp LIKE ? OR a.owner_name LIKE ? OR b.name LIKE ? OR l.licence_key LIKE ?)');
    const like = likeParam(search);
    params.push(like, like, like, like, like);
  }
  const days = Number(expiringDays);
  if ([7, 30, 90].includes(days)) {
    where.push("l.status = 'active' AND l.expires_at IS NOT NULL AND l.expires_at > UTC_TIMESTAMP() AND l.expires_at <= UTC_TIMESTAMP() + INTERVAL ? DAY");
    params.push(days);
  }
  return { where, params };
}

// One pagination shape for every list page. Clamps instead of trusting query
// strings: page/perPage arrive from the URL.
function pagination({ page = 1, perPage = 25, total = 0 } = {}) {
  const per = Math.min(100, Math.max(5, Math.floor(Number(perPage)) || 25));
  const pages = Math.max(1, Math.ceil((Number(total) || 0) / per));
  const current = Math.min(pages, Math.max(1, Math.floor(Number(page)) || 1));
  return { page: current, perPage: per, pages, total: Number(total) || 0, offset: (current - 1) * per };
}

async function accountList({ search = '', status = '', plan = '', limit = 100, offset = 0 } = {}) {
  const { where, params } = buildAccountFilter({ search, status, plan });
  const sql =
    ROLLUP_SELECT +
    (where.length ? ' WHERE ' + where.join(' AND ') : '') +
    ROLLUP_GROUP +
    ' ORDER BY a.id DESC LIMIT ? OFFSET ?';
  params.push(Number(limit), Number(offset));
  const rows = await db.all(sql, params);
  return rows.map(deriveAccount);
}

async function accountCount({ search = '', status = '', plan = '' } = {}) {
  const { where, params } = buildAccountFilter({ search, status, plan });
  const row = await db.one(
    'SELECT COUNT(*) AS n FROM accounts a' + (where.length ? ' WHERE ' + where.join(' AND ') : ''),
    params
  );
  return row ? Number(row.n) : 0;
}

function daysLeft(expiresAt, now = new Date()) {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt).getTime() - new Date(now).getTime();
  return Number.isNaN(ms) ? null : Math.ceil(ms / DAY);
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

async function issueLicence(conn, { branchId, plan, actor, reason = null, durationDays = null }) {
  const started = new Date();
  let days = planDays(plan);
  if (durationDays !== null && durationDays !== undefined && durationDays !== '') {
    const custom = Number(durationDays);
    if (plan === 'lifetime' || !Number.isInteger(custom) || custom < 1 || custom > 3650) {
      const err = new Error('invalid licence duration');
      err.code = 'LICENCE_DURATION_INVALID';
      throw err;
    }
    days = custom;
  }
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

// Regenerate replaces the key itself: the old key stops working at once and
// the device binding is cleared so the client activates the new key on the
// intended machine. Status/expiry/plan are untouched (revoked stays revoked).
async function regenerateLicenceKey(conn, licence) {
  const licenceKey = newLicenceKey();
  const [res] = await conn.query(
    `UPDATE licences
        SET licence_key = ?, activated_at = NULL, device_fingerprint = NULL,
            device_install_id = NULL, device_parts = NULL
      WHERE id = ?`,
    [licenceKey, licence.id]
  );
  if (!res.affectedRows) throw new Error('licence not found');
  return licenceKey;
}

// Plain-text handover for WhatsApp/print. Pure so the exact wording the
// client receives is unit-tested; callers pass already-labelled plan/expiry.
function licenceShareText({ shopName, branchName, planLabel, expiresAt, licenceKey }) {
  const lines = [
    'أهلًا ' + (shopName || 'بك') + '،',
    'ده مفتاح ترخيص برنامج تيمو' + (branchName ? ' لفرع ' + branchName : '') + ':',
    licenceKey,
    'الخطة: ' + (planLabel || '—'),
    expiresAt ? 'الانتهاء: ' + dateOnly(expiresAt) : 'الانتهاء: مدى الحياة',
    'افتح البرنامج والصق المفتاح في شاشة التفعيل. المفتاح بيتربط بأول جهاز يفعّله، فما تبعتوش لحد تاني.',
  ];
  return lines.join('\n');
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

const PLACEHOLDER_WA = new Set(['201000000000', '201111111111', '201234567890']);
/** رقم دعم صالح للعرض فقط — المؤقت/المختلق = غير مضبوط في كل اللوحات. */
function supportWhatsapp() {
  const n = config.supportWhatsapp || '';
  return /^20\d{10}$/.test(n) && !PLACEHOLDER_WA.has(n) ? n : '';
}

function waLink(whatsapp, text) {
  // Only a real Egyptian mobile becomes a link. A trial account's synthetic
  // whatsapp value ('T' + hex digest) used to have its non-digits stripped
  // here, producing a wa.me link to a random stranger's number.
  const local = normalizeWhatsapp(whatsapp);
  if (!local || !/^01[0125]\d{8}$/.test(local)) return null;
  const d = '20' + local.slice(1);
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

// ---------------------------------------------------------------------------
// Payments carry what they buy, and confirming one applies it.
//
// Before this, a payment's plan lived only in the Arabic note text and
// confirming changed nothing but the payment row: the operator then extended
// or converted by hand, which is exactly how a shop ends up paid-but-expired
// or extended twice. Now: payments.plan ('annual' | 'lifetime' |
// 'addon:mobile_seat'), applied inside the confirm transaction behind the
// pending->confirmed CAS, so a double confirm is a no-op by construction.
// Refund reverses using the snapshot stored in the payment.confirmed audit
// detail — no extra columns, and the audit row is the receipt of what moved.
// ---------------------------------------------------------------------------
const PAYMENT_PLANS = ['annual', 'lifetime'];

function isPaymentPlan(plan) {
  if (PAYMENT_PLANS.includes(plan)) return true;
  if (typeof plan === 'string' && plan.startsWith('addon:')) {
    return Object.prototype.hasOwnProperty.call(config.prices.addons, plan.slice(6));
  }
  return false;
}

function addonKindOf(plan) {
  return typeof plan === 'string' && plan.startsWith('addon:') ? plan.slice(6) : null;
}

function paymentPlanAmount(plan) {
  const kind = addonKindOf(plan);
  return kind ? addonAmount(kind) : amountFor(plan);
}

function paymentPlanDays(plan) {
  const kind = addonKindOf(plan);
  if (kind) return config.prices.addons[kind].days;
  return planDays(plan); // null for lifetime
}

// The plan a payment buys: the column when present, else the legacy note
// ("خطة annual لفرع …") written before the column existed.
function parsePaymentPlan(payment) {
  if (!payment) return null;
  if (isPaymentPlan(payment.plan)) return payment.plan;
  const note = String(payment.note || '');
  const m = note.match(/\b(annual|lifetime|addon:[a-z_]+)\b/);
  return m && isPaymentPlan(m[1]) ? m[1] : null;
}

function paymentError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function licenceSnapshot(licence) {
  if (!licence) return null;
  return {
    plan: licence.plan,
    status: licence.status,
    started_at: iso(licence.started_at),
    expires_at: iso(licence.expires_at),
    update_entitlement_until: iso(licence.update_entitlement_until),
  };
}

// Pure: what confirming `plan` does to this licence/addon at `now`.
// Throws coded errors the route turns into a flash; the transaction rolls
// back, so a refused application leaves the payment pending, not half-done.
function computePaymentApplication({ plan, licence = null, addon = null, now = new Date(), days, graceDays } = {}) {
  if (!isPaymentPlan(plan)) throw paymentError('PLAN_UNKNOWN', 'خطة الدفعة غير معروفة: ' + plan);
  const at = new Date(now);
  const grace = graceDays === undefined ? config.graceDays : graceDays;
  const span = days === undefined ? paymentPlanDays(plan) : days;

  const kind = addonKindOf(plan);
  if (kind) {
    const live = addon && addon.status === 'active' && addon.expires_at && new Date(addon.expires_at) > at;
    const base = live ? new Date(addon.expires_at) : at;
    return {
      kind: 'addon',
      action: live ? 'addon_extended' : 'addon_created',
      addonKind: kind,
      days: span,
      prev: addon ? { status: addon.status, expires_at: iso(addon.expires_at), seats: Number(addon.seats) || 1 } : null,
      set: {
        kind,
        seats: addon ? Number(addon.seats) || 1 : (config.prices.addons[kind].seats || 1),
        expires_at: addDays(base, span),
        status: 'active',
      },
    };
  }

  if (!licence) throw paymentError('LICENCE_MISSING', 'مفيش ترخيص على الفرع ده عشان الدفعة تتطبق عليه.');
  if (licence.status === 'suspended' || licence.status === 'revoked') {
    throw paymentError('LICENCE_NOT_EXTENDABLE', 'الترخيص موقوف/ملغي — الدفعة فضلت قيد المراجعة. فعّل الترخيص الأول لو ده المقصود.');
  }
  const prev = licenceSnapshot(licence);

  if (plan === 'lifetime') {
    if (licence.plan === 'lifetime') {
      return { kind: 'none', action: 'already_lifetime', days: null, prev, set: null, warning: 'الفرع مدى الحياة أصلًا — الدفعة اتأكدت من غير تغيير في الترخيص.' };
    }
    return {
      kind: 'licence',
      action: licence.plan === 'trial' ? 'converted_to_lifetime' : 'upgraded_to_lifetime',
      days: null,
      prev,
      set: {
        plan: 'lifetime',
        started_at: at,
        expires_at: null,
        update_entitlement_until: addDays(at, 365),
        status: 'active',
      },
    };
  }

  // annual
  if (licence.plan === 'lifetime') {
    throw paymentError('PAYMENT_PLAN_CONFLICT', 'الفرع مدى الحياة — دفعة سنوية مش هتتطبق عليه. راجع الخطة أو اعمل استرداد.');
  }
  if (licence.plan === 'trial') {
    const expires = addDays(at, span);
    return {
      kind: 'licence',
      action: 'converted_to_annual',
      days: span,
      prev,
      set: {
        plan: 'annual',
        started_at: at,
        expires_at: expires,
        update_entitlement_until: addDays(expires, grace),
        status: 'active',
      },
    };
  }
  const base = licence.expires_at && new Date(licence.expires_at) > at ? new Date(licence.expires_at) : at;
  const expires = addDays(base, span);
  return {
    kind: 'licence',
    action: 'extended_annual',
    days: span,
    prev,
    set: {
      plan: 'annual',
      started_at: licence.started_at ? new Date(licence.started_at) : at,
      expires_at: expires,
      update_entitlement_until: addDays(expires, grace),
      status: 'active',
    },
  };
}

// Pure: what refunding undoes. `applied` is the payment.confirmed audit
// detail. When nothing else touched the licence since, restore the exact
// pre-payment snapshot; when later payments stacked on top, subtract only
// this payment's span. Anything ambiguous is manual_review, never a guess
// that could silently kill a paying shop's licence.
function computeRefundReversal({ plan, licence = null, addon = null, applied = null, now = new Date(), days, graceDays } = {}) {
  const at = new Date(now);
  const grace = graceDays === undefined ? config.graceDays : graceDays;
  if (!plan || !applied) return { kind: 'none', action: 'manual_review', manual: true, reason: 'no_applied_record', set: null };
  const span = days === undefined ? (applied.days === undefined ? paymentPlanDays(plan) : applied.days) : days;
  const prev = applied.prev || null;

  const kind = addonKindOf(plan);
  if (kind) {
    if (!addon || !addon.expires_at) return { kind: 'none', action: 'manual_review', manual: true, reason: 'addon_missing', set: null };
    const expires = addDays(new Date(addon.expires_at), -(span || 365));
    return {
      kind: 'addon',
      action: 'addon_reversed',
      manual: false,
      set: { kind, seats: Number(addon.seats) || 1, expires_at: expires, status: expires > at ? 'active' : 'expired' },
    };
  }

  if (!licence) return { kind: 'none', action: 'manual_review', manual: true, reason: 'licence_missing', set: null };
  if (licence.status === 'suspended' || licence.status === 'revoked') {
    return { kind: 'none', action: 'manual_review', manual: true, reason: 'licence_stopped', set: null };
  }

  const appliedExpiry = applied.expires_at ? new Date(applied.expires_at).getTime() : null;
  const currentExpiry = licence.expires_at ? new Date(licence.expires_at).getTime() : null;
  const untouched = appliedExpiry !== null && currentExpiry !== null && Math.abs(appliedExpiry - currentExpiry) < 2000;

  if (plan === 'lifetime') {
    if (licence.plan !== 'lifetime') return { kind: 'none', action: 'manual_review', manual: true, reason: 'licence_changed', set: null };
    if (!prev) return { kind: 'none', action: 'manual_review', manual: true, reason: 'no_snapshot', set: null };
    const expires = prev.expires_at ? new Date(prev.expires_at) : at;
    return {
      kind: 'licence',
      action: 'lifetime_reversed',
      manual: false,
      set: {
        plan: prev.plan === 'lifetime' ? 'annual' : prev.plan,
        started_at: prev.started_at ? new Date(prev.started_at) : at,
        expires_at: expires,
        update_entitlement_until: prev.update_entitlement_until ? new Date(prev.update_entitlement_until) : addDays(expires, grace),
        status: expires > at ? 'active' : 'expired',
      },
    };
  }

  // annual
  if (licence.plan === 'lifetime') {
    return { kind: 'none', action: 'manual_review', manual: true, reason: 'upgraded_since', set: null };
  }
  if (untouched && prev) {
    const expires = prev.expires_at ? new Date(prev.expires_at) : at;
    return {
      kind: 'licence',
      action: 'restored_snapshot',
      manual: false,
      set: {
        plan: prev.plan,
        started_at: prev.started_at ? new Date(prev.started_at) : at,
        expires_at: expires,
        update_entitlement_until: prev.update_entitlement_until ? new Date(prev.update_entitlement_until) : addDays(expires, grace),
        status: expires > at ? 'active' : 'expired',
      },
    };
  }
  if (!licence.expires_at || !span) return { kind: 'none', action: 'manual_review', manual: true, reason: 'no_expiry', set: null };
  const expires = addDays(new Date(licence.expires_at), -span);
  return {
    kind: 'licence',
    action: 'annual_reversed',
    manual: false,
    set: {
      plan: licence.plan,
      started_at: licence.started_at ? new Date(licence.started_at) : at,
      expires_at: expires,
      update_entitlement_until: addDays(expires, grace),
      status: expires > at ? 'active' : 'expired',
    },
  };
}

// payments.plan arrives via schema.sql (fresh DBs) + the migrate.js COLUMNS
// entry documented in DASHBOARD-CHECKPOINT.md (live DB). Until that ALTER
// runs, code must not crash: detect once, fall back to the note encoding.
let planColumnCache = null;
async function hasPaymentsPlanColumn(query) {
  if (planColumnCache !== null) return planColumnCache;
  try {
    const run = query || ((sql, params) => db.q(sql, params));
    const rows = await run(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND COLUMN_NAME = 'plan'`,
      []
    );
    // db.q returns rows; conn.query returns [rows, fields]. Accept both.
    const list = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0] : rows;
    planColumnCache = Boolean(Array.isArray(list) && list.length);
  } catch (_err) {
    planColumnCache = false;
  }
  return planColumnCache;
}
function resetPlanColumnCache() {
  planColumnCache = null;
}

async function insertPayment(conn, fields) {
  const { accountId, branchId = null, amount, method, reference, recordedBy, state = 'pending', plan = null, note = null } = fields;
  const withPlan = plan && (await hasPaymentsPlanColumn((sql, params) => conn.query(sql, params)));
  const finalNote = plan && !withPlan ? [note, 'خطة ' + plan].filter(Boolean).join(' · ') : note;
  const cols = ['account_id', 'branch_id', 'amount_egp', 'method', 'reference', 'received_at', 'recorded_by', 'state', 'note'];
  const vals = [accountId, branchId, amount, method, reference, new Date(), recordedBy, state, finalNote];
  if (withPlan) {
    cols.push('plan');
    vals.push(plan);
  }
  const [res] = await conn.query(
    `INSERT INTO payments (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`,
    vals
  );
  return res.insertId;
}

async function paymentLicence(conn, payment) {
  const [rows] = await conn.query(
    `SELECT l.*, b.id AS branch_id, b.name AS branch_name, a.status AS account_status
       FROM licences l JOIN branches b ON b.id = l.branch_id
       JOIN accounts a ON a.id = b.account_id
      WHERE b.account_id = ? ${payment.branch_id ? 'AND b.id = ?' : ''}
      ORDER BY b.is_hq DESC, b.id ASC LIMIT 1 FOR UPDATE`,
    payment.branch_id ? [payment.account_id, payment.branch_id] : [payment.account_id]
  );
  return rows[0] || null;
}

// Confirm + apply, atomically. Caller owns the transaction. Returns
// { already } when the CAS loses (double confirm / refunded), otherwise the
// application result. Throws coded errors -> caller rolls back, payment
// stays pending.
async function applyPayment(conn, payment, { actorType = 'operator', actorId = null, now = new Date() } = {}) {
  const [upd] = await conn.query(
    "UPDATE payments SET state = 'confirmed' WHERE id = ? AND state = 'pending'",
    [payment.id]
  );
  if (!upd.affectedRows) return { already: true, applied: false };

  const plan = parsePaymentPlan(payment);
  const detail = {
    payment_id: payment.id,
    amount_egp: Number(payment.amount_egp),
    plan,
    branch_id: payment.branch_id || null,
  };
  if (!plan) {
    // Legacy row with no recoverable plan: confirm the money, flag loudly
    // that no licence moved, instead of guessing.
    detail.action = 'confirmed_without_plan';
    detail.plan_missing = true;
    await audit.record(conn, { actor_type: actorType, actor_id: actorId, account_id: payment.account_id, action: 'payment.confirmed', detail });
    return { already: false, applied: false, planMissing: true, detail };
  }

  const kind = addonKindOf(plan);
  let result;
  if (kind) {
    const [accRows] = await conn.query('SELECT status FROM accounts WHERE id = ?', [payment.account_id]);
    if (accRows[0] && accRows[0].status !== 'active') {
      throw paymentError('ACCOUNT_NOT_ACTIVE', 'الحساب موقوف/مقفول — الدفعة فضلت قيد المراجعة. فعّل الحساب الأول لو ده المقصود.');
    }
    const [rows] = await conn.query(
      'SELECT * FROM addons WHERE account_id = ? AND kind = ? ORDER BY id DESC LIMIT 1 FOR UPDATE',
      [payment.account_id, kind]
    );
    const addon = rows[0] || null;
    result = computePaymentApplication({ plan, addon, now });
    if (addon && result.action === 'addon_extended') {
      await conn.query('UPDATE addons SET expires_at = ?, status = ? WHERE id = ?', [result.set.expires_at, result.set.status, addon.id]);
      detail.addon_id = addon.id;
    } else {
      const [ins] = await conn.query(
        'INSERT INTO addons (account_id, kind, seats, expires_at, status, created_at) VALUES (?,?,?,?,?,?)',
        [payment.account_id, kind, result.set.seats, result.set.expires_at, 'active', new Date(now)]
      );
      detail.addon_id = ins.insertId;
    }
    detail.expires_at = iso(result.set.expires_at);
  } else {
    const licence = await paymentLicence(conn, payment);
    if (licence && licence.account_status && licence.account_status !== 'active') {
      throw paymentError('ACCOUNT_NOT_ACTIVE', 'الحساب موقوف/مقفول — الدفعة فضلت قيد المراجعة. فعّل الحساب الأول لو ده المقصود.');
    }
    result = computePaymentApplication({ plan, licence, now });
    detail.licence_id = licence ? licence.id : null;
    detail.branch_id = licence ? licence.branch_id : payment.branch_id || null;
    if (result.set) {
      await conn.query(
        `UPDATE licences SET plan = ?, started_at = ?, expires_at = ?,
                update_entitlement_until = ?, status = ?
          WHERE id = ? AND status IN ('active','expired')`,
        [result.set.plan, result.set.started_at, result.set.expires_at, result.set.update_entitlement_until, result.set.status, licence.id]
      );
      // Account plan follows the money, never downgrades a lifetime account.
      if (plan === 'lifetime') {
        await conn.query("UPDATE accounts SET plan = 'lifetime' WHERE id = ?", [payment.account_id]);
      } else {
        await conn.query("UPDATE accounts SET plan = 'annual' WHERE id = ? AND plan = 'trial'", [payment.account_id]);
      }
      detail.expires_at = iso(result.set.expires_at);
    }
    if (result.warning) detail.warning = result.warning;
  }
  detail.action = result.action;
  detail.days = result.days;
  detail.prev = result.prev;
  await audit.record(conn, { actor_type: actorType, actor_id: actorId, account_id: payment.account_id, action: 'payment.confirmed', detail });
  return { already: false, applied: result.kind !== 'none', convertedTrial: Boolean(result.prev && result.prev.plan === 'trial' && result.kind === 'licence'), detail, result };
}

// Refund + reverse, atomically. Same CAS discipline as confirm.
async function reversePayment(conn, payment, { actorType = 'operator', actorId = null, reason = null, now = new Date() } = {}) {
  const [upd] = await conn.query(
    "UPDATE payments SET state = 'refunded' WHERE id = ? AND state = 'confirmed'",
    [payment.id]
  );
  if (!upd.affectedRows) return { already: true, reversed: false };

  const plan = parsePaymentPlan(payment);
  // The applied snapshot: latest payment.confirmed audit row for this payment.
  // Targeted lookup by payment_id: scanning only the newest 50 confirmed
  // rows made refunds of older payments (busy accounts) silently degrade
  // to manual_review with the licence never reversed.
  let rows;
  try {
    [rows] = await conn.query(
      `SELECT detail FROM audit
        WHERE account_id = ? AND action = 'payment.confirmed'
          AND CAST(JSON_EXTRACT(detail, '$.payment_id') AS UNSIGNED) = ?
        ORDER BY id DESC LIMIT 5`,
      [payment.account_id, payment.id]
    );
  } catch (_err) {
    [rows] = await conn.query(
      "SELECT detail FROM audit WHERE account_id = ? AND action = 'payment.confirmed' ORDER BY id DESC LIMIT 500",
      [payment.account_id]
    );
  }
  let applied = null;
  for (const row of rows) {
    let d = row.detail;
    if (typeof d === 'string') {
      try { d = JSON.parse(d); } catch (_e) { d = null; }
    }
    if (d && Number(d.payment_id) === Number(payment.id)) { applied = d; break; }
  }

  const kind = plan ? addonKindOf(plan) : null;
  let licence = null;
  let addon = null;
  if (kind) {
    const [a] = await conn.query(
      'SELECT * FROM addons WHERE account_id = ? AND kind = ? ORDER BY id DESC LIMIT 1 FOR UPDATE',
      [payment.account_id, kind]
    );
    addon = a[0] || null;
  } else if (plan) {
    licence = await paymentLicence(conn, payment);
  }
  const reversal = computeRefundReversal({ plan, licence, addon, applied, now });
  if (reversal.kind === 'licence' && reversal.set && licence) {
    await conn.query(
      `UPDATE licences SET plan = ?, started_at = ?, expires_at = ?,
              update_entitlement_until = ?, status = ?
        WHERE id = ? AND status IN ('active','expired')`,
      [reversal.set.plan, reversal.set.started_at, reversal.set.expires_at, reversal.set.update_entitlement_until, reversal.set.status, licence.id]
    );
    if (plan === 'lifetime' && reversal.set.plan !== 'lifetime') {
      await conn.query('UPDATE accounts SET plan = ? WHERE id = ? AND plan = ?', [reversal.set.plan, payment.account_id, 'lifetime']);
    }
  } else if (reversal.kind === 'addon' && reversal.set && addon) {
    await conn.query('UPDATE addons SET expires_at = ?, status = ? WHERE id = ?', [reversal.set.expires_at, reversal.set.status, addon.id]);
  }
  const detail = {
    payment_id: payment.id,
    amount_egp: Number(payment.amount_egp),
    plan,
    reversal: reversal.action,
    manual_review: Boolean(reversal.manual),
    reversal_reason: reversal.reason || null,
    licence_id: licence ? licence.id : null,
    expires_at: reversal.set ? iso(reversal.set.expires_at) : null,
  };
  await audit.record(conn, { actor_type: actorType, actor_id: actorId, account_id: payment.account_id, action: 'payment.refunded', detail, reason });
  return { already: false, reversed: reversal.kind !== 'none', manualReview: Boolean(reversal.manual), detail, reversal };
}

// ---------------------------------------------------------------------------
// Hub (cloud backup / branch health) — built by a parallel worker; tables may
// not exist yet and their exact columns are theirs. Every read is defensive:
// missing table/column -> null/[], never a crashed dashboard. Metadata only:
// blob-ish columns are stripped before anything reaches a template.
// ---------------------------------------------------------------------------
const HUB_HIDDEN = /^(data|blob|content|payload|body|file|archive|snapshot|secret|token|key|password|hash)$/i;
function sanitizeHubRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (HUB_HIDDEN.test(k)) continue;
    if (Buffer.isBuffer(v)) continue;
    out[k] = v;
  }
  return out;
}

async function hubBackupsFor(accountId, limit = 20) {
  const attempts = [
    ['SELECT * FROM hub_backups WHERE account_id = ? ORDER BY id DESC LIMIT ?', [accountId, Number(limit)]],
    ['SELECT * FROM hub_backups WHERE branch_id IN (SELECT id FROM branches WHERE account_id = ?) ORDER BY id DESC LIMIT ?', [accountId, Number(limit)]],
  ];
  for (const [sql, params] of attempts) {
    try {
      const rows = await db.all(sql, params);
      return rows.map(sanitizeHubRow);
    } catch (_err) { /* table/column not there yet: try next shape */ }
  }
  return null; // hub not installed
}

async function hubSummary() {
  const out = { backups: null, health: null };
  try {
    const row = await db.one('SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM hub_backups');
    out.backups = row ? { count: Number(row.n), latest: row.latest } : null;
  } catch (_err) {
    try {
      const row = await db.one('SELECT COUNT(*) AS n FROM hub_backups');
      out.backups = row ? { count: Number(row.n), latest: null } : null;
    } catch (_e) { out.backups = null; }
  }
  try {
    const row = await db.one('SELECT COUNT(*) AS n FROM hub_branch_health');
    out.health = row ? { branches: Number(row.n) } : null;
  } catch (_err) { out.health = null; }
  return out;
}

module.exports = {
  DAY,
  arabicDigits,
  newLicenceKey,
  newPairingCode,
  addDays,
  refundAgeDays,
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
  accountCount,
  buildAccountFilter,
  buildPaymentFilter,
  buildLeadFilter,
  buildAuditFilter,
  buildLicenceFilter,
  pagination,
  daysLeft,
  PAYMENT_PLANS,
  isPaymentPlan,
  addonKindOf,
  paymentPlanAmount,
  paymentPlanDays,
  parsePaymentPlan,
  computePaymentApplication,
  computeRefundReversal,
  hasPaymentsPlanColumn,
  resetPlanColumnCache,
  insertPayment,
  applyPayment,
  reversePayment,
  sanitizeHubRow,
  hubBackupsFor,
  hubSummary,
  branchesOf,
  issueLicence,
  regenerateLicenceKey,
  licenceShareText,
  extendLicence,
  entitlementFor,
  normalizeWhatsapp,
  waLink,
  supportWhatsapp,
  iso,
  dateOnly,
  dateTime,
  money,
  audit,
};
