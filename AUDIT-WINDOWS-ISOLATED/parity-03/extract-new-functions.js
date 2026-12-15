'use strict';
/**
 * ELOS-PARITY-03 — خريطة وظائف النظام الجديد (v2).
 *
 * قراءة فقط. لا يعدّل أي ملف في أي نظام.
 *
 * ما تغيّر عن v1: v1 كان يحلّ `ctx.views.X` و`ctx.<module>.X` بمستوى واحد
 * فقط، فسقطت الجداول المكتوبة عبر نداء غير مباشر (`sell` → slice →
 * day → returns). النتيجة كانت 4 جداول مكتوبة بدل 18 — قياس ناقص.
 * v2 يبني رسم نداءات حقيقيًا: وحدة (class method أو دالة محلية) ← نداءاتها
 * ← نداءات تلك، حتى عمق 6، مع منع الدوران.
 *
 * وأيضًا: v1 كان يستعمل `mod.ROUTES[d.key]` للمسارات الديناميكية، وهذا خطأ —
 * مواصفاتها في `DYNAMIC_ROUTES`. صُحّح.
 *
 * وقراءات الجداول تُرشَّح بقائمة الجداول الفعلية من `elos-schema.sql` (113)،
 * فتصفر الرموز الدخيلة (`adj`, `and`, `old`, `prev`, …) التي كانت تظهر
 * في v1 لأن `FROM x` يطابق أيضًا `FROM` داخل نص SQL متعدد الأسطر.
 */

const fs = require('fs');
const path = require('path');

const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-03';
const SRC = 'D:/temo/elos-app/src';

// ── قائمة الجداول الفعلية ──────────────────────────────────────────────
// 113 جدولًا من مخطط الأصل + جداول ينشئها الجديد وقت التشغيل (`provision`)
// لطبقتَي المصادقة والترخيص. تمييزهما ضروري: «كم جدولًا من جداول الأصل
// نكتب فيه؟» سؤال مختلف عن «كم جدولًا نكتب فيه إجمالًا؟».
const SCHEMA = fs.readFileSync(`${SRC}/db/schema/elos-schema.sql`, 'utf8');
const SCHEMA_TABLES = new Set(
  [...SCHEMA.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi)]
    .map((m) => m[1].toLowerCase()),
);
if (SCHEMA_TABLES.size < 100) throw new Error(`قائمة الجداول غير مكتملة: ${SCHEMA_TABLES.size}`);

const RUNTIME_TABLES = new Set();
for (const rel of ['main/auth.js', 'main/licence.js', 'backend/clock.js', 'backend/licence-client.js']) {
  const p = `${SRC}/${rel}`;
  if (!fs.existsSync(p)) continue;
  const t = fs.readFileSync(p, 'utf8');
  for (const m of t.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi)) {
    const n = m[1].toLowerCase();
    if (!SCHEMA_TABLES.has(n)) RUNTIME_TABLES.add(n);
  }
}
const TABLES = new Set([...SCHEMA_TABLES, ...RUNTIME_TABLES]);

// ── الملفات التي قد تحمل SQL ───────────────────────────────────────────
const FILE_LIST = [
  'main/elos-db.js', 'main/db-views.js', 'main/statement.js', 'main/auth.js',
  'main/presenter.js', 'main/backup-archive.js', 'main/backup-schedule.js',
  'main/licence.js', 'main/licence-store.js', 'main/authz.js', 'main/ipc.js',
  'backend/clients.js', 'backend/clock.js', 'backend/contract.js',
  'backend/counters.js', 'backend/day.js', 'backend/device-id.js',
  'backend/devices.js', 'backend/errors.js', 'backend/inventory.js',
  'backend/ledger.js', 'backend/licence-client.js', 'backend/local.js',
  'backend/money.js', 'backend/returns.js', 'backend/slice.js',
  'backend/trust.js', 'backend/tx.js', 'backend/wallets.js',
];

const FILES = {};
for (const rel of FILE_LIST) {
  const p = `${SRC}/${rel}`;
  if (fs.existsSync(p)) FILES[rel] = fs.readFileSync(p, 'utf8');
}

// ── أدوات ──────────────────────────────────────────────────────────────
function matchBrace(text, open) {
  let d = 0; let q = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if (ch === '{') d += 1;
    else if (ch === '}') { d -= 1; if (d === 0) return i; }
  }
  return -1;
}

