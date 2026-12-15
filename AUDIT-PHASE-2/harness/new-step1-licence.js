'use strict';
/**
 * Step 1 of the rebuilt run: licence screen → whatever comes next.
 * Prints the clickable surface, clicks the "shop main computer" card, and
 * records where the app lands.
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

  let win = await app.firstWindow({ timeout: 60000 });
  await win.waitForTimeout(2500);

  const surface = await win.evaluate(() => {
    const out = [];
    document.querySelectorAll('button, a, [role="button"], .choice, .option, [onclick]').forEach((el) => {
      const t = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      if (t) out.push({ tag: el.tagName, id: el.id || null, cls: (el.className || '').toString().slice(0, 60), text: t });
    });
    return out;
  });
  console.log('CLICKABLE:', JSON.stringify(surface, null, 1));

  // first card = "shop main computer"
  const card = win.locator('button, .choice, [role="button"]').filter({ hasText: 'كمبيوتر المحل الأساسي' }).first();
  console.log('card count:', await card.count());
  if (await card.count()) await card.click({ timeout: 10000 });
  await win.waitForTimeout(6000);

  console.log('after click url:', win.url());
  console.log('after click title:', await win.title());
  console.log('body:', (await win.evaluate(() => document.body.innerText)).slice(0, 500).replace(/\n+/g, ' | '));
  await win.screenshot({ path: path.join(OUT, 'shots', 'new-after-licence.png') });

  fs.writeFileSync(path.join(OUT, 'logs', 'new-licence-console.log'), logs.join('\n'));
  console.log('--- console tail ---');
  console.log(logs.slice(-12).join('\n'));
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
