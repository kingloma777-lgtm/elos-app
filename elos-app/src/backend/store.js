'use strict';

/**
 * 🛍️ ستور المحل — المرحلة 1 (S1): الإعدادات + المعروضات + الصور + الملخص.
 * منقول من الأصل الرسمي 4.3.1 `db/store.js:38-770` (handle:772-810 في
 * `src/main/elos-db.js`) بنفس المنطق والرسائل والاستعلامات؛ التكييفات:
 *   • `ctx.*` ← helpers الإعدادات عندنا (`settings.js`) بنفس النطاق.
 *   • `db.transaction(fn)()` (better-sqlite3) ← `withTransaction` (node:sqlite).
 *   • audit ← نفس شكل `logAudit` عندهم مع فحص وجود المستخدم (FK).
 *   • الربط السحابي: لا provisioning مُلفّق — `ensureCloudLink` يردّ أسباب
 *     عدم الربط الصادقة offline كما الأصل (no_slug/branch/no_proxy/
 *     need_admin)، وحين يتوفر proxy+أدمن+slug بلا توكن يردّ failed لأن
 *     إنشاء حساب المحل على خدمة البائع خارج هذه الشريحة (BLOCKED خارجي،
 *     S4) — لا نجاح كاذب أبدًا. `sync: null` حتى يصل مزامن S4.
 *   • `ensureStoreSchema` (Migration 206) من `src/db/migrations-431.js`
 *     (حزمة سكيما M204–M207) — نسخة واحدة، وتُستدعى هنا دفاعيًا أيضًا.
 * 🔒 فرع الجهاز بس (ownBranch) في كل قراءة/كتابة كما الأصل؛ لا سعر شراء
 * ولا IMEI في أي ردّ.
 */

const crypto = require('crypto');
const deviceSku = require('./device-sku');
const { currentBranchId, readSetting, writeSetting } = require('./settings');
const { withTransaction } = require('./tx');
const { ensureStoreSchema } = require('../db/migrations-431');
const { moneyDp, roundMoney } = require('./money');

function tableExists(db, name) {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`).get(name);
}

const KINDS = ['sku', 'device', 'accessory', 'part'];
// دومين الستورات: <اسم اللينك>.inseka.net — مصدر واحد للشاشة (getSettings) ولينك متابعة طلب الحجز (db/store-requests.js)
const STORE_DOMAIN = 'inseka.net';
const SECTIONS = ['devices_new', 'devices_used', 'accessories', 'parts'];

const MAX_PHOTOS = 5;
const MAX_ITEM_CHARS = 2_000_000;   // ~1.5MB بعد الضغط (نفس حد صور التذاكر)
const MAX_TOTAL_CHARS = 8_000_000;  // ~6MB
const MAX_BULK = 500;
const MAX_DESC = 1000;
const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;

// اسم اللينك: tofaha.inseka.net — حروف إنجليزي صغيرة وأرقام وشرطة، 3 إلى 32
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/;
// ⚠️ لازم تفضل مطابقة لـRESERVED_SLUGS في deploy/vps-sync-proxy/store-catalog.js
//    (tests/store.test.js بيقارنهم) — اسم مقبول هنا ومرفوض هناك = ستور مابيفتحش.
const RESERVED_SLUGS = new Set([
  'www', 'admin', 'api', 'app', 'elos', 'store', 'support', 'help', 'mail',
  'static', 'assets', 'cdn', 'img', 'images', 'login', 'dashboard', 'status', 'test',
  'blog', 'shop',
]);

class StoreError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function audit(db, action, details, userId) {
  try {
    let uid = null;
    const id = Number(userId);
    if (Number.isInteger(id) && id > 0 && db.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
    db.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
      .run(action, JSON.stringify(details), uid);
  } catch (_) { /* ignore */ }
}

// ───────────────────────────── أدوات ─────────────────────────────
function cleanText(v, max) {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/[ \t]+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

function cleanLine(v, max) {
  const s = cleanText(v, max);
  return s ? s.replace(/\s+/g, ' ') : null;
}

function toBool(v) {
  return v === true || v === 1 || v === '1' || v === 'true';
}

function columnsOf(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
}

function ownBranch(db, alias) {
  const col = alias ? `${alias}.branch_id` : 'branch_id';
  return `${col} = ${Number(currentBranchId(db))}`;
}

function canEditSettings(session) {
  if (!session) return false;
  if (session.role === 'admin') return true;
  const caps = (session.permissions && session.permissions.capabilities) || {};
  return caps.canEditSettings === true;
}

// ───────────────────────────── الإعدادات ─────────────────────────────
// إعدادات شركة (بتتشارك بين الفروع زي أي إعداد شركة). كلها نصوص قصيرة.
const SETTING_KEYS = {
  enabled: 'storeEnabled',
  slug: 'storeSlug',
  name: 'storeName',
  color: 'storeColor',
  whatsapp: 'storeWhatsapp',
  about: 'storeAbout',
  facebook: 'storeFacebook',
  instagram: 'storeInstagram',
  hide_prices: 'storeHidePrices',
  show_new: 'storeShowNew',
  show_used: 'storeShowUsed',
  show_accessories: 'storeShowAccessories',
  show_parts: 'storeShowParts',
};
const BOOL_FIELDS = new Set(['enabled', 'hide_prices', 'show_new', 'show_used', 'show_accessories', 'show_parts']);
const BOOL_DEFAULTS = { enabled: false, hide_prices: false, show_new: true, show_used: true, show_accessories: true, show_parts: true };

function validateSlug(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return null;
  if (!SLUG_RE.test(s)) throw new StoreError('اسم اللينك لازم يكون من 3 لـ32 حرف: حروف إنجليزي صغيرة وأرقام وشرطة (-)، ومايبدأش ولا ينتهيش بشرطة');
  if (s.includes('--')) throw new StoreError('اسم اللينك مايبقاش فيه شرطتين ورا بعض');
  if (RESERVED_SLUGS.has(s)) throw new StoreError('اسم اللينك ده محجوز — اختار اسم تاني');
  return s;
}

function validatePhone(raw, label) {
  const s = String(raw == null ? '' : raw).replace(/[\s\-()]/g, '');
  if (!s) return null;
  if (!/^\+?\d{10,15}$/.test(s)) throw new StoreError(`${label} غير صحيح — اكتب الرقم أرقام بس (من 10 لـ15 رقم)`);
  return s;
}

function validateUrl(raw, label) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (s.length > 300 || !/^https:\/\/[^\s<>"']+$/i.test(s)) throw new StoreError(`${label} لازم يبدأ بـ https://`);
  return s;
}

