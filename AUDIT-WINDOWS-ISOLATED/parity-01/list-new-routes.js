'use strict';
const fs = require('fs');
const src = fs.readFileSync('D:/temo/elos-app/src/main/elos-db.js', 'utf8').split(/\r?\n/);
const rows = [];
let cur = null;
for (const l of src) {
  const k = l.match(/^\s{2}'([^']+)':\s*\{\s*$/);
  if (k) { cur = { r: k[1], m: 'GET' }; continue; }
  if (cur) {
    const mm = l.match(/^\s*method:\s*'(POST|PUT|DELETE|PATCH)'/);
    if (mm) { cur.m = mm[1]; rows.push(cur); cur = null; continue; }
    if (/^\s{2}\},?\s*$/.test(l)) { rows.push(cur); cur = null; }
  }
}
const byM = {};
rows.forEach((r) => { (byM[r.m] = byM[r.m] || []).push(r.r); });
for (const m of Object.keys(byM)) {
  console.log(`## ${m} (${byM[m].length})`);
  console.log(byM[m].join(' · '));
  console.log('');
}
fs.writeFileSync('D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01/new-routes.json', JSON.stringify(rows, null, 2));
console.log('total', rows.length);
