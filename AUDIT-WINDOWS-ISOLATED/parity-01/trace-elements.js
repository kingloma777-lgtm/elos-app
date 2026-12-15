'use strict';
/**
 * ELOS-PARITY-02 — ربط العنصر بمعالجه ثم بمساره.
 *
 * قراءة فقط.
 *
 * لكل زر في كل شاشة:
 *   ١. من أين يُستدعى؟ (`onclick=` أو `addEventListener` على معرّفه)
 *   ٢. ما جسم دالته؟ (من حزمة سكربتات الشاشة نفسها)
 *   ٣. هل تصل السلسلة إلى نداء شبكة؟ وبأي مسار وفعل؟
 *   ٤. ما حالة ذلك المسار في السجلّ؟
 *
 * الحالة النهائية للعنصر تُشتقّ من أعمق نقطة في سلسلته، لا من اسمه.
 */

const fs = require('fs');
const path = require('path');

const R = 'D:/temo/elos-app/src/renderer';
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';

// ── سجلّ المسارات (نفس منطق trace-calls) ───────────────────────────
const dbSrc = fs.readFileSync('D:/temo/elos-app/src/main/elos-db.js', 'utf8');
const mod = require('D:/temo/elos-app/src/main/elos-db.js');
const registry = new Map();
for (const [route, spec] of Object.entries(mod.ROUTES)) {
  registry.set(route.toLowerCase(), new Set([spec && spec.method ? String(spec.method).toUpperCase() : 'GET']));
}
const mb = dbSrc.match(/const ROUTES_METHOD = \{([\s\S]*?)\n\};/);
if (mb) for (const m of mb[1].matchAll(/'([A-Z]+)\s+([^']+)':\s*\{/g)) {
  const r = m[2].toLowerCase();
  if (!registry.has(r)) registry.set(r, new Set());
  registry.get(r).add(m[1]);
}
const dynamic = mod.DYNAMIC.map((d) => ({ re: d.re, method: String(d.method).toUpperCase() }));
const norm = (r) => String(r || '').replace(/^\/+|\/+$/g, '').split('?')[0].trim().toLowerCase();

function statusOf(route, method) {
  const r = norm(route);
  const M = String(method || 'GET').toUpperCase();
  if (!r) return { status: 'ROUTE_EXPRESSION', ok: null };
  if (registry.has(r)) {
    const set = registry.get(r);
    return set.has(M) ? { status: 'REGISTERED', ok: true } : { status: 'WRONG_HTTP_METHOD', ok: false };
  }
  const hits = dynamic.filter((d) => d.re.test(`${r}0`) || d.re.test(r));
  if (hits.length) {
    return hits.some((d) => d.method === M)
      ? { status: 'REGISTERED_DYNAMIC', ok: true }
      : { status: 'DYNAMIC_WRONG_METHOD', ok: false };
  }
  return { status: 'ROUTE_MISSING', ok: false };
}

