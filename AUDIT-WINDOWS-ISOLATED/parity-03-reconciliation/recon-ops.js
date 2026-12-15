'use strict';
/**
 * القائمة النهائية الموحّدة للعمليات.
 * = 514 صفًّا من parity-03 + 3 حرّاس أسقطهم الماسح القديم (sales,
 *   export-csv, repairs/open-day) = 517 زوجًا.
 * + العمليات التي تناديها الواجهة بلا حارس مقابل، مصنَّفة.
 */
const fs = require('fs');
const P1 = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';
const P3 = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-03';
const src = fs.readFileSync('D:/elos-full/db.js', 'utf8');

function maskSource(text) {
  const out = text.split('');
  let i = 0; const n = text.length; let state = 'code'; let quote = null;
  while (i < n) {
    const ch = text[i]; const nx = text[i + 1];
    if (state === 'code') {
      if (ch === '/' && nx === '/') { state = 'line'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (ch === '/' && nx === '*') { state = 'block'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { state = 'str'; quote = ch; i += 1; continue; }
      i += 1; continue;
    }
    if (state === 'line') { if (ch === '\n') { state = 'code'; i += 1; continue; } out[i] = ' '; i += 1; continue; }
    if (state === 'block') {
      if (ch === '*' && nx === '/') { out[i] = ' '; out[i + 1] = ' '; state = 'code'; i += 2; continue; }
      if (ch !== '\n') out[i] = ' '; i += 1; continue;
    }
    if (ch === '\\') { out[i] = ' '; if (i + 1 < n) out[i + 1] = ' '; i += 2; continue; }
    if (ch === quote) { state = 'code'; quote = null; i += 1; continue; }
    if (ch !== '\n') out[i] = ' ';
    i += 1;
  }
  return out.join('');
}
const clean = maskSource(src);
const lineAt = (idx) => src.slice(0, idx).split('\n').length;
function matchParen(t, o) { let d = 0; for (let i = o; i < t.length; i += 1) { if (t[i] === '(') d += 1; else if (t[i] === ')') { d -= 1; if (d === 0) return i; } } return -1; }
function matchBrace(t, o) { let d = 0; for (let i = o; i < t.length; i += 1) { if (t[i] === '{') d += 1; else if (t[i] === '}') { d -= 1; if (d === 0) return i; } } return -1; }

const SCHEMA = new Set([...fs.readFileSync('D:/temo/elos-app/src/db/schema/elos-schema.sql', 'utf8')
  .matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi)].map((m) => m[1].toLowerCase()));

function factsOf(line) {
  const at = src.indexOf('\n', src.split('\n').slice(0, line - 1).join('\n').length) + 1;
  const condStart = clean.indexOf('(', at);
  const condEnd = matchParen(clean, condStart);
  const braceOpen = clean.indexOf('{', condEnd);
  const braceEnd = matchBrace(clean, braceOpen);
  const body = braceEnd > 0 ? src.slice(braceOpen, braceEnd + 1) : '';
  const tables = new Set(); const writes = new Set();
  for (const m of body.matchAll(/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|FROM|JOIN)\s+([A-Za-z_][\w]*)/gi)) {
    const t = m[1].toLowerCase();
    if (SCHEMA.has(t)) tables.add(t);
  }
  for (const m of body.matchAll(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z_][\w]*)/gi)) writes.add(m[1].toLowerCase());
  for (const m of body.matchAll(/\bUPDATE\s+([A-Za-z_][\w]*)\s+SET\b/gi)) writes.add(m[1].toLowerCase());
  for (const m of body.matchAll(/\bDELETE\s+FROM\s+([A-Za-z_][\w]*)/gi)) writes.add(m[1].toLowerCase());
  const tx = /\.transaction\(|BEGIN IMMEDIATE/.test(body);
  return { tables: [...tables].sort(), writes: [...writes].sort(), lines: body.split('\n').length, tx };
}

const prev = require(`${P3}/original-functions.json`);
const ops = prev.rows.map((r, i) => ({ ...r, id: `O-${String(i + 1).padStart(3, '0')}`, added: false }));

const ADD = [
  { method: 'GET', route: 'sales', line: 5923 },
  { method: 'GET', route: 'export-csv', line: 17613 },
  { method: 'POST', route: 'repairs/open-day', line: 38774 },
];
for (const a of ADD) {
  const f = factsOf(a.line);
  ops.push({
    id: `O-${String(ops.length + 1).padStart(3, '0')}`,
    domain: a.route.startsWith('repairs') ? 'REPAIRS' : a.route === 'sales' ? 'SALES' : 'REPORTS',
    route: a.route, kind: 'exact', method: a.method, line: a.line, lines: f.lines,
    tables: f.tables, writes: f.writes, validators: [], internal: [],
    inTx: f.tx, hasRollback: false, added: true,
    guard: `if (route === '${a.route}')`,
  });
}

// فحص التكرار
const seen = new Set(); const dup = [];
for (const o of ops) {
  const k = `${o.kind}|${o.route}|${o.method}`;
  if (seen.has(k)) dup.push(k);
  seen.add(k);
}

const out = { generatedAt: new Date().toISOString(), total: ops.length, duplicates: dup, added: ADD, ops };
fs.writeFileSync('operations.json', JSON.stringify(out, null, 2));

console.log('العمليات النهائية:', ops.length, '| مضافة:', ADD.length, '| مكرّرة:', dup.length);
console.log('منها كاتبة:', ops.filter((o) => o.writes.length).length);
console.log('داخل معاملة:', ops.filter((o) => o.inTx).length);
const byKind = {}; for (const o of ops) byKind[o.kind] = (byKind[o.kind] || 0) + 1;
console.log('بالبوابة:', JSON.stringify(byKind));
