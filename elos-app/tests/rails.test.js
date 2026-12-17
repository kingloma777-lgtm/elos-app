'use strict';
/** توصيل القضبان — تنقّل اليوم + 8 مجالات وصفحات كيانات، طبقة مملوكة
 *  فوق الشِل الحالي: كل شاشة لها بيت واحد، لا ميزة محذوفة، والقراءات
 *  والتحصيل على مسارات elos-db الحالية عبر storeBridge/IPC. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const rails = require('../src/owned-ui/rails/rails');
const ui = read('src/owned-ui/rails/rails.js');
const main = read('src/main/main.js');
const shell = read('src/renderer/app.html');

test('rails: المجالات التسعة بالترتيب المعتمد', () => {
  assert.deepStrictEqual(rails.DOMAINS.map((d) => d.label), [
    'اليوم', 'البيع', 'المخزون', 'العملاء والتحصيل', 'الشراء والموردون',
    'الصيانة', 'المال', 'التقارير', 'الإدارة',
  ]);
});

test('rails: كل مسار شِل له بيت واحد بالضبط ولا مسار مفقود', () => {
  const shellRoutes = [...shell.matchAll(/data-route="([a-z-]+)"/g)].map((m) => m[1]);
  const unique = [...new Set(shellRoutes)];
  const mapped = rails.allMappedRoutes();
  for (const route of unique) {
    assert.strictEqual(mapped.filter((r) => r === route).length, 1,
      `المسار ${route} يجب أن يسكن مجالًا واحدًا`);
  }
  /* المسجلان بلا عنصر شِل بيتهما المخزون */
  assert.strictEqual(rails.routeDomain('storage-devices'), 'inventory');
  assert.strictEqual(rails.routeDomain('storage-accessories'), 'inventory');
  assert.strictEqual(new Set(mapped).size, mapped.length, 'لا تكرار في الخريطة');
});

test('rails: قرارات الخريطة — متجر في البيع وشركاء في المال وحظر عند العملاء', () => {
  const sales = rails.DOMAINS.find((d) => d.id === 'sales');
  assert.ok(sales.items.some((i) => i.owned === 'store-requests'));
  assert.strictEqual(rails.routeDomain('partners'), 'money');
  assert.strictEqual(rails.routeDomain('storage-assets'), 'money');
  assert.strictEqual(rails.routeDomain('blacklist'), 'clients');
  assert.strictEqual(rails.routeDomain('reminders'), 'clients');
  assert.strictEqual(rails.routeDomain('branch-transfers'), 'inventory');
  assert.strictEqual(rails.routeDomain('reports'), 'reports');
});

test('rails: تنقّل حسب الدور — الكاشير لا يرى المال والتقارير والإدارة', () => {
  const cashier = rails.visibleDomains('cashier');
  assert.ok(!cashier.includes('money') && !cashier.includes('reports')
    && !cashier.includes('admin'));
  assert.ok(cashier.includes('sales') && cashier.includes('clients'));
  assert.strictEqual(rails.routeVisibleForRole('partners', 'cashier'), false);
  assert.strictEqual(rails.routeVisibleForRole('pos', 'cashier'), true);
  assert.strictEqual(rails.visibleDomains('admin').length, 9);
  assert.strictEqual(rails.visibleDomains('manager').length, 9);
});

test('rails: الحقن في app.html وحده والملف في القائمة المسموحة', () => {
  assert.ok(main.includes("'rails.js': 'rails'"));
  const tag = '<script src="app://elos/__owned/rails.js"></script>';
  assert.strictEqual(main.split(tag).length - 1, 1, 'وسم حقن واحد');
  const appBlock = main.slice(
    main.indexOf("if (rel === '/app.html')"),
    main.indexOf("if (rel === '/pos.html')")
  );
  assert.ok(appBlock.includes(tag), 'الحقن داخل كتلة app.html');
  assert.ok(appBlock.indexOf(tag) > appBlock.indexOf('demo-seed.js'),
    'rails آخر طبقة في الشِل');
});

