'use strict';
/**
 * Write-surface probe.
 *
 * For every write route the shipped UI actually calls, send the same minimal
 * POST to both backends on isolated databases and record the answer:
 *   ELOS  → 200 / 400 (validation) / 404 (no route)
 *   rebuilt → 200 / 400 / 501 (NOT_IMPLEMENTED)
 *
 * A 400 is still proof the route exists and is wired; a 501 is proof it does not.
 */
const fs = require('fs');
const path = require('path');
const ref = require('D:/temo/AUDIT/harness/lib/boot-ref');
const rebuilt = require('D:/temo/AUDIT/harness/lib/boot-new');

const OUT = 'D:/temo/AUDIT-PHASE-3';
const ROUTES = fs.readFileSync(path.join(OUT, 'source-traces/renderer-post-routes.tsv'), 'utf8')
  .split('\n').slice(1).map((l) => l.split('\t')[0]).filter(Boolean);

// never send a body to these: they wipe or re-key the whole shop
const DESTRUCTIVE = /^(clear-all-data|restore\/|license\/|users$|session-terminate|settings\/first-setup|users\/setup-admin|auth\/logout|session\/keepalive|auth\/verify$|auth\/verify-admin)/;

(async () => {
  const quiet = console.log;
  console.log = () => {};
  const A = ref.boot();
  const B = rebuilt.boot();
  await A.loginAsAdmin();
  await B.loginAsAdmin();
  console.log = quiet;

  const rows = [];
  for (const route of ROUTES) {
    if (DESTRUCTIVE.test(route)) { rows.push({ route, skipped: 'destructive' }); continue; }
    let a; let b;
    try { a = await A.call(route, { method: 'POST', body: {} }); } catch (e) { a = { status: 'THREW', json: { error: e.message } }; }
    try { b = await B.call(route, { method: 'POST', body: {} }); } catch (e) { b = { status: 'THREW', json: { error: e.message } }; }
    const msg = (x) => String((x.json && (x.json.error || x.json.message)) || '').slice(0, 90);
    rows.push({
      route,
      ref: a.status, refMsg: msg(a),
      new: b.status, newMsg: msg(b),
      verdict: b.status === 501 ? 'NOT IMPLEMENTED' : (a.status === 404 ? 'NEW ONLY' : (b.status === a.status ? 'SAME STATUS' : 'DIFFERENT')),
    });
  }

  fs.writeFileSync(path.join(OUT, 'requests', 'write-surface.json'), JSON.stringify(rows, null, 2));
  const counted = rows.filter((r) => !r.skipped);
  const by = counted.reduce((acc, r) => { acc[r.verdict] = (acc[r.verdict] || 0) + 1; return acc; }, {});
  console.log('write routes probed:', counted.length, JSON.stringify(by));
  for (const r of counted) {
    if (r.verdict !== 'SAME STATUS') console.log(`  ${r.route.padEnd(34)} ref=${String(r.ref).padEnd(4)} new=${String(r.new).padEnd(4)} ${r.verdict.padEnd(16)} ${r.newMsg.slice(0, 60)}`);
  }
  A.close(); B.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
