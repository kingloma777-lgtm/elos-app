'use strict';

/**
 * بيانات تجريبية حتمية لشهر نوفمبر 2026 — «جرّب السيستم ببيانات تجريبية».
 *
 * الزرع مباشر في معاملة واحدة لأن خدمات البيع/الشراء الحالية لا تدعم
 * التأريخ الرجعي، لكنه يحافظ على الثوابت التي تقرأها الشاشات:
 * مخزون الأجهزة/الإكسسوارات/القطع، أرصدة العملاء والموردين المشتقة،
 * الأقساط والتحصيل، الخزنة، الصيانة، والعمولات.
 *
 * الحماية: لا زرع فوق أي بيانات عمل أو مستخدمين، إلا إذا كانت القاعدة
 * نفسها موسومة demoMode (عندها النداء الثاني idempotent بلا كتابة).
 * الإعادة للمدير فقط وبعلم demo وتأكيد صريح، وتمسح بيانات العمل كلها
 * لتعود القاعدة فارغة للإعداد الأول — لا تُستخدم على بيانات حقيقية أبدًا
 * لأن علم demo لا يُزرع إلا هنا على قاعدة فارغة.
 */

const { withTransaction } = require('./tx');
const { BackendError, ConflictError, ForbiddenError, ValidationError, CODES } = require('./errors');

const DEMO_MONTH = '2026-11';
const DEMO_ACCOUNTS = [
  { username: 'owner', password: 'demo1234', role: 'admin', fullName: 'مالك تجريبي' },
  { username: 'manager', password: 'demo1234', role: 'manager', fullName: 'مدير تجريبي' },
  { username: 'cashier', password: 'demo1234', role: 'cashier', fullName: 'كاشير تجريبي' },
];

// جداول بيانات العمل التي تمنع الزرع فوقها وتمسحها إعادة الضبط.
// الترتيب أبناء قبل آباء حتى لا تتعثر المفاتيح الخارجية.
const BUSINESS_TABLES = [
  'installment_collections', 'installment_payments', 'installment_plans',
  'sales_commissions', 'technician_commissions', 'loyalty_transactions',
  'client_payment_allocations', 'client_adjustments',
  'repair_ticket_parts', 'repair_parts_movements', 'repair_parts_pos_sales',
  'repair_payments', 'repair_invoice_items', 'repair_invoices',
  'repair_status_history', 'repair_events', 'repair_tickets',
  'accessory_movements', 'warehouse_movements', 'warehouse_transfers',
  'warehouse_transfer_receipts', 'branch_item_request_replies', 'branch_item_requests',
  'purchase_invoice_items', 'purchase_invoices', 'purchase_order_items', 'purchase_orders',
  'purchase_returns', 'purchases', 'sales', 'return_request_keys',
  'supplier_transactions', 'money_transfers', 'wallet_transactions',
  'transfer_wallet_movements', 'safe_transactions', 'cash_ledger',
  'employee_salary_deductions', 'employee_salaries', 'employee_advances',
  'employee_bonuses', 'employee_deductions', 'employee_targets',
  'employee_vacations', 'attendance_sessions', 'employee_attendance',
  'partner_transactions', 'partner_profit_distributions',
  'held_invoice_events', 'held_invoice_items', 'held_invoices', 'invoice_notes',
  'stocktake_adjustments', 'stocktake_items', 'stocktakes', 'damaged_items',
  'store_requests', 'store_listings', 'store_branch_info', 'reminders',
  'shift_closings', 'user_shifts', 'repair_day_closings', 'safe_month_closings',
  'devices', 'accessories', 'repair_parts', 'warehouse_items',
  'clients', 'suppliers', 'employees', 'partners',
  'payment_wallets', 'bank_accounts', 'device_blacklist',
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n) => String(n).padStart(2, '0');
const day = (d, h = 10, m = 0) => `2026-11-${pad(d)} ${pad(h)}:${pad(m)}:00`;
const dateOnly = (d) => `2026-11-${pad(d)}`;

class DemoSeedBackend {
  constructor({ db, auth, settings } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لخدمة البيانات التجريبية');
    this.app = db;
    this.auth = auth || null;
    this.settings = settings || null;
  }

  get conn() { return this.app.db.conn || this.app.db; }

