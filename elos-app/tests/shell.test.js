'use strict';

/**
 * اختبارات الشجرة المُستضافة — t49..t59.
 *
 * المرحلة 9 أزالت شِلَّنا من `src/renderer` ووضعت مكانه ريندررهم بايتًا
 * ببايت. لذلك تغيّر موضوع هذه المجموعة: لم تعد تحرس جدول مسارات كتبناه،
 * بل تحرس أن الشجرة التي نخدمها شجرةٌ متماسكة — كل مسار في جدولهم له ملف
 * موجود، وكل صلاحية يطلبها معروفة، وكل مستند عربي، ولا حساب على المال في
 * الكود الذي نكتبه نحن.
 *
 * ما سقط من هذه المجموعة ولماذا (مسجَّل في PHASE-9-REPORT.md وBLOCKERS.md):
 *   · t52 — «لا لون خارج tokens.css»: قاعدة تصميمنا، ولا شجرة لنا بعد اليوم.
 *     شجرتهم فيها ألوان سطرية في كل ملف؛ البقاء عليها كان سيُحمرّ الأبد.
 *   · t57 — «التبويبات»: كان يختبر `tabs.js` لنا. تبويباتهم في
 *     `spa/tabs-manager.js` وتلمس DOM؛ لا تُحمَّل في vm بلا jsdom.
 *   · t69 — «الشريط سطر واحد ووزن 900»: مقاسات CSS لشِلّنا، وقد ذهب.
 *
 * t51 بقي برقمه لكن بموضوع معكوس: كان يطلب عنصر شريط لكل مسار في جدولنا؛
 * صار يثبّت أن شريطهم الثابت فيه 39 عنصرًا لـ41 مسارًا — عيبهم، موثَّقًا.
 *
 * وt56 لم يتغيّر حرفًا: الأرقام هي الأرقام، والجسر لا يحسب.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { ReturnBackend } = require('../src/backend/returns');
const { DeviceBackend } = require('../src/backend/devices');
const { CHANNELS, registerIpc } = require('../src/main/ipc');
const { tempDir, dbPaths, cleanup, fakeIpc, BASELINE } = require('./helpers');
const { codeOnly } = require('./renderer-scan');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const RENDERER = path.join(SRC, 'renderer');
const PAGES = path.join(RENDERER, 'pages');
const SPA = path.join(RENDERER, 'spa');

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function walk(dir, out = [], exts = ['.js', '.css', '.html']) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out, exts);
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

/**
 * جدول مساراتهم كما هو على القرص: نقطع `router.registerAll({…})` بموازنة
 * الأقواس ثم نُقيّمه — نفس ما يفعله tools/extract-routes.js، لكن حيًّا من
 * الملف المُستضاف لا من fixture. لو تغيّر الملف (وهو لا يتغيّر: t70)
 * يتغيّر ما نفحصه.
 */
function routeTable() {
  const text = fs.readFileSync(path.join(SPA, 'app.js'), 'utf8');
  const start = text.indexOf('router.registerAll(');
  assert.ok(start >= 0, 'لا registerAll في spa/app.js');
  const open = text.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > open, 'لم أجد نهاية كائن المسارات');
  // eslint-disable-next-line no-new-func
  return new Function(`return (${text.slice(open, end + 1)});`)();
}

// ══════════════════════════════════════════════════════════════════
// t49 — كل مسار له ملف، وكل صفحة مُعلَنة
// ══════════════════════════════════════════════════════════════════

