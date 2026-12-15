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

module.exports = { ORDER, cards, addon };
