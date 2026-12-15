// ═══════════════════════════════════════════════════════════════════
// db/battery-cycles.js — عدد دورات الشحن (battery_cycles) — Migration 187
// ───────────────────────────────────────────────────────────────────
// أخت battery_health: بتتسجّل لأجهزة أبل **المستعملة** بس (الحالة ≠ new).
// الخانة اختيارية دايماً — فاضي/غلط → NULL، والسيرفر بيحط NULL لو الجهاز
// مش أبل أو جديد. القاعدة هنا بس عشان كل راوتات الإضافة/التعديل تمشي عليها.
// «أبل» = نفس اللي الواجهة بتستخدمه (type === 'Apple' من قايمة الشركات)،
// و'iPhone' القديم بيتعامل معاملة Apple زي ملخّص المخزون.
// ═══════════════════════════════════════════════════════════════════
'use strict';

const MAX_CYCLES = 9999;

function isAppleType(type) {
  const t = String(type == null ? '' : type).trim().toLowerCase();
  return t === 'apple' || t === 'iphone';
}

// رقم صحيح 0–9999 أو null (فاضي/مش رقم)
function parseBatteryCycles(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(MAX_CYCLES, Math.round(n)));
}

// القيمة اللي تتخزن فعلاً: null لو مش أبل أو جديد
function normalizeBatteryCycles(value, type, condition) {
  if (!isAppleType(type)) return null;
  if (String(condition == null ? '' : condition).trim().toLowerCase() === 'new') return null;
  return parseBatteryCycles(value);
}

module.exports = { normalizeBatteryCycles, parseBatteryCycles, isAppleType, MAX_CYCLES };

