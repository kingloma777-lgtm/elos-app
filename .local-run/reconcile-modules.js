'use strict';
// Per-module breakdown of the route reconciliation. Reads the tool's own
// exported build() — no re-scanning, no invented numbers.
const tool = require('D:/temo/elos-app/tools/route-reconcile.js');

const { rows } = tool.build();

const byFile = new Map();
for (const r of rows) {
  const key = r.file || '(unknown)';
  if (!byFile.has(key)) byFile.set(key, { called: 0, reg: 0, unreg: 0, later: 0, blocked: 0, other: 0 });
  const m = byFile.get(key);
  m.called += 1;
  if (r.registered) m.reg += 1;
  else {
    m.unreg += 1;
    if (r.reason.code === 'later') m.later += 1;
    else if (r.reason.code === 'blocked') m.blocked += 1;
    else m.other += 1;
  }
}

const list = [...byFile.entries()].sort((a, b) => b[1].unreg - a[1].unreg || b[1].called - a[1].called);

const total = rows.length;
const reg = rows.filter((r) => r.registered).length;
console.log('TOTAL called :', total);
console.log('registered   :', reg);
console.log('unregistered :', total - reg);
console.log('calling files:', list.length);
console.log('');
console.log('| module (calling file) | called | registered | unregistered | not impl | external |');
console.log('|---|---|---|---|---|---|');
for (const [file, m] of list.slice(0, 24)) {
  console.log(`| \`${file}\` | ${m.called} | ${m.reg} | ${m.unreg} | ${m.later} | ${m.blocked} |`);
}
const rest = list.slice(24);
if (rest.length) {
  const s = rest.reduce((a, [, m]) => ({
    called: a.called + m.called, reg: a.reg + m.reg, unreg: a.unreg + m.unreg,
    later: a.later + m.later, blocked: a.blocked + m.blocked,
  }), { called: 0, reg: 0, unreg: 0, later: 0, blocked: 0 });
  console.log(`| *(${rest.length} more files)* | ${s.called} | ${s.reg} | ${s.unreg} | ${s.later} | ${s.blocked} |`);
}
