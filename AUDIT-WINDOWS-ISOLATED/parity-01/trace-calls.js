'use strict';
/**
 * ELOS-PARITY-02 — تتبّع نداءات الواجهة إلى المسارات (الإصدار ٢).
 *
 * قراءة فقط.
 *
 * ما أُصلح عن الإصدار ١ (أخطاء كشفها فحص المصدر يدويًا):
 *   · `GET create-backup` كان خطأً: الفعل في متغيّر `options` مُعرَّف **قبل**
 *     النداء. الإصدار ١ كان يبحث أمامه فقط. الآن يُحلّ المتغيّر.
 *   · `POST inventory-stats` كان خطأً: `method:'POST'` من نداء تالٍ داخل نافذة
 *     البحث. الآن يُقصّ البحث على وسيط الخيارات لهذا النداء وحده.
 *   · المسارات المبنية بـ`+` أو `${}` كانت تُعدّ ناقصة. الآن تُحسم بادئتها
 *     مقابل السجلّ، ويُعلَن ما لا بادئة له صراحةً.
 *   · دوال غلاف محلية (`function api(route){fetch('elos-db://'+route)}`) كانت
 *     تُخفي نداءاتها. الآن تُكتشف وتُتبَّع.
 */

const fs = require('fs');
const path = require('path');

const R = 'D:/temo/elos-app/src/renderer';
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';

// ── سجلّ المسارات ──────────────────────────────────────────────────
const dbSrc = fs.readFileSync('D:/temo/elos-app/src/main/elos-db.js', 'utf8');
const mod = require('D:/temo/elos-app/src/main/elos-db.js');

const registry = new Map();
for (const [route, spec] of Object.entries(mod.ROUTES)) {
  registry.set(route.toLowerCase(), new Set([spec && spec.method ? String(spec.method).toUpperCase() : 'GET']));
}
const methodBlock = dbSrc.match(/const ROUTES_METHOD = \{([\s\S]*?)\n\};/);
if (methodBlock) {
  for (const m of methodBlock[1].matchAll(/'([A-Z]+)\s+([^']+)':\s*\{/g)) {
    const route = m[2].toLowerCase();
    if (!registry.has(route)) registry.set(route, new Set());
    registry.get(route).add(m[1]);
  }
}
const dynamic = mod.DYNAMIC.map((d) => ({ re: d.re, method: String(d.method).toUpperCase() }));

const norm = (r) => String(r || '').replace(/^\/+|\/+$/g, '').split('?')[0].trim().toLowerCase();

function lookup(route, method) {
  const r = norm(route);
  const M = String(method || 'GET').toUpperCase();
  if (!r) return { ok: null, status: 'ROUTE_EXPRESSION', registered: '' };
  if (registry.has(r)) {
    const set = registry.get(r);
    return set.has(M)
      ? { ok: true, status: 'REGISTERED', registered: [...set].join(',') }
      : { ok: false, status: 'WRONG_HTTP_METHOD', registered: [...set].join(',') };
  }
  for (const d of dynamic) {
    if (d.re.test(`${r}/0`) || d.re.test(r)) {
      return d.method === M
        ? { ok: true, status: 'REGISTERED_DYNAMIC', registered: d.method }
        : { ok: false, status: 'WRONG_HTTP_METHOD', registered: d.method };
    }
  }
  return { ok: false, status: 'ROUTE_MISSING', registered: '' };
}

/**
 * مسار مبني ديناميكيًا (`users/${id}`): يُبنى منه مسار مسبار بوضع `0` مكان
 * كل تعبير، ثم يُحسم **بالسجلّ والأنماط معًا**. هذا أدقّ من مطابقة البادئة:
 * `users/${id}` → `users/0` يطابق نمط `^users/(\d+)$` المسجَّل، بينما
 * `users/${id}/activity` → `users/0/activity` لا يطابق شيئًا — وهو الحق.
 */