function validateColor(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) throw new StoreError('لون الستور لازم يكون بصيغة #RRGGBB');
  return s.toLowerCase();
}

function getSettings(db) {
  const company = {};
  for (const [field, key] of Object.entries(SETTING_KEYS)) {
    const v = readSetting(key, db);
    company[field] = BOOL_FIELDS.has(field)
      ? (v == null || v === '' ? BOOL_DEFAULTS[field] : v === '1')
      : (v == null ? '' : v);
  }
  const branchId = Number(currentBranchId(db));
  const b = db.prepare('SELECT visible, address, hours, whatsapp, map_url FROM store_branch_info WHERE branch_id = ?').get(branchId);
  const branch = {
    branch_id: branchId,
    visible: b ? b.visible === 1 : true,
    address: (b && b.address) || '',
    hours: (b && b.hours) || '',
    whatsapp: (b && b.whatsapp) || '',
    map_url: (b && b.map_url) || '',
  };
  // الافتراضي من بيانات المحل الموجودة — الشاشة بتعرضه placeholder
  const defaults = {
    name: readSetting('companyName', db) || '',
    whatsapp: readSetting('companyPhone', db) || '',
    address: readSetting('companyAddress', db) || '',
    has_logo: !!readSetting('companyLogo', db),
    logo_ok: !!publicLogo(db),   // الشعار ينفع يترفع للستور؟ (صورة JPEG/PNG/WebP في حدود الحجم)
  };
  // حالة رفع الكتالوج: لا مزامن ستور في هذه الشريحة بعد (S4) — null صادق
  // كما عندهم حين لا يعمل المزامن (getStatus بلا instance).
  const sync = null;
  const link = linkState({ branchId: currentBranchId(db), transport: transportState(db) });
  return { company, branch, defaults, domain: STORE_DOMAIN, sync, link };
}

// ───────────────────────────── تسجيل الجهاز على السحابة ─────────────────────────────
// رفع الستور محتاج توكن المزامنة، والتوكن بييجي من تسجيل الجهاز على الخدمة — والتسجيل مؤجّل
// لأول فعل محتاجه (docs/orphan-shop-accounts-plan.md). محل عمره ما ربط موبايل ولا فروع كان بيحفظ
// بيانات الستور ومفيش حاجة بتترفع ومفيش رسالة تقوله ليه. حفظ بيانات الستور باسم لينك = فعل محتاجه.
//   • فرع مش الرئيسي مابيسجّلش لوحده: التسجيل بيصدر توكن جديد، والتوكن ده بوابة مزامنة الفروع
//     (نفس السبب في main/http-server.js → mobile-link/generate). الفرع بياخد توكنه من ربط الفروع.
//   • الأدمن بس: التسجيل بيعمل حساب للمحل (نفس قاعدة راوتات الفروع في db.js). صاحب صلاحية الإعدادات
//     بيحفظ عادي، والشاشة بتقوله إن الأدمن لازم يحفظ مرة.
//   • فشل التسجيل (نت واقع مثلاً) مابيفشّلش الحفظ: الإعدادات اتحفظت، والشاشة بتقول إن الرفع واقف.
// الحالة من غير أي تسجيل (للشاشة): { linked, reason? (branch | no_proxy) }
function linkState({ branchId, transport }) {
  if (transport.isConfigured()) return { linked: true };
  const b = Number(branchId);
  if (b && b !== 1) return { linked: false, reason: 'branch' };
  if (!transport.hasProxy()) return { linked: false, reason: 'no_proxy' };
  return { linked: false };
}
// returns: { linked, reason? (no_slug | branch | no_proxy | need_admin | failed), message? }
async function ensureCloudLink({ slug, branchId, isAdmin, transport, provision }) {
  const cur = linkState({ branchId, transport });
  if (cur.linked) return cur;
  if (!slug) return { linked: false, reason: 'no_slug' };
  if (cur.reason) return cur;
  if (!isAdmin) return { linked: false, reason: 'need_admin' };
  try { await provision(); } catch (e) { return { linked: false, reason: 'failed', message: String((e && e.message) || e) }; }
  return transport.isConfigured() ? { linked: true, registered: true } : { linked: false, reason: 'failed' };
}

