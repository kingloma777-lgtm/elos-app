'use strict';
/**
 * Reaches the rebuilt app's shell on an isolated data dir.
 *
 * The licence window is the product's entry gate; it is NOT bypassed silently —
 * it is reported as a defect (UI-001) with its own screenshots. To audit the
 * screens behind it, the window is moved to `app.html` the same way the
 * project's own `--capture-login` entry does: put the session id in
 * localStorage, then loadURL from the main process.
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('D:/temo/temo-web/node_modules/playwright-core');
const { prepare } = require('./lib/session');

const APP = 'D:/temo/elos-app';
const OUT = 'D:/temo/AUDIT-PHASE-2';

async function open({ route = 'pos', screenshot = null, settle = 2500 } = {}) {
  const seed = prepare();
  const env = { ...process.env, ELOS_DATA_DIR: seed.data };
  delete env.ELECTRON_RUN_AS_NODE;

  const app = await _electron.launch({
    executablePath: path.join(APP, 'node_modules/electron/dist/electron.exe'),
    args: ['.', `--user-data-dir=${seed.userDir}`],
    cwd: APP, env, timeout: 90000,
  });
  const console_ = [];
  app.on('console', (m) => console_.push(`${m.type()}: ${m.text()}`));
  app.on('page', (p) => p.on('console', (m) => console_.push(`${m.type()}: ${m.text()}`)));

  const win = await app.firstWindow({ timeout: 60000 });
  await win.waitForTimeout(1500);

  await app.evaluate(async ({ BrowserWindow }, { sid, hash }) => {
    const w = BrowserWindow.getAllWindows()[0];
    await w.webContents.executeJavaScript(`localStorage.setItem('sessionId', ${JSON.stringify(sid)}); localStorage.setItem('currentUser', JSON.stringify({ id: 1, username: 'AUDITOR', role: 'admin' }));`);
    await w.loadURL(`app://elos/app.html#${hash}`);
  }, { sid: seed.sessionId, hash: route });

  await win.waitForTimeout(settle);

  const info = {
    url: win.url(),
    title: await win.title(),
    body: (await win.evaluate(() => document.body.innerText)).slice(0, 800),
    console: console_.slice(-30),
  };
  if (screenshot) await win.screenshot({ path: path.join(OUT, 'shots', screenshot) });

  return { app, win, seed, info, logs: console_ };
}

module.exports = { open };

if (require.main === module) {
  (async () => {
    const { app, info } = await open({ route: process.argv[2] || 'pos', screenshot: 'new-shell.png' });
    console.log(JSON.stringify(info, null, 2));
    await app.close();
    process.exit(0);
  })().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
}
