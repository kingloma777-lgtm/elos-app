'use strict';
/**
 * Which write routes does the reference UI actually call?
 * Scans the shipped renderer for `fetch('elos-db://X', {... method:'POST' ...})`
 * and reports the route plus the file that calls it.
 */
const fs = require('fs');
const path = require('path');

const R = 'D:/elos-full/renderer';
const found = new Map();

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'libs') walk(p); continue; }
    if (!e.name.endsWith('.js')) continue;
    const src = fs.readFileSync(p, 'utf8');
    const re = /fetch\(\s*[`'"](?:elos-db:\/\/)?([a-z0-9\-\/]+)[`'"]\s*,\s*\{[\s\S]{0,200}?method:\s*['"]POST['"]/gi;
    let m;
    while ((m = re.exec(src))) {
      const r = m[1];
      if (!found.has(r)) found.set(r, path.basename(p));
    }
  }
}
walk(R);

const rows = [...found.entries()].sort((a, b) => a[0].localeCompare(b[0]));
console.log('POST routes called by the renderer:', rows.length);
for (const [r, f] of rows) console.log(`${r}\t${f}`);
fs.writeFileSync('D:/temo/AUDIT-PHASE-3/source-traces/renderer-post-routes.tsv',
  'route\tfirst-caller\n' + rows.map(([r, f]) => `${r}\t${f}`).join('\n'));
