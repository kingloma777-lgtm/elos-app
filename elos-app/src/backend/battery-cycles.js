'use strict';

/**
 * 🔋 عدد دورات الشحن — `db/battery-cycles.js` (Migration 187) حرفًا.
 *
 * أخت `battery_health`: تُسجَّل لأجهزة أبل **المستعملة** فقط (الحالة ≠ new).
 * الخانة اختيارية دائمًا — فاضي أو غير رقم ⇒ `null`، والسيرفر يضع `null`
 * لو الجهاز ليس أبل أو كان جديدًا. القاعدة هنا مرة واحدة حتى تمشي عليها
 * كل مسارات الإضافة والتعديل، ولا يخترع كل مسار تفسيرًا لـ«فاضي».
 *
 * «أبل» = نفس ما تستخدمه الواجهة (`type === 'Apple'`)، و`iPhone` القديم
 * يُعامَل معاملة `Apple` كما في ملخّص المخزون.
 */

const MAX_CYCLES = 9999;

/** هل النوع من عائلة أبل؟ */
function isAppleType(type) {
  const t = String(type == null ? '' : type).trim().toLowerCase();
  return t === 'apple' || t === 'iphone';
}

/** رقم صحيح 0–9999، أو null لو فاضي/غير رقم. */
function parseBatteryCycles(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(MAX_CYCLES, Math.round(n)));
}

/** القيمة التي تُخزَّن فعلًا: `null` لو ليس أبل أو كان جديدًا. */
function normalizeBatteryCycles(value, type, condition) {
  if (!isAppleType(type)) return null;
  if (String(condition == null ? '' : condition).trim().toLowerCase() === 'new') return null;
  return parseBatteryCycles(value);
}

module.exports = { normalizeBatteryCycles, parseBatteryCycles, isAppleType, MAX_CYCLES };
