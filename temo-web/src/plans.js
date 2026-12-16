'use strict';

/**
 * بطاقات الأسعار كما تُعرض في الصفحة وفي اللوحة.
 *
 * موجودة في مكان واحد لأن الخطأ الذي نمنعه هو تحديدًا: صفحة تقول سعرًا ولوحة
 * تبيع سعرًا آخر. المصدر هو المحتوى المنشور، وهو بدوره يبدأ من
 * `config/prices.json` ما لم يُنشر تعديل.
 */

const domain = require('./domain');
const config = require('./config');

const ORDER = ['trial', 'annual', 'lifetime'];

function cards(site) {
  const prices = (site && site.prices) || {};
  return ORDER.filter((key) => prices[key]).map((key) => {
    const plan = prices[key];
    const features = Array.isArray(plan.features) ? plan.features : [];
    return {
      key,
      label_ar: plan.label_ar,
      // Amount charged (config/prices.json) wins over the published copy,
      // so the page can never advertise a price the server does not charge.
      amount: domain.money(config.prices.plans[key] ? config.prices.plans[key].amount_egp : plan.amount_egp),
      is_free: Number(config.prices.plans[key] ? config.prices.plans[key].amount_egp : plan.amount_egp) === 0,
      per: plan.per,
      features,
      // الاسم القديم محفوظ: صفحات قائمة تقرأ `features_ar`، ولا داعي لتعديلها.
      features_ar: features,
    };
  });
}

function addon(site) {
  const a = site && site.prices && site.prices.addon;
  if (!a) return null;
  const charged = Object.values(config.prices.addons || {})[0];
  return { ...a, amount: domain.money(charged ? charged.amount_egp : a.amount_egp) };
}

// What a payment can buy, in one list for the operator record form, the
// merchant renewal page and the payments filter. Amounts always from
// config/prices.json (the charged price), never from published copy.
// The mobile-seat add-on is not connected end-to-end yet (same gate as the
// landing page): merchants must not be sold it until it works. The operator
// still sees it (legacy/manual records, payments filter) via includeAddons.
function addonLive() {
  return process.env.MOBILE_SEAT_LIVE === '1';
}
function paymentOptions({ includeAddons = false } = {}) {
  const out = [];
  for (const key of ['annual', 'lifetime']) {
    const p = config.prices.plans[key];
    if (p) out.push({ key, label_ar: p.label_ar, amount: domain.money(p.amount_egp), amountEgp: Number(p.amount_egp), days: p.days, per: p.per });
  }
  for (const [kind, a] of Object.entries(includeAddons || addonLive() ? config.prices.addons || {} : {})) {
    out.push({ key: 'addon:' + kind, label_ar: a.label_ar, amount: domain.money(a.amount_egp), amountEgp: Number(a.amount_egp), days: a.days, per: 'إضافة' });
  }
  return out;
}

function planLabelAr(plan) {
  if (!plan) return 'غير محددة';
  const kind = domain.addonKindOf(plan);
  if (kind) {
    const a = config.prices.addons[kind];
    return a ? a.label_ar : plan;
  }
  const p = config.prices.plans[plan];
  return p ? p.label_ar : plan;
}

module.exports = { ORDER, cards, addon, paymentOptions, planLabelAr, addonLive };
