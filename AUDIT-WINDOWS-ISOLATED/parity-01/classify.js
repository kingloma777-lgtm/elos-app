'use strict';
/**
 * ELOS-PARITY-02 — الحسم النهائي: دمج النداءات مع الأصل ومع السجلّ الجديد.
 *
 * قراءة فقط.
 *
 * المدخلات:
 *   calls.json            — نداءات الواجهة (مسار + فعل + ملف + سطر + دالة)
 *   original-routes.json  — مسارات الأصل وجداولها
 *   elements-trace.json   — الأزرار وسلاسلها
 * المخرجات:
 *   route-status.json     — سطر لكل (مسار، فعل) بحالته النهائية ودليله
 *   B2-ELEMENT-STATUS.csv — سطر لكل عنصر
 */

const fs = require('fs');
const path = require('path');

const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';
const calls = JSON.parse(fs.readFileSync(path.join(OUT, 'calls.json'), 'utf8'));
const orig = JSON.parse(fs.readFileSync(path.join(OUT, 'original-routes.json'), 'utf8'));
const elems = JSON.parse(fs.readFileSync(path.join(OUT, 'elements-trace.json'), 'utf8'));

// ── ١. جداول الجديد (main + backend) ───────────────────────────────
const APP = 'D:/temo/elos-app/src';
const Q = '["`\\[]?([A-Za-z_][\\w]*)["`\\]]?';
const newWrites = new Set();
for (const dir of ['main', 'backend']) {
  for (const f of fs.readdirSync(path.join(APP, dir))) {
    if (!f.endsWith('.js')) continue;
    const t = fs.readFileSync(path.join(APP, dir, f), 'utf8');
    for (const m of t.matchAll(new RegExp(`\\bINSERT\\s+(?:OR\\s+\\w+\\s+)?INTO\\s+${Q}`, 'gi'))) newWrites.add(m[1].toLowerCase());
    for (const m of t.matchAll(new RegExp(`\\bUPDATE\\s+${Q}\\s+SET\\b`, 'gi'))) newWrites.add(m[1].toLowerCase());
    for (const m of t.matchAll(new RegExp(`\\bDELETE\\s+FROM\\s+${Q}`, 'gi'))) newWrites.add(m[1].toLowerCase());
  }
}

// ── ٢. حالات معالجات الجديد (كعب روتين/محجوب) ─────────────────────
const mod = require('D:/temo/elos-app/src/main/elos-db.js');
const stubInfo = new Map();
for (const [route, spec] of Object.entries(mod.ROUTES)) {
  let srcText = '';
  try { srcText = String(spec.run); } catch (_e) { srcText = ''; }
  const isBlocked = !!spec.blocked;
  const constEmpty = /json\(\s*\[\s*\]\s*\)/.test(srcText) && srcText.length < 400;
  stubInfo.set(route.toLowerCase(), { blocked: isBlocked, constEmpty, len: srcText.length });
}

