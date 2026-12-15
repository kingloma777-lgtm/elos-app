'use strict';
/** Focused verification that Tajawal loads from app://assets without CORS errors. */
const fs = require('fs');
const path = require('path');
const { attachTo, targets } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp');
const OUT = 'D:/temo/AUDIT-VERIFY';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const login = (await targets()).find((t) => /login\.html/.test(t.url));
  if (login) {
    const l = await attachTo((t) => /login\.html/.test(t.url), 20000);
    await l.evaluate(`(() => {
      const u = document.getElementById('usernameField'), p = document.getElementById('passwordField'), f = document.getElementById('usernameForm');
      u.value = 'owner'; p.value = 'owner-1234'; f.requestSubmit(); return true;
    })()`);
    l.close();
    for (let i = 0; i < 60; i += 1) {
      await sleep(300);
      if ((await targets()).some((t) => /app\.html/.test(t.url))) break;
    }
    await sleep(1200);
  }
  const c = await attachTo((t) => /app\.html/.test(t.url), 30000);
  await c.send('Log.enable');
  await c.send('Runtime.enable');
  const marks = c.events.length;
  await c.evaluate("window.router.navigate('repairs')");
  await sleep(2500);
  await c.evaluate("window.router.navigate('home')");
  await sleep(1800);

  const font = await c.evaluate(`(() => {
    const f = document.querySelector('#page-iframe');
    let frame = null;
    try { if (f && f.contentDocument) frame = f.contentDocument.fonts.check('16px Tajawal'); } catch (e) { frame = String(e.message); }
    return { main: document.fonts.check('16px Tajawal'), frame, ready: document.fonts.status };
  })()`);
  const errors = c.events.slice(marks).filter((e) => e.method === 'Log.entryAdded' && e.params.entry.level === 'error')
    .map((e) => ({ text: String(e.params.entry.text || '').slice(0, 200), url: e.params.entry.url || null }));
  const cors = errors.filter((e) => /CORS|font/i.test(e.text) || /woff2/.test(e.url || ''));
  const result = { generatedAt: new Date().toISOString(), font, totalErrors: errors.length, corsErrors: cors, allErrors: errors.slice(0, 20) };
  fs.writeFileSync(path.join(OUT, 'font-check.json'), JSON.stringify(result, null, 2));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  c.close();
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
