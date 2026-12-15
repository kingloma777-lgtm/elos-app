'use strict';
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
const arg = process.argv[2] || 'repair';
for (const r of rows.slice(1)) {
  const route = r[ix('Route')] || '';
  if (new RegExp(arg, 'i').test(route)) {
    console.log([r[ix('Method')], route, r[ix('Parity-03 Status')], r[ix('Op Key')], r[ix('Kind')], r[ix('Discriminator')]].join(' | '));
  }
}
