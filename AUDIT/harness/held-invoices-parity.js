'use strict';
/**
 * Parity check for the held-invoices batch (db/held-invoices.js + db/discount-guard.js):
 *   GET/POST held-invoices · GET held-invoices/:id · GET/PUT/POST held-settings
 *   POST :id/claim|takeover|unclaim|cancel|extend|reprice|convert
 *   POST :id/lines · PATCH/POST/PUT :id/lines/:lineNo
 *   POST held-invoices/mark-paid-manually · POST held-invoices/legacy-import
 *
 * Same request sequence against the reference (D:/elos-full/db.js) and the
 * rebuilt dispatcher; responses compared after masking volatile fields
 * (timestamps + qr_token). Final DB state is also compared.
 */
const fs = require('fs');
const path = require('path');
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

const OUT = path.join(__dirname, '..', 'evidence', 'scenarios');
fs.mkdirSync(OUT, { recursive: true });

let refSys;
let newSys;

const TS_KEYS = new Set([
  'created_at', 'updated_at', 'claimed_at', 'claim_expires_at', 'expires_at',
  'completed_at', 'cancelled_at', 'expired_at', 'expiry_warned_at', 'dropped_at',
]);
function norm(v, key) {
  if (Array.isArray(v)) return v.map((x) => norm(x));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) {
      if (k === 'qr_token') o[k] = v[k] == null ? v[k] : '<tok>';
      else if (TS_KEYS.has(k)) o[k] = v[k] == null ? v[k] : '<ts>';
      else o[k] = norm(v[k], k);
    }
    return o;
  }
  if (typeof v === 'string') return v.replace(/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/g, '<ts>');
  return v;
}

function seed(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  db.prepare("INSERT OR IGNORE INTO users (id, username, password_hash, role) VALUES (1, 'admin', 'x', 'admin')").run();
  db.prepare("INSERT OR IGNORE INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  db.prepare("INSERT OR REPLACE INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  db.prepare("INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)").run();
  db.prepare("UPDATE sync_control SET branch_id = 1 WHERE id = 1").run();
  db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'currency', 'EGP', 'general')").run();
  db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'decimal_places', '2', 'general')").run();
  db.prepare("DELETE FROM settings WHERE key LIKE 'held_invoice_%'").run();

  for (const t of ['held_invoice_events', 'held_invoice_items', 'held_invoices', 'sales', 'accessory_movements',
    'repair_parts_pos_sales', 'device_blacklist', 'devices', 'accessories', 'repair_parts', 'employees', 'clients']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch (_e) { /* optional */ }
  }
  try { db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('held_invoices','held_invoice_items','held_invoice_events')").run(); } catch (_e) {}
  try { db.prepare("DELETE FROM invoice_counters WHERE type IN ('held','held_purchase')").run(); } catch (_e) {}

  db.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1)").run();
  db.prepare("UPDATE warehouses SET name = 'مخزن الأجهزة الرئيسي', type = 'devices', is_active = 1, branch_id = 1 WHERE id = 1").run();

  db.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id) VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1)").run();
  db.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id) VALUES (2, 'موظف قديم', 'بائع', 5000, '2024-01-01', 'inactive', 1)").run();
  db.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'أحمد علي', '01000000001', 1, 1)").run();

  const dev = db.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, imei1, purchase_cost, expected_price, wholesale_price, status, warehouse_id, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'used', ?, ?, ?, ?, ?, 1, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Apple', 'iPhone 13', '128', 'أسود', '356000000000001', 9000, 11500, 11000, 'in_stock', 1);
  dev.run(2, 'Apple', 'iPhone 12', '64', 'أبيض', '356000000000002', 6000, 8000, 7500, 'in_stock', 1);
  dev.run(3, 'Apple', 'iPhone 11', '64', 'أحمر', '356000000000003', 4000, 5000, 4500, 'sold', 1);
  dev.run(4, 'Samsung', 'A1', '64', 'أزرق', '356000000000004', 500, 900, 800, 'in_stock', 2);
  dev.run(5, 'Apple', 'iPhone X', '64', 'أسود', '999000000000001', 3000, 4000, 3500, 'in_stock', 1);
  dev.run(90, 'Apple', 'iPhone 8', '64', 'فضي', '356000000000090', 2000, 3000, 2800, 'sold', 1);
  db.prepare("INSERT INTO device_blacklist (id, imei, status) VALUES (1, '999000000000001', 'active')").run();

  const acc = db.prepare(`INSERT INTO accessories (id, name, category, barcode, purchase_price, sale_price, sell_price, wholesale_price, quantity, min_stock, is_active, warehouse_id, branch_id)
    VALUES (?, ?, 'اكسسوارات', ?, 20, ?, ?, ?, ?, 2, 1, 1, ?)`);
  acc.run(1, 'كابل Type-C', 'BC-1', 40, 40, 35, 10, 1);
  acc.run(2, 'شاحن', 'BC-2', 80, 80, 0, 2, 1);
  acc.run(3, 'سماعة', 'BC-3', 150, 150, 130, 5, 2);

  const part = db.prepare(`INSERT INTO repair_parts (id, name, category, sku, unit_cost, sell_price, wholesale_price, qty, min_qty, warehouse_id, branch_id)
    VALUES (?, ?, 'شاشات', ?, 100, ?, ?, ?, 1, 1, ?)`);
  part.run(1, 'شاشة', 'RP-1', 200, 180, 10, 1);
  part.run(2, 'بطارية', 'RP-2', 150, 140, 1, 1);

  db.prepare(`INSERT INTO sales (id, device_id, sell_price, cost_at_sale, status, invoice_number, paid_now, created_at, branch_id)
    VALUES (1, 90, 3000, 2000, 'completed', 'INV-MAN-1', 3000, '2026-01-01 10:00:00', 1)`).run();
}

