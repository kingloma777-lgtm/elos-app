'use strict';
/**
 * Screen walk over the rebuilt UI, reading the page frame (not the shell).
 * Usage: node harness/walk2.js "route1,route2" [--shots]
 */
const fs = require('fs');
const path = require('path');
const { launch, goto, facts, shot, OUT } = require('./lib/ui');

const RESULT = path.join(OUT, 'evidence', 'screens-new.json');

(async () => {
  const args = process.argv.slice(2);
  const routes = (args[0] || 'pos').split(',').map((s) => s.trim()).filter(Boolean);
  const wantShots = args.includes('--shots');
  const out = fs.existsSync(RESULT) ? JSON.parse(fs.readFileSync(RESULT, 'utf8')) : {};

  const { app, win, seed } = await launch();
  for (const route of routes) {
    const frame = await goto(app, win, seed.sessionId, route);
    if (!frame) { out[route] = { loaded: false }; console.log(`${route.padEnd(22)} NOT LOADED`); continue; }
    await win.waitForTimeout(1200);
    const f = await facts(frame);
    out[route] = { loaded: true, frameUrl: frame.url ? frame.url() : 'shell', ...f, at: new Date().toISOString() };
    if (wantShots) await shot(win, `new-${route}.png`);
    console.log(`${route.padEnd(22)} [${frame.url ? frame.url() : 'shell'} len=${(f.text||'').length}] rows=${String(f.rows).padEnd(3)} btns=${String(f.buttonCount).padEnd(3)} tables=${f.tables.length} err=${f.errish.length}  ${f.heads[0] || ''}`);
  }
  fs.writeFileSync(RESULT, JSON.stringify(out, null, 2));
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