function saveSettings(db, p, userId) {
  // Audit-B: الشكل المسطّح {slug, enabled, name} كان يُقبل بـ200 ويُتجاهل
  // بصمت — يُعامل كبيانات شركة إن لم تأتِ company صريحة.
  const c = (p && p.company) || (p && typeof p === 'object' ? p : {});
  const b = (p && p.branch) || null;
  const writes = [];
  const put = (field, value) => writes.push([SETTING_KEYS[field], value == null ? '' : String(value)]);

  for (const field of BOOL_FIELDS) if (c[field] !== undefined) put(field, toBool(c[field]) ? '1' : '0');
  // اسم اللينك مابيتمسحش بعد ما اتحفظ: من غيره المزامن مابيرفعش حاجة، فالستور يفضل مفتوح في السحابة بآخر معروضات
  if (c.slug !== undefined && !validateSlug(c.slug) && readSetting(SETTING_KEYS.slug, db)) {
    throw new StoreError('اسم اللينك مابيتمسحش بعد ما اتحفظ — لو عايز توقف الستور اقفله من زرار التشغيل');
  }
  if (c.slug !== undefined) put('slug', validateSlug(c.slug));
  if (c.name !== undefined) put('name', cleanLine(c.name, 60));
  if (c.color !== undefined) put('color', validateColor(c.color));
  if (c.whatsapp !== undefined) put('whatsapp', validatePhone(c.whatsapp, 'رقم واتساب الستور'));
  if (c.about !== undefined) put('about', cleanText(c.about, 500));
  if (c.facebook !== undefined) put('facebook', validateUrl(c.facebook, 'لينك فيسبوك'));
  if (c.instagram !== undefined) put('instagram', validateUrl(c.instagram, 'لينك إنستجرام'));

  // بيانات الفرع patch زي إعدادات الشركة: الحقل اللي مش مبعوت بيفضل زي ما هو
  let branchRow = null;
  if (b) {
    const cur = db.prepare('SELECT visible, address, hours, whatsapp, map_url FROM store_branch_info WHERE branch_id = ?')
      .get(Number(currentBranchId(db))) || { visible: 1, address: null, hours: null, whatsapp: null, map_url: null };
    branchRow = {
      visible: b.visible === undefined ? cur.visible : (toBool(b.visible) ? 1 : 0),
      address: b.address === undefined ? cur.address : cleanLine(b.address, 200),
      hours: b.hours === undefined ? cur.hours : cleanLine(b.hours, 120),
      whatsapp: b.whatsapp === undefined ? cur.whatsapp : validatePhone(b.whatsapp, 'رقم واتساب الفرع'),
      map_url: b.map_url === undefined ? cur.map_url : validateUrl(b.map_url, 'لينك الخريطة'),
    };
  }

  // تشغيل الستور محتاج اسم لينك — من غيره مفيش عنوان يتفتح
  const slugAfter = c.slug !== undefined ? validateSlug(c.slug) : (readSetting(SETTING_KEYS.slug, db) || null);
  const enabledAfter = c.enabled !== undefined ? toBool(c.enabled) : readSetting(SETTING_KEYS.enabled, db) === '1';
  if (enabledAfter && !slugAfter) throw new StoreError('اكتب اسم لينك الستور الأول قبل ما تشغّله');

  withTransaction(db, () => {
    for (const [key, value] of writes) writeSetting(db, key, value, 'store', null);
    if (branchRow) {
      db.prepare(`INSERT INTO store_branch_info (branch_id, visible, address, hours, whatsapp, map_url, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now','localtime'))
        ON CONFLICT(branch_id) DO UPDATE SET visible = excluded.visible, address = excluded.address,
          hours = excluded.hours, whatsapp = excluded.whatsapp, map_url = excluded.map_url, updated_at = excluded.updated_at`)
        .run(Number(currentBranchId(db)), branchRow.visible, branchRow.address, branchRow.hours, branchRow.whatsapp, branchRow.map_url);
    }
  });
  audit(db, 'STORE_SETTINGS_UPDATED', { company: writes.map(w => w[0]), branch: !!branchRow }, userId);
  return getSettings(db);
}

// ───────────────────────────── المعروضات ─────────────────────────────
const SKU_SQL = (a) => `elos_sku_key(${a}.type, ${a}.model, ${a}.storage, ${a}.ram, ${a}.condition)`;
const IS_NEW_SQL = (a) => `LOWER(TRIM(COALESCE(${a}.condition, ''))) = 'new'`;
const ACC_PRICE_SQL = (a) => `COALESCE(NULLIF(${a}.sale_price, 0), NULLIF(${a}.sell_price, 0), 0)`;
const NOT_FIXED_ASSETS = (a) => `(${a}.warehouse_id IS NULL OR ${a}.warehouse_id NOT IN (SELECT id FROM warehouses WHERE type = 'fixed_assets'))`;

// قطعة الغيار المتاحة = الكمية ناقص المحجوز على تذاكر صيانة مفتوحة (الحجز مابيخصمش من qty — db.js: حجز قطعة لتذكرة).
// قطعة كلها محجوزة لتذاكر ماتتعرضش في الستور.
const PART_AVAIL_SQL = (p) => `(COALESCE(${p}.qty, 0) - COALESCE((SELECT SUM(tp.qty) FROM repair_ticket_parts tp WHERE tp.part_id = ${p}.id AND tp.status = 'reserved'), 0))`;
// is_active من Migration 205 — قاعدة الترقية دي فشلت فيها: كل القطع نشطة
const PART_ACTIVE_SQL = (db, p) => (columnsOf(db, 'repair_parts').has('is_active') ? `COALESCE(${p}.is_active, 1) = 1` : '1=1');

function listingJoin(kind, keyExpr) {
  return `LEFT JOIN store_listings sl ON sl.kind = '${kind}' AND sl.item_key = ${keyExpr}`;
}

