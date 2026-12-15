'use strict';

/**
 * «الصنف» للبيع والإضافة بالكمية — منقول من `elos-full/db/device-sku.js`.
 *
 * الصنف = الشركة + الموديل + المساحة + الرام + الحالة (بلا لون — قرار المالك،
 * والرام داخل لأنه يفرق في السعر).
 *
 * ⚠️ لا عمود `sku` على الجهاز: الصنف **يُحسب** من خاناته بدالة SQLite
 * مسجّلة (`elos_sku_key`). فكل فرع يخرج نفس الصنف بلا مزامنة، وتصحيح اسم
 * موديل لاحقًا يصلح التجميع وحده.
 *
 * التوحيد مبني على بيانات حقيقية (367 اسمًا خامًّا ← 190 صنفًا): حروف صغيرة ·
 * شيل الحركات والتطويل والعلامات الخفية · شيل المسافات والرموز («reno 15» =
 * «reno15») · شيل اسم الشركة من أول الموديل · 128 = 128GB.
 */

const { normalizeBrand } = require('./brands');
const { withTransaction } = require('./tx');

// حركات عربي + تطويل + علامات اتجاه/عرض صفري + BOM
const MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ​-‏‪-‮⁦-⁩﻿]/g;

function clean(v) {
  return String(v == null ? '' : v).replace(MARKS, '').replace(/\s+/g, ' ').trim();
}

/** حروف وأرقام فقط (إنجليزي/عربي) + «+» لأن «X5c plus» ≠ «X5c» */
function squash(v) {
  return clean(v).toLowerCase().replace(/[^0-9a-z؀-ۿ+]/g, '');
}

// ما يُشال من أول الموديل: اسم الشركة + أسماء عامة للماركة. ⚠️ **لا** أسماء
// السلاسل (redmi/poco/hot/smart/spark) — تلك منتجات مختلفة (Redmi 15 ≠ Poco 15).
const EXTRA_PREFIX = {
  apple: ['iphone', 'ايفون', 'آيفون'],
  samsung: ['galaxy', 'سامسونج'],
};

function brandName(type) {
  const raw = clean(type);
  if (!raw) return '';
  try { return normalizeBrand(raw) || raw; } catch (_) { return raw; }
}

function modelKey(brand, model) {
  let m = clean(model).toLowerCase();
  const b = String(brand || '').toLowerCase();
  const prefixes = [b, ...(EXTRA_PREFIX[b] || [])].filter(Boolean)
    .sort((x, y) => y.length - x.length);
  for (const p of prefixes) {
    if (m.startsWith(p) && m.length > p.length) { m = m.slice(p.length); break; }
  }
  return squash(m) || squash(model);
}

// 128 / 128gb / 128 GB / 128G → 128GB · 1T / 1 TB → 1TB
function sizeKey(v) {
  const s = clean(v).toUpperCase().replace(/\s+/g, '');
  if (!s) return '';
  if (/^\d+(\.\d+)?$/.test(s)) return `${s}GB`;
  const m = /^(\d+(?:\.\d+)?)(G|GB|T|TB|M|MB)$/.exec(s);
  if (m) return m[1] + (m[2][0] === 'T' ? 'TB' : m[2][0] === 'M' ? 'MB' : 'GB');
  return s;
}

function conditionKey(v) {
  return clean(v).toLowerCase();
}

/** مفتاح الصنف — نفس الناتج في الواجهة والخلفية وكل فرع */
function skuKey(type, model, storage, ram, condition) {
  const brand = brandName(type);
  return [squash(brand), modelKey(brand, model), sizeKey(storage), sizeKey(ram), conditionKey(condition)].join('|');
}

/** الاسم المعروض للصنف من جهاز منه (الشركة الموحّدة + الموديل بلا حركات) */
function skuDisplay(d) {
  const brand = brandName(d && d.type);
  let model = clean(d && d.model);
  // «Oppo Oppo A6» — لو الموديل يبدأ باسم الشركة لا نكرّرها
  if (brand && model.toLowerCase().startsWith(`${brand.toLowerCase()} `)) model = model.slice(brand.length + 1);
  // شكل موحّد للعرض: أول حرف كابيتال في الكلمة الصغيرة كلها («hot70» → «Hot70»)،
  // و5g → 5G. «iPhone» و«Reno15F» تبقى كما هي.
  model = model.split(' ').map((w) => (/^\d+g$/i.test(w) ? w.toUpperCase()
    : (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w))).join(' ');
  return {
    type: brand,
    model,
    storage: sizeKey(d && d.storage),
    ram: sizeKey(d && d.ram),
    condition: conditionKey(d && d.condition),
  };
}