function matchParen(text, open) {
  let d = 0; let q = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if (ch === '(') d += 1;
    else if (ch === ')') { d -= 1; if (d === 0) return i; }
  }
  return -1;
}

/**
 * جسم الدالة يبدأ عند أول `{` **بعد** إغلاق قائمة الوسائط.
 * الأخذ بأول `{` بعد الاسم يقع في وسيط مفكَّك (`function f(conn, { a, b })`)
 * فيُنهي الجسم عند `}` التفكيك — وهو سبب سقوط `invoice_counters`.
 */
function bodyAfterParams(text, from) {
  const p = text.indexOf('(', from);
  if (p < 0) return -1;
  const pe = matchParen(text, p);
  if (pe < 0) return -1;
  const b = text.indexOf('{', pe);
  if (b < 0) return -1;
  return b;
}

const lineAt = (text, idx) => text.slice(0, idx).split('\n').length;

// ── استخراج الوحدات ────────────────────────────────────────────────────
// وحدة = دالة قابلة للنداء: method داخل class، أو دالة/const على أي مستوى.
// الوحدات المتداخلة تُسجَّل كلها؛ الجسم يُنسب للوحدة الأعمق التي تحويه.
const unitsByFile = {}; // rel -> [{id,name,cls,start,bodyStart,bodyEnd}]