  _tableExists(name) {
    return Boolean(this.conn.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?"
    ).get(name));
  }

  _count(table) {
    if (!this._tableExists(table)) return 0;
    return Number(this.conn.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c) || 0;
  }

  _setting(key) {
    try {
      const r = this.conn.prepare(
        "SELECT value FROM settings WHERE branch_id = 0 AND key = ?"
      ).get(key);
      return r ? r.value : null;
    } catch (_e) { return null; }
  }

  _writeSetting(key, value, category = 'demo') {
    this.conn.prepare(
      `INSERT INTO settings (branch_id, key, value, category, updated_at)
       VALUES (0, ?, ?, ?, datetime('now','localtime'))
       ON CONFLICT(branch_id, key) DO UPDATE SET value = excluded.value,
         category = excluded.category, updated_at = excluded.updated_at`
    ).run(key, String(value), category);
  }

  isDemo() { return String(this._setting('demoMode') || '') === 'true'; }

  counts() {
    const out = {};
    for (const t of ['sales', 'accessory_movements', 'purchases', 'purchase_invoices',
      'clients', 'suppliers', 'devices', 'accessories', 'repair_tickets',
      'installment_plans', 'safe_transactions', 'employees', 'store_requests']) {
      out[t] = this._count(t);
    }
    return out;
  }

  /** فارغة = لا مستخدمين ولا أي بيانات عمل (الإعدادات/الفروع/المخازن لا تمنع). */
  isEmpty() {
    if (this._tableExists('auth_users') && this._count('auth_users') > 0) return false;
    return BUSINESS_TABLES.every((t) => this._count(t) === 0);
  }

  status() {
    const demoMode = this.isDemo();
    const empty = this.isEmpty();
    return {
      ok: true,
      demoMode,
      seeded: demoMode,
      empty,
      canSeed: demoMode || empty,
      month: DEMO_MONTH,
      counts: this.counts(),
      accounts: demoMode
        ? DEMO_ACCOUNTS.map(({ username, password, role }) => ({ username, password, role }))
        : [],
    };
  }

  seed(payload = {}, actor = {}) {
    if (!payload || payload.confirm !== true) {
      throw new ValidationError('demo/seed', 'confirm', 'يلزم تأكيد زرع البيانات التجريبية');
    }
    if (this.isDemo()) {
      return { ok: true, alreadySeeded: true, month: DEMO_MONTH, counts: this.counts(),
        accounts: DEMO_ACCOUNTS.map(({ username, password, role }) => ({ username, password, role })) };
    }
    if (!this.isEmpty()) {
      throw new ConflictError('demo/seed',
        'لا يمكن زرع بيانات تجريبية فوق بيانات قائمة — ابدأ من قاعدة فارغة');
    }
    // بعد الإعداد الأول (مستخدمون موجودون) لا زرع إلا للمدير، والقاعدة
    // فارغة من بيانات العمل أصلًا بشرط isEmpty أعلاه.
    if (actor && actor.userId && String(actor.role) !== 'admin') {
      throw new ForbiddenError('demo/seed', 'زرع البيانات التجريبية للمدير فقط');
    }
    if (!this.auth || typeof this.auth.createUser !== 'function') {
      throw new BackendError(CODES.INTERNAL, 'خدمة الحسابات غير مهيأة لزرع البيانات التجريبية');
    }
    const counts = withTransaction(this.conn, () => this._seedAll());
    return { ok: true, alreadySeeded: false, month: DEMO_MONTH, counts,
      accounts: DEMO_ACCOUNTS.map(({ username, password, role }) => ({ username, password, role })) };
  }

  reset(payload = {}, actor = {}) {
    if (!actor || String(actor.role) !== 'admin') {
      throw new ForbiddenError('demo/reset', 'إعادة ضبط البيانات التجريبية للمدير فقط');
    }
    if (!payload || payload.confirm !== true) {
      throw new ValidationError('demo/reset', 'confirm', 'يلزم تأكيد إعادة الضبط');
    }
    if (!this.isDemo()) {
      throw new ConflictError('demo/reset', 'هذه القاعدة ليست في الوضع التجريبي');
    }
    withTransaction(this.conn, () => {
      const db = this.conn;
      db.exec('PRAGMA defer_foreign_keys = ON');
      // مسح فرع ثانٍ تجريبي من جهاز الرئيسي: وضع التطبيق كما في المزامنة.
      try { db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run(); } catch (_e) {}
      for (const t of BUSINESS_TABLES) {
        if (this._tableExists(t)) db.prepare(`DELETE FROM ${t}`).run();
      }
      // حسابات demo وجلساتها ومراياها في users
      if (this._tableExists('auth_sessions')) db.prepare('DELETE FROM auth_sessions').run();
      if (this._tableExists('auth_users')) db.prepare('DELETE FROM auth_users').run();
      for (const t of ['audit_log', 'sync_outbox', 'sync_touch', 'sync_touched_days',
        'whatsapp_send_queue', 'whatsapp_send_log', 'request_log', 'tech_notify_outbox']) {
        if (this._tableExists(t)) db.prepare(`DELETE FROM ${t}`).run();
      }
      db.prepare('DELETE FROM users').run();
      db.prepare("DELETE FROM settings WHERE branch_id = 0 AND key IN ('demoMode','demoSeededAt','demoMonth','setupCompleted','setupDate','companyName','shopName')").run();
      db.prepare("DELETE FROM audit_log WHERE action LIKE 'DEMO_%'").run();
      try { db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); } catch (_e) {}
    });
    return { ok: true, reset: true, demoMode: false, empty: this.isEmpty() };
  }

  _seedAll() {
    const db = this.conn;
    // زرع فرعين من جهاز الرئيسي على قاعدة فارغة: وضع التطبيق يوقف
    // حراس الفرع كما في استقبال المزامنة، ويُستعاد قبل نهاية المعاملة.
    try { db.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id, applying) VALUES (1, 1, 1)').run();
      db.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run(); } catch (_e) {}
    const rnd = mulberry32(20261101);
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const int = (min, max) => min + Math.floor(rnd() * (max - min + 1));
    const money = (n) => Math.round(n);

    // ── فروع ومخازن وإعدادات ──────────────────────────────────────
    db.prepare(`INSERT OR IGNORE INTO branches (id, code, name, is_hq, is_active, phone, address, created_at)
      VALUES (1, 'HQ', 'تيمو التجريبي — الرئيسي', 1, 1, '01000000001', 'القاهرة — مدينة نصر', ?)`).run(day(1, 9));
    db.prepare(`UPDATE branches SET name = 'تيمو التجريبي — الرئيسي', is_hq = 1, is_active = 1 WHERE id = 1`).run();
    db.prepare(`INSERT OR IGNORE INTO branches (id, code, name, is_hq, is_active, phone, address, created_at)
      VALUES (2, 'B2', 'تيمو التجريبي — فرع الجيزة', 0, 1, '01000000002', 'الجيزة — فيصل', ?)`).run(day(1, 9));
    db.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
    try { require('./branches').provisionBranchWarehouses(db, 1); } catch (_e) { /* تُزرع يدويًا تحت */ }
    try { require('./branches').provisionBranchWarehouses(db, 2); } catch (_e) { /* idempotent */ }
    const wh = (branch, type) => {
      let r = db.prepare(
        `SELECT id FROM warehouses WHERE branch_id = ? AND type = ? AND COALESCE(is_storage_only,0)=0 ORDER BY id LIMIT 1`
      ).get(branch, type);
      if (!r) {
        const names = { devices: 'مخزن الأجهزة', accessories: 'مخزن الإكسسوارات', repair_parts: 'مخزن قطع الغيار' };
        const info = db.prepare(
          'INSERT INTO warehouses (name, type, is_active, branch_id, created_at) VALUES (?, ?, 1, ?, ?)'
        ).run(names[type] || type, type, branch, day(1, 9));
        r = { id: Number(info.lastInsertRowid) };
      }
      return r.id;
    };
    const whDev = wh(1, 'devices'); const whAcc = wh(1, 'accessories'); const whPart = wh(1, 'repair_parts');
    const whDev2 = wh(2, 'devices');

    for (const [k, v, c] of [
      ['companyName', 'تيمو التجريبي', 'general'], ['shopName', 'تيمو التجريبي', 'general'],
      ['currency', 'EGP', 'general'], ['country', 'EG', 'general'],
      ['setupCompleted', 'true', 'general'], ['setupDate', '2026-11-01T09:00:00.000Z', 'general'],
      ['demoMode', 'true', 'demo'], ['demoMonth', DEMO_MONTH, 'demo'],
      ['demoSeededAt', new Date().toISOString(), 'demo'],
    ]) this._writeSetting(k, v, c);

    // ── حسابات وموظفون وشركاء ─────────────────────────────────────
    const userIds = {};
    for (const a of DEMO_ACCOUNTS) {
      const created = this.auth.createUser({
        username: a.username, password: a.password, fullName: a.fullName,
        role: a.role, branchId: a.role === 'admin' ? 0 : 1,
      });
      userIds[a.username] = created.id;
      db.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, display_name, role, is_active, work_branch_id, created_at)
        VALUES (?, ?, '!', ?, ?, 1, ?, ?)`)
        .run(created.id, a.username, a.fullName, a.role === 'manager' ? 'viewer' : a.role,
          a.role === 'admin' ? 0 : 1, day(1, 9));
    }
    const empDefs = [
      ['أحمد سامي', 'كاشير', 7000, 2], ['محمود علي', 'فني صيانة', 8000, 3],
      ['سارة محمد', 'مبيعات', 6500, 2], ['خالد حسن', 'فني صيانة', 7500, 3],
      ['منى إبراهيم', 'محاسبة', 9000, 1], ['يوسف طارق', 'مبيعات', 6000, 2],
    ];
    const employees = empDefs.map(([name, job, salary, pct], i) => Number(db.prepare(
      `INSERT INTO employees (name, phone, job_title, department, salary, hire_date, status,
         sales_commission_pct, repair_commission_pct, monthly_target, branch_id, created_at)
       VALUES (?, ?, ?, ?, ?, '2025-06-01', 'active', ?, ?, 150000, 1, ?)`
    ).run(name, `0101234567${i}`, job, job.includes('صيانة') ? 'الصيانة' : 'المبيعات',
      salary, pct, job.includes('صيانة') ? 5 : 0, day(1, 9)).lastInsertRowid));
    const partners = [['شريك أول تجريبي', 40], ['شريك ثانٍ تجريبي', 25]].map(([name, share], i) =>
      Number(db.prepare(
        `INSERT INTO partners (name, phone, share_percentage, partnership_type, profit_share_devices,
           profit_share_accessories, profit_share_repairs, investment_amount, status, created_at, agreement_start_date)
         VALUES (?, ?, ?, 'both', ?, ?, ?, ?, 'active', ?, '2025-01-01')`
      ).run(name, `0111234567${i}`, share, share, share, share, share * 5000, day(1, 9)).lastInsertRowid));

    // ── عملاء وموردون ─────────────────────────────────────────────
    const firstNames = ['محمد', 'أحمد', 'علي', 'حسن', 'إبراهيم', 'كريم', 'عمر', 'يوسف', 'سارة', 'منى', 'هبة', 'نور'];
    const lastNames = ['الشاذلي', 'حسين', 'عبد الله', 'السيد', 'رضوان', 'فرحات', 'النجار', 'حبيب'];
    const clients = [];
    for (let i = 0; i < 48; i++) {
      const name = `${firstNames[i % 12]} ${lastNames[Math.floor(i / 12) % 8]} ${i >= 24 ? 'التجريبي' : ''}`.trim();
      clients.push(Number(db.prepare(
        `INSERT INTO clients (name, phone, address, balance, opening_balance, credit_limit, category,
           client_type, branch_id, created_at, visit_count)
         VALUES (?, ?, ?, 0, 0, ?, ?, 'sales', ?, ?, 0)`
      ).run(name, `010${String(10000000 + i * 137).slice(0, 8)}`, pick(['مدينة نصر', 'المعادي', 'فيصل', 'شبرا', 'حلوان']),
        pick([0, 10000, 20000, 30000]), i % 5 === 0 ? 'vip' : 'regular', i % 9 === 8 ? 2 : 1, day(1, 9)).lastInsertRowid));
    }
    const supplierDefs = [
      ['مورد الأجهزة التجريبي', 20000], ['مورد الإكسسوارات التجريبي', 5000],
      ['مورد قطع الغيار التجريبي', 3000], ['مورد الجملة التجريبي', 0],
    ];
    const suppliers = supplierDefs.map(([name, opening], i) => Number(db.prepare(
      `INSERT INTO suppliers (name, phone, address, balance, opening_balance, branch_id, created_at)
       VALUES (?, ?, 'القاهرة', ?, ?, 1, ?)`
    ).run(name, `0121234567${i}`, opening, opening, day(1, 9)).lastInsertRowid));
    const supplierBalance = new Map(suppliers.map((id, i) => [id, supplierDefs[i][1]]));
    const supplierTx = (sid, type, amount, when, refType, refId, method = 'cash') => {
      const before = supplierBalance.get(sid) || 0;
      const delta = type === 'payment' || type === 'return' ? -Math.abs(amount) : amount;
      const after = before + delta;
      supplierBalance.set(sid, after);
      db.prepare(`INSERT INTO supplier_transactions
        (supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id,
         payment_method, notes, created_by, created_at, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'بيانات تجريبية نوفمبر', 'demo', ?, 1)`)
        .run(sid, type, amount, before, after, refType, refId, method, when);
      db.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(after, sid);
    };

    // ── محافظ وبنوك وفئات مصروف ───────────────────────────────────
    const wallet = Number(db.prepare(
      `INSERT INTO payment_wallets (name, type, provider, is_active, is_default, branch_id, created_at)
       VALUES ('فودافون كاش تجريبي', 'mobile_wallet', 'Vodafone', 1, 1, 1, ?)`).run(day(1, 9)).lastInsertRowid);
    db.prepare(`INSERT INTO bank_accounts (bank_name, account_number, account_name, is_active, is_default, created_at)
      VALUES ('بنك تجريبي', '1234567890', 'تيمو التجريبي', 1, 1, ?)`).run(day(1, 9));
    for (const [name, kind, sort] of [['إيجار', 'operating', 10], ['كهرباء', 'operating', 20],
      ['إنترنت', 'operating', 50], ['نقل', 'operating', 80], ['تسويق', 'operating', 100],
      ['مصروف يومي', 'operating', 130], ['رواتب', 'salary', 5]]) {
      db.prepare('INSERT OR IGNORE INTO expense_categories (name, kind, sort) VALUES (?, ?, ?)').run(name, kind, sort);
    }

    // ── خزنة: رصيد افتتاحي ثم حركات لكل عملية ─────────────────────
    let safeSeq = 0;
    const safe = (type, amount, category, desc, when, refType = null, refId = null, method = 'cash') => {
      if (!amount) return;
      db.prepare(`INSERT INTO safe_transactions
        (type, amount, category, description, payment_method, reference_type, reference_id,
         created_by, created_at, wallet_type, wallet_id, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`)
        .run(type, Math.abs(amount), category, desc, method === 'mobile_wallet' || method === 'bank' ? 'transfer' : method, refType, refId,
          userIds.owner, when, method === 'cash' ? 'cash' : 'mobile_wallet',
          method === 'cash' ? null : wallet);
      safeSeq++;
    };
    safe('deposit', 2000000, 'رأس مال', 'رصيد افتتاحي تجريبي', '2026-10-31 20:00:00');
    safe('deposit', 100000, 'رأس مال', 'رصيد محفظة افتتاحي تجريبي', '2026-10-31 20:01:00', null, null, 'mobile_wallet');

    // ── مخزون افتتاحي: أجهزة وإكسسوارات وقطع ──────────────────────
    const models = [
      ['Apple', 'iPhone 13', '128GB', 21000, 24500], ['Apple', 'iPhone 12', '128GB', 16500, 19500],
      ['Samsung', 'Galaxy A55', '256GB', 13500, 15900], ['Samsung', 'Galaxy A35', '128GB', 9500, 11200],
      ['Xiaomi', 'Redmi Note 13', '256GB', 8200, 9800], ['Xiaomi', 'Redmi 13C', '128GB', 5200, 6300],
      ['Oppo', 'Reno 11', '256GB', 11800, 13900], ['Realme', 'C67', '128GB', 6100, 7300],
      ['Honor', 'X9b', '256GB', 10400, 12300], ['Infinix', 'Hot 40', '128GB', 4300, 5200],
    ];
    const devicesInStock = [];
    let imeiSeq = 350000000000000;
    const addDevice = (when, supplierId, branch = 1) => {
      const [type, model, storage, cost, price] = pick(models);
      const c = money(cost * (0.95 + rnd() * 0.1));
      const p = money(Math.max(price * (0.97 + rnd() * 0.06), c * 1.08));
      const imei = String(imeiSeq += int(7, 97));
      const id = Number(db.prepare(`INSERT INTO devices
        (type, model, storage, condition, color, imei1, purchase_cost, expected_price, sale_price,
         status, battery_health, has_box, warehouse_id, source, supplier_id, branch_id, created_at, purchase_date, quantity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, 1, ?, 'demo', ?, ?, ?, ?, 1)`)
        .run(type, model, storage, pick(['new', 'new', 'like_new', 'used']),
          pick(['أسود', 'أبيض', 'أزرق', 'رمادي']), imei, c, p, p, int(85, 100),
          branch === 2 ? whDev2 : whDev, supplierId, branch, when, when).lastInsertRowid);
      const purchaseId = Number(db.prepare(`INSERT INTO purchases
        (device_id, source_type, party_name, supplier_id, total_cost, paid_now, payment_method,
         notes, created_at, device_type, device_model, device_storage, imei1, expected_price, branch_id)
        VALUES (?, 'vendor', ?, ?, ?, ?, 'cash', 'شراء تجريبي', ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, supplierDefs[suppliers.indexOf(supplierId)][0], supplierId, c,
          Math.round(c * 0.7), when, type, model, storage, imei, p, branch).lastInsertRowid);
      if (branch === 1) {
        supplierTx(supplierId, 'purchase', c, when, 'purchase', purchaseId);
        supplierTx(supplierId, 'payment', Math.round(c * 0.7), when, 'purchase', purchaseId);
        safe('purchase', Math.round(c * 0.7), 'مشتريات', `شراء ${type} ${model}`, when, 'purchase', purchaseId);
      }
      const dev = { id, type, model, cost: c, price: p, branch };
      devicesInStock.push(dev);
      return dev;
    };
    for (let i = 0; i < 70; i++) addDevice(day(1, 9, i % 50), suppliers[0]);
    for (let i = 0; i < 10; i++) addDevice(day(1, 10, i * 3), suppliers[3], 2);

    const accDefs = [
      ['جراب سيليكون', 'جرابات', 60, 150], ['اسكرينة زجاج', 'حماية', 35, 100],
      ['شاحن سريع 25W', 'شواحن', 180, 350], ['كابل Type-C', 'كابلات', 45, 120],
      ['سماعة بلوتوث', 'سماعات', 320, 650], ['باور بانك 10000', 'طاقة', 380, 720],
      ['حامل موبايل', 'إكسسوارات', 55, 140], ['عدسة كاميرا', 'حماية', 70, 180],
    ];
    const accessories = accDefs.map(([name, category, cost, price], i) => {
      const qty = 120;
      const id = Number(db.prepare(`INSERT INTO accessories
        (warehouse_id, name, category, brand, barcode, sku, purchase_price, sale_price, sell_price,
         quantity, min_stock, supplier_id, status, is_active, branch_id, created_at)
        VALUES (?, ?, ?, 'Temo Demo', ?, ?, ?, ?, ?, ?, 10, ?, 'متاح', 1, 1, ?)`)
        .run(whAcc, name, category, `62230000000${i}`, `DEMO-ACC-${i + 1}`, cost, price, price, qty,
          suppliers[1], day(1, 9)).lastInsertRowid);
      db.prepare(`INSERT INTO accessory_movements
        (accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price,
         paid_amount, supplier_id, notes, created_at, branch_id)
        VALUES (?, 'purchase', ?, 0, ?, ?, ?, ?, ?, 'مخزون افتتاحي تجريبي', ?, 1)`)
        .run(id, qty, qty, cost, qty * cost, Math.round(qty * cost * 0.8), suppliers[1], day(1, 9));
      supplierTx(suppliers[1], 'purchase', qty * cost, day(1, 9), 'accessory', id);
      supplierTx(suppliers[1], 'payment', Math.round(qty * cost * 0.8), day(1, 9), 'accessory', id);
      safe('purchase', Math.round(qty * cost * 0.8), 'مشتريات', `مخزون ${name}`, day(1, 9), 'accessory', id);
      return { id, name, cost, price, qty };
    });
    const partDefs = [
      ['شاشة iPhone 11', 1450, 2200], ['شاشة Galaxy A32', 980, 1550],
      ['بطارية iPhone 12', 620, 1050], ['بطارية Redmi Note 11', 340, 650],
      ['فلاتة شحن Type-C', 120, 300], ['سماعة أذن داخلية', 90, 240],
      ['كاميرا خلفية', 780, 1250], ['ظهر زجاجي', 260, 520],
    ];
    const parts = partDefs.map(([name, cost, price], i) => {
      const qty = 40;
      const id = Number(db.prepare(`INSERT INTO repair_parts
        (name, category, sku, unit_cost, qty, min_qty, sell_price, warehouse_id, barcode,
         branch_id, supplier_id, is_active, created_at)
        VALUES (?, 'قطع غيار', ?, ?, ?, 5, ?, ?, ?, 1, ?, 1, ?)`)
        .run(name, `DEMO-PART-${i + 1}`, cost, qty, price, whPart, `62240000000${i}`,
          suppliers[2], day(1, 9)).lastInsertRowid);
      db.prepare(`INSERT INTO repair_parts_movements
        (part_id, type, qty, unit_cost, note, created_at, reference_type, supplier_id, branch_id)
        VALUES (?, 'purchase', ?, ?, 'مخزون افتتاحي تجريبي', ?, 'demo', ?, 1)`)
        .run(id, qty, cost, day(1, 9), suppliers[2]);
      supplierTx(suppliers[2], 'purchase', qty * cost, day(1, 9), 'repair_part', id);
      supplierTx(suppliers[2], 'payment', Math.round(qty * cost * 0.8), day(1, 9), 'repair_part', id);
      safe('purchase', Math.round(qty * cost * 0.8), 'مشتريات', `قطع ${name}`, day(1, 9), 'repair_part', id);
      return { id, name, cost, price, qty };
    });

    // ── عمليات يومية طوال نوفمبر ──────────────────────────────────
    let saleSeq = 0; let accSeq = 0; let repairSeq = 0; let invSeq = 0;
    const clientDebt = new Map(clients.map((id) => [id, 0]));
    const openRepairs = [];
    const installmentPlans = [];

    for (let d = 1; d <= 30; d++) {
      const when = (h, m = 0) => day(d, h, m);
      // حضور الموظفين
      for (const emp of employees) {
        const absent = rnd() < 0.06;
        db.prepare(`INSERT INTO employee_attendance
          (employee_id, date, check_in, check_out, status, branch_id, created_at, late_minutes)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?)`)
          .run(emp, dateOnly(d), absent ? null : '10:00', absent ? null : '22:00',
            absent ? 'absent' : 'present', when(10), absent ? 0 : int(0, 20));
      }
      // شراء أجهزة جديدة بعض الأيام
      if (d % 2 === 0) for (let i = 0; i < int(2, 4); i++) addDevice(when(11, i * 7), pick([suppliers[0], suppliers[3]]));
      // فاتورة مشتريات إكسسوارات/قطع أسبوعيًا
      if (d % 7 === 3) {
        const acc = pick(accessories); const qty = int(20, 40);
        invSeq++;
        const invId = Number(db.prepare(`INSERT INTO purchase_invoices
          (invoice_number, supplier_id, invoice_date, total_amount, paid_amount, payment_method,
           items_count, notes, status, user_id, created_at, branch_id)
          VALUES (?, ?, ?, ?, ?, 'cash', 1, 'فاتورة تجريبية', 'completed', ?, ?, 1)`)
          .run(`PINV-DEMO-${pad(invSeq)}`, suppliers[1], dateOnly(d), qty * acc.cost,
            Math.round(qty * acc.cost * 0.75), userIds.owner, when(12)).lastInsertRowid);
        db.prepare(`INSERT INTO purchase_invoice_items
          (invoice_id, accessory_id, quantity, unit_price, total_price, created_at, branch_id)
          VALUES (?, ?, ?, ?, ?, ?, 1)`).run(invId, acc.id, qty, acc.cost, qty * acc.cost, when(12));
        const before = acc.qty; acc.qty += qty;
        db.prepare('UPDATE accessories SET quantity = ? WHERE id = ?').run(acc.qty, acc.id);
        db.prepare(`INSERT INTO accessory_movements
          (accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price,
           paid_amount, supplier_id, notes, created_at, branch_id)
          VALUES (?, 'purchase', ?, ?, ?, ?, ?, ?, ?, 'فاتورة مشتريات تجريبية', ?, 1)`)
          .run(acc.id, qty, before, acc.qty, acc.cost, qty * acc.cost,
            Math.round(qty * acc.cost * 0.75), suppliers[1], when(12));
        supplierTx(suppliers[1], 'purchase', qty * acc.cost, when(12), 'purchase_invoice', invId);
        supplierTx(suppliers[1], 'payment', Math.round(qty * acc.cost * 0.75), when(12), 'purchase_invoice', invId);
        safe('purchase', Math.round(qty * acc.cost * 0.75), 'مشتريات', 'فاتورة إكسسوارات تجريبية', when(12), 'purchase_invoice', invId);
      }

      // مبيعات أجهزة يومية
      const salesToday = int(2, 5);
      for (let s = 0; s < salesToday; s++) {
        const idx = devicesInStock.findIndex((x) => x.branch === 1);
        if (idx < 0) break;
        const [dev] = devicesInStock.splice(idx, 1);
        const client = pick(clients.slice(0, 40));
        const discount = pick([0, 0, 100, 200, 300]);
        const total = dev.price - discount;
        const mode = rnd();
        const paid = mode < 0.62 ? total : mode < 0.82 ? Math.round(total * 0.5) : Math.round(total * 0.3);
        const method = pick(['cash', 'cash', 'transfer', 'card']);
        saleSeq++;
        const invoice = `SAL-DEMO-${String(saleSeq).padStart(4, '0')}`;
        const saleId = Number(db.prepare(`INSERT INTO sales
          (device_id, sell_price, discount, customer_name, customer_phone, client_id, paid_now,
           status, created_at, payment_method, invoice_number, user_id, username, cost_at_sale,
           branch_id, seller_employee_id, seller_employee_name)
          VALUES (?, ?, ?, (SELECT name FROM clients WHERE id = ?),
           (SELECT phone FROM clients WHERE id = ?), ?, ?, 'completed', ?, ?, ?, ?, 'cashier', ?, 1, ?, ?)`)
          .run(dev.id, dev.price, discount, client, client, client, paid, when(13 + s, int(0, 50)),
            method, invoice, userIds.cashier, dev.cost, employees[s % employees.length],
            empDefs[s % empDefs.length][0]).lastInsertRowid);
        db.prepare("UPDATE devices SET status = 'sold', updated_at = ? WHERE id = ?").run(when(14), dev.id);
        db.prepare('UPDATE clients SET visit_count = visit_count + 1, last_visit = ? WHERE id = ?')
          .run(when(14), client);
        safe('sale', paid, 'مبيعات', `بيع ${dev.type} ${dev.model}`, when(14, s * 5), 'sale', saleId, method);
        const debt = total - paid;
        if (debt > 0) {
          clientDebt.set(client, (clientDebt.get(client) || 0) + debt);
          if (mode >= 0.82) {
            const months = pick([6, 10, 12]);
            const monthly = Math.ceil(debt / months);
            const planId = Number(db.prepare(`INSERT INTO installment_plans
              (sale_id, sale_type, client_id, total_amount, down_payment, remaining_amount,
               installments_count, installment_amount, frequency, start_date, status, notes,
               invoice_number, created_at, principal_amount, device_name, branch_id)
              VALUES (?, 'device', ?, ?, ?, ?, ?, ?, 'monthly', ?, 'active', 'تقسيط تجريبي',
               ?, ?, ?, ?, 1)`)
              .run(saleId, client, total, paid, debt, months, monthly,
                `2026-12-${pad(Math.min(d, 28))}`, invoice, when(14), debt,
                `${dev.type} ${dev.model}`).lastInsertRowid);
            for (let k = 1; k <= months; k++) {
              const month = 12 + Math.floor((k - 1) / 12);
              const year = 2026 + Math.floor((11 + k) / 12);
              const mm = ((11 + k - 1) % 12) + 1;
              void month;
              db.prepare(`INSERT INTO installment_payments
                (plan_id, installment_number, due_date, amount, status, created_at, branch_id)
                VALUES (?, ?, ?, ?, 'pending', ?, 1)`)
                .run(planId, k, `${year}-${pad(mm)}-${pad(Math.min(d, 28))}`,
                  k === months ? debt - monthly * (months - 1) : monthly, when(14));
            }
            installmentPlans.push({ planId, client, monthly, debt });
          }
        }
        const profit = total - dev.cost;
        if (profit > 0) {
          db.prepare(`INSERT INTO sales_commissions
            (employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base,
             commission_pct, commission_amount, status, created_at, branch_id)
            VALUES (?, ?, ?, ?, 'device', ?, ?, 2, ?, 'pending', ?, 1)`)
            .run(employees[s % employees.length], empDefs[s % empDefs.length][0], userIds.cashier,
              invoice, saleId, profit, Math.round(profit * 0.02), when(14));
        }
        // مرتجع نادر: الجهاز يرجع للمخزون والبيع returned
        if (rnd() < 0.05 && d < 28) {
          db.prepare(`UPDATE sales SET status = 'returned', refund_amount = ?, returned_at = ?,
            return_reason = 'مرتجع تجريبي', return_invoice_number = ? WHERE id = ?`)
            .run(paid, day(d + 1, 12), `RET-DEMO-${saleSeq}`, saleId);
          db.prepare("UPDATE devices SET status = 'returned', updated_at = ? WHERE id = ?").run(day(d + 1, 12), dev.id);
          safe('withdrawal', paid, 'مرتجعات', `مرتجع ${invoice}`, day(d + 1, 12), 'sale_return', saleId, method);
          if (debt > 0) clientDebt.set(client, (clientDebt.get(client) || 0) - debt);
        }
      }

      // مبيعات إكسسوارات يومية
      for (let s = 0; s < int(4, 9); s++) {
        const acc = pick(accessories);
        const qty = Math.min(int(1, 3), acc.qty);
        if (qty <= 0) continue;
        const client = pick(clients.slice(0, 40));
        const total = qty * acc.price;
        const paid = rnd() < 0.85 ? total : Math.round(total * 0.5);
        const before = acc.qty; acc.qty -= qty;
        accSeq++;
        db.prepare('UPDATE accessories SET quantity = ? WHERE id = ?').run(acc.qty, acc.id);
        const movId = Number(db.prepare(`INSERT INTO accessory_movements
          (accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price,
           paid_amount, payment_method, client_id, notes, created_at, status, invoice_number,
           client_name, cost_at_sale, branch_id, seller_employee_id, seller_employee_name)
          VALUES (?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?, 'بيع تجريبي', ?, 'completed', ?,
           (SELECT name FROM clients WHERE id = ?), ?, 1, ?, ?)`)
          .run(acc.id, qty, before, acc.qty, acc.price, total, paid, pick(['cash', 'transfer']),
            client, when(15, s * 6), `ACC-DEMO-${String(accSeq).padStart(4, '0')}`, client,
            acc.cost, employees[2], empDefs[2][0]).lastInsertRowid);
        safe('sale', paid, 'مبيعات إكسسوارات', `بيع ${acc.name}`, when(15, s * 6), 'accessory_sale', movId);
        if (total > paid) clientDebt.set(client, (clientDebt.get(client) || 0) + (total - paid));
      }

      // صيانة: استلام يومي وتسليم ما اكتمل
      for (let s = 0; s < int(1, 3); s++) {
        repairSeq++;
        const client = pick(clients.slice(0, 40));
        const part = pick(parts);
        const total = part.price + pick([200, 300, 450]);
        const deposit = Math.round(total * 0.4);
        const ticketId = Number(db.prepare(`INSERT INTO repair_tickets
          (ticket_no, client_id, customer_name, customer_phone, device_brand, device_model,
           issue_description, status, package_price, total_cost, assigned_tech_name, assigned_tech_id,
           created_at, created_by, branch_id, received_by)
          VALUES (?, ?, (SELECT name FROM clients WHERE id = ?),
           (SELECT phone FROM clients WHERE id = ?), ?, ?, ?, 'in_repair', ?, ?, ?, ?, ?, ?, 1, ?)`)
          .run(`REP-DEMO-${String(repairSeq).padStart(4, '0')}`, client, client, client,
            pick(['Apple', 'Samsung', 'Xiaomi', 'Oppo']), pick(['iPhone 11', 'Galaxy A32', 'Redmi Note 11', 'Reno 8']),
            pick(['شاشة مكسورة', 'بطارية ضعيفة', 'لا يشحن', 'سماعة لا تعمل']),
            total, total, empDefs[1][0], employees[1], when(12, s * 20), userIds.manager, userIds.cashier).lastInsertRowid);
        db.prepare(`INSERT INTO repair_status_history (ticket_id, from_status, to_status, note, created_at, created_by, branch_id)
          VALUES (?, NULL, 'received', 'استلام تجريبي', ?, ?, 1)`).run(ticketId, when(12, s * 20), userIds.cashier);
        db.prepare(`INSERT INTO repair_payments (ticket_id, kind, amount, method, note, created_by, created_at, branch_id)
          VALUES (?, 'deposit', ?, 'cash', 'عربون تجريبي', ?, ?, 1)`).run(ticketId, deposit, userIds.cashier, when(12, s * 20));
        safe('sale', deposit, 'صيانة', `عربون صيانة ${repairSeq}`, when(12, s * 20), 'repair', ticketId);
        if (part.qty > 0) {
          part.qty--;
          db.prepare('UPDATE repair_parts SET qty = ? WHERE id = ?').run(part.qty, part.id);
          db.prepare(`INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, created_at, branch_id)
            VALUES (?, ?, 1, ?, ?, 'used', ?, 1)`).run(ticketId, part.id, part.cost, part.price, when(16));
          db.prepare(`INSERT INTO repair_parts_movements
            (part_id, ticket_id, type, qty, unit_cost, note, created_at, reference_type, branch_id)
            VALUES (?, ?, 'use', -1, ?, 'استخدام في صيانة تجريبية', ?, 'repair_ticket', 1)`)
            .run(part.id, ticketId, part.cost, when(16));
        }
        openRepairs.push({ ticketId, client, total, deposit, receivedDay: d });
      }
      // تسليم صيانة بعد يومين
      for (let i = openRepairs.length - 1; i >= 0; i--) {
        const r = openRepairs[i];
        if (d - r.receivedDay >= 2) {
          const rest = r.total - r.deposit;
          db.prepare(`UPDATE repair_tickets SET status = 'delivered', delivered_at = ?, ready_at = ?, updated_at = ? WHERE id = ?`)
            .run(when(18), when(17), when(18), r.ticketId);
          db.prepare(`INSERT INTO repair_status_history (ticket_id, from_status, to_status, note, created_at, created_by, branch_id)
            VALUES (?, 'in_repair', 'delivered', 'تسليم تجريبي', ?, ?, 1)`).run(r.ticketId, when(18), userIds.cashier);
          db.prepare(`INSERT INTO repair_payments (ticket_id, kind, amount, method, note, created_by, created_at, branch_id)
            VALUES (?, 'final', ?, 'cash', 'باقي صيانة تجريبي', ?, ?, 1)`).run(r.ticketId, rest, userIds.cashier, when(18));
          const invId = Number(db.prepare(`INSERT INTO repair_invoices
            (invoice_no, ticket_id, created_at, delivered_at, subtotal_labor, subtotal_parts, total,
             paid_total, remaining, created_by, branch_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1)`)
            .run(`RINV-DEMO-${r.ticketId}`, r.ticketId, when(18), when(18),
              Math.round(r.total * 0.3), Math.round(r.total * 0.7), r.total, r.total, userIds.cashier).lastInsertRowid);
          void invId;
          safe('sale', rest, 'صيانة', `باقي صيانة ${r.ticketId}`, when(18), 'repair', r.ticketId);
          db.prepare(`INSERT INTO technician_commissions
            (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_pct,
             commission_amount, commission_base, status, created_at, branch_id)
            VALUES (?, ?, ?, ?, ?, 5, ?, ?, 'pending', ?, 1)`)
            .run(employees[1], empDefs[1][0], r.ticketId, `REP-DEMO-${String(r.ticketId).padStart(4, '0')}`,
              r.total, Math.round(r.total * 0.05), r.total, when(18));
          openRepairs.splice(i, 1);
        }
      }

      // تحصيل ديون/أقساط بعض الأيام
      if (d % 3 === 0) {
        const debtors = [...clientDebt.entries()].filter(([, v]) => v > 500);
        if (debtors.length) {
          const [client, debt] = pick(debtors);
          const amount = Math.min(debt, pick([500, 1000, 1500, 2000]));
          clientDebt.set(client, debt - amount);
          safe('deposit', amount, 'تحصيل عملاء', 'تحصيل تجريبي', when(17), 'client_payment', client);
        }
      }
      // مصروفات وتحويلات وطلبات متجر
      safe('expense', pick([150, 220, 350, 500]), pick(['مصروف يومي', 'نقل', 'كهرباء', 'إنترنت']),
        'مصروف تشغيل تجريبي', when(20));
      if (d % 4 === 1) {
        const client = pick(clients.slice(0, 40));
        const amount = pick([1000, 2000, 3000, 5000]);
        const commission = Math.round(amount * 0.01);
        db.prepare(`INSERT INTO money_transfers
          (transfer_type, direction, transfer_amount, commission, customer_name, customer_phone,
           notes, user_id, username, created_at, client_id, branch_id)
          VALUES ('vodafone_cash', 'deposit', ?, ?, (SELECT name FROM clients WHERE id = ?),
           (SELECT phone FROM clients WHERE id = ?), 'تحويل تجريبي', ?, 'cashier', ?, ?, 1)`)
          .run(amount, commission, client, client, userIds.cashier, when(16, 30), client);
        safe('sale', commission, 'عمولات تحويل', 'عمولة تحويل تجريبية', when(16, 31));
      }
      if (d % 5 === 2) {
        const acc = pick(accessories);
        db.prepare(`INSERT OR IGNORE INTO store_listings (kind, item_key, published, store_price, description, created_at, updated_at)
          VALUES ('accessory', ?, 1, ?, 'منتج تجريبي في المتجر', ?, ?)`)
          .run(String(acc.id), acc.price, when(10), when(10));
        db.prepare(`INSERT INTO store_requests
          (code, branch_id, kind, item_key, item_title, item_price, customer_name, customer_phone,
           note, status, created_at, received_at, updated_at)
          VALUES (?, 1, 'accessory', ?, ?, ?, ?, ?, 'طلب حجز تجريبي', ?, ?, ?, ?)`)
          .run(`DEMO-REQ-${d}`, String(acc.id), acc.name, acc.price,
            pick(firstNames) + ' ' + pick(lastNames), `010${String(20000000 + d * 111).slice(0, 8)}`,
            d % 10 === 2 ? 'accepted' : 'pending', when(15), when(15), when(15));
      }
      // إغلاق وردية يومي تقريبي من مبيعات اليوم النقدية
      const daySales = db.prepare(
        `SELECT COUNT(*) c, COALESCE(SUM(paid_now),0) t FROM sales WHERE date(created_at) = ? AND status='completed'`
      ).get(dateOnly(d));
      db.prepare(`INSERT INTO shift_closings
        (shift_date, closed_at, closed_by, sales_count, sales_cash, sales_total, expected_cash,
         actual_cash, cash_difference, total_to_safe, notes, status, user_id, branch_id)
        VALUES (?, ?, 'cashier', ?, ?, ?, ?, ?, 0, ?, 'وردية تجريبية', 'completed', ?, 1)`)
        .run(dateOnly(d), when(22), daySales.c, daySales.t, daySales.t, daySales.t, daySales.t,
          daySales.t, userIds.cashier);
      db.prepare(`INSERT INTO audit_log (action, details, user_id, created_at)
        VALUES ('DEMO_DAY', ?, ?, ?)`).run(JSON.stringify({ day: d }), userIds.owner, when(22, 5));
    }

    // ── نهاية الشهر: رواتب وسلف وشركاء وجرد وهالك وتذكيرات ───────
    employees.forEach((emp, i) => {
      const base = empDefs[i][2];
      const commission = Number(db.prepare(
        `SELECT COALESCE(SUM(commission_amount),0) t FROM sales_commissions WHERE employee_id = ?`
      ).get(emp).t) + Number(db.prepare(
        `SELECT COALESCE(SUM(commission_amount),0) t FROM technician_commissions WHERE employee_id = ?`
      ).get(emp).t);
      const bonus = i % 2 ? 500 : 0;
      const deductions = i % 3 === 0 ? 200 : 0;
      const net = base + Math.round(commission) + bonus - deductions;
      db.prepare(`INSERT INTO employee_salaries
        (employee_id, month, year, base_salary, bonus, deductions, net_salary, payment_date,
         payment_status, notes, created_at, sales_commission, branch_id, period_type, period_start, period_end)
        VALUES (?, 11, 2026, ?, ?, ?, ?, '2026-11-30', 'paid', 'راتب تجريبي', ?, ?, 1, 'monthly', '2026-11-01', '2026-11-30')`)
        .run(emp, base, bonus, deductions, net, day(30, 18), Math.round(commission));
      safe('expense', net, 'رواتب', `راتب ${empDefs[i][0]}`, day(30, 18, i * 3), 'salary', emp);
      if (i % 2 === 0) {
        db.prepare(`INSERT INTO employee_advances
          (employee_id, amount, installments_count, installment_amount, paid_amount, start_date,
           reason, status, approved_at, created_at, disbursed_at, branch_id)
          VALUES (?, 2000, 2, 1000, 1000, '2026-11-10', 'سلفة تجريبية', 'approved', ?, ?, ?, 1)`)
          .run(emp, day(10, 12), day(10, 12), day(10, 12));
      }
      db.prepare(`INSERT INTO employee_targets
        (employee_id, year, month, target_amount, reward_amount, achieved_amount, status, created_at, branch_id)
        VALUES (?, 2026, 11, 150000, 1000, ?, 'evaluated', ?, 1)`)
        .run(emp, int(60000, 180000), day(30, 19));
    });
    const monthProfit = Number(db.prepare(
      `SELECT COALESCE(SUM(sell_price - discount - cost_at_sale),0) t FROM sales WHERE status='completed'`
    ).get().t);
    partners.forEach((pid, i) => {
      const share = [40, 25][i];
      const payable = Math.round(monthProfit * share / 100);
      const distId = Number(db.prepare(`INSERT INTO partner_profit_distributions
        (partner_id, month, devices_sales_count, devices_profit, partner_devices_share, total_share,
         status, notes, created_at, net_payable, paid_amount)
        VALUES (?, '2026-11', ?, ?, ?, ?, 'pending', 'توزيع تجريبي', ?, ?, 0)`)
        .run(pid, saleSeq, Math.round(monthProfit), payable, payable, day(30, 20), payable).lastInsertRowid);
      db.prepare(`INSERT INTO partner_transactions (partner_id, type, amount, description, created_at, distribution_id)
        VALUES (?, 'profit_distribution', ?, 'حصة أرباح نوفمبر التجريبية', ?, ?)`)
        .run(pid, payable, day(30, 20), distId);
    });
    const stocktakeId = Number(db.prepare(`INSERT INTO stocktakes
      (stocktake_no, warehouse_id, warehouse_type, status, total_items, counted_items, variance_items,
       started_at, completed_at, created_by, counted_by, approved_by, notes, created_at, branch_id)
      VALUES ('ST-DEMO-11', ?, 'accessories', 'completed', ?, ?, 1, ?, ?, ?, ?, ?, 'جرد تجريبي', ?, 1)`)
      .run(whAcc, accessories.length, accessories.length, day(28, 10), day(28, 16),
        userIds.manager, userIds.cashier, userIds.owner, day(28, 10)).lastInsertRowid);
    for (const acc of accessories) {
      db.prepare(`INSERT INTO stocktake_items
        (stocktake_id, item_type, item_id, item_name, system_quantity, counted_quantity, unit_cost,
         counted_at, counted_by, branch_id)
        VALUES (?, 'accessory', ?, ?, ?, ?, ?, ?, ?, 1)`)
        .run(stocktakeId, acc.id, acc.name, acc.qty, acc.qty, acc.cost, day(28, 14), userIds.cashier);
    }
    const damagedAcc = accessories[0];
    if (damagedAcc.qty >= 2) {
      const beforeDamage = damagedAcc.qty;
      damagedAcc.qty -= 2;
      db.prepare('UPDATE accessories SET quantity = ? WHERE id = ?').run(damagedAcc.qty, damagedAcc.id);
      db.prepare(`INSERT INTO accessory_movements
        (accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price,
         reference_type, notes, reason, created_at, branch_id)
        VALUES (?, 'damaged', 2, ?, ?, ?, ?, 'damage', 'هالك تجريبي', 'تلف تجريبي', ?, 1)`)
        .run(damagedAcc.id, beforeDamage, damagedAcc.qty, damagedAcc.cost, damagedAcc.cost * 2, day(20, 13));
      db.prepare(`INSERT INTO damaged_items
        (item_type, item_id, item_name, qty, unit_cost, total_loss, reason, warehouse_id, created_by, created_at, branch_id)
        VALUES ('accessory', ?, ?, 2, ?, ?, 'تلف تجريبي', ?, ?, ?, 1)`)
        .run(damagedAcc.id, damagedAcc.name, damagedAcc.cost, damagedAcc.cost * 2, whAcc, userIds.manager, day(20, 13));
    }
    for (let i = 0; i < 8; i++) {
      db.prepare(`INSERT INTO reminders (title, description, reminder_date, category, priority, status, created_at, branch_id)
        VALUES (?, 'تذكير تجريبي', ?, ?, ?, 'pending', ?, 1)`)
        .run(pick(['متابعة قسط عميل', 'طلب توريد إكسسوارات', 'مراجعة جرد', 'تسليم صيانة']),
          `2026-12-${pad(1 + i * 3)}`, pick(['installment', 'inventory', 'repair']),
          pick(['medium', 'high']), day(30, 12));
    }
    // أرصدة عملاء مخزنة = المشتق من الديون المتتبعة (تقريبي للعرض)
    for (const [client, debt] of clientDebt) {
      db.prepare('UPDATE clients SET balance = ? WHERE id = ?').run(Math.max(0, Math.round(debt)), client);
    }
    // عدّادات فواتير بعد آخر رقم تجريبي
    for (const [type, last] of [['sale', saleSeq], ['accessory_sale', accSeq], ['repair', repairSeq]]) {
      db.prepare(`INSERT INTO invoice_counters (branch_id, type, prefix, last_number, padding)
        VALUES (1, ?, ?, ?, 6) ON CONFLICT(branch_id, type) DO UPDATE SET last_number = excluded.last_number`)
        .run(type, type === 'sale' ? 'SAL-' : type === 'repair' ? 'REP-' : 'ACC-', last);
    }
    db.prepare(`INSERT INTO audit_log (action, details, user_id, created_at)
      VALUES ('DEMO_SEEDED', ?, ?, ?)`)
      .run(JSON.stringify({ month: DEMO_MONTH, sales: saleSeq, repairs: repairSeq }), userIds.owner, day(30, 21));
    void safeSeq; void installmentPlans;
    try { db.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); } catch (_e) {}
    return this.counts();
  }
}

module.exports = { DemoSeedBackend, DEMO_ACCOUNTS, DEMO_MONTH, BUSINESS_TABLES };
