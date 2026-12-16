'use strict';

/**
 * اختبارات المرحلة 14 — إغلاق التوصيل، ولوحة المال، وشاشة المستخدمين.
 *
 *   t145 — مطابقة المسارات: كل مسار تناديه الشجرة له حكم، وتقرير الإقلاع بلا بديل
 *   t146 — repair-parts-pos-sales   db.js:27816
 *   t147 — repairs (+ changestamp)  db.js:34405
 *   t148 — purchases (+ stats/page) db.js:10296
 *   t149 — shift-closings           db.js:19735
 *   t150 — dashboard-alerts         db.js:18037
 *   t151 — drawer-wallets-balance   db.js:31876  (أرصدة الدرج من cash_ledger)
 *   t152 — loyalty-summary          db.js:13329
 *   t153 — money-transfers          db.js:28114
 *   t154 — my-sales-target          db.js:22943
 *   t155 — reminders                db.js:18262
 *   t156 — repair-parts-purchases   db.js:39883
 *   t157 — held-invoices + detail + held-settings   db/held-invoices.js
 *   t158 — shortages + summary      db.js:29460 · :2028
 *   t159 — البيان: عشرة حقول مقابل حرفيات محسوبة باليد
 *   t160 — مستخدم من شاشتهم: إنشاء ← دخول ← قائمة ← تعطيل ← رفض
 *   t161 — يوم عمل: سبع خطوات، والفحص في SQL، وجدول طفرات
 *   t162 — وجهة كل دور مبذور صفحة حقيقية على القرص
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
const { createElosDb, ROUTES } = require('../src/main/elos-db');
const { createAuth, roleTemplates } = require('../src/main/auth');
const { entryPage, landingRoute, pageFileFor } = require('../src/main/entry-page');
const { runDay } = require('../tools/day-script');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const NOW = "datetime('now','localtime')";
const YESTERDAY = "datetime('now','localtime','-1 day')";
const TEN_DAYS_AGO = "datetime('now','localtime','-10 day')";

// ══════════════════════════════════════════════════════════════════
// التجهيزة — قاعدة كاملة، وكل صفّ مكتوب بـSQL صريح
// ══════════════════════════════════════════════════════════════════

/**
 * كل صفّ هنا مقصود: أرقامه هي التي تُقارَن بالحرفيات في t159.
 * لا نستعمل الشريحة للبذر حتى يكون المُدخل معروفًا بالكامل، والمُخرَج
 * هو ما نقيسه — إلا في t161 حيث الشريحة نفسها هي موضوع القياس.
 */
function fixture() {
  const dir = tempDir('elos-p14-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath, schemaPath: path.join(ROOT, 'src', 'db', 'schema', 'elos-schema.sql') });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (1, 'HQ', 'الفرع الرئيسي', '0100', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, phone, is_hq, is_active) VALUES (2, 'TNT', 'فرع طنطا', '0400', 0, 1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const s = d.prepare('INSERT INTO settings (branch_id, key, value, category) VALUES (0, ?, ?, ?)');
  s.run('currency', 'EGP', 'general');
  s.run('decimal_places', '2', 'general');
  s.run('shop_name', 'محل الاختبار', 'general');

  d.prepare("INSERT INTO payment_wallets (id, name, type, provider, is_default, is_active, branch_id) VALUES (1, 'كاش', 'cash', NULL, 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, provider, is_default, is_active, branch_id) VALUES (2, 'فودافون', 'mobile_wallet', 'vodafone', 0, 1, 1)").run();

  d.prepare("INSERT INTO suppliers (id, name, phone, is_active, branch_id) VALUES (1, 'مورد الأجهزة', '0111', 1, 1)").run();

  d.prepare(`INSERT INTO employees (id, name, job_title, salary, hire_date, status, monthly_target, target_scope, branch_id)
             VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 50000, 'all', 1)`).run();

  d.prepare("INSERT INTO clients (id, name, phone, is_active, branch_id) VALUES (1, 'أحمد علي', '01000000001', 1, 1)").run();
  d.prepare("INSERT INTO clients (id, name, phone, is_active, branch_id) VALUES (2, 'منى حسن', '01000000002', 1, 1)").run();

  d.prepare(`INSERT INTO accessories (id, name, category, barcode, purchase_price, sale_price, quantity, min_stock, is_active, branch_id)
             VALUES (1, 'كابل Type-C', 'كابلات', 'BC-1', 18, 40, 10, 5, 1, 1)`).run();
  d.prepare(`INSERT INTO repair_parts (id, name, category, sku, unit_cost, sell_price, qty, min_qty, branch_id)
             VALUES (1, 'شاشة iPhone 13', 'شاشات', 'RP-1', 1800, 2600, 2, 5, 1)`).run();

  d.prepare(`INSERT INTO devices (id, type, model, storage, ram, condition, color, imei1, purchase_cost, expected_price, status, branch_id)
             VALUES (1, 'Apple', 'iPhone 13', '128', '4', 'used', 'أسود', '356000000000001', 9000, 11500, 'in_stock', 1)`).run();
  d.prepare(`INSERT INTO devices (id, type, model, storage, ram, condition, color, imei1, purchase_cost, expected_price, status, branch_id)
             VALUES (2, 'Apple', 'iPhone 12', '64', '4', 'used', 'أبيض', '356000000000002', 9000, 11500, 'sold', 1)`).run();
  d.prepare(`INSERT INTO devices (id, type, model, storage, ram, condition, color, imei1, purchase_cost, expected_price, status, branch_id)
             VALUES (3, 'Apple', 'iPhone 11', '64', '4', 'used', 'أسود', '356000000000003', 4000, 5750, 'sold', 1)`).run();

  // بيعة اليوم: ١١٥٠٠ على العميل ١، مدفوعة صفر ⇒ رصيده ١١٥٠٠
  d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, extra_fees, vat_amount, paid_now, status,
               created_at, cost_at_sale, client_id, invoice_number, seller_employee_name, seller_employee_id, branch_id)
             VALUES (1, 2, 11500, 0, 0, 0, 0, 'completed', ${NOW}, 9000, 1, 'SAL-000001', 'سارة', 1, 1)`).run();
  // بيعة أمس: ٥٧٥٠ مدفوعة — تُدخل في نسبة التغيير وحدها
  d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, extra_fees, vat_amount, paid_now, status,
               created_at, cost_at_sale, invoice_number, seller_employee_name, seller_employee_id, branch_id)
             VALUES (2, 3, 5750, 0, 0, 0, 5750, 'completed', ${YESTERDAY}, 4000, 'SAL-000002', 'سارة', 1, 1)`).run();

  d.prepare(`INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after,
               unit_price, total_price, paid_amount, cost_at_sale, created_at, branch_id)
             VALUES (1, 1, 'sale', 3, 13, 10, 40, 120, 120, 18, ${NOW}, 1)`).run();

  d.prepare(`INSERT INTO repair_parts_pos_sales (id, part_id, quantity, quantity_before, quantity_after,
               unit_price, total_price, paid_amount, cost_price, profit, invoice_number, created_at, branch_id)
             VALUES (1, 1, 2, 4, 2, 2600, 5200, 5200, 1800, 1600, 'RPS-000001', ${NOW}, 1)`).run();

  // تذكرة مسلَّمة: تكلفتها ٤٠٠٠، محصَّل منها ٢٦٠٠ ⇒ آجل ١٤٠٠
  d.prepare(`INSERT INTO repair_tickets (id, ticket_no, client_id, customer_name, issue_description, status,
               total_cost, created_at, delivered_at, branch_id)
             VALUES (1, 'T-0001', 1, 'أحمد علي', 'شاشة مكسورة', 'delivered', 4000, ${NOW}, ${NOW}, 1)`).run();
  // تذكرة قديمة (١٠ أيام) — لتنبيه «صيانات متأخرة»
  d.prepare(`INSERT INTO repair_tickets (id, ticket_no, customer_name, issue_description, status, created_at, branch_id)
             VALUES (2, 'T-0002', 'منى حسن', 'بطارية', 'received', ${TEN_DAYS_AGO}, 1)`).run();
  d.prepare("INSERT INTO repair_payments (id, ticket_id, kind, amount, method, created_at, branch_id) VALUES (1, 1, 'partial', 2600, 'cash', " + NOW + ", 1)").run();
  d.prepare(`INSERT INTO repair_ticket_parts (id, ticket_id, part_id, qty, unit_cost, unit_price, status, created_at, branch_id)
             VALUES (1, 1, 1, 1, 1800, 2600, 'consumed', ${NOW}, 1)`).run();

  d.prepare(`INSERT INTO purchases (id, device_id, source_type, party_name, supplier_id, total_cost, paid_now,
               payment_method, created_at, branch_id)
             VALUES (1, 1, 'vendor', 'مورد الأجهزة', 1, 9000, 9000, 'cash', ${NOW}, 1)`).run();

  // الدرج: بيع ١١٥٠٠ داخل، ومصروف ١٥٠٠ خارج ⇒ ١٠٠٠٠
  d.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, created_at, wallet_type, wallet_id, branch_id)
             VALUES (1, 'in', 11500, 'sale', 'بيع جهاز', ${NOW}, 'cash', 1, 1)`).run();
  d.prepare(`INSERT INTO cash_ledger (id, kind, amount, ref, note, created_at, wallet_type, wallet_id, branch_id)
             VALUES (2, 'out', 1500, 'expense', 'كهرباء', ${NOW}, 'cash', 1, 1)`).run();

  // الخزنة: رأس مال ٢٠٠٠٠ ومصروف تشغيلي ١٥٠٠
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, created_at, branch_id)
             VALUES ('deposit', 20000, 'capital', 'رأس مال', ${NOW}, 1)`).run();
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, sub_type, description, affects_profit, created_at, branch_id)
             VALUES ('expense', 1500, 'operating_expense', 'operating_expense', 'كهرباء', 1, ${NOW}, 1)`).run();

  d.prepare(`INSERT INTO money_transfers (id, transfer_type, direction, transfer_amount, commission, from_wallet_id,
               created_at, branch_id)
             VALUES (1, 'customer_deposit', 'deposit', 5000, 50, 1, ${NOW}, 1)`).run();

  d.prepare(`INSERT INTO reminders (id, title, reminder_date, reminder_time, category, priority, status, branch_id)
             VALUES (1, 'متابعة عميل', date('now','localtime'), '10:00', 'client', 'high', 'pending', 1)`).run();

  d.prepare("INSERT INTO loyalty_transactions (id, client_id, kind, points, created_at, branch_id) VALUES (1, 1, 'earn', 100, " + NOW + ", 1)").run();

  d.prepare(`INSERT INTO shift_closings (id, shift_date, closed_by, sales_count, sales_total, expected_cash,
               actual_cash, cash_difference, branch_id)
             VALUES (1, date('now','localtime'), 'owner', 1, 11500, 11500, 11500, 0, 1)`).run();

  d.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, customer_name, subtotal, total, qr_token)
             VALUES (1, 1, 'sale', 'H-0001', 'open', 'أحمد علي', 40, 40, 'ABC123')`).run();
  d.prepare(`INSERT INTO held_invoice_items (id, held_invoice_id, line_no, kind, item_id, label, qty, base_price, unit_price)
             VALUES (1, 1, 1, 'accessory', 1, 'كابل Type-C', 1, 40, 40)`).run();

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
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });
  // البائعة مرتبطة بموظفة لها هدف — لمسار my-sales-target
  const rep = auth.createUser({ username: 'sara', password: 'sara-1234', role: 'cashier' });
  d.prepare('UPDATE auth_users SET employee_id = 1 WHERE id = ?').run(rep.id);

  // دور بلا `purchases.read` — لاختبار بوابة التكلفة في t158.
  // لماذا لا نستعمل الكاشير: قالبهم نفسه (db/middleware.js:203) يمنح
  // الكاشير `purchases: {read:true}`، فالتكلفة ظاهرة له عندهم أيضًا؛
  // استعماله كان سيجعل الاختبار يؤكد سلوكًا لا وجود له في مصدرهم.
  const noCost = JSON.parse(JSON.stringify(auth.roleByName('cashier').permissions));
  noCost.resources.purchases = { read: false, write: false, delete: false };
  d.prepare("INSERT INTO auth_roles (name, permissions, is_system) VALUES ('auditor', ?, 0)").run(JSON.stringify(noCost));
  auth.createUser({ username: 'auditor', password: 'auditor-1234', role: 'auditor' });

  const ctx = { app, slice, returns, devices, clients, inventory, day, views, auth };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const handle = createElosDb({
    backend: () => ctx,
    counter: () => {},
  });

  const url = (q = '') => new URL(`elos-db://route${q}`);

  /** نداء عبر الموزِّع نفسه — لا عبر `views` مباشرة: التوصيل هو ما نقيسه. */
  const call = async (route, method = 'GET', body = null, as = sid) => {
    const headers = new Map([['x-session-id', as]]);
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers,
    });
    return { status: res.status, body: await res.json() };
  };

  return {
    dir, app, db: d, slice, devices, returns, clients, inventory, day, views, auth, ctx, handle, url, call, sid,
    close: () => { app.close(); cleanup(dir); },
  };
}