function listingFields(r) {
  const base = Number(r.base_price) || 0;
  const sp = r.store_price == null ? null : Number(r.store_price);
  return {
    published: r.published === 1,
    store_price: sp,
    price: sp != null ? sp : base,
    base_price: base,
    description: r.description || '',
    photo_count: Number(r.photo_count) || 0,
  };
}

function pageArgs(q) {
  const pageSize = Math.min(100, Math.max(1, parseInt(q.page_size, 10) || 50));
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function publishedFilter(q) {
  if (q.published === 'yes') return 'COALESCE(sl.published, 0) = 1';
  if (q.published === 'no') return 'COALESCE(sl.published, 0) = 0';
  return '1=1';
}

/**
 * قايمة المنتجات اللي ينفع تتعرض (في مخزن فرع الجهاز دلوقتي) مع حالة العرض.
 * q: { section, q, published: yes|no, page, page_size }
 */
function listItems(db, q, opts) {
  const section = String(q.section || '');
  if (!SECTIONS.includes(section)) throw new StoreError('القسم غير صحيح (devices_new / devices_used / accessories / parts)');
  // opts.all (داخلي — buildPublicSnapshot): كل الصفوف في استعلام واحد من غير COUNT ولا صفحات.
  // مش من الـquery: الراوت مايقدرش يطلبه.
  const all = !!(opts && opts.all);
  const { page, pageSize, offset } = all ? { page: 1, pageSize: -1, offset: 0 } : pageArgs(q);
  const search = cleanLine(q.q, 80);
  const like = search ? `%${search.replace(/[%_\\]/g, m => '\\' + m)}%` : null;
  const pub = publishedFilter(q);
  let items = [];
  let total = 0;

  if (section === 'devices_new') {
    const where = [`d.status = 'in_stock'`, ownBranch(db, 'd'), IS_NEW_SQL('d')];
    const args = [];
    if (like) { where.push(`(d.model LIKE ? ESCAPE '\\' OR d.type LIKE ? ESCAPE '\\')`); args.push(like, like); }
    const grouped = `
      SELECT ${SKU_SQL('d')} AS k, COUNT(*) AS quantity,
             MIN(d.expected_price) AS min_price, MAX(d.expected_price) AS base_price,
             MIN(d.type) AS type, MIN(d.model) AS model, MIN(d.storage) AS storage, MIN(d.ram) AS ram,
             GROUP_CONCAT(DISTINCT NULLIF(REPLACE(TRIM(d.color), ',', '،'), '')) AS colors
      FROM devices d WHERE ${where.join(' AND ')} GROUP BY k`;
    if (!all) total = db.prepare(`SELECT COUNT(*) AS n FROM (${grouped}) g ${listingJoin('sku', 'g.k')} WHERE ${pub}`).get(...args).n;
    const rows = db.prepare(`
      SELECT g.*, sl.published, sl.store_price, sl.description, sl.photo_count
      FROM (${grouped}) g ${listingJoin('sku', 'g.k')}
      WHERE ${pub} ORDER BY g.type, g.model, g.storage, g.ram, g.k LIMIT ? OFFSET ?`).all(...args, pageSize, offset);
    items = rows.map(r => {
      const disp = deviceSku.skuDisplay({ type: r.type, model: r.model, storage: r.storage, ram: r.ram, condition: 'new' });
      return Object.assign({
        kind: 'sku', key: r.k,
        title: [disp.type, disp.model].filter(Boolean).join(' '),
        storage: disp.storage, ram: disp.ram, condition: 'new',
        colors: r.colors ? String(r.colors).split(',') : [],
        quantity: r.quantity,
        min_price: Number(r.min_price) || 0,
      }, listingFields(r));
    });
  } else if (section === 'devices_used') {
    const cols = columnsOf(db, 'devices');
    const where = [`d.status = 'in_stock'`, ownBranch(db, 'd'), `NOT (${IS_NEW_SQL('d')})`];
    const args = [];
    if (like) { where.push(`(d.model LIKE ? ESCAPE '\\' OR d.type LIKE ? ESCAPE '\\')`); args.push(like, like); }
    const from = `FROM devices d ${listingJoin('device', 'CAST(d.id AS TEXT)')} WHERE ${where.join(' AND ')} AND ${pub}`;
    if (!all) total = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args).n;
    const rows = db.prepare(`
      SELECT d.id, d.type, d.model, d.storage, d.ram, d.color, d.condition, d.battery_health, d.has_box,
             ${cols.has('short_code') ? 'd.short_code' : 'NULL'} AS short_code,
             d.expected_price AS base_price,
             sl.published, sl.store_price, sl.description, sl.photo_count
      ${from} ORDER BY d.id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, offset);
    items = rows.map(r => {
      const disp = deviceSku.skuDisplay(r);
      return Object.assign({
        kind: 'device', key: String(r.id),
        title: [disp.type, disp.model].filter(Boolean).join(' '),
        storage: disp.storage, ram: disp.ram, condition: r.condition,
        colors: r.color ? [String(r.color).trim()] : [],
        battery_health: r.battery_health, has_box: r.has_box === 1,
        short_code: r.short_code || null,
        quantity: 1,
      }, listingFields(r));
    });
  } else if (section === 'accessories') {
    const where = [`COALESCE(a.is_active, 1) = 1`, `COALESCE(a.quantity, 0) > 0`, ownBranch(db, 'a'), NOT_FIXED_ASSETS('a')];
    const args = [];
    if (like) { where.push(`(a.name LIKE ? ESCAPE '\\' OR a.brand LIKE ? ESCAPE '\\' OR a.category LIKE ? ESCAPE '\\')`); args.push(like, like, like); }
    const from = `FROM accessories a ${listingJoin('accessory', 'CAST(a.id AS TEXT)')} WHERE ${where.join(' AND ')} AND ${pub}`;
    if (!all) total = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args).n;
    const rows = db.prepare(`
      SELECT a.id, a.name, a.category, a.brand, a.color, a.quantity, ${ACC_PRICE_SQL('a')} AS base_price,
             sl.published, sl.store_price, sl.description, sl.photo_count
      ${from} ORDER BY a.name LIMIT ? OFFSET ?`).all(...args, pageSize, offset);
    items = rows.map(r => Object.assign({
      kind: 'accessory', key: String(r.id),
      title: r.name, category: r.category || '', brand: r.brand || '',
      colors: r.color ? [String(r.color).trim()] : [],
      quantity: Number(r.quantity) || 0,
    }, listingFields(r)));
  }
  if (section === 'parts' && tableExists(db, 'repair_parts')) {
    // قطع الغيار: نشطة وفيها قطعة كاملة متاحة على الأقل — السعر هو سعر البيع، مش التكلفة
    const where = [PART_ACTIVE_SQL(db, 'p'), `${PART_AVAIL_SQL('p')} >= 1`, ownBranch(db, 'p')];
    const args = [];
    if (like) { where.push(`(p.name LIKE ? ESCAPE '\\' OR p.brand LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\')`); args.push(like, like, like); }
    const from = `FROM repair_parts p ${listingJoin('part', 'CAST(p.id AS TEXT)')} WHERE ${where.join(' AND ')} AND ${pub}`;
    if (!all) total = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args).n;
    const rows = db.prepare(`
      SELECT p.id, p.name, p.category, p.brand, p.color, ${PART_AVAIL_SQL('p')} AS qty, COALESCE(p.sell_price, 0) AS base_price,
             sl.published, sl.store_price, sl.description, sl.photo_count
      ${from} ORDER BY p.name LIMIT ? OFFSET ?`).all(...args, pageSize, offset);
    items = rows.map(r => Object.assign({
      kind: 'part', key: String(r.id),
      title: r.name, category: r.category || '', brand: r.brand || '',
      colors: r.color ? [String(r.color).trim()] : [],
      quantity: Math.floor(Number(r.qty) || 0),
    }, listingFields(r)));
  }
  if (all) total = items.length;
  return { section, page, page_size: pageSize, total, items };
}

/** المنتج موجود وتبع فرع الجهاز؟ بيرمي StoreError لو لأ. بيرجّع المفتاح بالشكل المخزّن. */
function assertItem(db, kind, rawKey) {
  if (!KINDS.includes(kind)) throw new StoreError('نوع المنتج غير صحيح (sku / device / accessory / part)');
  const key = String(rawKey == null ? '' : rawKey).trim();
  if (!key || key.length > 300) throw new StoreError('المنتج غير محدد');
  if (kind === 'sku') {
    const row = db.prepare(`SELECT 1 FROM devices d WHERE ${SKU_SQL('d')} = ? AND ${ownBranch(db, 'd')} AND ${IS_NEW_SQL('d')} LIMIT 1`).get(key);
    if (!row) throw new StoreError('الصنف ده مش موجود في مخزن الفرع', 404);
    return key;
  }
  const id = Number(key);
  if (!Number.isInteger(id) || id <= 0) throw new StoreError('رقم المنتج غير صحيح');
  // نفس شروط القوايم بالظبط — اللي مابيظهرش في الشاشة مايتعرضش من الراوت
  const row = kind === 'device'
    ? db.prepare(`SELECT d.id, d.branch_id, (d.status = 'in_stock' AND NOT (${IS_NEW_SQL('d')})) AS listable FROM devices d WHERE d.id = ?`).get(id)
    : kind === 'part'
      ? (tableExists(db, 'repair_parts') ? db.prepare(`SELECT p.id, p.branch_id, (${PART_ACTIVE_SQL(db, 'p')}) AS listable FROM repair_parts p WHERE p.id = ?`).get(id) : null)
      : db.prepare(`SELECT a.id, a.branch_id, (COALESCE(a.is_active, 1) = 1 AND ${NOT_FIXED_ASSETS('a')}) AS listable FROM accessories a WHERE a.id = ?`).get(id);
  if (!row) throw new StoreError('المنتج غير موجود', 404);
  if (row.branch_id != null && Number(row.branch_id) !== Number(currentBranchId(db))) {
    throw new StoreError('المنتج ده تبع فرع تاني — بيتعرض من جهاز الفرع نفسه', 403);
  }
  if (!row.listable) {
    throw new StoreError(kind === 'device'
      ? 'الجهاز ده مش متاح للعرض — لازم يكون مستعمل وموجود في المخزن (الجديد بيتعرض بالصنف)'
      : kind === 'part' ? 'قطعة الغيار دي مش متاحة للعرض (مؤرشفة)'
        : 'الإكسسوار ده مش متاح للعرض (مؤرشف أو من الأصول الثابتة)', 409);
  }
  return String(id);
}

function parsePrice(v, db) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 100_000_000) throw new StoreError('سعر العرض غير صحيح — اكتب رقم أكبر من صفر، أو سيبه فاضي عشان ياخد سعر البيع');
  return roundMoney(n, moneyDp(db));
}