function lookupDynamic(prefix, method) {
  const probe = norm(prefix.replace(/\/$/, '/0')).replace(/\/$/, '');
  const M = String(method).toUpperCase();
  const hits = dynamic.filter((d) => d.re.test(probe));
  if (hits.length) {
    // النمط الواحد قد يُسجَّل بأفعال عدّة (`users/:id` → PUT وDELETE).
    // الحسم بالفعل المطلوب أولًا، لا بأول نمط يُطابق.
    if (hits.some((d) => d.method === M)) {
      return { ok: true, status: 'REGISTERED_DYNAMIC', registered: [...new Set(hits.map((d) => d.method))].join(',') };
    }
    return { ok: false, status: 'DYNAMIC_WRONG_METHOD', registered: [...new Set(hits.map((d) => d.method))].join(',') };
  }
  const p = norm(prefix);
  for (const key of registry.keys()) {
    if (key === p) {
      const set = registry.get(key);
      return set.has(M)
        ? { ok: true, status: 'REGISTERED', registered: `${[...set].join(',')}` }
        : { ok: false, status: 'WRONG_HTTP_METHOD', registered: `${[...set].join(',')}` };
    }
  }
  return { ok: false, status: 'DYNAMIC_PATH_MISSING', registered: '' };
}

// ── جرد الملفات ────────────────────────────────────────────────────
function walk(dir, base = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (['assets', 'icons', 'libs', 'node_modules'].includes(e.name)) continue;
      out.push(...walk(path.join(dir, e.name), rel));
    } else if (/\.(js|html)$/i.test(e.name)) out.push(rel);
  }
  return out;
}
const files = walk(R);
const htmlFiles = files.filter((f) => f.endsWith('.html'));

const screenOfScript = new Map();
for (const h of htmlFiles) {
  const html = fs.readFileSync(path.join(R, h), 'utf8');
  for (const m of html.matchAll(/<script[^>]*src="([^"]+)"/g)) {
    const src = m[1].replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0];
    if (/^https?:/.test(src)) continue;
    if (!screenOfScript.has(src)) screenOfScript.set(src, new Set());
    screenOfScript.get(src).add(h);
  }
}
const screensFor = (file) => (file.endsWith('.html') ? [file] : [...(screenOfScript.get(file) || ['(عام)'])]);

function enclosingFn(lines, idx) {
  for (let i = idx; i >= 0 && i > idx - 500; i -= 1) {
    const L = lines[i];
    let m = L.match(/^\s*(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/);
    if (m) return m[1];
    m = L.match(/^\s*(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:function\s*)?\(?[^)]*\)?\s*=>/);
    if (m) return m[1];
    m = L.match(/^\s{2,}([A-Za-z0-9_$]+)\s*\([^)]*\)\s*\{\s*$/);
    if (m && !/^(if|for|while|switch|catch)$/.test(m[1])) return m[1];
  }
  return '(نطاق أعلى)';
}

