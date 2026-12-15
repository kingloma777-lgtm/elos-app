'use strict';
/**
 * الجرد الشامل لعمليات الخلفية عند الأصل — كل الملفات، كل الصيغ.
 *
 * لماذا ملف جديد: استخراج parity-01/03 كان (أ) على `db.js` وحده، و(ب) يقرأ
 * أول شرط فقط بعد `if (`. حالتان مثبتتان تجعلان العدد ناقصًا:
 *   · `db.js:4203` — شرط مركّب بـ`||` يحمل أربعة مسارات في سطر واحد.
 *   · `db/held-invoices.js` + `db/held-purchases.js` — سطح إرسال ثانٍ.
 *
 * التمييز: الحارس الذي يُرجع استجابة = عملية. الحارس الذي يُرجع `null` فقط =
 * بوابة تفويض، لا عملية.
 */
const fs = require('fs');
const path = require('path');
const ROOT = 'D:/elos-full';

function maskSource(text) {
  const out = text.split(''); let i = 0; const n = text.length; let state = 'code'; let quote = null;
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
function matchParen(t, o) { let d = 0; for (let i = o; i < t.length; i += 1) { if (t[i] === '(') d += 1; else if (t[i] === ')') { d -= 1; if (d === 0) return i; } } return -1; }
function matchBrace(t, o) { let d = 0; for (let i = o; i < t.length; i += 1) { if (t[i] === '{') d += 1; else if (t[i] === '}') { d -= 1; if (d === 0) return i; } } return -1; }

const FILES = ['db.js', ...fs.readdirSync(`${ROOT}/db`).filter((f) => f.endsWith('.js')).map((f) => `db/${f}`)];
const SCHEMA = new Set([...fs.readFileSync('D:/temo/elos-app/src/db/schema/elos-schema.sql', 'utf8')
  .matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?([A-Za-z_][A-Za-z0-9_]*)/gi)].map((m) => m[1].toLowerCase()));

