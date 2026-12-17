'use strict';

/**
 * خريطة المسارات — من `db.js` مرجعهم إلى مخططنا.
 *
 * لكل مسار في `artifacts/phase9/stub-report.json` يقرأ هذا الملف كتلة معالجه
 * في `elos-full/db.js`، ويستخرج منها:
 *
 *   · الجداول التي يقرأها/يكتبها — من SQL نفسه (`FROM` · `JOIN` · `INTO` ·
 *     `UPDATE` · `DELETE FROM`)، لا من تخمين.
 *   · مفاتيح الردّ — من كائن `json({…})` الحرفي، بمستوى واحد فقط.
 *   · رقم السطر — ليكون كل صفّ قابلًا للتحقق.
 *
 * ثم يقارن الجداول بجداول مخططنا (`src/db/schema/elos-schema.sql`) ويصنّف:
 * نملكها كلها / نملك بعضها / لا نملك شيئًا.
 *
 * لا يكتب شيئًا إلا بـ`--write`، ولا يخترع صفًّا لمسار لم يجد له كتلة.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const THEIR_DB = process.env.ELOS_REFERENCE_ROOT
  ? path.join(process.env.ELOS_REFERENCE_ROOT, 'db.js')
  : path.join(ROOT, '..', 'elos-full', 'db.js');
const SCHEMA = path.join(ROOT, 'src', 'db', 'schema', 'elos-schema.sql');
// أحدث تقرير إقلاع متاح. المرحلة 13 أضافت مسارات (health، current-user-role،
// login) فصار تقرير المرحلة 10 قديمًا — والخريطة تُبنى على الأحدث لا على
// أول ملف وُجد، وإلا وصفت مسارًا موصولًا بأنه بديل.
const REPORT = [
  path.join(ROOT, 'artifacts', 'phase14', 'stub-report.json'),
  path.join(ROOT, 'artifacts', 'phase13', 'stub-report.json'),
  path.join(ROOT, 'artifacts', 'phase10', 'stub-report.json'),
  path.join(ROOT, 'artifacts', 'phase9', 'stub-report.json'),
].find((p) => fs.existsSync(p));
const OUT = path.join(ROOT, 'docs', 'route-map.md');

const SQL_NOISE = new Set([
  'select', 'where', 'set', 'values', 'if', 'not', 'exists', 'into', 'from',
  'join', 'on', 'and', 'or', 'as', 'group', 'order', 'by', 'limit', 'offset',
]);

/**
 * مسارات أُوصِلت جزئيًا: الشكل يطابق إلا حقلًا واحدًا أو أكثر لم تُنقل
 * دلالته. تُعلَن هنا صراحةً بدل أن يُقال «موصول» على إطلاقه.
 */
const PARTIAL = {
  // لا شيء. `dashboard-kpis` كان هنا حتى المرحلة 13 (statement · repairs.profit
  // · repairs.deferred · transfers.commissions تخرج null). المرحلة 14 نقلت
  // `src/main/statement.js` ووصّلت العشرة، فخرج من هذه القائمة.
};

/**
 * المسارات التي لا SQL في كتلتها — السبب من الكود لا من التخمين.
 * `blocked` = لا مصدر محلي أصلًا. `later` = قابل للتوصيل ولم يُوصَّل بعد.
 *
 * المرحلة 14: `held-invoices` و`held-settings` و`shortages` انتقلت من `later`
 * إلى موصولة (S1.3) — نُقل المساعد الذي كانت تفوّض إليه، فلم تبق في القائمة.
 */
const NO_SQL = {
  'license': ['blocked', 'db.js:4171 يوجّه كل `license*` إلى خدمة الترخيص الشبكية — لا جدول محلي'],
  'branch-requests': ['blocked', 'لا معالج له في db.js — يخدمه خادمهم'],
  'wa-status': ['blocked', 'db.js:28928 يقرأ حالة عميل واتساب — لا مقابل محلي'],
  'update-status': ['blocked', 'db.js:33066 يقرأ حالة المُحدِّث — لا مُحدِّث عندنا'],
};

