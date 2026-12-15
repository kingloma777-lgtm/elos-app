'use strict';
// Open the Network/connection tab in the already-open settings page and read the real QR.
const { CDP } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp.js');
const PORT = 9223;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const t = list.find(x => x.url.includes('settings.html'));
  if (!t) throw new Error('settings target missing: ' + list.map(x => x.url).join(', '));
  const c = new CDP(t.webSocketDebuggerUrl, 20000);
  await c.connect();
  c.autoDismissDialogs = true;
  await c.send('Page.enable');
  await c.send('Runtime.enable');
  try { await c.send('Page.bringToFront'); } catch {}

  await c.evaluate(`(() => { switchTab('connection'); return 'switched'; })()`);

  let state = null;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    state = await c.evaluate(`(() => {
      const box = document.getElementById('pairingQR');
      const html = box ? box.innerHTML : '';
      const addr = document.getElementById('pairingAddress');
      return {
        tab: document.querySelector('.nav-item.active')?.dataset?.tab || null,
        address: addr ? addr.textContent : null,
        qrcodeType: typeof qrcode,
        isImg: /^\\s*<img/i.test(html),
        isGif: html.includes('data:image/gif;base64,'),
        html: html.slice(0, 120)
      };
    })()`);
    if (state && state.isImg && state.isGif) break;
  }
  console.log('PAIRING_STATE:', JSON.stringify(state, null, 2));
  await c.screenshot('D:/temo/AUDIT-VERIFY/qr-live-pairing.png');
  c.close();
  const pass = !!(state && state.tab === 'connection' && state.isImg && state.isGif && state.qrcodeType === 'function');
  console.log(pass ? 'QR_PAIRING_LIVE: PASS' : 'QR_PAIRING_LIVE: FAIL');
  process.exit(pass ? 0 : 1);
}
main().catch(e => { console.error('QR_PAIRING_FAILED:', e.message); process.exit(1); });
