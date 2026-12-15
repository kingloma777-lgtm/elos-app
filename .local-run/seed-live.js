'use strict';
const siteContent = require('/home/insefljk/temo-web/src/site-content');

const IMG = {
  till: '/assets/uploads/db2291e0d0551256.webp',
  stock: '/assets/uploads/0b22c026b18a8bd2.webp',
  report: '/assets/uploads/a908c2a7048bdaf7.webp',
};
const ALT = {
  till: 'شاشة الكاشير في البرنامج: سلة الفاتورة وأصناف الأجهزة وأزرار الدفع',
  stock: 'شاشة المخزون: جدول الأصناف بالكميات وأسعار الشراء والبيع',
  report: 'شاشة التقارير: أرقام المبيعات والأرباح وحركة الخزينة',
};

(async () => {
  const draft = await siteContent.getDraft();
  const content = draft.content;
  content.hero.image = IMG.till;
  content.hero.image_alt = 'شاشة الكاشير الحقيقية من البرنامج مفتوحة على جهاز المحل';
  for (const s of content.screens) {
    if (IMG[s.key]) { s.image = IMG[s.key]; s.alt = ALT[s.key]; }
  }
  await siteContent.saveDraft(content, 'seed');
  const out = await siteContent.publish('seed');
  console.log('published version', out.version);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