function snapshot(sys) {
  const db = sys === 'ref' ? refSys.ctx.db : newSys.ctx.app.db;
  const q = (sql) => { try { return db.prepare(sql).all(); } catch (_e) { return null; } };
  return norm({
    held: q('SELECT * FROM held_invoices ORDER BY id'),
    items: q('SELECT * FROM held_invoice_items ORDER BY id'),
    events: q('SELECT * FROM held_invoice_events ORDER BY id'),
    devices: q('SELECT id, status, held_invoice_id FROM devices ORDER BY id'),
    counters: q("SELECT branch_id, type, prefix, last_number, padding FROM invoice_counters WHERE type IN ('held','held_purchase') ORDER BY branch_id, type"),
    audit: q("SELECT action FROM audit_log WHERE action LIKE 'HELD_%' ORDER BY id"),
  });
}

(async () => {
  const quiet = console.log;
  refSys = ref.boot();
  newSys = rebuilt.boot();
  // توحيد اسم العرض للفاعل: المرجع admin.display_name، وعندنا full_name='Auditor'
  refSys.ctx.db.prepare("UPDATE users SET display_name = 'Auditor' WHERE id = 1").run();
  await refSys.loginAsAdmin();
  await newSys.loginAsAdmin();
  const auditorId = newSys.ctx.app.db.prepare("SELECT id FROM auth_users WHERE UPPER(username) = 'AUDITOR'").get();
  if (!auditorId || auditorId.id !== 1) {
    throw new Error('rebuilt auditor id is not 1: ' + JSON.stringify(auditorId));
  }
  console.log = () => {};

  seed('ref');
  seed('new');

  const runBoth = (sql, ...params) => {
    refSys.ctx.db.prepare(sql).run(...params);
    newSys.ctx.app.db.prepare(sql).run(...params);
  };

  const responseMap = {};
  const log = [];
  const both = async (label, route, opts) => {
    const a = await refSys.call(route, opts);
    const b = await newSys.call(route, opts);
    responseMap[label] = { a, b };
    log.push({ label, route, refStatus: a.status, newStatus: b.status });
    return { a, b };
  };
  const post = (label, route, body) => both(label, route, { method: 'POST', body });

  // ── settings (read) ──
  await both('settingsGet', 'held-settings');

  // ── create: validation + errors ──
  await post('cEmpty', 'held-invoices', {});
  await post('cNoLines', 'held-invoices', { lines: [] });
  await post('cBadKind', 'held-invoices', { lines: [{ kind: 'foo', item_id: 1 }] });
  await post('cBadItemId', 'held-invoices', { lines: [{ kind: 'device', item_id: 'x' }] });
  await post('cZeroQty', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 1, qty: 0 }] });
  await post('cFracAccQty', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 1, qty: 1.5 }] });
  await post('cNegDiscount', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 1, discount: -1 }] });
  await post('cDupDevice', 'held-invoices', { lines: [{ kind: 'device', item_id: 1 }, { kind: 'device', item_id: 1 }] });
  await post('cMissingItem', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 999 }] });
  await post('cWrongBranch', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 3 }] });
  await post('cInsuffAcc', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 2, qty: 3 }] });
  await post('cSoldDevice', 'held-invoices', { lines: [{ kind: 'device', item_id: 3 }] });
  await post('cBlacklisted', 'held-invoices', { lines: [{ kind: 'device', item_id: 5 }] });
  await post('cDiscountGtPrice', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 1, unit_price: 30, discount: 40 }] });
  await post('cBadClient', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 1 }], customer: { client_id: 999 } });
  await post('cNegGlobalDisc', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 1 }], global_discount: -5 });
  await post('cBadSeller', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 1 }], seller_employee_id: 99 });
  await post('cInactiveSeller', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 1 }], seller_employee_id: 2 });
  await post('cTooManyLines', 'held-invoices', { lines: Array.from({ length: 51 }, () => ({ kind: 'accessory', item_id: 1 })) });

  // ── create #1 (valid) + idempotency ──
  await post('c1', 'held-invoices', {
    lines: [
      { kind: 'device', item_id: 1 },
      { kind: 'accessory', item_id: 1, qty: 2, discount: 5, extra_fees: 3, notes: 'ملاحظة سطر' },
      { kind: 'repair_part', item_id: 1, price_mode: 'retail' },
    ],
    seller_employee_id: 1,
    customer: { client_id: 1, name: 'أحمد', phone: '01000000001' },
    global_discount: 10,
    notes: 'طلب عميل',
    client_request_id: 'req-1',
    suggested_payment: ['cash'],
  });
  await post('c1Dup', 'held-invoices', {
    lines: [{ kind: 'accessory', item_id: 1 }], client_request_id: 'req-1',
  });
  // qr_token موحّد للاختبارات الحتمية
  runBoth("UPDATE held_invoices SET qr_token = 'TOK0000001' WHERE id = 1");

  // ── create #2 (wholesale) ──
  await post('c2', 'held-invoices', {
    lines: [
      { kind: 'device', item_id: 2, price_mode: 'wholesale' },
      { kind: 'accessory', item_id: 1, qty: 1, price_mode: 'wholesale' },
    ],
    client_request_id: 'req-2',
  });

  // ── list + filters ──
  await both('listAll', 'held-invoices');
  await both('listOpenClaimed', 'held-invoices?status=open,claimed');
  await both('listCancelled', 'held-invoices?status=cancelled');
  await both('listKindSale', 'held-invoices?kind=sale');
  await both('listKindPurchase', 'held-invoices?kind=purchase');
  await both('listQNumber', 'held-invoices?q=H-0001');
  await both('listQCustomer', 'held-invoices?q=' + encodeURIComponent('أحمد'));
  await both('listQSeller', 'held-invoices?q=' + encodeURIComponent('سارة'));
  await both('listMine', 'held-invoices?mine=1');
  await both('listToday', 'held-invoices?today=1');
  await both('listQr', 'held-invoices?qr_token=TOK0000001');
  await both('listQrFull', 'held-invoices?qr_token=ELOSH1:1:TOK0000001');
  await both('listQrOtherBranch', 'held-invoices?qr_token=ELOSH1:2:TOK0000001');

  // ── detail ──
  await both('d1', 'held-invoices/1');
  await both('d2', 'held-invoices/2');
  await both('dMissing', 'held-invoices/999');

  // ── claim / patch / add / reprice ──
  await post('claim1', 'held-invoices/1/claim', {});
  await post('claim1Again', 'held-invoices/1/claim', {});
  await post('claimMissing', 'held-invoices/999/claim', {});
  await post('claim1Takeover', 'held-invoices/1/takeover', {});

  await both('patchLine2Price', 'held-invoices/1/lines/2', { method: 'PATCH', body: { unit_price: 38, discount: 4 } });
  await both('patchLine2BadDisc', 'held-invoices/1/lines/2', { method: 'PATCH', body: { discount: 100 } });
  await both('patchLine2Put', 'held-invoices/1/lines/2', { method: 'PUT', body: { unit_price: 39, discount: 4 } });
  await both('patchLine2Post', 'held-invoices/1/lines/2', { method: 'POST', body: { unit_price: 38, discount: 4 } });
  await both('patchLineMissing', 'held-invoices/1/lines/99', { method: 'PATCH', body: { unit_price: 10 } });
  await both('patchLineDrop3', 'held-invoices/1/lines/3', { method: 'PATCH', body: { drop: true, reason: 'الزبون مش عايز' } });

  await post('addLine4', 'held-invoices/1/lines', { kind: 'accessory', item_id: 1, qty: 1 });
  await post('addLineDupDev', 'held-invoices/1/lines', { kind: 'device', item_id: 1 });
  await post('addLineBadKind', 'held-invoices/1/lines', { kind: 'nope', item_id: 1 });

  // change catalog prices on both, then reprice
  runBoth('UPDATE accessories SET sale_price = 45, sell_price = 45 WHERE id = 1');
  runBoth('UPDATE devices SET expected_price = 11200 WHERE id = 1');
  await post('reprice1', 'held-invoices/1/reprice', {});
  await both('d1AfterEdit', 'held-invoices/1');
  await both('listAfterEdit', 'held-invoices');

  // ── unclaim / guards / extend ──
  await post('unclaim1', 'held-invoices/1/unclaim', {});
  await post('unclaim1Again', 'held-invoices/1/unclaim', {});
  await both('patchLineUnclaimed', 'held-invoices/1/lines/2', { method: 'PATCH', body: { unit_price: 40 } });
  await post('claim1b', 'held-invoices/1/claim', {});
  await post('extend1', 'held-invoices/1/extend', {});

  // ── convert (#2) ──
  await post('convert2Unclaimed', 'held-invoices/2/convert', {});
  await post('claim2', 'held-invoices/2/claim', {});
  await post('convert2', 'held-invoices/2/convert', {});
  await both('d2AfterConvert', 'held-invoices/2');

  // ── cancel ──
  await post('cancel1', 'held-invoices/1/cancel', {});
  await post('cancel1Again', 'held-invoices/1/cancel', {});
  await both('d1AfterCancel', 'held-invoices/1');
  await post('cancel2', 'held-invoices/2/cancel', {});
  await post('cancelMissing', 'held-invoices/999/cancel', {});

  // ── mark-paid-manually (#3) ──
  await post('c3', 'held-invoices', { lines: [{ kind: 'accessory', item_id: 2, qty: 1 }], client_request_id: 'req-3' });
  await post('claim3', 'held-invoices/3/claim', {});
  await post('mpmNoInvoice', 'held-invoices/mark-paid-manually', { id: 3, invoice_number: '' });
  await post('mpmWrongInvoice', 'held-invoices/mark-paid-manually', { id: 3, invoice_number: 'NOPE-1' });
  await post('mpmOk', 'held-invoices/mark-paid-manually', { id: 3, invoice_number: 'INV-MAN-1' });
  await both('d3AfterManual', 'held-invoices/3');
  await post('mpmTwice', 'held-invoices/mark-paid-manually', { id: 3, invoice_number: 'INV-MAN-1' });
  await post('mpmBadId', 'held-invoices/mark-paid-manually', { id: 999, invoice_number: 'INV-MAN-1' });

  // ── legacy import ──
  await post('legacyImport', 'held-invoices/legacy-import', {
    invoices: [
      {
        id: 'L1',
        lines: [{ kind: 'accessory', item_id: 1, qty: 1, price_mode: 'retail' }],
        customerName: 'عميل قديم', customerPhone: '01099999999', paymentMethods: ['cash'],
      },
      {
        id: 'L2',
        lines: [{ kind: 'device', item_id: 3 }, { kind: 'accessory', item_id: 1, qty: 2, price_mode: 'retail' }],
      },
      {
        id: 'L3',
        cart: [{ type: 'accessory', accessory_id: 2, quantity: 1, price: 80, isWholesale: false }],
      },
      {
        id: 'L1',
        lines: [{ kind: 'accessory', item_id: 1, qty: 1, price_mode: 'retail' }],
      },
    ],
  });
  await both('listAfterLegacy', 'held-invoices?status=open,claimed,completed,cancelled,expired');

  // ── settings write ──
  await both('settingsPut', 'held-settings', { method: 'PUT', body: { ttl_minutes: 90, max_extends: 5, claim_minutes: 10, warn_minutes: 20, sound: '0' } });
  await both('settingsGetAfter', 'held-settings');
  await both('settingsPost', 'held-settings', { method: 'POST', body: { ttl_minutes: 120, sound: '1' } });
  await both('settingsBad', 'held-settings', { method: 'PUT', body: { ttl_minutes: 5 } });
  await both('settingsBad2', 'held-settings', { method: 'PUT', body: { max_extends: 99 } });
  await both('settingsGetFinal', 'held-settings');

  // ── final state ──
  const stateRef = snapshot('ref');
  const stateNew = snapshot('new');
  const stateEqual = JSON.stringify(stateRef) === JSON.stringify(stateNew);

  // ── compare ──
  const diffs = [];
  const diffDetail = {};
  for (const [k, pair] of Object.entries(responseMap)) {
    const ra = { status: pair.a.status, json: norm(pair.a.json) };
    const rb = { status: pair.b.status, json: norm(pair.b.json) };
    if (JSON.stringify(ra) !== JSON.stringify(rb)) {
      diffs.push(k);
      diffDetail[k] = { ref: ra, new: rb };
    }
  }
  const statusMismatches = log.filter((l) => l.refStatus !== l.newStatus);

  const result = {
    generatedAt: new Date().toISOString(),
    differingResponses: diffs,
    diffDetail,
    statusMismatches,
    stateEqual,
    stateDiff: stateEqual ? null : { ref: stateRef, new: stateNew },
    responses: Object.fromEntries(Object.entries(responseMap).map(([k, p]) => [k, { status: p.a.status, ref: norm(p.a.json), new: norm(p.b.json) }])),
    log,
  };
  fs.writeFileSync(path.join(OUT, 'held-invoices.json'), JSON.stringify(result, null, 2));
  console.log = quiet;
  console.log(JSON.stringify({
    differingResponses: diffs,
    diffDetail: diffs.slice(0, 12).reduce((o, k) => { o[k] = diffDetail[k]; return o; }, {}),
    statusMismatches,
    stateEqual,
    calls: log.length,
  }, null, 2));
  refSys.close();
  newSys.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