/** يجد قوس الإغلاق المقابل لـ`open` مع مراعاة النصوص. */
function matchParen(text, open) {
  let depth = 0;
  let q = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** الفعل من وسيط الخيارات، مع حلّ متغيّر مُعرَّف قبله. */
function methodOf(text, fetchIdx, argsEnd) {
  const args = text.slice(fetchIdx, argsEnd + 1);
  const afterUrl = args.replace(/^fetch\s*\(\s*(['"`])[\s\S]*?\1/, '');
  let mm = afterUrl.match(/method\s*:\s*['"`]([A-Za-z]+)['"`]/);
  if (mm) return mm[1].toUpperCase();

  const ident = afterUrl.match(/^,\s*([A-Za-z0-9_$]+)\s*\)?\s*$/);
  if (ident) {
    const before = text.slice(Math.max(0, fetchIdx - 900), fetchIdx);
    const re = new RegExp(`(?:const|let|var)\\s+${ident[1]}\\s*=\\s*\\{[\\s\\S]{0,400}?\\}`, 'g');
    let last = null;
    for (const d of before.matchAll(re)) last = d[0];
    if (last) {
      mm = last.match(/method\s*:\s*['"`]([A-Za-z]+)['"`]/);
      if (mm) return mm[1].toUpperCase();
    }
    return 'GET';
  }
  return 'GET';
}

const calls = [];

for (const file of files) {
  const abs = path.join(R, file);
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.split(/\r?\n/);
  const screens = screensFor(file);
  const lineOf = (i) => text.slice(0, i).split('\n').length - 1;

  const push = (i, route, method, form, probe) => {
    const fn = enclosingFn(lines, lineOf(i));
    // استثناء الغلاف المركزي نفسه: `api.js:290/315/342/369` هي **تعريف**
    // `api.get/post/put/delete`، لا نداءات. عدّها كان يضخّم «الناقص» بأربعة.
    if (file === 'api.js' && /^\$\{[a-z]+\}$/i.test(route)) return; // تعريف الغلاف لا نداءه
    const v = probe === undefined ? lookup(route, method) : lookupDynamic(probe, method);
    calls.push({
      file, line: lineOf(i), fn,
      route: route || (probe !== undefined ? `${probe}…` : ''),
      method, form, status: v.status, ok: v.ok, registered: v.registered, screens,
    });
  };

  // (أ) api.get/post/put/delete('route' …)
  for (const m of text.matchAll(/\bapi\s*\.\s*(get|post|put|delete|patch)\s*\(\s*(['"`])([^'"`]*)\2/g)) {
    const lit = m[3];
    const isDyn = /\$\{/.test(lit);
    push(m.index, lit, m[1].toUpperCase(), `api.${m[1]}`,
      isDyn ? lit.replace(/\$\{[^}]*\}/g, '0') : undefined);
  }

  // (ب) fetch('elos-db://…' …)
  for (const m of text.matchAll(/fetch\s*\(\s*(['"`])elos-db:\/\/([^'"`]*)\1/g)) {
    const open = text.indexOf('(', m.index);
    const close = matchParen(text, open);
    const method = close > 0 ? methodOf(text, m.index, close) : 'GET';
    const lit = m[2];
    const concat = /['"`]\s*\+/.test(text.slice(m.index, m.index + m[0].length + 12));
    const isDyn = /\$\{/.test(lit) || concat;
    // مسار المسبار: كل تعبير يصير `0`، ويبقى ما بعده من مقاطع (`/activity`).
    const probe = isDyn ? `${lit.replace(/\$\{[^}]*\}/g, '0')}${concat ? '0' : ''}` : undefined;
    push(m.index, lit, method, 'fetch', probe);
  }

  // (ج) خارجي
  for (const m of text.matchAll(/fetch\s*\(\s*['"`](https?:\/\/[^'"`]+)['"`]/g)) {
    calls.push({
      file, line: lineOf(m.index), fn: enclosingFn(lines, lineOf(m.index)),
      route: m[1], method: 'GET', form: 'fetch-external',
      status: 'EXTERNAL_URL', ok: false, registered: '', screens,
    });
  }
}

// ── (د) أغلفة محلية: function api(route){ fetch('elos-db://'+route) } ──
const wrappers = new Map(); // file -> [{name, param}]
for (const file of files) {
  let text = fs.readFileSync(path.join(R, file), 'utf8');
  if (file.endsWith('.html')) {
    // سكربت مضمَّن: `warehouses.html:746` تعرّف `dbFetch(endpoint)` داخلها.
    // تجاهل الـHTML كان يخفي ٢٥ نداءً كاملًا.
    text = [...text.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
    if (!text.trim()) continue;
  }
  for (const m of text.matchAll(/function\s+([A-Za-z0-9_$]+)\s*\(\s*([A-Za-z0-9_$]+)\s*(?:,[^)]*)?\)\s*\{([\s\S]{0,600}?)\n\s*\}/g)) {
    const body = m[3];
    if (/elos-db:\/\/\s*['"`]\s*\+|elos-db:\/\/\$\{/.test(body)) {
      if (!wrappers.has(file)) wrappers.set(file, []);
      wrappers.get(file).push({ name: m[1], param: m[2], idx: m.index });
    }
  }
}
let wrapperCalls = 0;
for (const [file, list] of wrappers) {
  const text = fs.readFileSync(path.join(R, file), 'utf8');
  const lines = text.split(/\r?\n/);
  const screens = screensFor(file);
  for (const w of list) {
    const re = new RegExp(`\\b${w.name}\\s*\\(\\s*(['"])([^'"]*)\\1`, 'g');
    for (const m of text.matchAll(re)) {
      if (m.index < w.idx) continue; // تعريف الغلاف نفسه ليس نداءً
      const lineNo = text.slice(0, m.index).split('\n').length - 1;
      const fn = enclosingFn(lines, lineNo);
      if (fn === w.name) continue;
      if (fn === 'api' && file === 'js/branch-search.js') continue;
      const v = lookup(m[2], 'GET');
      calls.push({
        file, line: lineNo, fn, route: m[2], method: 'GET', form: `غلاف ${w.name}()`,
        status: v.status, ok: v.ok, registered: v.registered, screens,
      });
      wrapperCalls += 1;
    }
  }
}

// ── التجميع ───────────────────────────────────────────────────────
const byRoute = new Map();
for (const c of calls) {
  const key = `${c.method} ${c.route}`;
  if (!byRoute.has(key)) byRoute.set(key, { route: c.route, method: c.method, status: c.status, ok: c.ok, registered: c.registered, sites: [] });
  byRoute.get(key).sites.push({ file: c.file, line: c.line, fn: c.fn, form: c.form, screens: c.screens });
}
const vals = [...byRoute.values()];
const count = (s) => vals.filter((v) => v.status === s).length;

const summary = {
  callSites: calls.length,
  distinct: vals.length,
  REGISTERED: count('REGISTERED'),
  REGISTERED_DYNAMIC: count('REGISTERED_DYNAMIC'),
  REGISTERED_PREFIX: count('REGISTERED_PREFIX'),
  WRONG_HTTP_METHOD: count('WRONG_HTTP_METHOD'),
  DYNAMIC_WRONG_METHOD: count('DYNAMIC_WRONG_METHOD'),
  ROUTE_MISSING: count('ROUTE_MISSING'),
  DYNAMIC_PATH_MISSING: count('DYNAMIC_PATH_MISSING'),
  ROUTE_EXPRESSION: count('ROUTE_EXPRESSION'),
  EXTERNAL_URL: count('EXTERNAL_URL'),
  wrapperCalls,
  wrappers: [...wrappers.entries()].map(([f, l]) => `${f}: ${l.map((x) => x.name + '()').join(', ')}`),
};

fs.writeFileSync(path.join(OUT, 'calls.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  registrySize: registry.size,
  summary,
  routes: vals.sort((a, b) => b.sites.length - a.sites.length),
  calls,
}, null, 2));

console.log('نقاط النداء:', summary.callSites, '| مسارات متمايزة:', summary.distinct, '| نداءات عبر أغلفة:', wrapperCalls);
console.log(JSON.stringify(summary, null, 1));
console.log('\n— ناقصة تمامًا —');
for (const r of vals.filter((x) => x.status === 'ROUTE_MISSING').sort((a, b) => b.sites.length - a.sites.length).slice(0, 30)) {
  console.log(`  ${String(r.sites.length).padStart(2)}× ${r.method.padEnd(6)} ${r.route.padEnd(34)} ← ${r.sites[0].file}:${r.sites[0].line + 1}  [${r.sites[0].fn}]`);
}
console.log('\n— فعل خاطئ / بادئة خاطئة —');
for (const r of vals.filter((x) => x.status.startsWith('WRONG') || x.status.startsWith('PREFIX_WRONG'))) {
  console.log(`  ${r.method.padEnd(6)} ${r.route.padEnd(34)} المسجَّل: ${r.registered}  ← ${r.sites[0].file}:${r.sites[0].line + 1}`);
}
