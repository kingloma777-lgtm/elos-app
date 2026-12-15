'use strict';
/**
 * Generic interaction probe: open a route, click something, dump what appeared.
 * Usage: node harness/click.js <route> "<button text>" [shotName]
 */
const path = require('path');
const { _electron } = require('D:/temo/temo-web/node_modules/playwright-core');
const { prepare } = require('./lib/session');

const APP = 'D:/temo/elos-app';
const OUT = 'D:/temo/AUDIT-PHASE-2';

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


(async () => {
  const [route, label, shot] = process.argv.slice(2);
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
  const loaded = await goto(app, win, seed.sessionId, route);
  console.log('content loaded:', loaded);

  const btn = win.locator('button, .btn, [role="button"]').filter({ hasText: label }).first();
  console.log('matches:', await win.locator('button, .btn, [role="button"]').filter({ hasText: label }).count());
  await btn.click({ timeout: 8000 }).catch((e) => console.log('click failed:', e.message.split('\n')[0]));
  await win.waitForTimeout(2000);

  const dump = await win.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
    const txt = (el) => (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    const modal = [...document.querySelectorAll('.modal, [class*="modal"], dialog, .drawer, [class*="panel"]')].filter(vis);
    return {
      visibleModals: modal.length,
      modalText: modal.length ? txt(modal[modal.length - 1]).slice(0, 400) : null,
      inputs: [...document.querySelectorAll('input, select, textarea')].filter(vis).map((e) => ({ id: e.id || null, name: e.name || null, type: e.type, ph: e.placeholder || null, val: e.value ? String(e.value).slice(0, 30) : null })),
      buttons: [...document.querySelectorAll('button, .btn')].filter(vis).map(txt).filter(Boolean).slice(0, 20),
      body: document.body.innerText.slice(0, 600),
    };
  });
  console.log(JSON.stringify(dump, null, 1));
  console.log('console:', logs.slice(-6).join(' | '));
  if (shot) await win.screenshot({ path: path.join(OUT, 'shots', shot) });
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
