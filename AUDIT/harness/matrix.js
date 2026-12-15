'use strict';
/**
 * Route-level parity matrix.
 *
 * For every route the rebuilt system registers, call it on BOTH systems with the
 * same request and compare: HTTP status, JSON top-level shape (key → type), and
 * whether the shape agrees. Empty data is fine — the point is that the contract
 * the renderer reads is the same.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');
const { ROUTES, DYNAMIC } = require('D:/temo/elos-app/src/main/elos-db');

const OUT = path.join(__dirname, '..', 'evidence', 'matrix');
const ROUTES_WITH_ID = new Set(
  DYNAMIC.map((d) => d.key).filter(Boolean)
);

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function shape(value) {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const first = value[0];
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      return `[{${Object.keys(first).sort().map((k) => `${k}:${typeOf(first[k])}`).join(',')}}]`;
    }
    return `[${typeOf(first)}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${k}:${typeOf(value[k])}`).join(',')}}`;
  }
  return typeOf(value);
}

function keySet(value) {
  if (Array.isArray(value)) {
    if (!value.length || typeof value[0] !== 'object' || value[0] === null) return [];
    return Object.keys(value[0]).sort();
  }
  if (value && typeof value === 'object') return Object.keys(value).sort();
  return [];
}

function diffKeys(a, b) {
  const A = new Set(a); const B = new Set(b);
  return {
    missingInRebuilt: a.filter((k) => !B.has(k)),
    extraInRebuilt: b.filter((k) => !A.has(k)),
  };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  const quiet = console.log;
  console.log = () => {}; // silence the reference's chatty logger
  const sysRef = ref.boot();
  const sysNew = rebuilt.boot();
  await sysRef.loginAsAdmin();
  await sysNew.loginAsAdmin();
  console.log = quiet;

  const rows = [];
  const entries = Object.entries(ROUTES).map(([route, spec]) => ({ route, spec }));
  for (const { route, spec } of entries) {
    const method = (spec && spec.method) || 'GET';
    if (method !== 'GET') { rows.push({ route, method, skipped: 'write — covered by scenarios' }); continue; }
    if (ROUTES_WITH_ID.has(route)) { rows.push({ route, method, skipped: 'needs id' }); continue; }
    let a; let b;
    try { a = await sysRef.call(route, { method }); } catch (e) { a = { status: 'THREW', json: { __err: String(e.message) }, text: String(e.message) }; }
    try { b = await sysNew.call(route, { method }); } catch (e) { b = { status: 'THREW', json: { __err: String(e.message) }, text: String(e.message) }; }
    const sa = shape(a.json); const sb = shape(b.json);
    const ka = keySet(a.json); const kb = keySet(b.json);
    const dk = diffKeys(ka, kb);
    rows.push({
      route, method,
      refStatus: a.status, newStatus: b.status,
      refShape: sa, newShape: sb,
      sameStatus: a.status === b.status,
      sameShape: sa === sb,
      missingInRebuilt: dk.missingInRebuilt,
      extraInRebuilt: dk.extraInRebuilt,
      refBytes: (a.text || '').length,
      newBytes: (b.text || '').length,
    });
  }

  fs.writeFileSync(path.join(OUT, 'matrix.json'), JSON.stringify(rows, null, 2));

  const compared = rows.filter((r) => !r.skipped);
  const statusOk = compared.filter((r) => r.sameStatus).length;
  const shapeOk = compared.filter((r) => r.sameShape).length;
  const lines = [
    '| route | ref | new | same status | same shape | missing in rebuilt |',
    '|---|---|---|---|---|---|',
    ...compared.map((r) => `| \`${r.route}\` | ${r.refStatus} | ${r.newStatus} | ${r.sameStatus ? 'yes' : '**NO**'} | ${r.sameShape ? 'yes' : '**NO**'} | ${(r.missingInRebuilt || []).join(', ') || '—'} |`),
  ];
  fs.writeFileSync(path.join(OUT, 'matrix.md'), lines.join('\n'));

  console.log(`compared ${compared.length} GET routes · same status ${statusOk} · same shape ${shapeOk} · skipped ${rows.length - compared.length}`);
  for (const r of compared) {
    if (!r.sameStatus || !r.sameShape) {
      console.log(`  ✗ ${r.route}: ${r.refStatus}/${r.newStatus}  shape ${r.sameShape ? 'ok' : 'DIFF'}  missing=${(r.missingInRebuilt || []).join(',') || '-'}`);
    }
  }
  sysRef.close(); sysNew.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