const RESPONSE = /return\s+(?:json|err|okJson|fail|new Response|Response\.json)\s*\(/;

const found = [];
const gates = [];

for (const rel of FILES) {
  const src = fs.readFileSync(`${ROOT}/${rel}`, 'utf8');
  const clean = maskSource(src);
  const lineAt = (i) => src.slice(0, i).split('\n').length;

  const reIf = /\b(?:else\s+)?if\s*\(/g;
  for (const m of src.matchAll(reIf)) {
    const parenOpen = src.indexOf('(', m.index);
    const parenEnd = matchParen(clean, parenOpen);
    if (parenEnd < 0) continue;
    const cond = src.slice(parenOpen, parenEnd + 1);
    if (!/\broute\b/.test(cond)) continue;

    // كل المسندات داخل الشرط
    const preds = [];
    for (const x of cond.matchAll(/route\s*===?\s*'([^']+)'/g)) preds.push({ kind: 'exact', route: x[1] });
    for (const x of cond.matchAll(/route\.startsWith\(\s*'([^']+)'\s*\)/g)) preds.push({ kind: 'prefix', route: x[1] });
    for (const x of cond.matchAll(/route\.match\(\s*\/((?:\\.|[^/\n])+)\/[a-z]*\s*\)/g)) preds.push({ kind: 'regex', route: x[1].replace(/\\\//g, '/') });
    if (!preds.length) continue;

    const braceOpen = clean.indexOf('{', parenEnd);
    const hasBlock = braceOpen > 0 && braceOpen - parenEnd <= 8;
    let body = '';
    if (hasBlock) {
      const braceEnd = matchBrace(clean, braceOpen);
      body = braceEnd > 0 ? src.slice(braceOpen, braceEnd + 1) : '';
    } else {
      // حارس بلا جسم بلوك: `if (route === 'x') return json(…)` — الجسم
      // يمتدّ حتى فاصلة منقوطة على عمق صفر. بلا هذا كان يُصنَّف «بوابة»
      // فيسقط من الجرد (41 حارسًا في db.js).
      let d = 0; let end = -1;
      for (let i = parenEnd + 1; i < clean.length; i += 1) {
        const ch = clean[i];
        if (ch === '(' || ch === '[' || ch === '{') d += 1;
        else if (ch === ')' || ch === ']' || ch === '}') d -= 1;
        else if (ch === ';' && d === 0) { end = i; break; }
        else if (ch === '\n' && d === 0) { end = i; break; }
      }
      body = src.slice(parenEnd + 1, end > 0 ? end + 1 : parenEnd + 1);
    }
    const isHandler = RESPONSE.test(body);

    if (!isHandler) {
      gates.push({ file: rel, line: lineAt(m.index), cond: cond.replace(/\s+/g, ' ').slice(0, 120), preds: preds.map((p) => `${p.kind}:${p.route}`) });
      continue;
    }

    const methods = [...new Set([...`${cond}\n${body}`.matchAll(/(?:req\.method|\bm)\s*===?\s*'(GET|POST|PUT|DELETE|PATCH)'/gi)]
      .map((x) => x[1].toUpperCase()))];
    const suffixes = [...cond.matchAll(/(?:endsWith|includes)\(\s*'([^']+)'\s*\)/g)].map((x) => x[1]);

    const tables = new Set(); const writes = new Set();
    for (const t of body.matchAll(/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|FROM|JOIN)\s+([A-Za-z_][\w]*)/gi)) {
      const nm = t[1].toLowerCase(); if (SCHEMA.has(nm)) tables.add(nm);
    }
    for (const t of body.matchAll(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z_][\w]*)/gi)) writes.add(t[1].toLowerCase());
    for (const t of body.matchAll(/\bUPDATE\s+([A-Za-z_][\w]*)\s+SET\b/gi)) writes.add(t[1].toLowerCase());
    for (const t of body.matchAll(/\bDELETE\s+FROM\s+([A-Za-z_][\w]*)/gi)) writes.add(t[1].toLowerCase());

    for (const p of preds) {
      for (const method of (methods.length ? methods : ['GET'])) {
        found.push({
          file: rel, kind: p.kind, route: p.route,
          discriminator: suffixes.join('+'),
          method, line: lineAt(m.index),
          lines: body.split('\n').length,
          tables: [...tables].sort(), writes: [...writes].sort(),
          inTx: /\.transaction\(|BEGIN IMMEDIATE/.test(body),
        });
      }
    }
  }
}

const key = (o) => `${o.kind}|${o.route}|${o.discriminator}|${o.method}`;
const seen = new Map(); const dups = [];
for (const o of found) {
  const k = key(o);
  if (seen.has(k)) { dups.push({ key: k, first: seen.get(k).line, again: o.line, file: o.file }); continue; }
  seen.set(k, o);
}
const uniq = [...seen.values()];
uniq.forEach((o, i) => { o.id = `OP-${String(i + 1).padStart(3, '0')}`; });

fs.writeFileSync('all-ops.json', JSON.stringify({
  generatedAt: new Date().toISOString(),
  filesScanned: FILES.length,
  rawHandlerPredicates: found.length,
  duplicates: dups,
  gates: gates.length,
  total: uniq.length,
  ops: uniq,
}, null, 2));

const byFile = {};
for (const o of uniq) byFile[o.file] = (byFile[o.file] || 0) + 1;
console.log('ملفات ممسوحة:', FILES.length);
console.log('مسندات داخل معالجات (خام):', found.length);
console.log('بوابات تفويض (ليست عمليات):', gates.length);
console.log('تكرارات:', dups.length);
console.log('العمليات المتمايزة:', uniq.length);
console.log('بالبوابة:', JSON.stringify({ exact: uniq.filter((o) => o.kind === 'exact').length, prefix: uniq.filter((o) => o.kind === 'prefix').length, regex: uniq.filter((o) => o.kind === 'regex').length }));
console.log('كاتبة:', uniq.filter((o) => o.writes.length).length, '| ذرّية:', uniq.filter((o) => o.inTx).length);
console.log('بالملف:', JSON.stringify(byFile));
if (dups.length) for (const d of dups.slice(0, 10)) console.log('  تكرار:', d.key, d.file, d.first, '→', d.again);
