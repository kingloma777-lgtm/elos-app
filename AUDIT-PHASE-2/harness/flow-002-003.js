'use strict';
/**
 * FLOW-002 (add accessory) and FLOW-003 (add client) from the screens,
 * with every `elos-db://` call recorded and the DB read afterwards.
 */
const fs = require('fs');
const path = require('path');
const { launch, goto, shot, OUT } = require('./lib/ui');

const hook = () => {
  window.__calls = [];
  const orig = window.fetch;
  window.fetch = function (...args) {
    const p = orig.apply(this, args);
    p.then(async (r) => {
      try {
        const c = r.clone();
        window.__calls.push({ url: String(args[0]), method: (args[1] && args[1].method) || 'GET', status: c.status, body: (await c.text()).slice(0, 240) });
      } catch (e) { /* ignore */ }
    }).catch(() => {});
    return p;
  };
};

const fill = async (frame, id, value) => {
  const el = frame.locator(`#${id}`);
  if (!(await el.count())) return false;
  const tag = await el.evaluate((e) => e.tagName);
  if (tag === 'SELECT') {
    const opts = await el.evaluate((e) => [...e.options].map((o) => o.value).filter((v) => v !== ''));
    if (opts.length) await el.selectOption(opts[0]).catch(() => {});
  } else await el.fill(String(value)).catch(() => {});
  return true;
};

(async () => {
  const { app, win, seed } = await launch();
  const report = {};

  // ── FLOW-002: accessory ───────────────────────────────────────────
  let frame = await goto(app, win, seed.sessionId, 'accessories');
  await win.waitForTimeout(1200);
  await frame.evaluate(hook);
  await frame.locator('button, .btn').filter({ hasText: 'إضافة صنف' }).first().click();
  await win.waitForTimeout(1500);
  await shot(win, 'new-accessory-form.png');

  const accFields = await frame.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
    return [...document.querySelectorAll('input, select, textarea')].filter(vis).map((e) => ({ id: e.id || null, type: e.type, ph: e.placeholder || null }));
  });
  console.log('accessory form fields:', JSON.stringify(accFields.map((f) => f.id)));

  for (const f of accFields) {
    if (!f.id) continue;
    if (/name|Name/.test(f.id)) await fill(frame, f.id, 'كابل شحن Type-C');
    else if (/cost|purchase|buy/i.test(f.id)) await fill(frame, f.id, '25');
    else if (/price|sale/i.test(f.id)) await fill(frame, f.id, '40');
    else if (/qty|quantity|stock/i.test(f.id)) await fill(frame, f.id, '10');
  }
  await win.waitForTimeout(400);
  await frame.locator('button:visible, .btn:visible').filter({ hasText: /حفظ|إضافة/ }).last().click();
  await win.waitForTimeout(3000);
  await shot(win, 'new-accessory-result.png');
  report.accessory = {
    fields: accFields.map((f) => f.id),
    calls: await frame.evaluate(() => window.__calls || []),
  };

  // ── FLOW-003: client ──────────────────────────────────────────────
  frame = await goto(app, win, seed.sessionId, 'clients');
  await win.waitForTimeout(1500);
  await frame.evaluate(hook);
  await frame.locator('button, .btn').filter({ hasText: 'إضافة عميل' }).first().click();
  await win.waitForTimeout(1500);
  const clFields = await frame.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
    return [...document.querySelectorAll('input, select, textarea')].filter(vis).map((e) => ({ id: e.id || null, type: e.type, ph: e.placeholder || null }));
  });
  console.log('client form fields:', JSON.stringify(clFields.map((f) => f.id)));
  for (const f of clFields) {
    if (!f.id) continue;
    if (/name/i.test(f.id)) await fill(frame, f.id, 'أحمد علي');
    else if (/phone|mobile/i.test(f.id)) await fill(frame, f.id, '01001234567');
    else if (/address/i.test(f.id)) await fill(frame, f.id, 'القاهرة');
  }
  await win.waitForTimeout(300);
  await shot(win, 'new-client-form.png');
  await frame.locator('button:visible, .btn:visible').filter({ hasText: /حفظ|إضافة/ }).last().click();
  await win.waitForTimeout(3000);
  await shot(win, 'new-client-result.png');
  report.client = {
    fields: clFields.map((f) => f.id),
    calls: await frame.evaluate(() => window.__calls || []),
  };

  const Database = require('D:/ELOS_Data/node_modules/better-sqlite3');
  const db = new Database(path.join(seed.data, 'db', 'elos.db'), { readonly: true });
  report.db = {
    accessories: db.prepare('SELECT id, name, quantity, purchase_price, sale_price FROM accessories').all(),
    clients: db.prepare('SELECT id, name, phone FROM clients').all(),
  };
  db.close();

  fs.writeFileSync(path.join(OUT, 'evidence', 'flow-002-003.json'), JSON.stringify(report, null, 2));
  console.log('\naccessory calls:');
  for (const c of report.accessory.calls) console.log(`  ${c.method} ${c.url.replace('elos-db://', '')} → ${c.status} ${c.body.slice(0, 120)}`);
  console.log('client calls:');
  for (const c of report.client.calls) console.log(`  ${c.method} ${c.url.replace('elos-db://', '')} → ${c.status} ${c.body.slice(0, 120)}`);
  console.log('DB:', JSON.stringify(report.db));
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
