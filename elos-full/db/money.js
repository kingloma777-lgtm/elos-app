// ═══════════════════════════════════════════════════════════════════
// 💰 db/money.js — عدد خانات الفلوس حسب دولة المحل (المرحلة 2 — الفلس)
// ═══════════════════════════════════════════════════════════════════
// مصر/السعودية/الإمارات خانتين (قروش/هللات)، الكويت 3 (فلس). المصدر:
// moneyDecimals في renderer/js/country.js.
//
// ⚠️ roundMoney **مابتلمسش** القيمة الداخلة (مفيش Number(v)||0): بديل حرفي
//    لـ`Math.round(x * 100) / 100`، فلمصر النتيجة نفسها بالظبط — حتى NaN
//    بيفضل NaN زي الأول. اللي كان عامل (Number(v)||0) جوّه لسه عامله.
//
// الكاش بيتفضّى مع كاش الإعدادات (invalidateSettingsCache) — وتغيير الدولة
// أصلاً بيطلب إعادة تشغيل.
// ═══════════════════════════════════════════════════════════════════
'use strict';

const ctx = require('./context');
const ElosCountry = require('../renderer/js/country.js');

let _dp = null;

function moneyDp() {
  if (_dp !== null) return _dp;
  // readSetting بترجّع null (مش استثناء) لو الداتابيز لسه مافتحتش — ساعتها
  // «مفيش دولة» هتبان مصر وتتكاش غلط لمحل كويتي. فمانكاشّش قبل الفتح.
  if (!ctx.getDb || !ctx.getDb()) return 2;
  try {
    const d = ElosCountry.get({ country: ctx.readSetting('country'), currency: ctx.readSetting('currency') }).moneyDecimals;
    _dp = d === 3 ? 3 : 2;
    return _dp;
  } catch (_) {
    return 2; // الداتابيز لسه ماتفتحتش — مانكاشّش، نسأل تاني المرة الجاية
  }
}

function resetMoneyDp() { _dp = null; }

/** 10^خانات — 100 لمصر، 1000 للكويت */
function moneyScale() { return moneyDp() === 3 ? 1000 : 100; }

/** بديل حرفي لـ Math.round(v * 100) / 100 */
function roundMoney(v) {
  const m = moneyScale();
  return Math.round(v * m) / m;
}

/** سماحية المقارنة «يعتبروا متساويين» — وحدة فلوس واحدة: 0.01 لمصر (زي القديم)، 0.001 للكويت */
function moneyEps() { return 1 / moneyScale(); }

module.exports = { moneyDp, moneyScale, roundMoney, moneyEps, resetMoneyDp };

