'use strict';
const { execSync } = require('child_process');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { ROUTES, ROUTES_METHOD, DYNAMIC } = require(path.join(ROOT, 'src', 'main', 'elos-db'));
const fs = require('fs');
const p = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-03-reconciliation/OPERATION-CLASSIFICATION.csv';
const t = fs.readFileSync(p, 'utf8');
const rows = []; let row = []; let f = ''; let q = false;
for (let i = 0; i < t.length; i++) {
  const c = t[i];
  if (q) { if (c === '"' && t[i + 1] === '"') { f += '"'; i++; } else if (c === '"') { q = false; } else f += c; }
  else if (c === '"') { q = true; } else if (c === ',') { row.push(f); f = ''; }
  else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (c !== '\r') { f += c; }
}
if (f || row.length) rows.push(row);
const h = rows[0];
const ix = (n) => h.indexOf(n);
function probeOf(route) {
  if (!/[\\^$*+?()[\]{}|]/.test(route)) return route.endsWith('/') ? `${route}0` : route;
  return route.replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/')
    .replace(/\\d\+|\(\\d\+\)|\[0-9\]\+/g, '0').replace(/\(\[\^\/\]\+\)|\[\^\/\]\+/g, 'x').replace(/\\\./g, '.');
}
function registered(route, method) {
  const m = String(method || 'GET').toUpperCase();
  const probe = probeOf(route);
  if (ROUTES_METHOD[`${m} ${probe}`]) return true;
  const fixed = ROUTES[probe] || ROUTES[route];
  if (fixed && fixed.method === m) return true;
  for (const d of DYNAMIC) { if (d.method === m && (d.re.test(probe) || d.re.test(`${route}0`))) return true; }
  return false;
}
const missing = [];
for (const r of rows.slice(1)) {
  const route = r[ix('Route')] || '';
  if (!route) continue;
  const kind = String(r[ix('Kind')] || '').trim();
  const disc = String(r[ix('Discriminator')] || '').trim();
  let probe = route;
  if (kind === 'prefix') {
    const ends = disc.startsWith('ends:') ? disc.slice(5) : '';
    probe = `${route}0${ends}`;
    if (registered(probe, r[ix('Method')])) continue;
  } else if (registered(route, r[ix('Method')])) continue;
  missing.push({ method: r[ix('Method')], route, keys: r[ix('Op Key')] });
}
const groups = new Map();
for (const m of missing) {
  const g = m.route.split(/[\/-]/)[0] || m.route;
  if (!groups.has(g)) groups.set(g, []);
  groups.get(g).push(m);
}
for (const [g, list] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`## ${g} (${list.length})`);
  for (const m of list) console.log(`  ${m.method} ${m.route}`);
}
console.log('TOTAL', missing.length);
