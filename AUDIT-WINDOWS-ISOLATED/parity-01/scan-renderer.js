'use strict';
/**
 * ELOS-FULL-PARITY-01 — ماسح شجرة الريندرر.
 * قراءة فقط. يبني screens.json الحقيقي:
 *   لكل شاشة html: سكربتاتها، وكل مسار تناديه، وحالته في الجديد.
 *
 * كواشد المسار (نفس ما يوثّقه README لماسح t74):
 *   elos-db://<route>          ·  api('<route>')  ·  ${base}/<route>
 *   http://127.0.0.1:48572/<route>
 */

const fs = require('fs');
const path = require('path');

const APP = 'D:/temo/elos-app';
const R = path.join(APP, 'src', 'renderer');
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';

// ── المسجَّل في الجديد ────────────────────────────────────────
const registered = new Set();
for (const line of fs.readFileSync(path.join(APP, 'src', 'main', 'elos-db.js'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s{2}'([^']+)':\s*\{\s*$/);
  if (m) registered.add(m[1]);
}

const norm = (s) => String(s).split('?')[0].replace(/\/+$/, '').replace(/^\/+/, '');

function routesIn(text) {
  const found = new Set();
  const push = (r) => {
    const n = norm(r);
    if (!n) return;
    if (/\$\{|\+/.test(n)) return;          // تعبير لا مسار
    if (n.length > 60) return;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9\/_-]*$/.test(n)) return;
    found.add(n);
  };
  for (const m of text.matchAll(/elos-db:\/\/([^'"`\s)]+)/g)) push(m[1]);
  for (const m of text.matchAll(/\bapi\(\s*['"`]([^'"`$]+)['"`]/g)) push(m[1]);
  for (const m of text.matchAll(/127\.0\.0\.1:48572\/([^'"`\s)?]+)/g)) push(m[1]);
  for (const m of text.matchAll(/\$\{base\}\/([^'"`\s)?]+)/g)) push(m[1]);
  for (const m of text.matchAll(/\$\{ownerBase\(\)\}\/?([^'"`\s)?]+)/g)) push(m[1]);
  return found;
}

function walk(dir, acc) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'libs' || e.name === 'assets' || e.name === 'icons') continue;
      walk(p, acc);
    } else if (e.name.endsWith('.js')) {
      acc.push(p);
    }
  }
  return acc;
}

const jsFiles = walk(R, []);
const rel = (p) => path.relative(R, p).replace(/\\/g, '/');

// مسارات كل ملف js
const fileRoutes = new Map();
for (const p of jsFiles) {
  const text = fs.readFileSync(p, 'utf8');
  fileRoutes.set(rel(p), [...routesIn(text)]);
}

// ── الشاشات: html → سكربتاتها ────────────────────────────────
const htmlFiles = [];
for (const dir of [R, path.join(R, 'pages')]) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.html')) htmlFiles.push(dir === R ? f : `pages/${f}`);
  }
}

const screens = [];
for (const h of htmlFiles) {
  const p = path.join(R, h);
  const html = fs.readFileSync(p, 'utf8');
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)]
    .map((m) => norm(m[1]).replace(/^\.\//, ''))
    .filter((s) => s.endsWith('.js'));
  const own = new Set();
  for (const s of scripts) {
    const key = fileRoutes.has(s) ? s : [...fileRoutes.keys()].find((k) => k.endsWith('/' + s) || k === s);
    if (key) for (const r of fileRoutes.get(key)) own.add(r);
  }
  // نداءات داخل الـhtml نفسه
  for (const r of routesIn(html)) own.add(r);

  const title = (html.match(/<title>([^<]*)<\/title>/) || [, ''])[1].trim();
  const all = [...own].sort();
  const wired = all.filter((r) => registered.has(r));
  screens.push({
    file: h,
    title,
    scripts: scripts.length,
    routes: all.length,
    wired: wired.length,
    pct: all.length ? +((wired.length / all.length) * 100).toFixed(0) : null,
    wiredRoutes: wired,
    missingRoutes: all.filter((r) => !registered.has(r)),
  });
}

screens.sort((a, b) => b.routes - a.routes);

const withRoutes = screens.filter((s) => s.routes > 0);
const summary = {
  generatedAt: new Date().toISOString(),
  jsFilesScanned: jsFiles.length,
  htmlScreens: htmlFiles.length,
  screensWithRoutes: withRoutes.length,
  screensWithoutRoutes: screens.filter((s) => s.routes === 0).map((s) => s.file),
  distinctRoutesCalled: new Set(screens.flatMap((s) => s.wiredRoutes.concat(s.missingRoutes))).size,
  registeredInNew: registered.size,
  screensFullyWired: withRoutes.filter((s) => s.pct === 100).length,
  screensHalfOrMore: withRoutes.filter((s) => s.pct >= 50 && s.pct < 100).length,
  screensBelowHalf: withRoutes.filter((s) => s.pct < 50).length,
};

fs.writeFileSync(path.join(OUT, 'screens.json'), JSON.stringify({ summary, screens }, null, 2));

console.log('ملفات js:', jsFiles.length, '· شاشات html:', htmlFiles.length, '· منها بمسارات:', withRoutes.length);
console.log('مسارات متمايزة تناديها الشجرة:', summary.distinctRoutesCalled, '· مسجَّل في الجديد:', registered.size);
console.log('شاشات مكتملة التوصيل:', summary.screensFullyWired,
  '· نصف فأكثر:', summary.screensHalfOrMore,
  '· أقل من النصف:', summary.screensBelowHalf);
console.log('');
console.log('شاشة | عنوان | مسارات | موصول | نسبة');
console.log(withRoutes.slice(0, 20).map((s) => `  ${s.file.padEnd(26)} ${String(s.routes).padStart(3)} | ${String(s.wired).padStart(3)} | ${s.pct}%`).join('\n'));
