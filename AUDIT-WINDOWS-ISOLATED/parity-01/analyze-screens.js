'use strict';
/**
 * ELOS-FULL-PARITY-01 — محلّل الشاشات.
 * قراءة فقط. يبني:
 *   screens.json  — لكل شاشة: مساراتها، وكم منها منفّذ في الجديد
 *   summary       — إجماليات للاستخدام في التقرير
 *
 * المصادر:
 *   docs/route-reconciliation.md  (مُولَّد: أي ملف ينادي أي مسار)
 *   routes.json                   (مخرَج extract-routes.js)
 *   src/renderer/*.html + pages/*.html
 */

const fs = require('fs');
const path = require('path');

const APP = 'D:/temo/elos-app';
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';
const RECON = path.join(APP, 'docs', 'route-reconciliation.md');

const routes = JSON.parse(fs.readFileSync(path.join(OUT, 'routes.json'), 'utf8'));
const implemented = new Set([
  ...routes.missing.map(() => null).filter(Boolean),
]);
// مجموعة المنفّذة = كل مسار في الجديد
const newRoutes = JSON.parse(fs.readFileSync(path.join(OUT, 'routes.json'), 'utf8'));
const newRegistered = new Set(
  fs.readFileSync(path.join(APP, 'src', 'main', 'elos-db.js'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.match(/^\s{2}'([^']+)':\s*\{\s*$/))
    .filter(Boolean)
    .map((m) => m[1]),
);

// ── ١. تحليل جدول reconciliation ──────────────────────────────
const md = fs.readFileSync(RECON, 'utf8');
const byFile = new Map();
let parsed = 0;
for (const line of md.split(/\r?\n/)) {
  const m = line.match(/^\| `([^`]+)` \| ([^|]+?) \| ([^|]+?) \|$/);
  if (!m) continue;
  const [, route, file, reason] = m;
  const f = file.trim();
  if (!f || f === '—') continue;
  parsed += 1;
  if (!byFile.has(f)) byFile.set(f, []);
  byFile.get(f).push({ route, reason: reason.trim() });
}

// ── ٢. ملفات الشاشات على القرص ────────────────────────────────
const R = path.join(APP, 'src', 'renderer');
const htmls = [];
for (const dir of [R, path.join(R, 'pages')]) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.html')) htmls.push(dir === R ? f : `pages/${f}`);
  }
}

// ── ٣. دمج: لكل شاشة، مساراتها وحالتها ────────────────────────
const screens = [];
for (const [file, list] of byFile) {
  const unique = [...new Map(list.map((x) => [x.route, x])).values()];
  const done = unique.filter((x) => newRegistered.has(x.route) && x.reason !== 'not yet implemented');
  const blocked = unique.filter((x) => /blocked on an external service/.test(x.reason));
  const todo = unique.filter((x) => x.reason === 'not yet implemented');
  const notRoute = unique.filter((x) => /not a route/.test(x.reason));
  screens.push({
    file,
    isScreen: htmls.includes(file),
    total: unique.length,
    wired: done.length,
    blocked: blocked.length,
    todo: todo.length,
    notRoute: notRoute.length,
    pct: unique.length ? +((done.length / unique.length) * 100).toFixed(0) : 0,
    routes: unique.map((x) => ({ route: x.route, status: x.reason })),
  });
}

screens.sort((a, b) => b.total - a.total);

const summary = {
  generatedAt: new Date().toISOString(),
  parsedRouteRows: parsed,
  distinctCallingFiles: byFile.size,
  htmlScreensOnDisk: htmls.length,
  htmlScreensWithCalls: screens.filter((s) => s.isScreen && s.total > 0).length,
  htmlScreensWithoutCalls: htmls.filter((h) => !byFile.has(h)),
  totalRoutesCalledByTree: screens.reduce((a, s) => a + s.total, 0),
  routesWired: screens.reduce((a, s) => a + s.wired, 0),
  routesTodo: screens.reduce((a, s) => a + s.todo, 0),
  routesBlocked: screens.reduce((a, s) => a + s.blocked, 0),
};

fs.writeFileSync(path.join(OUT, 'screens.json'), JSON.stringify({ summary, screens }, null, 2));

console.log('صفوف مقروءة:', parsed, '· ملفات تنادي:', byFile.size, '· شاشات html على القرص:', htmls.length);
console.log('إجمالي نداءات الشجرة:', summary.totalRoutesCalledByTree,
  '· منفّذ:', summary.routesWired,
  '· لم يُنفَّذ:', summary.routesTodo,
  '· محجوب:', summary.routesBlocked);
console.log('');
console.log('أعلى 12 شاشة بعدد المسارات (ملف | إجمالي | منفّذ | نسبة):');
console.log(screens.slice(0, 12).map((s) => `  ${s.file.padEnd(28)} ${String(s.total).padStart(3)} | ${String(s.wired).padStart(3)} | ${s.pct}%`).join('\n'));
console.log('');
console.log('شاشات بلا أي نداء مسار:', summary.htmlScreensWithoutCalls.join(', ') || '—');
