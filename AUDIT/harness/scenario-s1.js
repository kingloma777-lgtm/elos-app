'use strict';
/**
 * Scenario S1 — "stock the shop, sell, return".
 *
 * Same payloads, same order, both systems, both starting from an empty database.
 * Every step records: HTTP status, the fields the screen would read, and the
 * rows that changed in the database.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

const steps = [];
function rec(step, a, b, extra = {}) {
  steps.push({ step, ref: a, new: b, ...extra });
  const fmt = (x) => `${x.status} ${JSON.stringify(x.json).slice(0, 190)}`;
  console.log(`\n── ${step}`);
  console.log('   ref:', fmt(a));
  console.log('   new:', fmt(b));
}

async function run(sys) {
  const out = {};
  out.boot = true;
  out.login = await sys.loginAsAdmin();
  out.addAccessory = await sys.call('accessories', {
    method: 'POST',
    body: { name: 'كابل شحن Type-C', purchase_price: 25, sale_price: 40, quantity: 10, min_quantity: 2 },
  });
  out.listAccessories = await sys.call('accessories');
  out.addClient = await sys.call('clients-add', {
    method: 'POST',
    body: { name: 'أحمد علي', phone: '01001234567', address: 'القاهرة' },
  });
  out.listClients = await sys.call('clients');
  return out;
}

(async () => {
  const quiet = console.log;
  console.log = () => {};
  const A = ref.boot();
  const B = rebuilt.boot();
  const ra = await run(A);
  const rb = await run(B);
  console.log = quiet;

  rec('login', ra.login, rb.login);
  rec('POST accessories (add item)', ra.addAccessory, rb.addAccessory);
  rec('GET accessories', ra.listAccessories, rb.listAccessories);
  rec('POST clients-add', ra.addClient, rb.addClient);
  rec('GET clients', ra.listClients, rb.listClients);

  const dbState = (sys) => ({
    accessories: sys.raw('SELECT id,name,quantity,purchase_price,sale_price FROM accessories'),
    clients: sys.raw('SELECT id,name,phone FROM clients'),
  });
  const stateA = dbState(A);
  const stateB = dbState(B);
  console.log('\n── database after the same steps');
  console.log('   ref:', JSON.stringify(stateA));
  console.log('   new:', JSON.stringify(stateB));

  fs.writeFileSync(path.join(OUT, 's1.json'), JSON.stringify({ steps, stateA, stateB }, null, 2));
  A.close(); B.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
