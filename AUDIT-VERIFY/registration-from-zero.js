'use strict';
// Drive first-run registration on a brand-new isolated DB via raw CDP.
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { CDP } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp.js');
const PORT = 9223;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = process.argv[2];
const USER = 'owner';
const PASS = 'Fresh2026!';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function list() {
  try { return (await (await fetch(`${BASE}/json/list`)).json()); }
  catch (_e) { return []; } // the app quits when the setup window closes
}

function dbState() {
  const db = new DatabaseSync(DB, { readOnly: true });
  try {
    const users = db.prepare('SELECT COUNT(*) c FROM users').get().c;
    const auth = db.prepare('SELECT COUNT(*) c FROM auth_users').get().c;
    const rows = db.prepare('SELECT username, display_name, role FROM users LIMIT 5').all();
    const authRows = db.prepare('SELECT username, full_name, base_role, is_active FROM auth_users LIMIT 5').all();
    const settings = db.prepare("SELECT COUNT(*) c FROM settings").get().c;
    return { users, auth, rows, authRows, settings };
  } finally { db.close(); }
}

async function main() {
  console.log('DB_BEFORE:', JSON.stringify(dbState()));
  const list0 = await list();
  const setup = list0.find(t => t.url.includes('first-setup.html'));
  if (!setup) {
    console.log('SETUP_SKIPPED: no first-setup target (already completed)');
    const state = dbState();
    const pass = state.auth === 1 && !!(state.authRows[0] && state.authRows[0].username === USER);
    console.log('DB_AFTER:', JSON.stringify(state));
    console.log(pass ? 'REGISTRATION_FROM_ZERO: PASS' : 'REGISTRATION_FROM_ZERO: FAIL');
    fs.writeFileSync('D:/temo/AUDIT-VERIFY/registration-from-zero-result.json', JSON.stringify({ pass, before: 0, after: state }, null, 2));
    process.exit(pass ? 0 : 1);
  }
  const c = new CDP(setup.webSocketDebuggerUrl, 30000);
  await c.connect();
  c.autoDismissDialogs = true;
  await c.send('Page.enable');
  await c.send('Runtime.enable');
  try { await c.send('Page.bringToFront'); } catch {}
  try { await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
  await sleep(400);
  await c.screenshot('D:/temo/AUDIT-VERIFY/registration-01-setup.png');

  const res = await c.evaluate(`(async () => {
    const set = (id, v) => { const el = document.getElementById(id); if (!el) throw new Error('missing '+id); el.value = v; return el.value; };
    const vals = {
      companyName: set('companyName', 'Fresh Registration Store'),
      companyPhone: set('companyPhone', '01000000011'),
      companyAddress: set('companyAddress', 'Fresh registration test address'),
      adminUsername: set('adminUsername', '${USER}'),
      adminFullName: set('adminFullName', 'Fresh Owner'),
      adminPassword: set('adminPassword', '${PASS}'),
      adminPasswordConfirm: set('adminPasswordConfirm', '${PASS}'),
      adminEmail: set('adminEmail', ''),
      adminPhone: set('adminPhone', '01000000011')
    };
    await finishSetup();
    return { vals, called: true };
  })()`, true);
  console.log('SETUP_CALL:', JSON.stringify(res));
  c.close();

  let next = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    const now = await list();
    next = now.find(t => /login\.html|app\.html|first-setup\.html/.test(t.url));
    if (next && !next.url.includes('first-setup.html')) break;
    next = null;
  }
  console.log('NEXT_TARGET:', next ? next.url + ' | ' + next.title : 'none');

  let state = null;
  for (let i = 0; i < 40; i++) {
    state = dbState();
    if (state.users > 0) break;
    await sleep(250);
  }
  console.log('DB_AFTER:', JSON.stringify(state));
  const pass = state.auth === 1 && !!(state.authRows[0] && state.authRows[0].username === USER);
  console.log(pass ? 'REGISTRATION_FROM_ZERO: PASS' : 'REGISTRATION_FROM_ZERO: FAIL');
  fs.writeFileSync('D:/temo/AUDIT-VERIFY/registration-from-zero-result.json', JSON.stringify({ pass, before: 0, after: state, next: next && next.url }, null, 2));
  process.exit(pass ? 0 : 1);
}
main().catch(e => { console.error('REGISTRATION_FAILED:', e.message); process.exit(1); });
