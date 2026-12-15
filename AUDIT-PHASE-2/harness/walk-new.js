'use strict';
/**
 * Walks the rebuilt app's screens in its real window and records, per screen:
 * heading, visible controls, empty/error states, console errors, screenshot.
 *
 * Usage: node harness/walk-new.js <route,route,...> [--shots]
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('D:/temo/temo-web/node_modules/playwright-core');
const { prepare } = require('./lib/session');

const APP = 'D:/temo/elos-app';
const OUT = 'D:/temo/AUDIT-PHASE-2';
const RESULT = path.join(OUT, 'evidence', 'screens-new.json');

async function goto(app, win, sid, route) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await app.evaluate(async ({ BrowserWindow }, { sid: s, hash }) => {
      const w = BrowserWindow.getAllWindows()[0];
      await w.webContents.executeJavaScript(`localStorage.setItem('sessionId', ${JSON.stringify(s)});`);
      await w.loadURL(`app://elos/app.html#${hash}`);
    }, { sid, hash: route });
    await win.waitForTimeout(1800);
    const len = await win.evaluate(() => document.body.innerText.length);
    if (len > 700) return true;
  }
  return false;
}


async function main() {
  const args = process.argv.slice(2);
  const routes = (args[0] || 'pos').split(',').map((s) => s.trim()).filter(Boolean);
  const wantShots = args.includes('--shots');

  const seed = prepare();
  const env = { ...process.env, ELOS_DATA_DIR: seed.data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: path.join(APP, 'node_modules/electron/dist/electron.exe'),
    args: ['.', `--user-data-dir=${seed.userDir}`],
    cwd: APP, env, timeout: 90000,
  });
  const logs = [];
  app.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  const win = await app.firstWindow({ timeout: 60000 });
  await win.waitForTimeout(1200);

  const out = fs.existsSync(RESULT) ? JSON.parse(fs.readFileSync(RESULT, 'utf8')) : {};

  for (const route of routes) {
    logs.length = 0;
    const loaded = await goto(app, win, seed.sessionId, route);
    out[route] = out[route] || {};
    out[route].contentLoaded = loaded;

    const facts = await win.evaluate(() => {
      const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
      const txt = (el) => (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
      const buttons = [...document.querySelectorAll('button, .btn, [role="button"]')].filter(vis).map(txt).filter(Boolean);
      const inputs = [...document.querySelectorAll('input, select, textarea')].filter(vis).map((e) => ({ id: e.id || null, type: e.type, ph: e.placeholder || null }));
      const heads = [...document.querySelectorAll('h1,h2,h3,.page-title,.title')].filter(vis).map(txt).slice(0, 6);
      const tables = [...document.querySelectorAll('table')].filter(vis).map((t) => ({ rows: t.rows.length, cols: t.rows[0] ? t.rows[0].cells.length : 0 }));
      const errish = [...document.querySelectorAll('.error, .alert, .toast, .empty, .empty-state, [class*="error"]')].filter(vis).map(txt).slice(0, 5);
      return {
        hash: location.hash, title: document.title,
        heads, buttons: buttons.slice(0, 12), buttonCount: buttons.length,
        inputs: inputs.slice(0, 10), tables, errish,
        text: document.body.innerText.slice(0, 500),
      };
    });

    out[route] = { ...facts, console: logs.slice(-8), at: new Date().toISOString() };
    if (wantShots) await win.screenshot({ path: path.join(OUT, 'shots', `new-${route}.png`) });
    console.log(`${route.padEnd(22)} ${facts.title.padEnd(28)} buttons=${facts.buttonCount} tables=${facts.tables.length} err=${facts.errish.length} console=${logs.length}`);
  }

  fs.writeFileSync(RESULT, JSON.stringify(out, null, 2));
  await app.close();
  process.exit(0);
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
