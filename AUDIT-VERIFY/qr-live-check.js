'use strict';
// Live QR verification in the freshly launched, isolated Electron app.
const { CDP } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp.js');
const PORT = 9223;
const BASE = `http://127.0.0.1:${PORT}`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function list() { return (await (await fetch(`${BASE}/json/list`)).json()); }
async function attach(predicate, timeout = 20000) {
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
    document.getElementById('passwordField').value = 'QrTest2026!';
    document.getElementById('usernameForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return 'submitted';
  })()`);
  login.close();

  const app = await attach(t => t.url.includes('app.html'), 30000);
  console.log('APP_TARGET:', app.target.url);
  await sleep(1500);

  // Navigate via CDP (document-initiated navigation is blocked on purpose).
  await app.send('Page.navigate', { url: 'app://elos/settings.html' });
  await sleep(2500);
  const current = (await list()).find(t => t.id === app.target.id);
  console.log('SETTINGS_TARGET:', current && current.url);

  // Poll for the genuine pairing QR rendered by loadPairing().
  let qr = null;
  for (let i = 0; i < 24; i++) {
    qr = await app.evaluate(`(() => {
      const box = document.getElementById('pairingQR');
      const html = box ? box.innerHTML : '';
      return {
        qrcodeType: typeof qrcode,
        pairingHtml: html.slice(0, 160),
        isGif: /data:image\\/gif;base64,/.test(html),
        isImg: /^\\s*<img/i.test(html),
        cdnScriptPresent: !!document.querySelector('script[src*="cdn.jsdelivr.net/npm/qrcode-generator"]'),
        title: document.title
      };
    })()`);
    if (qr && qr.isImg) break;
    await sleep(500);
  }
  console.log('QR_STATE:', JSON.stringify(qr, null, 2));

  // Direct live call with the exact renderer API surface.
  const live = await app.evaluate(`(() => {
    const q = qrcode(0, 'M');
    q.addData('http://127.0.0.1:48572');
    q.make();
    const tag = q.createImgTag(5, 12);
    return { ok: /^<img /.test(tag) && tag.includes('data:image/gif;base64,'), length: tag.length, head: tag.slice(0, 70) };
  })()`);
  console.log('LIVE_API:', JSON.stringify(live));

  await app.screenshot('D:/temo/AUDIT-VERIFY/qr-live-settings.png');
  console.log('SCREENSHOT: D:/temo/AUDIT-VERIFY/qr-live-settings.png');
  app.close();

  const pass = qr && qr.qrcodeType === 'function' && qr.isImg && qr.isGif && live.ok;
  console.log(pass ? 'QR_LIVE: PASS' : 'QR_LIVE: FAIL');
  process.exit(pass ? 0 : 1);
}
main().catch(e => { console.error('QR_CHECK_FAILED:', e.message); process.exit(1); });
