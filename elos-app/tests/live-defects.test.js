'use strict';
/**
 * عيوب الجولة الحية الشاملة (WS-SUP/INV/EMP/PUR/TRF/STORE + كونسول).
 * كل اختبار يثبت جذر العيب أو يثبت أن الفشل كان شرطًا مسبقًا في
 * الحزام (خزنة/محفظة صفر، تبويب تقارير) لا عيب منتج — بلا تجميل.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { AppDatabase } = require('../src/db');
const B = (n) => require(`../src/backend/${n}`);
const { SliceBackend } = B('slice');
const { SettingsBackend } = B('settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { fixVendorRuntime, scrubBrand } = require('../src/main/brand-scrub');
const { findNav, NAV_SELECTORS } = require('../src/owned-ui/store/badge');
const { ownWarehouseId } = B('own-warehouse');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn, { branches = true } = {}) {
  const dir = tempDir('elos-live-defects-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  const d = app.db;
  if (branches) {
    d.prepare("INSERT INTO branches (id,code,name,is_hq,is_active) VALUES (1,'B1','الرئيسية',1,1),(2,'BR2','فرع٢',0,1)").run();
    d.prepare('INSERT OR IGNORE INTO sync_control (id,branch_id) VALUES (1,1)').run();
  }
  const slice = new SliceBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app }); auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 0 });
  const ctx = {
    app, slice, views, auth,
    settings: new SettingsBackend({ db: app }),
    day: new (B('day').DayBackend)({ db: app }),
    accessories: new (B('accessories').AccessoryBackend)({ db: app, views }),
    suppliers: new (B('suppliers').SupplierBackend)({ db: app, views }),
    employees: new (B('employees').EmployeeBackend)({ db: app, views }),
    transfers: new (B('transfers').TransfersBackend)({ db: app, views }),
    branches: new (B('branches').BranchBackend)({ db: app }),
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed };
  };
  try { return await fn({ app, d, ctx, views, slice, call }); }
  finally { try { app.close(); } catch (_) {} cleanup(dir); }
}

test('WS-SUP-03: بحث المورد باسمه الحرفي (ة) وبالمطبَّع (ه) يلاقيه', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("INSERT INTO suppliers (name,phone,balance,opening_balance,is_active,branch_id) VALUES ('مورد الجودة','01022222222',1000,1000,1,1)").run();
    for (const q of ['مورد الجودة', 'مورد الجوده', 'الجودة']) {
      const r = await call(`suppliers?page=1&pageSize=50&q=${encodeURIComponent(q)}`);
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.pagination.total, 1, `بحث «${q}» رجّع ${r.body.pagination.total}`);
      assert.strictEqual(r.body.data[0].name, 'مورد الجودة');
    }
    const all = await call('suppliers?page=1&pageSize=50');
    assert.strictEqual(all.body.pagination.total, 1, 'القائمة بلا بحث');
  });
});

test('WS-INV-03أ: first-setup يزرع مخازن الرئيسي الأربعة والجهاز يظهر في المخزن الرئيسي', async () => {
  await fresh(async ({ d, ctx, views }) => {
    ctx.settings.firstSetup({ companyName: 'محل الجودة التجريبي' }, { public: true });
    const wh = d.prepare('SELECT type,branch_id FROM warehouses ORDER BY id').all();
    assert.deepStrictEqual(wh.map((w) => [w.type, w.branch_id]),
      [['devices', 1], ['accessories', 1], ['repair_parts', 1], ['fixed_assets', 1]]);
    const mainId = d.prepare("SELECT id FROM warehouses WHERE type='devices' AND branch_id=1").get().id;
    d.prepare(`INSERT INTO devices (type,model,imei1,purchase_cost,expected_price,status,warehouse_id,branch_id)
      VALUES ('Android','QualityPhone X1','356789012345680',8000,10000,'in_stock',?,1)`).run(mainId);
    const rows = views.inventoryList(new URL('http://x/inventory?warehouse_id=null&imei=356789012345680'));
    assert.strictEqual(rows.length, 1, 'بحث IMEI في المخزن الرئيسي');
    assert.strictEqual(rows[0].model, 'QualityPhone X1');
  }, { branches: false });
});

test('WS-INV-03ب: شفاء قاعدة قديمة — مخازن فرع٢ فقط وجهاز رئيسي في مخزنها', async () => {
  await fresh(async ({ d, slice, views }) => {
    // حالة الجولة الحية حرفيًا: المخازن 1-4 كلها branch_id=2
    d.prepare(`INSERT INTO warehouses (id,name,type,is_active,branch_id) VALUES
      (1,'الأجهزة','devices',1,2),(2,'الإكسسوارات','accessories',1,2),
      (3,'قطع غيار الصيانة','repair_parts',1,2),(4,'الأصول الثابتة','fixed_assets',1,2)`).run();
    d.prepare(`INSERT INTO devices (type,model,imei1,purchase_cost,expected_price,status,warehouse_id,branch_id)
      VALUES ('Android','QualityPhone X1','356789012345680',8000,10000,'in_stock',1,1)`).run();
    const before = views.inventoryList(new URL('http://x/inventory?warehouse_id=null&imei=356789012345680'));
    assert.strictEqual(before.length, 0, 'قبل الشفاء: الجهاز مختفٍ كما في الجولة');
    slice.provision();
    assert.strictEqual(
      d.prepare('SELECT COUNT(*) c FROM warehouses WHERE branch_id=1').get().c, 4,
      'مخازن الرئيسي اتزرعت عند الإقلاع');
    const dev = d.prepare('SELECT warehouse_id FROM devices').get();
    const devWhBranch = d.prepare('SELECT branch_id FROM warehouses WHERE id=?').get(dev.warehouse_id).branch_id;
    assert.strictEqual(devWhBranch, 1, 'الجهاز اتنقل لمخزن فرعه');
    const after = views.inventoryList(new URL('http://x/inventory?warehouse_id=null&imei=356789012345680'));
    assert.strictEqual(after.length, 1, 'بعد الشفاء الجهاز ظاهر ببحث IMEI');
    // حذف مخزن قصدًا لا يُبعث: الصفر وحده شرط الزرع
    d.prepare("DELETE FROM warehouses WHERE branch_id=1 AND type='fixed_assets'").run();
    slice.provision();
    assert.strictEqual(
      d.prepare('SELECT COUNT(*) c FROM warehouses WHERE branch_id=1').get().c, 3);
  });
});

test('WS-INV-03ج: ownWarehouseId بلا مخزن لفرعنا يرجع null لا مخزن فرع آخر', async () => {
  await fresh(async ({ d }) => {
    d.prepare("INSERT INTO warehouses (id,name,type,is_active,branch_id) VALUES (1,'الأجهزة','devices',1,2)").run();
    assert.strictEqual(ownWarehouseId(d, null, 'devices'), null);
    assert.strictEqual(ownWarehouseId(d, 1, 'devices'), null, 'مخزن فرع آخر مرفوض كوجهة كتابة');
  });
});

test('WS-EMP-03: قائمة الموظفين ترجع الموظف (فشل الجولة كان تبويب التقارير)', async () => {
  await fresh(async ({ d, ctx }) => {
    d.prepare("INSERT INTO employees (name,phone,salary,hire_date,status,branch_id) VALUES ('موظف الجودة','01055555555',6000,'2026-12-16','active',1)").run();
    const rows = ctx.employees.list(new URL('http://x/employees'));
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].name, 'موظف الجودة');
    // بحث الشاشة client-side includes على الاسم — يطابق حرفيًا
    assert.ok(rows.filter((e) => e.name.toLowerCase().includes('موظف الجودة')).length === 1);
  });
});

test('WS-PUR-03: توريد سريع على خزنة صفر يُرفض صراحة، وبعد الشحن ينجح 10←15', async () => {
  await fresh(async ({ d, slice, call }) => {
    slice.provision();
    d.prepare("INSERT INTO accessories (id,name,quantity,purchase_price,sale_price,branch_id) VALUES (1,'جراب الجودة',10,100,150,1)").run();
    const payload = {
      accessory_id: 1, type: 'purchase', quantity: 5, quantity_before: 10, quantity_after: 15,
      unit_price: 90, total_price: 450, paid_amount: 450, payment_method: 'cash',
      wallet_type: 'cash', reference_type: 'quick', reason: 'توريد سريع',
    };
    const broke = await call('accessory-movements', 'POST', payload);
    assert.strictEqual(broke.status, 400, JSON.stringify(broke.body));
    assert.match(String(broke.body.error || ''), /رصيد الكاش غير كافٍ/);
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id=1').get().quantity, 10);
    assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM accessory_movements WHERE type='purchase'").get().c, 0);
    d.prepare("INSERT INTO safe_transactions (type,amount,wallet_type,branch_id) VALUES ('deposit',20000,'cash',1)").run();
    const ok = await call('accessory-movements', 'POST', payload);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id=1').get().quantity, 15);
    assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM accessory_movements WHERE type='purchase'").get().c, 1);
  });
});

test('WS-TRF-02/FIN-01: تحويل من محفظة خدمة صفر يُرفض، وبعد شحنها يُسجَّل 1200', async () => {
  await fresh(async ({ d, slice, call }) => {
    slice.provision(); // محافظ التحويلات الخمس، أرصدة صفر
    const cash = d.prepare("SELECT id FROM transfer_wallets WHERE type='cash'").get().id;
    const svc = d.prepare("SELECT id FROM transfer_wallets WHERE name='فودافون كاش'").get().id;
    const payload = {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 1200,
      commission: 20, from_wallet_id: svc, to_wallet_id: cash,
      customer_name: 'عميل تحويل جودة', customer_phone: '01044444444', username: 'owner',
    };
    const broke = await call('transfer-create', 'POST', payload);
    assert.strictEqual(broke.status, 400, JSON.stringify(broke.body));
    assert.match(String(broke.body.error || ''), /الرصيد غير كافٍ/);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM money_transfers').get().c, 0);
    d.prepare('UPDATE transfer_wallets SET balance=5000 WHERE id=?').run(svc); // شحن float
    const ok = await call('transfer-create', 'POST', payload);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    const row = d.prepare('SELECT transfer_amount,commission FROM money_transfers').get();
    assert.deepStrictEqual([row.transfer_amount, row.commission], [1200, 20]);
  });
});

test('WS-STORE-NAV: عنصر المتجر يلتصق بالشريط السفلي الحالي لا sidebar وهمية', () => {
  const appHtml = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/app.html'), 'utf8');
  assert.ok(appHtml.includes('class="bottom-dock" id="app-dock"'));
  assert.ok(appHtml.includes('class="dock-nav"'));
  assert.ok(!/<[^>]+class="[^"]*sidebar-nav/.test(appHtml), 'لا عنصر sidebar-nav في الشل');
  const dock = { id: 'dock-nav' };
  const doc = { querySelector: (sel) => (sel.includes('dock-nav') ? dock : null) };
  assert.strictEqual(findNav(doc), dock);
  assert.ok(NAV_SELECTORS[0].includes('dock-nav'));
});

test('كونسول: toast الرئيسي لا يدور، allowedPages في نطاقها، إنهاء مكرر بلا خطأ', () => {
  const root = path.join(__dirname, '..');
  const home = fixVendorRuntime(
    scrubBrand(fs.readFileSync(path.join(root, 'src/renderer/pages/home.html'), 'utf8')),
    '/pages/home.html');
  assert.ok(!home.includes('window.showToast(message, type)'), 'الاستدعاء الذاتي اتشال');
  assert.ok(home.includes('window.toast.show({ type: type, message: message })'));
  const um = fixVendorRuntime(
    scrubBrand(fs.readFileSync(path.join(root, 'src/renderer/users-manager.js'), 'utf8')),
    '/users-manager.js');
  new vm.Script(um); // نحو سليم بعد التحويل
  assert.strictEqual((um.match(/const allowedPages/g) || []).length, 1, 'تعريف واحد');
  assert.ok(um.indexOf('const allowedPages') < um.indexOf("allowedPages.includes('transfers.html')"),
    'التعريف قبل الاستخدام وفي نفس النطاق');
  assert.ok(um.includes('if (res.status === 404) { await loadSessions(); return; }'),
    'إنهاء جلسة منتهية = نجاح صامت مع تحديث القائمة');
});
