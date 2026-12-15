'use strict';
/**
 * Launches the INSTALLED ELOS 4.2.0 on a full clone:
 *   data  = copy of D:/ELOS_Data        (never the live folder)
 *   user  = copy of %APPDATA%/elos-accounting (machine.id, licence pointer)
 * and gives the built-in admin a known password inside that clone only.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('D:/temo/temo-web/node_modules/playwright-core');

const EXE = 'C:/Program Files/ELOS/ELOS Accounting/ELOS Accounting.exe';
const LIVE_DATA = 'D:/ELOS_Data';
const LIVE_USER = 'C:/Users/eslam/AppData/Roaming/elos-accounting';
const OUT = 'D:/temo/AUDIT-PHASE-2';

function clone() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-orig-'));
  const data = path.join(root, 'data');
  const user = path.join(root, 'user');
  fs.cpSync(LIVE_DATA, data, {
    recursive: true,
    filter: (src) => !/[\\/]node_modules([\\/]|$)/.test(src) && !/\.rar$/.test(src) && !/\.exe$/.test(src),
  });
  fs.cpSync(LIVE_USER, user, { recursive: true });

  const Database = require('D:/ELOS_Data/node_modules/better-sqlite3');
  const refCtx = require('D:/elos-full/db/context.js');
  const db = new Database(path.join(data, 'elos.db'));
  db.pragma('journal_mode = WAL');
  const hash = refCtx.hashPassword('AuditPass123!');
  db.prepare("UPDATE users SET password_hash = ?, is_active = 1, work_branch_id = 0, failed_attempts = 0, locked_until = NULL WHERE id = 1").run(hash);
  db.close();
  return { root, data, user };
}

async function launch() {
  const c = clone();
  const env = { ...process.env, ELOS_DATA_PATH: c.data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: EXE,
    args: [`--user-data-dir=${c.user}`],
    env,
    timeout: 120000,
  });
  const logs = [];
  app.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  const win = await app.firstWindow({ timeout: 90000 });
  await win.waitForTimeout(6000);
  return { app, win, clone: c, logs };
}

module.exports = { launch, clone };

if (require.main === module) {
  (async () => {
    const { app, win, clone: c, logs } = await launch();
    const info = { url: win.url(), title: await win.title(), data: c.data, user: c.user };
    info.body = (await win.evaluate(() => document.body.innerText)).slice(0, 600);
    console.log(JSON.stringify(info, null, 2));
    await win.screenshot({ path: path.join(OUT, 'shots', 'orig-launch.png') });
    console.log('--- console ---\n' + logs.slice(-10).join('\n'));
    await app.close();
    process.exit(0);
  })().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
}
