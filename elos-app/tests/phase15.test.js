'use strict';

/**
 * اختبارات المرحلة 15 — S1: شاشة التقارير.
 *
 *   t164 — مطابقة مسارات التقارير: كل مسار تناديه الشاشة مسجَّل أو مسمّى
 *   t165 — sales-general-stats   db.js:6399  · أربعة مصادر، والمجموع = مجموع الشرائح
 *   t166 — profit-statement      db.js:17709 · البيان من `statement.js` لا نسخة ثانية
 *   t167 — general-accounts-summary db.js:32743 · كل رقم من مصدره الكانوني
 *   t168 — suppliers + supplier-transactions db.js:14104 · :14608
 *   t169 — purchase-invoices + detail + purchase-returns + accessory-purchases
 *   t170 — product-search + warehouse-items + damaged-items
 *   t171 — repair-parts-sales + repairs/damaged-parts
 *   t172 — accessory-history + device-history + repair-part-history
 *   t173 — invoice/:number — فاتورة بيع ومستند مرتجع
 *   t174 — partner-calculate-profits db.js:16855
 *   t175 — export-csv db.js:17613 — النصّ، وبوابة الجدول
 *   t176 — safe-balance + cash-balance + money-transfers-summary
 *          + dashboard-extra-profits + sales-return-fees
 *   t177 — inventory/accessories: report_summary وpage · inventory-stats · capital_summary
 *   t178 — vat-report · zakat-business-snapshot
 *   t179 — edit-invoice-item: الأجهزة والإكسسوار والقطع، وبوابات المدير
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { ReturnBackend } = require('../src/backend/returns');
const { ClientBackend } = require('../src/backend/clients');
const { InventoryBackend } = require('../src/backend/inventory');
const { DayBackend } = require('../src/backend/day');
const { createViews } = require('../src/main/db-views');
const { createElosDb, ROUTES, isRegistered } = require('../src/main/elos-db');
const { createAuth } = require('../src/main/auth');
const { computeStatement } = require('../src/main/statement');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const NOW = "datetime('now','localtime')";

// ══════════════════════════════════════════════════════════════════
// التجهيزة — كل صفّ مكتوب بـSQL صريح، وأرقامه هي التي تُقارَن أدناه
// ══════════════════════════════════════════════════════════════════
function fixture() {
  const dir = tempDir('elos-p15-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({
    dbPath, metaPath, schemaPath: path.join(ROOT, 'src', 'db', 'schema', 'elos-schema.sql'),
  });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسي', '0100', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (2, 'TNT', 'طنطا', '0400', 0, 1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const st = d.prepare('INSERT INTO settings (branch_id, key, value, category) VALUES (0, ?, ?, ?)');
  st.run('currency', 'EGP', 'general');
  st.run('decimal_places', '2', 'general');
  st.run('shop_name', 'محل الاختبار', 'general');

  d.prepare("INSERT INTO payment_wallets (id, name, type, provider, is_default, is_active, branch_id) VALUES (1, 'كاش', 'cash', NULL, 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, provider, is_default, is_active, branch_id) VALUES (2, 'فودافون', 'mobile_wallet', 'vodafone', 0, 1, 1)").run();
  d.prepare("INSERT INTO transfer_wallets (id, name, type, balance, is_active, branch_id) VALUES (1, 'محفظة تحويل', 'cash', 500, 1, 1)").run();

  d.prepare("INSERT INTO suppliers (id, name, phone, is_active, opening_balance, branch_id) VALUES (1, 'مورد الأجهزة', '0111', 1, 0, 1)").run();
  d.prepare(`INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id)
             VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1)`).run();
  d.prepare("INSERT INTO clients (id, name, phone, is_active, branch_id) VALUES (1, 'أحمد علي', '01000000001', 1, 1)").run();
  d.prepare("INSERT INTO clients (id, name, phone, is_active, branch_id) VALUES (2, 'منى حسن', '01000000002', 1, 1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id) VALUES (1, 'المخزن الرئيسي', 'stock', 1)").run();

  d.prepare(`INSERT INTO accessories (id, name, category, barcode, purchase_price, sale_price, quantity, min_stock, is_active, branch_id)
             VALUES (1, 'كابل Type-C', 'كابلات', 'BC-1', 18, 40, 10, 5, 1, 1)`).run();
  d.prepare(`INSERT INTO repair_parts (id, name, category, sku, unit_cost, sell_price, qty, min_qty, branch_id)
             VALUES (1, 'شاشة iPhone 13', 'شاشات', 'RP-1', 1800, 2600, 2, 5, 1)`).run();

  // أجهزة: ١ في المخزن، ٢ و٣ مباعان، ٤ بيع وارتجع
  d.prepare(`INSERT INTO devices (id, type, model, storage, ram, condition, color, imei1, purchase_cost, expected_price, status, warehouse_id, branch_id)
             VALUES (1, 'Apple', 'iPhone 13', '128', '4', 'used', 'أسود', '356000000000001', 9000, 11500, 'in_stock', 1, 1)`).run();
  d.prepare('UPDATE devices SET supplier_id = 1 WHERE id = 1').run();
  d.prepare(`INSERT INTO devices (id, type, model, storage, ram, condition, color, imei1, purchase_cost, expected_price, status, branch_id)
             VALUES (2, 'Apple', 'iPhone 12', '64', '4', 'used', 'أبيض', '356000000000002', 9000, 11500, 'sold', 1)`).run();
  d.prepare(`INSERT INTO devices (id, type, model, storage, ram, condition, color, imei1, purchase_cost, expected_price, status, branch_id)
             VALUES (3, 'Apple', 'iPhone 11', '64', '4', 'used', 'أسود', '356000000000003', 4000, 5750, 'sold', 1)`).run();
  d.prepare(`INSERT INTO devices (id, type, model, storage, ram, condition, color, imei1, purchase_cost, expected_price, status, branch_id)
             VALUES (4, 'Apple', 'iPhone 14', '128', '6', 'new', 'أزرق', '356000000000004', 7000, 8000, 'returned', 1)`).run();

  // بيعة ١١٥٠٠ آجلة، بيعة ٥٧٥٠ مدفوعة، وبيعة ٨٠٠٠ ارتجعت (مستند RET-0001)
  d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, extra_fees, vat_amount, paid_now, status,
               created_at, cost_at_sale, client_id, invoice_number, seller_employee_name, branch_id)
             VALUES (1, 2, 11500, 0, 0, 0, 0, 'completed', ${NOW}, 9000, 1, 'SAL-000001', 'سارة', 1)`).run();
  d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, extra_fees, vat_amount, paid_now, status,
               created_at, cost_at_sale, invoice_number, seller_employee_name, branch_id)
             VALUES (2, 3, 5750, 0, 0, 0, 5750, 'completed', ${NOW}, 4000, 'SAL-000002', 'سارة', 1)`).run();
  d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, extra_fees, vat_amount, paid_now, status,
               created_at, returned_at, refund_amount, return_reason, return_invoice_number,
               cost_at_sale, client_id, invoice_number, seller_employee_name, branch_id)
             VALUES (3, 4, 8000, 0, 0, 0, 8000, 'returned', ${NOW}, ${NOW}, 8000, 'عيب مصنع',
               'RET-0001', 7000, 2, 'SAL-000003', 'سارة', 1)`).run();

  d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after,
               unit_price, total_price, paid_amount, cost_at_sale, created_at, invoice_number, branch_id)
             VALUES (1, 1, 'sale', 3, 13, 10, 40, 120, 120, 18, ${NOW}, 'SAL-000001', 1)`).run();
  d.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, quantity, quantity_before, quantity_after,
               unit_price, total_price, paid_amount, cost_price, profit, invoice_number, created_at, branch_id)
             VALUES (1, 1, 2, 4, 2, 2600, 5200, 5200, 1800, 1600, 'RPS-000001', ${NOW}, 1)`).run();

  // تذكرة مسلَّمة: إيرادها ٤٠٠٠، مدفوع ٢٦٠٠، قطعها ١٨٠٠ (واحدة تالفة كمان)
  d.prepare(`INSERT INTO repair_tickets (id, ticket_no, client_id, customer_name, issue_description, status,
               total_cost, created_at, delivered_at, assigned_tech_name, branch_id)
             VALUES (1, 'T-0001', 1, 'أحمد علي', 'شاشة مكسورة', 'delivered', 4000, ${NOW}, ${NOW}, 'سارة', 1)`).run();
  d.prepare(`INSERT INTO repair_events (ticket_id, event_type, from_status, to_status, created_at, branch_id)
             VALUES (1, 'status_change', 'ready', 'delivered', ${NOW}, 1)`).run();
  d.prepare("INSERT INTO repair_payments (id, ticket_id, kind, amount, method, created_at, branch_id) VALUES (1, 1, 'partial', 2600, 'cash', " + NOW + ", 1)").run();
  d.prepare(`INSERT INTO repair_ticket_parts (id, ticket_id, part_id, qty, unit_cost, unit_price, status, created_at, branch_id)
             VALUES (1, 1, 1, 1, 1800, 2600, 'consumed', ${NOW}, 1)`).run();
  d.prepare(`INSERT INTO repair_ticket_parts (id, ticket_id, part_id, qty, unit_cost, unit_price, status, created_at, branch_id)
             VALUES (2, 1, 1, 1, 1800, 2600, 'damaged', ${NOW}, 1)`).run();
  d.prepare(`INSERT INTO repair_invoices (id, ticket_id, invoice_no, subtotal_labor, subtotal_parts, created_at, branch_id)
             VALUES (1, 1, 'RI-0001', 1400, 2600, ${NOW}, 1)`).run();
  d.prepare(`INSERT INTO repair_invoice_items (id, invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id)
             VALUES (1, 1, 'part', 1, 'شاشة iPhone 13', 1, 2600, 2600, 1)`).run();

  d.prepare(`INSERT INTO purchases (id, device_id, source_type, party_name, supplier_id, total_cost, paid_now,
               payment_method, created_at, branch_id)
             VALUES (1, 1, 'vendor', 'مورد الأجهزة', 1, 9000, 9000, 'cash', ${NOW}, 1)`).run();
  d.prepare(`INSERT INTO supplier_transactions (id, supplier_id, type, amount, notes, created_at, branch_id)
             VALUES (1, 1, 'purchase', 9000, 'شراء جهاز', ${NOW}, 1)`).run();

  // الدرج ١٠٠٠٠، الخزنة ١٨٥٠٠
  d.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, created_at, wallet_type, wallet_id, branch_id)
             VALUES (1, 'in', 11500, 'sale', 'بيع جهاز', ${NOW}, 'cash', 1, 1)`).run();
  d.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, created_at, wallet_type, wallet_id, branch_id)
             VALUES (2, 'out', 1500, 'expense', 'كهرباء', ${NOW}, 'cash', 1, 1)`).run();
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, created_at, branch_id)
             VALUES ('deposit', 20000, 'capital', 'رأس مال', ${NOW}, 1)`).run();
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, sub_type, description, affects_profit, created_at, branch_id)
             VALUES ('expense', 1500, 'operating_expense', 'operating_expense', 'كهرباء', 1, ${NOW}, 1)`).run();

  // عمولة التحويل تُكتب في الدرج كما يكتبها معالجهم (`money_transfer_commission_<id>`)
  d.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, created_at, wallet_type, wallet_id, branch_id)
             VALUES (3, 'in', 50, 'money_transfer_commission_1', 'عمولة تحويل', ${NOW}, 'cash', 1, 1)`).run();

  // تحويل بعمولة ٥٠ — قسم مستقل، فربحه في حساب الشركاء
  d.prepare(`INSERT INTO money_transfers (id, transfer_type, direction, transfer_amount, commission, from_wallet_id,
               independent, created_at, branch_id)
             VALUES (1, 'customer_deposit', 'deposit', 5000, 50, 1, 1, ${NOW}, 1)`).run();

  d.prepare(`INSERT INTO partners (id, name, phone, investment_amount, total_withdrawals, profit_share_devices,
               profit_share_accessories, profit_share_all, partnership_type, status)
             VALUES (1, 'شريك أول', '0122', 100000, 20000, 30, 20, 0, 'both', 'active')`).run();
  d.prepare(`INSERT INTO partner_profit_distributions (id, partner_id, month, devices_profit, accessories_profit, total_share, status)
             VALUES (1, 1, '2026-01', 3000, 2000, 5000, 'paid')`).run();

  d.prepare(`INSERT INTO purchase_invoices (id, invoice_number, supplier_id, total_amount, paid_amount, invoice_date, created_at, branch_id)
             VALUES (1, 'PI-0001', 1, 5000, 5000, date('now','localtime'), ${NOW}, 1)`).run();
  d.prepare(`INSERT INTO purchase_invoice_items (id, invoice_id, accessory_id, quantity, unit_price, total_price, branch_id)
             VALUES (1, 1, 1, 5, 18, 90, 1)`).run();

  d.prepare(`INSERT INTO damaged_items (id, item_type, item_id, item_name, qty, unit_cost, total_loss, reason, created_at, branch_id)
             VALUES (1, 'accessory', 1, 'كابل Type-C', 1, 18, 18, 'كسر', ${NOW}, 1)`).run();

  d.prepare(`INSERT INTO warehouse_transfers (id, item_type, item_id, from_warehouse_id, to_warehouse_id, status, notes, created_at)
             VALUES (1, 'device', 1, 1, 1, 'completed', 'تحويل تجريبي', ${NOW})`).run();

  d.prepare("INSERT INTO invoice_notes (invoice_number, note, created_at) VALUES ('SAL-000001', 'ملاحظة اختبار', " + NOW + ")").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const devices = new DeviceBackend({ db: app });
  const returns = new ReturnBackend({ db: app });
  const clients = new ClientBackend({ db: app });
  const inventory = new InventoryBackend({ db: app });
  const day = new DayBackend({ db: app });
  const views = createViews({ app });

  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  // قالب `viewer` من `authz.gen.json`: يملك `reports.read` و`clients.read`
  // ولا يملك `employees`. قالب المالك لا يصلح للقياس لأن عنده
  // `resources['*']` فيتجاوز أي بند مفرد؛ والكاشير لا يملك `reports` أصلًا
  // فكان سيُرفض عند بوابة المسار قبل أن تُقاس بوابة الجدول.
  const viewerPerms = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'src', 'main', 'authz.gen.json'), 'utf8')
  ).templates.viewer;
  d.prepare("INSERT OR IGNORE INTO auth_roles (name, permissions, is_system) VALUES ('viewer', ?, 0)")
    .run(JSON.stringify(viewerPerms));
  auth.createUser({ username: 'viewer', password: 'viewer-1234', role: 'viewer' });

  const ctx = { app, slice, returns, devices, clients, inventory, day, views, auth };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const viewerSid = auth.login({ username: 'viewer', password: 'viewer-1234' }).sessionId;

  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', as]]),
    });
    return { status: res.status, body: await res.json() };
  };

  return { dir, app, db: d, views, auth, ctx, handle, call, sid, viewerSid, close: () => { app.close(); cleanup(dir); } };
}

const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) < eps;
const url = (q = '') => new URL(`elos-db://x${q}`);
const ALL = '?from=2000-01-01&to=2999-12-31';

// ══════════════════════════════════════════════════════════════════
// t164 — مطابقة مسارات شاشة التقارير
// ══════════════════════════════════════════════════════════════════

test('t164 — كل مسار تناديه شاشة التقارير مسجَّل، أو مسمّى بسببه', () => {
  // FIXTURE  ملفات `reports-*.js` + `isRegistered` + مولّد المطابقة
  // ADDS     (أ) صفر مسار «لم يُنفَّذ بعد» في مجموعة التقارير
  //          (ب) الثلاثة الباقية مجسّات لمسارات لا معالج لها عندهم أصلًا
  //          (ج) العدد الموعود: ٣٠ غير مسجَّل عند بداية القسم → صفر الآن
  const { scanTree, build } = require('../tools/route-reconcile');

  const DIR = path.join(ROOT, 'src', 'renderer');
  const NORM = /^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/i;
  const found = new Map();
  for (const f of fs.readdirSync(DIR).filter((x) => /^reports-.*\.js$/.test(x))) {
    const src = fs.readFileSync(path.join(DIR, f), 'utf8');
    const take = (raw) => {
      const r = String(raw).replace(/\/+$/, '');
      if (!NORM.test(r)) return;
      if (!found.has(r)) found.set(r, f);
    };
    for (const m of src.matchAll(/elos-db:\/\/([a-z0-9\-/]+)/gi)) take(m[1]);
    for (const m of src.matchAll(/\b(?:api|apiFn|req|request)\(\s*['"`]([a-z0-9-]+(?:\/[a-z0-9-]+)*)/gi)) take(m[1]);
  }

  assert.strictEqual(found.size, 48, `مسارات شاشة التقارير: ${found.size}`);

  // المسارات الثلاثة الباقية ليست مسارات: حلقة احتياطية في
  // `reports-people.js:339` تجرّب أسماء بديلة لفيد الصيانة، ولا معالج لأي
  // منها في `db.js` عندهم؛ و`elos-db://repairs` يردّ أولًا فلا تُبلغ أبدًا.
  const PROBES = new Set(['repair', 'repairTickets', 'maintenance']);

  const missing = [...found.keys()].filter((r) => !isRegistered(r) && !PROBES.has(r));
  assert.deepStrictEqual(missing, [], 'مسارات تقارير بلا معالج');

  for (const p of PROBES) {
    assert.ok(found.has(p), `المجسّ ${p} لم يعد يُكشف — احذفه من القائمة`);
    assert.ok(!isRegistered(p), `المجسّ ${p} صار مسارًا مسجَّلًا — القائمة قديمة`);
  }

  // المولّد نفسه يقولها: لا «لم يُنفَّذ بعد» في صفوف التقارير
  const live = build();
  const reportRows = live.rows.filter((r) => /reports-/.test(r.file) && !r.registered);
  assert.deepStrictEqual(
    reportRows.filter((r) => r.reason.code === 'later').map((r) => r.route), [],
    'مسارات تقارير مصنَّفة «لم تُنفَّذ»'
  );
  // وكل بلا-مسار مسمّى بسببه لا صامتًا
  for (const r of reportRows) {
    assert.strictEqual(r.reason.code, 'not-a-route', `${r.route}: ${r.reason.text}`);
    assert.match(r.reason.text, /not a route/);
  }

  // صحة الكنس: المسار الذي تناديه الشجرة فعلًا موجود في المولّد
  const tree = scanTree();
  assert.ok(tree.has('sales-general-stats') && tree.has('profit-statement'));
  assert.ok(Object.prototype.hasOwnProperty.call(ROUTES, 'sales-general-stats'));
  assert.ok(Object.prototype.hasOwnProperty.call(ROUTES, 'general-accounts-summary'));
});

// ══════════════════════════════════════════════════════════════════
// t165 — sales-general-stats
// ══════════════════════════════════════════════════════════════════

test('t165 — sales-general-stats: أربعة مصادر، والمجموع = مجموع الشرائح', async () => {
  // FIXTURE  جهازان مبيوعان + إكسسوار + قطع POS + قطع تذكرة
  // ADDS     (أ) الإيراد والتكلفة بالحرف لكل شريحة
  //          (ب) الإجمالي = مجموع `by_type` (البناء لا المصادفة)
  //          (ج) الربح والمتوسط محسوبان في SQL لا في JS
  const f = fixture();
  try {
    const { status, body } = await f.call(`sales-general-stats${ALL}`);
    assert.strictEqual(status, 200);

    const byKind = Object.fromEntries(body.by_type.map((t) => [t.kind, t]));
    // الأجهزة: ١١٥٠٠ (تكلفة ٩٠٠٠) + ٥٧٥٠ (تكلفة ٤٠٠٠)؛ البيعة المرتجعة صافيها صفر
    assert.strictEqual(byKind.device.count, 2);
    assert.strictEqual(byKind.device.revenue, 17250);
    assert.strictEqual(byKind.device.cost, 13000);
    // الإكسسوار: ٣ × ٤٠ = ١٢٠، التكلفة ٣ × ١٨ = ٥٤
    assert.strictEqual(byKind.accessory.revenue, 120);
    assert.strictEqual(byKind.accessory.cost, 54);
    // قطع نقطة البيع: ٢ × ٢٦٠٠ = ٥٢٠٠، التكلفة ٢ × ١٨٠٠ = ٣٦٠٠
    assert.strictEqual(byKind.repair_pos.revenue, 5200);
    assert.strictEqual(byKind.repair_pos.cost, 3600);
    // قطع التذكرة: ٢٦٠٠، التكلفة ١٨٠٠
    assert.strictEqual(byKind.repair.revenue, 2600);
    assert.strictEqual(byKind.repair.cost, 1800);

    // (ب) المجموع من الشرائح
    assert.strictEqual(body.revenue, 17250 + 120 + 5200 + 2600);
    assert.strictEqual(body.cost, 13000 + 54 + 3600 + 1800);
    assert.strictEqual(body.count, 5);
    // (ج) الربح والمتوسط
    assert.strictEqual(body.profit, body.revenue - body.cost);
    assert.ok(near(body.avg, body.revenue / body.count, 0.01));

    // البيعة المرتجعة تظهر في عدّ المرتجعات لا في الإيراد
    assert.strictEqual(body.returned_count, 1);
    assert.strictEqual(body.returned_value, 8000);

    // فلتر النوع يعطي شريحة واحدة بنفس أرقامها
    const one = await f.call(`sales-general-stats${ALL}&type=accessory`);
    assert.strictEqual(one.body.by_type.length, 1);
    assert.strictEqual(one.body.revenue, 120);

    // فلتر الحالة «مرتجع» يقرأ بتاريخ الإرجاع
    const ret = await f.call(`sales-general-stats${ALL}&status=returned`);
    assert.strictEqual(ret.body.by_type.find((t) => t.kind === 'device').count, 0);
    assert.strictEqual(ret.body.returned_value, 8000);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t166 — profit-statement
// ══════════════════════════════════════════════════════════════════

test('t166 — profit-statement: البيان من statement.js، لا نسخة ثانية', async () => {
  // FIXTURE  نفس التجهيزة
  // ADDS     (أ) الردّ مطابق حرفًا لمخرَج `computeStatement` على نفس القاعدة
  //          (ب) الأرقام المعلنة: إيراد ٢٥٢٢٠، تكلفة ٢٠٢٥٤
  //          (ج) الحقول العشرة التي تقرأها شاشة الأرباح موجودة
  const f = fixture();
  try {
    const { status, body } = await f.call(`profit-statement${ALL}`);
    assert.strictEqual(status, 200);

    const views = createViews({ app: f.app });
    views.useBranch(0);
    const direct = computeStatement(f.app.db, (a) => `1=1`, '2000-01-01', '2999-12-31');

    // (أ) نفس الكائن — لا حساب ثانٍ في المسار. windows-fix: ردّ
    // profit-statement عند الأصل بلا gross_margin (يُحسب للوحة فقط)
    // فالمسار يحذفه من مخرَج البيان — الفرق الوحيد المعلن.
    const { gross_margin: _gm, ...directRest } = JSON.parse(JSON.stringify(direct));
    assert.ok(!('gross_margin' in body), 'لا gross_margin في ردّ البيان');
    assert.deepStrictEqual(body, directRest);

    // (ب) الإيراد: ١٧٢٥٠ + ١٢٠ + ٥٢٠٠ + ٢٦٠٠ (تحصيل صيانة) + ٥٠ (عمولة) = ٢٥٢٢٠
    assert.strictEqual(body.total_revenue, 25220);
    // التكلفة: ١٣٠٠٠ + ٥٤ + ٣٦٠٠ + ٣٦٠٠ (قطع التذكرة: مستهلكة + تالفة) = ٢٠٢٥٤
    assert.strictEqual(body.total_cogs, 20254);
    assert.strictEqual(body.gross_profit, 25220 - 20254);

    // (ج) الحقول التي تقرأها `reports-finance.js:756-800`
    for (const k of ['categories', 'total_revenue', 'total_cogs', 'gross_profit',
      'operating_expenses', 'net_profit', 'margin', 'damaged']) {
      assert.ok(k in body, `حقل ناقص: ${k}`);
    }
    for (const c of ['devices', 'accessories', 'repair_parts', 'repairs', 'transfers']) {
      assert.ok(body.categories[c], `فئة ناقصة: ${c}`);
      assert.ok('revenue' in body.categories[c] && 'cost' in body.categories[c]);
    }
    assert.strictEqual(body.categories.devices.revenue, 17250);
    assert.strictEqual(body.categories.transfers.revenue, 50);
    // المصروف التشغيلي ١٥٠٠
    assert.strictEqual(body.operating_expenses, 1500);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t167 — general-accounts-summary
// ══════════════════════════════════════════════════════════════════

test('t167 — general-accounts-summary: كل رقم من مصدره الكانوني', async () => {
  // FIXTURE  عميل مدين ١٢٩٠٠، مورد ٩٠٠٠، خزنة ١٨٥٠٠، درج ١٠٠٠٠
  // ADDS     (أ) الذمم = الموجب فقط، والدائن معلَن لا مبلوع
  //          (ب) الخزينة من `safe-balance` والدرج من `cash_ledger`
  //          (ج) رصيد الشريك = الاستثمار − المسحوبات (لا نِسَب على الفلوس)
  const f = fixture();
  try {
    const { status, body } = await f.call('general-accounts-summary');
    assert.strictEqual(status, 200);

    // ١١٥٠٠ من بيعة الجهاز + ١٤٠٠ آجل التذكرة (٤٠٠٠ − ٢٦٠٠)
    assert.strictEqual(body.summary.totalClientsBalance, 12900);
    assert.strictEqual(body.summary.clientsNetBalance, 12900);
    assert.strictEqual(body.summary.debtorsCount, 1);
    assert.strictEqual(body.summary.clientsCount, 2);
    assert.strictEqual(body.summary.clientsCreditBalance, 0);

    assert.strictEqual(body.summary.totalSuppliersBalance, 9000);
    assert.strictEqual(body.summary.suppliersNetBalance, 9000);
    assert.strictEqual(body.summary.creditorsCount, 1);

    // الخزنة ٢٠٠٠٠ − ١٥٠٠، والدرج ١١٥٠٠ − ١٥٠٠ + ٥٠ عمولة تحويل
    assert.strictEqual(body.summary.totalSafeBalance, 18500);
    assert.strictEqual(body.summary.drawerBalance, 10050);
    assert.strictEqual(body.summary.cashInShop, 28550);

    // (ج) ١٠٠٠٠٠ − ٢٠٠٠٠
    assert.strictEqual(body.summary.totalPartnersBalance, 80000);
    assert.strictEqual(body.partners[0].balance, 80000);
    // النِسَب كما هي، لا مجموعة على الرصيد
    assert.strictEqual(body.partners[0].profit_share_devices, 30);

    // القوائم: العميل المدين فقط (الدائن صفر لا يظهر)
    assert.strictEqual(body.clients.length, 1);
    assert.strictEqual(body.clients[0].balance, 12900);
    assert.strictEqual(body.suppliers.length, 1);

    // التفكيك يتصالح مع الصافي: الصافي = _net، والفرق المتبقي معلَن
    assert.strictEqual(body.clientsBreakdown._net, 12900);
    assert.ok('_unexplained' in body.clientsBreakdown);
    assert.strictEqual(typeof body.clientsBreakdown.device_debts, 'number');

    // الموقف: أصول − التزامات
    assert.strictEqual(body.position.total_assets - body.position.total_liabilities, body.position.net);
    assert.ok(body.position.total_assets > 0);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t168 — suppliers + supplier-transactions
// ══════════════════════════════════════════════════════════════════

test('t168 — suppliers: الرصيد مشتق، والترقيم من SQL', async () => {
  // FIXTURE  مورد واحد برصيد ٩٠٠٠ من حركة شراء
  // ADDS     (أ) `balance` = الرصيد المشتق لا العمود الخام
  //          (ب) `page` يعطي `{data, pagination, stats}` وعدد صفحات من SQL
  //          (ج) كشف المورد يجمع الحركة ويعطي ملخصًا
  const f = fixture();
  try {
    const list = await f.call('suppliers');
    assert.strictEqual(list.status, 200);
    assert.ok(Array.isArray(list.body));
    assert.strictEqual(list.body.length, 1);
    assert.strictEqual(list.body[0].balance, 9000);

    const paged = await f.call('suppliers?page=1&pageSize=1');
    assert.ok(Array.isArray(paged.body.data));
    assert.strictEqual(paged.body.data.length, 1);
    assert.strictEqual(paged.body.pagination.total, 1);
    assert.strictEqual(paged.body.pagination.totalPages, 1);
    assert.strictEqual(paged.body.pagination.hasNext, false);
    assert.strictEqual(paged.body.stats.total_debt, 9000);

    const one = await f.call('suppliers?id=1');
    assert.strictEqual(one.body.balance, 9000);

    const tx = await f.call('supplier-transactions?supplier_id=1');
    assert.strictEqual(tx.status, 200);
    assert.strictEqual(tx.body.supplier.name, 'مورد الأجهزة');
    assert.ok(Array.isArray(tx.body.transactions));
    assert.ok(tx.body.summary);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t169 — المشتريات: الفواتير، المرتجعات، مشتريات الإكسسوار
// ══════════════════════════════════════════════════════════════════

test('t169 — purchase-invoices + detail + purchase-returns + accessory-purchases', async () => {
  // FIXTURE  فاتورة PI-0001 بعنصر إكسسوار
  // ADDS     (أ) القائمة والتفصيل، و404 لفاتورة غير موجودة
  //          (ب) المرتجعات ومشتريات الإكسسوار ومردودات قطع الغيار — أشكالها
  const f = fixture();
  try {
    const list = await f.call('purchase-invoices');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.length, 1);
    assert.strictEqual(list.body[0].invoice_number, 'PI-0001');
    assert.strictEqual(list.body[0].supplier_name, 'مورد الأجهزة');

    const detail = await f.call('purchase-invoices/1');
    assert.strictEqual(detail.status, 200);
    assert.strictEqual(detail.body.invoice.id, 1);
    assert.strictEqual(detail.body.items.length, 1);
    assert.strictEqual(detail.body.items[0].accessory_name, 'كابل Type-C');

    const missing = await f.call('purchase-invoices/99');
    assert.strictEqual(missing.status, 404);

    const rets = await f.call('purchase-returns');
    assert.strictEqual(rets.status, 200);
    assert.ok(Array.isArray(rets.body));

    const acc = await f.call('accessory-purchases');
    assert.strictEqual(acc.status, 200);
    assert.ok(Array.isArray(acc.body));

    const rpr = await f.call('repair-parts-purchase-returns');
    assert.strictEqual(rpr.status, 200);
    assert.strictEqual(rpr.body.success, true);
    assert.ok(Array.isArray(rpr.body.data));
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t170 — البحث والمخزن والهالك
// ══════════════════════════════════════════════════════════════════

test('t170 — product-search + warehouse-items + damaged-items', async () => {
  // FIXTURE  جهاز/إكسسوار/قطعة + هالك إكسسوار بـ١٨
  // ADDS     (أ) البحث يجد الثلاثة بنفس الاسم
  //          (ب) عناصر المخزن
  //          (ج) الهالك: مجموع الخسارة من SQL
  const f = fixture();
  try {
    const search = await f.call('product-search?q=شاشة');
    assert.strictEqual(search.status, 200);
    assert.ok(Array.isArray(search.body.devices));
    assert.ok(Array.isArray(search.body.accessories));
    assert.strictEqual(search.body.repair_parts.length, 1);
    assert.strictEqual(search.body.repair_parts[0].name, 'شاشة iPhone 13');

    const wh = await f.call('warehouse-items');
    assert.strictEqual(wh.status, 200);
    assert.ok(Array.isArray(wh.body.items));

    const dmg = await f.call('damaged-items');
    assert.strictEqual(dmg.status, 200);
    assert.strictEqual(dmg.body.count, 1);
    assert.strictEqual(dmg.body.total_loss, 18);
    assert.strictEqual(dmg.body.items[0].item_name, 'كابل Type-C');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t171 — مبيعات قطع الغيار، وتالف قطع التذاكر
// ══════════════════════════════════════════════════════════════════

test('t171 — repair-parts-sales + repairs/damaged-parts', async () => {
  // FIXTURE  صفّ نقطة بيع ٥٢٠٠، وقطعة تالفة على تذكرة بـ١٨٠٠
  // ADDS     (أ) صفّ المبيعات بالصافي (الخصم موزَّعًا، محسوبًا في SQL)
  //          (ب) التالف: الكمية والخسارة والخصم على الفني
  //          (ج) تاريخ غير صحيح → 400
  const f = fixture();
  try {
    const sales = await f.call('repair-parts-sales');
    assert.strictEqual(sales.status, 200);
    assert.ok(Array.isArray(sales.body));
    assert.strictEqual(sales.body.length, 1);
    assert.strictEqual(sales.body[0].total_price, 2600);
    assert.strictEqual(sales.body[0].discount, 0);
    assert.strictEqual(sales.body[0].part_name, 'شاشة iPhone 13');

    const dmg = await f.call(`repairs/damaged-parts${ALL}`);
    assert.strictEqual(dmg.status, 200);
    assert.strictEqual(dmg.body.count, 1);
    assert.strictEqual(dmg.body.total_qty, 1);
    assert.strictEqual(dmg.body.total_loss, 1800);
    assert.strictEqual(dmg.body.items[0].ticket_no, 'T-0001');
    assert.strictEqual(dmg.body.items[0].charged_to, 'shop');
    assert.strictEqual(dmg.body.items[0].in_parts_cost, true);

    const bad = await f.call('repairs/damaged-parts?from=xx&to=yy');
    assert.strictEqual(bad.status, 400);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t172 — تواريخ المنتجات
// ══════════════════════════════════════════════════════════════════

test('t172 — accessory-history + device-history + repair-part-history', async () => {
  // FIXTURE  صنف بحركة بيع، جهاز بشراء وتحويل مخزن، قطعة بلا حركات
  // ADDS     (أ) تاريخ الإكسسوار: حركة واحدة بمبلغها
  //          (ب) تاريخ الجهاز: الشراء والتحويل والمخزن
  //          (ج) تاريخ القطعة: المصدر غائب، و404 لغير الموجود
  const f = fixture();
  try {
    const acc = await f.call('accessory-history/1');
    assert.strictEqual(acc.status, 200);
    assert.strictEqual(acc.body.accessory.name, 'كابل Type-C');
    assert.strictEqual(acc.body.movements.length, 1);
    assert.strictEqual(acc.body.movements[0].total_price, 120);
    assert.strictEqual(acc.body.movements[0].quantity, 3);

    const dev = await f.call('device-history/1');
    assert.strictEqual(dev.status, 200);
    assert.strictEqual(dev.body.purchase.total_cost, 9000);
    assert.strictEqual(dev.body.sale, null);
    assert.strictEqual(dev.body.transfers.length, 1);
    assert.strictEqual(dev.body.warehouse_name, 'المخزن الرئيسي');
    assert.strictEqual(dev.body.supplier.name, 'مورد الأجهزة');

    const dev2 = await f.call('device-history/2');
    assert.strictEqual(dev2.body.sale.invoice_number, 'SAL-000001');

    const part = await f.call('repair-part-history/1');
    assert.strictEqual(part.status, 200);
    assert.strictEqual(part.body.part.name, 'شاشة iPhone 13');
    assert.strictEqual(part.body.movements.length, 0);
    assert.strictEqual(part.body.source.type, null);

    const missing = await f.call('device-history/999');
    assert.strictEqual(missing.status, 404);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t173 — invoice/:number
// ══════════════════════════════════════════════════════════════════

test('t173 — invoice/:number: فاتورة بيع ومستند مرتجع', async () => {
  // FIXTURE  SAL-000001 فيها جهاز وإكسسوار، وRET-0001 مرتجع جهاز
  // ADDS     (أ) الأصناف الثلاثة أنواع والإجماليات من SQL
  //          (ب) رقم `RET-` مستند مرتجع مستقل يشاور على الأصل
  //          (ج) 404 لرقم غير موجود
  const f = fixture();
  try {
    const inv = await f.call('invoice/SAL-000001');
    assert.strictEqual(inv.status, 200);
    assert.strictEqual(inv.body.items.length, 2);
    assert.strictEqual(inv.body.total_amount, 11620);
    assert.strictEqual(inv.body.devices_count, 1);
    assert.strictEqual(inv.body.accessories_count, 3);
    assert.strictEqual(inv.body.invoice_note, 'ملاحظة اختبار');
    assert.strictEqual(inv.body.seller_name, 'سارة');
    assert.strictEqual(inv.body.status, 'completed');
    // مفتاح نصّي لا رقمي: الرقم يُحفظ كما هو
    assert.strictEqual(inv.body.invoice_number, 'SAL-000001');

    const ret = await f.call('invoice/RET-0001');
    assert.strictEqual(ret.status, 200);
    assert.strictEqual(ret.body.is_return, true);
    assert.strictEqual(ret.body.total_amount, 8000);
    assert.strictEqual(ret.body.source_invoice_number, 'SAL-000003');
    assert.strictEqual(ret.body.status, 'returned');
    assert.strictEqual(ret.body.return_reason, 'عيب مصنع');

    const missing = await f.call('invoice/NOPE-1');
    assert.strictEqual(missing.status, 404);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t174 — partner-calculate-profits
// ══════════════════════════════════════════════════════════════════

test('t174 — partner-calculate-profits: النسب على الصافي بعد الخصم', async () => {
  // FIXTURE  شريك ٣٠٪ أجهزة و٢٠٪ إكسسوار؛ ربح إجمالي ٦٤١٦ ومصروف ١٥٠٠
  // ADDS     (أ) الربح الإجمالي من شظايا `statsSelect` نفسها
  //          (ب) الخصم يوزَّع بنسبة الربح الموجب، والحصة = النسبة × الصافي
  //          (ج) الفترة الحرّة (from/to) مثل الشهر
  const f = fixture();
  try {
    const { status, body } = await f.call('partner-calculate-profits', 'POST',
      { from: '2000-01-01', to: '2999-12-31' });
    assert.strictEqual(status, 200);
    assert.strictEqual(body.ok, true);

    // ٤٢٥٠ أجهزة (٢٥٠٠ من بيعة + ١٧٥٠ من التانية) + ٦٦ إكسسوار
    // + ١٦٠٠ قطع POS + ٤٠٠ صيانة (٤٠٠٠ إيراد − ٣٦٠٠ قطع، والتالف داخل التكلفة)
    // + ٥٠ تحويلات = ٦٣٦٦
    assert.strictEqual(body.summary.devices_profit_gross, 4250);
    assert.strictEqual(body.summary.accessories_profit_gross, 66);
    assert.strictEqual(body.summary.repair_parts_profit_gross, 1600);
    assert.strictEqual(body.summary.repairs_profit_gross, 400);
    assert.strictEqual(body.summary.transfers_profit_gross, 50);
    assert.strictEqual(body.summary.gross_profit, 6366);
    assert.strictEqual(body.summary.total_deductions, 1500);
    assert.strictEqual(body.summary.net_profit, 4866);

    // (ب) الحصة: صافي الأجهزة = ٤٢٥٠ − ١٥٠٠×(٤٢٥٠/٦٣٦٦)، ثم ٣٠٪ منه
    const netDev = 4250 - 1500 * (4250 / 6366);
    const netAcc = 66 - 1500 * (66 / 6366);
    assert.ok(near(body.summary.devices_profit, netDev, 0.02), `صافي الأجهزة ${body.summary.devices_profit}`);
    assert.ok(near(body.summary.accessories_profit, netAcc, 0.02));
    assert.ok(near(body.distributions[0].partner_devices_share, netDev * 0.3, 0.02));
    assert.ok(near(body.distributions[0].partner_accessories_share, netAcc * 0.2, 0.02));
    assert.ok(near(body.distributions[0].total_share, netDev * 0.3 + netAcc * 0.2, 0.02));
    assert.strictEqual(body.distributions[0].partner_name, 'شريك أول');

    // (ج) الشهر يعطي نفس المجموع لأن كل الصفوف اليوم
    const month = await f.call('partner-calculate-profits', 'POST', { month: '2026-01' });
    assert.strictEqual(month.status, 200);
    assert.strictEqual(month.body.summary.period.from, '2026-01-01');
    assert.strictEqual(month.body.summary.period.to, '2026-01-31');

    // فترة بلا شركاء: `ok:false` برسالة، لا صفر صامت
    const bad = await f.call('partner-calculate-profits', 'POST', { from: 'x', to: 'y' });
    assert.strictEqual(bad.status, 400);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t175 — export-csv
// ══════════════════════════════════════════════════════════════════

test('t175 — export-csv: نصّ CSV، وبوابة الجدول لا بوابة التقارير وحدها', async () => {
  // FIXTURE  ثلاث مبيعات + موظفة؛ ودور بلا `employees.read`
  // ADDS     (أ) CSV بترويسة BOM وعدد صفوف صحيح
  //          (ب) جدول غير مدعوم → 400
  //          (ج) جدول بلا صلاحيته → 403 ولو كان «التقارير» مسموحًا
  const f = fixture();
  try {
    const sales = await f.call('export-csv?table=sales');
    assert.strictEqual(sales.status, 200);
    assert.strictEqual(sales.body.count, 3);
    assert.strictEqual(sales.body.table, 'sales');
    assert.ok(sales.body.csv.startsWith('\uFEFF'), 'BOM لـExcel العربي');
    const lines = sales.body.csv.replace('\uFEFF', '').split('\n');
    assert.strictEqual(lines.length, 4, 'ترويسة + ٣ صفوف');
    assert.match(lines[0], /invoice_number/);
    assert.match(sales.body.csv, /SAL-000001/);

    const bad = await f.call('export-csv?table=nope');
    assert.strictEqual(bad.status, 400);

    // (ج) «التقارير» مسموحة للكاشير، و`employees` ليست
    const denied = await f.call('export-csv?table=employees', 'GET', null, f.viewerSid);
    assert.strictEqual(denied.status, 403);
    // ونفس المستخدم يصدّر ما يملكه
    const ok = await f.call('export-csv?table=clients', 'GET', null, f.viewerSid);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body.count, 2);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t176 — الخزينة والدرج والعمولات
// ══════════════════════════════════════════════════════════════════

test('t176 — safe-balance + cash-balance + transfers + extra-profits + return-fees', async () => {
  // FIXTURE  خزنة ١٨٥٠٠، درج ١٠٠٠٠، تحويل بعمولة ٥٠، مرتجع بـ٨٠٠٠
  // ADDS     (أ) أرصدة الخزينة والدرج من مصدر واحد
  //          (ب) ملخص التحويلات والعمولات
  //          (ج) رسوم المرتجع — صفر هنا لأن العمود فارغ، لا محسوبًا في JS
  const f = fixture();
  try {
    const safe = await f.call('safe-balance');
    assert.strictEqual(safe.status, 200);
    assert.strictEqual(safe.body.balance, 18500);

    const cash = await f.call('cash-balance');
    assert.strictEqual(cash.status, 200);
    assert.ok(['user', 'system'].includes(cash.body.scope));
    assert.strictEqual(typeof cash.body.balance, 'number');

    const tr = await f.call('money-transfers-summary');
    assert.strictEqual(tr.status, 200);
    assert.strictEqual(tr.body.count, 1);
    assert.strictEqual(tr.body.total_commission, 50);
    assert.strictEqual(tr.body.total_amount, 5000);

    const extra = await f.call('dashboard-extra-profits');
    assert.strictEqual(extra.status, 200);
    assert.strictEqual(extra.body.transfer_commissions, 50);
    assert.strictEqual(extra.body.total, extra.body.extra_profits + extra.body.transfer_commissions);

    const fees = await f.call(`sales-return-fees${ALL}`);
    assert.strictEqual(fees.status, 200);
    // البيعة المرتجعة بلا `return_fee` ⇒ صفر، والرقم من SUM لا من حساب
    assert.strictEqual(fees.body.devices, 0);
    assert.strictEqual(fees.body.accessories_full, 0);
    assert.strictEqual(fees.body.parts_full, 0);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t177 — أشكال التقارير على مسارات المخزون
//
// تبويبا «الأجهزة» و«الإكسسوارات» يطلبان شكلين غير القائمة: ملخّصًا
// (`report_summary=true`) وصفحة (`page`). الجسر كان يردّ مصفوفة في الحالتين،
// فالشاشة تقرأ `data.data` فلا تجد شيئًا وتعرض صفرًا فوق مخزون موجود.
// هذا الاختبار يثبّت الشكلين وأرقامهما.
// ══════════════════════════════════════════════════════════════════

test('t177 — inventory/accessories: report_summary وpage وinventory-stats وcapital_summary', async () => {
  // FIXTURE  أربعة أجهزة (١ بالمخزن، ٢ مباعان، ١ مرتجع) وإكسسوار واحد بكمية ١٠
  // ADDS     (أ) ملخّص الأجهزة: الحالات والماركات والمبالغ من SQL
  //          (ب) صفحة الأجهزة: `{data, pagination}` كما `paginatedJson` عندهم
  //          (ج) ملخّص الإكسسوارات: الكميات والقيمة والمخزون المنخفض
  //          (د) صفحة الإكسسوارات: `{rows, total, page, pageSize}`
  //          (هـ) `inventory-stats?report_summary` و`repair-parts?capital_summary`
  const f = fixture();
  try {
    // ── (أ) ملخّص الأجهزة ──
    const summary = await f.call('inventory?report_summary=true');
    assert.strictEqual(summary.status, 200);
    assert.strictEqual(summary.body.total, 4);
    assert.deepStrictEqual(summary.body.statusCounts, { in_stock: 1, sold: 2, returned: 1 });
    assert.deepStrictEqual(summary.body.brandCounts, { Apple: 4 });
    assert.strictEqual(summary.body.stockValue, 9000, 'قيمة المخزون = تكلفة الواقف');
    assert.strictEqual(summary.body.soldValue, 17250, '١١٥٠٠ + ٥٧٥٠');
    assert.strictEqual(summary.body.soldCost, 13000, '٩٠٠٠ + ٤٠٠٠');

    // ── (ب) صفحة الأجهزة ──
    const page = await f.call('inventory?page=1&pageSize=50');
    assert.strictEqual(page.status, 200);
    assert.strictEqual(page.body.data.length, 4);
    assert.deepStrictEqual(page.body.pagination, {
      page: 1, pageSize: 50, total: 4, totalPages: 1, hasNext: false, hasPrev: false,
    });
    const first = page.body.data.find((r) => r.id === 2);
    assert.strictEqual(first.sell_price, 11500, 'آخر بيعة مكتملة');
    assert.ok('warehouse_display_name' in first && 'imei1' in first, 'أعمدة جدولهم');

    const soldOnly = await f.call('inventory?page=1&pageSize=50&status=sold');
    assert.strictEqual(soldOnly.body.data.length, 2);
    assert.strictEqual(soldOnly.body.pagination.total, 2);

    // صفحة ثانية بلا صفوف: `hasNext` يتبع الحساب في SQL لا في JS
    const paged = await f.call('inventory?page=2&pageSize=10');
    assert.strictEqual(paged.body.data.length, 0);
    assert.strictEqual(paged.body.pagination.totalPages, 1);
    assert.strictEqual(paged.body.pagination.hasNext, false);

    // ── (ج) ملخّص الإكسسوارات ──
    const accSummary = await f.call('accessories?report_summary=true&threshold=5');
    assert.strictEqual(accSummary.status, 200);
    assert.strictEqual(accSummary.body.total, 1);
    assert.strictEqual(accSummary.body.totalQty, 10);
    // windows-fix: stockValue عند الأصل يبقى 0 (رجل cost_price ميتة)
    // وcapitalCost وحده يجمع ١٠ × ١٨ — غرابة منقولة حرفيًا.
    assert.strictEqual(accSummary.body.stockValue, 0, 'stockValue ميت عند الأصل');
    assert.strictEqual(accSummary.body.capitalCost, 180, '١٠ × ١٨');
    assert.strictEqual(accSummary.body.lowStock, 0, '١٠ > ٥');
    assert.deepStrictEqual(accSummary.body.categoryQty, { كابلات: 10 });

    // ── (د) صفحة الإكسسوارات ──
    const accPage = await f.call('accessories?page=1&pageSize=50&threshold=5');
    assert.strictEqual(accPage.status, 200);
    assert.strictEqual(accPage.body.rows.length, 1);
    assert.strictEqual(accPage.body.total, 1);
    assert.strictEqual(accPage.body.page, 1);
    assert.strictEqual(accPage.body.pageSize, 50);
    assert.ok('sales_count' in accPage.body.rows[0], 'عمود جدولهم');

    // العتبة تُستخدم فقط حين `min_stock` صفر أو فارغ — نفس
    // `COALESCE(NULLIF(min_stock, 0), @threshold)` عندهم. الصنف هنا
    // `min_stock = 5`، فالعتبة ٥٠ لا تُلغيها و١٠ > ٥ ⇒ صفر صفوف.
    const accLow = await f.call('accessories?page=1&pageSize=50&stock=low&threshold=50');
    assert.strictEqual(accLow.body.total, 0, 'min_stock المكتوب يغلب العتبة');

    // والعكس: `stock=available` بنفس العتبة يبقى صفًّا واحدًا (١٠ > ٥)
    const accAvailable = await f.call('accessories?page=1&pageSize=50&stock=available&threshold=5');
    assert.strictEqual(accAvailable.body.total, 1);

    // ── (هـ) الملخّصان الآخران ──
    const invStats = await f.call('inventory-stats?report_summary=true');
    assert.strictEqual(invStats.status, 200);
    assert.strictEqual(invStats.body.count, 1);
    assert.strictEqual(invStats.body.totalCost, 9000);
    assert.strictEqual(invStats.body.soldCount, 2);
    assert.strictEqual(invStats.body.soldValue, 17250);
    assert.strictEqual(invStats.body.soldCost, 13000);
    assert.deepStrictEqual(invStats.body.products.map((p) => [p.name, p.qty, p.revenue]),
      [['iPhone 12', 1, 11500], ['iPhone 11', 1, 5750]]);
    // windows-fix: lastDate تاريخ آخر بيعة فعلي لا '' المخترعة قديمًا
    assert.strictEqual(invStats.body.clients.length, 1);
    assert.deepStrictEqual(
      { name: invStats.body.clients[0].name, count: invStats.body.clients[0].count, total: invStats.body.clients[0].total },
      { name: 'نقدي', count: 2, total: 17250 });
    assert.match(invStats.body.clients[0].lastDate, /^\d{4}-\d{2}-\d{2}/, 'lastDate تاريخ حقيقي');

    const parts = await f.call('repair-parts?capital_summary=true');
    assert.strictEqual(parts.status, 200);
    assert.strictEqual(parts.body.totalItems, 1);
    assert.strictEqual(parts.body.totalQty, 2);
    assert.strictEqual(parts.body.totalCost, 3600, '٢ × ١٨٠٠');

    // ── القائمة العادية لم تتغيّر: مصفوفة، لا كائن ──
    const plain = await f.call('inventory?limit=100000');
    assert.ok(Array.isArray(plain.body), '/inventory بلا page يبقى مصفوفة');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t178 — تقرير الضريبة ولقطة الزكاة
//
// آخر مسارين تناديهما تبويبات التقارير وكانا «قيد التنفيذ»: إقرار ضريبة
// القيمة المضافة (`vat-report.js`)، ولقطة وعاء الزكاة (`tax-estimator.js`).
// الأول يضرب نصيب الصفّ الذي لم يُرجع في المبلغ **داخل SQL**، والثاني
// يجمع النقدية والمخزون والديون من مصادرها الكانونية.
// ══════════════════════════════════════════════════════════════════

test('t178 — vat-report: ثلاثة أنواع ونسبة المرتجع · zakat-business-snapshot: الوعاء', async () => {
  // FIXTURE  نفس التجهيزة، ثم ضريبة مسجّلة على ثلاث فواتير (جهاز وإكسسوار
  //          وقطعة)، وجهاز مرتجع بضريبة. والزكاة من خزنة ١٨٥٠٠ ودرج ١٠٠٥٠.
  // ADDS     (أ) الإقرار: عدد الفواتير، والوعاء، والضريبة، والمستحقّ
  //          (ب) المرتجع كاملًا: وعاؤه صفر وضريبته تذهب إلى `vat_returned`
  //          (ج) تفصيل الأنواع واليوم
  //          (د) لقطة الزكاة: نقدية ومخزون وديون، وصفوف التفصيل
  const f = fixture();
  try {
    const d = f.db;
    d.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'vatEnabled', 'true', 'general')").run();
    d.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'vatRate', '14', 'general')").run();
    d.prepare('UPDATE sales SET vat_amount = 706.14, vat_rate = 14 WHERE id = 2').run();
    d.prepare('UPDATE sales SET vat_amount = 982.46, vat_rate = 14 WHERE id = 3').run();
    d.prepare('UPDATE accessory_movements SET vat_amount = 14.74, vat_rate = 14 WHERE id = 1').run();
    d.prepare('UPDATE repair_parts_pos_sales SET vat_amount = 319.30, vat_rate = 14 WHERE id = 1').run();

    // ── (أ) الإقرار ──
    const vat = await f.call(`vat-report${ALL}`);
    assert.strictEqual(vat.status, 200);
    assert.strictEqual(vat.body.enabled, true);
    assert.strictEqual(vat.body.rate, 14);
    // ٤ صفوف، ٣ منها لم تُرجع ⇒ ٣ فواتير
    assert.strictEqual(vat.body.totals.rows, 4);
    assert.strictEqual(vat.body.totals.invoices, 3);
    assert.strictEqual(vat.body.totals.taxable, 10029.82, '5043.86 + 105.26 + 4880.70');
    assert.strictEqual(vat.body.totals.vat, 1040.18, '706.14 + 14.74 + 319.30');

    // ── (ب) المرتجع كاملًا ──
    assert.strictEqual(vat.body.totals.vat_returned, 982.46, 'ضريبة الجهاز المرتجع');
    const returned = vat.body.invoices.find((r) => r.kind === 'device' && r.returned_ratio === 1);
    assert.ok(returned, 'صفّ المرتجع موجود');
    assert.strictEqual(returned.taxable, 0);
    assert.strictEqual(returned.vat, 0);
    // windows-fix: صفوف الفواتير عند الأصل بلا حقل vat_returned —
    // المرتجع في المجاميع والأنواع فقط (أعلاه وأسفل).
    assert.ok(!('vat_returned' in returned), 'لا vat_returned على صفّ الفاتورة');
    assert.strictEqual(vat.body.by_kind.device.vat_returned, 982.46);

    // ── (ج) الأنواع واليوم ──
    assert.deepStrictEqual(Object.keys(vat.body.by_kind).sort(), ['accessory', 'device', 'repair_part']);
    assert.strictEqual(vat.body.by_kind.accessory.taxable, 105.26, '١٢٠ − ١٤.٧٤');
    assert.strictEqual(vat.body.by_kind.repair_part.vat, 319.30);
    assert.strictEqual(vat.body.by_day.length, 1);
    assert.strictEqual(vat.body.by_day[0].invoices, 3);

    // ── (د) لقطة الزكاة ──
    const z = await f.call('zakat-business-snapshot');
    assert.strictEqual(z.status, 200);
    assert.strictEqual(z.body.success, true);
    assert.strictEqual(z.body.cash, 29050, 'خزنة ١٨٥٠٠ + درج ١٠٠٥٠ + محفظة تحويل ٥٠٠');
    assert.strictEqual(z.body.cashBreakdown.safeBalance, 18500);
    assert.strictEqual(z.body.cashBreakdown.drawerBalance, 10050);
    assert.strictEqual(z.body.cashBreakdown.transferWallets, 500);
    assert.strictEqual(z.body.inventory, 17100, 'جهاز ١١٥٠٠ + إكسسوار ٤٠٠ + قطع ٥٢٠٠');
    assert.strictEqual(z.body.inventoryBreakdown.devices, 11500);
    assert.strictEqual(z.body.inventoryBreakdown.accessories, 400);
    assert.strictEqual(z.body.inventoryBreakdown.repairParts, 5200);
    assert.strictEqual(z.body.receivables, 12900);
    assert.strictEqual(z.body.payables, 9000);
    assert.ok(z.body.receivableRows.length >= 1, 'صفوف ديون العملاء');
    assert.strictEqual(z.body.payableRows[0].name, 'مورد الأجهزة');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t179 — PUT /edit-invoice-item (db.js:9235)
//
// زرّ «تعديل الفاتورة» في تبويب الفواتير ينادي هذا المسار. كتابة كاملة:
// تعديل السعر والخصم والمدفوع، وعكس قيد الدرج القديم، وكتابة الجديد،
// وسطر في `audit_log`. الضريبة والإجمالي والربح تُحسب في SQL لا هنا.
// ══════════════════════════════════════════════════════════════════

test('t179 — edit-invoice-item: الأجهزة والإكسسوار والقطع، والبوابات', async () => {
  // FIXTURE  بيعة جهاز ٥٧٥٠ مدفوعة، بيعة إكسسوار ١٢٠، وبيع قطعة ٥٢٠٠
  // ADDS     (أ) جهاز: السعر الجديد يُكتب، والدرج يستقبل القيد الجديد
  //          (ب) إكسسوار: الإجمالي = وحدة × كمية
  //          (ج) قطعة: الربح يُعاد حسابه في SQL
  //          (د) البوابات: كلمة مرور خطأ ٤٠١ · سبب ناقص ٤٠٠ · مرتجع ٤٠٩
  //          (هـ) سطر تدقيق واحد على الأقل
  const f = fixture();
  try {
    const base = {
      admin_password: 'owner-1234',
      edit_reason: 'تصحيح سعر',
    };

    // ── (أ) جهاز ──
    const dev = await f.call('edit-invoice-item', 'PUT', Object.assign({}, base, {
      sale_id: 2, item_type: 'device', invoice_number: 'SAL-000002',
      new_sell_price: 6000, new_discount: 100, new_paid_amount: 5900,
    }));
    assert.strictEqual(dev.status, 200, JSON.stringify(dev.body));
    assert.strictEqual(dev.body.ok, true);
    assert.strictEqual(dev.body.new_values.sell_price, 6000);
    assert.strictEqual(dev.body.new_values.discount, 100);
    assert.strictEqual(dev.body.new_values.paid_now, 5900);
    const saleRow = f.db.prepare('SELECT sell_price, discount, paid_now FROM sales WHERE id = 2').get();
    assert.deepStrictEqual(
      { price: saleRow.sell_price, off: saleRow.discount, paid: saleRow.paid_now },
      { price: 6000, off: 100, paid: 5900 }
    );
    const ledger = f.db.prepare("SELECT amount FROM cash_ledger WHERE ref = 'sale' AND kind = 'in' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(ledger.amount, 5900, 'قيد الدرج الجديد بالمدفوع الجديد');

    // ── (ب) إكسسوار: ٤٥ × ٣ = ١٣٥ ──
    const acc = await f.call('edit-invoice-item', 'PUT', Object.assign({}, base, {
      sale_id: 1, item_type: 'accessory', invoice_number: 'SAL-000001',
      new_sell_price: 45, new_discount: 0, new_paid_amount: 135,
    }));
    assert.strictEqual(acc.status, 200, JSON.stringify(acc.body));
    assert.strictEqual(acc.body.new_values.total_price, 135);
    assert.strictEqual(f.db.prepare('SELECT total_price FROM accessory_movements WHERE id = 1').get().total_price, 135);

    // ── (ج) قطعة: ٢٧٠٠ × ٢ = ٥٤٠٠، والتكلفة ٣٦٠٠ ⇒ ربح ١٨٠٠ ──
    const part = await f.call('edit-invoice-item', 'PUT', Object.assign({}, base, {
      sale_id: 1, item_type: 'repair_part', invoice_number: 'RPS-000001',
      new_sell_price: 2700, new_discount: 0, new_paid_amount: 5400,
    }));
    assert.strictEqual(part.status, 200, JSON.stringify(part.body));
    assert.strictEqual(part.body.new_values.total_price, 5400);
    assert.strictEqual(f.db.prepare('SELECT profit FROM repair_parts_pos_sales WHERE id = 1').get().profit, 1800);

    // ── (د) البوابات ──
    const wrong = await f.call('edit-invoice-item', 'PUT', Object.assign({}, base, {
      admin_password: 'خطأ', sale_id: 2, item_type: 'device', invoice_number: 'SAL-000002',
      new_sell_price: 1, new_discount: 0, new_paid_amount: 0,
    }));
    assert.strictEqual(wrong.status, 401);

    const noReason = await f.call('edit-invoice-item', 'PUT', {
      admin_password: 'owner-1234', sale_id: 2, item_type: 'device', invoice_number: 'SAL-000002',
      new_sell_price: 1, new_discount: 0, new_paid_amount: 0,
    });
    assert.strictEqual(noReason.status, 400);

    const returned = await f.call('edit-invoice-item', 'PUT', Object.assign({}, base, {
      sale_id: 3, item_type: 'device', invoice_number: 'SAL-000003',
      new_sell_price: 1, new_discount: 0, new_paid_amount: 0,
    }));
    assert.strictEqual(returned.status, 409);

    const overDiscount = await f.call('edit-invoice-item', 'PUT', Object.assign({}, base, {
      sale_id: 2, item_type: 'device', invoice_number: 'SAL-000002',
      new_sell_price: 100, new_discount: 200, new_paid_amount: 0,
    }));
    assert.strictEqual(overDiscount.status, 400);

    // ── (هـ) التدقيق ──
    const audit = f.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'INVOICE_ITEM_EDITED'").get().c;
    assert.strictEqual(audit, 3, 'سطر لكل تعديل ناجح');
  } finally { f.close(); }
});
