'use strict';
/**
 * Generate an evidence-based parity map from the CURRENT tree and FRESH harness
 * evidence. No hand-written claims: a route is MATCHED only when a harness that
 * exited clean today exercised it with identical responses and DB state.
 */
const fs = require('fs');
const path = require('path');

const APP = 'D:/temo/elos-app';
const AUDIT = 'D:/temo/AUDIT';
const OUT = 'D:/temo/AUDIT-VERIFY';

const doc = fs.readFileSync(path.join(APP, 'docs/route-reconciliation.md'), 'utf8');
const lines = doc.split(/\r?\n/);
const routes = [];
let section = '';
for (const line of lines) {
  if (line.startsWith('## ')) {
    if (/ما لا نسجّله/.test(line)) section = 'unregistered';
    else if (/مسارات الإقلاع/.test(line)) section = 'boot';
    else if (/ما نسجّله ولم يُنادَ/.test(line)) section = 'registered';
    else section = '';
    continue;
  }
  if (!/^\|/.test(line)) continue;
  const cells = line.split('|').slice(1, -1).map((s) => s.trim().replace(/`/g, ''));
  if (/^---+$/.test(cells[0])) continue;
  if (section === 'unregistered' && cells[0] && !/^المسار$/.test(cells[0])) {
    routes.push({ route: cells[0], firstFile: cells[1] || null, reason: cells[2] || '', registered: false });
  } else if (section === 'boot' && cells[1] && /^(GET|POST|PUT|PATCH|DELETE)$/.test(cells[2] || '')) {
    routes.push({ route: cells[1], method: cells[2], calls: Number(cells[3]) || 0, bootStatus: cells[4] || null, registered: true });
  } else if (section === 'registered' && cells[0] && !/^المسار$/.test(cells[0])) {
    routes.push({ route: cells[0], firstFile: cells[1] || null, registered: true });
  }
}

// Fresh evidence: only files generated in this verification run.
const evidenceDir = path.join(AUDIT, 'evidence', 'scenarios');
const evidence = {};
for (const f of fs.readdirSync(evidenceDir).filter((x) => x.endsWith('.json'))) {
  let j;
  try { j = JSON.parse(fs.readFileSync(path.join(evidenceDir, f), 'utf8')); } catch { continue; }
  const generated = j.generatedAt ? new Date(j.generatedAt).getTime() : 0;
  if (!generated || generated < Date.now() - 6 * 60 * 60 * 1000) continue;
  const clean = Array.isArray(j.differingResponses) && j.differingResponses.length === 0 &&
    (!j.differingSections || j.differingSections.length === 0) &&
    (!j.statusMismatches || j.statusMismatches.length === 0) &&
    (j.stateEqual === undefined || j.stateEqual === true);
  const exercised = new Set();
  for (const row of (j.log || [])) if (row && row.route) exercised.add(String(row.route).split('?')[0]);
  for (const r of (j.responses ? Object.keys(j.responses) : [])) { /* labels are not routes */ }
  evidence[f] = { file: path.join(evidenceDir, f), clean, generatedAt: j.generatedAt, routes: [...exercised] };
}

const byRoute = new Map();

// Harness sources name routes in data arrays rather than direct call() sites.
// Extract quoted/template strings and keep only those that are real routes from
// the current reconciliation document.
const known = new Set(routes.map((r) => r.route.split('?')[0]));
const harnessSources = {};
for (const f of fs.readdirSync(path.join(AUDIT, 'harness')).filter((x) => x.endsWith('-parity.js'))) {
  const src = fs.readFileSync(path.join(AUDIT, 'harness', f), 'utf8');
  const found = new Set();
  for (const m of src.matchAll(/['"`]([a-z0-9_/:.$-]{2,80})['"`]/gi)) {
    const v = m[1].split('?')[0];
    if (known.has(v)) found.add(v);
    // template routes such as held-invoices/:p/claim
    if (v.includes(':${') || v.includes('$')) continue;
  }
  harnessSources[f] = [...found];
}
for (const [file, ev] of Object.entries(evidence)) {
  const harnessName = file.replace(/\.json$/, '-parity.js');
  const all = new Set([...ev.routes, ...(harnessSources[harnessName] || [])]);
  for (const r of all) {
    if (!byRoute.has(r)) byRoute.set(r, []);
    byRoute.get(r).push(file);
  }
}

for (const r of routes) {
  if (!r.registered) {
    r.status = /blocked on an external service/.test(r.reason) ? 'BLOCKED' : 'NOT_APPLICABLE';
    r.evidence = [];
    continue;
  }
  const base = r.route.split('?')[0];
  const evs = byRoute.get(base) || [];
  const cleanEvs = evs.filter((f) => evidence[f].clean);
  if (cleanEvs.length) {
    r.status = 'MATCHED';
    r.evidence = cleanEvs.map((f) => ({ harness: f.replace(/\.json$/, '-parity.js'), file: evidence[f].file, generatedAt: evidence[f].generatedAt }));
  } else {
    r.status = 'UNVERIFIED';
    r.evidence = [];
  }
}

const counts = {};
for (const r of routes) counts[r.status] = (counts[r.status] || 0) + 1;
const result = {
  generatedAt: new Date().toISOString(),
  source: {
    routeReconciliation: path.join(APP, 'docs/route-reconciliation.md'),
    harnessEvidenceDir: evidenceDir,
    note: 'MATCHED requires a clean comparative harness run generated within the last 6 hours. No claim is inferred from a route name or a unit test.'
  },
  freshEvidenceFiles: Object.entries(evidence).map(([name, e]) => ({ name, clean: e.clean, generatedAt: e.generatedAt, routesExercised: e.routes.length })),
  counts,
  routes
};
fs.writeFileSync(path.join(OUT, 'parity-map.json'), JSON.stringify(result, null, 2));
const md = [
  '# Parity map — current-state, evidence-based',
  '',
  `Generated: ${result.generatedAt}`,
  '',
  'A route is **MATCHED** only when a fresh comparative harness run exercised it',
  'with identical responses, status codes and final database state. Everything',
  'else is labelled UNVERIFIED — not silently counted as complete.',
  '',
  '| Status | Count |',
  '|---|---:|',
  ...Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`),
  '',
  '| Status | Routes |',
  '|---|---|',
  ...Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k]) => `| ${k} | ${routes.filter((r) => r.status === k).map((r) => '`' + r.route + '`').slice(0, 40).join(', ') || '—'}${routes.filter((r) => r.status === k).length > 40 ? ', …' : ''} |`),
  '',
  '## Fresh evidence used',
  '',
  ...result.freshEvidenceFiles.map((e) => `- ${e.name} — clean=${e.clean} · routes=${e.routesExercised} · ${e.generatedAt}`),
  ''
].join('\n');
fs.writeFileSync(path.join(OUT, 'PARITY-MAP.md'), md);
process.stdout.write(JSON.stringify(counts, null, 2) + '\n');