function getListing(db, kind, key) {
  const r = db.prepare('SELECT published, store_price, description, photo_count, updated_at FROM store_listings WHERE kind = ? AND item_key = ?').get(kind, key);
  return {
    kind, key,
    published: !!r && r.published === 1,
    store_price: r && r.store_price != null ? Number(r.store_price) : null,
    description: (r && r.description) || '',
    photo_count: r ? Number(r.photo_count) || 0 : 0,
  };
}

function upsertListing(db, kind, key, patch, userId) {
  const cur = db.prepare('SELECT published, store_price, description FROM store_listings WHERE kind = ? AND item_key = ?').get(kind, key);
  const next = {
    published: patch.published !== undefined ? (patch.published ? 1 : 0) : (cur ? cur.published : 0),
    store_price: patch.store_price !== undefined ? patch.store_price : (cur ? cur.store_price : null),
    description: patch.description !== undefined ? patch.description : (cur ? cur.description : null),
  };
  db.prepare(`INSERT INTO store_listings (kind, item_key, published, store_price, description, updated_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(kind, item_key) DO UPDATE SET published = excluded.published, store_price = excluded.store_price,
      description = excluded.description, updated_by = excluded.updated_by, updated_at = datetime('now','localtime')`)
    .run(kind, key, next.published, next.store_price, next.description, userId || null);
}