const CLASS_RE = /\bclass\s+([A-Za-z0-9_$]+)(?:\s+extends\s+[A-Za-z0-9_$.]+)?\s*\{/g;
const FN_RE = /(?:\bfunction\s+([A-Za-z0-9_$]+)\s*\()|(?:\b(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:function\s*\*?\s*[A-Za-z0-9_$]*\s*)?\()/g;

for (const [rel, src] of Object.entries(FILES)) {
  const units = [];
  const classRanges = [];

  // 1) الأصناف وأساليبها
  for (const m of src.matchAll(CLASS_RE)) {
    const cls = m[1];
    const ob = src.indexOf('{', m.index);
    const oe = matchBrace(src, ob);
    if (oe < 0) continue;
    classRanges.push([ob, oe]);
    const inner = src.slice(ob, oe);
    // أساليب المستوى الأول: `name(` أو `async name(` أو `get name(` أو `static name(`
    const re = /(?:^|[\n;{}])\s*(?:async\s+)?(?:static\s+)?(?:get\s+|set\s+)?([A-Za-z0-9_$]+)\s*\(/g;
    for (const mm of inner.matchAll(re)) {
      const name = mm[1];
      if (['if', 'for', 'while', 'switch', 'catch', 'return', 'function'].includes(name)) continue;
      const abs = ob + mm.index + mm[0].length - 1; // موضع `(`
      const pe = matchParen(src, abs);
      if (pe < 0) continue;
      const b = src.indexOf('{', pe);
      if (b < 0 || b - pe > 40) continue; // ليست دالة (وسيط مُعرَّف بلا جسم)
      const e = matchBrace(src, b);
      if (e < 0) continue;
      units.push({
        id: `${rel}#${cls}.${name}`, file: rel, cls, name,
        start: ob + mm.index, bodyStart: b, bodyEnd: e,
      });
    }
  }

  // 2) الدوال الحرة / const fn — خارج نطاق الأصناف
  const inClass = (i) => classRanges.some(([a, b]) => i > a && i < b);
  for (const m of src.matchAll(FN_RE)) {
    const name = m[1] || m[2];
    if (!name || inClass(m.index)) continue;
    const b = bodyAfterParams(src, m.index);
    if (b < 0) continue;
    // `const x = (a) => expr` بلا جسم — تخطَّ إن لم يكن `{` قريبًا
    if (b - (m.index + m[0].length) > 200) continue;
    const e = matchBrace(src, b);
    if (e < 0) continue;
    units.push({
      id: `${rel}#${name}`, file: rel, cls: null, name,
      start: m.index, bodyStart: b, bodyEnd: e,
    });
  }

  unitsByFile[rel] = units;
}

// فهرس: (file, name) → أفضل وحدة. تُفضَّل الوحدة ذات الجسم الأكبر
// (الدالة الحقيقية) على تعريف سهمي قصير بنفس الاسم.
const byName = {};
for (const [rel, units] of Object.entries(unitsByFile)) {
  byName[rel] = {};
  for (const u of units) {
    const prev = byName[rel][u.name];
    const size = u.bodyEnd - u.bodyStart;
    if (!prev || size > prev.bodyEnd - prev.bodyStart) byName[rel][u.name] = u;
  }
}
const byClassMethod = {};
for (const [rel, units] of Object.entries(unitsByFile)) {
  for (const u of units) {
    if (!u.cls) continue;
    byClassMethod[`${rel}#${u.cls}.${u.name}`] = u;
  }
}

// ── حقائق الوحدة ───────────────────────────────────────────────────────
const WRITE_RE = [
  /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bREPLACE\s+INTO\s+["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bUPDATE\s+(?:OR\s+\w+\s+)?["'`[]?([A-Za-z_][A-Za-z0-9_]*)\b\s+SET\b/gi,
  /\bDELETE\s+FROM\s+["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi,
];
const READ_RE = [
  /\bFROM\s+["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bJOIN\s+["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi,
];

const factCache = new Map();

function facts(u) {
  if (factCache.has(u.id)) return factCache.get(u.id);
  const src = FILES[u.file];
  const body = src.slice(u.bodyStart, u.bodyEnd + 1);
  const w = new Set(); const r = new Set();
  for (const re of WRITE_RE) {
    re.lastIndex = 0;
    for (const m of body.matchAll(re)) {
      const t = m[1].toLowerCase();
      if (TABLES.has(t)) w.add(t);
    }
  }
  for (const re of READ_RE) {
    re.lastIndex = 0;
    for (const m of body.matchAll(re)) {
      const t = m[1].toLowerCase();
      if (TABLES.has(t)) r.add(t);
    }
  }
  const calls = [];
  for (const m of body.matchAll(/\bthis\.([A-Za-z0-9_$]+)\s*\(/g)) {
    if (u.cls) calls.push({ kind: 'this', name: m[1], cls: u.cls });
  }
  for (const m of body.matchAll(/\bctx\.([A-Za-z0-9_$]+)\.([A-Za-z0-9_$]+)\s*\(/g)) {
    calls.push({ kind: 'ctx', mod: m[1], name: m[2] });
  }
  for (const m of body.matchAll(/(?<![.\w$])([A-Za-z0-9_$]+)\.([A-Za-z0-9_$]+)\s*\(/g)) {
    if (m[1] === 'ctx' || m[1] === 'this') continue;
    calls.push({ kind: 'ns', mod: m[1], name: m[2] });
  }
  for (const m of body.matchAll(/(?<![.\w$])([A-Za-z0-9_$]+)\s*\(/g)) {
    const n = m[1];
    if (['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'typeof',
      'require', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON', 'Math',
      'Date', 'Set', 'Map', 'Promise', 'Error', 'parseInt', 'parseFloat', 'isNaN',
      'throw', 'new', 'await', 'delete', 'void'].includes(n)) continue;
    calls.push({ kind: 'local', name: n });
  }
  const f = {
    writes: [...w].sort(),
    reads: [...r].filter((t) => !w.has(t)).sort(),
    calls,
    tx: /\bwithTransaction\s*\(|\bBEGIN\s+(?:IMMEDIATE|DEFERRED|EXCLUSIVE)\b/i.test(body),
    lines: body.split('\n').length,
    bytes: body.length,
  };
  factCache.set(u.id, f);
  return f;
}

// ── حلّ النداء إلى وحدة ────────────────────────────────────────────────
// الوحدات تستورد دوالّ بعضها بالتفكيك: `const { nextInvoiceNumber } =
// require('./counters')`. بلا حلّ هذا الاستيراد يبدو `nextInvoiceNumber(...)`
// نداءً محليًا مجهولًا، فيسقط `invoice_counters` من جداول المسار — وهو ما
// كان يجعل v2 يبلّغ 8 جداول بدل 12.
const IMPORTS = {}; // file -> { localName: {file, name} }
const NAMESPACES = {}; // file -> { localName: file }

function resolveRel(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const dir = path.posix.dirname(fromFile);
  let p = path.posix.normalize(path.posix.join(dir, spec));
  if (!p.endsWith('.js')) p += '.js';
  return FILES[p] ? p : null;
}

for (const [rel, src] of Object.entries(FILES)) {
  IMPORTS[rel] = {}; NAMESPACES[rel] = {};
  for (const m of src.matchAll(/const\s*\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const target = resolveRel(rel, m[2]);
    if (!target) continue;
    for (const part of m[1].split(',')) {
      const name = part.split(':').pop().trim();
      if (!/^[A-Za-z0-9_$]+$/.test(name)) continue;
      IMPORTS[rel][name] = { file: target, name };
    }
  }
  for (const m of src.matchAll(/const\s+([A-Za-z0-9_$]+)\s*=\s*require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
    const target = resolveRel(rel, m[2]);
    if (target) NAMESPACES[rel][m[1]] = target;
  }
}

const CTX_MAP = {
  auth: 'main/auth.js',
  views: 'main/db-views.js',
  devices: 'backend/devices.js',
  slice: 'backend/slice.js',
  returns: 'backend/returns.js',
  clients: 'backend/clients.js',
  inventory: 'backend/inventory.js',
  day: 'backend/day.js',
  local: 'backend/local.js',
  app: null,
  licence: 'main/licence.js',
};

function resolveCall(call, fromUnit) {
  if (call.kind === 'this') {
    return byClassMethod[`${fromUnit.file}#${call.cls}.${call.name}`] || null;
  }
  if (call.kind === 'ctx') {
    const file = CTX_MAP[call.mod];
    if (!file || !byName[file]) return null;
    return byName[file][call.name] || null;
  }
  if (call.kind === 'ns') {
    const file = NAMESPACES[fromUnit.file][call.mod];
    if (!file) return null;
    return byName[file][call.name] || null;
  }
  // نداء محلي: إما دالة في نفس الملف، أو دالة مستوردة بالتفكيك
  const imp = IMPORTS[fromUnit.file][call.name];
  if (imp && byName[imp.file] && byName[imp.file][imp.name]) return byName[imp.file][imp.name];
  return byName[fromUnit.file][call.name] || null;
}

/**
 * وحدات التهيئة: تُنشئ الجداول وتبذر الأدوار. تُنادى من كل مكان
 * (`session()` تنادي `provision()`)، فلو تُتبِّعت لظهر `auth_roles`
 * مكتوبًا في كل مسار مصادَق — وهو أثر تهيئة لا عملية تجارية.
 * تُستثنى من تتبّع النداء، ويُبقى أثرها في قياس الشيفرة الكلي.
 */
const BOOTSTRAP = new Set(['provision', 'ensureSchema', 'seedDemoUsers', 'provisionTables']);

/** كل ما تفعله وحدة، بما فيه ما تفعله الوحدات التي تناديها. */
function closure(unit, depth = 6) {
  const seen = new Set();
  const w = new Set(); const r = new Set();
  const chain = [];
  const queue = [{ u: unit, d: 0, via: null }];
  while (queue.length) {
    const { u, d, via } = queue.shift();
    if (!u || seen.has(u.id) || d > depth) continue;
    seen.add(u.id);
    const f = facts(u);
    f.writes.forEach((x) => w.add(x));
    f.reads.forEach((x) => r.add(x));
    chain.push({ id: u.id, via, depth: d, writes: f.writes, lines: f.lines });
    for (const c of f.calls) {
      const t = resolveCall(c, u);
      if (t && !seen.has(t.id) && !BOOTSTRAP.has(t.name)) {
        queue.push({
          u: t, d: d + 1,
          via: c.kind === 'ctx' ? `ctx.${c.mod}.${c.name}`
            : c.kind === 'this' ? `this.${c.name}`
              : c.kind === 'ns' ? `${c.mod}.${c.name}`
                : c.name,
        });
      }
    }
  }
  return { writes: [...w].sort(), reads: [...r].filter((x) => !w.has(x)).sort(), chain };
}

// ── مسارات elos-db.js ──────────────────────────────────────────────────
const elosSrc = FILES['main/elos-db.js'];
const elosUnits = unitsByFile['main/elos-db.js'] || [];

/** جسم `run` الخاص بمفتاح مسار، من النص نفسه. */
function handlerBodyAt(atIdx) {
  const runAt = elosSrc.indexOf('run', atIdx);
  if (runAt < 0) return null;
  const b = elosSrc.indexOf('{', runAt);
  if (b < 0) return null;
  const e = matchBrace(elosSrc, b);
  if (e < 0) return null;
  return { bodyStart: b, bodyEnd: e };
}

function pseudoUnit(file, name, bodyStart, bodyEnd) {
  return { id: `${file}#${name}@${bodyStart}`, file, cls: null, name, bodyStart, bodyEnd };
}

const rows = [];

function analyseRoute({ route, key, method, kind, atIdx, body, blocked, note }) {
  const src = body !== null ? elosSrc.slice(body.bodyStart, body.bodyEnd + 1) : '';
  let unit = null;
  if (body) unit = pseudoUnit('main/elos-db.js', `${key}:${method}`, body.bodyStart, body.bodyEnd);
  const cl = unit ? closure(unit) : { writes: [], reads: [], chain: [] };

  // ما يستدعيه المعالج مباشرةً — للتقرير لا للحساب
  const directViews = [...src.matchAll(/ctx\.views\.([A-Za-z0-9_]+)\s*\(/g)].map((m) => m[1]);
  const directBackend = [...src.matchAll(/ctx\.(?!views|app|licence)([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)\s*\(/g)]
    .map((m) => `${m[1]}.${m[2]}`);

  const validation = [];
  if (/readBody\(/.test(src)) validation.push('readBody');
  if (/\bnum\(/.test(src)) validation.push('num()');
  if (/\bint\(/.test(src)) validation.push('int()');
  if (/\bstr\(/.test(src)) validation.push('str()');
  if (/\bfail\(/.test(src)) validation.push('fail()');
  if (/ctx\.session/.test(src)) validation.push('session');
  if (/ctx\.auth\./.test(src)) validation.push('auth');
  if (/requireRole|hasRole|allowedRoles/.test(src)) validation.push('role-check');

  // شكل الردّ: مفاتيح json({...}) الظاهرة
  const respKeys = new Set();
  for (const m of src.matchAll(/json\(\s*\{([^}]*)\}/g)) {
    for (const k of m[1].matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:/g)) respKeys.add(k[1]);
  }

  rows.push({
    route,
    method: String(method || 'GET').toUpperCase(),
    key,
    kind,
    line: atIdx !== null ? lineAt(elosSrc, atIdx) : null,
    blocked: !!blocked,
    constEmpty: /json\(\s*\[\s*\]\s*\)/.test(src) && src.length < 500,
    readTables: cl.reads,
    writeTables: cl.writes,
    views: [...new Set(directViews)],
    backend: [...new Set(directBackend)],
    chain: cl.chain.filter((c) => c.depth > 0),
    validation,
    responseKeys: [...respKeys].sort(),
    handlerLines: src.split('\n').length,
    note: note || null,
  });
}

// 1) ROUTES الثابتة — نستخرج كل مفتاح ثم جسمه
const routesObjAt = elosSrc.indexOf('const ROUTES = {');
const routesObjEnd = routesObjAt >= 0 ? matchBrace(elosSrc, elosSrc.indexOf('{', routesObjAt)) : -1;
if (routesObjAt < 0 || routesObjEnd < 0) throw new Error('ROUTES غير موجود');

for (const [route, spec] of Object.entries(require(`${SRC}/main/elos-db.js`).ROUTES)) {
  const keyAt = elosSrc.indexOf(`'${route}':`, routesObjAt);
  if (keyAt < 0 || keyAt > routesObjEnd) continue;
  const body = handlerBodyAt(keyAt);
  analyseRoute({
    route, key: route, method: spec.method || 'GET', kind: 'static',
    atIdx: keyAt, body, blocked: spec.blocked,
    note: spec.reason || spec.note || null,
  });
}

// 2) ROUTES_METHOD — أفعال إضافية على مسار مسجَّل
const rmAt = elosSrc.indexOf('const ROUTES_METHOD = {');
if (rmAt >= 0) {
  const rmEnd = matchBrace(elosSrc, elosSrc.indexOf('{', rmAt));
  const seg = elosSrc.slice(rmAt, rmEnd);
  for (const m of seg.matchAll(/'([A-Z]+)\s+([^']+)':\s*\{/g)) {
    const method = m[1]; const route = m[2];
    const at = rmAt + m.index;
    const body = handlerBodyAt(at);
    analyseRoute({
      route, key: `${method} ${route}`, method, kind: 'extra-method',
      atIdx: at, body, blocked: false,
    });
  }
}

// 3) DYNAMIC — المواصفات في DYNAMIC_ROUTES لا في ROUTES
const dynAt = elosSrc.indexOf('const DYNAMIC_ROUTES = {');
const dynEnd = dynAt >= 0 ? matchBrace(elosSrc, elosSrc.indexOf('{', dynAt)) : -1;
const dynMod = require(`${SRC}/main/elos-db.js`);
for (const d of dynMod.DYNAMIC) {
  // مفتاح `held-invoices/detail` يعيش في ROUTES، وما عداه في DYNAMIC_ROUTES
  const isRoutesKey = d.key === 'held-invoices/detail';
  const container = isRoutesKey ? 'ROUTES' : 'DYNAMIC_ROUTES';
  const base = isRoutesKey ? routesObjAt : dynAt;
  const keyAt = base >= 0 ? elosSrc.indexOf(`'${d.key}':`, base) : -1;
  const ok = keyAt >= 0 && (isRoutesKey ? keyAt < routesObjEnd : keyAt < dynEnd);
  const body = ok ? handlerBodyAt(keyAt) : null;
  const spec = (isRoutesKey ? dynMod.ROUTES[d.key] : null) || {};
  analyseRoute({
    route: d.re.source.replace(/^\^|\$$/g, ''),
    key: d.key, method: d.method, kind: 'dynamic',
    atIdx: ok ? keyAt : null, body,
    blocked: !!spec.blocked,
    note: ok ? null : `مفتاح ${d.key} غير موجود في ${container}`,
  });
}

rows.sort((a, b) => a.route.localeCompare(b.route) || a.method.localeCompare(b.method));

// ── ما يُكتب فعلًا في النظام كله (قياس مستقل عن المسارات) ───────────────
const globalWrites = new Set(); const globalReads = new Set();
for (const units of Object.values(unitsByFile)) {
  for (const u of units) {
    const f = facts(u);
    f.writes.forEach((x) => globalWrites.add(x));
    f.reads.forEach((x) => globalReads.add(x));
  }
}

const totals = {
  routes: rows.length,
  writing: rows.filter((r) => r.writeTables.length).length,
  blocked: rows.filter((r) => r.blocked).length,
  constEmpty: rows.filter((r) => r.constEmpty).length,
  withViews: rows.filter((r) => r.views.length).length,
  withBackend: rows.filter((r) => r.backend.length).length,
  withChain: rows.filter((r) => r.chain.length).length,
  schemaTables: SCHEMA_TABLES.size,
  runtimeTables: [...RUNTIME_TABLES].sort(),
  allTables: TABLES.size,
  writeTables: [...new Set(rows.flatMap((r) => r.writeTables))].sort(),
  readTables: [...new Set(rows.flatMap((r) => r.readTables))].sort(),
  globalWrites: [...globalWrites].sort(),
  globalReads: [...globalReads].sort(),
  globalWritesSchema: [...globalWrites].filter((t) => SCHEMA_TABLES.has(t)).sort(),
  globalWritesRuntime: [...globalWrites].filter((t) => RUNTIME_TABLES.has(t)).sort(),
  units: Object.values(unitsByFile).reduce((n, u) => n + u.length, 0),
};

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/new-functions.json`,
  JSON.stringify({ generatedAt: new Date().toISOString(), totals, rows }, null, 2));

console.log('مسارات الجديد المسجَّلة:', totals.routes);
console.log('منها كاتبة:', totals.writing, '| محجوبة:', totals.blocked, '| ردّ ثابت فارغ:', totals.constEmpty);
console.log('وحدات مُستخرجة:', totals.units);
console.log('جداول: مخطط الأصل', totals.schemaTables, '| وقت التشغيل', totals.runtimeTables.length, '| المجموع', totals.allTables);
console.log('جداول تُكتب عبر المسارات:', totals.writeTables.length);
console.log('  ', totals.writeTables.join(', '));
console.log('جداول تُكتب في الشيفرة كلها:', totals.globalWrites.length);
console.log('  من المخطط:', totals.globalWritesSchema.length, '→', totals.globalWritesSchema.join(', '));
console.log('  وقت التشغيل:', totals.globalWritesRuntime.length, '→', totals.globalWritesRuntime.join(', '));
console.log('جداول تُقرأ عبر المسارات:', totals.readTables.length);
