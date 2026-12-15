'use strict';
/**
 * Independent UI-level verification of the rebuilt ELOS app.
 * Drives the real Electron renderer over CDP; never edits project source.
 * Each SPA route is opened through the app's own router, then checked for
 * runtime exceptions, visible error text, "under construction" markers and
 * an actual rendered DOM. Screenshots are genuine renderer captures.
 */
const fs = require('fs');
const path = require('path');
const { attachTo, targets } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp');

const ROOT = 'D:/temo/elos-app';
const OUT = 'D:/temo/AUDIT-VERIFY';
const SHOTS = path.join(OUT, 'ui-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const src = fs.readFileSync(path.join(ROOT, 'src/renderer/spa/app.js'), 'utf8');
const routes = [...src.matchAll(/^    '([^']+)':\s*\{/gm)].map((m) => m[1]);
if (!routes.length) throw new Error('No routes extracted from spa/app.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safe = (s) => String(s).replace(/[^a-z0-9_-]/gi, '_');

(async () => {
  // Log in through their real login form if the app opened on login.html.
  const loginTarget = (await targets()).find((t) => /login\.html/.test(t.url));
  if (loginTarget) {
    const l = await attachTo((t) => /login\.html/.test(t.url), 20000);
    const submit = await l.evaluate(`(() => {
      const u = document.getElementById('usernameField');
      const p = document.getElementById('passwordField');
      const f = document.getElementById('usernameForm');
      if (!u || !p || !f) return 'no-form';
      u.value = 'owner'; p.value = 'owner-1234'; f.requestSubmit(); return 'submitted';
    })()`);
    process.stdout.write(`login=${submit}\n`);
    l.close();
    if (submit !== 'submitted') throw new Error('Login form not found');
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      await sleep(300);
      if ((await targets()).some((t) => /app\.html/.test(t.url))) { ready = true; break; }
    }
    if (!ready) throw new Error('Login did not reach app.html');
    await sleep(1500);
  }

  const c = await attachTo((t) => /app\.html/.test(t.url), 30000);
  await c.send('Log.enable');
  const before = c.events.length;
  const results = [];

  for (let i = 0; i < routes.length; i += 1) {
    const route = routes[i];
    const item = { route, index: i + 1 };
    try {
      const nav = await c.evaluate(`(() => {
        try {
          if (window.router && typeof window.router.navigate === 'function') {
            window.router.navigate(${JSON.stringify(route)}); return 'router';
          }
          location.hash = '#/' + ${JSON.stringify(route)}; return 'hash';
        } catch (e) { return 'ERR:' + (e && e.message); }
      })()`);
      item.navigation = nav;
      await sleep(900);

      item.state = await c.evaluate(`(() => {
        const f = document.querySelector('#page-iframe');
        let inner = null;
        try {
          if (f && f.contentDocument && f.contentDocument.body) {
            inner = {
              len: (f.contentDocument.body.innerText || '').trim().length,
              sample: (f.contentDocument.body.innerText || '').trim().slice(0, 180),
              title: f.contentDocument.title || null
            };
          }
        } catch (e) { inner = { error: String(e && e.message) }; }
        const txt = (document.body && document.body.innerText) || '';
        const errs = Array.from(document.querySelectorAll(
          '[class*="error"],[class*="Error"],[role="alert"],.toast,.notification'
        )).filter((e) => e.offsetParent !== null)
          .map((e) => (e.innerText || '').trim().slice(0, 160)).filter(Boolean).slice(0, 8);
        return {
          hash: location.hash,
          bodyLen: txt.trim().length,
          bodySample: txt.trim().slice(0, 180),
          iframe: inner,
          visibleErrors: errs,
          underConstruction: /قيد التنفيذ|not implemented|غير متاح/.test(txt)
        };
      })()`);

      const shot = path.join(SHOTS, `${String(i + 1).padStart(2, '0')}-${safe(route)}.png`);
      await c.send('Page.bringToFront');
      await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await c.screenshot(shot);
      item.screenshot = shot;
      item.status = 'CAPTURED';
    } catch (e) {
      item.status = 'ERROR';
      item.error = String(e && e.message || e);
    }
    results.push(item);
    process.stdout.write(`${item.status} ${item.route} body=${item.state?.bodyLen ?? '-'} iframe=${item.state?.iframe?.len ?? '-'}\n`);
  }

  const newEvents = c.events.slice(before).filter((e) =>
    e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded');
  const exceptions = newEvents.filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => {
      const d = e.params.exceptionDetails || {};
      return {
        text: d.text || null,
        description: d.exception && d.exception.description ? d.exception.description.slice(0, 600) : null,
        url: d.url || null,
        line: d.lineNumber || null
      };
    });
  const logErrors = newEvents.filter((e) => e.method === 'Log.entryAdded' && e.params.entry.level === 'error')
    .map((e) => ({ text: String(e.params.entry.text || '').slice(0, 400), url: e.params.entry.url || null }));

  const report = {
    generatedAt: new Date().toISOString(),
    routesInRegistry: routes.length,
    captured: results.filter((r) => r.status === 'CAPTURED').length,
    errors: results.filter((r) => r.status === 'ERROR').length,
    underConstructionRoutes: results.filter((r) => r.state && r.state.underConstruction).map((r) => r.route),
    routesWithVisibleErrors: results.filter((r) => r.state && r.state.visibleErrors.length).map((r) => ({ route: r.route, errors: r.state.visibleErrors })),
    runtimeExceptions: exceptions,
    consoleErrors: logErrors,
    results
  };
  fs.writeFileSync(path.join(OUT, 'ui-verification.json'), JSON.stringify(report, null, 2));
  process.stdout.write(`DONE routes=${report.routesInRegistry} captured=${report.captured} errors=${report.errors} exceptions=${exceptions.length} consoleErrors=${logErrors.length}\n`);
  c.close();
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
