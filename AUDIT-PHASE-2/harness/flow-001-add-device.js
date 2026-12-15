'use strict';
/**
 * FLOW-001 — add a device from the screen, with every fetch recorded.
 *
 * The frame's `fetch` is wrapped before the click, so the exact `elos-db://`
 * request and its HTTP status/body are captured — not inferred from the UI.
 */
const fs = require('fs');
const path = require('path');
const { launch, goto, shot, OUT } = require('./lib/ui');

(async () => {
  const { app, win, seed } = await launch();
  const frame = await goto(app, win, seed.sessionId, 'inventory');
  await win.waitForTimeout(1000);

  await frame.evaluate(() => {
    window.__calls = [];
    const orig = window.fetch;
    window.fetch = function (...args) {
      const p = orig.apply(this, args);
      p.then(async (r) => {
        try {
          const c = r.clone();
          window.__calls.push({ url: String(args[0]), method: (args[1] && args[1].method) || 'GET', status: c.status, body: (await c.text()).slice(0, 300) });
        } catch (e) { /* ignore */ }
      }).catch(() => {});
      return p;
    };
  });

  await frame.locator('button, .btn').filter({ hasText: 'إضافة جهاز' }).first().click();
  await win.waitForTimeout(1200);

  const setVal = async (id, value) => {
    const el = frame.locator(`#${id}`);
    if (!(await el.count())) return false;
    const tag = await el.evaluate((e) => e.tagName);
    if (tag === 'SELECT') {
      const opts = await el.evaluate((e) => [...e.options].map((o) => o.value).filter((v) => v !== ''));
      if (opts.length) await el.selectOption(opts[0]).catch(() => {});
    } else {
      await el.fill(String(value)).catch(() => {});
    }
    return true;
  };

  await setVal('addType', '');
  await setVal('addModel', 'iPhone 13');
  await setVal('addStorage', '128');
  await setVal('addRam', '');
  await setVal('addColor', 'أسود');
  await setVal('addCondition', '');
  await setVal('addSourceType', '');
  await setVal('addImei1', '356789012345678');
  await setVal('addCost', '9000');
  await setVal('addPrice', '10500');
  await win.waitForTimeout(500);
  await shot(win, 'new-add-device-filled.png');

  await frame.locator('button').filter({ hasText: 'حفظ الجهاز' }).first().click();
  await win.waitForTimeout(3000);
  await shot(win, 'new-add-device-result.png');

  const calls = await frame.evaluate(() => window.__calls || []);
  const modalOpen = await frame.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
    return [...document.querySelectorAll('.modal, [class*="modal"]')].filter(vis).length > 0;
  });

  const Database = require('D:/ELOS_Data/node_modules/better-sqlite3');
  const db = new Database(path.join(seed.data, 'db', 'elos.db'), { readonly: true });
  const devices = db.prepare('SELECT id, type, model, storage, imei1, purchase_cost, expected_price, status, warehouse_id FROM devices').all();
  db.close();

  const evidence = { calls, modalStillOpen: modalOpen, devices, dataDir: seed.data };
  fs.writeFileSync(path.join(OUT, 'evidence', 'flow-001-add-device.json'), JSON.stringify(evidence, null, 2));

  console.log('calls after save:');
  for (const c of calls) console.log(`  ${c.method} ${c.url.replace('elos-db://', '')} → ${c.status} ${c.body.slice(0, 140)}`);
  console.log('modal still open:', modalOpen);
  console.log('devices in DB:', JSON.stringify(devices));
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
