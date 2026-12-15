'use strict';
// Drive the first-run wizard of the freshly launched app over raw CDP.
const { CDP } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp.js');
const PORT = 9223;

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const setup = list.find(t => t.url.includes('first-setup.html'));
  if (!setup) throw new Error('first-setup target not found: ' + list.map(t => t.url).join(', '));
  const c = new CDP(setup.webSocketDebuggerUrl, 20000);
  await c.connect();
  c.autoDismissDialogs = true;
  await c.send('Page.enable');
  await c.send('Runtime.enable');
  try { await c.send('Page.bringToFront'); } catch {}
  try { await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}

  const res = await c.evaluate(`(async () => {
    const set = (id, v) => { const el = document.getElementById(id); if (!el) throw new Error('missing '+id); el.value = v; return true; };
    set('companyName', 'QR Test Store');
    set('companyPhone', '01000000009');
    set('companyAddress', 'Test address');
    set('adminUsername', 'owner');
    set('adminFullName', 'QR Owner');
    set('adminPassword', 'QrTest2026!');
    set('adminPasswordConfirm', 'QrTest2026!');
    set('adminEmail', '');
    set('adminPhone', '01000000009');
    await finishSetup();
    return 'finishSetup called';
  })()`, true);
  console.log('setup:', res);
  c.close();

  // Wait for the wizard to close and the login/main window to appear.
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 250));
    const now = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const login = now.find(t => /login\.html|app\.html/.test(t.url));
    if (login) {
      console.log('NEXT_TARGET:', login.url, '|', login.title);
      console.log(JSON.stringify(now.map(t => ({ url: t.url, title: t.title })), null, 2));
      return;
    }
  }
  const now = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  console.log('TARGETS_AFTER_SETUP:', JSON.stringify(now.map(t => ({ url: t.url, title: t.title })), null, 2));
}
main().catch(e => { console.error('SETUP_FAILED:', e.message); process.exit(1); });
