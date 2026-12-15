'use strict';
/**
 * UI driver for the rebuilt app.
 *
 * The shell (`app.html`) renders every screen inside `<iframe name="page-iframe">`,
 * so all queries and clicks must go through that frame — querying the top
 * document only ever sees the chrome (this cost a wrong first reading: a screen
 * looked empty while it was fully rendered in the frame).
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('D:/temo/temo-web/node_modules/playwright-core');
const { prepare } = require('./session');

const APP = 'D:/temo/elos-app';
const OUT = 'D:/temo/AUDIT-PHASE-2';

async function launch() {
  const seed = prepare();
  const env = { ...process.env, ELOS_DATA_DIR: seed.data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: path.join(APP, 'node_modules/electron/dist/electron.exe'),
    args: ['.', `--user-data-dir=${seed.userDir}`],
    cwd: APP, env, timeout: 90000,
  });
  const consoleLog = [];
  app.on('console', (m) => consoleLog.push(`${m.type()}: ${m.text()}`));
  const win = await app.firstWindow({ timeout: 60000 });
  await win.waitForTimeout(1000);
  return { app, win, seed, consoleLog };
}

/**
 * Navigate to a screen and return whatever actually holds its content.
 *
 * Some screens render inside `<iframe name="page-iframe">`; others are injected
 * into the shell document itself. Picking by "which body has the most text"
 * avoids reading an empty shell and calling a working screen broken.
 */
async function goto(app, win, sid, route) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await app.evaluate(async ({ BrowserWindow }, { sid: s, hash }) => {
      const w = BrowserWindow.getAllWindows()[0];
      await w.webContents.executeJavaScript(`localStorage.setItem('sessionId', ${JSON.stringify(s)});`);
      await w.loadURL(`app://elos/app.html#${hash}`);
    }, { sid, hash: route });
    await win.waitForTimeout(2400);

    // only the shell itself and the named page frame; pos.html runs hidden in a
    // 1x1 frame and would otherwise win on text length while showing nothing
    const candidates = [win, ...win.frames().filter((f) => f.name() === 'page-iframe')];
    let best = null; let bestLen = 0;
    for (const c of candidates) {
      const len = await c.evaluate(() => document.body.innerText.length).catch(() => 0);
      // a screen is only "content" if it is bigger than the shell chrome (~350 chars)
      if (len > bestLen && len > 420) { best = c; bestLen = len; }
    }
    if (best) return best;
  }
  return null;
}

async function facts(frame) {
  return frame.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
    const txt = (el) => (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    const buttons = [...document.querySelectorAll('button, .btn, [role="button"], a.btn')].filter(vis).map(txt).filter(Boolean);
    const inputs = [...document.querySelectorAll('input, select, textarea')].filter(vis).map((e) => ({ id: e.id || null, type: e.type, ph: e.placeholder || null }));
    const tables = [...document.querySelectorAll('table')].filter(vis).map((t) => ({ rows: t.rows.length, cols: t.rows[0] ? t.rows[0].cells.length : 0 }));
    const heads = [...document.querySelectorAll('h1,h2,h3,.page-title,.title')].filter(vis).map(txt).slice(0, 5);
    const errish = [...document.querySelectorAll('.error,.alert,.toast,.empty,.empty-state,[class*="error"],[class*="empty"]')].filter(vis).map(txt).slice(0, 6);
    const rows = [...document.querySelectorAll('tbody tr')].filter(vis).length;
    return { heads, buttons: buttons.slice(0, 14), buttonCount: buttons.length, inputs: inputs.slice(0, 12), tables, rows, errish, text: document.body.innerText.slice(0, 700) };
  });
}

async function shot(win, name) {
  fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
  await win.screenshot({ path: path.join(OUT, 'shots', name) });
}

module.exports = { launch, goto, facts, shot, OUT };