function setListing(db, p, userId) {
  const kind = typeof p.kind === 'string' ? p.kind : '';
  const key = assertItem(db, kind, p.key);
  const patch = {};
  if (p.published !== undefined) patch.published = toBool(p.published);
  const price = parsePrice(p.store_price, db);
  if (price !== undefined) patch.store_price = price;
  if (p.description !== undefined) patch.description = cleanText(p.description, MAX_DESC);
  if (!Object.keys(patch).length) throw new StoreError('مفيش حاجة تتعدّل');
  upsertListing(db, kind, key, patch, userId);
  audit(db, 'STORE_LISTING_UPDATED', { kind, key, fields: Object.keys(patch) }, userId);
  return Object.assign({ ok: true }, getListing(db, kind, key));
}

function bulkPublish(db, p, userId) {
  const kind = typeof p.kind === 'string' ? p.kind : '';
  if (!KINDS.includes(kind)) throw new StoreError('نوع المنتج غير صحيح (sku / device / accessory / part)');
  if (!Array.isArray(p.keys) || !p.keys.length) throw new StoreError('اختار منتج واحد على الأقل');
  if (p.keys.length > MAX_BULK) throw new StoreError(`أقصى ${MAX_BULK} منتج في المرة`);
  if (p.published === undefined) throw new StoreError('حدّد عرض ولا إخفاء');
  const published = toBool(p.published);
  // كله أو لا شيء: منتج واحد غلط بيرجّع الكل (مفيش عرض نص-نص)
  const keys = withTransaction(db, () => {
    const done = [];
    for (const raw of [...new Set(p.keys.map(String))]) {
      const key = assertItem(db, kind, raw);
      upsertListing(db, kind, key, { published }, userId);
      done.push(key);
    }
    return done;
  });
  audit(db, 'STORE_LISTINGS_BULK', { kind, published, count: keys.length }, userId);
  return { ok: true, kind, published, count: keys.length };
}

// ───────────────────────────── الصور ─────────────────────────────
function sanitizePhotos(raw) {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new StoreError('صيغة الصور غير صحيحة');
  if (raw.length === 0) return null;
  if (raw.length > MAX_PHOTOS) throw new StoreError(`الحد الأقصى ${MAX_PHOTOS} صور للمنتج`);
  let total = 0;
  for (const item of raw) {
    if (typeof item !== 'string' || !DATA_URL_RE.test(item)) throw new StoreError('فيه ملف مش صورة صالحة (JPEG/PNG/WebP)');
    if (item.length > MAX_ITEM_CHARS) throw new StoreError('فيه صورة أكبر من الحد المسموح (~1.5MB بعد الضغط)');
    total += item.length;
  }
  if (total > MAX_TOTAL_CHARS) throw new StoreError('إجمالي حجم الصور أكبر من الحد المسموح (~6MB)');
  return { json: JSON.stringify(raw), count: raw.length };
}

// ── الاسم العام للصورة: sha256 لبايتاتها + امتداد من أول بايتات الملف (مش من الـdata URL) ──
// ⚠️ نفس القاعدة في البروكسي (deploy/vps-sync-proxy/store-catalog.js → photoExt / PHOTO_NAME_RE):
//    البروكسي بيحسب الاسم تاني من البايتات، ولو الاسمين مختلفين الصورة مابتتعرضش.
const PHOTO_NAME_RE = /^[0-9a-f]{64}\.(jpg|png|webp)$/;
function photoExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return 'png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}
function photoBytes(dataUrl) {
  const s = typeof dataUrl === 'string' ? dataUrl : '';
  const i = s.indexOf(',');
  return i < 0 ? null : Buffer.from(s.slice(i + 1), 'base64');
}
/** null = مش صورة نعرفها (مابتترفعش) */
function photoName(dataUrl) {
  const buf = photoBytes(dataUrl);
  const ext = photoExt(buf);
  return ext ? crypto.createHash('sha256').update(buf).digest('hex') + '.' + ext : null;
}
function photoNamesJson(attachmentsJson) {
  let list = [];
  try { list = JSON.parse(attachmentsJson) || []; } catch (_) { list = []; }
  return JSON.stringify((Array.isArray(list) ? list : []).map(photoName));
}

