'use strict';
/**
 * Scenario S2 — the same accessory sale, then a partial return.
 *
 * The reference stocks the item through its own UI route (`POST accessories`).
 * The rebuilt has no such route (S1), so the item is created through its own
 * backend API instead — the only door it has. Everything after that is driven
 * with identical payloads, and the resulting rows are compared field by field.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

const ITEM = { name: 'كابل شحن Type-C', purchase_price: 25, sale_price: 40, quantity: 10 };

(async () => {
  const quiet = console.log;
  console.log = () => {};
  const A = ref.boot();
  const B = rebuilt.boot();
  await A.loginAsAdmin();
  await B.loginAsAdmin();

  // ── stock the item ────────────────────────────────────────────────
  const stockA = await A.call('accessories', { method: 'POST', body: ITEM });
  const itemB = B.ctx.slice.createItem({
    name: ITEM.name, purchasePrice: ITEM.purchase_price, salePrice: ITEM.sale_price, openingQty: ITEM.quantity,
  });
  const stockB = { status: 200, json: { via: 'SliceBackend.createItem', id: itemB.itemId } };

  // ── client ───────────────────────────────────────────────────────
  const clA = await A.call('clients-add', { method: 'POST', body: { name: 'أحمد علي', phone: '01001234567' } });
  const clB = await B.call('clients-add', { method: 'POST', body: { name: 'أحمد علي', phone: '01001234567' } });

  // ── the sale: 3 × 40 = 120, paid in full ─────────────────────────
  const saleBody = { accessory_id: 1, quantity: 3, unit_price: 40, total_price: 120, paid_amount: 120, client_id: 1, payment_method: 'cash', invoice_number: 'AUD-0001' };
  const saleA = await A.call('accessory-sale', { method: 'POST', body: saleBody });
  const saleB = await B.call('accessory-sale', { method: 'POST', body: saleBody });

  const readAll = async (sys) => ({
    accessory: sys.raw('SELECT id, name, quantity, purchase_price, sale_price FROM accessories'),
    movements: sys.raw('SELECT type, quantity, unit_price, total_price, paid_amount, client_id, invoice_number FROM accessory_movements ORDER BY id'),
    drawer: (await sys.call('drawer-wallets-balance')).json,
    mainSafe: (await sys.call('main-safe-balance')).json,
    salesList: (await sys.call('sales')).json,
  });
  console.log = quiet;

  const out = {
    stock: { ref: stockA, new: stockB },
    client: { ref: clA, new: clB },
    sale: { ref: saleA, new: saleB },
  };
  console.log('\n── stock item');
  console.log('   ref:', stockA.status, JSON.stringify(stockA.json));
  console.log('   new:', 'seeded via internal API —', JSON.stringify(stockB.json));
  console.log('\n── sale 3×40');
  console.log('   ref:', saleA.status, JSON.stringify(saleA.json));
  console.log('   new:', saleB.status, JSON.stringify(saleB.json));

  const ra = await readAll(A);
  const rb = await readAll(B);
  console.log('\n── accessories row');
  console.log('   ref:', JSON.stringify(ra.accessory));
  console.log('   new:', JSON.stringify(rb.accessory));
  console.log('\n── accessory_movements');
  console.log('   ref:', JSON.stringify(ra.movements));
  console.log('   new:', JSON.stringify(rb.movements));
  console.log('\n── drawer-wallets-balance');
  console.log('   ref:', JSON.stringify(ra.drawer));
  console.log('   new:', JSON.stringify(rb.drawer));
  console.log('\n── main-safe-balance');
  console.log('   ref:', JSON.stringify(ra.mainSafe));
  console.log('   new:', JSON.stringify(rb.mainSafe));

  // ── partial return: 1 of 3 units, 40 back to the drawer ──────────
  const retBody = { sale_id: saleA.json.sale_id || saleB.json.sale_id, refund_amount: 40, reason: 'عيب في الكابل' };
  const retA = await A.call('return-sale', { method: 'POST', body: retBody });
  const retB = await B.call('return-sale', { method: 'POST', body: retBody });
  console.log('\n── return 1 unit (40.00)');
  console.log('   ref:', retA.status, JSON.stringify(retA.json));
  console.log('   new:', retB.status, JSON.stringify(retB.json));
  const after = async (sys) => ({
    accessory: sys.raw('SELECT quantity FROM accessories WHERE id=1'),
    movements: sys.raw('SELECT type, quantity, total_price, paid_amount FROM accessory_movements ORDER BY id'),
    drawer: (await sys.call('drawer-wallets-balance')).json.cash,
    sales: sys.raw('SELECT id, status FROM sales'),
  });
  const pa = await after(A); const pb = await after(B);
  console.log('\n── after return');
  console.log('   ref:', JSON.stringify(pa));
  console.log('   new:', JSON.stringify(pb));
  out.return = { ref: retA, new: retB, afterRef: pa, afterNew: pb };
  out.state = { ref: ra, new: rb };
  fs.writeFileSync(path.join(OUT, 's2.json'), JSON.stringify(out, null, 2));
  A.close(); B.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
