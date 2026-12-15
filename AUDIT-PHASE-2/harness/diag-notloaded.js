'use strict';
/** Why do some routes not render? Record the frame, its console, and a shot. */
const path = require('path');
const { launch, goto, shot, OUT } = require('./lib/ui');

(async () => {
  const routes = (process.argv[2] || 'marketing').split(',');
  const { app, win, seed, consoleLog } = await launch();
  const report = {};
  for (const route of routes) {
    consoleLog.length = 0;
    const frame = await goto(app, win, seed.sessionId, route);
    await win.waitForTimeout(3000);
    const frames = win.frames().map((f) => f.url());
    let body = null; let len = 0; let err = null;
    if (frame) {
      try {
        body = await frame.evaluate(() => document.body.innerText.slice(0, 300));
        len = body.length;
      } catch (e) { err = e.message.split('\n')[0]; }
    }
    report[route] = { frames, len, body, err, console: consoleLog.slice(-6) };
    await shot(win, `new-${route}-diag.png`);
    console.log(`\n== ${route}  len=${len}`);
    console.log('   frames:', frames.join(' | '));
    console.log('   body:', JSON.stringify((body || '').slice(0, 160)));
    if (consoleLog.length) console.log('   console:', consoleLog.slice(-4).join(' || ').slice(0, 400));
  }
  require('fs').writeFileSync(path.join(OUT, 'evidence', 'diag-notloaded.json'), JSON.stringify(report, null, 2));
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
