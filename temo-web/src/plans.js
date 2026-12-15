'use strict';

/**
 * بطاقات الأسعار كما تُعرض في الصفحة وفي اللوحة.
 *
 * موجودة في مكان واحد لأن الخطأ الذي نمنعه هو تحديدًا: صفحة تقول سعرًا ولوحة
 * تبيع سعرًا آخر. المصدر هو المحتوى المنشور، وهو بدوره يبدأ من
 * `config/prices.json` ما لم يُنشر تعديل.
 */

const domain = require('./domain');

const ORDER = ['trial', 'annual', 'lifetime'];

function cards(site) {
  const prices = (site && site.prices) || {};
  return ORDER.filter((key) => prices[key]).map((key) => {
    const plan = prices[key];
    const features = Array.isArray(plan.features) ? plan.features : [];
    return {
      key,
      label_ar: plan.label_ar,
      amount: domain.money(plan.amount_egp),
      is_free: Number(plan.amount_egp) === 0,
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
  return { ...a, amount: domain.money(a.amount_egp) };
}

module.exports = { ORDER, cards, addon };
