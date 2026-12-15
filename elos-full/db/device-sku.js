// ═══════════════════════════════════════════════════════════════════
// db/device-sku.js — «الصنف» للبيع والإضافة بالكمية (docs/device-qty-plan.md م1)
// ───────────────────────────────────────────────────────────────────
// الصنف = الشركة + الموديل + المساحة + الرام + الحالة (من غير لون — قرار
// أسامة 2026-09-30، والرام جوه لأنه بيفرق في السعر: Reno15F 12GB بـ26k و8GB
// بـ23.4k في داتا الكينج).
//
// ⚠️ مفيش عمود sku على الجهاز: الصنف **بيتحسب** من خانات الجهاز نفسه بدالة
//    SQLite مسجّلة (`elos_sku_key`). كده:
//      • كل فرع بيطلع نفس الصنف من غير مزامنة (المزامنة بتنقل صفوف الفروع
//        المملوكة بس، وجدول جديد متزامن = نطاقات مفاتيح وحرّاس ملكية).
//      • أماكن إضافة الجهاز السبعة مابتتغيرش، وتصحيح اسم موديل بعدين بيصلّح
//        التجميع لوحده.
//
// التوحيد مبني على داتا حقيقية (الكينج — 367 اسم خام → 190 صنف):
//   حروف صغيرة · شيل الحركات العربي اللي بتتكتب بالغلط قبل الإنجليزي
//   («ِA6 pro») والتطويل والعلامات الخفية · شيل المسافات والرموز
//   («reno 15» = «reno15») · شيل اسم الشركة من أول الموديل · 128 = 128GB.
// ═══════════════════════════════════════════════════════════════════
'use strict';

const ctx = require('./context');

// حركات عربي + تطويل + علامات اتجاه/عرض صفري + BOM
const MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ​-‏‪-‮⁦-⁩﻿]/g;

function clean(v) {
  return String(v == null ? '' : v).replace(MARKS, '').replace(/\s+/g, ' ').trim();
}

// حروف وأرقام بس (إنجليزي/عربي) + «+» عشان «X5c plus» ≠ «X5c»… والـ+ نفسها
function squash(v) {
  return clean(v).toLowerCase().replace(/[^0-9a-z؀-ۿ+]/g, '');
}

// اللي بيتشال من أول الموديل: اسم الشركة + أسماء عامة للماركة. ⚠️ **مش**
// أسماء السلاسل (redmi/poco/hot/smart/spark…) — دي منتجات مختلفة
// (Redmi 15 ≠ Poco 15)، فشيلها كان هيدمج أصناف.
const EXTRA_PREFIX = {
  apple: ['iphone', 'ايفون', 'آيفون'],
  samsung: ['galaxy', 'سامسونج'],
};

function brandName(type) {
  const raw = clean(type);
  if (!raw) return '';
  try { return ctx.normalizeBrand(raw) || raw; } catch (_) { return raw; }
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
  if (/^\d+(\.\d+)?$/.test(s)) return s + 'GB';
  const m = /^(\d+(?:\.\d+)?)(G|GB|T|TB|M|MB)$/.exec(s);
  if (m) return m[1] + (m[2][0] === 'T' ? 'TB' : m[2][0] === 'M' ? 'MB' : 'GB');
  return s;
}

function conditionKey(v) {
  return clean(v).toLowerCase();
}

/** مفتاح الصنف — نفس الناتج في الواجهة والسيرفر وكل فرع */
function skuKey(type, model, storage, ram, condition) {
  const brand = brandName(type);
  return [squash(brand), modelKey(brand, model), sizeKey(storage), sizeKey(ram), conditionKey(condition)].join('|');
}

/** الاسم المعروض للصنف من جهاز منه (الشركة الموحّدة + الموديل من غير حركات) */
function skuDisplay(d) {
  const brand = brandName(d && d.type);
  let model = clean(d && d.model);
  // «Oppo Oppo A6» — لو الموديل بيبدأ باسم الشركة مانكررهاش
  if (brand && model.toLowerCase().startsWith(brand.toLowerCase() + ' ')) model = model.slice(brand.length + 1);
  // شكل موحّد للعرض: أول حرف في كل كلمة كابيتال («hot70» → «Hot70»)، و5g → 5G
  //    الكلمة الصغيرة كلها بس (hot70) — «iPhone» و«Reno15F» بيفضلوا زي ما هم
  model = model.split(' ').map(w => /^\d+g$/i.test(w) ? w.toUpperCase()
    : (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
  return {
    type: brand,
    model,
    storage: sizeKey(d && d.storage),
    ram: sizeKey(d && d.ram),
    condition: conditionKey(d && d.condition),
  };
}

// كود الملصق: 7 خانات تبدأ بـ9 — برّه كل نطاقات الأكواد الحالية (أجهزة
// 000001-499999، إكسسوار 500000-899999، 4 خانات 1000-8999). مشتق من المفتاح
// (FNV-1a) فبيطلع **نفس الكود في كل فرع** من غير مزامنة.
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

/** الدالة جوه SQLite — بتتسجّل مرة على كل اتصال (db.js بعد initSchema) */
function registerSqlFunctions(db) {
  db.function('elos_sku_key', { deterministic: true, varargs: false },
    (type, model, storage, ram, condition) => skuKey(type, model, storage, ram, condition));
  // اسم الموديل المعروض لجهاز (من غير حركات، شكل موحّد) — احتياطي لو سجل الصنف لسه ماتعملش
  db.function('elos_sku_model', { deterministic: true, varargs: false },
    (type, model) => skuDisplay({ type, model }).model);
}

/**
 * سجل الصنف المحلي (كود الملصق) — بيتعمل أول ما الصنف يظهر. الكود مشتق من
 * المفتاح؛ الجدول بيضمن التفرّد بس: لو صنفين طلعوا نفس الكود (نادر جداً)
 * التاني بياخد اللي بعده.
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
 * بناء سجلات كل الأصناف الناقصة، والاسم المعروض = **أكتر كتابة متكررة** في
 * الصنف (مش أول/آخر جهاز — ممكن يكون «Oppo A6Pro 5G» والأغلبية «A6 Pro 5G»).
 * مسح واحد لكل الأجهزة، بيتنده بس لما يظهر صنف مالوش سجل.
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
    const vk = r.k + '\u0000' + skuDisplay(r).model;
    const v = (votes.get(vk) || 0) + r.c;
    votes.set(vk, v);
    const cur = best.get(r.k);
    if (!cur || v > cur.v || (v === cur.v && r.last_id > cur.last_id)) best.set(r.k, { v, last_id: r.last_id, sample: r });
  }
  const has = db.prepare('SELECT 1 FROM device_skus WHERE sku_key = ?');
  db.transaction(() => { for (const [k, b] of best) if (!has.get(k)) ensureSku(db, k, b.sample); })();
}

function isSkuCode(v) {
  return /^9\d{6}$/.test(String(v || '').trim());
}

module.exports = {
  clean, squash, brandName, modelKey, sizeKey, conditionKey,
  skuKey, skuDisplay, skuCode, isSkuCode, registerSqlFunctions, ensureSku, materializeSkus,
  CODE_MIN, CODE_SPAN,
};