// كود الملصق: 7 خانات تبدأ بـ9 — خارج كل نطاقات الأكواد الحالية. مشتق من
// المفتاح (FNV-1a) فيخرج **نفس الكود في كل فرع** بلا مزامنة.
const CODE_MIN = 9000000;
const CODE_SPAN = 1000000;

function skuCode(key) {
  let h = 0x811c9dc5;
  const s = String(key || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return String(CODE_MIN + (h % CODE_SPAN));
}

/**
 * الدالة داخل SQLite — تُسجَّل مرة على كل اتصال.
 * `deterministic: true` تسمح للمحرّك بفهرستها/تخزينها مؤقتًا.
 */
function registerSqlFunctions(db) {
  db.function('elos_sku_key', { deterministic: true, varargs: false },
    (type, model, storage, ram, condition) => skuKey(type, model, storage, ram, condition));
  db.function('elos_sku_model', { deterministic: true, varargs: false },
    (type, model) => skuDisplay({ type, model }).model);
}

/**
 * سجل الصنف المحلي (كود الملصق) — يُعمل أول ما يظهر الصنف. الكود مشتق من
 * المفتاح، والجدول يضمن التفرّد فقط: لو صنفان خرجا بنفس الكود (نادر)
 * الثاني يأخذ الذي بعده.
 */
function ensureSku(db, key, sample) {
  const found = db.prepare('SELECT * FROM device_skus WHERE sku_key = ?').get(key);
  if (found) return found;
  const disp = skuDisplay(sample || {});
  let code = Number(skuCode(key));
  const taken = db.prepare('SELECT 1 FROM device_skus WHERE code = ?');
  for (let i = 0; i < CODE_SPAN && taken.get(String(code)); i++) {
    code = CODE_MIN + ((code - CODE_MIN + 1) % CODE_SPAN);
  }
  db.prepare(`INSERT OR IGNORE INTO device_skus (sku_key, code, type, model, storage, ram, condition)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(key, String(code), disp.type, disp.model, disp.storage, disp.ram, disp.condition);
  return db.prepare('SELECT * FROM device_skus WHERE sku_key = ?').get(key);
}

/**
 * بناء سجلات كل الأصناف الناقصة، والاسم المعروض = **أكثر كتابة متكررة** في
 * الصنف (لا أول/آخر جهاز — قد يكون «Oppo A6Pro 5G» والأغلبية «A6 Pro 5G»).
 * مسح واحد لكل الأجهزة، يُنادى فقط عند ظهور صنف بلا سجل.
 */
function materializeSkus(db) {
  const rows = db.prepare(`
    SELECT elos_sku_key(type, model, storage, ram, condition) AS k,
           type, model, storage, ram, condition, COUNT(*) AS c, MAX(id) AS last_id
    FROM devices GROUP BY k, type, model, storage, ram, condition
  `).all();
  const best = new Map();
  const votes = new Map();
  for (const r of rows) {
    const vk = `${r.k}\u0000${skuDisplay(r).model}`;
    const v = (votes.get(vk) || 0) + r.c;
    votes.set(vk, v);
    const cur = best.get(r.k);
    if (!cur || v > cur.v || (v === cur.v && r.last_id > cur.last_id)) best.set(r.k, { v, last_id: r.last_id, sample: r });
  }
  const has = db.prepare('SELECT 1 FROM device_skus WHERE sku_key = ?');
  const run = () => { for (const [k, b] of best) if (!has.get(k)) ensureSku(db, k, b.sample); };
  if (db.inTransaction) run(); else withTransaction(db, run);
}

function isSkuCode(v) {
  return /^9\d{6}$/.test(String(v || '').trim());
}

module.exports = {
  clean, squash, brandName, modelKey, sizeKey, conditionKey,
  skuKey, skuDisplay, skuCode, isSkuCode, registerSqlFunctions, ensureSku, materializeSkus,
  CODE_MIN, CODE_SPAN,
};
