'use strict';

/**
 * يحوّل لقطات التطبيق الحقيقية إلى WebP ويضعها في مجلد الرفع، ثم يضبط
 * مسوّدة المحتوى لتشير إليها.
 *
 * المصدر: `elos-app/artifacts/` — لقطات التقطها التطبيق نفسه، لا صور مرسومة.
 * لا نعدّل الصورة: نضغطها فقط. أي تعديل على محتوى الشاشة سيكون تزويرًا.
 */

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('D:/temo/temo-web/node_modules/playwright-core');

const SRC = 'D:/temo/elos-app/artifacts';
const PICK = [
  { file: 'phase14/pos.png', key: 'till', title: 'الكاشير',
    alt: 'شاشة الكاشير في البرنامج: سلة على اليمين، أصناف وأجهزة في الوسط، وأزرار الدفع أسفل' },
  { file: 'phase14/inventory.png', key: 'stock', title: 'المخزون',
    alt: 'شاشة المخزون: جدول الأصناف بالكميات وأسعار الشراء والبيع' },
  { file: 'phase15/reports-dashboard.png', key: 'report', title: 'التقارير',
    alt: 'شاشة التقارير: لوحة أرقام المبيعات والأرباح وحركة الخزينة' },
];

(async () => {
  process.chdir('D:/temo/temo-web');
  const uploads = require('D:/temo/temo-web/src/uploads');
  const siteContent = require('D:/temo/temo-web/src/site-content');

  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  const out = {};

  for (const item of PICK) {
    const full = path.join(SRC, item.file);
    if (!fs.existsSync(full)) {
      console.log('MISSING', item.file);
      continue;
    }
    const b64 = fs.readFileSync(full).toString('base64');
    const dataUrl = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      return { url: canvas.toDataURL('image/webp', 0.82), w: img.naturalWidth, h: img.naturalHeight };
    }, 'data:image/png;base64,' + b64);

    const bytes = Buffer.from(dataUrl.url.split(',')[1], 'base64');
    const url = uploads.save(bytes, 'webp');
    out[item.key] = { url, w: dataUrl.w, h: dataUrl.h, bytes: bytes.length, from: item.file };
    console.log(item.key, dataUrl.w + 'x' + dataUrl.h, (bytes.length / 1024).toFixed(0) + 'KB', url);
  }

  await browser.close();

  // نضعها في المسوّدة ثم ننشر، من نفس الدوال التي تستخدمها اللوحة.
  const draft = await siteContent.getDraft();
  const content = draft.content;

  if (out.till) {
    content.hero.image = out.till.url;
    content.hero.image_alt =
      'شاشة الكاشير الحقيقية من البرنامج، مفتوحة على جهاز المحل: سلة الفاتورة وأصناف الأجهزة وأزرار الدفع';
  }
  for (const screen of content.screens) {
    if (out[screen.key]) {
      screen.image = out[screen.key].url;
      screen.alt = PICK.find((p) => p.key === screen.key).alt;
    }
  }

  await siteContent.saveDraft(content, 'seed');
  const published = await siteContent.publish('seed');
  console.log(JSON.stringify({ published_version: published.version, images: out }, null, 2));
  process.exit(0);
})().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
