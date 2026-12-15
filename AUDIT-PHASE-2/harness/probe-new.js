'use strict';
/**
 * Phase 2 probe — can each system be driven through its real UI window?
 *
 * Launches the rebuilt app with Playwright's Electron support on an isolated
 * data dir, prints the window it lands on, and takes one screenshot.
 * Nothing inside the project is written: data goes to a temp dir.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('D:/temo/temo-web/node_modules/playwright-core');

const APP = 'D:/temo/elos-app';
const OUT = 'D:/temo/AUDIT-PHASE-2';

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-new-'));
  const data = path.join(root, 'data');
  const user = path.join(root, 'user');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(user, { recursive: true });

  const env = { ...process.env, ELOS_DATA_DIR: data, ELECTRON_ENABLE_LOGGING: '1' };
  delete env.ELECTRON_RUN_AS_NODE;

  const app = await _electron.launch({
    executablePath: path.join(APP, 'node_modules/electron/dist/electron.exe'),
    args: ['.', `--user-data-dir=${user}`],
    cwd: APP,
    env,
    timeout: 90000,
  });

  app.on('console', (m) => console.log('[console]', m.type(), m.text().slice(0, 200)));
  const win = await app.firstWindow({ timeout: 60000 });
  await win.waitForLoadState('domcontentloaded').catch(() => {});
  await win.waitForTimeout(3000);

  const info = {
    url: win.url(),
    title: await win.title(),
    bodyText: (await win.evaluate(() => document.body.innerText)).slice(0, 400),
    dataDir: data,
  };
  console.log(JSON.stringify(info, null, 2));
  await win.screenshot({ path: path.join(OUT, 'shots', 'probe-new.png'), fullPage: false });
  console.log('windows:', app.windows().length);

  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