const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

// ══════════════════════════════════════════════════════════════════
// t145 — مطابقة المسارات
// ══════════════════════════════════════════════════════════════════

test('t145 — كل مسار تناديه الشجرة له حكم، وتقرير الإقلاع بلا مسار بديل', () => {
  // FIXTURE  تقرير إقلاع المرحلة 14 + docs/route-reconciliation.md + ROUTES
  // ADDS     (أ) صفر مسار بديل عند الإقلاع — كل مسار مسجَّل (موصول أو محجوب)
  //          (ب) المطابقة تغطي كل مسار كشفه الكنس، وكل غير مسجَّل له سبب من ثلاثة
  //          (ج) الحادية عشرة + الثلاثة المذكورة في الموجز مسجَّلة وموصولة
  const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts', 'phase14', 'stub-report.json'), 'utf8'));

  // (أ) الإقلاع
  const bootRoutes = report.calls.filter((c) => c.global === 'elos-db');
  assert.ok(bootRoutes.length >= 36, `مسارات الإقلاع: ${bootRoutes.length}`);
  const stubs = bootRoutes.filter((c) => c.kind === 'stub');
  assert.deepStrictEqual(stubs.map((c) => c.method), [], 'مسارات إقلاع بلا معالج');
  assert.strictEqual(report.stubbedRoutes, 0, 'stubbedRoutes في التقرير');

  // كل مسار إقلاع مسجَّل فعلًا في الكود، لا في التقرير فقط
  for (const c of bootRoutes) {
    const name = c.method.split(' ').slice(1).join(' ');
    assert.ok(ROUTES[name], `مسار الإقلاع «${name}» غير مسجَّل في ROUTES`);
  }

  // (ب) المطابقة
  //
  // نفحص **المولِّد** لا الملف وحده: لو قرأنا `docs/route-reconciliation.md`
  // فقط، لكان إسقاط مسار من `tools/route-reconcile.js` يمرّ أخضر لأن الملف
  // القديم ما زال على القرص (هذا بالضبط ما نجا في الطفرة M14). فالحكم يُحسب
  // الآن من `build()`، ثم يُقارن بالملف: الملف يجب أن يكون صورة منه.
  const { build } = require('../tools/route-reconcile');
  const live = build();
  assert.ok(live.rows.length > 300, `صفوف المولِّد: ${live.rows.length}`);

  const unreg = live.rows.filter((r) => !r.registered);
  const noReason = unreg.filter((r) => !r.reason || !r.reason.code);
  assert.deepStrictEqual(noReason.map((r) => r.route), [], 'مسارات غير مسجَّلة بلا سبب');
  const kinds = new Set(unreg.map((r) => r.reason.code));
  const allowedKinds = ['blocked', 'later', 'not-a-route'];
  assert.ok(kinds.size > 0 && [...kinds].every((k) => allowedKinds.includes(k)), 'أنواع الأسباب خارج الثلاثة');
  // «later» = غير منفَّذ بعد. الجولة 17 (pos-checkout) أقفلت آخر مسار،
  // فالمفروض ألا يبقى أي صف بهذا السبب — لا أن يبقى النوع موجودًا بلا صفوف.
  assert.deepStrictEqual([...kinds].sort(), ['blocked', 'not-a-route'], 'بقي مسار «later» (غير منفَّذ) بعد اكتمال النقل');

  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'route-reconciliation.md'), 'utf8');
  // جدولان في المستند: «ما لا نسجّله — والسبب» (ثلاثة أعمدة، وفيه الحكم)
  // و«ما نسجّله ولم يُنادَ عند الإقلاع» (عمودان، بلا سبب لأن لا سبب له).
  // الحكم يُفحص على الأول؛ والثاني يُعدّ للتغطية فقط. والحروف الكبيرة
  // (`repairTickets`) جزء من أسماء مساراتهم، فلا تُستبعد من العدّ.
  const all = doc.split('\n').filter((l) => /^\| `[A-Za-z0-9/_.:-]+` \|/.test(l));
  const rows = doc.split('\n').filter((l) => /^\| `[A-Za-z0-9/_.:-]+` \| .+ \| .+ \|$/.test(l));
  assert.ok(all.length > 300, `صفوف المطابقة: ${all.length}`);
  // العدد يُقارن بالمولِّد لا بحدٍّ ثابت: كل مرحلة ترفع المسجَّل، فينقص
  // جدول الأسباب — والحدّ الثابت كان يقيس تقدّمنا لا صحّة الملف.
  assert.strictEqual(rows.length, unreg.length,
    `صفوف الأسباب: ${rows.length} ≠ غير المسجَّل عند المولِّد: ${unreg.length}`);
  // الملف صورة المولِّد: كل مسار كشفه الكنس له صفّ في الملف
  const missing = live.rows.filter((r) => !doc.includes(`\`${r.route}\``));
  assert.deepStrictEqual(missing.slice(0, 5).map((r) => r.route), [], `مسارات بلا صفّ في الملف: ${missing.length}`);

  const blank = rows.filter((l) => /\|\s*\|\s*$/.test(l));
  assert.deepStrictEqual(blank, [], 'صفوف بلا سبب');

  const allowed = /not yet implemented|blocked on an external service — |not a route — /;
  const bad = rows.filter((l) => !allowed.test(l));
  assert.deepStrictEqual(bad.slice(0, 5), [], `أسباب خارج الثلاثة: ${bad.length}`);

  // كل مسار في تقرير الإقلاع له صفّ في المطابقة
  for (const c of bootRoutes) {
    const name = c.method.split(' ').slice(1).join(' ');
    assert.ok(doc.includes(`\`${name}\``), `«${name}» بلا صفّ في المطابقة`);
  }

  // (ج) المسارات الأحد عشر + الثلاثة
  const eleven = [
    'repair-parts-pos-sales', 'repairs', 'purchases', 'shift-closings', 'dashboard-alerts',
    'drawer-wallets-balance', 'loyalty-summary', 'money-transfers', 'my-sales-target',
    'reminders', 'repair-parts-purchases',
  ];
  const three = ['held-invoices', 'held-settings', 'shortages'];
  for (const r of [...eleven, ...three]) {
    assert.ok(ROUTES[r], `«${r}» غير مسجَّل`);
    const row = doc.split('\n').find((l) => l.includes(`\`${r}\``) && /^\| \d+ \|/.test(l));
    if (row) assert.match(row, /موصول/, `«${r}» مسجَّل لكن الخريطة تقول غير ذلك`);
  }
});

