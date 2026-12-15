'use strict';
/**
 * Phase 2 — screen inventory.
 *
 * The rebuilt app ships the reference's renderer files. So the interesting
 * question is not "does the screen exist" but "can the screen do its job":
 * every screen is scored by the routes its own code calls, and whether those
 * routes exist in the rebuilt backend.
 *
 * Evidence per screen:
 *   - sha256 of the HTML in both trees (visual identity, measured not assumed)
 *   - routes called by the screen's own JS/HTML (three detectors, same as t74)
 *   - of those: registered / not registered / blocked on an external service
 *   - write routes it needs: registered or not  → decides "read-only" vs "full"
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REF_RENDERER = 'D:/elos-full/renderer';
const NEW_RENDERER = 'D:/temo/elos-app/src/renderer';
const OUT = path.join(__dirname, '..', 'evidence', 'screens');

const { isRegistered, ROUTES } = require('D:/temo/elos-app/src/main/elos-db');
const mw = require('D:/elos-full/db/middleware.js');

function actionOf(route) {
  try {
    const e = typeof mw.getRouteAuthz === 'function' ? mw.getRouteAuthz(route) : null;
    if (!e) return null;
    const r = e.requires && e.requires[0];
    return r && r.action ? r.action : null;
  } catch (_e) { return null; }
}

const EXTERNAL = [
  [/^api\/network\//, 'network'], [/^cloud-backup\//, 'cloud backup'],
  [/^branch-sync\//, 'cloud sync'], [/^sync\//, 'cloud sync'], [/^api\/sync\//, 'cloud sync'],
  [/^license/, 'licensing'], [/^update-/, 'updater'], [/^wa-/, 'whatsapp'],
  [/^whatsapp\//, 'whatsapp'], [/^branch-requests\//, 'branch requests'],
  [/^mobile-/, 'mobile bridge'], [/^email\//, 'email'],
];
const NOT_A_ROUTE = [[/^print/, 'print'], [/^receipt\//, 'print']];

function classify(route) {
  if (isRegistered(route)) return 'registered';
  for (const [re, name] of EXTERNAL) if (re.test(route)) return `blocked:${name}`;
  for (const [re, name] of NOT_A_ROUTE) if (re.test(route)) return `not-a-route:${name}`;
  return 'missing';
}

function routesIn(src) {
  const found = new Set();
  for (const line of src.split('\n')) {
    for (const m of line.matchAll(/\bfetch\s*\(\s*([`'"])([^`'"]*)\1/g)) {
      const db = /^elos-db:\/\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/i.exec(m[2]);
      if (db) found.add(db[1]);
      const viaBase = /^\$\{[^}]*\}\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/i.exec(m[2]);
      if (viaBase) found.add(viaBase[1]);
    }
    for (const m of line.matchAll(/['"`]elos-db:\/\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/gi)) found.add(m[1]);
    for (const m of line.matchAll(/\b(?:api|apiFn|req|request)\(\s*['"`]([a-z0-9-]+(?:\/[a-z0-9-]+)*)(?:\?[^'"`]*)?['"`]/gi)) found.add(m[1]);
  }
  return found;
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

fs.mkdirSync(OUT, { recursive: true });
const html = fs.readdirSync(REF_RENDERER).filter((f) => f.endsWith('.html')).sort();
const rows = [];

for (const file of html) {
  const base = file.replace(/\.html$/, '');
  const refBuf = fs.readFileSync(path.join(REF_RENDERER, file));
  const newPath = path.join(NEW_RENDERER, file);
  const existsNew = fs.existsSync(newPath);
  const sameBytes = existsNew && sha(refBuf) === sha(fs.readFileSync(newPath));

  // this screen's own code: <base>.html, <base>.js and <base>-*.js
  const related = fs.readdirSync(REF_RENDERER)
    .filter((f) => f === file || f === `${base}.js` || (f.startsWith(`${base}-`) && f.endsWith('.js')));
  const routes = new Set();
  for (const f of related) for (const r of routesIn(fs.readFileSync(path.join(REF_RENDERER, f), 'utf8'))) routes.add(r);

  const detail = [...routes].sort().map((r) => ({
    route: r,
    kind: classify(r),
    action: actionOf(r) || (ROUTES[r] ? (ROUTES[r].method === 'GET' ? 'read' : 'write') : null),
  }));
  const writes = detail.filter((d) => d.action === 'write' || d.action === 'delete');
  const missing = detail.filter((d) => d.kind === 'missing');
  const missingWrites = missing.filter((d) => d.action === 'write' || d.action === 'delete');
  const blocked = detail.filter((d) => d.kind.startsWith('blocked:'));
  const registered = detail.filter((d) => d.kind === 'registered');

  let verdict;
  if (!existsNew) verdict = 'screen absent';
  else if (detail.length === 0) verdict = 'no data calls (static/IPC)';
  else if (missing.length === 0 && blocked.length === 0 && registered.length === detail.length) verdict = 'full';
  else if (registered.length === 0) verdict = 'dead';
  else if (missingWrites.length > 0) verdict = 'read-only';
  else if (blocked.length && missing.length === 0) verdict = 'blocked only';
  else verdict = 'partial read';

  rows.push({
    screen: base, file, existsInRebuilt: existsNew, identicalBytes: sameBytes,
    routes: detail.length, registered: registered.length, missing: missing.length,
    blocked: blocked.length, writeRoutes: writes.length, missingWrites: missingWrites.length,
    verdict,
    missingList: missing.map((m) => `${m.route}${m.action ? `(${m.action})` : ''}`),
  });
}

fs.writeFileSync(path.join(OUT, 'screens.json'), JSON.stringify(rows, null, 2));
const counts = rows.reduce((acc, r) => { acc[r.verdict] = (acc[r.verdict] || 0) + 1; return acc; }, {});
const md = [
  `| # | screen | same file | routes | registered | missing | writes | missing writes | verdict |`,
  `|---|---|---|---|---|---|---|---|---|`,
  ...rows.map((r, i) => `| ${i + 1} | \`${r.screen}\` | ${r.identicalBytes ? 'yes' : (r.existsInRebuilt ? 'no' : 'absent')} | ${r.routes} | ${r.registered} | ${r.missing} | ${r.writeRoutes} | ${r.missingWrites} | ${r.verdict} |`),
];
fs.writeFileSync(path.join(OUT, 'screens.md'), md.join('\n'));
console.log(JSON.stringify(counts, null, 2));
for (const r of rows) console.log(`${r.verdict.padEnd(14)} ${r.screen.padEnd(26)} routes=${r.routes} reg=${r.registered} miss=${r.missing} writes=${r.writeRoutes} missW=${r.missingWrites}${r.identicalBytes ? '' : '  [FILE DIFF]'}`);