test('t49 — كل مسار في جدولهم له ملف على القرص، وكل صفحة في pages/ يعلنها مسار', () => {
  // FIXTURE  spa/app.js (registerAll) + شجرة الملفات
  // ADDS     (أ) مسار ⇒ ملف موجود، بالمسار النسبي الصحيح
  //          (ب) ملف في pages/ ⇒ مسار واحد يعلنه (لا صفحة يتيمة)
  const table = routeTable();
  const keys = Object.keys(table);
  assert.strictEqual(keys.length, 41, `جدولهم 41 مسارًا، وجدت ${keys.length}`);

  // قاعدتان في راوترهم، والخلط بينهما هو ما يجعل الفحص يطلب ملفًا ليس هناك:
  //   · `iframe` مساره من جذر الشجرة — `./pos.html` ⇒ `src/renderer/pos.html`
  //   · `pageFile` من `pages/` — `home.html` ⇒ `src/renderer/pages/home.html`
  const resolve = (route) => (route.iframe
    ? path.join(RENDERER, route.iframe.replace(/^\.\//, '').split('?')[0])
    : path.join(PAGES, (route.pageFile || '').replace(/^pages\//, '')));

  for (const key of keys) {
    const route = table[key];
    assert.ok(route.iframe || route.pageFile, `«${key}» بلا iframe ولا pageFile`);
    const full = resolve(route);
    assert.ok(fs.existsSync(full), `ملف «${key}» غير موجود: ${rel(full)}`);
  }

  // وكل مقتطف في pages/ يعلنه مسار واحد — إلا واحدًا: `accessories.html`
  // لا مسار يعلنه، ولا نداء له في أي .js أو .html في الشجرة كلها. صفحة
  // يتيمة عندهم، تُثبَّت بالاسم ولا تُصلَح في ملفهم.
  const pages = fs.readdirSync(PAGES).filter((f) => f.endsWith('.html')).sort();
  assert.ok(pages.length > 0, 'لا صفحات في pages/');
  const odd = [];
  for (const name of pages) {
    const declared = keys.filter((k) => {
      const r = table[k];
      return !r.iframe && (r.pageFile || '').replace(/^pages\//, '') === name;
    });
    if (declared.length !== 1) odd.push(`${name}×${declared.length}`);
  }
  assert.deepStrictEqual(odd, ['accessories.html×0'],
    `صفحات لا يعلنها مسار واحد بالضبط: ${odd.join(' · ')}`);
});

// ══════════════════════════════════════════════════════════════════
// t50 — الصلاحيات: كل ما يطلبه الجدول معروف، والراوتر يفحص القراءة
// ══════════════════════════════════════════════════════════════════

test('t50 — كل صلاحية في جدولهم معروفة، والراوتر يفحص القراءة لا الوجود', () => {
  // FIXTURE  spa/app.js + spa/router.js
  // ADDS     (أ) لا صلاحية مجهولة: كل ما في permissions من الستة عشر
  //          (ب) الراوتر يمنح بالقراءة (`resources[perm].read`) لا بالوجود
  //          (ج) `*` تعني الكل، والمسارات المفتوحة بلا صلاحيات فعلًا
  const table = routeTable();
  const KNOWN = [
    'accessories', 'cash_ledger', 'clients', 'employees', 'inventory', 'marketing',
    'partners', 'purchases', 'repairs', 'reports', 'sales', 'settings', 'suppliers',
    'transfers', 'users', 'warehouses',
  ];

  const used = new Set();
  for (const key of Object.keys(table)) {
    for (const perm of table[key].permissions || []) used.add(perm);
  }
  const unknown = [...used].filter((p) => !KNOWN.includes(p));
  assert.deepStrictEqual(unknown, [], `صلاحيات غير معروفة: ${unknown.join(', ')}`);
  assert.strictEqual(used.size, KNOWN.length, `الجدول يستخدم ${used.size} صلاحية من ${KNOWN.length}`);

  const router = fs.readFileSync(path.join(SPA, 'router.js'), 'utf8');
  assert.match(router, /resources\['\*'\]/, 'النجمة تعني الكل');
  // النص عندهم: `perms.resources[perm] && perms.resources[perm].read` — البادئة
  // `perms.` جزء من العبارة، فالنمط يسمح بأي بادئة بين `&&` والقراءة.
  assert.match(router, /resources\[perm\]\s*&&\s*[\w$.]*resources\[perm\]\.read/,
    'المنح بالقراءة لا بالوجود');

  const open = Object.keys(table).filter((k) => (table[k].permissions || []).length === 0);
  assert.ok(open.length > 0, 'لا مسار مفتوح — الفحص أعمى');
  for (const key of open) {
    assert.deepStrictEqual(table[key].permissions || [], [], `«${key}» مفتوح بلا صلاحيات`);
  }
});

// ══════════════════════════════════════════════════════════════════
// t51 — الشريط: 39 عنصرًا لـ41 مسارًا، والنقص عندهم لا عندنا
// ══════════════════════════════════════════════════════════════════

test('t51 — شريطهم ثابت في app.html: 39 عنصرًا و6 مجموعات، ومساران بلا عنصر', () => {
  // FIXTURE  app.html (#app-dock) + spa/app.js (الجدول)
  // ADDS     (أ) 39 عنصرًا بالضبط، ولكل عنصر data-route، بلا تكرار
  //          (ب) ست مجموعات منسدلة (nav-dropdown)
  //          (ج) الفرق بين الجدول والشريط = المساران المخزنيان، بالاسم
  //              — عيبهم موثَّق لا مُصلَح في ملفهم
  const html = fs.readFileSync(path.join(RENDERER, 'app.html'), 'utf8');
  const dock = html.slice(html.indexOf('<nav class="bottom-dock"'));
  const dockHtml = dock.slice(0, dock.indexOf('</nav>') + 6);

  const items = [...dockHtml.matchAll(/<a class="nav-item[^"]*" data-route="([a-z-]+)"/g)].map((m) => m[1]);
  assert.strictEqual(items.length, 39, `عناصر الشريط: ${items.length}`);
  assert.strictEqual(new Set(items).size, items.length, 'مسار مكرّر في الشريط');

  const groups = [...dockHtml.matchAll(/class="nav-dropdown dock-group"/g)].length;
  assert.strictEqual(groups, 6, `المجموعات المنسدلة: ${groups}`);

  const table = routeTable();
  const missing = Object.keys(table).filter((k) => !items.includes(k)).sort();
  assert.deepStrictEqual(missing, ['storage-accessories', 'storage-devices'],
    `الفرق بين الجدول والشريط يجب أن يكون المسارين المخزنيين وحدهما، وجدت: ${missing.join(', ')}`);
});

// ══════════════════════════════════════════════════════════════════
// t53 — لا شبكة في كودنا، وخطهم يُعترض إلى القرص
// ══════════════════════════════════════════════════════════════════

test('t53 — لا http في كودنا خارج src/net/، وخط Google يُعترض إلى القرص', () => {
  // FIXTURE  كل src/ عدا src/renderer + main.js + fonts
  // ADDS     (أ) صفر رابط خارجي في كودنا (لا main، لا preload، لا backend)
  //          (ب) `src/net/` وحده معفى — وفيه لا مضيف خارجي حرفي
  //          (ج) رابط الخط الوحيد في شجرتهم معروف: app.html:26
  //          (د) الاعتراض موجود: redirect إلى __fonts.css، والملفات محلية
  // «رابط خارجي» = عنوان بعينه. أما `http://*/*` فليست عنوانًا بل نمط اعتراض
  // في `webRequest` — هي أداة منع الشبكة نفسها، فعدّها مخالفة كان سيعدّ
  // الحارس جريمة. والتعليقات تُستثنى: سطر يشرح لماذا لا نتصل ليس اتصالًا.
  const URL_RE = /https?:\/\/[^*\s]/i;
  const isComment = (line) => /^\s*(?:\/\/|\/\*|\*)/.test(line);
  const probe = (s) => URL_RE.test(s);
  assert.strictEqual(probe('<script src="https://cdn.example/x.js">'), true, 'الرابط لم يُكتشف');
  assert.strictEqual(probe('font-family: Tajawal;'), false);
  assert.strictEqual(probe("{ urls: ['http://*/*', 'ws://*/*'] }"), false, 'نمط الاعتراض ليس عنوانًا');

  // ── الاستثناء الوحيد: `src/net/` ──
  // `src/net/` هو المجلد الوحيد المسموح له بالكلام الشبكي — نفس القاعدة التي
  // يفرضها `tools/check-network.js` (الذي يعفيه ويجرّم ما سواه). الخادم يُكتب
  // فيه في المرحلة التالية (LAN-P2)؛ الإعفاء يُضبط الآن **مع تضييقه** حتى لا
  // يُضاف لاحقًا بلا شرط. وإعفاء المجلد كله كان سيُسقط الضمانة، فنُبقيها
  // مشدودة: داخل `src/net/` يُقبل عنوان **قالب** (`http://${host}`) أو عنوان
  // محلي، ويُرفض أي مضيف خارجي حرفي — فلا يُهرَّب `https://evil.example`
  // في ثوب خادم محلي.
  const NET_DIR = 'src/net/';
  const EXTERNAL_IN_NET = /https?:\/\/(?!\$\{|127\.0\.0\.1[:/]|localhost[:/]|\[::1\])[a-z0-9[]/i;
  assert.strictEqual(EXTERNAL_IN_NET.test('const base = `http://${req.headers.host}`'), false, 'قالب مقبول');
  assert.strictEqual(EXTERNAL_IN_NET.test("fetch('https://evil.example/x')"), true, 'مضيف خارجي مرفوض');

  // استثناء ثانٍ أضيق: مكتبة qrcode-generator المورّدة بايتًا ببايت تحت
  // src/assets/vendor (بصمتها مثبّتة في qr-vendor.test.js) — ليست كودنا،
  // ورابطها الوحيد غير المعلَّق هو xmlns الخاص بـSVG، لا طلب شبكة.
  const QR_VENDOR = 'src/assets/vendor/qrcode-generator-1.4.4/qrcode.js';
  const qrVendorLines = fs.readFileSync(path.join(SRC, 'assets', 'vendor', 'qrcode-generator-1.4.4', 'qrcode.js'), 'utf8')
    .split('\n').filter((line) => !isComment(line) && probe(line));
  assert.strictEqual(qrVendorLines.length, 1, `روابط المكتبة المورّدة: ${qrVendorLines.length}`);
  assert.ok(qrVendorLines[0].includes('xmlns="http://www.w3.org/2000/svg"'), 'الرابط الوحيد هو xmlns');

  const ours = walk(SRC).filter((f) => !rel(f).startsWith('src/renderer/') && rel(f) !== QR_VENDOR);
  assert.ok(ours.length > 10, `ملفاتنا: ${ours.length}`);

  // windows-fix: سطران https في ستور 4.3.1 ليسا نداء شبكة — تحقّق صيغة
  // رابط يُدخله التاجر (store.js validateUrl) وبناء نصّ لينك المتابعة
  // (store-requests trackBase، batch store MATCHED). وسطر ثالث: فتح واتساب
  // يدويًا من main عبر shell.openExternal برقم منقّى ومتحقق منه — فتح
  // متصفح بفعل المستخدم، لا طلب شبكة من كودنا. استثناء بالسطر الحرفي
  // وحده، وأي https آخر في هذه الملفات يبقى مخالفة.
  const STORE_HTTPS = new Set([
    "src/backend/store.js — if (s.length > 300 || !/^https:\\/\\/[^\\s<>\x22']+$/i.test(s)) throw new StoreError(`${label} لازم يبدأ بـ https://`);",
    'src/backend/store-requests.js — return slug && /^[a-z0-9-]{3,32}$/.test(slug) ? `https://${slug}.${STORE_DOMAIN}/r/` : null;',
    'src/main/main.js — await shell.openExternal(`https://wa.me/${phone}${text ? `?text=${encodeURIComponent(text)}` : \'\'}`);',
    // Audit-C: ثلاثة أسطر لاحقة بنفس القاعدة الضيقة — xmlns أيقونة SVG
    // (معرّف لا طلب شبكة، كالمكتبة المورّدة أعلاه)، وبناء رابط واتساب
    // الدعم في brand-scrub (يُفتح بفعل المستخدم، والرقم من إعداد البيئة
    // أو مخفي)، وقالب مضيف استعادة كلمة المرور المثبّت في الكود
    // (RESET_HOST=inseka.net، redirect:'error'، وحارس مضيف في نفس الدالة).
    'src/main/brand-scrub.js — const TEMO_ICON_SVG = \'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">\'',
    "src/main/brand-scrub.js — const waLink = cfg.whatsapp ? `https://wa.me/${cfg.whatsapp}` : '#';",
    'src/main/password-reset.js — const url = `https://${RESET_HOST}${pathname}`;',
    // عنوان خادم ترخيص تيمو الافتراضي المثبّت (يُستبدل من البيئة/الإعداد
    // فقط) — ليس نداءً من هذا السطر؛ النقل الفعلي في عميل الترخيص.
    "src/main/licence.js — baseUrl: process.env.ELOS_LICENCE_URL || file.baseUrl || 'https://inseka.net',",
    // exec-lan: بيان تحديث تيمو المثبّت على inseka.net وحده (حارس مضيف
    // في نفس الدالة يرفض أي مضيف آخر) — كعنوان الترخيص أعلاه.
    "src/net/update.js — const DEFAULT_URL = 'https://inseka.net/version.json';",
    // exec-licence-updater: عنوان خادم التحديث الافتراضي المثبّت —
    // كعنوان الترخيص أعلاه؛ backend/updater يفرض https (أو loopback).
    "src/main/updater.js — baseUrl: process.env.ELOS_UPDATE_URL || file.baseUrl || 'https://inseka.net',",
  ]);
  const storeHttpsSeen = [];
  const problems = [];
  for (const file of ours) {
    const inNet = rel(file).startsWith(NET_DIR);
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (isComment(line)) return;
      if (inNet ? EXTERNAL_IN_NET.test(line) : probe(line)) {
        const key = `${rel(file)} — ${line.trim()}`;
        if (STORE_HTTPS.has(key)) { storeHttpsSeen.push(key); return; }
        problems.push(`${rel(file)}:${i + 1} — ${line.trim().slice(0, 100)}`);
      }
    });
  }
  assert.strictEqual(storeHttpsSeen.length, 9, 'أسطر https المعلنة فقط');
  const { allowedExternalUrl } = require('../src/main/external-url');
  assert.ok(allowedExternalUrl('https://wa.me/201000000000'));
  assert.ok(allowedExternalUrl('https://inseka.net/download'));
  assert.strictEqual(allowedExternalUrl('http://wa.me/201000000000'), null);
  assert.strictEqual(allowedExternalUrl('https://evil.example/'), null);
  assert.strictEqual(allowedExternalUrl('https://wa.me.evil.example/'), null);
  assert.strictEqual(allowedExternalUrl('file:///etc/passwd'), null);
  const mainSrc = fs.readFileSync(path.join(SRC, 'main', 'main.js'), 'utf8');
  assert.ok(mainSrc.includes('nodeIntegrationInSubFrames: false'), 'لا Node في الإطارات الفرعية');
  assert.ok(!mainSrc.includes('nodeIntegrationInSubFrames: true,'));
  assert.deepStrictEqual(problems, [], `شبكة في كودنا:\n${problems.join('\n')}`);

  // ولا مجلد آخر يُعفى: الاستثناء مذكور في مكانين فقط، ويجب أن يبقيا متطابقين.
  const gate = fs.readFileSync(path.join(ROOT, 'tools', 'check-network.js'), 'utf8');
  assert.match(gate, /ALLOWED_DIR\s*=\s*path\.join\(ROOT,\s*'net'\)/, 'بوابة الشبكة تعفى net/ وحدها');

  // الرابط الوحيد الذي نعرف عنه: في ملفهم، ولا نعدّله
  const appLines = fs.readFileSync(path.join(RENDERER, 'app.html'), 'utf8').split('\n');
  const fontLines = appLines
    .map((line, i) => ({ line: line.trim(), n: i + 1 }))
    .filter((x) => /fonts\.(googleapis|gstatic)\.com/.test(x.line));
  assert.strictEqual(fontLines.length, 3, `أسطر الخط في app.html: ${fontLines.length}`);
  assert.ok(fontLines.some((x) => /family=Tajawal:wght@400;500;700;800;900/.test(x.line)),
    'العائلة والأوزان التي نستضيفها تحت نفس الاسم');
  assert.ok(fontLines.some((x) => x.n === 26), 'رابط الورقة في app.html:26');

  const main = fs.readFileSync(path.join(SRC, 'main', 'main.js'), 'utf8');
  assert.match(main, /redirectURL:\s*`\$\{APP_ORIGIN\}\/__fonts\.css`/, 'الاعتراض إلى القرص');
  assert.match(main, /function fontsCss\(\)/, 'الورقة تُولَّد محليًا');

  const fonts = fs.readdirSync(path.join(SRC, 'assets', 'fonts'));
  assert.strictEqual(fonts.filter((f) => f.endsWith('.woff2')).length, 10, 'خمسة أوزان × عائلتان');
  assert.ok(fonts.includes('OFL.txt'), 'رخصة الخط محفوظة');
});

// ══════════════════════════════════════════════════════════════════
// t54 — لا حساب على المال في الكود الذي نكتبه
// ══════════════════════════════════════════════════════════════════

test('t54 — الجسر ينقل ولا يحسب: لا عملية على المال ولا على المخزون', () => {
  // FIXTURE  src/main/elos-db.js · src/preload/preload.js
  // ADDS     (أ) أربعة نماذج: اثنان يحسبان فيُرفضان، واثنان ينقلان فيمرّان
  //          (ب) صفر مخالفة في طبقة النقل — وهي الكود الذي نملكه
  //          (ج) الصفران البنيويان صفران حرفيًّا لا نتيجة طرح
  //
  // لماذا طبقة النقل وحدها: الريندرر صار شجرتهم (الخطوة 1)، وهو يحسب بحكم أنه
  // تطبيق بيع كامل — `pos.js` يجمع ويطرح في كل سطر. فحصه كان سيُحمرّ الأبد بلا
  // أن يُصلح شيئًا، وكان سيعني أننا نطلب من ملفهم أن يتوقف عن كونه ملفهم.
  // ما نملكه هو ما بين الشاشة والـbackend، وهو بالضبط ما يجب ألا يحسب.
  //
  // وt31 القديم («الريندرر لا يحسب») انتقل إلى هنا: نفس الدعوى، على الكود
  // الذي نملكه، وبالمخزون كما بالمال.
  const MONEYISH = '(?:price|total|amount|refund|balance|cost|discount|remaining|paid|profit|fee|quantity|stock)';
  const RULES = [
    { re: new RegExp(`\\b${MONEYISH}\\w*\\s*[-+*/%]\\s*`, 'i'), why: 'عملية على قيمة مال أو مخزون' },
    { re: new RegExp(`[-+*/%]\\s*\\b${MONEYISH}\\w*`, 'i'), why: 'عملية على قيمة مال أو مخزون' },
    { re: /\b(?:toFixed|toPrecision)\b/, why: 'تقريب' },
    { re: /\bMath\./, why: 'رياضيات' },
  ];
  const scan = (src) => {
    const lines = codeOnly(src).split('\n');
    const raw = src.split('\n');
    const out = [];
    lines.forEach((line, i) => {
      for (const r of RULES) {
        if (r.re.test(line)) out.push({ line: i + 1, why: r.why, text: (raw[i] || '').trim().slice(0, 110) });
      }
    });
    return out;
  };

  assert.ok(scan('const total = price * qty;').length > 0, 'الضرب على سعر لم يُكتشف');
  assert.ok(scan('const left = quantity - 1;').length > 0, 'الطرح على كمية لم يُكتشف');
  assert.deepStrictEqual(scan('el.textContent = d.totalText;'), [], 'النقل رُفض خطأً');
  assert.deepStrictEqual(scan('const priceText = d.expected_price;'), [], 'قراءة حقل مال رُفضت خطأً');

  const files = [
    path.join(SRC, 'main', 'elos-db.js'),
    path.join(SRC, 'preload', 'preload.js'),
  ];
  for (const f of files) assert.ok(fs.existsSync(f), `ملف مفقود: ${rel(f)}`);

  // windows-fix: حدّ المعدل المنقول من الأصل (db.js:2373 rate limit)
  // يحسب نصف الحدّ/النافذة وretryAfter — حساب عدّاد لا مال ولا مخزون.
  // استثناء بثلاثة أسطر حرفية؛ أي Math أخرى في الجسر مخالفة.
  const RATE_MATH = new Set([
    'const actualMax = critical ? Math.floor(maxRequests / 2) : maxRequests;',
    'const actualWindow = critical ? Math.floor(windowMs / 2) : windowMs;',
    'const retryAfter = Math.ceil((record.resetTime - now) / 1000);',
  ]);
  let rateMathSeen = 0;
  const problems = [];
  for (const file of files) {
    for (const v of scan(fs.readFileSync(file, 'utf8'))) {
      if (RATE_MATH.has(v.text)) { rateMathSeen += 1; continue; }
      problems.push(`${rel(file)}:${v.line} — ${v.why} — ${v.text}`);
    }
  }
  assert.strictEqual(rateMathSeen, 3, 'أسطر Math حدّ المعدل الثلاثة فقط');
  assert.deepStrictEqual(problems, [], `حساب في الجسر:\n${problems.join('\n')}`);

  // windows-fix: الباقي والسحب من الخزنة صارا يُحسبان في الـbackend
  // المنقول (sell-accessory/returns) لا صفرين مخترعين في الجسر —
  // الجسر لا يذكرهما أصلًا، فلا ادّعاء ولا حساب عنده.
  const bridge = fs.readFileSync(files[0], 'utf8');
  assert.ok(!/remaining:\s*0,/.test(bridge), 'لا باقٍ مخترع في الجسر');
  assert.ok(!/withdrew_from_safe/.test(bridge), 'ولا سحب خزنة مخترع في الجسر');
});

// ══════════════════════════════════════════════════════════════════
// t55 — كل مستند عربي، وكل صفحة في pages/ مقتطف لا مستند
// ══════════════════════════════════════════════════════════════════

test('t55 — كل مستند في الشجرة dir="rtl" وlang="ar"، وصفحات pages/ مقتطفات', () => {
  // FIXTURE  كل ملفات html في الشجرة
  // ADDS     (أ) المستندات (بجذر الشجرة) تحمل الخاصيتين
  //          (ب) صفحات pages/ مقتطفات تُحقن في #page-container، فلا <html>
  const docs = fs.readdirSync(RENDERER).filter((f) => f.endsWith('.html'));
  assert.ok(docs.length > 30, `مستندات الجذر: ${docs.length}`);

  for (const name of docs) {
    const src = fs.readFileSync(path.join(RENDERER, name), 'utf8');
    const htmlTag = /<html[^>]*>/i.exec(src);
    assert.ok(htmlTag, `${name}: لا وسم <html>`);
    assert.match(htmlTag[0], /\bdir="rtl"/, `${name}: بلا dir="rtl"`);
    assert.match(htmlTag[0], /\blang="ar"/, `${name}: بلا lang="ar"`);
  }

  // مقتطفات تُحقن في `#page-container`، إلا واحدًا: `partners.html` مستند
  // كامل (`<html dir lang>`) في شجرتهم، ومسار `partners` يحمّله `pageFile`
  // أي مقتطفًا — تعارض عندهم بين الملف والراوتر. نُثبّته بالاسم ولا نُصلحه
  // في ملفهم؛ من يفتح `partners` يرى مستندًا داخل مستند.
  const pages = fs.readdirSync(PAGES).filter((f) => f.endsWith('.html')).sort();
  const fullDocs = pages.filter((n) => /<html[\s>]/i.test(fs.readFileSync(path.join(PAGES, n), 'utf8')));
  assert.deepStrictEqual(fullDocs, ['partners.html'],
    `مستندات كاملة في pages/: ${fullDocs.join(', ')}`);

  // والحاوية في الشِل تعلن أنها مقتطفات
  const app = fs.readFileSync(path.join(RENDERER, 'app.html'), 'utf8');
  assert.match(app, /id="page-container"/, 'حاوية المحتوى');
  assert.match(app, /fragment-mode/, 'وضع المقتطف موجود في أنماطهم');
});

// ══════════════════════════════════════════════════════════════════
// t56 — الأرقام نفسها بعد استبدال الشجرة
// ══════════════════════════════════════════════════════════════════

function harness(fn) {
  const dir = tempDir('elos-shell-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const returns = new ReturnBackend({ db: app });
  const devices = new DeviceBackend({ db: app });

  const ipc = fakeIpc();
  registerIpc(ipc, { session: () => ({ userId: 1, username: 'owner', role: 'admin' }), backend: () => ({ app, slice, returns, devices }) });

  try {
    return fn({ ipc, app, dbPath, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t56 — البيع والمرتجع: نفس أرقام المرحلة 5 عبر نفس المعالجات', () => {
  // FIXTURE  صنف «كابل شحن Type-C» تكلفة 25 سعر 40 افتتاحي 10 + إدخال 5
  // ADDS     بيع 3 × 40 = 120  ⇒  الرف 15 ← 12 · الدرج 0.00 ← 120.00
  //          مرتجع 1          ⇒  RET-000001 · 40.00 · الرف 12 ← 13 · الدرج 120.00 ← 80.00
  harness(({ ipc }) => {
    const item = ipc.invoke(CHANNELS.createItem, {
      name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10,
    });
    assert.strictEqual(item.ok, true, JSON.stringify(item));

    const stock = ipc.invoke(CHANNELS.stockIn, { itemId: item.data.itemId, quantity: 5, unitCost: 25 });
    assert.strictEqual(stock.ok, true, JSON.stringify(stock));

    const sale = ipc.invoke(CHANNELS.sale, {
      accessoryId: item.data.itemId, quantity: 3, paymentMethod: 'cash',
    });
    assert.strictEqual(sale.ok, true, JSON.stringify(sale));
    assert.strictEqual(sale.data.invoiceNumber, 'ACC-000001');
    assert.strictEqual(sale.data.itemName, 'كابل شحن Type-C', 'اسم الصنف من الـbackend');
    assert.strictEqual(sale.data.unitPriceText, '40.00');
    assert.strictEqual(sale.data.totalText, '120.00');
    assert.strictEqual(sale.data.stockBefore, 15);
    assert.strictEqual(sale.data.stockAfter, 12);
    assert.strictEqual(sale.data.drawerBeforeText, '0.00');
    assert.strictEqual(sale.data.drawerAfterText, '120.00');

    const look = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000001' });
    assert.strictEqual(look.ok, true, JSON.stringify(look));
    assert.strictEqual(look.data.openQty, 3);
    assert.strictEqual(look.data.unitCapText, '40.00');
    assert.strictEqual(look.data.invoiceCapText, '120.00');
    assert.strictEqual(look.data.capNote, null, 'لا سبب: السقف = السعر');

    const ret = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: '',
      openQtySeen: look.data.openQty,
    });
    assert.strictEqual(ret.ok, true, JSON.stringify(ret));
    assert.strictEqual(ret.data.returnInvoiceNumber, 'RET-000001');
    assert.strictEqual(ret.data.refundText, '40.00');
    assert.strictEqual(ret.data.refundableAfterText, '80.00');
    assert.strictEqual(ret.data.stockBefore, 12);
    assert.strictEqual(ret.data.stockAfter, 13);
    assert.strictEqual(ret.data.drawerBeforeText, '120.00');
    assert.strictEqual(ret.data.drawerAfterText, '80.00');

    const state = ipc.invoke(CHANNELS.state, null);
    assert.strictEqual(state.data.items[0].stock, 13);
    assert.strictEqual(state.data.drawer.text, '80.00');

    const devices = ipc.invoke(CHANNELS.deviceList, null);
    assert.strictEqual(devices.ok, true, JSON.stringify(devices));
    assert.deepStrictEqual(devices.data.devices, [], 'لا أجهزة في هذا السيناريو');
  });
});

// ══════════════════════════════════════════════════════════════════
// t58 — الجدول الذي نخدمه هو جدول مرجعهم حرفًا بحرف
// ══════════════════════════════════════════════════════════════════

test('t58 — جدول المسارات المُستضاف مطابق للـfixture المولَّد من مرجعهم', () => {
  // FIXTURE  tests/fixtures/reference-routes.json — مولَّد بـtools/extract-routes.js
  // ADDS     (أ) 41 مسارًا بنفس المفاتيح والترتيب
  //          (ب) نفس العنوان والأيقونة والملف والصلاحيات، حقلًا بحقل
  const ref = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'reference-routes.json'), 'utf8'));
  assert.strictEqual(ref.count, 41, 'مرجعهم 41 مسارًا');

  const table = routeTable();
  const keys = Object.keys(table);
  assert.deepStrictEqual(keys, ref.routes.map((r) => r.key), 'نفس المفاتيح ونفس الترتيب');

  ref.routes.forEach((expected) => {
    const actual = table[expected.key];
    assert.ok(actual, `المسار «${expected.key}» غائب`);
    assert.strictEqual(actual.title, expected.title, `${expected.key}: العنوان`);
    assert.strictEqual(actual.icon, expected.icon, `${expected.key}: الأيقونة`);
    assert.strictEqual(actual.pageFile || null, expected.pageFile, `${expected.key}: pageFile`);
    assert.strictEqual(actual.iframe || null, expected.iframe, `${expected.key}: iframe`);
    assert.strictEqual(actual.preload === true, expected.preload, `${expected.key}: preload`);
    assert.strictEqual(actual.keepAlive === true, expected.keepAlive, `${expected.key}: keepAlive`);
    assert.deepStrictEqual(Array.from(actual.permissions || []), expected.permissions, `${expected.key}: permissions`);
  });
});

// ══════════════════════════════════════════════════════════════════
// t59 — baseline.ref كما هو، وعدد الاختبارات هو المعلَن
// ══════════════════════════════════════════════════════════════════

test('t59 — baseline.ref كما هو، وعدد الاختبارات هو المعلَن', () => {
  // FIXTURE  config/baseline.ref.json + ملفات tests/*.test.js
  // ADDS     (أ) بصمة الملف نفسها — لا يُعاد توليده صامتًا
  //          (ب) القاعدة المبنية تطابقه
  //          (ج) عدد تعريفي الاختبارات = 204 (179 + 5 + 7 + 6 + 7)
  const raw = fs.readFileSync(path.join(ROOT, 'config', 'baseline.ref.json'));
  assert.strictEqual(
    crypto.createHash('sha256').update(raw).digest('hex'),
    '3e5cd976b84bda798cdc21750a6210fbc486a36a9da0122ad06c5edfe67f4459', // smoke-baseline: regenerated via tools/sync-baseline.js --from-schema (ref 959 + auth overlay = 964 raw)
    'ملف خط الأساس تغيّر'
  );

  const dir = tempDir('elos-shell-base-');
  const app = new AppDatabase({ ...dbPaths(dir), schemaPath: path.join(ROOT, 'src', 'db', 'schema', 'elos-schema.sql') });
  try {
    app.open();
    const st = app.status(BASELINE);
    assert.strictEqual(st.sqlHash, BASELINE.sqlHash, 'بصمة المخطط');
    for (const row of st.rows) assert.strictEqual(row.ok, true, `العنصر ${row.key}: ${row.value} ≠ ${row.expected}`);
  } finally {
    app.close();
    cleanup(dir);
  }

  // العدد من المشغّل نفسه: كل ملف يطلبه run.js، لا كل ملف على القرص —
  // وإلا لَعُدّت أسراب لا تُشغَّل، وصار الرقم يطمئن بلا فحص.
  const runner = fs.readFileSync(path.join(__dirname, 'run.js'), 'utf8');
  const required = Array.from(runner.matchAll(/require\('\.\/([a-z0-9-]+\.test)'\)/g)).map((m) => m[1]);
  assert.ok(required.includes('shell.test'), 'مجموعة الشِل غير مشغَّلة');

  let count = 0;
  for (const f of required) {
    const src = fs.readFileSync(path.join(__dirname, `${f}.js`), 'utf8');
    count += (src.match(/^test\(/gm) || []).length;
  }
  // ٢٠٣ = ١٧٩ (نهاية المرحلة 15) + ٥ (بصمة الساعة: t180..t184) + ٧ (عميل الترخيص: t185..t191)
  //      + ٦ (مرساة الثقة: t192..t197) + ٧ (هوية الجهاز، التجربة، وصفحة الترخيص: t198..t204).
  // الرقم مُعلَن هنا عمدًا: كل مرحلة ترفعه بنفسها، ولا يُرفع صامتًا.
  // + ٦ (النسخة الاحتياطية: t205..t210) = 210.
  // + ١٩ (المرحلة LAN: P0 ستة · P1 ثلاثة عشر) = 229.
  // + ١٤ (خادم الشبكة المحلية: P2) = 243.
  // + ١١ (الاقتران والمصادقة والسجل: P3) = 254.
  // + ٩ (عميل الشبكة المحلية: P4) = 263.
  // + ٨ (سجل الطلبات: P5) = 271.
  // + ٢٠ (B1 رصيد العميل: ٧ · B5a توريد المخزون: ١٣) = 291.
  // + ١٢ (P1/إكسسوارات: CRUD عبر الموزِّع — 26245 · 26277 · 26591 · 26736 ·
  //        26802 · 26865 · 26931) = 303.
  // + ١١ (P1/فحص الأجهزة: check-imei · البلاك ليست · إعداد الباركود) = 314.
  // + ٨ (P1/قطع الصيانة: إضافة · استيراد · تعديل · حذف · تعديل كمية —
  //       39559 · 40300 · 40382 · 40440) = 322.
  // + ١٣ (P1/قطع الصيانة: التوريد السريع وحذفه · قائمة الحركات · الاستيراد
  //        الجماعي · توحيد الأسعار · الهالك · سجل المبيعات — 5515 · 6102 ·
  //        39646 · 39775 · 39843 · 39941 · 40204) = 335.
  // + ٦ (P1/قراءات المخزون: تغيير الأسعار · الأماكن · أعمدة الإكسسوار · QR —
  //      5019 · 23901 · 26138 · 32733) = 341.
  // + ٥ (P0/الإعدادات: مفتاح واحد · فئات المصروفات — 19133 · 19141 · 19152 ·
  //      24053) = 346.
  // + ٤ (P0/سيكل التسجيل: البوّابة · السيكل كاملًا · المدخلات الناقصة ·
  //      إشارتا الإكمال — 3695 · 4034 · users/setup-admin) = 350.
  // + ٩ (المزامنة — النصف المحلي: صندوق الصادر · التعليم بالـrev · الهالك ·
  //      التكرار الآمن · الملكية · الحلقة · اللمس · نطاقات المفاتيح) = 359.
  // + ٧ (الجهاز بمعرّف: القراءة الخام · 404/400 · كتابة الكود · حقل واحد ·
  //      بلا حقل · 404 · بلا جلسة — 5420 · 5430) = 366.
  // + ٨ (أصناف الأجهزة: المجمّع · الحالة الافتراضية · نطاق الفرع · FIFO ·
  //      الكود · المعرّفات · المسح · الحد الأدنى — 4917 · 4963 · 4966 ·
  //      4979 · 5001 · 5007) = 374.
  // + ٥ (سجل جداول المزامنة §4: كل جدول مصنَّف · trigger · ترتيب FK ·
  //      التنقية · الوثيقة المولَّدة) + ١٨ (المحرّك: الصندوق · rev · التكرار ·
  //      الملكية · الحلقة · اللمس · النطاقات · رفض غير المزامَن · الأسرار ·
  //      triggers الصندوق · التخصيص فوق ١٠٠ فرع · event_id) = 388.
  //
  // ملاحظة تنسيق: مسارَان يعملان في الشجرة نفسها (المحلي والأونلاين)، وكلٌّ
  // منهما يرفع هذا الرقم بنفسه. الرقم النهائي هو مجموع الاثنين — ومن يضيف
  // اختبارًا ولم يرفعه يرى هذه المجموعة حمراء باسمه.
  //
  // وسبب رفع الرقم هنا لا في مكان آخر: هذه المجموعة تحرس أن **كل** ملف
  // مُشغَّل ومعدود، فاختبار مكتوب وغير مُسجَّل في run.js كان يبدو أخضر
  // لأنه لم يُشغَّل قط. تسجيل الملف في المشغّل شرط لدخوله العدّ.
  // + ٢٥ (الجولة 07 / الدفعة 1: تعليم جهاز تالف ٦ — 5457 · مرتجع التوريد ١٣ —
  //      12080 · 12446 · إرجاع إكسسوار مباع ٦ — 27333) = 413.
  // + ٧ (الجولة 07 / الدفعة 2: توحيد أسعار الأجهزة — 11068) = 420.
  // + ١٣ (الجولة 07 / الدفعة 3: المخازن والتحويلات — 25299 · 25325 · 25431 ·
  //       25473 · 25527 · 25555 · 25819 · 26106 · 30337) = 433.
  // + ١٢ (الجولة 08 / الخطوة 1: الإعدادات كدفعة وتجهيزات الدولة — 23987 ·
  //       24053 · 4034 · 735 · 875 + renderer/js/country.js) = 445.
  // + ١٣ (الجولة 08 / الخطوة 2: الفروع — 14942 · 14978 · 15202 · 15957 ·
  //       15028 · 15046) = 458.
  // + ٩ (الجولة 08 / الخطوة 3: طلبات الأصناف بين الفروع — 16020 · 16061 ·
  //      16067 · 16074 · 16084 · 16097) = 467.
  // + ٧ (الجولة 08 / الخطوة 4: العملاء — 13047 · 13125 · 12978) = 474.
  // + ٤ (الجولة 08 / الخطوة 5: قراءات العميل — 13870 · 13774) = 478.
  // + ١٠ (الجولة 08 / الخطوة 6: الموردون — 14206 · 14247 · 14312 · 14359) = 488.
  // + ٣ (الجولة 08 / الخطوة 7: دفتر الولاء والسلف القائمة — 13354 · 18537) = 491.
  // + ١٣ (الجولة 08 / الخطوة 8: الشحنات بين الفروع ونطاق العرض — 15743 ·
  //       15775 · 15841 · 15790 · 16166 · 16181 · 16195 · 16118) = 504.
  // + ٥ (الجولة 08 / الخطوة 9: كشف حساب العميل — 13859 + db/client-statement.js) = 509.
  // + ٥ (الجولة 08 / الخطوة 10: قراءات الموردين والإكسسوارات — 14729 ·
  //       14761 · 26997 · 10197) = 514.
  // + ٨ (الجولة 08 / الخطوة 11: فحص سلامة دفتر النقد — 5133 +
  //       db/wallet-guard.js:281) = 522.
  // + ٩ (الجولة 08 / الخطوة 12: بحث النواقص وتشخيص المرتجعات — 29477 ·
  //       31830 + db/purchase-orders.js:64) = 531.
  // + ٧ (الجولة 08 / الخطوة 13: أرشفة جهاز مباع وإصلاح المرتجعات القديمة —
  //       10000 · 31751) = 538.
  // + ٨ (الجولة 08 / الخطوة 14: إضافة جهاز من شاشة المخزن — 10413 +
  //       db/battery-cycles.js + db/context.js:168 · 1623) = 546.
  // + ٨ (الجولة 08 / الخطوة 15: إضافة دفعة أجهزة — 10524 + db.js:776) = 554.
  // + ٧ (الجولة 08 / الخطوة 16: الموظفون — 21204-23120 + db/lateness.js) = 561.
  // + ٧ (الجولة 08 / الخطوة 17: الجرد — 41777-42700 + db/stocktake-live.js) = 568.
  // + ١١ (الجولة 08 / الخطوة 18: تحصيل العملاء ودفعهم والولاء والقيود اليدوية
  //       وسداد الموردين — 13185 · 13366 · 13455 · 13483 · 13717 · 13812 ·
  //       14449 + db/loyalty.js · db/repair-allocations.js) = 579.
  // + ٨ (الجولة 08 / الخطوة 19: المديونيات وتذكير الواتساب — 29237-29446 +
  //       db/debt-reminder.js + renderer/js/country.js:80-130) = 587.
  // + ١١ (الجولة 08 / الخطوة 20: الخزنة — الحركة والتحويل والتعديل والحذف
  //       والقوالب — 18559 · 18773 · 18834 · 18906 · 18979 · 19109-19128 +
  //       db/supplier-safe-reversal.js) = 598.
  // + ٢٢ (الجولة 08 / الخطوة 21: تقارير الخزنة والتقفيل الشهري وقفل الفترة
  //       (١١) + المحافظ والحسابات البنكية ودرج الكاش (١١) — 676 · 19283 ·
  //       19396 · 32456-32559 · 41253-41718 · 18461 · 31621 · 33438) = 620.
  // + ١٥ (الجولة 08 / الخطوة 22: الشركاء — الاستثمار والمسحوب الشهري والتوزيع
  //       والكشف — 16417-17600 + db/partner-draws.js) = 635.
  // + ٢ (الجولة 09 / الخطوة 1: قراءات الصيانة — الشفت واليوم والفواتير
  //       والقطع والعمولات والقفل — db.js:33664-37200 · 40474-41200) = 637.
  // + ١٥ (الجولة 09 / الخطوة 2: الأقساط — الخطط والعقود والتحصيل والتسوية
  //       المبكرة والطواقم — db.js:24106-25060) = 652.
  // + ٧ (الجولة 09 / الخطوة 3: المصروفات — العرض الموحّد والملخص والمتكرر
  //       — db.js:19057 · 19074 · 19086 · 19223 · 19247) = 659.
  // + ٤ (الجولة 09 / الخطوة 4أ: سجل المشتريات الموحّد وتفاصيله
  //       — db.js:6506 · 6653) = 663.
  // + ٦ (الجولة 09 / الخطوة 4ب: كتابات المشتريات — التوريد والتعديل والمرتجع
  //       والصور والطلبات وعدّاد الفواتير — db.js:11148-11873 · 23570 · 29494
  //       + db/purchase-edit.js · db/purchase-orders.js · db/purchase-attachments.js) = 669.
  // + ٩ (الجولة 10: التحويلات والمحافظ — 19 مسارًا) = 678.
  // + ٦ (الجولة 11: عمليات المبيعات — 6 مسارات) + ٢ (عمولات الفنيين والبائعين)
  // + ٢ (تقارير الهامش وتلخيص التوريدات) = 688.
  // + ١٦ (الجولة 12: المسارات المتنوعة — 23 مسارًا) = 704.
  // + ٩ (الجولة 13: سجل الصنف والفواتير — مساران) = 713
  // + ١٣ (الجولة 14: الفاتورة المعلّقة — العقد الكامل + حارس الخصم) = 726.
  // + ١٠ (الجولة 15: الشراء من البائع — held-purchases) = 736.
  // + ٧ (الجولة 16: تقفيل الشفت الكبير — shift-close) = 743.
  // + ٦ (الجولة 17: نقطة البيع — pos-checkout) = 749.
  // + ٥ (الجولة 18: بيع قطعة الغيار من POS — repair-part-sale مع البيع للمورد) = 754.
  // + ١ (الجولة 19: t-FONT — تحميل الخطوط من نفس الأصل بلا CORS) = 755.
  // + ٣ (t-QR: مكتبة QR مورّدة محليًا) + ١ (تنظيف المجلدات المؤقتة) = 759.
  // + ١٨ (انحدار التكافؤ: دفعات 5..19 + E2E مقابل 4.3.1) = 777.
  // + ٣٧ (طباعة صامتة printBridge) + ٨ (local-ips اقتران LAN) = 822 (windows-fix).
  // + ٨ (S5 واجهة المتجر المملوكة) = 830.
  // + ٥ (عميل الهب: نسخة مشفرة ومزامنة ونبض) = 835.
  // + ٣ (تطهير هوية) + ١ (أيقونة تيمو) = 839.
  // + ١٠ (استعادة كلمة المرور بكود بريدي عبر inseka.net) = 849.
  // + ٨ (ربط الموبايل /mobile-link/*) = 857.
  // + ٤ (مزامنة الفروع branch-sync/* عبر الهب) = 861.
  // + ١ (Audit-C: سلامة POS المالية q07) = 862.
  // + ٣٥ (Audit-456 + Audit-D78 حتى PR #65) = 897.
  // + ١٤ (Violent audit 1-3: POS/مرتجعات/خزنة/مخزون/عملاء/أقساط/ولاء) = 911.
  // + ٤ (Audit-D 9-11: تقارير/متجر/طباعة/مثبت) = 915.
  // + ١ (smoke-baseline: طبقة auth لا تكسر عقد المرجع) = 916.
  // + ٤ (ربط فرع بكود branches/join*) = 920.
  // + ٢ (سندات الحسابات account-vouchers) + ١٢ (أفعال التذكرة التسعة
  //      repair-ticket-actions) = 934.
  // + ٢٠ (تلف إكسسوار/تعديل جهاز/فواتير توريد إنشاء-تعديل-حذف/حذف توريد
  //      purchase-invoices-writes) = 954.
  // + ٦ (حارس واجهة مملوك: عيوب الجولة الشاملة) = 960.
  // + ١٦ (Section01 مصادقة: C1/C2/H3/H7/H4 + تحقق مدخلات) = 976.
  // + ٤ (Section01 إعادة تحقق: سباق جلسة/تقنيع/صلاحيات مخصّصة) = 980.
  // + ٤ (Section01 درج/إعدادات مخصّصة/IPC بلا جلسة/حجب جلسة الكونسول) = 991 (تصحيح عدّاد بعد دمج دفعات القسم).
  // + ١ (عدّ فعلي عند cb152e3 كان 992 لا 991) + ٢٠ (quality-whole-system) = 1012.
  // + ٩ (عيوب الجولة الحية الشاملة live-defects) = 1021.
  // + ٧ (exec-workflows: نسخ/استرجاع مرحلي + رحلة 25 workflow) = 1028.
  // + ٨ (exec-licence-updater: بوابة إقلاع/جهاز ٣ + محدّث موقّع ٥) = 1036.
  // + ٢٠ (D+E+G متجر محلي/طابعة-ماسح/واتساب exec-store-devices) = 1056.
  // + ١١ (exec-lan: مضيف+عميلان/جسر IPC ٧ + مصفوفة dynamic ٤) = 1067.
  // + ١٣ (بيانات تجريبية نوفمبر: باك إند ٦ + واجهة ٧) = 1080.
  // طبقات إعادة التصميم والقضبان أُرجعت بطلب المستخدم إلى ما قبل PR #79.
  // + ٨ (Track A) + ١٢ (مخزون/مشتريات) + ١٠ (pos-parity)
  // + ٢٥ (يتامى وُصلت: repairs-write ٩ + section01-drawer ٣ + sync-inbox ١٣)
  // + ١٧ (مطابقة صيانة/مالية parity-repairs-finance) = 1152.
  // + ٣ (worker-e: إرسال مزدوج/عكس معرّفات مكررة/حقن حارس في كل صفحة) = 1155.
  // + ٢ (worker-d: تجربة محوّلة لا توقف الدائم/عبث حالة التحديث)
  // + ٨ (mass-readiness: قبض/صرف/API/حملات/إلغاء بيعة) = 1165.
  // + ٨ (gates-02 C: دقة مالية/ترحيلات مرقّمة) + ٦ (backup-streaming)
  // + ٦ (hub-sync-ack) = 1185.
  // + ١٠ (release-cert A: تبنّي مؤشر snapshot عند الاسترجاع) = 1195.
  assert.strictEqual(count, 1195, `عدد الاختبارات تغيّر: ${count}`);
});
