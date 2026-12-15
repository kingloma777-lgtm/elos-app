#!/usr/bin/env node
'use strict';

/**
 * لقطات المرحلة ٢٠ — الصفحة الرئيسية ولوحة المحتوى، بعرضين.
 *
 * التشغيل: node tools/shots-phase20.js [baseUrl]
 *
 * لماذا عرضان: الصفحة تُقرأ على الموبايل قبل الديسكتوب في هذا السوق، ولوحة
 * المحتوى تختلف اختلافًا حقيقيًا عند ٣٩٠ لأن جداولها تنزل لعمود واحد.
 *
 * كلمة سر المشغّل تُقرأ من ملف خارج المستودع ولا تُطبع ولا تُكتب في أي مخرج.
 */

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const BASE = process.argv[2] || 'http://127.0.0.1:3100';
const OUT = process.env.SHOTS_OUT || path.join(__dirname, '..', 'docs', 'screenshots', 'phase21');
const PASS_FILE =
  process.env.OPERATOR_PASS_FILE ||
  path.join(__dirname, '..', '..', '.local-run', 'operator.pass');

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844, scale: 2 },
  { name: 'desktop', width: 1440, height: 900, scale: 1 },
];

const SECTIONS = ['pain', 'modules', 'screens', 'why', 'plans', 'how', 'start', 'faq'];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  const written = [];
  const facts = {};

  try {
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: vp.scale,
        locale: 'ar-EG',
      });
      const page = await context.newPage();

      await page.goto(BASE + '/', { waitUntil: 'networkidle' });

      // الحقائق تُقاس من المتصفح، لا تُفترض.
      facts[vp.name] = await page.evaluate(() => ({
        dir: document.documentElement.getAttribute('dir'),
        lang: document.documentElement.getAttribute('lang'),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        jsAnim: document.documentElement.classList.contains('js-anim'),
        revealed: document.querySelectorAll('[data-reveal].in').length,
        reveals: document.querySelectorAll('[data-reveal]').length,
      }));

      // لقطات الأقسام: الهيدر لاصق، فكان يغطّي عنوان القسم في الصورة. نجعله
      // في التدفّق وقت التصوير فقط — الصفحة نفسها ما بتتغيرش.
      //
      // `addStyleTag` مرفوض: سياسة المحتوى تمنع الأنماط المضمّنة، ورفضها دليل
      // على أن السياسة شغّالة. ورقة أنماط مُنشأة (`adoptedStyleSheets`) ليست
      // نمطًا مضمّنًا، فتمرّ من غير أن نفتح ثغرة في الصفحة.
      // عناصر `data-reveal` تبدأ مخفية لحد ما تدخل الشاشة، ولقطة القسم بتاخد
      // العنصر قبل ما يظهر. نكشفها كلها وقت التصوير فقط.
      await page.evaluate(() => {
        document.querySelectorAll('[data-reveal]').forEach((el) => el.classList.add('in'));
      });

      await page.evaluate(() => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('.site-head{position:static !important}');
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      });

      // الصفحة كاملة، ثم كل قسم على حدة.
      await page.screenshot({ path: path.join(OUT, `landing-full-${vp.name}.png`), fullPage: true });
      written.push(`landing-full-${vp.name}.png`);

      for (const id of SECTIONS) {
        const el = page.locator('#' + id);
        if ((await el.count()) === 0) continue;
        await el.scrollIntoViewIfNeeded();
        await page.waitForTimeout(150);
        await el.screenshot({ path: path.join(OUT, `section-${id}-${vp.name}.png`) });
        written.push(`section-${id}-${vp.name}.png`);
      }

      const hero = page.locator('section.hero');
      await hero.screenshot({ path: path.join(OUT, `hero-${vp.name}.png`) });
      written.push(`hero-${vp.name}.png`);

      // لوحة المحتوى: تحتاج جلسة مشغّل.
      if (fs.existsSync(PASS_FILE)) {
        const pass = fs.readFileSync(PASS_FILE, 'utf8').trim();
        await page.goto(BASE + '/op/login', { waitUntil: 'domcontentloaded' });
        await page.fill('#username', 'owner');
        await page.fill('#password', pass);
        await Promise.all([page.waitForLoadState('networkidle'), page.press('#password', 'Enter')]);

        const res = await page.goto(BASE + '/op/content', { waitUntil: 'networkidle' });
        // صفحة الدخول نفسها تردّ ٢٠٠، فلا يكفي فحص الحالة: نتحقق أننا فعلاً في
        // المحرّر ولسنا على شاشة الدخول.
        const inEditor = await page.locator('form[action="/op/content"]').count();
        if (res && res.status() === 200 && inEditor > 0) {
          await page.screenshot({ path: path.join(OUT, `op-content-${vp.name}.png`), fullPage: true });
          written.push(`op-content-${vp.name}.png`);
        } else {
          facts[vp.name].opContentStatus = res ? res.status() : 'no-response';
          facts[vp.name].opContentReached = false;
        }
      }

      await context.close();
    }
  } finally {
    await browser.close();
  }

  console.log(JSON.stringify({ base: BASE, out: OUT, written, facts }, null, 2));
})();
