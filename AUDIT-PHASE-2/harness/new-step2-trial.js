'use strict';
/**
 * Step 2: start the 7-day trial on the rebuilt app and see where it lands.
 * The phone number is test data. The licence server in config/licence.json is
 * http://127.0.0.1:3000 (not running) — the outcome of that is itself a finding.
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
  fs.writeFileSync(path.join(OUT, 'logs', 'last-data-dir.txt'), data);

  const env = { ...process.env, ELOS_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: path.join(APP, 'node_modules/electron/dist/electron.exe'),
    args: ['.', `--user-data-dir=${user}`],
    cwd: APP, env, timeout: 90000,
  });
  const logs = [];
  app.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  const win = await app.firstWindow({ timeout: 60000 });
  await win.waitForTimeout(2000);

  await win.locator('button, .choice, [role="button"]').filter({ hasText: 'كمبيوتر المحل الأساسي' }).first().click();
  await win.waitForTimeout(1500);

  const phone = win.locator('#trialPhone');
  await phone.fill('01000000000').catch((e) => console.log('phone fill failed:', e.message));
  const trialBtn = win.locator('#trialBtn');
  console.log('trial button count:', await trialBtn.count());
  await trialBtn.click({ timeout: 10000 });
  await win.waitForTimeout(8000);

  console.log('url:', win.url());
  console.log('title:', await win.title());
  console.log('body:', (await win.evaluate(() => document.body.innerText)).slice(0, 600).replace(/\n+/g, ' | '));
  await win.screenshot({ path: path.join(OUT, 'shots', 'new-after-trial.png') });

  console.log('--- console (last 15) ---');
  console.log(logs.slice(-15).join('\n'));
  fs.writeFileSync(path.join(OUT, 'logs', 'new-trial-console.log'), logs.join('\n'));
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