/** جداول مخططنا */
function schemaTables() {
  const sql = fs.readFileSync(SCHEMA, 'utf8');
  const names = [...sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+[`"]?(\w+)/gi)].map((m) => m[1]);
  return new Set(names);
}

/** حدود الكتلة: من أول `{` بعد الشرط إلى ما يوازنه. */
function blockAt(text, startIndex) {
  const open = text.indexOf('{', startIndex);
  if (open === -1) return null;
  let depth = 0;
  let inS = null;
  let inC = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inC) {
      if (ch === '\n') inC = null;
      continue;
    }
    if (inS) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === inS) inS = null;
      continue;
    }
    if (ch === '/' && next === '/') { inC = true; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { inS = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return { body: text.slice(open, i + 1), start: open, end: i };
    }
  }
  return null;
}

/**
 * أسماء CTE في الكتلة — `WITH x AS (` أو `WITH x AS MATERIALIZED (`، ثم
 * `, y AS (` داخل نفس الجملة. تُطرح من الجداول: `FROM bal_rows` ليس جدولًا
 * بل استعلامًا مسمّى، وعدّه جدولًا يجعل الحكم «لا نملكه» كذبًا.
 */
/**
 * تعليقات SQL تُحيّر التتبّع: تعليق `--` بين `),` و`alloc AS (` يقطع سلسلة
 * الـCTE فيبدو `alloc` جدولًا. تُزال قبل أي استخراج، ولا تُزال من الملف.
 */
const stripSqlComments = (body) => body.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

function cteNames(body) {
  const names = new Set();
  const sql = stripSqlComments(body);
  if (!/\bWITH\b/i.test(sql)) return names;
  // `WITH [RECURSIVE] name[(cols)] AS [MATERIALIZED] (`
  const head = /\bWITH\s+(?:RECURSIVE\s+)?([a-zA-Z_]\w*)\s*(?:\([^)\n]*\))?\s+AS\s+(?:NOT\s+)?(?:MATERIALIZED\s+)?\(/gi;
  for (const m of sql.matchAll(head)) names.add(m[1].toLowerCase());
  // `, name[(cols)] AS [MATERIALIZED] (` — لاحقة، ولا تسمح بعبور سطر داخل الأقواس
  const tail = /[,(]\s*([a-zA-Z_]\w*)\s*(?:\([^)\n]*\))?\s+AS\s+(?:NOT\s+)?(?:MATERIALIZED\s+)?\(/gi;
  for (const m of sql.matchAll(tail)) names.add(m[1].toLowerCase());
  return names;
}

/** الجداول المذكورة في SQL داخل الكتلة — بلا CTE ولا ضجيج. */
function tablesIn(body) {
  const found = new Map();
  const sql = stripSqlComments(body);
  const ctes = cteNames(body);
  const add = (name) => {
    const n = String(name).toLowerCase();
    if (!n || SQL_NOISE.has(n) || n.startsWith('sqlite_') || ctes.has(n)) return;
    if (!/^[a-z_][a-z0-9_]*$/.test(n)) return;
    found.set(n, (found.get(n) || 0) + 1);
  };
  for (const m of sql.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-zA-Z_][\w]*)/g)) add(m[1]);
  return [...found.keys()].sort();
}

/** مفاتيح كائن الردّ الحرفي — `json({ … })` أو `JSON.stringify({ … })`. */
function responseKeys(body) {
  const keys = new Set();
  const re = /(?:json|stringify)\s*\(\s*\{/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const open = body.indexOf('{', m.index);
    let depth = 0;
    let inS = null;
    for (let i = open; i < body.length; i += 1) {
      const ch = body[i];
      if (inS) {
        if (ch === '\\') { i += 1; continue; }
        if (ch === inS) inS = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') { inS = ch; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const inner = body.slice(open + 1, i);
          for (const km of inner.matchAll(/(?:^|[,{\s])([A-Za-z_$][\w$]*)\s*:/g)) keys.add(km[1]);
          break;
        }
      }
    }
  }
  return [...keys];
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** يجد كتلة المسار لطريقة معيّنة. */
function handlerFor(text, route, method) {
  const needle = `route === '${route}'`;
  let from = 0;
  const hits = [];
  while (true) {
    const at = text.indexOf(needle, from);
    if (at === -1) break;
    hits.push(at);
    from = at + needle.length;
  }
  if (hits.length === 0) return null;
  const exact = hits.filter((at) => {
    const tail = text.slice(at + needle.length, at + needle.length + 80);
    return tail.includes(`'${method}'`);
  });
  const at = (exact.length ? exact : hits)[0];
  const block = blockAt(text, at);
  if (!block) return null;
  return {
    line: lineOf(text, at),
    body: block.body,
    tables: tablesIn(block.body),
    keys: responseKeys(block.body),
    overloads: hits.length,
  };
}

function build() {
  const text = fs.readFileSync(THEIR_DB, 'utf8');
  const ours = schemaTables();
  const report = JSON.parse(fs.readFileSync(REPORT, 'utf8'));

  const routes = report.calls
    .filter((c) => c.global === 'elos-db')
    .map((c) => {
      const method = c.method.split(' ')[0];
      const name = c.method.split(' ').slice(1).join(' ');
      const h = handlerFor(text, name, method);
      const tables = h ? h.tables : [];
      const owned = tables.filter((t) => ours.has(t));
      const missing = tables.filter((t) => !ours.has(t));
      const verdict = tables.length === 0 ? 'unknown'
        : missing.length === 0 ? 'all'
          : owned.length === 0 ? 'none' : 'some';
      return {
        name, method, calls: c.calls, kind: c.kind,
        line: h ? h.line : null,
        tables, owned, missing, verdict,
        keys: h ? h.keys : [],
        found: Boolean(h),
      };
    })
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));

  return { routes, ours };
}

function render({ routes, ours }) {
  const L = [];
  const total = routes.length;
  const wireable = routes.filter((r) => r.verdict === 'all' || (r.verdict === 'some' && r.missing.length === 0));
  const partial = routes.filter((r) => r.verdict === 'some' && r.missing.length > 0);
  const none = routes.filter((r) => r.verdict === 'none');
  const unknown = routes.filter((r) => r.verdict === 'unknown');

  const missingTables = new Set();
  for (const r of routes) r.missing.forEach((t) => missingTables.add(t));

  L.push('# خريطة المسارات — من شاشتهم إلى مخططنا');
  L.push('');
  L.push('مُولَّد بـ`node tools/route-map.js --write` — لا يُحرَّر باليد.');
  L.push('كل صفّ مقروء من كتلة معالجه في `elos-full/db.js`: الجداول من SQL نفسه،');
  L.push('ومفاتيح الردّ من كائن `json({…})` الحرفي. ما لم نجده مكتوبًا لم نخترعه.');
  L.push('');
  L.push('## المحصلة');
  L.push('');
  L.push(`| البند | العدد |`);
  L.push(`|---|---|`);
  L.push(`| مسارات على ` + '`elos-db`' + ` | ${total} |`);
  L.push(`| نملك كل جداولها — قابلة للتوصيل الآن | ${wireable.length} |`);
  L.push(`| نملك بعضها (جدول ناقص واحد على الأقل) | ${partial.length} |`);
  L.push(`| لا نملك أي جدول من جداولها | ${none.length} |`);
  L.push(`| بلا SQL في كتلتها (تفوّض لدالة مساعدة) | ${unknown.length} |`);
  L.push(`| جداول مخططنا | ${ours.size} |`);
  L.push(`| جداول ناقصة (اتحاد) | ${missingTables.size} |`);
  L.push('');
  if (missingTables.size) {
    L.push('### الجداول الناقصة');
    L.push('');
    L.push([...missingTables].sort().map((t) => '`' + t + '`').join(' · '));
    L.push('');
  }
  L.push('## الجدول — مرتّب بعدد نداءات الإقلاع تنازليًا');
  L.push('');
  L.push('| # | المسار | الطريقة | نداءات الإقلاع | سطر db.js | الجداول | نملك | الحكم |');
  L.push('|---|---|---|---|---|---|---|---|');
  routes.forEach((r, i) => {
    const mark = r.verdict === 'all' ? 'الكل' : r.verdict === 'some' ? 'بعضها' : r.verdict === 'none' ? 'لا شيء' : '—';
    const tables = r.tables.length ? r.tables.map((t) => (r.missing.includes(t) ? '**' + t + '**' : t)).join(', ') : '—';
    // ثلاث حالات لا حالتان: المسار المحجوب **مسجَّل** ويردّ 503 باسم الخدمة
    // الغائبة، فلا يجوز وصفه «بديلًا» — البديل هو الغائب الذي يردّ [].
    // (المرحلة 14: كل مسارات الإقلاع صارت مسجَّلة، فلم يبق بديل.)
    const state = r.kind === 'blocked' ? 'محجوب'
      : r.kind !== 'implemented' ? 'بديل'
        : (PARTIAL[r.name] ? 'موصول جزئيًا' : 'موصول');
    L.push(`| ${i + 1} | \`${r.name}\` | ${r.method} | ${r.calls} | ${r.line ? ':' + r.line : '—'} | ${tables} | ${mark} | ${state} |`);
  });
  L.push('');
  L.push('> الجدول الغليظ = جدول لا نملكه.');
  L.push('');
  L.push('## ما أُوصِل جزئيًا');
  L.push('');
  for (const [route, why] of Object.entries(PARTIAL)) {
    const r = routes.find((x) => x.name === route);
    if (r && r.kind === 'implemented') L.push(`- \`${route}\` — ${why}`);
  }
  L.push('');
  L.push('## المسارات بلا SQL في كتلتها');
  L.push('');
  for (const [route, [kind, why]] of Object.entries(NO_SQL)) {
    const r = routes.find((x) => x.name === route);
    if (!r) continue;
    L.push(`- \`${route}\` — **${kind === 'blocked' ? 'محجوب' : 'لاحقًا'}** — ${why}`);
  }
  L.push('');
  L.push('## مفاتيح الردّ كما في كتلتهم');
  L.push('');
  for (const r of routes) {
    L.push(`- \`${r.name}\`${r.line ? ` (db.js:${r.line})` : ''} — ${r.keys.length ? r.keys.map((k) => '`' + k + '`').join(' · ') : '—'}`);
  }
  L.push('');
  return L.join('\n');
}

if (require.main === module) {
  const built = build();
  const md = render(built);
  if (process.argv.includes('--write')) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, md);
    console.log(`✔ كُتب ${path.relative(ROOT, OUT)} — ${built.routes.length} مسارًا`);
  } else {
    process.stdout.write(md);
  }
  const noHandler = built.routes.filter((r) => !r.found).map((r) => r.name);
  if (noHandler.length) console.log(`⚠ بلا كتلة: ${noHandler.join(', ')}`);
}

module.exports = { build, render, handlerFor, tablesIn, responseKeys, schemaTables };