test('rails: مسارات القراءة والتحصيل في قائمة store:api وحدها', () => {
  const routesBlock = main.slice(
    main.indexOf('const STORE_API_ROUTES'),
    main.indexOf("ipcMain.handle('store:api'")
  );
  for (const route of ['clients', 'sales', 'installment-plans', 'installment-due',
    'repairs', 'suppliers', 'purchases', 'inventory', 'dashboard-alerts',
    'safe-balance']) {
    assert.ok(routesBlock.includes(`'${route}'`), `مسار قراءة مفقود: ${route}`);
  }
  assert.ok(main.includes("const RAILS_GET_PREFIXES = ['device-history/', 'check-imei/', 'invoice/']"));
  assert.ok(main.includes('railsRouteAllowed'), 'تحصيل القسط الحالي فقط');
  assert.ok(!/\bfetch\s*\(/.test(ui), 'لا نداء شبكة مباشر في الطبقة المملوكة');
  assert.ok(ui.includes("api('installment-pay/'"), 'التحصيل من صفحة العميل');
});

test('rails: التنقّل يضغط عنصر الشِل الأصلي فتبقى الصلاحيات والحارس', () => {
  assert.ok(ui.includes("document.querySelector(`.nav-item[data-route=\"${item.route}\"]`)"));
  assert.ok(ui.includes('el.click()'));
  assert.ok(ui.includes("el.style.display !== 'none'"), 'احترام إخفاء الصلاحيات القائم');
  assert.ok(ui.includes('data-scope-hidden'), 'احترام إخفاء النطاق القائم');
  assert.ok(ui.includes("window.router.on('afterNavigate'"), 'مزامنة المجال النشط');
});

test('rails: بحث شامل يرتّب ويجمع الكيانات الخمسة', () => {
  const pools = [
    { kind: 'عميل', rows: [{ name: 'أحمد سمير' }, { name: 'سمير أحمد' }],
      hay: (r) => r.name, label: (r) => r.name },
    { kind: 'جهاز', rows: [{ name: 'سمير فون', imei: '35' }],
      hay: (r) => r.name + r.imei, label: (r) => r.name },
  ];
  const out = rails.searchEntities('سمير', pools);
  assert.strictEqual(out[0].label, 'سمير فون', 'تطابق البداية أولًا');
  assert.strictEqual(out.length, 3);
  for (const kind of ['عميل', 'جهاز', 'فاتورة', 'تذكرة', 'مورد']) {
    assert.ok(ui.includes(`kind: '${kind}'`), `البحث يشمل ${kind}`);
  }
});

test('rails: صفحات الكيانات تجمع من نفس الصفوف بلا حساب جديد', () => {
  const client = { id: 7, name: 'عميل', balance: 500 };
  const h = rails.clientHub(client,
    [{ id: 1, client_id: 7, total: 1000 }, { id: 2, client_id: 9, total: 5 }],
    [{ id: 3, client_id: 7, remaining: 300 }],
    [{ id: 4, client_id: 7 }]);
  assert.strictEqual(h.sales.length, 1);
  assert.strictEqual(h.salesTotal, 1000);
  assert.strictEqual(h.installmentsDue, 300);
  assert.strictEqual(h.tickets.length, 1);
  const s = rails.supplierHub({ id: 2, balance: 800 },
    [{ supplier_id: 2, total: 2000 }, { supplier_id: 3, total: 1 }]);
  assert.strictEqual(s.purchasesTotal, 2000);
  const d = rails.deviceJourney({ imei: '35' }, [{ event: 'sale' }],
    [{ id: 1, imei: '35' }, { id: 2, imei: '99' }]);
  assert.strictEqual(d.tickets.length, 1);
  assert.strictEqual(d.history.length, 1);
});
