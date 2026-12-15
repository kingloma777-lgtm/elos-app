'use strict';
/**
 * FLOW-004 — sell an accessory from the POS screen.
 *
 * The item is put on the shelf through the project's own backend API (the UI has
 * no door for it — FLOW-002). Everything after that is the real screen: search,
 * add to cart, pay, and the resulting rows.
 */
const fs = require('fs');
const path = require('path');
const { launch, goto, shot, OUT } = require('./lib/ui');

function seedItem(seed) {
  const { AppDatabase } = require('D:/temo/elos-app/src/db');
  const { SliceBackend } = require('D:/temo/elos-app/src/backend/slice');
  const app = new AppDatabase({ dbPath: path.join(seed.data, 'db', 'elos.db'), metaPath: path.join(seed.data, 'db', 'elos.meta.db') });
  app.open();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const item = slice.createItem({ name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 });
  app.close();
  return item;
}

(async () => {
  const { app, win, seed } = await launch();
  const item = seedItem(seed);
  console.log('seeded item:', JSON.stringify(item));

  const frame = await goto(app, win, seed.sessionId, 'pos');
  await win.waitForTimeout(2500);
  await frame.evaluate(() => {
    window.__calls = [];
    const orig = window.fetch;
    window.fetch = function (...args) {
      const p = orig.apply(this, args);
      p.then(async (r) => {
        try { const c = r.clone(); window.__calls.push({ url: String(args[0]), method: (args[1] && args[1].method) || 'GET', status: c.status, body: (await c.text()).slice(0, 200) }); } catch (e) {}
      }).catch(() => {});
      return p;
    };
  });
  await shot(win, 'new-pos-loaded.png');

  // find the item in the list and add it
  const itemBtn = frame.locator('text=كابل شحن Type-C').first();
  console.log('item visible in POS:', await itemBtn.count());
  if (await itemBtn.count()) await itemBtn.click({ timeout: 8000 }).catch((e) => console.log('click item:', e.message.split('\n')[0]));
  await win.waitForTimeout(1500);
  await shot(win, 'new-pos-cart.png');

  const cart = await frame.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
    const txt = (el) => (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    const btns = [...document.querySelectorAll('button, .btn')].filter(vis).map(txt).filter(Boolean);
    return { buttons: btns.slice(0, 25), body: document.body.innerText.slice(0, 400) };
  });
  console.log('POS buttons:', JSON.stringify(cart.buttons));

  const pay = frame.locator('button:visible, .btn:visible').filter({ hasText: /الدفع|تحصيل|إتمام/ }).first();
  console.log('pay button count:', await pay.count());
  if (await pay.count()) {
    await pay.click({ timeout: 8000 }).catch((e) => console.log('click pay:', e.message.split('\n')[0]));
    await win.waitForTimeout(2000);
    await shot(win, 'new-pos-pay.png');
    const modal = await frame.evaluate(() => {
      const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
      const txt = (el) => (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
      const m = [...document.querySelectorAll('.modal, [class*="modal"], dialog')].filter(vis).pop();
      return m ? { text: txt(m).slice(0, 300), inputs: [...m.querySelectorAll('input')].filter(vis).map((e) => ({ id: e.id, type: e.type, val: e.value })) } : null;
    });
    console.log('pay modal:', JSON.stringify(modal));
    const confirm = frame.locator('button:visible').filter({ hasText: /تأكيد|إتمام|دفع/ }).last();
    if (await confirm.count()) {
      await confirm.click({ timeout: 8000 }).catch((e) => console.log('confirm:', e.message.split('\n')[0]));
      await win.waitForTimeout(3000);
      await shot(win, 'new-pos-after-pay.png');
    }
  }

  const calls = await frame.evaluate(() => window.__calls || []);
  const Database = require('D:/ELOS_Data/node_modules/better-sqlite3');
  const db = new Database(path.join(seed.data, 'db', 'elos.db'), { readonly: true });
  const after = {
    accessories: db.prepare('SELECT id, name, quantity FROM accessories').all(),
    movements: db.prepare('SELECT type, quantity, total_price, paid_amount, invoice_number FROM accessory_movements ORDER BY id').all(),
    sales: db.prepare('SELECT id, invoice_number, total, paid_amount, status FROM sales').all().slice(0, 5),
    wallets: db.prepare('SELECT id, name, balance FROM payment_wallets').all(),
  };
  db.close();

  fs.writeFileSync(path.join(OUT, 'evidence', 'flow-004-pos-sale.json'), JSON.stringify({ item, calls, after, cartButtons: cart.buttons }, null, 2));
  console.log('\ncalls:');
  for (const c of calls) console.log(`  ${c.method} ${c.url.replace('elos-db://', '').replace('http://127.0.0.1:48572/', 'net:')} → ${c.status} ${c.body.slice(0, 110)}`);
  console.log('DB after:', JSON.stringify(after));
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