// ── لوجو المحل في الستور ──
// هو شعار المحل من الإعدادات (companyLogo) — مفيش إعداد جديد. بيتعامل زي صورة منتج بالظبط:
// اسمه العام sha256 لبايتاته، وبيترفع بنفس راوت الصور (main/store-sync.js) قبل ما الكتالوج يذكره.
// شعار مش data URL صالح (لينك، SVG، ملف بايظ) أو أكبر من حد رفع الصورة في البروكسي → الستور من غير لوجو.
const MAX_LOGO_BYTES = 1500000;
function publicLogo(db) {
  let raw = null;
  try { raw = readSetting('companyLogo', db); } catch (_) { raw = null; }
  if (typeof raw !== 'string' || !DATA_URL_RE.test(raw)) return null;
  const buf = photoBytes(raw);
  const ext = photoExt(buf);
  if (!ext || buf.length > MAX_LOGO_BYTES) return null;
  return { name: crypto.createHash('sha256').update(buf).digest('hex') + '.' + ext, buf };
}

/** أسماء صور كل منتج للستور العام: Map('kind|key' → [name]) — من store_listings بس، من غير قراية الصور */
function publicPhotoNames(db) {
  // صفوف من قبل عمود photo_names: نحسبها مرة ونحفظها
  const old = db.prepare('SELECT kind, item_key FROM store_listings WHERE photo_count > 0 AND photo_names IS NULL').all();
  for (const r of old) {
    const a = db.prepare('SELECT attachments FROM store_listing_photos WHERE kind = ? AND item_key = ?').get(r.kind, r.item_key);
    db.prepare('UPDATE store_listings SET photo_names = ? WHERE kind = ? AND item_key = ?').run(photoNamesJson(a && a.attachments), r.kind, r.item_key);
  }
  const map = new Map();
  for (const r of db.prepare('SELECT kind, item_key, photo_names FROM store_listings WHERE photo_count > 0 AND photo_names IS NOT NULL').all()) {
    let names = [];
    try { names = JSON.parse(r.photo_names) || []; } catch (_) { names = []; }
    const ok = (Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && PHOTO_NAME_RE.test(n));
    if (ok.length) map.set(r.kind + '|' + r.item_key, ok);
  }
  return map;
}

/** بايتات صورة باسمها العام (للرفع) — null لو مش موجودة أو اتغيّرت. بيقرا صف صور واحد بس. */
function readPublicPhoto(db, name) {
  if (typeof name !== 'string' || !PHOTO_NAME_RE.test(name)) return null;
  const logo = publicLogo(db);
  if (logo && logo.name === name) return logo.buf;
  const rows = db.prepare('SELECT kind, item_key, photo_names FROM store_listings WHERE photo_names LIKE ?').all('%' + name + '%');
  for (const r of rows) {
    try {
      const i = JSON.parse(r.photo_names).indexOf(name);
      if (i < 0) continue;
      const a = db.prepare('SELECT attachments FROM store_listing_photos WHERE kind = ? AND item_key = ?').get(r.kind, r.item_key);
      const buf = photoBytes(JSON.parse(a.attachments)[i]);
      if (buf && crypto.createHash('sha256').update(buf).digest('hex') === name.slice(0, 64)) return buf;
    } catch (_) { /* صف بايظ — نكمّل */ }
  }
  return null;
}

function getPhotos(db, kind, rawKey) {
  const key = assertItem(db, kind, rawKey);
  const r = db.prepare('SELECT attachments FROM store_listing_photos WHERE kind = ? AND item_key = ?').get(kind, key);
  let photos = [];
  if (r) { try { photos = JSON.parse(r.attachments) || []; } catch (_) { photos = []; } }
  return { kind, key, count: photos.length, photos };
}

function setPhotos(db, p, userId) {
  const kind = typeof p.kind === 'string' ? p.kind : '';
  const key = assertItem(db, kind, p.key);
  const sanitized = sanitizePhotos(p.photos);
  withTransaction(db, () => {
    if (sanitized) {
      db.prepare(`INSERT INTO store_listing_photos (kind, item_key, attachments) VALUES (?, ?, ?)
        ON CONFLICT(kind, item_key) DO UPDATE SET attachments = excluded.attachments, updated_at = datetime('now','localtime')`)
        .run(kind, key, sanitized.json);
    } else {
      db.prepare('DELETE FROM store_listing_photos WHERE kind = ? AND item_key = ?').run(kind, key);
    }
    upsertListing(db, kind, key, {}, userId);
    db.prepare('UPDATE store_listings SET photo_count = ?, photo_names = ? WHERE kind = ? AND item_key = ?')
      .run(sanitized ? sanitized.count : 0, sanitized ? photoNamesJson(sanitized.json) : null, kind, key);
  });
  audit(db, 'STORE_PHOTOS_UPDATED', { kind, key, count: sanitized ? sanitized.count : 0 }, userId);
  return { ok: true, kind, key, count: sanitized ? sanitized.count : 0 };
}