// ── ٣. فهرس الأصل ─────────────────────────────────────────────────
const origExact = new Map();
const origPrefix = [];
const origRegex = [];
for (const r of orig.routes) {
  if (r.kind === 'exact') origExact.set(r.route.toLowerCase(), r);
  else if (r.kind === 'regex') origRegex.push(r);
  else origPrefix.push(r);
}
function findOriginal(route, method) {
  // مسار الواجهة قد يكون قالبًا (`payment-wallets/${walletId}`) أو مقصوصًا
  // بمسافة (`installment-plans/` + متغيّر). يُحوَّل إلى مسار مسبار قبل
  // مطابقته بأنماط الأصل، وإلا صُنِّف NOT_APPLICABLE زورًا.
  let r = String(route || '').toLowerCase().split('?')[0].replace(/\$\{[^}]*\}/g, '0');
  if (r.endsWith('/')) r += '0';
  r = r.replace(/\/+$/, '');
  const M = String(method || 'GET').toUpperCase();
  const pick = (entry, match) => {
    // الجداول تُنسب إلى **الفعل المطلوب** لا إلى اتحاد أفعال المسار:
    // `GET warehouses` لا يكتب شيئًا، و`POST warehouses` يكتب. الخلط بينهما
    // كان يجعل كل قراءة تبدو «كتابة مفقودة».
    const h = (entry.handlers || []).find((x) => x.methods.includes(M));
    return {
      ...entry,
      match,
      methodMatched: !!h,
      line: h ? h.line : entry.firstLine,
      writes: h ? h.writes : [],
      tables: h ? h.tables : entry.tables,
      originalMethods: entry.methods,
    };
  };
  if (origExact.has(r)) return pick(origExact.get(r), 'exact');
  // أنماط `route.match(/^…$/)` — تُختبر كتعبير نمطي حقيقي
  for (const g of origRegex) {
    try { if (new RegExp(g.pattern).test(r)) return pick(g, 'regex'); } catch (_e) { /* نمط غير صالح */ }
  }
  const cands = origPrefix.filter((p) => r.startsWith(p.route.toLowerCase()));
  if (cands.length) {
    const best = cands.sort((a, b) => b.route.length - a.route.length)[0];
    return pick(best, 'prefix');
  }
  return null;
}

// ── ٤. تصنيف كل (مسار، فعل) ───────────────────────────────────────
const rows = calls.routes.map((r) => {
  const o = findOriginal(r.route, r.method);
  const st = r.status;
  let status;
  let why = '';
  let evidence = 'CODE_CONFIRMED';

  if (st === 'EXTERNAL_URL') {
    status = 'NOT_APPLICABLE';
    why = 'نداء خارجي (شبكة) — محجوب بالعزل، لا يخصّ التكافؤ المحلي';
    evidence = 'CODE_CONFIRMED';
  } else if (st === 'ROUTE_MISSING' || st === 'DYNAMIC_PATH_MISSING') {
    status = 'ROUTE_MISSING';
    why = o ? `الأصل يخدمه (db.js:${o.firstLine}) — الجديد لا يسجّله` : 'غير موجود في الأصل أيضًا';
    if (!o) status = 'NOT_APPLICABLE';
    else if (!o.methodMatched) { status = 'WRONG_HTTP_METHOD'; why = `الأصل يخدم ${o.originalMethods.join('/')} فقط (db.js:${o.line})`; }
  } else if (st === 'WRONG_HTTP_METHOD' || st === 'DYNAMIC_WRONG_METHOD') {
    status = 'WRONG_HTTP_METHOD';
    why = `الواجهة تنادي ${r.method}، المسجَّل ${r.registered}`;
  } else {
    // مسجَّل بالفعل الصحيح — هل يكتب ما يكتبه الأصل؟
    const ow = (o && o.writes) || [];
    const covered = ow.filter((t) => newWrites.has(t.toLowerCase()));
    const si = stubInfo.get(String(r.route).toLowerCase());
    if (si && (si.blocked || si.constEmpty)) {
      status = 'BACKEND_OPERATION_MISSING';
      why = si.blocked ? 'المعالج محجوب (blocked) يعيد 503' : 'المعالج يعيد قيمة ثابتة فارغة';
    } else if (ow.length && !covered.length) {
      status = 'DATABASE_WRITE_MISSING';
      why = `الأصل يكتب ${ow.join(', ')} — لا كتابة لهذا الجدول في الجديد`;
    } else if (ow.length && covered.length < ow.length) {
      status = 'PARTIAL';
      why = `يُكتب ${covered.join(', ')} من ${ow.join(', ')}`;
      evidence = 'INFERRED';
    } else {
      status = 'PRESENT_AND_WORKING';
      why = ow.length ? `الجداول ${covered.join(', ')} تُكتب` : 'قراءة فقط في الأصل أيضًا';
      evidence = ow.length ? 'INFERRED' : 'CODE_CONFIRMED';
    }
  }

  return {
    route: r.route,
    method: r.method,
    callSites: r.sites.length,
    files: [...new Set(r.sites.map((s) => s.file))].slice(0, 5),
    firstSite: `${r.sites[0].file}:${r.sites[0].line + 1}`,
    fn: r.sites[0].fn,
    screens: [...new Set(r.sites.flatMap((s) => s.screens))].slice(0, 4),
    newRegistered: r.registered || '—',
    original: o ? { route: o.route, line: o.line, methods: o.originalMethods, writes: o.writes, match: o.match } : null,
    status,
    why,
    evidence,
  };
});

