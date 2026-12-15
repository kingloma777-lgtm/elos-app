'use strict';
// Log in with the account created from zero and verify the app is usable.
const { CDP } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp.js');
const PORT = 9223;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function list() { return (await (await fetch(`${BASE}/json/list`)).json()); }
async function attach(predicate, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const t = (await list()).find(predicate);
    if (t) {
      const c = new CDP(t.webSocketDebuggerUrl, 20000);
      await c.connect();
      c.autoDismissDialogs = true;
      await c.send('Page.enable');
      await c.send('Runtime.enable');
      try { await c.send('Page.bringToFront'); } catch {}
      try { await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
      c.target = t;
      return c;
    }
    await sleep(250);
  }
  throw new Error('target timeout; last=' + JSON.stringify((await list()).map(t => t.url)));
}

async function main() {
  const login = await attach(t => t.url.includes('login.html'));
  console.log('LOGIN_TARGET:', login.target.url);
  await login.evaluate(`(() => {
    document.getElementById('usernameField').value = 'owner';
    document.getElementById('passwordField').value = 'Fresh2026!';
    const f = document.getElementById('usernameForm');
    f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return 'submitted';
  })()`);
  login.close();

  const app = await attach(t => t.url.includes('app.html'), 40000);
  console.log('APP_TARGET:', app.target.url);
  await sleep(1800);
  const state = await app.evaluate(`(async () => {
    const sid = localStorage.getItem('sessionId');
    let role = null; let error = null;
    try {
      const r = await fetch('elos-db://current-user-role', { headers: sid ? { 'x-session-id': sid } : {} });
      role = await r.json();
    } catch (e) { error = String(e && e.message || e); }
    return { sid: sid ? sid.slice(0, 12) + '…' : null, role, error, title: document.title };
  })()`, true);
  console.log('APP_STATE:', JSON.stringify(state, null, 2));
  await app.screenshot('D:/temo/AUDIT-VERIFY/registration-02-logged-in.png');
  app.close();
  const pass = !!state.sid && !!state.role && !state.error && state.role.error == null;
  console.log(pass ? 'LOGIN_AFTER_REGISTRATION: PASS' : 'LOGIN_AFTER_REGISTRATION: FAIL');
  process.exit(pass ? 0 : 1);
}
main().catch(e => { console.error('LOGIN_CHECK_FAILED:', e.message); process.exit(1); });
