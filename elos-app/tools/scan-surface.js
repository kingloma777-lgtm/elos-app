'use strict';

/**
 * ماسح السطح — كل نداء يوجّهه ريندررهم إلى الـpreload.
 *
 * ليس كل `window.X.Y(` نداءً إلى preload: `window.router.navigate(` و
 * `window.toast.show(` و`window.lucide.createIcons(` وحداتٌ داخل الريندرر
 * نفسه. السطح هو ما يُعرَّض من الـpreload فقط، والقائمة أدناه مأخوذة من
 * `preload.js` مرجعهم (`contextBridge.exposeInMainWorld`) لا من التخمين.
 *
 * المشكلة الحقيقية ليست الاسم بل المُستقبِل: نصف نداءاتهم تمرّ عبر اسم
 * مستعار (`_pb`, `_bPb`, `pb`) أُسنِد من `window.printBridge` أو من
 * `window.parent.printBridge`. لذلك الماسح يحلّ الأسماء المستعارة داخل
 * الملف الواحد قبل أن يعدّ، ويطبع كل موقع على حدة حتى يُراجَع بالعين.
 *
 *   node tools/scan-surface.js           جدول على الشاشة
 *   node tools/scan-surface.js --json    JSON للآلة
 */

const fs = require('fs');
const path = require('path');

const TREE = path.join(__dirname, '..', 'src', 'renderer');

/** ما يُعرّضه preload.js — سطر exposeInMainWorld لكل واحد. */
const OBJECT_GLOBALS = ['api', 'authBridge', 'elosWA', 'walletSmsBridge', 'elosHeld', 'printBridge'];
const VALUE_GLOBALS = ['ELOS_LOCAL_TOKEN', 'ELOS_APP_VERSION', 'ELOS_PLATFORM'];

/**
 * `api` مُعرَّض في preload ثم يطمسه الريندرر: `api.js:285` يكتب
 * `window.api = {…}` (عميل HTTP خاص بهم). أي نداء `api.x(` في الشجرة يذهب
 * إلى كائنهم لا إلى الجسر — فلا يُحتسب في السطح. مُبقًى في القائمة أعلاه
 * ليكشفه الماسح ويُظهره مطموسًا بدل أن يختفي بلا تفسير.
 */
const SHADOWED = { api: 'renderer/api.js:285 — window.api = {…} (عميلهم، لا الجسر)' };

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (/\.(js|html)$/.test(e.name)) out.push(full);
  }
  return out;
}

const rel = (p) => path.relative(path.join(__dirname, '..'), p).split(path.sep).join('/');

function scan() {
  // أي `RECEIVER.method(` — ثم نُبقي فقط ما كان مستقبِله جسرًا أو اسمًا مستعارًا له.
  const callRe = /([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;

  const sites = [];
  const shadowedHits = [];

  for (const file of walk(TREE)) {
    const src = fs.readFileSync(file, 'utf8');
    // مواقع بدايات الأسطر مرة واحدة + بحث ثنائي: العدّ التراكمي لكل مطابقة
    // كان تربيعيًا على pos.js (1.1MB) فأوقف الأداة.
    const starts = [0];
    for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) starts.push(i + 1);
    const lineOf = (idx) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= idx) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    };

    // ── الأسماء المستعارة في هذا الملف ──
    // `IDENT = window.<g>` · `IDENT = window.parent.<g>` · `IDENT = getPrintBridge()`
    const alias = new Map();
    for (const g of OBJECT_GLOBALS) {
      const re = new RegExp(
        // `[\w$]{0,60}` لا `*`: على pos.js (1.1MB) كان `*` يجرّب كل بادئة عند
        // كل موضع ثم يفشل على `=` — تربيعٌ أوقف الأداة.
        String.raw`([A-Za-z_$][\w$]{0,60})\s*=\s*(?:window\.)?(?:parent\.|top\.)?(?:window\.)?${g}\b`,
        'g'
      );
      let m;
      while ((m = re.exec(src))) alias.set(m[1], g);
    }
    // `const pb = getPrintBridge();` ثم `pb.getPrinters(` — المصنع يُرجع window.printBridge
    for (const m of src.matchAll(/([A-Za-z_$][\w$]*)\s*=\s*getPrintBridge\s*\(/g)) {
      alias.set(m[1], 'printBridge');
    }

    callRe.lastIndex = 0;
    let m;
    while ((m = callRe.exec(src))) {
      const receiver = m[1];
      const method = m[2];
      const before = src.slice(Math.max(0, m.index - 14), m.index);
      const qualified = /window\.\s*$/.test(before) || /\.(parent|top)\.\s*$/.test(before);

      // المستقبِل: اسم الجسر صراحةً، أو `window.<g>`, أو اسم مستعار محلول
      let global = null;
      if (OBJECT_GLOBALS.includes(receiver)) global = receiver;
      else if (alias.has(receiver)) global = alias.get(receiver);

      if (!global) continue; // كائن آخر بنفس الاسم — ليس جسرًا
      if (qualified && !OBJECT_GLOBALS.includes(receiver)) continue;

      const site = { global, method, file: rel(file), line: lineOf(m.index), receiver, via: receiver === global ? 'bare' : 'alias' };

      if (SHADOWED[global]) {
        shadowedHits.push(site);
        continue;
      }
      sites.push(site);
    }
  }

  const byKey = new Map();
  for (const s of sites) {
    const k = `${s.global}.${s.method}`;
    if (!byKey.has(k)) byKey.set(k, { global: s.global, method: s.method, sites: [] });
    byKey.get(k).sites.push(s);
  }

  const rows = Array.from(byKey.values())
    .map((r) => ({
      global: r.global,
      method: r.method,
      calls: r.sites.length,
      first: r.sites[0],
      files: Array.from(new Set(r.sites.map((s) => s.file))).sort(),
    }))
    .sort((a, b) => b.calls - a.calls || a.global.localeCompare(b.global) || a.method.localeCompare(b.method));

  return {
    rows,
    shadowed: shadowedHits,
    files: walk(TREE).length,
    valueGlobals: VALUE_GLOBALS,
  };
}

function main() {
  const s = scan();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(s, null, 2));
    return;
  }

  console.log('── سطح الـpreload كما يناديه ريندررهم ──');
  console.log(`  ملفات ممسوحة: ${s.files}`);
  console.log('');
  for (const r of s.rows) {
    console.log(`  ${`${r.global}.${r.method}`.padEnd(34)} ${String(r.calls).padStart(3)}  ${r.first.file}:${r.first.line}`);
    for (const f of r.files) console.log(`      · ${f}`);
  }
  console.log('');
  const methods = s.rows.length;
  const calls = s.rows.reduce((n, r) => n + r.calls, 0);
  const files = new Set(s.rows.flatMap((r) => r.files));
  console.log(`  دوال مختلفة: ${methods} · نداءات: ${calls} · ملفات: ${files.size}`);
  if (s.shadowed.length) {
    console.log(`  مطموس (لا يُحتسب): ${s.shadowed.length} نداء على ${[...new Set(s.shadowed.map((x) => x.global))].join(',')}`);
  }
}

if (require.main === module) main();

module.exports = { scan, OBJECT_GLOBALS, VALUE_GLOBALS, TREE };