// ── ٥. ربط العناصر بحالة أعمق مسار في سلسلتها ────────────────────
const routeStatusOf = new Map();
for (const r of rows) routeStatusOf.set(`${r.method} ${r.route}`.toLowerCase(), r.status);
// خرائط مساعدة للمسارات الديناميكية
function statusForCall(callStr) {
  const s = String(callStr).toLowerCase();
  if (routeStatusOf.has(s)) return routeStatusOf.get(s);
  const [m, ...rest] = s.split(' ');
  const route = rest.join(' ');
  for (const [k, v] of routeStatusOf) {
    const [km, ...kr] = k.split(' ');
    if (km !== m) continue;
    const krRoute = kr.join(' ');
    if (krRoute.includes('${') || krRoute.includes('0')) {
      const base = krRoute.split('/')[0];
      if (route.split('/')[0] === base) return v;
    }
  }
  return null;
}

const SEVERITY = ['ROUTE_MISSING', 'WRONG_HTTP_METHOD', 'BACKEND_OPERATION_MISSING', 'DATABASE_WRITE_MISSING', 'PRESENT_BUT_READ_ONLY', 'PARTIAL', 'PRESENT_AND_WORKING', 'UNVERIFIED'];

const elementRows = elems.elements.map((e) => {
  let status = e.status;
  let why = e.detail;
  const direct = e.directRoutes || e.routes || [];
  if (direct.length) {
    // أسوأ حالة بين النداءات **المباشرة** في جسم المعالج. النداءات غير
    // المباشرة (حفظ إعدادات خلفي) مستبعدة أصلًا في trace-elements.
    const sts = direct.map((r) => statusForCall(r)).filter(Boolean);
    if (sts.length) {
      status = SEVERITY.find((s) => sts.includes(s)) || sts[0];
      why = direct.join(' · ');
    }
  }
  return {
    screen: e.screen,
    index: e.n,
    id: e.id || '',
    label: (e.label || '').replace(/[",\n]/g, ' ').slice(0, 60),
    line: e.line,
    how: e.how || '—',
    handler: e.handler || '—',
    routes: direct.join(' | '),
    status,
    why: String(why || '').replace(/[",\n]/g, ' ').slice(0, 120),
    evidence: e.handler ? 'CODE_CONFIRMED' : 'INFERRED',
  };
});

// ── ٦. الكتابة ────────────────────────────────────────────────────
fs.writeFileSync(path.join(OUT, 'route-status.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  newWriteTables: [...newWrites].sort(),
  totals: {
    routePairs: rows.length,
    callSites: calls.summary.callSites,
  },
  rows: rows.sort((a, b) => b.callSites - a.callSites),
}, null, 2));

const header = ['screen', 'index', 'id', 'label', 'line', 'binding', 'handler', 'routes', 'status', 'why', 'evidence'];
const csv = [header.join(',')].concat(elementRows.map((r) => header.map((h) => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(','))).join('\n');
fs.writeFileSync(path.join(OUT, 'B2-ELEMENT-STATUS.csv'), `\uFEFF${csv}`);

// ── ٧. ملخّص ──────────────────────────────────────────────────────
const tally = (arr, k) => arr.reduce((a, x) => { a[x[k]] = (a[x[k]] || 0) + 1; return a; }, {});
console.log('أزواج (مسار، فعل):', rows.length, '| نقاط نداء:', calls.summary.callSites);
console.log('حالات المسارات:', tally(rows, 'status'));
console.log('');
console.log('حالات العناصر:', tally(elementRows, 'status'));
console.log('جداول يكتبها الجديد:', newWrites.size);