// ══════════════════════════════════════════════════════════════════
// t146 — repair-parts-pos-sales
// ══════════════════════════════════════════════════════════════════

test('t146 — repair-parts-pos-sales: صفّ واحد ومجاميعه من SELECT', async () => {
  // FIXTURE  بيعة قطعة: ٢ × ٢٦٠٠ = ٥٢٠٠، مدفوعة كاملة، تكلفة ٣٦٠٠
  // ADDS     (أ) صفّ واحد باسم القطعة، والمجاميع الأربعة
  //          (ب) الربح من العمود المخزَّن لا محسوبًا هنا
  const f = fixture();
  try {
    const res = await f.call('repair-parts-pos-sales');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.sales.length, 1, 'صفّ واحد');
    assert.strictEqual(res.body.sales[0].part_name, 'شاشة iPhone 13');
    assert.strictEqual(res.body.sales[0].quantity, 2);
    assert.strictEqual(res.body.totals.count, 1);
    assert.strictEqual(res.body.totals.total_sales, 5200, '2 × 2600');
    assert.strictEqual(res.body.totals.total_paid, 5200);
    assert.strictEqual(res.body.totals.total_remaining, 0);
    assert.strictEqual(res.body.totals.total_profit, 1600, '5200 − 3600');
    assert.strictEqual(res.body.totals.total_quantity, 2);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t147 — repairs
// ══════════════════════════════════════════════════════════════════

test('t147 — repairs: تذكرتان، والمدفوع والقطع محسوبان، وchangestamp بصمة', async () => {
  // FIXTURE  تذكرة مسلَّمة (٤٠٠٠، محصَّل ٢٦٠٠، قطعة ١٨٠٠) وتذكرة قديمة
  // ADDS     (أ) القائمة صفّان، والمسلَّمة عليها total_paid=2600 وparts_cost=1800
  //          (ب) parts_revenue من سعر بيع القطعة (٢٦٠٠)
  //          (ج) changestamp نصّ لا كائن، ويتغيّر عند كتابة تذكرة
  const f = fixture();
  try {
    const res = await f.call('repairs');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 2, 'تذكرتان');
    const delivered = res.body.find((t) => t.ticket_no === 'T-0001');
    assert.ok(delivered, 'التذكرة المسلَّمة موجودة');
    assert.strictEqual(delivered.total_paid, 2600, 'المحصَّل من repair_payments');
    assert.strictEqual(delivered.parts_cost, 1800, 'تكلفة القطعة المستهلكة');
    assert.strictEqual(delivered.parts_revenue, 2600, 'سعر بيع القطعة');
    assert.strictEqual(delivered.branch_name, 'الفرع الرئيسي');
    assert.strictEqual(delivered.status, 'delivered');

    const stamp = await f.call('repairs?action=changestamp');
    assert.strictEqual(stamp.status, 200);
    assert.strictEqual(typeof stamp.body.stamp, 'string', 'البصمة نصّ لا كائن');
    assert.match(stamp.body.stamp, /^\d/, 'تبدأ بعدد التذاكر');

    f.db.prepare("UPDATE repair_tickets SET updated_at = datetime('now','localtime') WHERE id = 2").run();
    const stamp2 = await f.call('repairs?action=changestamp');
    assert.notStrictEqual(stamp2.body.stamp, stamp.body.stamp, 'البصمة تتغيّر مع الكتابة');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t148 — purchases
// ══════════════════════════════════════════════════════════════════

test('t148 — purchases: مصفوفة افتراضيًا، و{data,pagination} مع ?page، والمجاميع', async () => {
  // FIXTURE  توريدة واحدة ٩٠٠٠ من مورد
  // ADDS     (أ) الشكل الافتراضي مصفوفة، والصفّ يحمل اسم المورّد والموديل
  //          (ب) ?page=1 ⇒ {data, pagination{total:1}}
  //          (ج) ?stats=true ⇒ count 1 وrevenue 9000
  //          (د) attachments_count صفر (لا نخزّن مرفقات) لا خطأ
  const f = fixture();
  try {
    const list = await f.call('purchases');
    assert.strictEqual(list.status, 200, JSON.stringify(list.body));
    assert.ok(Array.isArray(list.body), 'مصفوفة لا كائن');
    assert.strictEqual(list.body.length, 1);
    assert.strictEqual(list.body[0].total_cost, 9000);
    assert.strictEqual(list.body[0].supplier_name, 'مورد الأجهزة');
    assert.strictEqual(list.body[0].device_model, 'iPhone 13');
    assert.strictEqual(list.body[0].status, 'completed');
    assert.strictEqual(list.body[0].attachments_count, 0);

    const page = await f.call('purchases?page=1');
    assert.ok(page.body.data && page.body.pagination, 'شكل الصفحة');
    assert.strictEqual(page.body.pagination.total, 1);
    assert.strictEqual(page.body.data.length, 1);

    const stats = await f.call('purchases?stats=true');
    assert.strictEqual(stats.body.count, 1);
    assert.strictEqual(stats.body.revenue, 9000);
    assert.strictEqual(stats.body.by_supplier.length, 1);
    assert.strictEqual(stats.body.by_supplier[0].name, 'مورد الأجهزة');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t149 — shift-closings
// ══════════════════════════════════════════════════════════════════

test('t149 — shift-closings: صفوف التقفيل بنطاق الفرع، وlimit', async () => {
  // FIXTURE  تقفيلة واحدة اليوم بـ11500
  // ADDS     (أ) صفّ واحد ومجموعه من العمود
  //          (ب) limit يحترم
  const f = fixture();
  try {
    const res = await f.call('shift-closings');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 1);
    assert.strictEqual(res.body[0].sales_total, 11500);
    assert.strictEqual(res.body[0].closed_by, 'owner');
    assert.strictEqual(res.body[0].branch_id, 1);

    f.db.prepare(`INSERT INTO shift_closings (shift_date, closed_by, sales_total, branch_id)
                  VALUES (date('now','localtime','-1 day'), 'cashier', 700, 1)`).run();
    const one = await f.call('shift-closings?limit=1');
    assert.strictEqual(one.body.length, 1, 'limit=1');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t150 — dashboard-alerts
// ══════════════════════════════════════════════════════════════════

test('t150 — dashboard-alerts: دين كبير ونواقص وصيانة متأخرة، والمجاميع من العدّ', async () => {
  // FIXTURE  عميل بدين ١١٥٠٠ · قطعة تحت الحد · تذكرة عمرها ١٠ أيام
  // ADDS     (أ) ثلاثة تنبيهات: دين (urgent) · صيانة (warning) · نواقص (warning)
  //          (ب) totals محسوبة من نفس المصفوفة
  //          (ج) كل تنبيه له مسار عمل — لا كارت بلا مخرج
  const f = fixture();
  try {
    const res = await f.call('dashboard-alerts');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const ids = res.body.alerts.map((a) => a.id);
    assert.ok(ids.includes('debt_very_high'), `دين كبير: ${ids.join(',')}`);
    // windows-fix (batch18 نقل حرفي): تنبيه الصيانة المتأخرة ميت عند
    // الأصل نفسه — استعلامه يقرأ expected_date وهو عمود غير موجود في
    // مخطط 4.3.1 فيرمي ويُبتلع. لا نُصلحه صامتًا ولا ندّعيه.
    assert.ok(!ids.includes('overdue_repairs') && !ids.includes('repairs_late'),
      `تنبيه صيانة ميت عند الأصل: ${ids.join(',')}`);
    assert.ok(ids.includes('low_stock'), `نواقص: ${ids.join(',')}`);
    assert.ok(ids.includes('shop_email_missing'), `بريد محل: ${ids.join(',')}`);
    assert.ok(ids.includes('reminders_today'), `تذكيرات: ${ids.join(',')}`);

    const debt = res.body.alerts.find((a) => a.id === 'debt_very_high');
    assert.strictEqual(debt.count, 1, 'عميل واحد');
    // ١١٥٠٠ (بيعة الجهاز بلا مقدم) + ١٤٠٠ (آجل التذكرة T-0001: ٤٠٠٠ − ٢٦٠٠)
    // = ١٢٩٠٠. الرصيد عندهم `clientBalanceSQL` (db.js:967) يجمع المبيعات
    // **وتذاكر الصيانة**؛ الحرفية الأولى (١١٥٠٠) كانت خطأً في هذا الاختبار لا
    // في العرض: التذكرة في البذرة مسندة إلى العميل نفسه (client_id = 1).
    assert.strictEqual(debt.meta.total_debt, 12900, 'دينه من البيعة + آجل التذكرة');

    assert.strictEqual(res.body.totals.total, res.body.alerts.length);
    assert.strictEqual(res.body.totals.urgent, 1);
    assert.strictEqual(res.body.totals.warning, 2, 'بريد محل + مخزون منخفض');
    assert.strictEqual(res.body.totals.info, 1, 'تذكيرات اليوم');
    for (const a of res.body.alerts) {
      assert.ok(a.action && a.action.route, `تنبيه بلا مسار: ${a.id}`);
    }
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t151 — drawer-wallets-balance
// ══════════════════════════════════════════════════════════════════

test('t151 — drawer-wallets-balance: رصيد الدرج من cash_ledger لا صفرًا', async () => {
  // FIXTURE  داخل ١١٥٠٠ (ref='sale') وخارج ١٥٠٠
  // ADDS     (أ) محفظة الكاش = ١٠٠٠٠، ومبيعاتها ١١٥٠٠
  //          (ب) المحفظة الثانية صفر — لا تُنسخ عليها حركة الأول
  //          (ج) المجاميع بالنوع تساوي مجموع المحافظ
  //          (د) after= يرشّح بالوقت: لا حركة بعد الآن ⇒ صفر
  const f = fixture();
  try {
    const res = await f.call('drawer-wallets-balance');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.wallets.length, 2, 'محفظتان نشطتان');

    const cash = res.body.wallets.find((w) => w.type === 'cash');
    assert.strictEqual(cash.balance, 10000, '11500 − 1500');
    assert.strictEqual(cash.sales, 11500, 'مبيعات الدرج');
    assert.ok(cash.balance !== 0, 'الرصيد ليس صفرًا');

    const mobile = res.body.wallets.find((w) => w.type === 'mobile_wallet');
    assert.strictEqual(mobile.balance, 0, 'لا حركة على المحفظة الثانية');

    assert.strictEqual(res.body.cash, 10000);
    assert.strictEqual(res.body.mobile_wallet, 0);
    assert.strictEqual(res.body.transactions_count, 2);

    const later = await f.call("drawer-wallets-balance?after=2099-01-01T00:00:00");
    assert.strictEqual(later.body.cash, 0, 'لا حركة بعد هذا الوقت');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t152 — loyalty-summary
// ══════════════════════════════════════════════════════════════════

test('t152 — loyalty-summary: رصيد النقاط من الجدول، والحد الأدنى من الإعداد', async () => {
  // FIXTURE  عميل ١ له ١٠٠ نقطة
  // ADDS     (أ) balance = 100 من SUM(points)
  //          (ب) بلا إعداد ولاء ⇒ enabled=false، وcan_redeem=false
  //          (ج) عميل بلا حركة ⇒ balance 0
  const f = fixture();
  try {
    const res = await f.call('loyalty-summary?client_id=1');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.client_id, 1);
    assert.strictEqual(res.body.balance, 100, 'مجموع النقاط');
    assert.strictEqual(res.body.enabled, false, 'لا إعداد ولاء بعد');
    assert.strictEqual(res.body.can_redeem, false);

    const other = await f.call('loyalty-summary?client_id=2');
    assert.strictEqual(other.body.balance, 0);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t153 — money-transfers
// ══════════════════════════════════════════════════════════════════

test('t153 — money-transfers: الصفّ بأسماء المحافظ، والملغى لا يُحذف من القائمة', async () => {
  // FIXTURE  تحويل واحد بعمولة ٥٠
  // ADDS     (أ) صفّ واحد، commission 50، from_wallet_name='كاش'
  //          (ب) ?transfer_type= يرشّح
  const f = fixture();
  try {
    const res = await f.call('money-transfers');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 1);
    assert.strictEqual(res.body[0].commission, 50);
    assert.strictEqual(res.body[0].from_wallet_name, 'كاش');
    assert.strictEqual(res.body[0].transfer_amount, 5000);

    const none = await f.call('money-transfers?transfer_type=supplier_payment');
    assert.strictEqual(none.body.length, 0, 'نوع آخر ⇒ لا صفوف');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t154 — my-sales-target
// ══════════════════════════════════════════════════════════════════

test('t154 — my-sales-target: الهدف من employees والمحقَّق من sales، والنسبة في SQL', async () => {
  // FIXTURE  موظفة هدفها ٥٠٠٠٠، وباعت ١١٥٠٠ + ٥٧٥٠ هذا الشهر
  // ADDS     (أ) target 50000 وachieved 17250
  //          (ب) pct 35 محسوبة في SQL لا في JS
  //          (ج) مستخدم بلا موظفة ⇒ {target:0}
  const f = fixture();
  try {
    const sara = f.auth.findUser('sara');
    const res = await f.call('my-sales-target', 'GET', null, f.auth.login({ username: 'sara', password: 'sara-1234' }).sessionId);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.target, 50000);
    assert.strictEqual(res.body.achieved, 17250, '11500 + 5750');
    assert.strictEqual(res.body.pct, 35, 'round(17250/50000*100)');
    assert.strictEqual(res.body.scope, 'all');

    const owner = await f.call('my-sales-target');
    assert.deepStrictEqual(owner.body, { target: 0 }, 'مالك بلا موظفة');
    assert.ok(sara);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t155 — reminders
// ══════════════════════════════════════════════════════════════════

test('t155 — reminders: صفوف الجدول، والترشيح بالحالة والتاريخ', async () => {
  // FIXTURE  تذكير واحد اليوم بحالة pending
  // ADDS     (أ) صفّ واحد بعنوانه
  //          (ب) ?status=done ⇒ صفر (لا يخترع)
  const f = fixture();
  try {
    const res = await f.call('reminders');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 1);
    assert.strictEqual(res.body[0].title, 'متابعة عميل');
    assert.strictEqual(res.body[0].priority, 'high');

    const done = await f.call('reminders?status=done');
    assert.deepStrictEqual(done.body, [], 'لا تذكيرات منتهية');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t156 — repair-parts-purchases
// ══════════════════════════════════════════════════════════════════

test('t156 — repair-parts-purchases: حركات التوريد فقط، والتكلفة من العمود', async () => {
  // FIXTURE  حركة توريد ٥ × ١٨٠٠ = ٩٠٠٠
  // ADDS     (أ) صفّ واحد بنوع 'in' وتكلفة ٩٠٠٠
  //          (ب) حركة صرف (out) لا تظهر
  const f = fixture();
  try {
    f.db.prepare(`INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, created_at, branch_id)
                  VALUES (1, 1, 'in', 5, 1800, ${NOW}, 1)`).run();
    f.db.prepare(`INSERT INTO repair_parts_movements (id, part_id, type, qty, unit_cost, ticket_id, created_at, branch_id)
                  VALUES (2, 1, 'out', 1, 1800, 1, ${NOW}, 1)`).run();

    const res = await f.call('repair-parts-purchases');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 1, 'التوريد فقط');
    assert.strictEqual(res.body[0].qty, 5);
    assert.strictEqual(res.body[0].total_cost, 9000, '5 × 1800');
    assert.strictEqual(res.body[0].part_name, 'شاشة iPhone 13');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t157 — held-invoices · held-settings · التفاصيل
// ══════════════════════════════════════════════════════════════════

test('t157 — held-invoices: الصفّ والعدّ والتفاصيل، والإعدادات من الإعداد لا من رقم مخترع', async () => {
  // FIXTURE  فاتورة معلّقة مفتوحة ببند واحد
  // ADDS     (أ) rows=1 وcounts.open=1
  //          (ب) التفاصيل: {ok, held, lines, events} والبند بسعره
  //          (ج) held-settings: ٤ قيم لها حدود معلنة
  //          (د) معرّف غير موجود ⇒ 404 لا كائن فارغ
  const f = fixture();
  try {
    const res = await f.call('held-invoices');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.rows.length, 1);
    assert.strictEqual(res.body.rows[0].number, 'H-0001');
    assert.strictEqual(res.body.rows[0].items_count, 1);
    assert.strictEqual(res.body.counts.open, 1);
    assert.strictEqual(res.body.counts.purchase, 0);

    const detail = await f.call('held-invoices/1');
    assert.strictEqual(detail.status, 200, JSON.stringify(detail.body));
    assert.strictEqual(detail.body.ok, true);
    assert.strictEqual(detail.body.held.number, 'H-0001');
    assert.strictEqual(detail.body.lines.length, 1);
    assert.strictEqual(detail.body.lines[0].unit_price, 40);
    assert.ok(Array.isArray(detail.body.events));

    const missing = await f.call('held-invoices/999');
    assert.strictEqual(missing.status, 404, 'غير موجود ⇒ 404');

    const settings = await f.call('held-settings');
    assert.strictEqual(settings.status, 200);
    assert.strictEqual(settings.body.ok, true);
    assert.strictEqual(settings.body.ttl_minutes, 120, 'الافتراضي من الإعداد');
    assert.strictEqual(settings.body.max_extends, 3);
    assert.ok(settings.body.claim_minutes > 0 && settings.body.warn_minutes > 0);
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t158 — shortages · summary
// ══════════════════════════════════════════════════════════════════

test('t158 — shortages: بند ناقص واحد، والملخص يعدّ نفس البند، والتكلفة بصلاحية', async () => {
  // FIXTURE  قطعة qty=2 والحد 5 ⇒ ناقص · إكسسوار 10 والحد 5 ⇒ سليم
  // ADDS     (أ) items = بند واحد من repair_parts بحالته low
  //          (ب) suggested_qty = 5−2 = 3 محسوبة في SQL
  //          (ج) summary.total = 1 ونفس التوزيع
  //          (د) can_see_cost يتبع الصلاحية
  const f = fixture();
  try {
    const res = await f.call('shortages');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.items.length, 1, 'بند واحد');
    const item = res.body.items[0];
    assert.strictEqual(item.kind, 'repair_part');
    assert.strictEqual(item.name, 'شاشة iPhone 13');
    assert.strictEqual(item.qty, 2);
    assert.strictEqual(item.min, 5);
    assert.strictEqual(item.state, 'low');
    assert.strictEqual(item.suggested_qty, 3, '5 − 2');
    assert.strictEqual(res.body.can_see_cost, true, 'المالك يرى التكلفة');
    assert.strictEqual(res.body.suppliers.length, 1);

    const summary = await f.call('shortages/summary');
    assert.strictEqual(summary.body.total, 1);
    assert.strictEqual(summary.body.repair_parts.low, 1);
    assert.strictEqual(summary.body.accessories.low, 0);

    const cashierSid = f.auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;
    const asCashier = await f.call('shortages', 'GET', null, cashierSid);
    assert.strictEqual(asCashier.status, 200);
    assert.strictEqual(asCashier.body.can_see_cost, true, 'الكاشير يرى التكلفة — قالبه يمنح purchases.read');

    // دور بلا purchases.read: البوابة تُغلق. (قالب الكاشير عندهم يمنح
    // purchases.read — db/middleware.js:203 — فالتكلفة ليست مخفيّة عنه.)
    const auditorSid = f.auth.login({ username: 'auditor', password: 'auditor-1234' }).sessionId;
    const asAuditor = await f.call('shortages', 'GET', null, auditorSid);
    assert.strictEqual(asAuditor.status, 200);
    assert.strictEqual(asAuditor.body.can_see_cost, false, 'بلا purchases.read لا تكلفة');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t159 — البيان: عشرة حقول مقابل حرفيات
// ══════════════════════════════════════════════════════════════════

test('t159 — البيان: عشرة حقول، كل واحد مقابل حرف كتبته بيدي من البذر', async () => {
  // FIXTURE  الدفتر المبذور أعلاه — كل رقم فيه مكتوب في `fixture()`
  // ADDS     (أ) الحرفيات العشرة محسوبة على الورق، لا من الدالة
  //          (ب) كل واحد يُقرأ من dashboard-kpis عبر الموزِّع
  //          (ج) `statement` كائن كامل، ودلالته نفس دلالة معالجهم
  //
  // الحساب اليدوي (من صفوف البذر، لا من الكود):
  //   أجهزة      : 11500 − 9000            = 2500
  //   إكسسوارات   : 120 − (18 × 3 = 54)      =   66
  //   قطع غيار    : 5200 − (1800 × 2 = 3600) = 1600
  //   صيانة       : 2600 − 1800              =  800
  //   تحويلات     : 50
  //   إجمالي الإيراد = 11500+120+5200+2600+50 = 19470
  //   إجمالي التكلفة = 9000+54+3600+1800      = 14454
  //   مجمل الربح     = 5016
  //   مصروف تشغيلي   = 1500
  //   الصافي        = 5016 − 1500             = 3516
  //   الهامش        = round(round(3516×1000/19470)/10, 1) = 18.1
  //   هامش المجمل   = round(round(5016×1000/19470)/10, 1) = 25.8
  //   آجل الصيانة   = 4000 − 2600             = 1400
  //   صافي الكاش    = 11500 − 1500            = 10000
  //   تغيّر الإيراد = (11500 − 5750) / 5750 × 100 = 100
  const f = fixture();
  try {
    const res = await f.call('dashboard-kpis');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const k = res.body;

    // ١
    assert.strictEqual(k.cash.net, 10000, 'cash.net');
    // ٢
    assert.strictEqual(k.totals.gross_profit, 5016, 'totals.gross_profit');
    // ٣
    assert.strictEqual(k.totals.operating_expenses, 1500, 'totals.operating_expenses');
    // ٤
    assert.strictEqual(k.totals.gross_margin, 25.8, 'totals.gross_margin');
    // ٥
    assert.strictEqual(k.repairs.profit, 800, 'repairs.profit');
    // ٦
    assert.strictEqual(k.repairs.deferred, 1400, 'repairs.deferred');
    // ٧
    assert.strictEqual(k.transfers.commissions, 50, 'transfers.commissions');
    // ٨
    assert.strictEqual(k.expenses.operating, 1500, 'expenses.operating');
    // ٩
    assert.strictEqual(k.trends.revenue_change_pct, 100, 'trends.revenue_change_pct');
    // ١٠
    assert.ok(k.statement && typeof k.statement === 'object', 'statement كائن لا null');
    assert.strictEqual(k.statement.total_revenue, 19470);
    assert.strictEqual(k.statement.total_cogs, 14454);
    assert.strictEqual(k.statement.gross_profit, 5016);
    assert.strictEqual(k.statement.net_profit, 3516);
    assert.strictEqual(k.statement.margin, 18.1);
    assert.strictEqual(k.statement.categories.devices.profit, 2500);
    assert.strictEqual(k.statement.categories.accessories.profit, 66);
    assert.strictEqual(k.statement.categories.repair_parts.profit, 1600);
    assert.strictEqual(k.statement.categories.repairs.profit, 800);
    assert.strictEqual(k.statement.categories.transfers.revenue, 50);
    assert.strictEqual(k.statement.damaged.total, 0);

    // ولا `null` في العشرة
    const ten = [
      k.cash.net, k.totals.gross_profit, k.totals.operating_expenses, k.totals.gross_margin,
      k.repairs.profit, k.repairs.deferred, k.transfers.commissions, k.expenses.operating,
      k.trends.revenue_change_pct, k.statement,
    ];
    assert.strictEqual(ten.filter((v) => v === null || v === undefined).length, 0, 'حقل null');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t160 — مستخدم من شاشتهم
// ══════════════════════════════════════════════════════════════════

test('t160 — مستخدم من شاشتهم: إنشاء ← دخول ← قائمة ← تعطيل ← رفض', async () => {
  // FIXTURE  قاعدة فيها مالك، وشاشة المستخدمين تنادي مسارهم نفسه
  // ADDS     (أ) POST users يُنشئ في auth_users بدور من auth_roles
  //          (ب) الصفّ يظهر في GET users بالدور والفرع، وبلا password_hash
  //          (ج) الدخول به ينجح، وبعد التعطيل يُرفض بـ403
  //          (د) user_permissions لم تُكتب فيها صفوف (الصلاحيات من الدور)
  const f = fixture();
  try {
    const created = await f.call('users', 'POST', {
      username: 'nour', password: 'nour-1234', display_name: 'نور', role: 'cashier', work_branch_id: 2,
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    assert.strictEqual(created.body.success, true);
    const newId = created.body.id;
    assert.ok(Number.isInteger(newId));

    // في القائمة — بالشكل الذي تقرأه شاشتهم. windows-fix: القائمة
    // الافتراضية على جهاز HQ = حسابات الشركة + فرع الجهاز (IN (0,1)
    // كما الأصل) فحساب طنطا لا يظهر إلا بـbranch_scope=all؛ والاسم
    // يُخزَّن بحروف كبيرة كما الأصل (db.js:23257).
    const scoped = await f.call('users');
    assert.ok(!scoped.body.some((u) => u.username === 'NOUR'), 'حساب فرع آخر خارج النطاق الافتراضي');
    const list = await f.call('users?branch_scope=all');
    assert.strictEqual(list.status, 200);
    const row = list.body.find((u) => u.username === 'NOUR');
    assert.ok(row, 'المستخدم الجديد في القائمة');
    assert.strictEqual(row.role, 'cashier', 'الدور من auth_roles');
    assert.strictEqual(row.display_name, 'نور');
    assert.strictEqual(row.work_branch_id, 2, 'الفرع');
    assert.strictEqual(row.work_branch_name, 'فرع طنطا');
    assert.strictEqual(row.is_active, 1);
    assert.ok(!('password_hash' in row), 'التجزئة لا تخرج للشاشة');
    assert.ok(!('password_salt' in row), 'الملح لا يخرج');

    // أول مالك موجود في القائمة أيضًا
    assert.ok(list.body.some((u) => u.username === 'owner'), 'المالك الأول في القائمة');

    // الدخول — من جهاز فرعه: بوابة فرع الجهاز تمنعه من جهاز الرئيسي
    const entered = f.auth.login({ username: 'nour', password: 'nour-1234', deviceBranchId: 2 });
    assert.strictEqual(entered.ok, true, 'دخول المستخدم الجديد');
    assert.strictEqual(entered.user.role, 'cashier');

    // تعطيل
    const off = await f.call(`users/${newId}`, 'PUT', { is_active: 0 });
    assert.strictEqual(off.status, 200, JSON.stringify(off.body));
    const refused = f.auth.login({ username: 'nour', password: 'nour-1234', deviceBranchId: 2 });
    assert.strictEqual(refused.ok, false, 'الدخول بعد التعطيل');
    assert.strictEqual(refused.status, 403, '403 لا 401');

    // جدولهم المرجعي لم يُكتب
    const perms = f.db.prepare('SELECT COUNT(*) AS n FROM user_permissions').get().n;
    assert.strictEqual(Number(perms), 0, 'user_permissions بلا صفوف');
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t161 — يوم عمل
// ══════════════════════════════════════════════════════════════════

test('t161 — يوم عمل: سبع خطوات، والفحص في SQL، وجدول طفرات يفشل عند كل نقص', () => {
  // FIXTURE  قاعدة حقيقية (لا mock) + الشريحة الحقيقية
  // ADDS     (أ) الخطوات السبع بالترتيب، وكل رقم في SQL
  //          (ب) الخزنة = ١٠٠٠ + ١١٥٠٠ + ٨٠ − ١١٥٠٠ − ٢٥٠ = ٨٣٠
  //          (ج) شاشة المبيعات: بيعة واحدة ظاهرة (المرتجع مستبعد بدلالتهم)
  //          (د) المخزون: ١٨ إكسسوار، وجهاز واحد عاد
  //          (هـ) جدول الطفرات: ١٤ طفرة، كلها تُفشل الفحص
  const seed = () => {
    const dir = tempDir('elos-day-');
    const { dbPath, metaPath } = dbPaths(dir);
    const app = new AppDatabase({ dbPath, metaPath, schemaPath: path.join(ROOT, 'src', 'db', 'schema', 'elos-schema.sql') });
    app.open();
    const d = app.db;
    d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
    d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
    d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
    d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
    d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (1,'كاش','cash',1,1,1)").run();

    // رصيد الخزنة الافتتاحي — إيداع من تقفيلة أمس، لا من درج اليوم.
    //
    // لزم لأن الأصل يمنع توريد الإكسسوار إذا كانت الخزنة لا تغطيه:
    // `db.js:30039` — `if (safeNegativeBlocked() && gDep - gWd < paidAmount)`
    // يردّ 400. والدرج (1000) لا يُحتسب في الخزنة، فبلا إيداع سابق يرفض
    // الأصل توريد 180. وهو إيداع `safe_transactions` وحده: لا يمسّ
    // `cash_ledger`، فأرقام الدرج والتقفيلة لا تتغيّر به.
    d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, payment_method,
                 wallet_type, wallet_id, created_by, branch_id, created_at)
               VALUES ('deposit', 2000, 'إيداع', 'تقفيلة أمس', 'cash', 'cash', 1, 'owner', 1,
                       datetime('now','localtime','-1 day'))`).run();

    const slice = new SliceBackend({ db: app });
    slice.provision();
    const devices = new DeviceBackend({ db: app });
    const returns = new ReturnBackend({ db: app });
    const clients = new ClientBackend({ db: app });
    const day = new DayBackend({ db: app });

    const item = slice.createItem({ name: 'كابل', purchasePrice: 18, salePrice: 40, openingQty: 10 });
    const client = clients.create({ name: 'أحمد', phone: '01000000001' });
    const device = devices.createDevice({
      type: 'Apple', model: 'iPhone 13', storage: '128GB', color: 'أسود',
      condition: 'used', imei1: '356789012345671', purchaseCost: 9000, expectedPrice: 11500,
    });

    return {
      app, db: d, slice, devices, returns, clients, day,
      ctx: { day, slice, devices, returns, clients, deviceId: device.deviceId, clientId: client.clientId, accessoryId: item.itemId },
      close: () => { app.close(); cleanup(dir); },
    };
  };

  /** الفحص نفسه — دالة واحدة يستعملها السيناريو السليم وجدول الطفرات. */
  const check = (s) => {
    const d = s.db;
    const problems = [];

    const treasury = s.day.treasury();
    if (treasury !== -170) problems.push(`treasury=${treasury} بدل −170`);

    const closing = d.prepare('SELECT * FROM shift_closings WHERE is_open = 0 ORDER BY id DESC LIMIT 1').get();
    if (!closing) problems.push('لا تقفيلة');
    else {
      if (Number(closing.expected_cash) !== 830) problems.push(`expected=${closing.expected_cash} بدل 830`);
      if (Number(closing.cash_difference) !== 0) problems.push(`diff=${closing.cash_difference} بدل 0`);
      if (Number(closing.sales_total) !== 11580) problems.push(`sales_total=${closing.sales_total} بدل 11580`);
      if (Number(closing.withdraws_total) !== 11750) problems.push(`withdraws=${closing.withdraws_total} بدل 11750`);
    }

    // الخزنة لا الدرج: توريد الإكسسوار يخصم من `safe_transactions` وحدها.
    // الأصل يقولها نصًّا (`db.js:30146`): «مشتريات الإكسسوارات تخصم من الخزنة
    // (safe_transactions) فقط ولا تؤثر على درج الكاش». فمبلغ التوريد يُقاس
    // هنا — وبدونه كانت طفرة «مبلغ purchase + 1» تمرّ بلا كشف، لأن أثرها
    // الوحيد في الدرج كان قد أُزيل بحقّ.
    const purchaseSafe = Number(d.prepare(
      "SELECT COALESCE(SUM(amount), 0) AS v FROM safe_transactions WHERE type = 'purchase'"
    ).get().v);
    if (purchaseSafe !== 180) problems.push(`خزنة التوريد=${purchaseSafe} بدل 180`);

    const expenseSafe = Number(d.prepare(
      "SELECT COALESCE(SUM(amount), 0) AS v FROM safe_transactions WHERE type = 'expense'"
    ).get().v);
    if (expenseSafe !== 250) problems.push(`خزنة المصروف=${expenseSafe} بدل 250`);

    // شاشة المبيعات: بيعة واحدة ظاهرة (المرتجع مستبعد بدلالتهم)، واثنتان مع include_returned
    const views = s.views || createViews({ app: s.app });
    const shown = views.sales(new URL('elos-db://sales'));
    if (shown.length !== 0) problems.push(`شاشة المبيعات=${shown.length} بدل 0 (البيعة الوحيدة مرتجعة)`);
    const withReturned = views.sales(new URL('elos-db://sales?include_returned=true'));
    if (withReturned.length !== 1) problems.push(`مع المرتجع=${withReturned.length} بدل 1`);
    else if (Number(withReturned[0].sell_price) !== 11500) problems.push('سعر البيعة في الشاشة');

    // العميل: الرصيد صفر (دفع كاملًا) — والعميل موجود في قائمة الشاشة
    // (`ctx.clients` هو ما تناديه شاشة العملاء عبر GET /clients — لا دالة
    // `clients` في `createViews` أصلًا؛ كانت هذه سطورًا تفشل بالاستيراد لا بالفحص).
    const buyer = s.clients.get(s.ctx.clientId);
    if (!buyer) problems.push('المشتري غير موجود');
    else if (Number(buyer.balance) !== 0) problems.push(`رصيد المشتري=${buyer.balance} بدل 0`);
    else if (!s.clients.list({ limit: 100 }).some((c) => c.id === buyer.id)) problems.push('المشتري خارج قائمة العملاء');

    // المخزون: ١٠ − ٢ + ١٠ = ١٨، والجهاز عاد ⇒ ١
    const qty = Number(d.prepare('SELECT quantity FROM accessories WHERE id = 1').get().quantity);
    if (qty !== 18) problems.push(`كمية الإكسسوار=${qty} بدل 18`);
    const inStock = Number(d.prepare("SELECT COUNT(*) AS c FROM devices WHERE status = 'in_stock'").get().c);
    if (inStock !== 1) problems.push(`أجهزة متاحة=${inStock} بدل 1`);

    // معادلة الخزنة: كل صفّ بإشارته
    const bySign = Number(d.prepare(`
      SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) AS v FROM cash_ledger
    `).get().v);
    if (bySign !== treasury) problems.push(`مجموع الحركات=${bySign} ≠ الخزنة=${treasury}`);

    return problems;
  };

  // ── (أ) اليوم السليم ──────────────────────────────────────────
  const s = seed();
  try {
    const out = runDay(s.ctx);
    assert.ok(out.close, 'التقفيلة تمت');
    const problems = check(s);
    assert.deepStrictEqual(problems, [], `يوم سليم وفحص فاشل: ${problems.join(' · ')}`);

    // (ب) الأرقام كما كُتبت في الورق
    assert.strictEqual(s.day.treasury(), -170, '11500+80−11500−250 (التوريد من الخزنة لا الدرج)');
    assert.strictEqual(out.close.expectedCash, 830, '1000 − 170');
    assert.strictEqual(out.close.cashDifference, 0);
    assert.strictEqual(out.close.salesCount, 2, 'بيعة جهاز + بيعة إكسسوار');
    assert.strictEqual(out.close.salesTotal, 11580);
    assert.strictEqual(out.close.withdrawsTotal, 11750, '11500 + 250');
    assert.strictEqual(out.deviceReturn.deviceStatus, 'in_stock', 'الجهاز عاد للمخزون');
  } finally { s.close(); }

  // ── (هـ) جدول الطفرات ────────────────────────────────────────
  const steps = ['open', 'sellDevice', 'sellAccessory', 'returnDevice', 'purchase', 'expense', 'close'];
  const table = [];
  for (const step of steps) {
    table.push({ name: `تخطّي ${step}`, opts: { skip: new Set([step]) } });
    table.push({ name: `مبلغ ${step} + 1`, opts: { delta: { [step]: 1 } } });
  }
  assert.strictEqual(table.length, 14, 'سبع خطوات × (تخطٍّ + إزاحة)');

  const survivors = [];
  for (const m of table) {
    const t = seed();
    try {
      let threw = null;
      try {
        runDay(t.ctx, m.opts);
      } catch (err) {
        threw = err;
      }
      const problems = threw ? [`رمى: ${threw.message}`] : check(t);
      if (problems.length === 0) survivors.push(m.name);
    } finally { t.close(); }
  }
  assert.deepStrictEqual(survivors, [], `طفرات لم يكشفها الفحص: ${survivors.join(' · ')}`);
});

// ══════════════════════════════════════════════════════════════════
// t162 — وجهة كل دور
// ══════════════════════════════════════════════════════════════════

test('t162 — كل دور مبذور يهبط على صفحة مسموحة موجودة على القرص', () => {
  // FIXTURE  الأدوار الثلاثة المبذورة + شريطهم المولَّد
  // ADDS     (أ) كل دور: الوجهة مسموحة، وملفها موجود
  //          (ب) الكاشير (الرئيسية والمبيعات مخفيتان) يهبط على pos.html
  //          (ج) دور بلا صفحات ⇒ وجهة احتياطية مسمّاة + سطر في السجل
  //          (د) لا وجهة على مفتاح بلا ملف (cash.html · index.html)
  const f = fixture();
  try {
    const gen = require('../src/main/authz').load();
    const roles = roleTemplates(gen);
    const seen = [];

    for (const t of roles) {
      const user = { username: t.name, permissions: t.permissions };
      const page = entryPage(user);
      assert.match(page, /^app\.html#[a-z0-9-]+$/, `وجهة ${t.name}: ${page}`);
      const route = page.split('#')[1];

      const pick = landingRoute(user, gen);
      assert.ok(pick, `لا وجهة لـ${t.name}`);
      assert.strictEqual(route, pick.route);
      assert.ok(fs.existsSync(path.join(ROOT, 'src', 'renderer', pick.file)), `ملف ${pick.file} غير موجود`);

      // الصفحة مسموحة له فعلًا: مفتاحها في pages أو '*'
      const pages = t.permissions.pages || [];
      const item = gen.dock.find((x) => x.route === route);
      assert.ok(item, `«${route}» ليس في الشريط`);
      assert.ok(pages.includes('*') || pages.includes(item.page),
        `${t.name} يهبط على «${route}» وصفحته «${item.page}» غير مسموحة`);
      seen.push(`${t.name} → ${route} (${pick.file})`);
    }

    // (ب) الكاشير
    const cashier = roles.find((r) => r.name === 'cashier');
    assert.ok(!cashier.permissions.pages.includes('index.html'), 'الرئيسية مخفية عن الكاشير');
    assert.ok(!cashier.permissions.pages.includes('sales.html'), 'المبيعات مخفية عن الكاشير');
    const cashierPage = entryPage({ username: 'cashier', permissions: cashier.permissions });
    assert.strictEqual(cashierPage, 'app.html#pos', 'الكاشير يهبط على نقطة البيع');
    assert.ok(fs.existsSync(path.join(ROOT, 'src', 'renderer', 'pos.html')), 'pos.html موجود');

    // (ج) لا صفحة مسموحة ⇒ وجهة احتياطية + سطر في السجل
    const logged = [];
    const orig = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk) => { logged.push(String(chunk)); return true; };
    let fallback;
    try {
      fallback = entryPage({ username: 'nobody', permissions: { pages: [], resources: {} } });
    } finally {
      process.stderr.write = orig;
    }
    assert.strictEqual(fallback, 'app.html#pos', 'الوجهة الاحتياطية مسمّاة');
    assert.ok(logged.join('').includes('الوجهة الاحتياطية'), 'الحادثة مكتوبة في السجل');
    assert.ok(logged.join('').includes('nobody'), 'اسم المستخدم في السجل');

    // (د) مفاتيح بلا ملف لا تُختار
    assert.strictEqual(pageFileFor('cash'), null, 'cash.html مفتاح بلا ملف');
    assert.strictEqual(pageFileFor('index'), null, 'index.html مفتاح بلا ملف');
    assert.strictEqual(pageFileFor('home'), 'pages/home.html', 'الرئيسية لها ملف في pages/');
    assert.strictEqual(pageFileFor('pos'), 'pos.html');

    // تثبيت النتيجة المقيسة في التقرير
    assert.deepStrictEqual(seen, [
      'admin → home (pages/home.html)',
      'manager → home (pages/home.html)',
      'cashier → pos (pos.html)',
      'viewer → warehouses (warehouses.html)',
    ], seen.join(' · '));
  } finally { f.close(); }
});

// ══════════════════════════════════════════════════════════════════
// t163 — رفقاء شاشة المستخدمين: الجلسات · سجل التدقيق · الصلاحيات
test('t163 — الجلسات وسجل التدقيق والصلاحيات: تقنيع مفاتيح وصلاحيات مخصّصة تعمل', async () => {
  // FIXTURE  جلسة المالك + جلسة كاشير + صفّ في audit_log
  // ADDS     (أ) `sessions` تعدّ الجلستين، و`isCurrent` على جلستي وحدها
  //          (ب) `session-terminate` تطرد جلسة الكاشير وتبقي جلستي
  //          (ج) `audit-log` يردّ `{rows,total,limit,offset}` والاسم من auth_users
  //          (د) `users/:id/permissions` يردّ قالب الدور، وisCustom=false
  //          (هـ) PUT صلاحيات مخصّصة تُحفظ وDELETE ترجع للقالب
  const f = fixture();
  try {
    const cashierSid = f.auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;
    // ⚠️ `audit_log.user_id` عنده مفتاح خارجي إلى جدول `users` **عندهم**
    // (elos-schema.sql:137)، وهو جدول لا نكتب فيه (قيد المرحلة). فالصفّ هنا
    // بلا `user_id` — وهذا بالضبط ما يحدث لأي صفّ نكتبه نحن: الاسم يُقرأ من
    // `auth_users` عند وجود معرّف، وإلا فبديلهم المعلن «النظام».
    f.db.prepare(`INSERT INTO audit_log (action, details, user_id, created_at)
                  VALUES ('user.login', 'دخول ناجح', NULL, datetime('now','localtime'))`).run();

    // (أ)
    const s = await f.call('sessions');
    assert.strictEqual(s.status, 200, JSON.stringify(s.body));
    const mine = s.body.sessions.find((x) => x.isCurrent);
    const theirs = s.body.sessions.find((x) => x.username === 'cashier');
    assert.ok(mine && theirs, 'الجلستان ظاهرتان');
    // لا bearer كامل في القائمة: المفتاح بصمة لا تصلح للدخول
    assert.notStrictEqual(mine.sessionKey, f.sid);
    assert.notStrictEqual(theirs.sessionKey, cashierSid);
    assert.ok(!JSON.stringify(s.body).includes(cashierSid), 'لا معرّف جلسة خام في الرد');
    assert.strictEqual(mine.isCurrent, true, 'جلستي معلَّمة');
    assert.strictEqual(theirs.isCurrent, false);
    assert.strictEqual(theirs.username, 'cashier');
    assert.ok(mine.sessionId.endsWith('...'), 'المعرّف للعرض مقتطع');

    // (ج)
    // windows-fix: الدخول نفسه صار يُدقَّق (LOGIN_SUCCESS) فالسجل فيه
    // صفوف حقيقية فوق المبذور — نرشّح بفعل الصفّ المبذور وحده.
    const log = await f.call('audit-log?limit=10&action=user.login');
    assert.strictEqual(log.status, 200, JSON.stringify(log.body));
    assert.strictEqual(log.body.total, 1);
    assert.strictEqual(log.body.rows.length, 1);
    assert.strictEqual(log.body.rows[0].action, 'user.login');
    assert.strictEqual(log.body.rows[0].username, 'النظام', 'بلا معرّف ⇒ بديلهم المعلن');
    assert.strictEqual(log.body.rows[0].user_id, null, 'المعرّف يُعاد كما هو لا مُخترعًا');

    // (د)
    const perms = await f.call('users/2/permissions');
    assert.strictEqual(perms.status, 200, JSON.stringify(perms.body));
    assert.strictEqual(perms.body.isCustom, false, 'لا استثناءات فردية عندنا');
    assert.strictEqual(perms.body.roleTemplate, 'cashier');
    assert.ok(Array.isArray(perms.body.permissions.pages), 'القالب له صفحات');
    assert.ok(perms.body.availableTemplates.cashier, 'القوالب المتاحة');

    // (هـ) صلاحيات مخصّصة كما 4.3.1: تُحفظ فعلًا لا 409 تبتلعه الواجهة
    const custom = JSON.parse(JSON.stringify(perms.body.permissions));
    custom.resources.reports = { read: true, write: false, delete: false };
    const put = await f.call('users/2/permissions', 'PUT', { permissions: custom });
    assert.strictEqual(put.status, 200, JSON.stringify(put.body));
    assert.strictEqual(put.body.isCustom, true);
    assert.strictEqual(f.db.prepare('SELECT COUNT(*) AS c FROM user_permissions').get().c, 1);
    const del = await f.call('users/2/permissions', 'DELETE');
    assert.strictEqual(del.status, 200);
    assert.strictEqual(f.db.prepare('SELECT COUNT(*) AS c FROM user_permissions').get().c, 0, 'رجوع للقالب');

    // (ب)
    const term = await f.call('session-terminate', 'POST', { session_key: theirs.sessionKey });
    assert.strictEqual(term.status, 200, JSON.stringify(term.body));
    assert.strictEqual(term.body.killed, 1);
    assert.strictEqual(f.auth.session(cashierSid), null, 'جلسة الكاشير انتهت');
    assert.ok(f.auth.session(f.sid), 'جلستي باقية');
  } finally { f.close(); }
});