// ───────────────────────────── الملخص ─────────────────────────────
/** المعروض **المتاح دلوقتي** في مخزن الفرع، لكل قسم — اللي الستور هيعرضه فعلًا. */
function summary(db) {
  const one = (sql) => db.prepare(sql).get();
  const newSku = one(`
    SELECT COUNT(*) AS available, COALESCE(SUM(CASE WHEN sl.published = 1 THEN 1 ELSE 0 END), 0) AS published,
           COALESCE(SUM(CASE WHEN sl.published = 1 AND COALESCE(sl.photo_count, 0) = 0 THEN 1 ELSE 0 END), 0) AS no_photo
    FROM (SELECT ${SKU_SQL('d')} AS k FROM devices d
          WHERE d.status = 'in_stock' AND ${ownBranch(db, 'd')} AND ${IS_NEW_SQL('d')} GROUP BY k) g
    ${listingJoin('sku', 'g.k')}`);
  const used = one(`
    SELECT COUNT(*) AS available, COALESCE(SUM(CASE WHEN sl.published = 1 THEN 1 ELSE 0 END), 0) AS published,
           COALESCE(SUM(CASE WHEN sl.published = 1 AND COALESCE(sl.photo_count, 0) = 0 THEN 1 ELSE 0 END), 0) AS no_photo
    FROM devices d ${listingJoin('device', 'CAST(d.id AS TEXT)')}
    WHERE d.status = 'in_stock' AND ${ownBranch(db, 'd')} AND NOT (${IS_NEW_SQL('d')})`);
  const acc = one(`
    SELECT COUNT(*) AS available, COALESCE(SUM(CASE WHEN sl.published = 1 THEN 1 ELSE 0 END), 0) AS published,
           COALESCE(SUM(CASE WHEN sl.published = 1 AND COALESCE(sl.photo_count, 0) = 0 THEN 1 ELSE 0 END), 0) AS no_photo
    FROM accessories a ${listingJoin('accessory', 'CAST(a.id AS TEXT)')}
    WHERE COALESCE(a.is_active, 1) = 1 AND COALESCE(a.quantity, 0) > 0 AND ${ownBranch(db, 'a')} AND ${NOT_FIXED_ASSETS('a')}`);
  const parts = tableExists(db, 'repair_parts') ? one(`
    SELECT COUNT(*) AS available, COALESCE(SUM(CASE WHEN sl.published = 1 THEN 1 ELSE 0 END), 0) AS published,
           COALESCE(SUM(CASE WHEN sl.published = 1 AND COALESCE(sl.photo_count, 0) = 0 THEN 1 ELSE 0 END), 0) AS no_photo
    FROM repair_parts p ${listingJoin('part', 'CAST(p.id AS TEXT)')}
    WHERE ${PART_ACTIVE_SQL(db, 'p')} AND ${PART_AVAIL_SQL('p')} >= 1 AND ${ownBranch(db, 'p')}`) : { available: 0, published: 0, no_photo: 0 };
  const sections = { devices_new: newSku, devices_used: used, accessories: acc, parts };
  const total = { available: 0, published: 0, no_photo: 0 };
  for (const s of Object.values(sections)) for (const k of Object.keys(total)) total[k] += Number(s[k]) || 0;
  return { sections, total };
}

// ───────────────────────────── الراوتات ─────────────────────────────
// db.js بينادي handle() بعد الحارس المركزي (requireAuth + requirePermission).
// الصلاحيات في db/middleware.js (ROUTE_AUTHZ): القراءة settings/inventory،

// ───────────────────────────── حالة النقل/الربط (offline صادق) ─────────────────────────────
// عندهم: transport.isConfigured() = proxy URL + sync token في الذاكرة
// (يُحمّل من mobile_link_sync_token عند الإقلاع — main/provisioning.js).
// هنا نفس المصدرين بلا شبكة: env + الإعداد المتخزّن.
function transportState(db) {
  const proxy = process.env.ELOS_SYNC_PROXY_URL || null;
  let token = process.env.ELOS_SYNC_TOKEN || null;
  if (!token) { try { token = readSetting('mobile_link_sync_token', db); } catch (_) { token = null; } }
  return {
    isConfigured: () => !!(proxy && token),
    hasProxy: () => !!proxy,
  };
}

class StoreBackend {
  constructor({ db } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الستور');
    this.app = db;
    try { deviceSku.registerSqlFunctions(this.conn); } catch (_e) {}
    ensureStoreSchema(this.conn);
  }

  get conn() { return this.app.db; }

  getSettings() { return getSettings(this.conn); }

  /** حفظ + محاولة ربط صادقة: الفشل لا يُفشل الحفظ (كما الأصل). */
  async saveSettings(p, session) {
    const userId = session ? session.userId || null : null;
    if (!canEditSettings(session)) throw new StoreError('تعديل إعدادات الستور محتاج صلاحية الإعدادات', 403);
    const saved = saveSettings(this.conn, p, userId);
    try {
      saved.link = await ensureCloudLink({
        slug: saved.company.slug,
        branchId: currentBranchId(this.conn),
        isAdmin: !!session && session.role === 'admin',
        transport: transportState(this.conn),
        // لا إنشاء حساب بائع من هنا: provisioning خارجي BLOCKED (S4).
        provision: async () => { throw new Error('خدمة المزامنة مش متضبطة على الجهاز ده (ELOS_SYNC_PROXY_URL).'); },
      });
    } catch (e) { console.warn('[STORE] تسجيل الجهاز على الخدمة:', e && e.message); }
    return saved;
  }

  summary() { return summary(this.conn); }
  listItems(q) { return listItems(this.conn, q); }
  setListing(p, session) { return setListing(this.conn, p, session ? session.userId || null : null); }
  bulkPublish(p, session) { return bulkPublish(this.conn, p, session ? session.userId || null : null); }
  getPhotos(kind, key) { return getPhotos(this.conn, kind, key); }
  setPhotos(p, session) { return setPhotos(this.conn, p, session ? session.userId || null : null); }
}

module.exports = {
  StoreBackend, StoreError, ensureStoreSchema,
  getSettings, saveSettings, summary, listItems, setListing, bulkPublish,
  getPhotos, setPhotos, assertItem, canEditSettings, linkState, ensureCloudLink,
  transportState, photoName, publicLogo, KINDS, SECTIONS, STORE_DOMAIN,
};