// ── أدوات ──────────────────────────────────────────────────────────
function matchBrace(text, open) {
  let depth = 0; let q = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (q) { if (ch === '\\') { i += 1; continue; } if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}
function matchParen(text, open) {
  let depth = 0; let q = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (q) { if (ch === '\\') { i += 1; continue; } if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

const RESERVED = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof',
  'stopPropagation', 'preventDefault', 'closest', 'querySelector', 'querySelectorAll', 'focus', 'blur',
  'scrollIntoView', 'classList', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'print',
  'document', 'window', 'event', 'this', 'console', 'Number', 'String', 'parseInt', 'parseFloat',
  'alert', 'confirm', 'prompt', 'setTimeout', 'Boolean', 'Array', 'Object', 'JSON', 'Math']);

/** فهرس دوال حزمة سكربتات شاشة: الاسم → الجسم. */
function indexFunctions(sources) {
  const idx = new Map();
  const DEFS = [
    // function name(...) { }
    /(?:^|\n)\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g,
    // const name = function / const name = (...) => / window.name = function
    /(?:^|\n)\s*(?:window\.)?(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\(/g,
    // window.name = function  (بلا const)
    /(?:^|\n)\s*window\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\s*)?\(/g,
    // method shorthand داخل كائن:  name(...) {  (بمسافة بادئة)
    /(?:^|\n)\s{2,}([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g,
  ];
  for (const { file, text } of sources) {
    for (const re of DEFS) {
      for (const m of text.matchAll(re)) {
        const name = m[1];
        if (!name || RESERVED.has(name)) continue;
        if (idx.has(name)) continue;
        const braceOpen = text.indexOf('{', m.index);
        if (braceOpen < 0) continue;
        // `{` قد يكون داخل قائمة وسائط — اقتصر على ما بعد القوس الأخير
        const parenOpen = text.indexOf('(', m.index);
        const parenEnd = parenOpen >= 0 ? matchParen(text, parenOpen) : -1;
        const start = parenEnd > 0 && parenEnd < braceOpen ? braceOpen : braceOpen;
        const end = matchBrace(text, start);
        if (end < 0) continue;
        idx.set(name, { body: text.slice(start, end + 1), file, at: m.index });
      }
    }
  }
  return idx;
}

const NET_PATTERNS = [
  { re: /\bapi\s*\.\s*(get|post|put|delete|patch)\s*\(\s*(['"`])([^'"`]*)\2/g, form: (m) => `api.${m[1]}` },
  { re: /fetch\s*\(\s*(['"`])elos-db:\/\/([^'"`]*)\1/g, form: () => 'fetch' },
];

/** كل نداءات الشبكة داخل جسم. */
function netCalls(body) {
  const out = [];
  for (const m of body.matchAll(/\bapi\s*\.\s*(get|post|put|delete|patch)\s*\(\s*(['"`])([^'"`]*)\2/g)) {
    out.push({ route: m[3], method: m[1].toUpperCase(), form: `api.${m[1]}` });
  }
  for (const m of body.matchAll(/fetch\s*\(\s*(['"`])elos-db:\/\/([^'"`]*)\1/g)) {
    const at = m.index;
    const tail = body.slice(at, at + 400);
    const mm = tail.match(/method\s*:\s*['"`]([A-Za-z]+)['"`]/);
    out.push({ route: m[2], method: mm ? mm[1].toUpperCase() : 'GET', form: 'fetch' });
  }
  return out;
}

/**
 * يبحث عن ربط زر بمعرّفه بثلاث طرق مستخدمة فعلًا في هذه الشجرة:
 *   ١. `getElementById('id')` ثم `addEventListener('click')`
 *   ٢. محدّد `'#id'` عبر مساعد استعلام (`q('#id')`، `$('#id')`)
 *   ٣. تفويض حدث: `target.matches('#id')` داخل مستمع نقر على المستند
 * يعيد {handler, how} أو null.
 */
function findBinding(id, cls, srcs, fns) {
  if (!id && !cls) return null;
  const esc = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pats = [];
  if (id) {
    pats.push({ re: new RegExp(`getElementById\\(\\s*['"]${esc(id)}['"]\\s*\\)`, 'g'), how: 'bound-id' });
    pats.push({ re: new RegExp(`['"]#${esc(id)}['"]`, 'g'), how: 'selector' });
  }
  for (const c of String(cls || '').split(/\s+/).filter(Boolean).slice(0, 2)) {
    pats.push({ re: new RegExp(`['"]\\.${esc(c)}['"]`, 'g'), how: 'class-delegated' });
  }
  // مساعدات محلية: `const byId = (id) => document.getElementById(id)` —
  // شائعة في هذه الشجرة (`pages/branches.html:689` تنادي `byId(...)`).
  // تجاهلها كان يجعل كل أزرار الشاشة «غير موصولة».
  if (id) {
    for (const s2 of srcs) {
      for (const m of s2.text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\(?\s*[A-Za-z_$][\w$]*\s*\)?\s*=>\s*document\.getElementById|function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*return\s+document\.getElementById/g)) {
        const helper = m[1] || m[2];
        if (!helper) continue;
        pats.push({ re: new RegExp(`\\b${helper}\\(\\s*['"]${esc(id)}['"]\\s*\\)`, 'g'), how: `helper ${helper}()` });
      }
    }
  }
  const candidates = [];
  for (const s of srcs) {
    for (const p of pats) {
      for (const m of s.text.matchAll(p.re)) {
        // الدالة الحاضنة
        const before = s.text.slice(0, m.index);
        const lm = [...before.matchAll(/(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\()/g)].pop();
        const fnName = lm ? (lm[1] || lm[2]) : '';
        // هل الموقع داخل مستمع نقر مفوَّض؟
        const clickAt = before.lastIndexOf("addEventListener('click'") > before.lastIndexOf('addEventListener("click"')
          ? before.lastIndexOf("addEventListener('click'")
          : before.lastIndexOf('addEventListener("click"');
        const delegated = clickAt >= 0 && before.length - clickAt < 4000;
        if (fnName && fns.has(fnName)) candidates.push({ handler: fnName, how: p.how, delegated });
        else if (delegated) {
          // ابحث عن اسم الدالة المحيطة بالمستمع نفسه
          const seg = before.slice(Math.max(0, clickAt - 400));
          const nm = [...seg.matchAll(/function\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g)].pop();
          const h = nm ? (nm[1] || nm[2]) : '';
          if (h && fns.has(h)) candidates.push({ handler: h, how: 'delegated', delegated: true });
        }
      }
    }
  }
  if (!candidates.length) return null;
  // فضّل ما يصل إلى شبكة
  for (const c of candidates) {
    if (netCalls(fns.get(c.handler).body).length) return c;
  }
  return candidates[0];
}
function calledNames(body) {
  const names = new Set();
  for (const m of body.matchAll(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!RESERVED.has(m[1])) names.add(m[1]);
  }
  return names;
}

// ── الشاشات ────────────────────────────────────────────────────────
const allFiles = [];
(function walk(dir, base = '') {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!['assets', 'icons', 'libs', 'node_modules'].includes(e.name)) walk(path.join(dir, e.name), rel); }
    else if (/\.(js|html)$/i.test(e.name)) allFiles.push(rel);
  }
}(R));

const htmlFiles = allFiles.filter((f) => f.endsWith('.html'));
const screenSources = new Map();
for (const h of htmlFiles) {
  const html = fs.readFileSync(path.join(R, h), 'utf8');
  const srcs = [{ file: h, text: html }];
  // سكربت مضمَّن في الصفحة نفسها: بعض الشاشات (`pages/partners.html`،
  // `warehouse-accessories.html`) تحمل منطقها كلّه داخل `<script>` بلا
  // ملف خارجي. تجاهله كان يجعل كل أزرارها «معالج مفقود» — خطأ قياس.
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (m[1].trim()) srcs.push({ file: `${h}#inline`, text: m[1] });
  }
  for (const m of html.matchAll(/<script[^>]*src="([^"]+)"/g)) {
    const src = m[1].replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0];
    if (/^https?:/.test(src)) continue;
    const p = path.join(R, src);
    if (fs.existsSync(p)) srcs.push({ file: src, text: fs.readFileSync(p, 'utf8') });
  }
  screenSources.set(h, srcs);
}

const elements = [];

for (const h of htmlFiles) {
  const html = fs.readFileSync(path.join(R, h), 'utf8');
  const srcs = screenSources.get(h);
  const fns = indexFunctions(srcs);

  // ── الأزرار ──
  const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
  let n = 0;
  for (const m of html.matchAll(btnRe)) {
    n += 1;
    const attrs = m[1];
    const label = m[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    const id = (attrs.match(/\bid\s*=\s*"([^"]*)"/) || [])[1] || '';
    const onclick = (attrs.match(/\bonclick\s*=\s*"([^"]*)"/) || [])[1] || '';
    const disabled = /\bdisabled\b/i.test(attrs);
    const cls = (attrs.match(/\bclass\s*=\s*"([^"]*)"/) || [])[1] || '';
    const line = html.slice(0, m.index).split('\n').length;

    let handler = '';
    let how = '';
    if (onclick) {
      const names = [...onclick.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map((x) => x[1]).filter((x) => !RESERVED.has(x));
      handler = names[0] || '';
      how = 'onclick';
    }
    if (!handler) {
      const b = findBinding(id, cls, srcs, fns);
      if (b) { handler = b.handler; how = b.how; }
    }

    const chain = [];
    const routes = [];
    if (handler && fns.has(handler)) {
      const seen = new Set([handler]);
      let frontier = [handler];
      // ضجيج خلفي: دوال تحفظ الإعدادات أو تسأل عن واتساب تُستدعى من كل مكان.
      // توسيعها كان ينسب عيب `POST settings` إلى أزرار لا علاقة لها به.
      const NOISE = (calls) => calls.length > 0 && calls.every((c) => /^(settings|wa-)/.test(c.route));
      for (let depth = 0; depth < 3 && frontier.length; depth += 1) {
        const next = [];
        for (const name of frontier) {
          const f = fns.get(name);
          if (!f) continue;
          chain.push(name);
          const calls = netCalls(f.body);
          if (depth > 0 && NOISE(calls)) continue;
          for (const c of calls) routes.push({ ...c, via: name, depth });
          for (const c of calledNames(f.body)) if (!seen.has(c) && fns.has(c)) { seen.add(c); next.push(c); }
        }
        frontier = next;
      }
    }

    let status;
    let detail = '';
    const direct = routes.filter((r) => r.depth === 0);
    const indirect = routes.filter((r) => r.depth > 0);
    const effective = routes; // بعد استبعاد الضجيج
    if (!handler) { status = 'PRESENT_BUT_UNCONNECTED'; detail = id ? 'لا onclick ولا مستمع على المعرّف' : 'بلا معرّف وبلا onclick'; }
    else if (!fns.has(handler)) { status = 'HANDLER_MISSING'; detail = `الدالة ${handler}() غير معرَّفة في حزمة الشاشة`; }
    else if (!effective.length) { status = 'PRESENT_AND_WORKING'; detail = 'واجهة محلية بلا شبكة'; }
    else {
      const verdicts = effective.map((r) => ({ ...r, ...statusOf(r.route, r.method) }));
      const bad = verdicts.filter((v) => v.ok === false);
      if (!bad.length) { status = 'PRESENT_AND_WORKING'; detail = `يصل ${verdicts[0].route}`; }
      else if (bad.some((b) => b.status === 'WRONG_HTTP_METHOD' || b.status === 'DYNAMIC_WRONG_METHOD')) { status = 'WRONG_HTTP_METHOD'; detail = `${bad[0].route} (${bad[0].method})`; }
      else if (bad.some((b) => b.status === 'ROUTE_MISSING')) { status = 'ROUTE_MISSING'; detail = `${bad[0].route} (${bad[0].method})`; }
      else { status = 'PARTIAL'; detail = bad[0].status; }
    }

    elements.push({
      screen: h, kind: 'button', n, id, cls: cls.slice(0, 40), label, line, disabled, how, handler,
      chain: chain.slice(0, 6),
      routes: effective.map((r) => `${r.method} ${r.route}`),
      directRoutes: direct.map((r) => `${r.method} ${r.route}`),
      status, detail,
    });
  }
}

// ── التجميع ────────────────────────────────────────────────────────
const byStatus = {};
for (const e of elements) byStatus[e.status] = (byStatus[e.status] || 0) + 1;

const byScreen = {};
for (const e of elements) {
  if (!byScreen[e.screen]) byScreen[e.screen] = { total: 0, PRESENT_AND_WORKING: 0, PRESENT_BUT_UNCONNECTED: 0, HANDLER_MISSING: 0, ROUTE_MISSING: 0, WRONG_HTTP_METHOD: 0, PARTIAL: 0 };
  byScreen[e.screen].total += 1;
  byScreen[e.screen][e.status] = (byScreen[e.screen][e.status] || 0) + 1;
}

fs.writeFileSync(path.join(OUT, 'elements-trace.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  totals: { buttons: elements.length, byStatus },
  byScreen,
  elements,
}, null, 2));

console.log('أزرار متتبَّعة:', elements.length);
console.log(byStatus);
console.log('\nشاشة | إجمالي | يعمل | غير موصول | معالج مفقود | مسار مفقود | فعل خاطئ');
for (const [s, v] of Object.entries(byScreen).sort((a, b) => b[1].total - a[1].total).slice(0, 18)) {
  console.log(`  ${s.padEnd(28)} ${String(v.total).padStart(3)} | ${String(v.PRESENT_AND_WORKING).padStart(3)} | ${String(v.PRESENT_BUT_UNCONNECTED).padStart(3)} | ${String(v.HANDLER_MISSING).padStart(3)} | ${String(v.ROUTE_MISSING).padStart(3)} | ${v.WRONG_HTTP_METHOD}`);
}
