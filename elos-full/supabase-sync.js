// supabase-sync.js — Supabase cloud sync module for Elos Accounting desktop app
// Syncs local SQLite data to Supabase cloud tables periodically
//
// 🕐 F11 — قاعدة التوقيت: كل الأعمدة الزمنية بتترفع **نص wall-clock محلي** زي ما هي
//    في SQLite ('YYYY-MM-DD HH:MM:SS') — مفيش toISOString() على أي عمود بيوصل الموبايل
//    (الموبايل بيقراها بـ ShopClock.parseWall). sync_kpis.synced_at بس instant من السيرفر.
// 🎯 P1 (docs/v5/P1-sync-accuracy-design.md): الملخصات وsync_kpis من راوتات الديسكتوب
//    نفسها (initSync(db, { callRoute })), كل جهاز بيرفع فرعه بس (S4)، الـcursor قبل
//    الـSELECT والصفوف المرفوضة مسجّلة (F10)، والتعديل/المرتجع القديم بيوصل بـ sync_touch (F3/F9).

// 🔐 العميل لم يعد يحمل مفتاح Supabase service_role. كل الكتابة تمرّ عبر الـ proxy
//    على الـ VPS (deploy/vps-sync-proxy) عبر طبقة النقل دي.
const transport = require('./main/sync-transport');
const platform = require('./main/platform');
const cloudNotDeployed = require('./main/cloud-not-deployed');
const _ctx = require('./db/context');
const ElosCountry = require('./renderer/js/country.js');
// 🏁 قاعدة نتيجة الصيانة + سببها (نفس اللي db.js والواتساب بيستخدموه) — مش نسخة تانية
const ElosRepairWarranty = require('./renderer/js/repair-warranty-text.js');
const { roundMoney } = require('./db/money');
// 🌍 نصوص الإشعارات مكتوبة بـ«ج.م» ثابت وبتروح للموبايل — رمز عملة المحل بدلها
const _curText = (t) => { try { return ElosCountry.relabelCurrency(t, { currency: _ctx.readSetting('currency') }); } catch (_) { return t; } };
// دلالة «المصروف» الكانونية (whitelist) — نفس الشرط اللي dashboard-kpis
// والتقارير بيستخدموه. من غيرها sync_daily_stats كانت بتعدّ type='expense' بس
// وتفوّت كل المصاريف المتخزّنة كـ withdrawal → صافي ربح الموبايل غلط.
const stats = require('./db/stats');
const ra = require('./db/repair-allocations');

// ═══════════════════════════════════════════════════════════════════
// Configuration & State
// ═══════════════════════════════════════════════════════════════════

// sentinel: يبقى كائن truthy لما المزامنة تكون مُهيّأة (proxy + token + shop)،
// عشان حُرّاس `if (!supabase)` المنتشرة تفضل تشتغل من غير تعديل واسع.
let supabase = null;
let syncTimer = null;
let _syncCycle = 0;              // عدّاد دورات المؤقّت — لتحديد متى نعمل full heal
const FULL_SYNC_EVERY = 5;      // كل 5 دورات (≈5 دقائق) full sync لمزامنة التعديلات/المرتجعات على صفوف التفاصيل
let isSyncing = false;
let lastSyncTime = null;
let nextSyncTime = null;
let syncErrors = [];
const MAX_ERRORS = 50;
let _aggCycle = 0;               // عدّاد دورات runSync (backfill كل 3، الأشباح التلقائية كل 10)
let _cycleUploads = 0;           // صفوف اترفعت في الدورة الحالية (syncKpis بيتخطى لو صفر)
let _errorTimes = [];            // أوقات الأخطاء (ms) — sync_kpis.sync_errors_24h

// Track last known counts to only notify on NEW records
// Persisted to SQLite to survive app restarts — prevents duplicate notifications
let _lastKnownCounts = { sales: -1, purchases: -1, repairs: -1, accSales: -1, partsSales: -1, shiftClosings: -1, repairClosings: -1, deviceReturns: -1, accReturns: -1, partsReturns: -1, cashExpenses: -1, safeExpenses: -1, stockShort: -1 };

const SUPABASE_URL = process.env.SUPABASE_URL;
// Read SHOP_ID dynamically so it picks up changes from auto-generation on startup
let SHOP_ID = process.env.SUPABASE_SHOP_ID;

// Mapping: local concept -> supabase table
const SYNC_TABLE_MAP = {
  sales: 'sync_sales',
  devices: 'sync_devices',
  clients: 'sync_clients',
  suppliers: 'sync_suppliers',
  repair_tickets: 'sync_repair_tickets',
  employees: 'sync_employees',
  employee_attendance: 'sync_employee_attendance',
  cash_ledger: 'sync_cash_ledger',
  payment_wallets: 'sync_payment_wallets',
  safe_transactions: 'sync_safe_transactions',
  accessories: 'sync_accessories',
  purchases: 'sync_purchases',
  purchase_invoices: 'sync_purchase_invoices',
  supplier_transactions: 'sync_supplier_transactions',
  warehouses: 'sync_warehouses',
  daily_stats: 'sync_daily_stats',
  sales_summary: 'sales_summary',
  inventory_snapshot: 'inventory_snapshot',
  damaged_items: 'sync_damaged_items',
  sales_commissions: 'sync_sales_commissions',
  employee_targets: 'sync_employee_targets',
  employee_bonuses: 'sync_employee_bonuses',
  loyalty_transactions: 'sync_loyalty_transactions',
  installment_collections: 'sync_installment_collections',
  branches: 'sync_branches',
  money_transfers: 'sync_money_transfers',
  transfer_wallets: 'sync_transfer_wallets',
  user_shifts: 'sync_user_shifts',
  shift_closings: 'sync_shift_closings',
  safe_month_closings: 'sync_safe_month_closings',
  installment_plans: 'sync_installment_plans',
  installment_payments: 'sync_installment_payments',
  repair_day_closings: 'sync_repair_day_closings',
  repair_shift_closings: 'sync_repair_shift_closings',
  // يومية التحويلات (Migration 200 — docs/cloud-migrations/2026-12-03-transfer-shift-closings.sql)
  transfer_shift_closings: 'sync_transfer_shift_closings',
  transfer_shift_closing_lines: 'sync_transfer_shift_closing_lines',
  // P1 (F12)
  client_payment_allocations: 'sync_client_payment_allocations',
  inventory_cost_changes: 'sync_inventory_cost_changes',
};

// ═══════════════════════════════════════════════════════════════════
// Logging helpers
// ═══════════════════════════════════════════════════════════════════

function log(...args) {
  try {
    if (process.stdout && process.stdout.writable) {
      console.log('[SUPABASE-SYNC]', ...args);
    }
  } catch (_) { /* ignore EPIPE */ }
}

function logError(...args) {
  try {
    if (process.stderr && process.stderr.writable) {
      console.error('[SUPABASE-SYNC] ERROR:', ...args);
    }
  } catch (_) { /* ignore EPIPE */ }
}

function recordError(context, err) {
  // MEDIUM-1: جدول 4.1.0 لسه مش متنشر في السحابة — اتسجّل في اللوج مرة من الـgate، مش خطأ
  if (err && err.cloudNotDeployed) return;
  // LOW-2: مفيش يوزر لجلسة المزامنة — اتسجّل في اللوج مرة من createRouteCaller
  if (err && err.syncQuiet) return;
  const entry = {
    time: new Date().toISOString(),
    context,
    message: err && err.message ? err.message : String(err),
  };
  syncErrors.push(entry);
  _errorTimes.push(Date.now());
  if (_errorTimes.length > 5000) _errorTimes = _errorTimes.slice(-5000);
  if (syncErrors.length > MAX_ERRORS) {
    syncErrors = syncErrors.slice(-MAX_ERRORS);
  }
  logError(context, entry.message);
}

// تاريخ محلي YYYY-MM-DD (مش UTC). لازم يطابق توقيت created_at المحلي
// (datetime('now','localtime')) عشان تجميعات اليوم تقع في الحدود الصح؛ الصيغة القديمة
// toISOString() كانت تحوّل لـ UTC وتزيح اليوم بساعتين/تلاتة (مصر) فيُحتسب البيع آخر الليل
// في اليوم الغلط واليوم الحالي ما يتغطّاش بعد منتصف الليل المحلي.
function localDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ═══════════════════════════════════════════════════════════════════
// Push notifications to Supabase
// ═══════════════════════════════════════════════════════════════════

async function sendNotification(shopId, title, message, type) {
  if (!supabase) return;
  try {
    // shop_id يُفرض من الـ token على السيرفر؛ نسيبه هنا للتوافق فقط
    await transport.notify(title, _curText(message), type || 'info');
    log(`📢 Notification sent: ${title}`);
  } catch (err) {
    logError('sendNotification', err.message);
  }
}

// ═══════════════════════════════════════════════════════════════════
// sync_state table management (SQLite)
// ═══════════════════════════════════════════════════════════════════

function ensureSyncStateTable(db) {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_state (
        table_name TEXT PRIMARY KEY,
        last_sync_at TEXT NOT NULL DEFAULT '1970-01-01 00:00:00',
        last_success_at TEXT,
        last_error TEXT,
        synced_count INTEGER DEFAULT 0
      );
    `);
  } catch (err) {
    recordError('ensureSyncStateTable', err);
  }
}

function getLastSyncTime(db, tableName) {
  try {
    const row = db.prepare('SELECT last_sync_at FROM sync_state WHERE table_name = ?').get(tableName);
    return row ? row.last_sync_at : '1970-01-01 00:00:00';
  } catch (err) {
    recordError('getLastSyncTime', err);
    return '1970-01-01 00:00:00';
  }
}

// 🔴 P1 (F10): الـcursor بيتاخد **قبل** الـSELECT — صف اتكتب بين الـSELECT والرفع
//    كان بيقع في الفجوة للأبد (الـcursor كان بيتحسب وقت النجاح بعد الرفع).
//    نفس الـ10 ثواني overlap (الـupserts idempotent).
function takeCursor(db) {
  try { return db.prepare("SELECT datetime('now','localtime','-10 seconds') AS t").get().t; }
  catch (_) { return null; }
}

function updateSyncState(db, tableName, count, error, cursor) {
  try {
    // الطابع الزمني لازم يطابق صيغة created_at بالظبط — datetime('now','localtime') ⇒
    // 'YYYY-MM-DD HH:MM:SS' بمسافة — عشان المقارنة created_at > last_sync_at تشتغل صح.
    // (الصيغة القديمة بـ ISO وحرف 'T' كانت تكسر التزايد لأن ' ' < 'T' نصّيًا، وهو السبب
    //  اللي خلّى كل مزامنة تتحوّل full بتصفير للـ epoch.) ونطرح 10 ثوانٍ كـ overlap
    // يمنع ضياع صف اتعمل في نفس ثانية المزامنة (الـ upserts idempotent فإعادة الرفع غير ضارة).
    const now = cursor || db.prepare("SELECT datetime('now','localtime','-10 seconds') AS t").get().t;
    // On error: DON'T advance last_sync_at — keep it at last_success_at
    // so the next sync retries the same window instead of skipping data
    db.prepare(`
      INSERT INTO sync_state (table_name, last_sync_at, last_success_at, last_error, synced_count)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(table_name) DO UPDATE SET
        last_sync_at = CASE WHEN excluded.last_error IS NULL THEN excluded.last_sync_at ELSE last_sync_at END,
        last_success_at = CASE WHEN excluded.last_error IS NULL THEN excluded.last_sync_at ELSE last_success_at END,
        last_error = excluded.last_error,
        synced_count = CASE WHEN excluded.last_error IS NULL THEN excluded.synced_count ELSE synced_count END
    `).run(tableName, now, error ? null : now, error || null, count || 0);
  } catch (err) {
    recordError('updateSyncState', err);
  }
}

// ═══════════════════════════════════════════════════════════════════
// Notification counts persistence (SQLite) — survive app restarts
// ═══════════════════════════════════════════════════════════════════

function loadNotificationCounts(db) {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS notification_counts (
      key TEXT PRIMARY KEY,
      sales INTEGER DEFAULT -1,
      purchases INTEGER DEFAULT -1,
      repairs INTEGER DEFAULT -1,
      acc_sales INTEGER DEFAULT -1,
      parts_sales INTEGER DEFAULT -1
    )`);
    // إضافة أعمدة المرتجعات لو مش موجودة
    try { db.exec(`ALTER TABLE notification_counts ADD COLUMN device_returns INTEGER DEFAULT -1`); } catch (_) {}
    try { db.exec(`ALTER TABLE notification_counts ADD COLUMN acc_returns INTEGER DEFAULT -1`); } catch (_) {}
    try { db.exec(`ALTER TABLE notification_counts ADD COLUMN parts_returns INTEGER DEFAULT -1`); } catch (_) {}
    try { db.exec(`ALTER TABLE notification_counts ADD COLUMN cash_expenses INTEGER DEFAULT -1`); } catch (_) {}
    try { db.exec(`ALTER TABLE notification_counts ADD COLUMN safe_expenses INTEGER DEFAULT -1`); } catch (_) {}
    try { db.exec(`ALTER TABLE notification_counts ADD COLUMN shift_closings INTEGER DEFAULT -1`); } catch (_) {}
    try { db.exec(`ALTER TABLE notification_counts ADD COLUMN repair_closings INTEGER DEFAULT -1`); } catch (_) {}
    try { db.exec(`ALTER TABLE notification_counts ADD COLUMN stock_short INTEGER DEFAULT -1`); } catch (_) {}

    const row = db.prepare(`SELECT * FROM notification_counts WHERE key = 'last'`).get();
    if (row) {
      _lastKnownCounts = {
        sales: row.sales,
        purchases: row.purchases,
        repairs: row.repairs,
        accSales: row.acc_sales,
        partsSales: row.parts_sales,
        deviceReturns: row.device_returns ?? -1,
        accReturns: row.acc_returns ?? -1,
        partsReturns: row.parts_returns ?? -1,
        cashExpenses: row.cash_expenses ?? -1,
        safeExpenses: row.safe_expenses ?? -1,
        shiftClosings: row.shift_closings ?? -1,
        repairClosings: row.repair_closings ?? -1,
        stockShort: row.stock_short ?? -1,
      };
      log(`Loaded notification counts: ${JSON.stringify(_lastKnownCounts)}`);
    }
  } catch (err) {
    recordError('loadNotificationCounts', err);
  }
}

// 🔕 بوابة إعدادات الإشعارات (شاشة الإعدادات → الإشعارات / المخزون).
//    المفاتيح كانت بتتحفظ في `settings` ومالهاش أي أثر على إشعارات الموبايل.
//    «تفعيل الإشعارات» مفتاح رئيسي؛ تحته «تنبيهات المبيعات» (بيع + مرتجع) و«تنبيهات
//    المخزون» (نواقص). الباقي (مشتريات، صيانة، تقفيلات، مصاريف) بيتبع الرئيسي بس.
//    الإعدادات دي branch-scoped فبتتقرا لجهاز الفرع نفسه.
const NOTIF_SALES_KEYS = new Set(['sales', 'accSales', 'partsSales', 'deviceReturns', 'accReturns', 'partsReturns']);
function notificationGate(db) {
  const on = (k) => { try { return _ctx.readSetting(k, db) !== 'false'; } catch (_) { return true; } };
  const master = on('notifications');
  return { master, sales: master && on('salesNotif'), stock: master && on('stockNotif'), lowStock: on('lowStockAlert') };
}
function notificationKeyAllowed(key, gate) {
  if (!gate.master) return false;
  if (NOTIF_SALES_KEYS.has(key)) return gate.sales;
  if (key === 'stockShort') return gate.stock;
  return true;
}
// SQL عدّاد نواقص المخزون لفرع الجهاز: نفد، وكمان وصل للحد الأدنى لو «تنبيه المخزون المنخفض» مفعّل
function stockShortCountSQL(branchId, lowStock) {
  return `SELECT (
      (SELECT COUNT(*) FROM accessories WHERE branch_id = ${branchId} AND (status IS NULL OR status != 'inactive')
         AND (quantity <= 0${lowStock ? ' OR quantity <= COALESCE(min_stock, 5)' : ''}))
    + (SELECT COUNT(*) FROM repair_parts WHERE branch_id = ${branchId}
         AND (qty <= 0${lowStock ? ' OR (min_qty > 0 AND qty <= min_qty)' : ''}))
    ) as c`;
}
// 📱 أصناف الأجهزة اللي وصلت للحد الأدنى (إعداد deviceMinStock = {sku_key: n}) — نفس
//    قاعدة deviceStockStatus في db.js: نافد (0) دايماً، والمنخفض بإعداده.
function deviceShortCount(db, branchId, lowStock) {
  let map = {};
  try { map = JSON.parse(_ctx.readSetting('deviceMinStock', db) || '{}') || {}; } catch (_) { return 0; }
  const keys = Object.keys(map).filter(k => parseInt(map[k], 10) > 0);
  if (!keys.length) return 0;
  const counts = new Map(db.prepare(`
    SELECT elos_sku_key(type, model, storage, ram, condition) AS k, COUNT(*) AS n
    FROM devices WHERE branch_id = ${branchId} AND status = 'in_stock' GROUP BY k
  `).all().map(r => [r.k, r.n]));
  return keys.filter(k => {
    const n = counts.get(k) || 0;
    return n <= 0 || (lowStock && n <= parseInt(map[k], 10));
  }).length;
}
function saveNotificationCounts(db, counts) {
  try {
    db.prepare(`INSERT INTO notification_counts (key, sales, purchases, repairs, acc_sales, parts_sales, device_returns, acc_returns, parts_returns, cash_expenses, safe_expenses, shift_closings, repair_closings, stock_short)
      VALUES ('last', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        sales = excluded.sales, purchases = excluded.purchases,
        repairs = excluded.repairs, acc_sales = excluded.acc_sales,
        parts_sales = excluded.parts_sales,
        device_returns = excluded.device_returns, acc_returns = excluded.acc_returns,
        parts_returns = excluded.parts_returns, cash_expenses = excluded.cash_expenses,
        safe_expenses = excluded.safe_expenses, shift_closings = excluded.shift_closings,
        repair_closings = excluded.repair_closings, stock_short = excluded.stock_short
    `).run(counts.sales, counts.purchases, counts.repairs, counts.accSales, counts.partsSales,
           counts.deviceReturns ?? -1, counts.accReturns ?? -1, counts.partsReturns ?? -1,
           counts.cashExpenses ?? -1, counts.safeExpenses ?? -1,
           counts.shiftClosings ?? -1, counts.repairClosings ?? -1, counts.stockShort ?? -1);
  } catch (err) {
    recordError('saveNotificationCounts', err);
  }
}

// منع التكرار خلال 5 دقائق — بقى يتم على السيرفر (الـ proxy /api/notify)
async function sendNotificationDedup(shopId, title, message, type) {
  if (!supabase) return;
  try {
    await transport.notify(title, _curText(message), type || 'info');
  } catch (err) {
    logError('sendNotificationDedup', err.message);
  }
}

// ═══════════════════════════════════════════════════════════════════
// Supabase upsert helper
// ═══════════════════════════════════════════════════════════════════

const BATCH_SIZE = 500;

// Yield to event loop so UI doesn't freeze during long sync operations
const yieldToUI = () => new Promise(resolve => setImmediate(resolve));

// حارس الـ schema drift: لو جدول Supabase ناقصه عمود موجود في الـ payload
// (زي loyalty_points قبل تنفيذ migration الولاء على sync_clients)، PostgREST
// بيرفض الدفعة كلها بـ "Could not find the 'X' column". بدل ما مزامنة الجدول
// كله تقف، بنشيل العمود الناقص من الدفعة ونعيد المحاولة — والبيانات بتكمل
// ناقصة العمود ده مؤقتًا لحد ما الـ migration يتنفّذ على Supabase.
const DRIFT_COLUMN_RE = /Could not find the '([^']+)' column/;
const _driftWarned = new Set();

// النقل الجديد بيرجّع { count, skipped }؛ القديم/الستب في الاختبارات بيرجّع رقم
function normalizeUpsertResult(r) {
  if (typeof r === 'number') return { count: r, skipped: [] };
  if (r && typeof r === 'object') {
    return { count: Number(r.count) || 0, skipped: Array.isArray(r.skipped) ? r.skipped : [] };
  }
  return { count: Number(r) || 0, skipped: [] };
}

async function upsertBatch(tableName, batch, conflictColumns) {
  // حد أقصى لمحاولات الشيل = عدد أعمدة الصف (كل محاولة بتشيل عمود مختلف)
  const maxAttempts = Object.keys(batch[0] || {}).length + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return normalizeUpsertResult(await transport.upsert(tableName, batch, conflictColumns));
    } catch (err) {
      const m = DRIFT_COLUMN_RE.exec((err && err.message) || '');
      const col = m && m[1];
      // مانشيلش أعمدة الـ conflict (shop_id/local_id) — من غيرها الـ upsert نفسه بيبوظ
      if (!col || conflictColumns.split(',').includes(col) || !batch.some(r => col in r)) throw err;
      batch = batch.map(({ [col]: _omit, ...rest }) => rest);
      if (!_driftWarned.has(`${tableName}.${col}`)) {
        _driftWarned.add(`${tableName}.${col}`);
        logError('schemaDrift', `عمود ${col} مش موجود في ${tableName} على Supabase — اتشال مؤقتًا من المزامنة (محتاج migration)`);
      }
    }
  }
  throw new Error(`upsert ${tableName}: schema drift retry limit exceeded`);
}

/**
 * upsert على دفعات 500. بيرجّع عدد الصفوف اللي اتكتبت (رقم — زي الأول).
 * `track` = { db, key } (اختياري — جداول local_id): الصفوف اللي البروكسي رفضها
 * بتتسجّل في sync_skipped_rows **قبل** ما الدالة ترجع (يعني قبل ما الـcursor
 * يتقدّم)، والصفوف اللي كانت مرفوضة ونجحت دلوقتي بتتعلّم resolved (F10 — 3.5).
 */
async function upsertToSupabase(tableName, rows, conflictColumns, track) {
  if (!rows || rows.length === 0) return 0;

  // MEDIUM-1: جدول جديد (P1/P3/P4) والسحابة لسه ماتحدّثتش → ساعة من غير طلبات ولا recordError.
  // بنرمي (مش return 0) عشان الـcursor بتاع الجدول مايتقدّمش والصفوف ماتضيعش.
  const gated = cloudNotDeployed.NEW_CLOUD_TABLES.has(tableName);
  if (gated && cloudNotDeployed.gate.blocked(tableName)) throw cloudNotDeployed.blockedError(tableName);
  let totalUpserted = 0;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    // الكتابة عبر الـ proxy (shop_id يُفرض على السيرفر من الـ token)
    let res;
    try {
      res = await upsertBatch(tableName, batch, conflictColumns || 'shop_id,local_id');
    } catch (e) {
      if (gated) cloudNotDeployed.gate.note(tableName, e);
      throw e;
    }
    if (gated && i === 0) cloudNotDeployed.gate.clear(tableName);
    totalUpserted += res.count;
    if (track && track.db) recordSkipped(track.db, track.key || tableName, tableName, batch, res.skipped);
    if (!NO_CHANGE_SIGNAL.has(tableName)) _cycleUploads += res.count;
    // Yield to event loop between batches to prevent UI freeze
    if (i + BATCH_SIZE < rows.length) await yieldToUI();
  }
  return totalUpserted;
}

// جداول بتترفع كاملة كل دورة (أو نافذة ثابتة) — رفعها مش «تغيير» يستاهل إعادة حساب sync_kpis
const NO_CHANGE_SIGNAL = new Set(['sync_branches', 'sync_employee_targets', 'sync_employee_bonuses',
  'sync_sales_commissions', 'sync_loyalty_transactions', 'sync_installment_collections', 'sync_kpis']);

/** track لجدول local_id — key = مفتاح sync_state للجدول */
function T(db, key) { return { db, key }; }

// ═══════════════════════════════════════════════════════════════════
// 🧾 P1 (F10): الصفوف المرفوضة — مسجّلة بالاسم + 10 محاولات + الـcursor بيتقدّم
// ═══════════════════════════════════════════════════════════════════
// قرار المايسترو (2026-11-05): الصف المسموم مايقفلش الجدول كله للأبد؛ بيتسجّل
// محليًا (sync_skipped_rows) ويتحاول تاني لحد SKIP_MAX_ATTEMPTS، ويطلع عدده في
// sync_kpis.skipped_rows. دوال الرفع بتضيف صفوفه للـSELECT بـ extraIdsSQL.
const SKIP_MAX_ATTEMPTS = 10;

function recordSkipped(db, key, cloudTable, batch, skipped) {
  try {
    const bad = new Map();
    for (const s of skipped || []) {
      if (s && s.local_id != null) bad.set(String(s.local_id), s);
    }
    const okIds = batch.map(r => r.local_id).filter(id => id != null && !bad.has(String(id)));
    if (okIds.length) {
      db.prepare(`UPDATE sync_skipped_rows SET resolved_at = datetime('now','localtime')
        WHERE table_name = ? AND resolved_at IS NULL AND local_id IN (SELECT value FROM json_each(?))`)
        .run(key, JSON.stringify(okIds));
    }
    if (!bad.size) return;
    const up = db.prepare(`INSERT INTO sync_skipped_rows (table_name, local_id, error, first_seen_at, last_attempt_at, attempts)
      VALUES (?, ?, ?, datetime('now','localtime'), datetime('now','localtime'), 1)
      ON CONFLICT(table_name, local_id) DO UPDATE SET
        error = excluded.error, last_attempt_at = excluded.last_attempt_at,
        attempts = sync_skipped_rows.attempts + 1, resolved_at = NULL`);
    db.transaction(() => {
      for (const [id, s] of bad) {
        const msg = `${s.code ? '[' + s.code + '] ' : ''}${String(s.error || 'rejected')}`.slice(0, 500);
        up.run(key, Number(id), msg);
      }
    })();
    recordError('skipped:' + cloudTable, new Error(`${bad.size} صف اترفض من السحابة (${[...bad.keys()].slice(0, 5).join(',')})`));
  } catch (e) {
    // قاعدة قبل Migration 183 — مفيش جدول نسجّل فيه، نسيبها في سجل الأخطاء بس
    if (skipped && skipped.length) recordError('skipped:' + cloudTable, new Error(`${skipped.length} صف اترفض`));
  }
}

/** شرط SQL: صفوف الجدول ده اللي اترفضت ولسه ليها محاولات */
function retryIdsSQL(key, idCol) {
  return `${idCol} IN (SELECT local_id FROM sync_skipped_rows WHERE table_name = '${key}' AND resolved_at IS NULL AND attempts < ${SKIP_MAX_ATTEMPTS})`;
}

/** شرط SQL: صفوف اتعدّلت/اتلمست من آخر مزامنة (F9 — db/sync-touch.js) */
function touchedIdsSQL(table, idCol) {
  return `${idCol} IN (SELECT local_id FROM sync_touch WHERE table_name = '${table}' AND touched_at > @lastSync)`;
}

/** الاتنين مع بعض — بيتحطوا جوه `OR (...)` في WHERE دالة الرفع (محتاج @lastSync) */
function extraIdsSQL(db, key, table, idCol) {
  // قاعدة قبل Migration 183: من غير الجداول دي الاستعلام نفسه هيقع
  if (!hasTable(db, 'sync_touch') || !hasTable(db, 'sync_skipped_rows')) return '0';
  return `(${table ? touchedIdsSQL(table, idCol) + ' OR ' : ''}${retryIdsSQL(key, idCol)})`;
}

function hasTable(db, name) {
  try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name); }
  catch (_) { return false; }
}

// ═══════════════════════════════════════════════════════════════════
// 🌿 P1 (S4): كل جهاز بيرفع صفوف فرعه بس
// ═══════════════════════════════════════════════════════════════════
// جهاز الإدارة كان بيرفع ملخصات وصفوف **كل** الفروع من نسخته (المتأخرة أحيانًا
// في مزامنة الفروع) ويكتب فوق أرقام جهاز الفرع نفسه (آخر واحد يكسب).
// القاعدة: جهاز فرع = فرعه؛ جهاز الإدارة = فرعه + الصفوف القديمة branch_id = 0
// + الفروع اللي مالهاش ديسكتوب مربوط (إعداد `syncUploadForBranches` على الإدارة،
// مقفول افتراضي — قرار أسامة 2026-11-05).
// ⚠️ مابيمسحش حاجة من السحابة: صفوف فرع تاني اترفعت قبل كده بتفضل لحد ما صاحبها
//    يكتب فوقها بنفس المفتاح.
function myBranchId(db) {
  try {
    const r = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return Number(r && r.branch_id) || 1;
  } catch (_) { return 1; }
}

function isHqDevice(db) {
  const me = myBranchId(db);
  try {
    const b = db.prepare('SELECT is_hq FROM branches WHERE id = ?').get(me);
    return b ? !!b.is_hq : me === 1;
  } catch (_) { return me === 1; }
}

/** إعداد الإدارة: الفروع اللي جهاز الإدارة بيرفعها نيابة عنها (مالهاش ديسكتوب مربوط) */
function extraUploadBranches(db) {
  let raw = null;
  try { raw = _ctx.readSetting('syncUploadForBranches', db); } catch (_) { return []; }
  if (raw == null || raw === '' || raw === 'false' || raw === '[]') return [];
  let list = [];
  try { const j = JSON.parse(raw); list = Array.isArray(j) ? j : [j]; }
  catch (_) { list = String(raw).split(/[,\s]+/); }
  const ids = [...new Set(list.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length) return [];
  try {
    const known = new Set(db.prepare('SELECT id FROM branches').all().map(r => r.id));
    // H2: فرع ليه ديسكتوب بيعمل check-in → هو اللي بيكتب أرقامه (مش الإدارة — مفيش كاتبين اتنين)
    const checkins = branchCheckins(db);
    return ids.filter(id => known.has(id) && !hasFreshCheckin(checkins, id));
  } catch (_) { return []; }
}

// ═══════════════════════════════════════════════════════════════════
// 🏢 H2 (مراجعة Fable): فروع من غير ديسكتوب مربوط بالسحابة
// ═══════════════════════════════════════════════════════════════════
// كل ديسكتوب ≥ 4.1.0 السحابة شغّالة عليه بيكتب «أنا موجود» مرة في اليوم في إعداد شركة
// `syncDesktopCheckin_<فرعه>` (settings بـ branch_id = 0 بتتزامن للإدارة بمزامنة الفروع).
// على الإدارة: فرع نشط من غير check-in في 7 أيام ومش في syncUploadForBranches = «أرقامه مش
// بتتحدّث» → تحذير في الإعدادات + إشعار ديسكتوب (مرة في اليوم) + `sync_kpis.stale_branches`
// (صف الإدارة) عشان الموبايل يعرض بانر. والفرع اللي ليه ديسكتوب بيعمل check-in مايتعلّمش
// للرفع من الإدارة (الإعداد بيتجاهله) — كده مفيش كاتبين اتنين لنفس الفرع.
const CHECKIN_FRESH_MS = 7 * 24 * 3600 * 1000;
const checkinKey = (b) => `syncDesktopCheckin_${Number(b)}`;

function parseWallMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(s || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime() : null;
}

/** آخر check-in لكل فرع: Map(branch → wall) */
function branchCheckins(db) {
  const out = new Map();
  try {
    for (const r of db.prepare("SELECT key, value FROM settings WHERE branch_id = 0 AND key LIKE 'syncDesktopCheckin\\_%' ESCAPE '\\'").all()) {
      const b = Number(String(r.key).slice('syncDesktopCheckin_'.length));
      if (Number.isInteger(b) && b > 0) out.set(b, r.value);
    }
  } catch (_) {}
  return out;
}

function hasFreshCheckin(checkins, b) {
  const t = parseWallMs(checkins.get(Number(b)));
  return t != null && Date.now() - t < CHECKIN_FRESH_MS;
}

/** «أنا موجود» مرة في اليوم (دورة مزامنة سحابية شغّالة = ديسكتوب مربوط) */
function recordDesktopCheckin(db) {
  try {
    const me = myBranchId(db);
    const now = localDateTimeStr(new Date());
    const prev = branchCheckins(db).get(me);
    if (prev && String(prev).slice(0, 10) === now.slice(0, 10)) return false;
    _ctx.writeSetting(checkinKey(me), now, 'sync', null, db);
    return true;
  } catch (e) { recordError('recordDesktopCheckin', e); return false; }
}

// LOW-1 (مراجعة 4.1.0): تحذير «فرع أرقامه مش بتتحدّث» من غير إنذارات كاذبة وقت التحديث:
//   • الفرع ساكت (مفيش check-in) أكتر من 48 ساعة
//   • وجهاز الإدارة نفسه على 4.1.0 من 48 ساعة على الأقل (قبل كده الفروع لسه بتتحدّث)
//   • ومش فرع ليه ديسكتوب قديم (< 4.1.0): ديسكتوب قديم مابيعملش check-in، بس حركاته بتوصل
//     الإدارة بمزامنة الفروع — حركة للفرع في آخر 7 أيام = «ديسكتوبه قديم» (old_desktop):
//     ملاحظة في الإعدادات بس، من غير إشعار ولا بانر موبايل.
const STALE_SILENT_MS = 48 * 3600 * 1000;
const STALE_HQ_SETTLE_MS = 48 * 3600 * 1000;
const OLD_DESKTOP_WINDOW_DAYS = 7;
const BRANCH_ACTIVITY_TABLES = ['sales', 'cash_ledger', 'safe_transactions', 'accessory_movements', 'repair_tickets'];

/** آخر حركة للفرع (من مزامنة الفروع) في آخر 7 أيام — null لو مفيش */
function branchRecentActivity(db, b) {
  let last = null;
  for (const t of BRANCH_ACTIVITY_TABLES) {
    try {
      const r = db.prepare(`SELECT MAX(created_at) AS m FROM ${t} WHERE branch_id = ? AND created_at >= datetime('now','localtime', ?)`)
        .get(b, `-${OLD_DESKTOP_WINDOW_DAYS} days`);
      if (r && r.m && (!last || String(r.m) > last)) last = String(r.m);
    } catch (_) { /* جدول/عمود ناقص */ }
  }
  return last;
}

/** فروع الإدارة: كل فرع نشط تاني + هل له ديسكتوب + هل الإدارة بترفعه */
function branchUploadStatus(db) {
  if (!isHqDevice(db)) return [];
  const me = myBranchId(db);
  const checkins = branchCheckins(db);
  const uploading = new Set(extraUploadBranches(db));
  let hqSettled = false;
  try { hqSettled = Date.now() - firstRunMs(db) >= STALE_HQ_SETTLE_MS; } catch (_) { hqSettled = false; }
  let rows = [];
  try { rows = db.prepare('SELECT id, name, code FROM branches WHERE is_active = 1 AND id <> ? ORDER BY id').all(me); } catch (_) {}
  return rows.map(b => {
    const has = hasFreshCheckin(checkins, b.id);
    const t = parseWallMs(checkins.get(b.id));
    const silent = t == null || Date.now() - t > STALE_SILENT_MS;
    const up = uploading.has(b.id);
    const lastActivity = !has && !up ? branchRecentActivity(db, b.id) : null;
    const oldDesktop = !!lastActivity;
    return {
      branch_id: b.id, name: b.name || b.code || String(b.id), last_checkin: checkins.get(b.id) || null,
      has_desktop: has, uploading: up, old_desktop: oldDesktop, last_activity: lastActivity,
      stale: silent && !up && !oldDesktop && hqSettled,
    };
  });
}

/** الفروع اللي أرقامها مش بتتحدّث (للموبايل: sync_kpis.stale_branches على صف الإدارة) */
function staleBranches(db) {
  return branchUploadStatus(db).filter(b => b.stale).map(b => ({ branch_id: b.branch_id, name: b.name, last_checkin: b.last_checkin }));
}

let _notifyDesktop = (title, body) => {
  try {
    const { Notification } = require('electron');
    if (Notification && Notification.isSupported && Notification.isSupported()) new Notification({ title, body }).show();
  } catch (_) { /* كماليات */ }
};

/** إشعار ديسكتوب مرة في اليوم لكل فرع واقف (على الإدارة بس) */
function notifyStaleBranches(db) {
  let sent = 0;
  try {
    const today = localDateStr(new Date());
    for (const b of staleBranches(db)) {
      const key = `__stale_notified_${b.branch_id}`;
      const st = stateRow(db, key);
      if (st && st.last_sync_at === today) continue;
      _notifyDesktop('☁️ فرع أرقامه مش بتتحدّث على الموبايل',
        `فرع ${b.name} مالوش ديسكتوب مربوط بالسحابة وأرقامه مش بتتحدّث — فعّل رفعه من هنا`);
      setStateRow(db, key, today, null, 0);
      sent++;
    }
  } catch (e) { recordError('notifyStaleBranches', e); }
  return sent;
}


/** الفروع اللي الجهاز ده بيرفع ملخصاتها (من غير 0) */
function uploadBranches(db) {
  const me = myBranchId(db);
  if (!isHqDevice(db)) return [me];
  return [...new Set([me, ...extraUploadBranches(db).filter(b => b !== me)])];
}

/** قيم branch_id للصفوف اللي الجهاز ده بيرفعها */
function ownBranchValues(db) {
  const list = uploadBranches(db);
  return isHqDevice(db) ? [...list, 0] : list;
}

/** شرط SQL «صفوف فرعي» — الأرقام من sync_control/branches/الإعداد (أرقام صحيحة بس) */
function ownRowsWhere(db, alias) {
  const col = alias ? `${alias}.branch_id` : 'branch_id';
  return `COALESCE(${col}, 0) IN (${ownBranchValues(db).map(Number).join(',')})`;
}

// ═══════════════════════════════════════════════════════════════════
// 🧭 P1 (2.2): نداء راوتات الديسكتوب نفسها — كل رقم فلوس من الدالة اللي الشاشة بتعرضه بيها
// ═══════════════════════════════════════════════════════════════════
// callRoute(method, route) → { status, ok, data } (نفس شكل tools/e2e/inproc.js app.call).
// main.js بيمرّره لـ initSync؛ لو مامتمرّرش بنبنيه من جسر طلبات الموبايل.
let _callRoute = null;

// LOW-2 (مراجعة 4.1.0): مين اللي جلسة المزامنة بتشتغل باسمه.
//   admin نشط → هو. مفيش → أي يوزر نشط عنده صلاحية القراءة للراوت ده بالظبط
//   (requirePermission نفسه بتاع الراوتر). مفيش خالص → خطأ «هادي» (syncQuiet): سطر لوج
//   واحد، ومفيش recordError كل دورة (sync_errors_24h مايتنفخش)، والملخصات/sync_kpis بتتخطى.
function pickSyncActor(db, bridge, method, route) {
  const admin = db.prepare(
    `SELECT id, username, display_name, role FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1`
  ).get();
  if (admin) return admin;
  let mw = null;
  try { mw = require('./db/middleware'); } catch (_) { return null; }
  const path = String(route || '').split('?')[0];
  let users = [];
  try {
    users = db.prepare(`SELECT id, username, display_name, role FROM users WHERE is_active = 1
      ORDER BY CASE role WHEN 'manager' THEN 0 WHEN 'accountant' THEN 1 ELSE 2 END, (username LIKE 'mobile:%'), id`).all();
  } catch (_) { return null; }
  for (const u of users) {
    const permissions = bridge.getUserPermissions ? bridge.getUserPermissions(u.id, u.role) : null;
    try {
      if (mw.requirePermission({ role: u.role, permissions, username: u.username }, path, method || 'GET').authorized) {
        return Object.assign({}, u, { permissions });
      }
    } catch (_) { /* جرّب اللي بعده */ }
  }
  return null;
}

let _noActorLogged = false;
function createRouteCaller(bridge, getDbFn) {
  return async (method, route, bodyValue) => {
    const db = getDbFn();
    const actor = pickSyncActor(db, bridge, method || 'GET', route);
    if (!actor) {
      if (!_noActorLogged) {
        _noActorLogged = true;
        log(`⚠️ مفيش admin ولا يوزر نشط بصلاحية قراءة ${String(route).split('?')[0]} — الملخصات وsync_kpis هتتخطى لحد ما يبقى فيه`);
      }
      const e = new Error('مفيش يوزر نشط بصلاحية لجلسة المزامنة');
      e.syncQuiet = true;
      throw e;
    }
    _noActorLogged = false;
    const sessionId = 'sync-kpi-' + require('crypto').randomBytes(12).toString('hex');
    bridge.activeSessions.set(sessionId, {
      sessionId, userId: actor.id, username: actor.username, displayName: actor.display_name || actor.username,
      role: actor.role, permissions: actor.permissions || (bridge.getUserPermissions ? bridge.getUserPermissions(actor.id, actor.role) : null),
      loginTime: Date.now(), lastActivity: Date.now(), isSystem: true,
    });
    try {
      const raw = bodyValue === undefined ? '' : JSON.stringify(bodyValue);
      const response = await bridge.handleProtocolRequest({
        url: 'elos-db://' + route,
        method: method || 'GET',
        headers: { get: (k) => { const key = String(k).toLowerCase(); return key === 'x-session-id' ? sessionId : (key === 'content-type' ? 'application/json' : null); } },
        text: async () => raw,
        json: async () => bodyValue,
      });
      const status = (response && response.status) || 200;
      let data = null;
      try { data = response && typeof response.json === 'function' ? await response.json() : response; } catch (_) { data = null; }
      return { status, ok: status >= 200 && status < 300, data };
    } finally {
      try { bridge.activeSessions.delete(sessionId); } catch (_) { /* ignore */ }
    }
  };
}

function routeCaller(db) {
  if (_callRoute) return _callRoute;
  if (mobileBridge && mobileBridge.handleProtocolRequest && mobileBridge.activeSessions) {
    return createRouteCaller(mobileBridge, () => db);
  }
  return null;
}

/** GET راوت → data، أو يرمي برسالة الراوت */
async function getRoute(db, route) {
  const call = routeCaller(db);
  if (!call) throw new Error('route caller غير متاح (initSync من غير callRoute)');
  const r = await call('GET', route);
  // app.call بيرجّع {status, ok, data}؛ لو حد مرّر دالة بترجّع البيانات على طول نقبلها
  const wrapped = r && typeof r === 'object' && 'data' in r && ('ok' in r || 'status' in r);
  if (!wrapped) return r;
  if (!r.ok) throw new Error(`${route}: HTTP ${r.status} ${(r.data && r.data.error) || ''}`);
  return r.data;
}

// ═══════════════════════════════════════════════════════════════════
// Delete from Supabase + tombstone processing
// ═══════════════════════════════════════════════════════════════════
// Hard-deletes محلياً ما بيلحقهاش الـ upsert sync. لما الـ desktop يحذف صف
// (زي تذكرة صيانة)، الـ db.js بيسجّل tombstone في pending_supabase_deletes،
// والدالة processPendingDeletes بتتنفّذ كل sync لحذف الصف من Supabase.

async function deleteFromSupabase(tableName, filter) {
  if (!supabase) throw new Error('Sync not initialized');
  if (!filter || typeof filter !== 'object') throw new Error('filter required');

  // الـ proxy يحذف بـ shop_id (من الـ token) + local_id. نمرّر local_id فقط.
  const localId = filter.local_id;
  if (localId === undefined || localId === null) {
    throw new Error('deleteFromSupabase requires filter.local_id');
  }
  await transport.del(tableName, localId);
  return true;
}

// 🚦 قيود Supabase (الخطة 2.5): الحذف مقنّن — سقف ثابت لكل دورة، وكل شاهد
//    = طلب حذف صف واحد. طابور كبير (حذف كتير مرة واحدة) بيتوزّع على دورات.
//    • الأقل محاولات الأول: شاهد بيفشل على طول (جدول مرفوض مثلاً) مايقفلش
//      الطابور على الجديد.
//    • لو البروكسي واقع: نوقف الدورة بعد كام فشل ورا بعض بدل 200 طلب فاشل.
const PENDING_DELETES_PER_CYCLE = 200;
const PENDING_DELETES_MAX_CONSECUTIVE_FAILS = 5;

async function processPendingDeletes(db) {
  if (!supabase) return 0;
  if (!SHOP_ID) return 0;

  let pending;
  try {
    pending = db.prepare(`
      SELECT id, table_name, local_id, attempts
      FROM pending_supabase_deletes
      ORDER BY attempts ASC, id ASC
      LIMIT ${PENDING_DELETES_PER_CYCLE}
    `).all();
  } catch (e) {
    // Table may not exist yet on old DBs
    return 0;
  }

  if (pending.length === 0) return 0;

  let succeeded = 0;
  let consecutiveFails = 0;
  for (const row of pending) {
    if (consecutiveFails >= PENDING_DELETES_MAX_CONSECUTIVE_FAILS) break;
    try {
      await deleteFromSupabase(row.table_name, { shop_id: SHOP_ID, local_id: row.local_id });
      db.prepare(`DELETE FROM pending_supabase_deletes WHERE id = ?`).run(row.id);
      succeeded++;
      consecutiveFails = 0;
    } catch (err) {
      consecutiveFails++;
      try {
        db.prepare(`
          UPDATE pending_supabase_deletes
          SET attempts = attempts + 1,
              last_attempt_at = datetime('now', 'localtime'),
              last_error = ?
          WHERE id = ?
        `).run(String(err.message || err).slice(0, 500), row.id);
      } catch (_) { /* ignore */ }
      recordError('processPendingDeletes', err);
      // Continue with other tombstones — don't break on one failure
    }
  }

  if (succeeded > 0) log(`🗑️ Processed ${succeeded} pending deletes`);
  return succeeded;
}

// ═══════════════════════════════════════════════════════════════════
// Individual sync functions
// ═══════════════════════════════════════════════════════════════════

async function syncSales(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'sales');
  let count = 0;
  try {
    // 🧾 vat_amount/vat_rate (Migration 163 محليًا) — عمودا sync_sales اتضافوا على Supabase
    //    2026-09-08 (docs/cloud-migrations/2026-09-07-vat-and-safe-month-close.sql).
    const rows = db.prepare(`
      SELECT s.id, d.type, d.model, d.storage, d.condition, d.color, d.imei1,
        s.sell_price, s.discount, s.extra_fees, s.vat_amount, s.vat_rate, s.paid_now, s.customer_name, s.customer_phone,
        s.client_id, s.status, s.refund_amount, s.return_reason, s.created_at, s.returned_at,
        s.payment_method, s.username, s.branch_id,
        s.return_fee, s.cost_at_sale, s.seller_employee_id, s.seller_employee_name,
        d.machine_category, d.thread_count, d.power_type, d.needle_type, d.motor_condition
      FROM sales s LEFT JOIN devices d ON s.device_id = d.id
      WHERE ${ownRowsWhere(db, 's')}
        AND (s.created_at > @lastSync OR s.returned_at > @lastSync OR ${extraIdsSQL(db, 'sales', 'sales', 's.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    // 🧵 خانات الماكينة المباعة لمحلات الخياطة بس (الترخيص) — أبلكيشن الموبايل
    //    بيعرض سطر الماكينة في تفاصيل البيع. الموبايل: البايلود زي زمان.
    //    السحابة: docs/cloud-migrations/2026-09-29-sales-machine-columns.sql
    let sendMachine = false;
    try { sendMachine = require('./db/context').getIndustry(db) === 'sewing'; } catch (_) {}

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      device_type: r.type,
      model: r.model,
      storage: r.storage,
      condition: r.condition,
      color: r.color,
      imei: r.imei1,
      sell_price: r.sell_price,
      discount: r.discount,
      extra_fees: r.extra_fees || 0,
      vat_amount: r.vat_amount || 0,
      vat_rate: r.vat_rate || 0,
      paid_now: r.paid_now,
      customer_name: r.customer_name,
      customer_phone: r.customer_phone,
      client_id: r.client_id,
      status: r.status,
      refund_amount: r.refund_amount,
      return_reason: r.return_reason,
      payment_method: r.payment_method,
      username: r.username,
      sold_at: r.created_at,
      returned_at: r.returned_at,
      // P1 (F12/M178 + المرتجع): البائع ورسوم المرتجع ولقطة التكلفة
      return_fee: r.return_fee || 0,
      cost_at_sale: r.cost_at_sale,
      seller_employee_id: r.seller_employee_id || null,
      seller_employee_name: r.seller_employee_name || null,
      ...(sendMachine ? {
        machine_category: r.machine_category, thread_count: r.thread_count, power_type: r.power_type,
        needle_type: r.needle_type, motor_condition: r.motor_condition,
      } : {}),
    }));

    count = await upsertToSupabase('sync_sales', mapped, 'shop_id,local_id', T(db, 'sales'));
    updateSyncState(db, 'sales', count, null, cursor);
    log(`Synced ${count} sales`);
  } catch (err) {
    updateSyncState(db, 'sales', 0, err.message);
    recordError('syncSales', err);
  }
  return count;
}

// 📦 الصنف لكل جهاز رايح السحابة: بنفس موديول الديسكتوب (JS مش دالة SQLite —
//    مايعتمدش على الاتصال)، والاسم = الكتابة الأكتر تكراراً (device_skus) وإلا
//    اسم الجهاز منضّف. الأسماء بتتقرا مرة لكل دفعة (كاش قصير).
// 🏷️ sku_code = كود ملصق الصنف (9xxxxxx) من device_skus، ولو سجل الصنف لسه
//    ماتعملش → نفس الكود المشتق من المفتاح (skuCode). القراية بس — المزامنة
//    عمرها ما بتكتب في device_skus.
let _skuNamesCache = { db: null, at: 0, map: new Map(), codes: new Map() };
function deviceSkuForSync(db, r) {
  const deviceSku = require('./db/device-sku');
  if (_skuNamesCache.db !== db || Date.now() - _skuNamesCache.at > 30000) {
    const map = new Map();
    const codes = new Map();
    try {
      db.prepare('SELECT sku_key, model, code FROM device_skus').all().forEach(x => {
        map.set(x.sku_key, x.model);
        if (x.code) codes.set(x.sku_key, String(x.code));
      });
    } catch (_) {}
    _skuNamesCache = { db, at: Date.now(), map, codes };
  }
  const k = deviceSku.skuKey(r.type, r.model, r.storage, r.ram, r.condition);
  return {
    sku_key: k,
    sku_model: _skuNamesCache.map.get(k) || deviceSku.skuDisplay(r).model,
    sku_code: _skuNamesCache.codes.get(k) || deviceSku.skuCode(k),
  };
}

// 📍 مكان الصنف للسحابة: فاضي/مسافات = NULL (الإكسسوار القديم كان بيتحفظ '')
function normLocation(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

async function syncDevices(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'devices');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT d.id, d.type, d.model, d.storage, d.condition, d.color, d.imei1, d.imei2,
        d.purchase_cost, d.expected_price, d.status, d.battery_health, d.battery_cycles, d.has_box,
        d.warehouse_id, w.name as warehouse_name, d.source, d.notes, d.created_at, d.branch_id,
        d.ram, d.short_code, d.location,
        d.machine_category, d.thread_count, d.power_type, d.needle_type, d.motor_condition
      FROM devices d LEFT JOIN warehouses w ON d.warehouse_id = w.id
      WHERE ${ownRowsWhere(db, 'd')}
        AND (d.created_at > @lastSync OR d.updated_at > @lastSync OR ${extraIdsSQL(db, 'devices', 'devices', 'd.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    // 🧵 خانات الماكينة (Migration 172) بتطلع السحابة لمحلات الخياطة بس — محل
    //    الموبايل مابيبعتهاش خالص (البايلود زي زمان حتى لو ميجريشن السحابة
    //    docs/cloud-migrations/2026-09-29-machine-columns.sql لسه ماتنفذتش).
    //    النشاط من الترخيص (db/context.js → getIndustry).
    let sendMachine = false;
    try { sendMachine = require('./db/context').getIndustry(db) === 'sewing'; } catch (_) {}

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      device_type: r.type,
      model: r.model,
      storage: r.storage,
      condition: r.condition,
      color: r.color,
      imei1: r.imei1,
      imei2: r.imei2,
      purchase_cost: r.purchase_cost,
      expected_price: r.expected_price,
      status: r.status,
      battery_health: r.battery_health,
      // 🔁 دورات الشحن (M187) — أبل المستعمل بس، والموبايل بيعرضها جنب صحة البطارية.
      //    ⚠️ ميجريشن السحابة 2026-11-17-battery-cycles.sql لازم تتنفذ قبل الريليز
      //    (من غيرها حارس الـdrift في upsertBatch بيشيل العمود ويكمّل).
      battery_cycles: r.battery_cycles == null ? null : Number(r.battery_cycles),
      has_box: r.has_box,
      warehouse_id: r.warehouse_id,
      warehouse_name: r.warehouse_name,
      source: r.source,
      notes: r.notes,
      created_at: r.created_at,
      // 📦 الصنف (docs/device-qty-plan.md م7) — الموبايل بيجمّع عليه من غير ما يعيد التوحيد.
      //    ⚠️ ميجريشن السحابة 2026-09-30-device-sku.sql لازم تتنفذ قبل الريليز.
      ram: r.ram || null,
      // 🏷️ كود الملصق + كود الصنف (sku_code من deviceSkuForSync) — بحث المخزن في الموبايل.
      //    ⚠️ ميجريشن السحابة 2026-11-17-inventory-codes.sql لازم تتنفذ قبل الريليز
      //    (من غيرها حارس الـdrift في upsertBatch بيشيل العمودين ويكمّل).
      short_code: r.short_code || null,
      // 📍 مكان الجهاز في المحل (M196) — الموبايل بيعرضه. ⚠️ ميجريشن السحابة
      //    2026-11-29-item-location.sql لازم تتنفذ قبل الريليز (من غيرها حارس الـdrift بيشيله ويكمّل).
      location: normLocation(r.location),
      ...deviceSkuForSync(db, r),
      ...(sendMachine ? {
        machine_category: r.machine_category, thread_count: r.thread_count, power_type: r.power_type,
        needle_type: r.needle_type, motor_condition: r.motor_condition,
      } : {}),
    }));

    count = await upsertToSupabase('sync_devices', mapped, 'shop_id,local_id', T(db, 'devices'));
    updateSyncState(db, 'devices', count, null, cursor);
    log(`Synced ${count} devices`);
  } catch (err) {
    updateSyncState(db, 'devices', 0, err.message);
    recordError('syncDevices', err);
  }
  return count;
}

async function syncClients(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'clients');
  let count = 0;
  try {
    // Incremental sync: only fetch clients whose own row changed
    // OR whose related transactions changed since last sync. The balance gets
    // recomputed for each affected client, so the result is identical to a
    // full sync but on a much smaller subset of rows.
    // 🔴 P1 (F6): computed_balance = clientBalanceSQL من db.js **نفسها** (كانت نسخة
    //    مكتوبة هنا ناقصها extra_fees (فوايد التقسيط) وcancel_pending). البنود
    //    التفصيلية تحت للعرض بس وبنفس فلاتر الدالة.
    const { clientBalanceSQL, unreturnedShareSQL } = require('./db');
    const touchedClients = hasTable(db, 'sync_touch')
      ? `OR c.id IN (SELECT client_id FROM sync_touch WHERE client_id IS NOT NULL AND touched_at > @lastSync)
         OR ${retryIdsSQL('clients', 'c.id')}`
      : '';
    const rows = db.prepare(`
      SELECT c.id, c.name, c.phone, c.address, COALESCE(c.opening_balance, 0) as opening_balance, c.notes, c.created_at, c.client_type, c.branch_id,
        COALESCE(c.loyalty_points, 0) as loyalty_points,
        ${clientBalanceSQL('c')} AS computed_balance,
        COALESCE((SELECT SUM(s.sell_price - s.discount + COALESCE(s.extra_fees, 0) - s.paid_now) FROM sales s WHERE s.client_id = c.id AND s.status = 'completed'), 0) as device_debt,
        COALESCE((SELECT SUM((am.total_price - am.paid_amount) * ${unreturnedShareSQL('am')}) FROM accessory_movements am
          WHERE am.client_id = c.id AND am.type = 'sale' AND (am.total_price - am.paid_amount) > 0
            AND (am.status IS NULL OR am.status != 'returned')), 0) as acc_debt,
        COALESCE((SELECT SUM(CASE
            WHEN rps.status = 'returned' THEN 0
            WHEN (rps.total_price - rps.paid_amount) > 0 THEN (rps.total_price - rps.paid_amount) * ${unreturnedShareSQL('rps')}
            ELSE 0 END) FROM repair_parts_pos_sales rps WHERE rps.client_id = c.id), 0) as parts_debt,
        COALESCE((SELECT SUM(mt.transfer_amount + mt.commission) FROM money_transfers mt WHERE mt.client_id = c.id), 0) as transfer_debt,
        COALESCE((SELECT SUM(${ra.ticketNetSQL('rt')} - ${ra.ticketDirectPaidSQL('rt')}) FROM repair_tickets rt
          WHERE rt.client_id = c.id AND rt.status NOT IN ('cancelled','refunded') AND COALESCE(rt.cancel_pending, 0) = 0
            AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')), 0) as repair_debt,
        (SELECT COUNT(*) FROM repair_tickets rt2 WHERE rt2.client_id = c.id AND COALESCE(rt2.cancel_pending, 0) = 1) as cancel_pending_tickets,
        COALESCE((SELECT SUM(st.amount) FROM safe_transactions st WHERE st.reference_type = 'client_payment' AND st.reference_id = c.id AND st.deleted_at IS NULL), 0) as safe_payments,
        COALESCE((SELECT SUM(cl.amount) FROM cash_ledger cl WHERE cl.kind = 'in' AND cl.ref = 'client_payment_' || c.id), 0) as cash_payments,
        COALESCE((SELECT SUM(st2.amount) FROM safe_transactions st2 WHERE st2.reference_type = 'client_payout' AND st2.reference_id = c.id AND st2.deleted_at IS NULL), 0) as payouts,
        COALESCE((SELECT SUM(ca.amount) FROM client_adjustments ca WHERE ca.client_id = c.id AND ca.deleted_at IS NULL), 0) as adjustments
      FROM clients c
      WHERE COALESCE(c.is_active, 1) = 1 AND ${ownRowsWhere(db, 'c')} AND (
            COALESCE(c.updated_at, c.created_at, '1970-01-01') > @lastSync
         OR EXISTS (SELECT 1 FROM sales s WHERE s.client_id = c.id AND (s.created_at > @lastSync OR s.returned_at > @lastSync))
         OR EXISTS (SELECT 1 FROM accessory_movements am WHERE am.client_id = c.id AND (am.created_at > @lastSync OR am.returned_at > @lastSync))
         OR EXISTS (SELECT 1 FROM repair_parts_pos_sales rps WHERE rps.client_id = c.id AND (rps.created_at > @lastSync OR rps.returned_at > @lastSync))
         OR EXISTS (SELECT 1 FROM money_transfers mt WHERE mt.client_id = c.id AND (mt.created_at > @lastSync OR COALESCE(mt.voided_at, '1970-01-01') > @lastSync))
         OR EXISTS (SELECT 1 FROM repair_tickets rt WHERE rt.client_id = c.id AND COALESCE(rt.updated_at, rt.created_at, '1970-01-01') > @lastSync)
         OR EXISTS (SELECT 1 FROM repair_payments rp JOIN repair_tickets rt2 ON rt2.id = rp.ticket_id WHERE rt2.client_id = c.id AND rp.created_at > @lastSync)
         OR EXISTS (SELECT 1 FROM safe_transactions st WHERE st.reference_type IN ('client_payment','client_payout') AND st.reference_id = c.id
                      AND (st.created_at > @lastSync OR COALESCE(st.deleted_at, '1970-01-01') > @lastSync))
         OR EXISTS (SELECT 1 FROM cash_ledger cl WHERE cl.kind = 'in' AND cl.ref = 'client_payment_' || c.id AND cl.created_at > @lastSync)
         OR EXISTS (SELECT 1 FROM client_adjustments ca WHERE ca.client_id = c.id
                      AND (ca.created_at > @lastSync OR COALESCE(ca.deleted_at, '1970-01-01') > @lastSync))
         OR EXISTS (SELECT 1 FROM loyalty_transactions lt WHERE lt.client_id = c.id AND lt.created_at > @lastSync)
         ${touchedClients}
      )
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => {
      const computedBalance = roundMoney(r.computed_balance);
      const totalPurchases = r.device_debt + r.acc_debt + r.parts_debt + r.repair_debt + r.transfer_debt;
      const totalPayments = r.safe_payments + r.cash_payments;
      return {
        shop_id: shopId,
        branch_id: r.branch_id || 0,
        local_id: r.id,
        name: r.name,
        phone: r.phone,
        address: r.address,
        opening_balance: r.opening_balance,
        notes: r.notes,
        created_at: r.created_at,
        client_type: r.client_type,
        device_debt: r.device_debt,
        accessory_debt: r.acc_debt,
        parts_debt: r.parts_debt,
        repair_debt: r.repair_debt,
        safe_payments: r.safe_payments,
        cash_payments: r.cash_payments,
        // P1 (F6): بنود الكشف الناقصة على الموبايل (عمود جديد لكل واحد)
        transfer_debt: r.transfer_debt,
        payouts: r.payouts,
        adjustments: r.adjustments,
        cancel_pending_tickets: r.cancel_pending_tickets || 0,
        computed_balance: computedBalance,
        total_purchases: totalPurchases,
        total_payments: totalPayments,
        loyalty_points: r.loyalty_points,
      };
    });

    count = await upsertToSupabase('sync_clients', mapped, 'shop_id,local_id', T(db, 'clients'));
    updateSyncState(db, 'clients', count, null, cursor);
    log(`Synced ${count} clients`);
  } catch (err) {
    updateSyncState(db, 'clients', 0, err.message);
    recordError('syncClients', err);
  }
  return count;
}

async function syncSuppliers(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'suppliers');
  let count = 0;
  try {
    // 🔴 P1 (F7): computed_balance = stats.supplierBalanceSQL (نفس صفحة الموردين) +
    //    opening_balance. `balance` المخزّن بيفضل يترفع للتوافق مع موبايل 4.1.
    //    الأرشفة بتترفع (is_active/deleted_at) والموبايل بيفلتر بـ supplierLiveWhere.
    const touched = hasTable(db, 'sync_touch')
      ? `OR s.id IN (SELECT supplier_id FROM sync_touch WHERE supplier_id IS NOT NULL AND touched_at > @lastSync)
         OR ${retryIdsSQL('suppliers', 's.id')}`
      : '';
    const rows = db.prepare(`
      SELECT s.id, s.name, s.phone, s.address, s.balance, s.notes, s.created_at,
        s.is_active, s.deleted_at, s.branch_id, COALESCE(s.opening_balance, 0) AS opening_balance,
        ${stats.supplierBalanceSQL('s')} AS computed_balance,
        COALESCE((SELECT SUM(st.amount) FROM supplier_transactions st WHERE st.supplier_id = s.id AND st.type = 'purchase'), 0) as total_purchases,
        COALESCE((SELECT SUM(st.amount) FROM supplier_transactions st WHERE st.supplier_id = s.id AND st.type = 'payment'), 0) as total_payments
      FROM suppliers s
      WHERE ${ownRowsWhere(db, 's')} AND (
            COALESCE(s.updated_at, s.created_at, '1970-01-01') > @lastSync
         OR EXISTS (SELECT 1 FROM supplier_transactions st WHERE st.supplier_id = s.id AND st.created_at > @lastSync)
         OR COALESCE(s.deleted_at, '1970-01-01') > @lastSync
         ${touched}
      )
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      name: r.name,
      phone: r.phone,
      address: r.address,
      balance: r.balance,
      opening_balance: r.opening_balance,
      computed_balance: roundMoney(r.computed_balance),
      notes: r.notes,
      created_at: r.created_at,
      is_active: r.is_active == null ? 1 : r.is_active,
      deleted_at: r.deleted_at,
      total_purchases: r.total_purchases,
      total_payments: r.total_payments,
    }));

    count = await upsertToSupabase('sync_suppliers', mapped, 'shop_id,local_id', T(db, 'suppliers'));
    updateSyncState(db, 'suppliers', count, null, cursor);
    log(`Synced ${count} suppliers`);
  } catch (err) {
    updateSyncState(db, 'suppliers', 0, err.message);
    recordError('syncSuppliers', err);
  }
  return count;
}

async function syncClientAdjustments(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'client_adjustments');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, client_id, amount, description, created_by, created_at, deleted_at, branch_id
      FROM client_adjustments
      WHERE ${ownRowsWhere(db, '')} AND (COALESCE(created_at, '1970-01-01') > @lastSync
         OR COALESCE(deleted_at, '1970-01-01') > @lastSync OR ${extraIdsSQL(db, 'client_adjustments', 'client_adjustments', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      client_id: r.client_id,
      amount: r.amount,
      description: r.description,
      created_by: r.created_by,
      created_at: r.created_at,
      deleted_at: r.deleted_at,
    }));

    count = await upsertToSupabase('sync_client_adjustments', mapped, 'shop_id,local_id', T(db, 'client_adjustments'));
    updateSyncState(db, 'client_adjustments', count, null, cursor);
    log(`Synced ${count} client_adjustments`);
  } catch (err) {
    updateSyncState(db, 'client_adjustments', 0, err.message);
    recordError('syncClientAdjustments', err);
  }
  return count;
}

// 🏁 نتيجة الصيانة للسحابة (الموبايل — SPEC-mobile-update-D-E §3.1):
//   repair_result: القيمة المتخزّنة لو واحدة من التلاتة المعروفين، وإلا null
//     (NULL = «تلقائي» والموبايل بيشتق من الحالة).
//   repair_result_reason: السبب المتنضّف بس مع نتيجة بتاخد سبب (لم يتم/رفض)،
//     وإلا null — سبب قديم متساب على «تم التصليح» أو «تلقائي» مابيطلعش.
// ⚠️ السبب داخلي: صفحة المتابعة العامة (البروكسي /track/:token) بتختار أعمدتها
//    بالاسم ومابتقراش العمودين دول.
function repairResultCloud(r) {
  const W = ElosRepairWarranty;
  const result = Object.prototype.hasOwnProperty.call(W.REPAIR_RESULT_LABEL, r.repair_result) ? r.repair_result : null;
  const reason = result && W.resultTakesReason(result) ? (W.cleanResultReason(r.repair_result_reason) || null) : null;
  return { repair_result: result, repair_result_reason: reason };
}

async function syncRepairTickets(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'repair_tickets');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT rt.id, rt.ticket_no, rt.customer_name, rt.customer_phone,
        rt.device_category, rt.device_brand, rt.device_model, rt.imei_or_serial,
        rt.issue_description, rt.status, rt.warranty_days,
        rt.assigned_tech_name, rt.created_at, rt.updated_at, rt.branch_id,
        -- 🛡️ ضمان الصيانة (ميجريشن السحابة 2026-09-30-repair-warranty.sql)
        rt.delivered_at,
        CASE WHEN rt.delivered_at IS NOT NULL AND COALESCE(rt.warranty_days, 0) > 0
             THEN date(rt.delivered_at, '+' || rt.warranty_days || ' days') END AS warranty_until,
        (SELECT p.ticket_no FROM repair_tickets p WHERE p.id = rt.warranty_parent_id) AS warranty_parent_no,
        -- ⏸️ إيقاف الإصلاح لموافقة العميل (ميجريشن السحابة 2026-10-04-repair-hold.sql)
        rt.hold_reason, rt.hold_extra,
        -- 🏁 نتيجة الصيانة + سببها (ميجريشن السحابة 2026-11-17-repair-result.sql)
        rt.repair_result, rt.repair_result_reason,
        rt.public_token,
        COALESCE(rt.total_cost, rt.package_price, 0) as package_price,
        -- ملحوظة على مجموعة الحالات المستخدمة تحت (reserved/consumed/deducted):
        -- دي بالظبط نفس المجموعة اللي بتتحسب على العميل في الفاتورة (renderer/repairs.js).
        -- الصيغة القديمة كانت status != 'damaged'، وده كان بيضم كمان released/returned/
        -- lost/cancelled — قطع رجعت للمخزن أو اتلغت ومش متحسبة على العميل أصلاً. النتيجة
        -- كانت parts_cost منفوخة و labor_cost منقوصة لدرجة إنها تطلع بالسالب
        -- (اتقاس على البيانات الحقيقية: 139 تذكرة من 1107 بأجرة سالبة، أسوأها -6300 ج.م).
        -- parts_cost = actual cost of the parts (unit_cost), used for profit calc.
        -- Previously used COALESCE(unit_price, unit_cost) which inflated cost to sell-price
        -- and wiped out the parts margin in the mobile daily view.
        COALESCE((SELECT SUM(rtp.qty * rtp.unit_cost) FROM repair_ticket_parts rtp WHERE rtp.ticket_id = rt.id AND rtp.status IN ('reserved','consumed','deducted')), 0) as parts_cost,
        -- labor_cost = portion of package_price attributed to labor (package - parts revenue),
        -- so it keeps using unit_price (the parts sell value).
        COALESCE(rt.total_cost, rt.package_price, 0) -
          COALESCE((SELECT SUM(rtp.qty * COALESCE(rtp.unit_price, rtp.unit_cost)) FROM repair_ticket_parts rtp WHERE rtp.ticket_id = rt.id AND rtp.status IN ('reserved','consumed','deducted')), 0) as labor_cost,
        COALESCE((SELECT SUM(rp.amount) FROM repair_payments rp WHERE rp.ticket_id = rt.id AND rp.kind != 'refund'), 0) as total_paid,
        COALESCE((SELECT SUM(rp.amount) FROM repair_payments rp WHERE rp.ticket_id = rt.id AND rp.kind = 'refund'), 0) as total_refunded,
        COALESCE((SELECT SUM(rtp.qty * rtp.unit_cost) FROM repair_ticket_parts rtp WHERE rtp.ticket_id = rt.id AND rtp.status = 'damaged'), 0) as damaged_parts_loss,
        -- 💳 P1 (F8/F12): المتبقي بنفس db/repair-allocations.js اللي قائمة الصيانة والدفع بيستخدموه
        rt.client_id, rt.discount_type, rt.discount_value, rt.cancel_pending, rt.ledger_defer,
        ${ra.ticketNetSQL('rt')} AS net_after_discount,
        ${ra.ticketDirectPaidSQL('rt')} AS direct_paid,
        ${hasTable(db, 'client_payment_allocations') ? ra.ticketAllocatedSQL('rt') : '0'} AS allocated_paid
      FROM repair_tickets rt
      WHERE ${ownRowsWhere(db, 'rt')} AND (rt.created_at > @lastSync OR rt.updated_at > @lastSync
        -- دفعة/توزيع جديد بيغيّر المتبقي من غير ما updated_at بتاع التذكرة يتحرّك
        OR rt.id IN (SELECT ticket_id FROM repair_payments WHERE created_at > @lastSync)
        ${hasTable(db, 'client_payment_allocations') ? 'OR rt.id IN (SELECT ticket_id FROM client_payment_allocations WHERE created_at > @lastSync)' : ''}
        ${hasTable(db, 'sync_touch') ? 'OR rt.id IN (SELECT ticket_id FROM sync_touch WHERE ticket_id IS NOT NULL AND touched_at > @lastSync)' : ''}
        OR ${extraIdsSQL(db, 'repair_tickets', 'repair_tickets', 'rt.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    // Get parts details for each ticket
    // نفس مجموعة الحالات المستخدمة في parts_cost/labor_cost فوق — من غير الفلتر ده
    // كانت القائمة على الموبايل بتعرض القطع التالفة والمرتجعة والملغية كأنها
    // على التذكرة، ومجموع سطورها مايطابقش أي رقم في كارت المبالغ.
    const partsStmt = db.prepare(`
      SELECT rtp.qty, rtp.unit_cost, COALESCE(rtp.unit_price, rtp.unit_cost) as unit_price, rp.name as part_name
      FROM repair_ticket_parts rtp
      LEFT JOIN repair_parts rp ON rtp.part_id = rp.id
      WHERE rtp.ticket_id = ? AND rtp.status IN ('reserved','consumed','deducted')
    `);

    // 🔗 صفحة متابعة الصيانة (elos-system.com/track): الـproxy بيقرا الصف ده
    //    بالتوكن ويعرض للعميل الحالة + اسم/تليفون المحل. الأعلام من الإعدادات
    //    (قيمها strings 'true'/'false' في جدول settings). التكلفة مقفولة افتراضيًا.
    const _flag = (k) => { try { const v = _ctx.readSetting(k, db); return v === 'true' || v === '1' || v === true; } catch (_) { return false; } };
    const trackEnabled = _flag('repairTrackEnabled');
    const trackShowCost = trackEnabled && _flag('repairTrackShowCost');
    const shopName = (() => { try { return String(_ctx.readSetting('companyName', db) || '').trim() || null; } catch (_) { return null; } })();
    const shopPhone = (() => { try { return String(_ctx.readSetting('companyPhone', db) || '').trim() || null; } catch (_) { return null; } })();

    const mapped = rows.map(r => {
      const parts = partsStmt.all(r.id);
      const partsJson = parts.length > 0 ? JSON.stringify(parts.map(p => ({
        name: p.part_name,
        qty: p.qty,
        cost: p.unit_cost,
        total: p.qty * p.unit_price,
      }))) : null;

      return {
        shop_id: shopId,
        branch_id: r.branch_id || 0,
        local_id: r.id,
        ticket_no: r.ticket_no,
        customer_name: r.customer_name,
        customer_phone: r.customer_phone,
        device_category: r.device_category,
        device_brand: r.device_brand,
        device_model: r.device_model,
        imei_or_serial: r.imei_or_serial,
        issue_description: r.issue_description,
        status: r.status,
        package_price: r.package_price,
        labor_cost: r.labor_cost || 0,
        parts_cost: r.parts_cost || 0,
        parts_detail: partsJson,
        warranty_days: r.warranty_days,
        delivered_at: r.delivered_at || null,
        warranty_until: r.warranty_until || null,
        warranty_parent_no: r.warranty_parent_no || null,
        hold_reason: r.hold_reason || null,
        hold_extra: r.hold_reason ? (Number(r.hold_extra) || 0) : null,
        ...repairResultCloud(r),
        assigned_tech_name: r.assigned_tech_name,
        total_paid: r.total_paid,
        total_refunded: r.total_refunded || 0,
        damaged_parts_loss: r.damaged_parts_loss || 0,
        client_id: r.client_id || null,
        discount_type: r.discount_type || null,
        discount_value: r.discount_value == null ? null : Number(r.discount_value),
        cancel_pending: Number(r.cancel_pending) === 1,
        ledger_defer: Number(r.ledger_defer) === 1,
        net_after_discount: roundMoney(r.net_after_discount),
        allocated_paid: roundMoney(r.allocated_paid),
        remaining: roundMoney(Number(r.net_after_discount) - Number(r.direct_paid) - Number(r.allocated_paid)),
        created_at: r.created_at,
        updated_at: r.updated_at,
        // 🔗 متابعة الصيانة — ميجريشن السحابة 2026-09-16-repair-track.sql
        public_token: r.public_token || null,
        track_enabled: trackEnabled,
        track_show_cost: trackShowCost,
        shop_name: shopName,
        shop_phone: shopPhone,
      };
    });

    count = await upsertToSupabase('sync_repair_tickets', mapped, 'shop_id,local_id', T(db, 'repair_tickets'));
    updateSyncState(db, 'repair_tickets', count, null, cursor);
    log(`Synced ${count} repair tickets`);
  } catch (err) {
    updateSyncState(db, 'repair_tickets', 0, err.message);
    recordError('syncRepairTickets', err);
  }
  return count;
}

async function syncEmployees(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'employees');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, name, phone, email, national_id, job_title, department,
        salary, salary_type, hourly_rate, hire_date, status,
        address, vacation_balance, allowances, notes, created_at, branch_id, pay_cycle
      FROM employees
      WHERE ${ownRowsWhere(db, '')} AND (COALESCE(updated_at, created_at, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'employees', 'employees', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      name: r.name,
      phone: r.phone,
      email: r.email,
      national_id: r.national_id,
      job_title: r.job_title,
      department: r.department,
      salary: r.salary,
      salary_type: r.salary_type,
      // 📅 دورة الراتب (Migration 188): للموظف الأسبوعي salary و allowances = مبلغ أسبوع واحد،
      //    فالموبايل لازم يعرف الدورة عشان مايعرضش راتب الأسبوع كأنه شهري.
      //    دايماً 'weekly' أو 'monthly' — العمود على السحابة NOT NULL، وأي قيمة غريبة = شهري.
      //    مفيش ميجريشن إعادة رفع: الميزة لسه ماطلعتش (آخر ريليز 4.1.1 مافيهوش Migration 188)،
      //    فمفيش عميل عنده موظف أسبوعي قبل النسخة دي، وأي موظف بيتعمل أو يتعدّل بعدها
      //    created_at/updated_at بتاعه بيعدّي آخر مزامنة (trigger Migration 82) فبيترفع بدورته.
      //    السحابة: docs/cloud-migrations/2026-11-17-employee-pay-cycle.sql
      pay_cycle: r.pay_cycle === 'weekly' ? 'weekly' : 'monthly',
      hourly_rate: r.hourly_rate,
      hire_date: r.hire_date,
      status: r.status,
      address: r.address,
      vacation_balance: r.vacation_balance,
      allowances: r.allowances,
      notes: r.notes,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_employees', mapped, 'shop_id,local_id', T(db, 'employees'));
    updateSyncState(db, 'employees', count, null, cursor);
    log(`Synced ${count} employees`);
  } catch (err) {
    updateSyncState(db, 'employees', 0, err.message);
    recordError('syncEmployees', err);
  }
  return count;
}

async function syncAttendance(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'employee_attendance');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT ea.id, ea.employee_id, e.name as employee_name,
        ea.date, ea.check_in, ea.check_out, ea.status, ea.notes, ea.created_at, ea.branch_id
      FROM employee_attendance ea
      LEFT JOIN employees e ON ea.employee_id = e.id
      WHERE ${ownRowsWhere(db, 'ea')} AND (ea.created_at > @lastSync
        OR ${extraIdsSQL(db, 'employee_attendance', 'employee_attendance', 'ea.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      // ⚠️ العمود المطلوب في الجدول البعيد اسمه employee_local_id وهو
      //    NOT NULL — كنا بنبعت employee_id بس، فكل صف حضور كان بيترفض
      //    بـ«null value in column employee_local_id violates not-null».
      //    النتيجة: الحضور عمره ما اتزامن ولا مرة. بنبعت الاتنين
      //    (employee_id موجود برضه في الجدول البعيد كـinteger nullable).
      employee_local_id: r.employee_id,
      employee_id: r.employee_id,
      employee_name: r.employee_name,
      date: r.date,
      check_in: r.check_in,
      check_out: r.check_out,
      status: r.status,
      notes: r.notes,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_employee_attendance', mapped, 'shop_id,local_id', T(db, 'employee_attendance'));
    updateSyncState(db, 'employee_attendance', count, null, cursor);
    log(`Synced ${count} attendance records`);
  } catch (err) {
    updateSyncState(db, 'employee_attendance', 0, err.message);
    recordError('syncAttendance', err);
  }
  return count;
}

async function syncCashLedger(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'cash_ledger');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, kind, amount, ref, note, created_at, username, branch_id
      FROM cash_ledger
      WHERE ${ownRowsWhere(db, '')} AND (created_at > @lastSync
        OR ${extraIdsSQL(db, 'cash_ledger', 'cash_ledger', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      kind: r.kind,
      amount: r.amount,
      ref: r.ref,
      note: r.note,
      username: r.username,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_cash_ledger', mapped, 'shop_id,local_id', T(db, 'cash_ledger'));
    updateSyncState(db, 'cash_ledger', count, null, cursor);
    log(`Synced ${count} cash ledger entries`);
  } catch (err) {
    updateSyncState(db, 'cash_ledger', 0, err.message);
    recordError('syncCashLedger', err);
  }
  return count;
}

async function syncPaymentWallets(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'payment_wallets');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, name, type, provider, account_number, is_active, is_default, notes, created_at, branch_id
      FROM payment_wallets
      WHERE ${ownRowsWhere(db, '')} AND (COALESCE(updated_at, created_at, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'payment_wallets', 'payment_wallets', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      name: r.name,
      type: r.type,
      provider: r.provider,
      account_number: r.account_number,
      is_active: r.is_active === 1,
      is_default: r.is_default === 1,
      notes: r.notes,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_payment_wallets', mapped, 'shop_id,local_id', T(db, 'payment_wallets'));
    updateSyncState(db, 'payment_wallets', count, null, cursor);
    log(`Synced ${count} payment wallets`);
  } catch (err) {
    updateSyncState(db, 'payment_wallets', 0, err.message);
    recordError('syncPaymentWallets', err);
  }
  return count;
}

async function syncSafeTransactions(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'safe_transactions');
  let count = 0;
  try {
    // 🩹 الحذف الناعم كان مش بيوصل للسحابة أبدًا: الصف بيتزامن يوم إنشائه،
    // ولما يتحذف (deleted_at بيتكتب) شرط created_at > lastSync مش بيلقطه —
    // فالموبايل كان بيفضل يحسب حركات محذوفة للأبد. بنلقط التحديث بـ deleted_at.
    const rows = db.prepare(`
      SELECT id, type, sub_type, amount, category, description, payment_method,
        reference_type, reference_id, created_by, created_at,
        wallet_id, wallet_type, target_wallet_id, branch_id, deleted_at
      FROM safe_transactions
      WHERE ${ownRowsWhere(db, '')} AND (created_at > @lastSync OR (deleted_at IS NOT NULL AND deleted_at > @lastSync)
        OR COALESCE(edited_at, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'safe_transactions', 'safe_transactions', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      type: r.type,
      sub_type: r.sub_type,
      amount: r.amount,
      category: r.category,
      description: r.description,
      payment_method: r.payment_method,
      reference_type: r.reference_type,
      reference_id: r.reference_id,
      created_by: r.created_by,
      created_at: r.created_at,
      wallet_id: r.wallet_id,
      wallet_type: r.wallet_type,
      target_wallet_id: r.target_wallet_id,
      deleted_at: r.deleted_at,
    }));

    count = await upsertToSupabase('sync_safe_transactions', mapped, 'shop_id,local_id', T(db, 'safe_transactions'));
    updateSyncState(db, 'safe_transactions', count, null, cursor);
    log(`Synced ${count} safe transactions`);
  } catch (err) {
    updateSyncState(db, 'safe_transactions', 0, err.message);
    recordError('syncSafeTransactions', err);
  }
  return count;
}

async function syncAccessories(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'accessories');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT a.id, a.name, a.category, a.brand, a.model, a.barcode, a.sku, a.short_code, a.location,
        a.condition, a.purchase_price, a.sale_price, a.sell_price, a.wholesale_price,
        a.quantity, a.min_stock, a.warehouse_id, w.name as warehouse_name, a.created_at, a.branch_id
      FROM accessories a
      LEFT JOIN warehouses w ON a.warehouse_id = w.id
      WHERE ${ownRowsWhere(db, 'a')}
        AND (COALESCE(a.updated_at, a.created_at, '1970-01-01') > @lastSync OR ${extraIdsSQL(db, 'accessories', 'accessories', 'a.id')})
        AND COALESCE(a.is_active, 1) = 1  -- المحذوف بيتشال من السحابة بشاهد (pending_supabase_deletes) ومايترفعش تاني
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      name: r.name,
      category: r.category,
      brand: r.brand,
      model: r.model,
      barcode: r.barcode,
      sku: r.sku,
      // 🏷️ كود الملصق — بحث المخزن في الموبايل (ميجريشن السحابة 2026-11-17-inventory-codes.sql)
      short_code: r.short_code || null,
      // 📍 مكان الصنف (M196) — ميجريشن السحابة 2026-11-29-item-location.sql
      location: normLocation(r.location),
      condition: r.condition,
      purchase_price: r.purchase_price,
      sale_price: r.sale_price,
      sell_price: r.sell_price,
      wholesale_price: r.wholesale_price,
      quantity: r.quantity,
      min_stock: r.min_stock,
      warehouse_id: r.warehouse_id,
      warehouse_name: r.warehouse_name,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_accessories', mapped, 'shop_id,local_id', T(db, 'accessories'));
    updateSyncState(db, 'accessories', count, null, cursor);
    log(`Synced ${count} accessories`);
  } catch (err) {
    updateSyncState(db, 'accessories', 0, err.message);
    recordError('syncAccessories', err);
  }
  return count;
}

async function syncRepairParts(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'repair_parts_inv');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, name, category, brand, sku, unit_cost, sell_price, qty, min_qty, warehouse_id, barcode, notes, created_at, branch_id, location
      FROM repair_parts
      WHERE ${ownRowsWhere(db, '')} AND (COALESCE(updated_at, created_at, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'repair_parts_inv', 'repair_parts', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      name: r.name,
      category: r.category,
      brand: r.brand || null, // 🏷️ اتضافت على السحابة 2026-11-01 (2026-11-01-repair-parts-brand.sql)
      sku: r.sku,
      unit_cost: r.unit_cost,
      sell_price: r.sell_price || 0,
      qty: r.qty,
      min_qty: r.min_qty,
      warehouse_id: r.warehouse_id,
      barcode: r.barcode,
      notes: r.notes,
      // 📍 مكان القطعة (M196) — ميجريشن السحابة 2026-11-29-item-location.sql
      location: normLocation(r.location),
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_repair_parts', mapped, 'shop_id,local_id', T(db, 'repair_parts_inv'));
    updateSyncState(db, 'repair_parts_inv', count, null, cursor);
    log(`Synced ${count} repair parts`);
  } catch (err) {
    updateSyncState(db, 'repair_parts_inv', 0, err.message);
    recordError('syncRepairParts', err);
  }
  return count;
}

async function syncAccessorySales(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'accessory_sales');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT am.id, a.name as accessory_name, a.category, am.quantity, am.unit_price,
        am.total_price, am.discount, am.extra_fees, am.paid_amount, am.payment_method,
        am.client_name, am.client_phone, am.invoice_number,
        COALESCE(am.status, 'completed') as status, am.created_at, am.branch_id,
        am.client_id, am.seller_employee_id, am.seller_employee_name, am.returned_quantity, am.returned_at,
        am.refund_amount, am.return_fee, am.vat_amount, am.cost_at_sale
      FROM accessory_movements am
      LEFT JOIN accessories a ON am.accessory_id = a.id
      WHERE am.type = 'sale' AND ${ownRowsWhere(db, 'am')}
        AND (am.created_at > @lastSync OR am.returned_at > @lastSync
             OR ${extraIdsSQL(db, 'accessory_sales', 'accessory_movements', 'am.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      accessory_name: r.accessory_name,
      category: r.category,
      quantity: r.quantity,
      unit_price: r.unit_price,
      total_price: r.total_price,
      discount: r.discount || 0,
      extra_fees: r.extra_fees || 0,
      paid_amount: r.paid_amount,
      payment_method: r.payment_method,
      client_name: r.client_name,
      client_phone: r.client_phone,
      invoice_number: r.invoice_number,
      status: r.status,
      created_at: r.created_at,
      // P1 (F6/F12/المرتجع الجزئي). ⚠️ total_price **صافي بعد الخصم** — ماتطرحش discount تاني (S3)
      client_id: r.client_id || null,
      seller_employee_id: r.seller_employee_id || null,
      seller_employee_name: r.seller_employee_name || null,
      returned_quantity: r.returned_quantity || 0,
      returned_at: r.returned_at || null,
      refund_amount: r.refund_amount || 0,
      return_fee: r.return_fee || 0,
      vat_amount: r.vat_amount || 0,
      cost_at_sale: r.cost_at_sale,
      line_gross: roundMoney((Number(r.unit_price) || 0) * Math.abs(Number(r.quantity) || 0)),
    }));

    count = await upsertToSupabase('sync_accessory_sales', mapped, 'shop_id,local_id', T(db, 'accessory_sales'));
    updateSyncState(db, 'accessory_sales', count, null, cursor);
    log(`Synced ${count} accessory sales`);
  } catch (err) {
    updateSyncState(db, 'accessory_sales', 0, err.message);
    recordError('syncAccessorySales', err);
  }
  return count;
}

async function syncPartsSales(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'parts_sales');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT rps.id, rp.name as part_name, rps.quantity, rps.unit_price,
        rps.total_price, rps.cost_price, rps.profit, rps.discount, rps.extra_fees,
        rps.paid_amount, rps.payment_method,
        rps.client_name, rps.client_phone, rps.invoice_number,
        COALESCE(rps.status, 'completed') as status, rps.created_at, rps.branch_id,
        rps.client_id, rps.seller_employee_id, rps.seller_employee_name, rps.returned_quantity, rps.returned_at,
        rps.refund_amount, rps.return_fee, rps.vat_amount
      FROM repair_parts_pos_sales rps
      LEFT JOIN repair_parts rp ON rps.part_id = rp.id
      WHERE ${ownRowsWhere(db, 'rps')}
        AND (rps.created_at > @lastSync OR rps.returned_at > @lastSync
             OR ${extraIdsSQL(db, 'parts_sales', 'repair_parts_pos_sales', 'rps.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      part_name: r.part_name,
      quantity: r.quantity,
      unit_price: r.unit_price,
      total_price: r.total_price,
      cost_price: r.cost_price,
      profit: r.profit,
      discount: r.discount || 0,
      extra_fees: r.extra_fees || 0,
      paid_amount: r.paid_amount,
      payment_method: r.payment_method,
      client_name: r.client_name,
      client_phone: r.client_phone,
      invoice_number: r.invoice_number,
      status: r.status,
      created_at: r.created_at,
      // P1 (F6/F12/المرتجع الجزئي). ⚠️ total_price **صافي بعد الخصم** — ماتطرحش discount تاني (S3)
      client_id: r.client_id || null,
      seller_employee_id: r.seller_employee_id || null,
      seller_employee_name: r.seller_employee_name || null,
      returned_quantity: r.returned_quantity || 0,
      returned_at: r.returned_at || null,
      refund_amount: r.refund_amount || 0,
      return_fee: r.return_fee || 0,
      vat_amount: r.vat_amount || 0,
      cost_at_sale: r.cost_price,
      line_gross: roundMoney((Number(r.unit_price) || 0) * Math.abs(Number(r.quantity) || 0)),
    }));

    count = await upsertToSupabase('sync_parts_sales', mapped, 'shop_id,local_id', T(db, 'parts_sales'));
    updateSyncState(db, 'parts_sales', count, null, cursor);
    log(`Synced ${count} parts sales`);
  } catch (err) {
    updateSyncState(db, 'parts_sales', 0, err.message);
    recordError('syncPartsSales', err);
  }
  return count;
}

async function syncPurchaseInvoices(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'purchase_invoices');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT pi.id, pi.invoice_number, pi.supplier_id, s.name as supplier_name,
        pi.invoice_date, pi.total_amount, pi.paid_amount, pi.payment_method,
        pi.items_count, pi.notes, pi.status, pi.created_at, pi.branch_id,
        GROUP_CONCAT(
          COALESCE(a.name, rp.name, 'صنف') || ' × ' || pii.quantity,
          ' | '
        ) as items_summary,
        CASE
          WHEN EXISTS (SELECT 1 FROM purchase_invoice_items pii2 WHERE pii2.invoice_id = pi.id AND pii2.part_id IS NOT NULL) THEN 'parts'
          ELSE 'accessories'
        END as invoice_type
      FROM purchase_invoices pi
      LEFT JOIN suppliers s ON pi.supplier_id = s.id
      LEFT JOIN purchase_invoice_items pii ON pii.invoice_id = pi.id
      LEFT JOIN accessories a ON pii.accessory_id = a.id
      LEFT JOIN repair_parts rp ON pii.part_id = rp.id
      WHERE ${ownRowsWhere(db, 'pi')}
        AND (pi.created_at > @lastSync OR COALESCE(pi.updated_at, '1970-01-01') > @lastSync
             OR ${extraIdsSQL(db, 'purchase_invoices', 'purchase_invoices', 'pi.id')})
      GROUP BY pi.id
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      invoice_number: r.invoice_number,
      supplier_id: r.supplier_id,
      supplier_name: r.supplier_name,
      invoice_date: r.invoice_date,
      total_amount: r.total_amount,
      paid_amount: r.paid_amount,
      payment_method: r.payment_method,
      items_count: r.items_count,
      items_summary: r.items_summary,
      invoice_type: r.invoice_type,
      notes: r.notes,
      status: r.status,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_purchase_invoices', mapped, 'shop_id,local_id', T(db, 'purchase_invoices'));
    updateSyncState(db, 'purchase_invoices', count, null, cursor);
    log(`Synced ${count} purchase invoices`);
  } catch (err) {
    updateSyncState(db, 'purchase_invoices', 0, err.message);
    recordError('syncPurchaseInvoices', err);
  }
  return count;
}

async function syncPurchases(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'purchases');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT p.id, p.device_id, d.type as device_type, d.model as device_model,
        p.source_type, p.party_name, p.party_phone,
        p.supplier_id, s.name as supplier_name, p.total_cost, p.paid_now,
        p.payment_method, p.notes, p.created_at, p.branch_id
      FROM purchases p
      LEFT JOIN suppliers s ON p.supplier_id = s.id
      LEFT JOIN devices d ON p.device_id = d.id
      WHERE ${ownRowsWhere(db, 'p')} AND (p.created_at > @lastSync
        OR ${extraIdsSQL(db, 'purchases', 'purchases', 'p.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      device_id: r.device_id,
      device_type: r.device_type,
      device_model: r.device_model,
      source_type: r.source_type,
      party_name: r.party_name,
      party_phone: r.party_phone,
      supplier_id: r.supplier_id,
      supplier_name: r.supplier_name,
      total_cost: r.total_cost,
      paid_now: r.paid_now,
      payment_method: r.payment_method,
      notes: r.notes,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_purchases', mapped, 'shop_id,local_id', T(db, 'purchases'));
    updateSyncState(db, 'purchases', count, null, cursor);
    log(`Synced ${count} purchases`);
  } catch (err) {
    updateSyncState(db, 'purchases', 0, err.message);
    recordError('syncPurchases', err);
  }
  return count;
}

async function syncSupplierTransactions(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'supplier_transactions');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT st.id, st.supplier_id, s.name as supplier_name,
        st.type, st.amount, st.balance_before, st.balance_after,
        st.reference_type, st.reference_id, st.payment_method,
        st.notes, st.created_by, st.created_at, st.branch_id
      FROM supplier_transactions st
      LEFT JOIN suppliers s ON st.supplier_id = s.id
      WHERE ${ownRowsWhere(db, 'st')} AND (st.created_at > @lastSync
        OR ${extraIdsSQL(db, 'supplier_transactions', 'supplier_transactions', 'st.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      supplier_id: r.supplier_id,
      supplier_name: r.supplier_name,
      type: r.type,
      amount: r.amount,
      balance_before: r.balance_before,
      balance_after: r.balance_after,
      reference_type: r.reference_type,
      reference_id: r.reference_id,
      payment_method: r.payment_method,
      notes: r.notes,
      created_by: r.created_by,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_supplier_transactions', mapped, 'shop_id,local_id', T(db, 'supplier_transactions'));
    updateSyncState(db, 'supplier_transactions', count, null, cursor);
    log(`Synced ${count} supplier transactions`);
  } catch (err) {
    updateSyncState(db, 'supplier_transactions', 0, err.message);
    recordError('syncSupplierTransactions', err);
  }
  return count;
}

async function syncWarehouses(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'warehouses');
  let count = 0;
  try {
    // Pre-check: skip the whole expensive stats recompute if nothing relevant
    // changed since last sync (warehouses, devices, accessories, or repair_parts).
    // ملاحظة: في SQLite لا يجوز وضع LIMIT على SELECT داخل UNION ALL إلا الأخير؛
    // الـ LIMIT 1 الخارجي وحده يكفي ويطبَّق على ناتج الـ compound كله.
    const own = (a) => ownRowsWhere(db, a);
    const anyActivity = db.prepare(`
      SELECT 1 FROM warehouses WHERE ${own('')} AND COALESCE(updated_at, created_at, '1970-01-01') > @lastSync
      UNION ALL
      SELECT 1 FROM devices WHERE ${own('')} AND (created_at > @lastSync OR COALESCE(updated_at, '1970-01-01') > @lastSync)
      UNION ALL
      SELECT 1 FROM accessories WHERE ${own('')} AND COALESCE(updated_at, created_at, '1970-01-01') > @lastSync
      UNION ALL
      SELECT 1 FROM repair_parts WHERE ${own('')} AND COALESCE(updated_at, created_at, '1970-01-01') > @lastSync
      LIMIT 1
    `).get({ lastSync });

    if (!anyActivity) {
      // Still advance the timestamp so we don't keep rechecking the same window
      updateSyncState(db, 'warehouses', 0, null, cursor);
      return 0;
    }

    // 🔴 P1 (S4 + «قيمة المخزون» = شاشة المخازن — قرار أسامة): القيمة من راوت
    //    `warehouses` نفسه (db.js) لكل فرع مملوك، مش نسخة SQL هنا. والمخازن
    //    المقفولة (الراوت بيخبّيها) بتترفع بقيمة صفر عشان تختفي من الموبايل.
    const rows = [];
    for (const b of uploadBranches(db)) {
      const res = await getRoute(db, `warehouses?branch_scope=${b}`);
      const list = Array.isArray(res) ? res : ((res && res.warehouses) || []);
      for (const w of list) {
        rows.push({ ...w, total_items: Number(w.total_quantity) || 0, total_value: Number(w.total_value) || 0 });
      }
    }
    const seen = new Set(rows.map(r => r.id));
    for (const w of db.prepare(`SELECT * FROM warehouses WHERE ${own('')}`).all()) {
      if (!seen.has(w.id)) rows.push({ ...w, total_items: 0, total_value: 0 });
    }

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      name: r.name,
      type: r.type,
      icon: r.icon,
      description: r.description,
      color: r.color,
      is_active: r.is_active,
      is_storage_only: r.is_storage_only || false,
      storage_type: r.storage_type || null,
      total_items: r.total_items || 0,
      total_value: roundMoney(r.total_value || 0),
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_warehouses', mapped, 'shop_id,local_id', T(db, 'warehouses'));
    updateSyncState(db, 'warehouses', count, null, cursor);
    log(`Synced ${count} warehouses`);
  } catch (err) {
    updateSyncState(db, 'warehouses', 0, err.message);
    recordError('syncWarehouses', err);
  }
  return count;
}

// 📋 الجرد للموبايل (SPEC-mobile-update-Z-stocktake.md §3.3) — sync_stocktakes
//    الموبايل سكانر بس: بيشوف الجرد المفتوح ورقمه ومخزنه و«المعدود / الإجمالي».
//    • كل جرد لسه شغال (draft / in_progress / pending_review) كل دورة، + أي جرد اتغيّر
//      من آخر رفع ناجح (الـcursor) عشان المكتمل/الملغي يتقفل على السحابة.
//      الـcursor مابيتقدّمش لو الرفع فشل، فالقفل مابيضيعش.
//    • العدّادات بتتحسب حيّة من stocktake_items: راوت الباركود على الديسكتوب
//      مابيحدّثش counted_items ولا updated_at.
//    • changedOnly: صف زي آخر رفع مابيتبعتش تاني (الجرد المفتوح كان هيترفع كل دقيقة).
//      cursor على الصفر (أول مرة / مزامنة كاملة) = الكل من غير الفلتر.
//    • الجرد اللي اتمسح: شاهد حذف (deleteWithTombstones في راوت الحذف) → processPendingDeletes.
//    مفيش كمية سيستم ولا فروق ولا تكلفة هنا — الجرد على الموبايل «أعمى».
const stocktakeKey = (r) => String(r.local_id);
async function syncStocktakes(db, shopId) {
  if (!hasTable(db, 'stocktakes')) return 0;
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'stocktakes');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT s.id, s.branch_id, s.stocktake_no, s.warehouse_id, w.name AS warehouse_name, s.warehouse_type,
        s.status, s.created_by, s.created_at, s.updated_at, s.completed_at,
        (SELECT COUNT(*) FROM stocktake_items i WHERE i.stocktake_id = s.id) AS total_items,
        (SELECT COUNT(*) FROM stocktake_items i WHERE i.stocktake_id = s.id AND i.counted_quantity IS NOT NULL) AS counted_items
      FROM stocktakes s LEFT JOIN warehouses w ON w.id = s.warehouse_id
      WHERE ${ownRowsWhere(db, 's')}
        AND (s.status IN ('draft', 'in_progress', 'pending_review')
             OR COALESCE(s.updated_at, s.created_at, '1970-01-01') > @lastSync
             OR COALESCE(s.completed_at, '1970-01-01') > @lastSync)
      ORDER BY s.id
    `).all({ lastSync });

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      stocktake_no: r.stocktake_no,
      warehouse_id: r.warehouse_id == null ? null : r.warehouse_id,
      warehouse_name: r.warehouse_name || null,
      warehouse_type: r.warehouse_type || null,
      status: r.status,
      total_items: Number(r.total_items) || 0,
      counted_items: Number(r.counted_items) || 0,
      created_by: r.created_by || null,
      created_at: r.created_at || null,
      updated_at: r.updated_at || null,
      completed_at: r.completed_at || null,
    }));
    const fresh = String(lastSync).startsWith('1970-01-01');
    const send = fresh ? mapped : changedOnly('stocktakes', stocktakeKey, mapped);
    if (send.length) {
      count = await upsertToSupabase('sync_stocktakes', send, 'shop_id,local_id', T(db, 'stocktakes'));
      rememberUploaded('stocktakes', stocktakeKey, send);
      log(`Synced ${count} stocktakes`);
    }
    updateSyncState(db, 'stocktakes', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'stocktakes', 0, err.message);
    recordError('syncStocktakes', err);
  }
  return count;
}

// 💳 P1 (F12/M181): توزيعات تحصيل الكشف على تذاكر الصيانة — append-only + sync_touch
async function syncClientPaymentAllocations(db, shopId) {
  if (!hasTable(db, 'client_payment_allocations')) return 0;
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'client_payment_allocations');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, client_id, ticket_id, amount, source, source_id, created_by, created_at, branch_id
      FROM client_payment_allocations
      WHERE ${ownRowsWhere(db, '')} AND (created_at > @lastSync
        OR ${extraIdsSQL(db, 'client_payment_allocations', 'client_payment_allocations', 'id')})
    `).all({ lastSync });
    if (rows.length === 0) return 0;
    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      client_id: r.client_id,
      ticket_id: r.ticket_id,
      amount: r.amount,
      source: r.source,
      source_id: r.source_id,
      created_by: r.created_by,
      created_at: r.created_at,
    }));
    count = await upsertToSupabase('sync_client_payment_allocations', mapped, 'shop_id,local_id', T(db, 'client_payment_allocations'));
    updateSyncState(db, 'client_payment_allocations', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'client_payment_allocations', 0, err.message);
    recordError('syncClientPaymentAllocations', err);
  }
  return count;
}

// 🏷️ P1 (F12): «تغيير أسعار المخزون» (db/inventory-revaluation.js) — append-only
async function syncInventoryCostChanges(db, shopId) {
  if (!hasTable(db, 'inventory_cost_changes')) return 0;
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'inventory_cost_changes');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, item_type, item_id, item_name, old_cost, new_cost, qty, delta, source, created_by, created_at, branch_id
      FROM inventory_cost_changes
      WHERE ${ownRowsWhere(db, '')} AND (created_at > @lastSync
        OR ${extraIdsSQL(db, 'inventory_cost_changes', 'inventory_cost_changes', 'id')})
    `).all({ lastSync });
    if (rows.length === 0) return 0;
    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      item_type: r.item_type,
      item_id: r.item_id,
      item_name: r.item_name,
      old_cost: r.old_cost,
      new_cost: r.new_cost,
      qty: r.qty,
      delta: r.delta,
      source: r.source,
      created_by: r.created_by,
      created_at: r.created_at,
    }));
    count = await upsertToSupabase('sync_inventory_cost_changes', mapped, 'shop_id,local_id', T(db, 'inventory_cost_changes'));
    updateSyncState(db, 'inventory_cost_changes', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'inventory_cost_changes', 0, err.message);
    recordError('syncInventoryCostChanges', err);
  }
  return count;
}

// 🔧 المرحلة 3 (شريحة 4): تقفيلات يومية الصيانة المعتمدة — incremental بـ
//    closed_at أو reopened_at (إعادة الفتح بتحدّث نفس الصف).
async function syncRepairDayClosings(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'repair_day_closings');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, closing_date, new_tickets, delivered_tickets, cancelled_tickets,
        open_tickets, revenue, collections, cash_total, mobile_wallet_total,
        bank_total, parts_cost, damaged_parts_loss, net_profit, notes,
        closed_at, closed_by, reopened_at, reopened_by, reopened_reason, branch_id
      FROM repair_day_closings
      WHERE ${ownRowsWhere(db, '')} AND (closed_at > @lastSync OR COALESCE(reopened_at, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'repair_day_closings', 'repair_day_closings', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      closing_date: r.closing_date,
      new_tickets: r.new_tickets,
      delivered_tickets: r.delivered_tickets,
      cancelled_tickets: r.cancelled_tickets,
      open_tickets: r.open_tickets,
      revenue: r.revenue,
      collections: r.collections,
      cash_total: r.cash_total,
      mobile_wallet_total: r.mobile_wallet_total,
      bank_total: r.bank_total,
      parts_cost: r.parts_cost,
      damaged_parts_loss: r.damaged_parts_loss,
      net_profit: r.net_profit,
      notes: r.notes,
      closed_at: r.closed_at,
      closed_by: r.closed_by,
      reopened_at: r.reopened_at,
      reopened_by: r.reopened_by,
      reopened_reason: r.reopened_reason,
    }));

    count = await upsertToSupabase('sync_repair_day_closings', mapped, 'shop_id,local_id', T(db, 'repair_day_closings'));
    updateSyncState(db, 'repair_day_closings', count, null, cursor);
    log(`Synced ${count} repair day closings`);
  } catch (err) {
    updateSyncState(db, 'repair_day_closings', 0, err.message);
    recordError('syncRepairDayClosings', err);
  }
  return count;
}

// 🔧 تقفيلات شفت الصيانة — incremental بـ closed_at (append-only عمليًا).
async function syncRepairShiftClosings(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'repair_shift_closings');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, closed_at, from_time, to_time, expected_cash, actual_cash,
        diff, by_wallet_json, notes, created_by, branch_id
      FROM repair_shift_closings
      WHERE ${ownRowsWhere(db, '')} AND (closed_at > @lastSync
        OR ${extraIdsSQL(db, 'repair_shift_closings', 'repair_shift_closings', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      closed_at: r.closed_at,
      from_time: r.from_time,
      to_time: r.to_time,
      expected_cash: r.expected_cash,
      actual_cash: r.actual_cash,
      diff: r.diff,
      by_wallet_json: r.by_wallet_json,
      notes: r.notes,
      created_by: r.created_by,
    }));

    count = await upsertToSupabase('sync_repair_shift_closings', mapped, 'shop_id,local_id', T(db, 'repair_shift_closings'));
    updateSyncState(db, 'repair_shift_closings', count, null, cursor);
    log(`Synced ${count} repair shift closings`);
  } catch (err) {
    updateSyncState(db, 'repair_shift_closings', 0, err.message);
    recordError('syncRepairShiftClosings', err);
  }
  return count;
}

// 📒 يومية التحويلات (Migration 200 — db/transfer-closings.js): التقفيلة وسطور محافظها.
//    لقطة ثابتة (مفيش تعديل ولا إعادة فتح ولا حذف) → incremental بـ closed_at / created_at.
//    الجدولين في NEW_CLOUD_TABLES: لو SQL 2026-12-03-transfer-shift-closings.sql لسه
//    ماتنفذش، الرفع بيترمي (table_not_allowed/404) فالـcursor مابيتقدّمش والصفوف ماتضيعش،
//    والـgate بيأجّل الجدول ساعة من غير recordError، وباقي المزامنة ماشية عادي.
//    التقفيلة بتتعمل على جهاز فرعها بس (ownBranchOnly) فمش محتاجة PULL_TOUCH_TABLES.
async function syncTransferShiftClosings(db, shopId) {
  if (!hasTable(db, 'transfer_shift_closings')) return 0;
  let count = 0;
  // ١) التقفيلات
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'transfer_shift_closings');
  try {
    const rows = db.prepare(`
      SELECT id, branch_id, opened_at, closed_at, transfers_count, deposits_count, deposits_total,
        withdrawals_count, withdrawals_total, commission_total, commission_collected, commission_deferred,
        deferred_count, deferred_total, voided_count, opening_total, in_total, out_total, closing_total,
        sweep_amount, remaining_total, actual_total, diff_total, notes, closed_by
      FROM transfer_shift_closings
      WHERE ${ownRowsWhere(db, '')} AND (closed_at > @lastSync
        OR ${extraIdsSQL(db, 'transfer_shift_closings', null, 'id')})
      ORDER BY id
    `).all({ lastSync });
    if (rows.length) {
      const mapped = rows.map(r => ({
        shop_id: shopId,
        branch_id: r.branch_id || 0,
        local_id: r.id,
        opened_at: r.opened_at,
        closed_at: r.closed_at,
        transfers_count: r.transfers_count,
        deposits_count: r.deposits_count,
        deposits_total: r.deposits_total,
        withdrawals_count: r.withdrawals_count,
        withdrawals_total: r.withdrawals_total,
        commission_total: r.commission_total,
        commission_collected: r.commission_collected,
        commission_deferred: r.commission_deferred,
        deferred_count: r.deferred_count,
        deferred_total: r.deferred_total,
        voided_count: r.voided_count,
        opening_total: r.opening_total,
        in_total: r.in_total,
        out_total: r.out_total,
        closing_total: r.closing_total,
        sweep_amount: r.sweep_amount,
        remaining_total: r.remaining_total,
        actual_total: r.actual_total,
        diff_total: r.diff_total,
        notes: r.notes,
        closed_by: r.closed_by,
      }));
      count += await upsertToSupabase('sync_transfer_shift_closings', mapped, 'shop_id,local_id', T(db, 'transfer_shift_closings'));
      log(`Synced ${mapped.length} transfer shift closings`);
    }
    updateSyncState(db, 'transfer_shift_closings', rows.length, null, cursor);
  } catch (err) {
    // ⚠️ أول فشل خالص (مفيش صف sync_state) كان بيكتب الـcursor = دلوقتي ويعدّي كل اللي قبله
    //    للأبد — فبنبعت الـcursor القديم نفسه عشان الصفوف تفضل مستنية لحد ما الجدول يتنشر.
    updateSyncState(db, 'transfer_shift_closings', 0, err.message, lastSync);
    recordError('syncTransferShiftClosings', err);
    return count; // السطور من غير رأسها مالهاش لازمة — تستنى الدورة الجاية
  }
  // ٢) سطور المحافظ
  const cursor2 = takeCursor(db);
  const lastSync2 = getLastSyncTime(db, 'transfer_shift_closing_lines');
  try {
    const rows = db.prepare(`
      SELECT id, branch_id, closing_id, wallet_id, wallet_name, wallet_type, opening_balance, total_in, total_out,
        closing_balance, swept_amount, remaining_balance, actual_balance, diff, created_at
      FROM transfer_shift_closing_lines
      WHERE ${ownRowsWhere(db, '')} AND (created_at > @lastSync
        OR ${extraIdsSQL(db, 'transfer_shift_closing_lines', null, 'id')})
      ORDER BY id
    `).all({ lastSync: lastSync2 });
    if (rows.length) {
      const mapped = rows.map(r => ({
        shop_id: shopId,
        branch_id: r.branch_id || 0,
        local_id: r.id,
        closing_local_id: r.closing_id,
        wallet_local_id: r.wallet_id,
        wallet_name: r.wallet_name,
        wallet_type: r.wallet_type,
        opening_balance: r.opening_balance,
        total_in: r.total_in,
        total_out: r.total_out,
        closing_balance: r.closing_balance,
        swept_amount: r.swept_amount,
        remaining_balance: r.remaining_balance,
        actual_balance: r.actual_balance,
        diff: r.diff,
        created_at: r.created_at,
      }));
      count += await upsertToSupabase('sync_transfer_shift_closing_lines', mapped, 'shop_id,local_id', T(db, 'transfer_shift_closing_lines'));
      log(`Synced ${mapped.length} transfer shift closing lines`);
    }
    updateSyncState(db, 'transfer_shift_closing_lines', rows.length, null, cursor2);
  } catch (err) {
    updateSyncState(db, 'transfer_shift_closing_lines', 0, err.message, lastSync2);
    recordError('syncTransferShiftClosingLines', err);
  }
  return count;
}

// 📆 المرحلة 3 (شريحة 3): خطط الأقساط — incremental بـ created_at أو settled_at،
//    وتقلبات status من غير timestamp بيلقطها الـ full sync الدوري.
//    🔒 الأرقام القومية والمستندات مش بتطلع للسحابة بقصد.
async function syncInstallmentPlans(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'installment_plans');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT p.id, p.sale_id, p.sale_type, p.client_id,
        c.name as client_name, c.phone as client_phone,
        p.total_amount, p.down_payment, p.remaining_amount,
        p.installments_count, p.installment_amount, p.frequency, p.start_date,
        p.status, p.invoice_number, p.device_name,
        p.guarantor_name, p.guarantor_phone, p.late_fee_per_day,
        p.settled_early, p.settled_at, p.notes, p.created_at, p.branch_id
      FROM installment_plans p
      LEFT JOIN clients c ON p.client_id = c.id
      WHERE ${ownRowsWhere(db, 'p')} AND (p.created_at > @lastSync OR COALESCE(p.settled_at, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'installment_plans', 'installment_plans', 'p.id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      sale_id: r.sale_id,
      sale_type: r.sale_type,
      client_id: r.client_id,
      client_name: r.client_name,
      client_phone: r.client_phone,
      total_amount: r.total_amount,
      down_payment: r.down_payment,
      remaining_amount: r.remaining_amount,
      installments_count: r.installments_count,
      installment_amount: r.installment_amount,
      frequency: r.frequency,
      start_date: r.start_date,
      status: r.status,
      invoice_number: r.invoice_number,
      device_name: r.device_name,
      guarantor_name: r.guarantor_name,
      guarantor_phone: r.guarantor_phone,
      late_fee_per_day: r.late_fee_per_day,
      settled_early: r.settled_early === 1,
      settled_at: r.settled_at,
      notes: r.notes,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_installment_plans', mapped, 'shop_id,local_id', T(db, 'installment_plans'));
    updateSyncState(db, 'installment_plans', count, null, cursor);
    log(`Synced ${count} installment plans`);
  } catch (err) {
    updateSyncState(db, 'installment_plans', 0, err.message);
    recordError('syncInstallmentPlans', err);
  }
  return count;
}

// 📆 استحقاقات الأقساط — incremental بـ created_at أو paid_date؛ الدفع الجزئي
//    بيحدّث paid_amount من غير paid_date والـ full sync الدوري بيلقطه.
async function syncInstallmentPayments(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'installment_payments');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, plan_id, installment_number, due_date, amount, paid_amount,
        paid_date, payment_method, status, late_fee, days_late, notes,
        created_at, branch_id
      FROM installment_payments
      WHERE ${ownRowsWhere(db, '')} AND (created_at > @lastSync OR COALESCE(paid_date, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'installment_payments', 'installment_payments', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      plan_id: r.plan_id,
      installment_number: r.installment_number,
      due_date: r.due_date,
      amount: r.amount,
      paid_amount: r.paid_amount,
      paid_date: r.paid_date,
      payment_method: r.payment_method,
      status: r.status,
      late_fee: r.late_fee,
      days_late: r.days_late,
      notes: r.notes,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_installment_payments', mapped, 'shop_id,local_id', T(db, 'installment_payments'));
    updateSyncState(db, 'installment_payments', count, null, cursor);
    log(`Synced ${count} installment payments`);
  } catch (err) {
    updateSyncState(db, 'installment_payments', 0, err.message);
    recordError('syncInstallmentPayments', err);
  }
  return count;
}

// ⏱️ المرحلة 3 (شريحة 2): شفتات المستخدمين — incremental بـ opened_at أو
//    closed_at (التقفيل بيحدّث نفس الصف). «مين فاتح شفت دلوقتي وبكام».
async function syncUserShifts(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'user_shifts');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, user_id, username, opened_at, closed_at, opening_balance,
        closing_balance, status, shift_closing_id, notes, branch_id
      FROM user_shifts
      WHERE ${ownRowsWhere(db, '')} AND (opened_at > @lastSync OR COALESCE(closed_at, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'user_shifts', 'user_shifts', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      user_id: r.user_id,
      username: r.username,
      opened_at: r.opened_at,
      closed_at: r.closed_at,
      opening_balance: r.opening_balance,
      closing_balance: r.closing_balance,
      status: r.status,
      shift_closing_id: r.shift_closing_id,
      notes: r.notes,
    }));

    count = await upsertToSupabase('sync_user_shifts', mapped, 'shop_id,local_id', T(db, 'user_shifts'));
    updateSyncState(db, 'user_shifts', count, null, cursor);
    log(`Synced ${count} user shifts`);
  } catch (err) {
    updateSyncState(db, 'user_shifts', 0, err.message);
    recordError('syncUserShifts', err);
  }
  return count;
}

// ⏱️ تقفيلات الشفت — incremental بـ closed_at؛ إعادة الفتح (reopen) بتقلب
//    status/is_open من غير timestamp، والـ full sync الدوري (كل 5 دورات)
//    هو اللي بيلقطها — نفس نمط باقي جداول التفاصيل.
async function syncShiftClosings(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'shift_closings');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, shift_date, closed_at, closed_by, sales_count, sales_cash,
        sales_card, sales_transfer, sales_total, deposits_count, deposits_total,
        withdraws_count, withdraws_total, expected_cash, actual_cash,
        cash_difference, total_to_safe, notes, status, user_id, is_open, branch_id
      FROM shift_closings
      WHERE ${ownRowsWhere(db, '')} AND (closed_at > @lastSync
        OR ${extraIdsSQL(db, 'shift_closings', 'shift_closings', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      shift_date: r.shift_date,
      closed_at: r.closed_at,
      closed_by: r.closed_by,
      sales_count: r.sales_count,
      sales_cash: r.sales_cash,
      sales_card: r.sales_card,
      sales_transfer: r.sales_transfer,
      sales_total: r.sales_total,
      deposits_count: r.deposits_count,
      deposits_total: r.deposits_total,
      withdraws_count: r.withdraws_count,
      withdraws_total: r.withdraws_total,
      expected_cash: r.expected_cash,
      actual_cash: r.actual_cash,
      cash_difference: r.cash_difference,
      total_to_safe: r.total_to_safe,
      notes: r.notes,
      status: r.status,
      user_id: r.user_id,
      is_open: r.is_open === 1,
    }));

    count = await upsertToSupabase('sync_shift_closings', mapped, 'shop_id,local_id', T(db, 'shift_closings'));
    updateSyncState(db, 'shift_closings', count, null, cursor);
    log(`Synced ${count} shift closings`);
  } catch (err) {
    updateSyncState(db, 'shift_closings', 0, err.message);
    recordError('syncShiftClosings', err);
  }
  return count;
}

// 🔒 التقفيل الشهري للخزنة الرئيسية — لقطة لكل شهر (ونفس الصف بيتبعت تاني لو الشهر اتفتح)
async function syncSafeMonthClosings(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'safe_month_closings');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, month, period_from, period_to, closed_at, closed_by, opening_total, in_total, out_total,
        closing_total, counted_total, variance, variance_tx_id, prev_closing_total, opening_mismatch,
        by_wallet_json, notes, reopened_at, reopened_by, reopen_reason, branch_id
      FROM safe_month_closings
      WHERE ${ownRowsWhere(db, '')} AND (closed_at > @lastSync OR reopened_at > @lastSync
        OR ${extraIdsSQL(db, 'safe_month_closings', 'safe_month_closings', 'id')})
    `).all({ lastSync });
    if (rows.length === 0) return 0;
    const parseJson = (v) => { if (v == null || v === '') return null; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch (_) { return null; } };
    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      month: r.month,
      period_from: r.period_from,
      period_to: r.period_to,
      closed_at: r.closed_at,
      closed_by: r.closed_by,
      opening_total: r.opening_total || 0,
      in_total: r.in_total || 0,
      out_total: r.out_total || 0,
      closing_total: r.closing_total || 0,
      counted_total: r.counted_total,
      variance: r.variance || 0,
      variance_tx_id: r.variance_tx_id,
      prev_closing_total: r.prev_closing_total,
      opening_mismatch: r.opening_mismatch === 1 || r.opening_mismatch === true,
      by_wallet_json: parseJson(r.by_wallet_json),
      notes: r.notes,
      reopened_at: r.reopened_at,
      reopened_by: r.reopened_by,
      reopen_reason: r.reopen_reason,
    }));
    count = await upsertToSupabase('sync_safe_month_closings', mapped, 'shop_id,local_id', T(db, 'safe_month_closings'));
    updateSyncState(db, 'safe_month_closings', count, null, cursor);
    log(`Synced ${count} safe month closings`);
  } catch (err) {
    updateSyncState(db, 'safe_month_closings', 0, err.message);
    recordError('syncSafeMonthClosings', err);
  }
  return count;
}
// 💸 المرحلة 3 (شريحة 1): تحويلات الفلوس (فودافون كاش/انستاباي) — incremental
//    بـ created_at أو voided_at (الإلغاء بيقلب الصف بعد إنشائه).
async function syncMoneyTransfers(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'money_transfers');
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, transfer_type, direction, transfer_amount, commission,
        commission_rate, commission_included, customer_name, customer_phone,
        from_wallet_id, to_wallet_id, client_id, independent, notes,
        user_id, username, shift_id, voided_at, voided_by, void_reason,
        created_at, branch_id
      FROM money_transfers
      WHERE ${ownRowsWhere(db, '')} AND (created_at > @lastSync OR COALESCE(voided_at, '1970-01-01') > @lastSync
        OR ${extraIdsSQL(db, 'money_transfers', 'money_transfers', 'id')})
    `).all({ lastSync });

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      transfer_type: r.transfer_type,
      direction: r.direction,
      transfer_amount: r.transfer_amount,
      commission: r.commission,
      commission_rate: r.commission_rate,
      commission_included: r.commission_included === 1,
      customer_name: r.customer_name,
      customer_phone: r.customer_phone,
      from_wallet_id: r.from_wallet_id,
      to_wallet_id: r.to_wallet_id,
      client_id: r.client_id,
      independent: r.independent === 1,
      notes: r.notes,
      user_id: r.user_id,
      username: r.username,
      shift_id: r.shift_id,
      voided_at: r.voided_at,
      voided_by: r.voided_by,
      void_reason: r.void_reason,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_money_transfers', mapped, 'shop_id,local_id', T(db, 'money_transfers'));
    updateSyncState(db, 'money_transfers', count, null, cursor);
    log(`Synced ${count} money transfers`);
  } catch (err) {
    updateSyncState(db, 'money_transfers', 0, err.message);
    recordError('syncMoneyTransfers', err);
  }
  return count;
}

// 💸 محافظ التحويل — جدول صغير (رصيده عمود بيتحدث مع كل عملية): رفع كامل
//    لما أي حاجة فيه تتغير، زي syncPaymentWallets.
async function syncTransferWallets(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'transfer_wallets');
  let count = 0;
  try {
    const anyChange = db.prepare(`
      SELECT 1 FROM transfer_wallets
      WHERE ${ownRowsWhere(db, '')} AND COALESCE(updated_at, created_at, '1970-01-01') > ? LIMIT 1
    `).get(lastSync);
    if (!anyChange) {
      updateSyncState(db, 'transfer_wallets', 0, null, cursor);
      return 0;
    }

    const rows = db.prepare(`
      SELECT id, name, type, balance, is_active, is_default, icon,
        sort_order, limit_monthly, created_at, branch_id
      FROM transfer_wallets
      WHERE ${ownRowsWhere(db, '')}
    `).all();
    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      name: r.name,
      type: r.type,
      balance: r.balance,
      is_active: r.is_active === 1,
      is_default: r.is_default === 1,
      icon: r.icon,
      sort_order: r.sort_order,
      limit_monthly: r.limit_monthly,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_transfer_wallets', mapped, 'shop_id,local_id', T(db, 'transfer_wallets'));
    updateSyncState(db, 'transfer_wallets', count, null, cursor);
    log(`Synced ${count} transfer wallets`);
  } catch (err) {
    updateSyncState(db, 'transfer_wallets', 0, err.message);
    recordError('syncTransferWallets', err);
  }
  return count;
}

// 🌿 WP3: جدول الفروع — صغير جدًا (صف/فرع): رفع كامل كل دورة زي التارجت والمكافآت.
//    الموبايل بيبني منه مبدّل الفروع وأسماءها.
async function syncBranches(db, shopId) {
  const cursor = takeCursor(db);
  let count = 0;
  try {
    // 🌿 P1 (S4): جدول الفروع مرجع على مستوى المحل → جهاز الإدارة بس اللي بيرفعه
    if (!isHqDevice(db)) return 0;
    let rows = [];
    try {
      rows = db.prepare('SELECT id, code, name, is_hq, is_active FROM branches').all();
    } catch (_) { return 0; /* قواعد قديمة جدًا من غير جدول فروع */ }
    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      local_id: r.id,
      code: r.code || null,
      name: r.name || null,
      is_hq: r.is_hq === 1,
      is_active: r.is_active == null ? true : r.is_active === 1,
    }));

    count = await upsertToSupabase('sync_branches', mapped);
    updateSyncState(db, 'branches', count, null, cursor);
    log(`Synced ${count} branches`);
  } catch (err) {
    updateSyncState(db, 'branches', 0, err.message);
    recordError('syncBranches', err);
  }
  return count;
}

// ═══════════════════════════════════════════════════════════════════
// Aggregate sync functions — P1 (docs/v5/P1-sync-accuracy-design.md 2 + 3.1–3.3)
// ═══════════════════════════════════════════════════════════════════
// 🔴 القاعدة: كل رقم فلوس هنا جاي من **راوت الديسكتوب نفسه** (dashboard-kpis =
//    computeProfitStatement + stats.statsSelect، safe-balance، cash-in-shop،
//    clients?stats، suppliers.stats، warehouses) أو من شظايا db/stats.js — مفيش
//    معادلة متعاد كتابتها هنا. الـSQL المكرر القديم (syncDailyStats) اتشال (F1/F2).
// 🚦 قيود Supabase (الخطة 2.5): كل كتابة مقنّنة — صف مطابق لآخر رفع مابيترفعش،
//    الـbackfill 10 أيام كل 3 دورات بعد jitter ≤ 3 ساعات، sync_kpis ≤ مرة كل 5 دقايق.

const CALC_VERSION = 4; // 4: الصافي بيخصم الإكسسوار/القطع التالفة (damaged_items — requeueCalcV4)
// 2: إيراد الإكسسوار/القطع = total_price − vat (الرسوم كانت بتتعدّ مرتين — v5/fix-extra-fees)
// 3: total_collected/total_credit في sales_summary من غير البيعات المرتجعة (db/calc-v2-requeue requeueCalcV3)
const TOUCHED_DAYS_PER_CYCLE = 10;
const BACKFILL_DAYS_PER_RUN = 10;
const BACKFILL_EVERY_CYCLES = 3;
const BACKFILL_JITTER_MAX_MIN = 180;
const KPI_HEARTBEAT_EVERY = 5;
const KPI_MIN_UPLOAD_GAP_MS = 5 * 60 * 1000;
// M3 (مراجعة Fable): كل يوم = نداء dashboard-kpis كامل على نفس event loop بتاع الواجهة. سقف
// إجمالي ≤ 10 حسابات (فرع×يوم) في الدورة: الأيام الأساسية الأول، بعدين الملموسة، بعدين الـbackfill.
const DAY_COMPUTE_CAP = 10;
let _dayBudget = DAY_COMPUTE_CAP;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const r2m = (v) => roundMoney(Number(v) || 0);

function addDaysStr(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return localDateStr(new Date(y, m - 1, d + n));
}

function localDateTimeStr(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${localDateStr(d)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// آخر صف اترفع لكل مفتاح (في الذاكرة): الأيام T..T−2 بتتحسب كل دورة، ومن غير ده
// كانت بتترفع كل دقيقة لكل فرع حتى لو ماتغيّرتش (WAL على الفاضي)
const _lastUploaded = new Map();
function changedOnly(table, keyOf, rows) {
  return rows.filter(r => {
    const k = `${table}|${keyOf(r)}`;
    const j = JSON.stringify(r);
    return _lastUploaded.get(k) !== j;
  });
}
function rememberUploaded(table, keyOf, rows) {
  for (const r of rows) _lastUploaded.set(`${table}|${keyOf(r)}`, JSON.stringify(r));
}
const statKey = (r) => `${r.branch_id}|${r.stat_date}`;
const sumKey = (r) => `${r.branch_id}|${r.summary_date}`;

let _noRouteWarned = false;
function requireRoutes(db, name) {
  if (routeCaller(db)) return true;
  if (!_noRouteWarned) {
    _noRouteWarned = true;
    recordError(name, new Error('route caller غير متاح — initSync(db, { callRoute }) مطلوب للملخصات وsync_kpis'));
  }
  return false;
}

/**
 * صفوف sync_daily_stats + sales_summary لفرع وأيام — من dashboard-kpis (اللي جواه
 * computeProfitStatement) لكل يوم، ورسوم المرتجع/ملخص الأجهزة من شظايا stats.
 */
async function computeDayRows(db, shopId, branchId, days) {
  const b = Number(branchId);
  const list = days.filter(d => DAY_RE.test(d));
  if (!list.length) return { stats: [], summary: [] };
  const IN = list.map(d => `'${d}'`).join(',');

  // ملخص الأجهزة + رسوم المرتجع للفئات التلاتة — statsSelect نفسها (نفس كروت الرئيسية)
  const dev = new Map(db.prepare(`
    SELECT date(s.created_at) AS day, ${stats.statsSelect('devices')},
      COUNT(*) AS total_sales,
      COALESCE(SUM(s.sell_price - COALESCE(s.vat_amount, 0)), 0) AS gross_revenue,
      COALESCE(SUM(s.discount), 0) AS total_discounts,
      COALESCE(SUM(CASE WHEN s.status = 'returned' THEN 0 ELSE s.paid_now END), 0) AS total_collected,
      COALESCE(SUM(CASE WHEN s.status = 'returned' THEN 0 ELSE s.sell_price - s.discount - s.paid_now END), 0) AS total_credit,
      COUNT(CASE WHEN s.status = 'returned' THEN 1 END) AS return_count,
      COALESCE(SUM(CASE WHEN s.status = 'returned' THEN s.refund_amount ELSE 0 END), 0) AS refund_total,
      COALESCE(SUM(COALESCE(s.extra_fees, 0)), 0) AS extra_fees,
      COALESCE(SUM(COALESCE(s.vat_amount, 0)), 0) AS vat_total
    FROM sales s LEFT JOIN devices d ON d.id = s.device_id
    WHERE s.branch_id = ${b} AND date(s.created_at) IN (${IN})
    GROUP BY date(s.created_at)
  `).all().map(r => [r.day, r]));
  const feesOf = (sql) => new Map(db.prepare(sql).all().map(r => [r.day, stats.finalize(r).return_fees]));
  const accFees = feesOf(`SELECT date(am.created_at) AS day, ${stats.statsSelect('accessories')}
    FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id
    WHERE am.branch_id = ${b} AND am.type = 'sale' AND date(am.created_at) IN (${IN}) GROUP BY date(am.created_at)`);
  const partFees = feesOf(`SELECT date(rps.created_at) AS day, ${stats.statsSelect('repair_parts_pos')}
    FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id
    WHERE rps.branch_id = ${b} AND date(rps.created_at) IN (${IN}) GROUP BY date(rps.created_at)`);
  const scope = (alias) => `${alias ? alias + '.' : ''}branch_id = ${b}`;

  // M1: repair_tickets_closed بمعناه القديم (اتسلّمت والـupdated_at في اليوم) +
  //     repair_tickets_delivered الجديد (بتاريخ التسليم نفسه)
  const closedBy = new Map(db.prepare(`SELECT date(updated_at) AS day, COUNT(*) AS n FROM repair_tickets
    WHERE branch_id = ${b} AND status = 'delivered' AND date(updated_at) IN (${IN}) GROUP BY date(updated_at)`).all().map(r => [r.day, r.n]));
  const deliveredBy = new Map(db.prepare(`SELECT date(COALESCE(delivered_at, updated_at)) AS day, COUNT(*) AS n FROM repair_tickets
    WHERE branch_id = ${b} AND status = 'delivered' AND date(COALESCE(delivered_at, updated_at)) IN (${IN})
    GROUP BY date(COALESCE(delivered_at, updated_at))`).all().map(r => [r.day, r.n]));

  const statsRows = [];
  const summaryRows = [];
  for (const d of list) {
    _dayBudget--;
    const k = await getRoute(db, `dashboard-kpis?from=${d}&to=${d}&branch_scope=${b}`);
    await yieldToUI();   // M3: الواجهة تاخد نفسها بين الأيام
    const ps = k.statement;
    const dv = dev.get(d);
    const devFin = dv ? stats.finalize(dv) : stats.finalize({});
    const returnFees = r2m(devFin.return_fees + (accFees.get(d) || 0) + (partFees.get(d) || 0));
    const safeDay = stats.safeTotals(db, `AND date(st.created_at) = '${d}'`, scope);
    const repairPartsCost = r2m(ps.categories.repairs.cost);
    statsRows.push({
      shop_id: shopId,
      branch_id: b,
      stat_date: d,
      device_sales_total: r2m(k.sales.revenue), device_sales_count: k.sales.count || 0,
      accessory_sales_total: r2m(k.accessories.revenue), accessory_sales_count: k.accessories.count || 0,
      parts_sales_total: r2m(k.repair_parts.revenue), parts_sales_count: k.repair_parts.count || 0,
      repair_income: r2m(ps.categories.repairs.revenue),          // صافي المرتجع
      repair_tickets_opened: k.repairs.total || 0,
      repair_tickets_closed: closedBy.get(d) || 0,          // زي ما كان قبل P1 (updated_at)
      repair_tickets_delivered: deliveredBy.get(d) || 0,    // M1: بتاريخ التسليم
      purchases_total: r2m(k.purchases.total), purchases_count: k.purchases.count || 0,
      cost_of_goods_sold: r2m(ps.total_cogs - repairPartsCost),
      cash_in: r2m(k.cash.in), cash_out: r2m(k.cash.out),
      safe_deposits: r2m(safeDay.deposits), safe_withdrawals: r2m(safeDay.withdrawals),
      expenses: r2m(ps.operating_expenses),                       // بدون مسحوبات المالك والرأسمالي
      repair_parts_cost: repairPartsCost,
      transfer_commissions: r2m(ps.categories.transfers.revenue),
      other_revenue: r2m(ps.categories.other_revenue.revenue),
      manual_profit: r2m(ps.categories.manual_profit.revenue),
      scrapped_loss: r2m(ps.damaged && ps.damaged.scrapped_devices),
      return_fees: returnFees,
      gross_profit: r2m(ps.gross_profit),
      owner_withdrawals: r2m(ps.owner_withdrawals),
      capital_expenses: r2m(ps.capital_expenses),
      // 🔴 حرفيًا من computeProfitStatement — مش معادلة محلية (F2)
      net_profit: r2m(ps.net_profit),
      calc_version: CALC_VERSION,
    });
    summaryRows.push({
      shop_id: shopId,
      branch_id: b,
      summary_date: d,
      total_sales: dv ? dv.total_sales : 0,
      gross_revenue: r2m(dv && dv.gross_revenue),
      total_discounts: r2m(dv && dv.total_discounts),
      // = statsSelect('devices').revenue (بالرسوم وناقص VAT والمرتجع) = كارت اليوم
      net_revenue: devFin.revenue,
      total_collected: r2m(dv && dv.total_collected),
      total_credit: r2m(dv && dv.total_credit),
      return_count: dv ? dv.return_count : 0,
      refund_total: r2m(dv && dv.refund_total),
      return_fees: devFin.return_fees,
      extra_fees: r2m(dv && dv.extra_fees),
      vat_total: r2m(dv && dv.vat_total),
      calc_version: CALC_VERSION,
    });
  }
  return { stats: statsRows, summary: summaryRows };
}

async function uploadDayRows(rowsStats, rowsSummary) {
  const st = changedOnly('daily', statKey, rowsStats);
  const su = changedOnly('summary', sumKey, rowsSummary);
  let count = 0;
  if (st.length) { count += await upsertToSupabase('sync_daily_stats', st, 'shop_id,branch_id,stat_date'); rememberUploaded('daily', statKey, st); }
  if (su.length) { count += await upsertToSupabase('sales_summary', su, 'shop_id,branch_id,summary_date'); rememberUploaded('summary', sumKey, su); }
  return count;
}

/** الأيام الملموسة المعلّقة للفروع المملوكة (الأحدث الأول) */
function pendingTouchedDays(db, limit) {
  if (!hasTable(db, 'sync_touched_days')) return [];
  return db.prepare(`SELECT branch_id, day, touched_at FROM sync_touched_days
    WHERE done = 0 AND branch_id IN (${ownBranchValues(db).join(',')})
    ORDER BY day DESC LIMIT ${Number(limit) || TOUCHED_DAYS_PER_CYCLE}`).all();
}

/**
 * F1/F2/F3: ملخص اليوم لكل فرع مملوك — {T, T−1, T−2} دايمًا + لحد 10 أيام ملموسة
 * (مرتجع/تعديل/حذف على يوم قديم). الصف = dashboard-kpis/computeProfitStatement حرفيًا.
 */
async function syncDailyStats(db, shopId) {
  const cursor = takeCursor(db);
  let count = 0;
  try {
    if (!requireRoutes(db, 'syncDailyStats')) return 0;
    const today = localDateStr(new Date());
    const base = [today, addDaysStr(today, -1), addDaysStr(today, -2)];
    const me = myBranchId(db);
    const branches = uploadBranches(db);
    // M3: الأساسي الأول (النهارده لكل فرع، بعدين T−1/T−2 بالتناوب لو الفروع كتير)، والملموس في الباقي
    const today0 = branches.map(b => [b, base[0]]);
    const rest = [];
    for (const d of base.slice(1)) for (const b of branches) rest.push([b, d]);
    const rot = rest.length ? _aggCycle % rest.length : 0;
    const basePairs = [...today0, ...rest.slice(rot), ...rest.slice(0, rot)].slice(0, Math.max(0, _dayBudget));
    const touchedAll = pendingTouchedDays(db, TOUCHED_DAYS_PER_CYCLE);
    const owner = (t) => (Number(t.branch_id) === 0 ? me : Number(t.branch_id));
    const has = new Set(basePairs.map(([b, d]) => `${b}|${d}`));
    const touched = [];
    let room = Math.max(0, _dayBudget - basePairs.length);
    for (const t of touchedAll) {
      if (!branches.includes(owner(t))) continue;
      if (has.has(`${owner(t)}|${t.day}`)) { touched.push(t); continue; }   // اتحسب في الأساسي
      if (room <= 0) continue;                                              // الدورة الجاية
      room--; has.add(`${owner(t)}|${t.day}`); touched.push(t);
    }
    const byBranch = new Map();
    for (const key of has) { const [b, d] = key.split('|'); if (!byBranch.has(+b)) byBranch.set(+b, []); byBranch.get(+b).push(d); }
    const allSt = [], allSu = [];
    for (const b of branches) {
      const days = byBranch.get(b);
      if (!days || !days.length) continue;
      const rows = await computeDayRows(db, shopId, b, days);
      allSt.push(...rows.stats); allSu.push(...rows.summary);
    }
    count = await uploadDayRows(allSt, allSu);
    // اليوم اتعلّم «اتعمل» بس لو مااتلمسش تاني أثناء الرفع (touched_at اتحدّث بعد ما قريناه)
    if (touched.length) {
      const mark = db.prepare('UPDATE sync_touched_days SET done = 1 WHERE branch_id = ? AND day = ? AND touched_at <= ?');
      db.transaction(() => { for (const t of touched) mark.run(t.branch_id, t.day, t.touched_at); })();
      _cycleUploads += touched.length;   // الأيام الملموسة = تغيير (syncKpis)
    }
    updateSyncState(db, 'daily_stats', count, null, cursor);
    if (count) log(`Synced ${count} daily stats/summary rows (${touched.length} touched days)`);
  } catch (err) {
    updateSyncState(db, 'daily_stats', 0, err.message);
    recordError('syncDailyStats', err);
  }
  return count;
}

// 🔁 للتوافق: sales_summary بقى بيترفع مع syncDailyStats لنفس الأيام (نفس الدورة)
async function updateSalesSummary() { return 0; }

// ═══════════════════════════════════════════════════════════════════
// ⏳ F3: backfill مرة واحدة للتاريخ القديم — مقنّن (قرار المايسترو 2026-11-05)
// ═══════════════════════════════════════════════════════════════════
// حالة في sync_state: '__p1_first_run' (synced_count = أول تشغيل ms) و'__backfill'
// (last_sync_at = cursor يوم؛ '1970-01-01' = خلص). بيبدأ بعد jitter = hash(SHOP_ID) % 180
// دقيقة من أول تشغيل (716 محل مايبدأوش مع بعض)، وكل 3 دورات ومفيش أيام ملموسة معلّقة:
// 10 أيام (cursor → cursor−9) لكل فرع مملوك في upsert واحد لكل جدول، والأيام الفاضية
// مابتترفعش. بيقف عند أقدم حركة محلية.
function stateRow(db, key) {
  try { return db.prepare('SELECT * FROM sync_state WHERE table_name = ?').get(key) || null; } catch (_) { return null; }
}
function setStateRow(db, key, lastSyncAt, lastError, syncedCount) {
  try {
    db.prepare(`INSERT INTO sync_state (table_name, last_sync_at, last_success_at, last_error, synced_count)
      VALUES (?, ?, datetime('now','localtime'), ?, ?)
      ON CONFLICT(table_name) DO UPDATE SET last_sync_at = excluded.last_sync_at,
        last_success_at = excluded.last_success_at, last_error = excluded.last_error, synced_count = excluded.synced_count`)
      .run(key, lastSyncAt == null ? '' : String(lastSyncAt), lastError == null ? null : String(lastError), Number(syncedCount) || 0);
  } catch (e) { recordError('setStateRow', e); }
}

// 🖥️ أول تشغيل 4.1.0 **لكل جهاز** (مراجعة Fable C1-5): الصف في sync_state (محلي — مش settings
// اللي بتتزامن بين الفروع) ومختوم بهوية الجهاز + فرعه (last_error = "<بصمة>|b<فرع>"). قاعدة
// اتنسخت على جهاز تاني (نسخة احتياطية/استنساخ) أو جهاز اتربط بفرع تاني → الساعة تبدأ من جديد
// (7 أيام قبل أي فحص أشباح، وjitter الـbackfill). أقدم قيمة شافتها القاعدة بتتحفظ في
// '__p1_first_run_db' — دي «من إمتى الـtombstones موجودة» (معيار وقت الشبح: الأقدم = الأضيق).
function deviceBinding(db) {
  let machine = 'local';
  try {
    const raw = mobileBridge && mobileBridge.getMachineId ? mobileBridge.getMachineId() : null;
    if (raw) machine = 'm' + require('crypto').createHash('sha256').update(String(raw)).digest('hex').slice(0, 16);
  } catch (_) { /* بصمة مش متاحة → 'local' */ }
  return `${machine}|b${myBranchId(db)}`;
}

function firstRunMs(db) {
  const bind = deviceBinding(db);
  const r = stateRow(db, '__p1_first_run');
  const prev = r && Number(r.synced_count) > 0 ? Number(r.synced_count) : 0;
  if (prev && (r.last_error === bind || !r.last_error)) {
    if (!r.last_error) setStateRow(db, '__p1_first_run', r.last_sync_at, bind, prev);   // صف T1 قديم → اختمه
    return prev;
  }
  const now = Date.now();
  if (prev) {
    const dbRow = stateRow(db, '__p1_first_run_db');
    const dbPrev = dbRow && Number(dbRow.synced_count) > 0 ? Number(dbRow.synced_count) : prev;
    const oldest = Math.min(dbPrev, prev);
    setStateRow(db, '__p1_first_run_db', localDateTimeStr(new Date(oldest)), null, oldest);
    log(`🖥️ أول تشغيل 4.1.0 اتصفّر: القاعدة دي على جهاز/فرع جديد (${r.last_error} → ${bind})`);
  }
  setStateRow(db, '__p1_first_run', localDateTimeStr(new Date(now)), bind, now);
  return now;
}

/** من إمتى القاعدة دي بتكتب tombstones لكل حذف (أقدم أول تشغيل 4.1.0 شافته) */
function dbFirstRunMs(db) {
  const own = firstRunMs(db);
  const r = stateRow(db, '__p1_first_run_db');
  return r && Number(r.synced_count) > 0 ? Math.min(Number(r.synced_count), own) : own;
}

function shopHash(s) {
  let h = 5381;
  for (const ch of String(s || '')) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h;
}
function backfillJitterMs() { return (shopHash(SHOP_ID) % BACKFILL_JITTER_MAX_MIN) * 60 * 1000; }

function backfillCursor(db) {
  const r = stateRow(db, '__backfill');
  return r && DAY_RE.test(r.last_sync_at) ? r.last_sync_at : null;
}

/** أقدم يوم فيه حركة لفروعي (الجداول اللي الملخص بيتحسب منها) */
function oldestActivityDay(db) {
  const own = (a) => ownRowsWhere(db, a);
  const r = db.prepare(`SELECT MIN(d) AS d FROM (
      SELECT MIN(date(created_at)) AS d FROM sales WHERE ${own('')}
      UNION ALL SELECT MIN(date(created_at)) FROM accessory_movements WHERE ${own('')}
      UNION ALL SELECT MIN(date(created_at)) FROM repair_parts_pos_sales WHERE ${own('')}
      UNION ALL SELECT MIN(date(created_at)) FROM repair_payments WHERE ${own('')}
      UNION ALL SELECT MIN(date(created_at)) FROM safe_transactions WHERE ${own('')}
    ) WHERE d IS NOT NULL`).get();
  return (r && r.d) || null;
}

async function syncBackfill(db, shopId) {
  let count = 0;
  try {
    if (!routeCaller(db)) return 0;
    let cursor = backfillCursor(db);
    if (cursor === '1970-01-01') return 0;                       // خلص
    const started = firstRunMs(db);
    if (Date.now() - started < backfillJitterMs()) return 0;     // لسه في الـjitter
    if (_aggCycle % BACKFILL_EVERY_CYCLES !== 0) return 0;      // كل 3 دورات
    if (pendingTouchedDays(db, 1).length) return 0;              // الملموس الأول
    const today = localDateStr(new Date());
    if (!cursor) cursor = addDaysStr(today, -3);
    const oldest = oldestActivityDay(db);
    if (!oldest || cursor < oldest) { setStateRow(db, '__backfill', '1970-01-01', 'done', 0); return 0; }

    // M3: اللي فاضل من سقف الدورة بعد الأيام الأساسية/الملموسة، متقسّم على الفروع
    const branches = uploadBranches(db);
    const perRun = Math.min(BACKFILL_DAYS_PER_RUN, Math.floor(Math.max(0, _dayBudget) / Math.max(1, branches.length)));
    if (perRun < 1) return 0;
    const days = [];
    for (let i = 0; i < perRun; i++) {
      const d = addDaysStr(cursor, -i);
      if (d < oldest) break;
      days.push(d);
    }
    const allSt = [], allSu = [];
    for (const b of branches) {
      const rows = await computeDayRows(db, shopId, b, days);
      // H1 (مراجعة Fable): حتى اليوم الفاضي بيترفع (صف أصفار بـ calc_version) — وإلا صف قديم
      // بالمعادلة القديمة (ديسكتوب < 4.1.0) كان هيفضل في السحابة بأرقام غلط
      allSt.push(...rows.stats); allSu.push(...rows.summary);
    }
    count = await uploadDayRows(allSt, allSu);
    const next = addDaysStr(days[days.length - 1], -1);
    const doneNow = next < oldest;
    setStateRow(db, '__backfill', doneNow ? '1970-01-01' : next, doneNow ? 'done' : null, count);
    _lastBackfillCycle = _aggCycle;
    log(`⏳ Backfill ${days[0]} → ${days[days.length - 1]}: ${count} rows${doneNow ? ' (خلص)' : ''}`);
  } catch (err) {
    recordError('syncBackfill', err);
  }
  return count;
}
let _lastBackfillCycle = -1;

async function updateInventorySnapshot(db, shopId) {
  const cursor = takeCursor(db);
  let count = 0;
  try {
    // F11: wall-clock زي باقي الأعمدة (كان toISOString = UTC)
    const now = localDateTimeStr(new Date());
    const own = ownRowsWhere(db, '');

    // 🌿 S4: لقطة لفروعي بس (كانت لكل الفروع من أي جهاز — آخر واحد يكسب)
    const snapshots = new Map();
    const snapFor = (b) => {
      const key = b || 0;
      if (!snapshots.has(key)) {
        snapshots.set(key, {
          shop_id: shopId,
          branch_id: key,
          snapshot_at: now,
          total_devices: 0, available_devices: 0, sold_devices: 0,
          device_inventory_cost: 0, device_inventory_value: 0,
          accessory_sku_count: 0, accessory_total_qty: 0,
          accessory_inventory_cost: 0, accessory_inventory_value: 0,
          low_stock_accessories: 0,
        });
      }
      return snapshots.get(key);
    };
    for (const b of uploadBranches(db)) snapFor(b);

    // Device inventory summary by status
    for (const s of db.prepare(`
      SELECT COALESCE(branch_id, 0) as b, status, COUNT(*) as count,
        COALESCE(SUM(purchase_cost), 0) as total_cost,
        COALESCE(SUM(expected_price), 0) as total_expected
      FROM devices WHERE ${own}
      GROUP BY COALESCE(branch_id, 0), status
    `).all()) {
      const snap = snapFor(s.b);
      snap.total_devices += s.count;
      // الحالة الفعلية في devices هي 'in_stock' وليست 'available' (راجع db.js)
      if (s.status === 'in_stock') {
        snap.available_devices += s.count;
        snap.device_inventory_cost += s.total_cost;
        snap.device_inventory_value += s.total_expected;
      } else if (s.status === 'sold') {
        snap.sold_devices += s.count;
      }
    }

    // Accessory inventory summary
    for (const a of db.prepare(`
      SELECT COALESCE(branch_id, 0) as b,
        COALESCE(SUM(quantity), 0) as total_qty,
        COALESCE(SUM(quantity * purchase_price), 0) as total_cost,
        COALESCE(SUM(quantity * sell_price), 0) as total_value,
        COUNT(*) as sku_count
      FROM accessories WHERE quantity > 0 AND ${own}
      GROUP BY COALESCE(branch_id, 0)
    `).all()) {
      const snap = snapFor(a.b);
      snap.accessory_sku_count += a.sku_count;
      snap.accessory_total_qty += a.total_qty;
      snap.accessory_inventory_cost += a.total_cost;
      snap.accessory_inventory_value += a.total_value;
    }

    // Low stock accessories
    for (const l of db.prepare(`
      SELECT COALESCE(branch_id, 0) as b, COUNT(*) as count
      FROM accessories WHERE quantity <= min_stock AND quantity > 0 AND ${own}
      GROUP BY COALESCE(branch_id, 0)
    `).all()) snapFor(l.b).low_stock_accessories += l.count;

    // 🚦 اللقطة بتتغيّر بالوقت بس لو الأرقام ماتغيّرتش → مانرفعش
    const rows = [...snapshots.values()];
    const key = (r) => String(r.branch_id);
    const strip = (r) => { const { snapshot_at, ...rest } = r; return rest; };
    const changed = rows.filter(r => _lastUploaded.get(`snapshot|${key(r)}`) !== JSON.stringify(strip(r)));
    if (changed.length) {
      count = await upsertToSupabase('inventory_snapshot', changed, 'shop_id,branch_id');
      for (const r of changed) _lastUploaded.set(`snapshot|${key(r)}`, JSON.stringify(strip(r)));
    }
    updateSyncState(db, 'inventory_snapshot', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'inventory_snapshot', 0, err.message);
    recordError('updateInventorySnapshot', err);
  }
  return count;
}

// ═══════════════════════════════════════════════════════════════════
// 📊 P1 (2): sync_kpis — صف لكل فرع مملوك، أرقام شاشات الديسكتوب جاهزة للموبايل
// ═══════════════════════════════════════════════════════════════════
// بيتحسب لو: الدورة رفعت حاجة / مسحت شاهد / عملت أيام ملموسة، أو اليوم اتغيّر،
// أو عدّت KPI_HEARTBEAT_EVERY دورات (نبض). بيترفع لو الأرقام اتغيّرت (hash من غير
// حقول النبض) وعدّى ≥ 5 دقايق من آخر رفع، أو النبض مستحق، أو اليوم اتغيّر.
const _kpiState = new Map();   // branch → { hash, uploadedAtMs, cyclesSince, date, dirty }
// M5 (مراجعة Fable): skipped_rows/pending_tombstones/touched_days_pending بقوا في الـhash (تغيّرهم
// بيترفع في وقته — الموبايل بيعرض تحذير عليهم)، والباقي نبض بس
const KPI_PULSE_FIELDS = ['computed_at', 'last_sync_ok_at', 'last_full_sync_at', 'sync_errors_24h', 'backfill_cursor'];
let _lastSyncOkAt = null;
let _lastFullSyncAt = null;

function desktopVersion() {
  try { return require('./package.json').version || '0.0.0'; } catch (_) { return '0.0.0'; }
}

function breakdownOf(k) {
  const pick = (o) => (o && typeof o === 'object' ? o : {});
  return {
    sales: pick(k.sales), accessories: pick(k.accessories), repair_parts: pick(k.repair_parts),
    repairs: pick(k.repairs), purchases: pick(k.purchases), cash: pick(k.cash),
    transfers: pick(k.transfers), expenses: pick(k.expenses),
  };
}

function countOf(db, sql) {
  try { return Number((db.prepare(sql).get() || {}).n) || 0; } catch (_) { return 0; }
}

// ⏱️ MEDIUM-2 (قياس tools/perf/synthetic-large-db.js — 100k جهاز/20k عميل/سنتين): أغلى نداءين
// متزامنين في الدورة هما clients?stats (≈630 ms) وdashboard-kpis من أول الشهر (≈110 ms).
// الاتنين أرقام «بطيئة التغيّر» على الموبايل (مديونيات العملاء، الشهر لحد دلوقتي)، فبيتحسبوا
// مرة كل 15 دقيقة بالكتير لكل فرع (والنهارده/الخزنة/الدرج/المخزون كل دورة زي ما هم)،
// و«مزامنة كاملة» بتفضّي الكاش. وبين كل نداء والتاني بنسيب الـevent loop للواجهة.
const KPI_SLOW_TTL_MS = 15 * 60 * 1000;
const _kpiSlowCache = new Map();   // `${branch}|${label}` → { at, key, data }
async function slowRoute(db, b, label, route, cacheKey) {
  const k = `${b}|${label}`;
  const hit = _kpiSlowCache.get(k);
  if (hit && hit.key === cacheKey && Date.now() - hit.at < KPI_SLOW_TTL_MS) return hit.data;
  const data = await getRoute(db, route);
  _kpiSlowCache.set(k, { at: Date.now(), key: cacheKey, data });
  return data;
}

async function computeKpiRow(db, shopId, branchId) {
  const b = Number(branchId);
  const now = new Date();
  const today = localDateStr(now);
  const m1 = today.slice(0, 8) + '01';
  const q = `branch_scope=${b}`;
  const kT = await getRoute(db, `dashboard-kpis?from=${today}&to=${today}&${q}`);
  await yieldToUI();
  const kM = await slowRoute(db, b, 'kpis_mtd', `dashboard-kpis?from=${m1}&to=${today}&${q}`, today);
  await yieldToUI();
  const safe = await getRoute(db, `safe-balance?${q}`);
  const cis = await getRoute(db, `cash-in-shop?${q}`);
  await yieldToUI();
  const cl = await slowRoute(db, b, 'clients_stats', `clients?stats=true&${q}`, today);
  await yieldToUI();
  const sp = await getRoute(db, `suppliers?page=1&pageSize=1&${q}`);
  const whRes = await getRoute(db, `warehouses?${q}`);
  const wh = Array.isArray(whRes) ? whRes : ((whRes && whRes.warehouses) || []);
  await yieldToUI();
  const inv = await getRoute(db, `inventory-stats?${q}`);

  let invValue = 0, devCost = 0, accCost = 0, partsCost = 0;
  for (const w of Array.isArray(wh) ? wh : []) {
    const v = Number(w.total_value) || 0;
    invValue += v;
    if (w.type === 'devices') devCost += v;
    else if (w.type === 'accessories') accCost += v;
    else if (w.type === 'repair_parts' || w.storage_type === 'spare_parts') partsCost += v;
  }
  const spStats = (sp && sp.stats) || {};
  // عدّات (مش فلوس) — نفس شروط شاشات المخزون/الصيانة للفرع
  const BR = `branch_id = ${b}`;
  const pendingTomb = countOf(db, 'SELECT COUNT(*) AS n FROM pending_supabase_deletes');
  const skipped = hasTable(db, 'sync_skipped_rows') ? countOf(db, 'SELECT COUNT(*) AS n FROM sync_skipped_rows WHERE resolved_at IS NULL') : 0;
  const touchedPending = hasTable(db, 'sync_touched_days') ? countOf(db, `SELECT COUNT(*) AS n FROM sync_touched_days WHERE done = 0 AND branch_id IN (${b}${b === myBranchId(db) && isHqDevice(db) ? ',0' : ''})`) : 0;
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  return {
    shop_id: shopId,
    branch_id: b,
    computed_at: localDateTimeStr(now),
    computed_date: today,
    desktop_version: desktopVersion(),
    calc_version: CALC_VERSION,
    safe_balance: r2m(safe.balance),
    safe_by_wallet: (Array.isArray(safe.wallets) ? safe.wallets : []).map(w => ({
      id: w.id, name: w.name, type: w.type, balance: r2m(w.balance), is_default: !!w.is_default,
    })),
    drawer_balance: r2m(cis.drawer_balance),
    drawer_since: cis.drawer_since || null,
    cash_in_shop: r2m(cis.total),
    today_sales: r2m(kT.totals.revenue), today_profit: r2m(kT.totals.profit),
    today_gross_profit: r2m(kT.totals.gross_profit), today_count: Number(kT.totals.count) || 0,
    today_breakdown: breakdownOf(kT),
    month_sales: r2m(kM.totals.revenue), month_profit: r2m(kM.totals.profit),
    month_gross_profit: r2m(kM.totals.gross_profit), month_count: Number(kM.totals.count) || 0,
    month_breakdown: breakdownOf(kM),
    clients_debt: r2m(cl.total_debt), clients_credit: r2m(cl.total_credit), clients_count: Number(cl.total_clients) || 0,
    suppliers_debt: r2m(spStats.total_debt), suppliers_credit: r2m(spStats.total_credit), suppliers_count: Number(spStats.total_suppliers) || 0,
    inventory_value: r2m(invValue),
    inventory_devices_cost: r2m(devCost), inventory_accessories_cost: r2m(accCost), inventory_parts_cost: r2m(partsCost),
    in_stock_devices: Number(inv && inv.count) || 0,
    total_devices: countOf(db, `SELECT COUNT(*) AS n FROM devices WHERE ${BR}`),
    accessories_count: countOf(db, `SELECT COUNT(*) AS n FROM accessories WHERE ${BR} AND COALESCE(is_active, 1) = 1`),
    accessories_below_min: countOf(db, `SELECT COUNT(*) AS n FROM accessories WHERE ${BR} AND COALESCE(is_active, 1) = 1 AND quantity <= COALESCE(min_stock, 5)`),
    repair_parts_count: countOf(db, `SELECT COUNT(*) AS n FROM repair_parts WHERE ${BR}`),
    open_repairs: countOf(db, `SELECT COUNT(*) AS n FROM repair_tickets WHERE ${BR} AND status NOT IN ('delivered','cancelled','refunded')`),
    ready_repairs: countOf(db, `SELECT COUNT(*) AS n FROM repair_tickets WHERE ${BR} AND status = 'ready'`),
    last_sync_ok_at: _lastSyncOkAt,
    last_full_sync_at: _lastFullSyncAt,
    sync_errors_24h: _errorTimes.filter(t => t >= dayAgo).length,
    pending_tombstones: pendingTomb,
    skipped_rows: skipped,
    touched_days_pending: touchedPending,
    backfill_cursor: backfillCursor(db),
    // H2: صف الإدارة بس — فروع نشطة من غير ديسكتوب مربوط ومش بترفعها الإدارة (الموبايل يعرض بانر)
    stale_branches: b === myBranchId(db) && isHqDevice(db) ? staleBranches(db) : null,
  };
}

function kpiHash(row) {
  const o = { ...row };
  for (const f of KPI_PULSE_FIELDS) delete o[f];
  return require('crypto').createHash('sha1').update(JSON.stringify(o)).digest('hex');
}

/** @param changed الدورة دي غيّرت حاجة (رفع/حذف/أيام ملموسة) */
async function syncKpis(db, shopId, changed) {
  let uploaded = 0;
  try {
    if (cloudNotDeployed.gate.blocked('sync_kpis')) return 0; // MEDIUM-1: مانحسبش أرقام مش هتترفع
    if (!requireRoutes(db, 'syncKpis')) return 0;
    const today = localDateStr(new Date());
    for (const b of uploadBranches(db)) {
      const st = _kpiState.get(b) || { hash: null, uploadedAtMs: 0, cyclesSince: 0, date: null, dirty: false };
      _kpiState.set(b, st);
      st.cyclesSince++;
      const dateChanged = st.date !== today;
      const heartbeat = st.cyclesSince >= KPI_HEARTBEAT_EVERY;
      const gapOk = !st.uploadedAtMs || (Date.now() - st.uploadedAtMs) >= KPI_MIN_UPLOAD_GAP_MS;
      if (st.hash && !changed && !dateChanged && !heartbeat && !(st.dirty && gapOk)) continue;   // رخيص: مفيش حساب

      const row = await computeKpiRow(db, shopId, b);
      const hash = kpiHash(row);
      try {
        db.prepare(`INSERT INTO sync_kpis_local (branch_id, row_json, row_hash, computed_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(branch_id) DO UPDATE SET row_json = excluded.row_json, row_hash = excluded.row_hash, computed_at = excluded.computed_at`)
          .run(b, JSON.stringify(row), hash, row.computed_at);
      } catch (_) { /* قبل Migration 183 */ }

      const differs = hash !== st.hash;
      if (!(dateChanged || heartbeat || !st.hash || (differs && gapOk))) {
        if (differs) st.dirty = true;   // يترفع أول ما فترة الـ5 دقايق تعدّي
        continue;
      }
      await upsertToSupabase('sync_kpis', [row], 'shop_id,branch_id');
      Object.assign(st, { hash, uploadedAtMs: Date.now(), cyclesSince: 0, date: today, dirty: false });
      try { db.prepare("UPDATE sync_kpis_local SET uploaded_at = datetime('now','localtime') WHERE branch_id = ?").run(b); } catch (_) {}
      uploaded++;
    }
  } catch (err) {
    recordError('syncKpis', err);
  }
  return uploaded;
}

// ═══════════════════════════════════════════════════════════════════
// 👻 P1 (3.11): الصفوف الشبح القديمة — اتمسحت محليًا قبل 4.1.0 ومالهاش شاهد
// ═══════════════════════════════════════════════════════════════════
// قرار أسامة (2026-11-05) + مراجعة Fable (C1): الحذف من السحابة **لا رجعة فيه**، فالمسح
// على مرحلتين وبشروط ضيقة جدًا:
//   • المرحلة 1 «العدّ» (من غير أي حذف): زرار «نضّف السحابة» (إعداد syncCloudCleanupRequestedAt)
//     بيعدّ ويخزّن في sync_state، والإعدادات بتعرض «لقينا N صف قديم» + زرار تأكيد تاني.
//   • المرحلة 2 «الحذف»: بس بعد التأكيد التاني (syncCloudCleanupConfirmedAt = نفس وقت الطلب)،
//     ≤ 300/دورة عبر طابور D1. التلقائي (بعد 30 يوم من أول تشغيل، بالليل بس) بيعدّ الأول
//     ويسجّل العدّ في اللوج، وبعدين يمسح.
//   • صف السحابة **شبح** بس لو كل ده: branch_id ∈ uploadBranches (أو 0 في محل بفرع واحد)،
//     والـid في نطاق مفاتيح بيولّده الجهاز ده (نطاق 0 بس لو المحل فرع واحد نشط)، ومالوش أي
//     صف محلي بنفس الـid، ووقت كتابته في السحابة (ts) أقدم من أول تشغيل 4.1.0 بيوم على الأقل
//     (صف اتكتب بعد ما الـtombstones بقت موجودة مستحيل يكون شبح قديم).
//   • حارسين بيوقفوا من غير حذف: ids أحدث من آخر رقم اتولّد محليًا (نسخة قديمة اتسترجعت)،
//     و> 50% من صفوف الجهاز في السحابة مالهاش مقابل محلي. وفي الحذف: لقينا أكتر من اللي اتعدّ.
//   • مفيش فحص خالص على جهاز أول تشغيله 4.1.0 أقل من 7 أيام، أو لسه ماخلّصش full sync
//     ناجح، أو مزامنة الفروع (الانضمام/السحب) لسه ماخلصتش.
//   • بروكسي قديم (404/400 أو رد من غير صفوف) → الحالة 'unsupported' ووقف، ومش خطأ مزامنة.
const GHOST_TABLES = Object.freeze([
  ['sync_sales', 'sales'], ['sync_cash_ledger', 'cash_ledger'], ['sync_safe_transactions', 'safe_transactions'],
  ['sync_supplier_transactions', 'supplier_transactions'], ['sync_purchases', 'purchases'],
  ['sync_purchase_invoices', 'purchase_invoices'], ['sync_accessory_sales', 'accessory_movements'],
  ['sync_parts_sales', 'repair_parts_pos_sales'], ['sync_employee_attendance', 'employee_attendance'],
  ['sync_client_adjustments', 'client_adjustments'], ['sync_repair_tickets', 'repair_tickets'],
]);
const GHOST_PAGE = 2000;
const GHOST_MAX_PER_CYCLE = 300;
const GHOST_GUARD_RATIO = 0.5;
const GHOST_EVERY_CYCLES = 10;
const GHOST_AUTO_AFTER_MS = 30 * 24 * 3600 * 1000;
const GHOST_MIN_AGE_MS = 7 * 24 * 3600 * 1000;      // الجهاز لازم يكون على 4.1.0 من أسبوع
const GHOST_TS_MARGIN_MS = 24 * 3600 * 1000;         // هامش ساعة الجهاز/المنطقة الزمنية
const GHOST_QUEUE_MAX = 600;     // طابور الحذف مليان → استنى المرسل يصرّف
// الجداول اللي مالهاش synced_at على السحابة (SYNC_IDS_TS_COLUMN = created_at: نص wall متخزّن كـ UTC)
const GHOST_CREATED_AT_TABLES = new Set(['sync_supplier_transactions', 'sync_purchase_invoices', 'sync_client_adjustments']);
const GHOST_PHASES = new Set(['counting', 'counted', 'deleting', 'finished', 'unsupported']);

function isNightHour(d) { const h = d.getHours(); return h < 8 || h >= 22; }

function activeBranchCount(db) {
  try { return Number(db.prepare('SELECT COUNT(*) AS n FROM branches WHERE is_active = 1').get().n) || 1; }
  catch (_) { return 1; }
}

/** ليه الفحص ممنوع دلوقتي على الجهاز ده (null = مسموح) */
function ghostBlockedReason(db) {
  const first = firstRunMs(db);
  if (Date.now() - first < GHOST_MIN_AGE_MS) return 'too_new';
  const full = stateRow(db, '__p1_full_ok');
  if (!full || !(Number(full.synced_count) >= first)) return 'initial_sync';
  try {
    const sc = db.prepare('SELECT sync_enabled, last_pulled_seq FROM sync_control WHERE id = 1').get();
    if (sc && Number(sc.sync_enabled)) {
      if (!Number(sc.last_pulled_seq)) return 'branch_sync';
      if (hasTable(db, 'sync_outbox')) {
        const stuck = db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL AND changed_at < datetime('now','localtime','-10 minutes')").get();
        if (stuck && Number(stuck.n)) return 'branch_sync';
      }
    }
  } catch (_) { /* قبل الفروع */ }
  return null;
}

function ghostSetting(db, key) {
  try { const v = _ctx.readSetting(key, db); return v == null || v === '' ? null : String(v); } catch (_) { return null; }
}

function resetGhostScan(db) {
  try {
    db.prepare("DELETE FROM sync_state WHERE substr(table_name, 1, 13) = '__ghost_sync_' OR substr(table_name, 1, 14) = '__ghost_count_'").run();
  } catch (_) {}
}

/** الطلب الحالي: { key, mode: 'manual'|'auto', phase } أو null */
function ghostRequest(db) {
  const requested = ghostSetting(db, 'syncCloudCleanupRequestedAt');
  let st = stateRow(db, '__ghost_request');
  if (requested && (!st || st.last_sync_at !== requested)) {
    // طلب جديد من الزرار → عدّ من الأول لكل الجداول
    resetGhostScan(db);
    setStateRow(db, '__ghost_request', requested, 'counting', 0);
    return { key: requested, mode: 'manual', phase: 'counting' };
  }
  if (st && st.last_sync_at && st.last_sync_at !== 'auto') {
    let phase = st.last_error;
    if (!GHOST_PHASES.has(phase)) {                 // حالة T1 القديمة ('manual') → عدّ من الأول
      resetGhostScan(db);
      phase = 'counting';
      setStateRow(db, '__ghost_request', st.last_sync_at, phase, 0);
    }
    return { key: st.last_sync_at, mode: 'manual', phase };
  }
  if (Date.now() - firstRunMs(db) >= GHOST_AUTO_AFTER_MS && backfillCursor(db) === '1970-01-01') {
    if (!st) { resetGhostScan(db); setStateRow(db, '__ghost_request', 'auto', 'counting', 0); st = stateRow(db, '__ghost_request'); }
    return { key: 'auto', mode: 'auto', phase: GHOST_PHASES.has(st && st.last_error) ? st.last_error : 'counting' };
  }
  return null;
}

function setGhostPhase(db, phase, total) {
  const st = stateRow(db, '__ghost_request');
  setStateRow(db, '__ghost_request', st ? st.last_sync_at : '', phase, total == null ? (st ? st.synced_count : 0) : total);
}

/** وقت الكتابة في السحابة (ms) — synced_at instant، وcreated_at نص wall متخزّن كـ UTC → أرقامه بالتوقيت المحلي */
function ghostTsMs(cloud, ts) {
  if (ts == null || ts === '') return null;
  const s = String(ts);
  if (GHOST_CREATED_AT_TABLES.has(cloud)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

/** صفحة واحدة من /api/sync-ids + الحكم على كل صف (من غير أي كتابة) */
async function ghostScanPage(db, cloud, local, after) {
  const res = await transport.syncIds(cloud, after, GHOST_PAGE);
  if (!res || Array.isArray(res) || res.legacy || !Array.isArray(res.rows)) {
    const e = new Error('sync-ids قديم (ids من غير branch_id/وقت)'); e.status = 400; e.legacy = true; throw e;
  }
  const rows = res.rows.filter(r => Number(r.local_id) > after).sort((a, b) => a.local_id - b.local_id);
  if (!rows.length) return { empty: true };

  const { blockOwner, BRANCH_ID_BLOCK } = require('./db/schema');
  const me = myBranchId(db);
  const mine = new Set(uploadBranches(db));
  const single = activeBranchCount(db) === 1;
  const cutoff = dbFirstRunMs(db) - GHOST_TS_MARGIN_MS;
  // صفوف الجهاز ده في السحابة: فرعه (أو 0 في محل فرع واحد) + نطاق مفاتيح بيولّده هو
  const own = rows.filter(r => {
    const blk = Math.floor(r.local_id / BRANCH_ID_BLOCK);
    if (blk === 0 ? !single : blockOwner(blk) !== me) return false;
    if (r.branch_id == null) return false;
    return r.branch_id === 0 ? single : mine.has(r.branch_id);
  });
  const ownIds = own.map(r => r.local_id);
  const present = new Set(ownIds.length ? db.prepare(`SELECT id FROM ${local} WHERE id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ownIds)).map(r => r.id) : []);
  // أعلى id الجهاز ده عمره ولّده في النطاق (AUTOINCREMENT مابيعيدش رقم). id أعلى منه = صف
  // القاعدة دي عمرها ما شافته (نسخة قديمة اتسترجعت) → مش شبح، والحارس بيقف.
  let seq = 0;
  try { seq = Number((db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(local) || {}).seq) || 0; } catch (_) {}
  const limits = new Map();
  const limitOf = (id) => {
    const blk = Math.floor(id / BRANCH_ID_BLOCK);
    if (!limits.has(blk)) {
      const lo = blk * BRANCH_ID_BLOCK, hi = lo + BRANCH_ID_BLOCK;
      const mx = Number((db.prepare(`SELECT MAX(id) AS m FROM ${local} WHERE id >= ? AND id < ?`).get(lo, hi) || {}).m) || 0;
      limits.set(blk, Math.max(mx, seq >= lo && seq < hi ? seq : 0));
    }
    return limits.get(blk);
  };
  const missing = own.filter(r => !present.has(r.local_id));
  const future = missing.filter(r => r.local_id > limitOf(r.local_id));
  const ghosts = missing.filter(r => {
    if (r.local_id > limitOf(r.local_id)) return false;
    const t = ghostTsMs(cloud, r.ts);
    return t != null && t < cutoff;
  }).map(r => r.local_id);
  return { rows, own, missing, future, ghosts, lastId: rows[rows.length - 1].local_id };
}

const parseGhostState = (st) => String((st && st.last_sync_at) || '0:0:0:0').split(':').map(n => Number(n) || 0);

/** حارس مشترك للعدّ والحذف — true = وقف */
function ghostGuardTripped(cloud, page, scanned, missing, saveGuard) {
  if (page.future.length || (missing >= 3 && missing > scanned * GHOST_GUARD_RATIO)) {
    saveGuard();
    recordError('ghost-guard', new Error(page.future.length
      ? `${cloud}: ${page.future.length} صف في السحابة أحدث من آخر رقم اتولّد على الجهاز (نسخة قديمة اتسترجعت؟) — وقفنا من غير حذف`
      : `${cloud}: ${missing} من ${scanned} صف في السحابة مالهمش مقابل محلي — وقفنا من غير حذف`));
    return true;
  }
  return false;
}

/** المرحلة 1: صفحة عدّ واحدة — مفيش أي حذف */
async function ghostCountStep(db, req) {
  const entry = GHOST_TABLES.find(([cloud]) => {
    const st = stateRow(db, `__ghost_count_${cloud}`);
    return !st || (st.last_error !== 'done' && st.last_error !== 'guard');
  });
  if (!entry) {
    let total = 0;
    const parts = [];
    for (const [cloud] of GHOST_TABLES) {
      const st = stateRow(db, `__ghost_count_${cloud}`);
      const g = st && st.last_error === 'done' ? parseGhostState(st)[3] : 0;
      total += g;
      if (g || (st && st.last_error === 'guard')) parts.push(`${cloud}=${st.last_error === 'guard' ? 'guard' : g}`);
    }
    setGhostPhase(db, total > 0 ? 'counted' : 'finished', total);
    log(`👻 عدّ الأشباح (${req.mode}) خلص: ${total} صف قديم${parts.length ? ' — ' + parts.join(', ') : ''}${total && req.mode === 'manual' ? ' — مستني التأكيد التاني' : ''}`);
    return 0;
  }
  const [cloud, local] = entry;
  const key = `__ghost_count_${cloud}`;
  if (!hasTable(db, local)) { setStateRow(db, key, '0:0:0:0', 'done', 0); return 0; }
  const [after, scannedSoFar, missingSoFar, ghostsSoFar] = parseGhostState(stateRow(db, key));
  const save = (cur, sc, mi, gh, flag) => setStateRow(db, key, `${cur}:${sc}:${mi}:${gh}`, flag, gh);
  const page = await ghostScanPage(db, cloud, local, after);
  if (page.empty) { save(after, scannedSoFar, missingSoFar, ghostsSoFar, 'done'); return 0; }
  const scanned = scannedSoFar + page.own.length;
  const missing = missingSoFar + page.missing.length;
  if (ghostGuardTripped(cloud, page, scanned, missing, () => save(after, scannedSoFar, missingSoFar, ghostsSoFar, 'guard'))) return 0;
  // صفحة أقصر من المطلوب = آخر الجدول (البروكسي بيجمّع لحد الـlimit)
  save(page.lastId, scanned, missing, ghostsSoFar + page.ghosts.length, page.rows.length < GHOST_PAGE ? 'done' : null);
  return 0;
}

/** المرحلة 2: الحذف بعد التأكيد — نفس المعايير + مايزيدش عن اللي اتعدّ */
async function ghostDeleteStep(db, req) {
  let queued = 0;
  if (countOf(db, 'SELECT COUNT(*) AS n FROM pending_supabase_deletes') >= GHOST_QUEUE_MAX) return 0;
  let entry, countedGhosts = 0;
  for (;;) {
    entry = GHOST_TABLES.find(([cloud]) => {
      const st = stateRow(db, `__ghost_sync_${cloud}`);
      return !st || (st.last_error !== 'done' && st.last_error !== 'guard');
    });
    if (!entry) { setGhostPhase(db, 'finished'); log(`👻 مسح الأشباح (${req.mode}) خلص`); return 0; }
    const counted = stateRow(db, `__ghost_count_${entry[0]}`);
    countedGhosts = counted && counted.last_error === 'done' ? parseGhostState(counted)[3] : 0;
    if (counted && counted.last_error === 'done' && countedGhosts > 0 && hasTable(db, entry[1])) break;
    // جدول مالقيناش فيه أشباح في العدّ (أو الحارس وقفه) → مفيش ولا نداء
    setStateRow(db, `__ghost_sync_${entry[0]}`, '0:0:0:0', counted && counted.last_error === 'guard' ? 'guard' : 'done', 0);
  }
  const [cloud, local] = entry;
  const key = `__ghost_sync_${cloud}`;
  const [after, scannedSoFar, missingSoFar, ghostsSoFar] = parseGhostState(stateRow(db, key));
  const save = (cur, sc, mi, gh, flag) => setStateRow(db, key, `${cur}:${sc}:${mi}:${gh}`, flag, gh);
  const page = await ghostScanPage(db, cloud, local, after);
  if (page.empty) { save(after, scannedSoFar, missingSoFar, ghostsSoFar, 'done'); return 0; }
  const scanned = scannedSoFar + page.own.length;
  const missing = missingSoFar + page.missing.length;
  if (ghostGuardTripped(cloud, page, scanned, missing, () => save(after, scannedSoFar, missingSoFar, ghostsSoFar, 'guard'))) return 0;
  const ghosts = page.ghosts;
  const take = ghosts.slice(0, GHOST_MAX_PER_CYCLE);
  if (ghostsSoFar + take.length > countedGhosts) {
    save(after, scannedSoFar, missingSoFar, ghostsSoFar, 'guard');
    recordError('ghost-guard', new Error(`${cloud}: الأشباح زادت عن اللي اتعدّ (${ghostsSoFar + take.length} > ${countedGhosts}) — وقفنا من غير حذف`));
    return 0;
  }
  let cursorId = page.lastId;
  let scannedNow = scanned, missingNow = missing;
  if (ghosts.length > take.length) {
    cursorId = ghosts[take.length] - 1;   // نكمّل من أول شبح مااتحطش
    scannedNow = scannedSoFar + page.own.filter(r => r.local_id <= cursorId).length;
    missingNow = missingSoFar + page.missing.filter(r => r.local_id <= cursorId).length;
  }
  if (take.length) {
    const ins = db.prepare('INSERT OR IGNORE INTO pending_supabase_deletes (table_name, local_id) VALUES (?, ?)');
    db.transaction(() => { for (const id of take) queued += ins.run(cloud, id).changes; })();
  }
  save(cursorId, scannedNow, missingNow, ghostsSoFar + take.length, cursorId === page.lastId && page.rows.length < GHOST_PAGE ? 'done' : null);
  if (queued) log(`👻 ${cloud}: ${queued} صف شبح اتحط في طابور الحذف (${req.mode})`);
  return queued;
}

async function reconcileGhostRows(db) {
  let queued = 0;
  try {
    if (!transport.syncIds) return 0;
    const req = ghostRequest(db);
    if (!req || req.phase === 'finished' || req.phase === 'unsupported') return 0;
    if (req.mode === 'auto' && (!isNightHour(new Date()) || _aggCycle % GHOST_EVERY_CYCLES !== 0)) return 0;
    if (_lastBackfillCycle === _aggCycle) return 0;               // مش الاتنين في نفس الدورة
    const blocked = ghostBlockedReason(db);
    setStateRow(db, '__ghost_note', blocked || '', null, 0);
    if (blocked) return 0;
    let phase = req.phase;
    if (phase === 'counted') {
      // اليدوي: التأكيد التاني لازم يبقى لنفس الطلب (وقت الطلب نفسه) — تأكيد قديم مايمسحش عدّ جديد
      if (req.mode === 'manual' && ghostSetting(db, 'syncCloudCleanupConfirmedAt') !== req.key) return 0;
      phase = 'deleting';
      setGhostPhase(db, phase);
      log(`👻 بدأ مسح الأشباح (${req.mode})`);
    }
    if (phase === 'counting') {
      // العدّ مابيكتبش حاجة → لحد 3 صفحات في الدورة (جداول صغيرة/فاضية بتخلص بسرعة)
      for (let i = 0; i < 3 && (stateRow(db, '__ghost_request') || {}).last_error === 'counting'; i++) await ghostCountStep(db, req);
      return 0;
    }
    if (phase === 'deleting') queued = await ghostDeleteStep(db, req);
  } catch (err) {
    // H3: بروكسي أقدم من /api/sync-ids (404) أو جدول مش مسموح/رد قديم (400) → وقف، مش خطأ مزامنة
    if (err && (err.status === 404 || err.status === 400)) {
      setGhostPhase(db, 'unsupported');
      log(`👻 فحص الأشباح مش مدعوم على البروكسي ده (${err.status}: ${err.message}) — وقفنا`);
      return 0;
    }
    recordError('reconcileGhostRows', err);
  }
  return queued;
}

/** حالة «نضّف السحابة» للإعدادات (راوت sync/cloud-accuracy) */
function cloudCleanupStatus(db) {
  const st = stateRow(db, '__ghost_request');
  const note = stateRow(db, '__ghost_note');
  const tables = GHOST_TABLES.map(([cloud]) => {
    const c = stateRow(db, `__ghost_count_${cloud}`);
    const d = stateRow(db, `__ghost_sync_${cloud}`);
    const [, scanned, missing, ghosts] = parseGhostState(c);
    return { table: cloud, scanned, missing, ghosts, count_state: c ? (c.last_error || 'scanning') : null,
      deleted_queued: d ? parseGhostState(d)[3] : 0, delete_state: d ? (d.last_error || 'deleting') : null };
  });
  const first = stateRow(db, '__p1_first_run');
  return {
    request: st ? st.last_sync_at || null : null,
    mode: st ? (st.last_sync_at === 'auto' ? 'auto' : 'manual') : null,
    phase: st ? st.last_error || null : null,
    total: st ? Number(st.synced_count) || 0 : 0,
    confirmed: ghostSetting(db, 'syncCloudCleanupConfirmedAt'),
    blocked: note && note.last_sync_at ? note.last_sync_at : null,
    first_run_at: first ? first.last_sync_at : null,
    pending_deletes: countOf(db, 'SELECT COUNT(*) AS n FROM pending_supabase_deletes'),
    guarded: tables.filter(t => t.count_state === 'guard' || t.delete_state === 'guard').map(t => t.table),
    tables,
  };
}

// ═══════════════════════════════════════════════════════════════════
// Main sync orchestrator
// ═══════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════
// Retry helper with exponential backoff
// ═══════════════════════════════════════════════════════════════════
async function withRetry(fn, name, maxRetries = 2) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < maxRetries) {
        const delay = Math.pow(2, attempt) * 1000; // 1s, 2s
        log(`⚠️ ${name} failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms...`);
        await new Promise(r => setTimeout(r, delay));
      } else {
        recordError(name, err);
        return null; // Return null instead of throwing - error isolation
      }
    }
  }
}

const LOCAL_SYNC_PAGE_SIZE = 500;

async function syncCreatedAtPages(selectPage, prefixParams, pushPage) {
  let cursorAt = null;
  let cursorId = 0;
  let count = 0;
  let pages = 0;

  while (true) {
    const rows = selectPage.all({
      ...prefixParams,
      cursorAt,
      cursorId,
      limit: LOCAL_SYNC_PAGE_SIZE,
    });
    if (rows.length === 0) break;

    pages++;
    count += Number(await pushPage(rows)) || 0;
    const last = rows[rows.length - 1];
    cursorAt = last.created_at;
    cursorId = last.id;
    if (rows.length < LOCAL_SYNC_PAGE_SIZE) break;
  }

  return { count, pages };
}

// مزامنة سجل الهالك/التالف (damaged_items) — سجل توثيقي، إضافة فقط (created_at)
async function syncDamagedItems(db, shopId) {
  const cursor = takeCursor(db);
  const lastSync = getLastSyncTime(db, 'damaged_items');
  let count = 0;
  try {
    const selectPage = db.prepare(`
      SELECT id, item_type, item_name, qty, unit_cost, total_loss,
        reason, warehouse_id, created_by, created_at, branch_id
      FROM damaged_items
      WHERE created_at > @lastSync AND ${ownRowsWhere(db, '')}
        AND (@cursorAt IS NULL OR created_at > @cursorAt OR (created_at = @cursorAt AND id > @cursorId))
      ORDER BY created_at, id
      LIMIT @limit
    `);

    const result = await syncCreatedAtPages(selectPage, { lastSync }, async (rows) => {
      const mapped = rows.map(r => ({
        shop_id: shopId,
        branch_id: r.branch_id || 0,
        local_id: r.id,
        item_type: r.item_type,
        item_name: r.item_name,
        qty: r.qty,
        unit_cost: r.unit_cost,
        total_loss: r.total_loss,
        reason: r.reason,
        warehouse_id: r.warehouse_id,
        created_by: r.created_by,
        created_at: r.created_at,
      }));
      return upsertToSupabase('sync_damaged_items', mapped, 'shop_id,local_id', T(db, 'damaged_items'));
    });

    if (result.pages === 0) return 0;
    count = result.count;
    updateSyncState(db, 'damaged_items', count, null, cursor);
    log(`Synced ${count} damaged items`);
  } catch (err) {
    updateSyncState(db, 'damaged_items', 0, err.message);
    recordError('syncDamagedItems', err);
  }
  return count;
}

// حوافز البائعين: العمولات آخر 62 يوم (نافذة كاملة كل دورة — عشان تقلبات
// الحالة pending→paid عند صرف الراتب، والجدول مالوش updated_at)
async function syncSalesCommissions(db, shopId) {
  const cursor = takeCursor(db);
  let count = 0;
  try {
    const selectPage = db.prepare(`
      SELECT id, employee_id, employee_name, invoice_number, sale_type,
        profit_base, commission_pct, commission_amount, entry_type,
        status, note, created_at, branch_id
      FROM sales_commissions
      WHERE created_at > datetime('now', 'localtime', '-62 days') AND ${ownRowsWhere(db, '')}
        AND (@cursorAt IS NULL OR created_at > @cursorAt OR (created_at = @cursorAt AND id > @cursorId))
      ORDER BY created_at, id
      LIMIT @limit
    `);

    const result = await syncCreatedAtPages(selectPage, {}, async (rows) => {
      const mapped = rows.map(r => ({
        shop_id: shopId,
        branch_id: r.branch_id || 0,
        local_id: r.id,
        employee_id: r.employee_id,
        employee_name: r.employee_name,
        invoice_number: r.invoice_number,
        sale_type: r.sale_type,
        profit_base: r.profit_base,
        commission_pct: r.commission_pct,
        commission_amount: r.commission_amount,
        entry_type: r.entry_type,
        status: r.status,
        note: r.note,
        created_at: r.created_at,
      }));
      return upsertToSupabase('sync_sales_commissions', mapped, 'shop_id,local_id', T(db, 'sales_commissions'));
    });

    if (result.pages === 0) return 0;
    count = result.count;
    updateSyncState(db, 'sales_commissions', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'sales_commissions', 0, err.message);
    recordError('syncSalesCommissions', err);
  }
  return count;
}

// ⭐ دفتر نقاط الولاء — نفس نمط العمولات (آخر 62 يوم)
// ملاحظة: الجدول لازم يتعمل في Supabase (sync_loyalty_transactions) قبل ما
// المزامنة دي تنفع. الدالة fail-soft زي باقي الدوال فمش هتكسر الدورة.
async function syncLoyaltyTransactions(db, shopId) {
  const cursor = takeCursor(db);
  let count = 0;
  try {
    const selectPage = db.prepare(`
      SELECT id, client_id, kind, points, ref_type, ref_id, amount_egp, rate_used,
        note, user_id, username, created_at, branch_id
      FROM loyalty_transactions
      WHERE created_at > datetime('now', 'localtime', '-62 days') AND ${ownRowsWhere(db, '')}
        AND (@cursorAt IS NULL OR created_at > @cursorAt OR (created_at = @cursorAt AND id > @cursorId))
      ORDER BY created_at, id
      LIMIT @limit
    `);

    const result = await syncCreatedAtPages(selectPage, {}, async (rows) => {
      const mapped = rows.map(r => ({
        shop_id: shopId,
        branch_id: r.branch_id || 0,
        local_id: r.id,
        client_id: r.client_id,
        kind: r.kind,
        points: r.points,
        ref_type: r.ref_type,
        ref_id: r.ref_id,
        amount_egp: r.amount_egp,
        rate_used: r.rate_used,
        note: r.note,
        user_id: r.user_id,
        username: r.username,
        created_at: r.created_at,
      }));
      return upsertToSupabase('sync_loyalty_transactions', mapped, 'shop_id,local_id', T(db, 'loyalty_transactions'));
    });

    if (result.pages === 0) return 0;
    count = result.count;
    updateSyncState(db, 'loyalty_transactions', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'loyalty_transactions', 0, err.message);
    recordError('syncLoyaltyTransactions', err);
  }
  return count;
}

// 💵 حركات تحصيل الأقساط — نفس نمط الولاء والعمولات (آخر 62 يوم)
// كل عملية تحصيل سطر مستقل (شامل الدفعات الجزئية)، فالمزامنة بتخلي التحصيل
// من أكتر من جهاز يتجمّع صح.
// ملاحظة: الجدول لازم يتعمل في Supabase (sync_installment_collections) قبل ما
// المزامنة دي تنفع. الدالة fail-soft زي باقي الدوال فمش هتكسر الدورة.
async function syncInstallmentCollections(db, shopId) {
  const cursor = takeCursor(db);
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, plan_id, payment_id, amount, late_fee, collected_at,
        payment_method, wallet_type, wallet_id, user_id, username, notes, branch_id
      FROM installment_collections
      WHERE collected_at > datetime('now', 'localtime', '-62 days') AND ${ownRowsWhere(db, '')}
    `).all();

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      plan_id: r.plan_id,
      payment_id: r.payment_id,
      amount: r.amount,
      late_fee: r.late_fee,
      collected_at: r.collected_at,
      payment_method: r.payment_method,
      wallet_type: r.wallet_type,
      wallet_id: r.wallet_id,
      user_id: r.user_id,
      username: r.username,
      notes: r.notes,
    }));

    count = await upsertToSupabase('sync_installment_collections', mapped, 'shop_id,local_id', T(db, 'installment_collections'));
    updateSyncState(db, 'installment_collections', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'installment_collections', 0, err.message);
    recordError('syncInstallmentCollections', err);
  }
  return count;
}

// التارجت الشهري — جدول صغير (صف/موظف/شهر): رفع كامل كل دورة
async function syncEmployeeTargets(db, shopId) {
  const cursor = takeCursor(db);
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, employee_id, year, month, target_amount, reward_amount,
        over_target_pct, achieved_amount, reward_given, status, created_at, branch_id
      FROM employee_targets
      WHERE ${ownRowsWhere(db, '')}
    `).all();

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      employee_id: r.employee_id,
      year: r.year,
      month: r.month,
      target_amount: r.target_amount,
      reward_amount: r.reward_amount,
      over_target_pct: r.over_target_pct,
      achieved_amount: r.achieved_amount,
      reward_given: r.reward_given,
      status: r.status,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_employee_targets', mapped, 'shop_id,local_id', T(db, 'employee_targets'));
    updateSyncState(db, 'employee_targets', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'employee_targets', 0, err.message);
    recordError('syncEmployeeTargets', err);
  }
  return count;
}

// المكافآت المعلقة — جدول صغير: رفع كامل كل دورة (الحالة بتتقلب عند الصرف)
async function syncEmployeeBonuses(db, shopId) {
  const cursor = takeCursor(db);
  let count = 0;
  try {
    const rows = db.prepare(`
      SELECT id, employee_id, amount, reason, status, applied_at, created_at, branch_id
      FROM employee_bonuses
      WHERE ${ownRowsWhere(db, '')}
    `).all();

    if (rows.length === 0) return 0;

    const mapped = rows.map(r => ({
      shop_id: shopId,
      branch_id: r.branch_id || 0,
      local_id: r.id,
      employee_id: r.employee_id,
      amount: r.amount,
      reason: r.reason,
      status: r.status,
      applied_at: r.applied_at,
      created_at: r.created_at,
    }));

    count = await upsertToSupabase('sync_employee_bonuses', mapped, 'shop_id,local_id', T(db, 'employee_bonuses'));
    updateSyncState(db, 'employee_bonuses', count, null, cursor);
  } catch (err) {
    updateSyncState(db, 'employee_bonuses', 0, err.message);
    recordError('syncEmployeeBonuses', err);
  }
  return count;
}

// ═══════════════════════════════════════════════════════════════════
// 📥 Mobile inbox requests — طلبات الإضافة الواردة من تطبيق الموبايل
// ───────────────────────────────────────────────────────────────────
// الموبايل يكتب طلبات (إضافة جهاز/فاتورة توريد/...) في جدول mobile_requests
// على Supabase، والدسكتوب يسحبها هنا كل دورة sync ويطبّقها محليًا عبر نفس
// مسارات db.js (بجلسة نظام مؤقتة بصلاحية أول admin نشط) — فالموردين والخزنة
// والفواتير بيتحدثوا بنفس منطق الدسكتوب بالظبط، والدسكتوب يفضل الكاتب
// الوحيد لـ SQLite (مفيش تعارض IDs).
// ═══════════════════════════════════════════════════════════════════

let mobileBridge = null; // { handleProtocolRequest, activeSessions, getUserPermissions }
function setMobileRequestBridge(bridge) { mobileBridge = bridge; }

// إشعار فوري برسالة محفظة جديدة (من تليفون صاحب المحل):
// - broadcast لكل النوافذ → بانل المراجعة في شاشة التحويلات بيتحدث لحظياً.
// - إشعار OS → يوصل لصاحب المحل أينما كان واقف في السيستم (أو حتى برّاه).
// الإشعار كماليات — أي فشل فيه ميوقفش دورة الـ sync.
const WALLET_PROVIDER_AR = {
  vodafone_cash: 'فودافون كاش', instapay: 'انستاباي',
  etisalat_cash: 'اتصالات كاش', orange_cash: 'اورنج كاش', we_cash: 'وي كاش',
};
function notifyWalletSms(payload) {
  try {
    const { BrowserWindow, Notification } = require('electron');
    const info = {
      provider: payload.provider || null,
      direction: (payload.direction === 'in' || payload.direction === 'out') ? payload.direction : null,
      amount: payload.amount != null ? Number(payload.amount) : null,
      balance_after: payload.balance_after != null ? Number(payload.balance_after) : null,
    };
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('wallet-sms:new', info);
    }
    if (Notification.isSupported()) {
      const prov = WALLET_PROVIDER_AR[info.provider] || 'محفظة';
      const dir = info.direction === 'in' ? 'وارد ⬇️' : info.direction === 'out' ? 'صادر ⬆️' : 'لقطة رصيد 📊';
      const amt = info.amount != null ? `${info.amount} ج.م`
        : (info.balance_after != null ? `الرصيد ${info.balance_after} ج.م` : '');
      new Notification({
        title: '💬 رسالة محفظة جديدة',
        body: `${prov} · ${dir} · ${amt}\nراجعها من شاشة التحويلات`,
      }).show();
    }
  } catch (_) {/* كماليات */}
}

// 📥 P0 — طابور الموبايل الآمن (docs/v5/P0-safe-queue-design.md): التنفيذ نفسه اتنقل
//    لـ main/mobile-request-handlers.js (نفس السلوك + applied_with_warnings)، والحجز
//    واللوج المحلي والمؤقّت السريع في main/mobile-inbox.js. هنا الربط بس.
const { createMobileInbox, resolveInboxScope } = require('./main/mobile-inbox');

let _inbox = null;
let _inboxDb = null;

// هوية الحاجز على السيرفر: "<بصمة الجهاز>:<الفرع>:v<النسخة>".
// 🔐 بصمة مشتقة (sha256 مقصوصة) مش رقم الجهاز الخام: العمود بيتقري من تطبيق الموبايل.
function mobileClaimedBy(db) {
  let machine = 'unknown';
  try {
    const raw = mobileBridge && mobileBridge.getMachineId ? mobileBridge.getMachineId() : null;
    if (raw) machine = 'm' + require('crypto').createHash('sha256').update(String(raw)).digest('hex').slice(0, 16);
  } catch (_) { /* ignore */ }
  let branch = 1;
  try {
    const ctl = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    if (ctl && ctl.branch_id != null) branch = Number(ctl.branch_id);
  } catch (_) { /* ignore */ }
  const ver = String((mobileBridge && mobileBridge.appVersion) || '0').replace(/[^0-9A-Za-z._-]/g, '');
  return `${machine}:${branch}:v${ver}`;
}

// قرار 5: طلب فيه فلوس ومش قادرين نتأكد إنه اتنفّذ قبل كده → رفض + إشعار للمالك
function notifyMobileManualCheck(req, outcome) {
  const title = '⚠️ طلب من الموبايل محتاج مراجعة يدوية';
  const body = `نوع الطلب: ${req.type} — ${outcome.error || ''}`;
  try {
    const { Notification } = require('electron');
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch (_) { /* كماليات */ }
  // للتليفون كمان (المالك غالباً مش قدام الكمبيوتر) — منع التكرار على السيرفر
  try {
    if (transport.isConfigured()) transport.notify(title, body, 'info').catch(() => {});
  } catch (_) { /* كماليات */ }
}

function getMobileInbox(db) {
  if (_inbox && _inboxDb === db) return _inbox;
  _inboxDb = db;
  _inbox = createMobileInbox({
    db,
    transport,
    getBridge: () => mobileBridge,
    log,
    recordError,
    isSyncRunning: () => isSyncing,
    isReady: () => !!(mobileBridge && transport.isConfigured()),
    readSetting: (key, d) => _ctx.readSetting(key, d),
    resolveScope: () => resolveInboxScope(db, (key, d) => _ctx.readSetting(key, d)),
    getClaimedBy: () => mobileClaimedBy(db),
    notifyManualCheck: notifyMobileManualCheck,
    notifyWalletSms,
    // الجهاز/التذكرة الجديدة تطلع للموبايل بسرعة بدل انتظار دورة الـ 60 ث (syncNow = debounce 3 ث)
    scheduleSyncSoon: () => syncNow(db),
    // 🔄 طلب «مزامنة كاملة» من الموبايل (P1) — مقنّن مرة كل 30 دقيقة للجهاز
    requestFullSync: () => requestFullSync(db),
  });
  return _inbox;
}

// بقت سطر واحد: دورة الـ sync بتنادي نفس tick بتاع المؤقّت السريع (ترتيب «الطلبات قبل الرفع» زي ما هو)
async function processMobileRequests(db) {
  if (!mobileBridge || !transport.isConfigured()) return;
  await getMobileInbox(db).tick({ reason: 'sync' });
}

// ═══════════════════════════════════════════════════════════════════
// 🔄 مزامنة كاملة بطلب من الموبايل (mobile_requests type 'full_sync') — مراجعة Fable M4
// ═══════════════════════════════════════════════════════════════════
// مش full sync كامل (Phase A/B كلها من الأول): بيصفّر cursors **جداول التفاصيل** بس (الحركات
// اللي الموبايل بيعرضها سطور/كشوف) + يجبر إعادة حساب ورفع sync_kpis وملخصات الأيام الأساسية،
// ويقرّب الدورة بـ syncNow. 🚦 مرة كل ساعتين **للمحل** (إعداد شركة syncFullSyncRequestedAt —
// بيتزامن بين الفروع، ومحمي للمدير في راوت الإعدادات)؛ الطلب الزيادة → applied_with_warnings
// already_scheduled (main/mobile-request-handlers.js).
const FORCED_FULL_SYNC_GAP_MS = 2 * 3600 * 1000;
const FULL_SYNC_SETTING = 'syncFullSyncRequestedAt';
const DETAIL_SYNC_TABLES = Object.freeze([
  'sales', 'accessory_sales', 'parts_sales', 'cash_ledger', 'safe_transactions', 'supplier_transactions',
  'purchases', 'purchase_invoices', 'repair_tickets', 'client_adjustments', 'client_payment_allocations',
  'money_transfers', 'installment_payments', 'installment_collections', 'employee_attendance',
  'inventory_cost_changes', 'shift_closings', 'safe_month_closings',
]);
let _forceFullNext = false;   // «لسه مااتعملش» (الدورة الجاية بتشيله)

function requestFullSync(db) {
  const now = Date.now();
  let last = 0;
  try { last = Number(_ctx.readSetting(FULL_SYNC_SETTING, db)) || 0; } catch (_) {}
  if (_forceFullNext || (last && now - last < FORCED_FULL_SYNC_GAP_MS && last <= now + 60000)) {
    return { scheduled: false, nextAllowedAt: new Date((last || now) + FORCED_FULL_SYNC_GAP_MS).toISOString() };
  }
  try {
    _ctx.writeSetting(FULL_SYNC_SETTING, String(now), 'sync', null, db);
    const reset = db.prepare("UPDATE sync_state SET last_sync_at = '1970-01-01 00:00:00' WHERE table_name = ?");
    db.transaction(() => { for (const t of DETAIL_SYNC_TABLES) reset.run(t); })();
  } catch (e) { recordError('requestFullSync', e); }
  // إعادة حساب ورفع: sync_kpis (من غير الـhash القديم) + الأيام الأساسية (من غير «اترفع قبل كده»)
  _kpiState.clear();
  _kpiSlowCache.clear();
  for (const k of [..._lastUploaded.keys()]) if (k.startsWith('daily|') || k.startsWith('summary|')) _lastUploaded.delete(k);
  _forceFullNext = true;
  try { syncNow(db); } catch (_) { /* المؤقّت الجاي هيلقطها */ }
  return { scheduled: true };
}

// ═══════════════════════════════════════════════════════════════════
// ☁️ تصفير السحابة بعد «حذف جميع البيانات» (راوت clear-all-data)
// ═══════════════════════════════════════════════════════════════════
// المسح المحلي بيرجّع الترقيم من 1 وبيمسح طابور الشواهد، فكل اللي اترفع قبله كان بيفضل على
// الموبايل (عميل نوفمبر 2026: 3,077 قطعة غيار + مبيعات وتوريدات شبح)، و«نضّف السحابة»
// مابيلقطهوش (بيرفض 7 أيام بعد المسح، ومابيغطيش جداول المخزون). وشواهد لكل صف مش حل:
// الـid بيتعاد بعد المسح فالشاهد القديم يمسح الصف الجديد.
//   • الراوت بيكتب صف `__cloud_reset` في sync_state: last_error = 'pending|b<فرع>|s<0|1>'
//     (الفرع وهل المحل فرع واحد **وقت المسح** — sync_control نفسه بيتمسح).
//   • أول دورة: نطلب من البروكسي يمسح صفوف الفرع ده (والـ0/NULL لو المحل فرع واحد). لو لسه
//     فيه صفوف (done:false) الدورة بتقف من غير رفع وتكمّل الجاية.
//   • لما يخلص: كل الـcursors بترجع للصفر والدورة بتكمّل full — السحابة = الجهاز بالظبط.
//     عشان كده التصفير آمن حتى لو اتأخر: أي حاجة اترفعت بين المسح والتصفير بتترفع تاني.
//   • بروكسي قديم (404) → 'unsupported' والرفع يكمّل عادي، ونجرّب تاني كل 20 دورة.
const CLOUD_RESET_KEY = '__cloud_reset';
const CLOUD_RESET_CALLS_PER_CYCLE = 5;
const CLOUD_RESET_RETRY_CYCLES = 20;

function cloudResetRequest(db) {
  const st = stateRow(db, CLOUD_RESET_KEY);
  const m = st && /^(pending|unsupported)\|b(\d+)\|s([01])$/.exec(String(st.last_error || ''));
  if (!m) return null;
  return { status: m[1], branchId: Number(m[2]), single: m[3] === '1', wipedAt: st.last_sync_at, deleted: Number(st.synced_count) || 0 };
}

/** حالة التصفير للواجهة/التشخيص: null لو مفيش مسح، وإلا { status, wiped_at | done_at, deleted } */
function cloudResetStatus(db) {
  const st = stateRow(db, CLOUD_RESET_KEY);
  if (!st) return null;
  const req = cloudResetRequest(db);
  if (req) return { status: req.status, branch_id: req.branchId, wiped_at: req.wipedAt, deleted: req.deleted };
  return { status: st.last_error || null, done_at: st.last_sync_at || null, deleted: Number(st.synced_count) || 0 };
}

/** 'none' | 'done' | 'in_progress' | 'deferred' */
async function cloudResetStep(db) {
  const req = cloudResetRequest(db);
  if (!req) return 'none';
  if (req.status === 'unsupported' && _aggCycle % CLOUD_RESET_RETRY_CYCLES !== 1) return 'deferred';
  if (typeof transport.resetBranchData !== 'function') return 'deferred';
  const tag = `|b${req.branchId}|s${req.single ? 1 : 0}`;
  let deleted = req.deleted;
  try {
    for (let i = 0; i < CLOUD_RESET_CALLS_PER_CYCLE; i++) {
      const r = await transport.resetBranchData(req.branchId, req.single);
      if (!r || typeof r.done !== 'boolean') throw new Error('رد غير متوقع من البروكسي على تصفير السحابة');
      deleted += Number(r.deleted) || 0;
      if (r.done) {
        db.transaction(() => {
          // كل الجداول تترفع من الأول (صفوف الحالة الداخلية '__*' مش cursors) + الأيام كلها
          db.prepare("UPDATE sync_state SET last_sync_at = '1970-01-01 00:00:00' WHERE substr(table_name, 1, 2) <> '__'").run();
          db.prepare("DELETE FROM sync_state WHERE table_name = '__backfill'").run();
        })();
        setStateRow(db, CLOUD_RESET_KEY, localDateTimeStr(new Date()), 'done', deleted);
        _lastUploaded.clear();
        _kpiState.clear();
        _kpiSlowCache.clear();
        log(`☁️ تصفير السحابة بعد المسح خلص: ${deleted} صف قديم اتشال (فرع ${req.branchId}) — الدورة دي رفع كامل`);
        return 'done';
      }
      setStateRow(db, CLOUD_RESET_KEY, req.wipedAt, 'pending' + tag, deleted);
    }
    log(`☁️ تصفير السحابة بعد المسح شغّال: ${deleted} صف لحد دلوقتي — الرفع مستني الدورة الجاية`);
    return 'in_progress';
  } catch (e) {
    if (e && (e.status === 404 || e.status === 405)) {
      if (req.status !== 'unsupported') log('☁️ البروكسي لسه مابيدعمش تصفير السحابة — الرفع مكمّل، وهنجرّب تاني');
      setStateRow(db, CLOUD_RESET_KEY, req.wipedAt, 'unsupported' + tag, deleted);
      return 'deferred';
    }
    recordError('cloudReset', e);
    return 'deferred';
  }
}

// Safe sync wrapper - isolates errors per table
async function safeSync(fn, name, db, shopId) {
  return withRetry(() => fn(db, shopId), `sync_${name}`);
}

// Run multiple sync functions in parallel with UI yield
async function parallelSync(tasks) {
  const results = await Promise.allSettled(tasks.map(t => t()));
  await yieldToUI();
  return results;
}

async function runSync(db, fullSync) {
  if (isSyncing) {
    log('Sync already in progress, skipping');
    return;
  }

  if (!supabase) {
    log('Supabase client not initialized, skipping sync');
    return;
  }

  if (!SHOP_ID) {
    log('SUPABASE_SHOP_ID not set, skipping sync');
    return;
  }

  isSyncing = true;
  // 🔄 طلب «مزامنة كاملة» من الموبايل (requestFullSync): الـcursors اتصفّرت لجداول التفاصيل بس
  //    والـkpis/الأيام هتترفع تاني — الدورة نفسها تزايدية (M4)
  if (_forceFullNext) _forceFullNext = false;
  const startTime = Date.now();
  log(`Starting ${fullSync ? 'FULL' : 'incremental'} sync...`);
  _aggCycle++;
  _cycleUploads = 0;
  _dayBudget = DAY_COMPUTE_CAP;
  const errorsBefore = _errorTimes.length;

  // 🗑️ معالجة tombstones (deletes معلقة) قبل أي upsert عشان الموبايل يصفّى
  let deletedNow = 0;
  try { deletedNow = await processPendingDeletes(db); } catch (e) { recordError('processPendingDeletes', e); }

  // 📥 طلبات الموبايل الواردة — تُطبَّق قبل الرفع عشان نتيجتها تتزامن في نفس الدورة
  try { await processMobileRequests(db); } catch (e) { recordError('processMobileRequests', e); }

  try {
    // ☁️ مسح كامل اتعمل على الجهاز؟ السحابة تتصفّر الأول، وبعدها رفع كامل
    const resetStep = await cloudResetStep(db);
    if (resetStep === 'in_progress') return;
    if (resetStep === 'done') fullSync = true;

    if (fullSync) {
      try {
        // ⚠️ صفوف الحالة الداخلية ('__backfill' / '__ghost_*' / '__p1_first_run') مش cursors
        db.prepare("UPDATE sync_state SET last_sync_at = '1970-01-01 00:00:00' WHERE substr(table_name, 1, 2) <> '__'").run();
      } catch (_) { /* table may not exist yet */ }
      try { require('./db/sync-touch').pruneSyncTouch(db); } catch (_) { /* قبل Migration 183 */ }
    }

    // ═══════════════════════════════════════════════════════════════
    // Phase A: Independent entities (parallel)
    // ═══════════════════════════════════════════════════════════════
    await parallelSync([
      () => safeSync(syncBranches, 'branches', db, SHOP_ID),
      () => safeSync(syncTransferWallets, 'transfer_wallets', db, SHOP_ID),
      () => safeSync(syncDevices, 'devices', db, SHOP_ID),
      () => safeSync(syncClients, 'clients', db, SHOP_ID),
      () => safeSync(syncSuppliers, 'suppliers', db, SHOP_ID),
      () => safeSync(syncEmployees, 'employees', db, SHOP_ID),
      () => safeSync(syncAccessories, 'accessories', db, SHOP_ID),
      () => safeSync(syncRepairParts, 'repair_parts', db, SHOP_ID),
      () => safeSync(syncPaymentWallets, 'payment_wallets', db, SHOP_ID),
      () => safeSync(syncDamagedItems, 'damaged_items', db, SHOP_ID),
      () => safeSync(syncSalesCommissions, 'sales_commissions', db, SHOP_ID),
      () => safeSync(syncEmployeeTargets, 'employee_targets', db, SHOP_ID),
      () => safeSync(syncEmployeeBonuses, 'employee_bonuses', db, SHOP_ID),
    ]);

    // ═══════════════════════════════════════════════════════════════
    // Phase B: Transactions (depend on entities - parallel within group)
    // ═══════════════════════════════════════════════════════════════
    await parallelSync([
      () => safeSync(syncSales, 'sales', db, SHOP_ID),
      () => safeSync(syncPurchases, 'purchases', db, SHOP_ID),
      () => safeSync(syncCashLedger, 'cash_ledger', db, SHOP_ID),
      () => safeSync(syncSafeTransactions, 'safe_transactions', db, SHOP_ID),
      () => safeSync(syncRepairTickets, 'repair_tickets', db, SHOP_ID),
      () => safeSync(syncAttendance, 'attendance', db, SHOP_ID),
    ]);

    // ═══════════════════════════════════════════════════════════════
    // Phase C: Secondary data (parallel)
    // ═══════════════════════════════════════════════════════════════
    await parallelSync([
      () => safeSync(syncMoneyTransfers, 'money_transfers', db, SHOP_ID),
      () => safeSync(syncUserShifts, 'user_shifts', db, SHOP_ID),
      () => safeSync(syncShiftClosings, 'shift_closings', db, SHOP_ID),
      () => safeSync(syncSafeMonthClosings, 'safe_month_closings', db, SHOP_ID),
      () => safeSync(syncInstallmentPlans, 'installment_plans', db, SHOP_ID),
      () => safeSync(syncInstallmentPayments, 'installment_payments', db, SHOP_ID),
      () => safeSync(syncRepairDayClosings, 'repair_day_closings', db, SHOP_ID),
      () => safeSync(syncRepairShiftClosings, 'repair_shift_closings', db, SHOP_ID),
      () => safeSync(syncLoyaltyTransactions, 'loyalty_transactions', db, SHOP_ID),
      () => safeSync(syncInstallmentCollections, 'installment_collections', db, SHOP_ID),
      () => safeSync(syncAccessorySales, 'accessory_sales', db, SHOP_ID),
      () => safeSync(syncPartsSales, 'parts_sales', db, SHOP_ID),
      () => safeSync(syncPurchaseInvoices, 'purchase_invoices', db, SHOP_ID),
      () => safeSync(syncSupplierTransactions, 'supplier_transactions', db, SHOP_ID),
      () => safeSync(syncClientAdjustments, 'client_adjustments', db, SHOP_ID),
      () => safeSync(syncClientPaymentAllocations, 'client_payment_allocations', db, SHOP_ID),
      () => safeSync(syncInventoryCostChanges, 'inventory_cost_changes', db, SHOP_ID),
      () => safeSync(syncStocktakes, 'stocktakes', db, SHOP_ID),
      () => safeSync(syncTransferShiftClosings, 'transfer_shift_closings', db, SHOP_ID),
    ]);

    // Smart notifications — count from SQLite directly (stable, not affected by sync results)
    // Each count wrapped in try/catch so one failing table doesn't break others
    // 🌿 العدّادات مفلترة بفرع الجهاز نفسه: صفوف الفروع التانية بتوصل هنا
    // بمزامنة الفروع وبتزوّد العدّادات برضه، ومن غير الفلترة كل جهاز في
    // الشركة كان بيبعت إشعار لنفس العملية (شكوى الإشعارات المكررة).
    let myBranch = 1;
    try { myBranch = Number((db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get() || {}).branch_id) || 1; } catch (_) { /* ما قبل الفروع */ }
    const safeCount = (query) => { try { return db.prepare(query).get().c || 0; } catch (e) { log(`⚠️ Count query failed: ${e.message}`); return null; } };
    const gate = notificationGate(db);
    const currentCounts = {
      // 📦 نواقص المخزون — إشعار موبايل جديد. العدّاد بيتتبّع دايمًا حتى والإعداد مقفول
      //    (الإرسال بس هو اللي بيتبوّب) — وإلا إعادة التفعيل كانت بتطلّع تراكم الفترة
      //    المقفولة كإنه جديد (مراجعة Codex الجولة 2 #7)
      stockShort: (() => {
        const base = safeCount(stockShortCountSQL(myBranch, gate.lowStock));
        if (base === null) return null;
        try { return base + deviceShortCount(db, myBranch, gate.lowStock); } catch (e) { log(`⚠️ deviceShortCount: ${e.message}`); return base; }
      })(),
      sales: safeCount(`SELECT COUNT(*) as c FROM sales WHERE status = 'completed' AND branch_id = ${myBranch}`),
      accSales: safeCount(`SELECT COUNT(*) as c FROM accessory_movements WHERE type = 'sale' AND branch_id = ${myBranch}`),
      partsSales: safeCount(`SELECT COUNT(*) as c FROM repair_parts_pos_sales WHERE branch_id = ${myBranch}`),
      purchases: safeCount(`SELECT COUNT(*) as c FROM purchases WHERE branch_id = ${myBranch}`),
      repairs: safeCount(`SELECT COUNT(*) as c FROM repair_tickets WHERE branch_id = ${myBranch}`),
      shiftClosings: safeCount(`SELECT COUNT(*) as c FROM shift_closings WHERE status = 'completed' AND branch_id = ${myBranch}`),
      repairClosings: safeCount(`SELECT COUNT(*) as c FROM repair_day_closings WHERE branch_id = ${myBranch}`),
      // عدد المرتجعات
      deviceReturns: safeCount(`SELECT COUNT(*) as c FROM sales WHERE status = 'returned' AND branch_id = ${myBranch}`),
      accReturns: safeCount(`SELECT COUNT(*) as c FROM accessory_movements WHERE status = 'returned' AND branch_id = ${myBranch}`),
      partsReturns: safeCount(`SELECT COUNT(*) as c FROM repair_parts_pos_sales WHERE status = 'returned' AND branch_id = ${myBranch}`),
      // سحب ومصاريف من الدرج (بدون بيع/مرتجع/إيداع خزنة)
      cashExpenses: safeCount(`SELECT COUNT(*) as c FROM cash_ledger WHERE kind = 'out' AND ref IN ('expense','withdraw','trade_in_refund') AND branch_id = ${myBranch}`),
      // مصاريف الخزنة — شاشة المصاريف بتكتب في safe_transactions مباشرة من غير
      // ما تلمس cash_ledger، فماكانش ليها أي إشعار (شكوى الموظفين). صفوف
      // تقفيلة الدرج (shift_closing) مستبعدة: المصروف ده اتبعت له إشعار وقت
      // السحب من الدرج نفسه.
      safeExpenses: safeCount(`SELECT COUNT(*) as c FROM safe_transactions st
        WHERE ${stats.safeExpenseWhere('st')}
          AND st.deleted_at IS NULL
          AND COALESCE(st.sub_type, '') <> 'capital_expense'
          AND COALESCE(st.reference_type, '') <> 'shift_closing'
          AND st.branch_id = ${myBranch}`),
    };

    // Update counts FIRST (before sending notifications) to prevent re-sends on error
    const pendingNotifications = [];
    for (const key of ['sales', 'accSales', 'partsSales', 'purchases', 'repairs', 'shiftClosings', 'repairClosings', 'deviceReturns', 'accReturns', 'partsReturns', 'cashExpenses', 'safeExpenses', 'stockShort']) {
      if (currentCounts[key] !== null) {
        if (currentCounts[key] > _lastKnownCounts[key] && _lastKnownCounts[key] > -1) {
          pendingNotifications.push({ key, newCount: currentCounts[key] - _lastKnownCounts[key] });
        }
        _lastKnownCounts[key] = currentCounts[key];
      }
    }
    // Save counts immediately so they survive any error below
    saveNotificationCounts(db, _lastKnownCounts);
    if (pendingNotifications.length > 0) {
      log(`📊 Sending ${pendingNotifications.length} notifications: ${pendingNotifications.map(n => n.key).join(', ')}`);
    }

    // Now send notifications (counts are already saved, so errors won't cause re-sends)
    for (const { key, newCount } of pendingNotifications) {
      try {
        if (!notificationKeyAllowed(key, gate)) continue; // العدّاد اتحفظ فوق — مفيش إعادة إرسال لما الإعداد يتفتح تاني
        if (key === 'stockShort') {
          await sendNotificationDedup(SHOP_ID, 'نواقص مخزون',
            `${newCount} صنف جديد نفد أو وصل للحد الأدنى — إجمالي النواقص دلوقتي ${currentCounts.stockShort}`, 'warning');
        } else if (key === 'sales') {
          const recent = db.prepare(`
            SELECT d.type, d.model, s.sell_price, s.discount, s.customer_name, s.username
            FROM sales s LEFT JOIN devices d ON s.device_id = d.id
            WHERE s.status = 'completed' AND s.branch_id = ${myBranch} ORDER BY s.id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const net = (r.sell_price || 0) - (r.discount || 0);
            const seller = r.username ? ` (${r.username})` : '';
            await sendNotificationDedup(SHOP_ID, 'بيع جهاز جديد',
              `${r.type || ''} ${r.model || ''} — ${net.toLocaleString()} ج.م${r.customer_name ? ' — ' + r.customer_name : ''}${seller}`, 'info');
          }
        } else if (key === 'accSales') {
          const recent = db.prepare(`
            SELECT a.name, am.quantity, am.total_price, am.client_name, am.username
            FROM accessory_movements am LEFT JOIN accessories a ON am.accessory_id = a.id
            WHERE am.type = 'sale' AND am.branch_id = ${myBranch} ORDER BY am.id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const seller = r.username ? ` (${r.username})` : '';
            await sendNotificationDedup(SHOP_ID, 'بيع إكسسوار',
              `${r.name || 'إكسسوار'} × ${r.quantity} — ${(r.total_price || 0).toLocaleString()} ج.م${r.client_name ? ' — ' + r.client_name : ''}${seller}`, 'info');
          }
        } else if (key === 'partsSales') {
          const recent = db.prepare(`
            SELECT rp.name, rps.quantity, rps.total_price, rps.client_name
            FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rps.part_id = rp.id
            WHERE rps.branch_id = ${myBranch} ORDER BY rps.id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            await sendNotificationDedup(SHOP_ID, 'بيع قطعة غيار',
              `${r.name || 'قطعة غيار'} × ${r.quantity} — ${(r.total_price || 0).toLocaleString()} ج.م${r.client_name ? ' — ' + r.client_name : ''}`, 'info');
          }
        } else if (key === 'purchases') {
          const recent = db.prepare(`
            SELECT d.type, d.model, p.total_cost, p.party_name
            FROM purchases p LEFT JOIN devices d ON p.device_id = d.id
            WHERE p.branch_id = ${myBranch} ORDER BY p.id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            await sendNotificationDedup(SHOP_ID, 'عملية شراء جديدة',
              `${r.type || ''} ${r.model || ''} — ${(r.total_cost || 0).toLocaleString()} ج.م${r.party_name ? ' من ' + r.party_name : ''}`, 'warning');
          }
        } else if (key === 'shiftClosings') {
          const recent = db.prepare(`
            SELECT sc.shift_date, sc.closed_by, sc.sales_count, sc.sales_total, sc.actual_cash, sc.cash_difference
            FROM shift_closings sc WHERE sc.status = 'completed' AND sc.branch_id = ${myBranch} ORDER BY sc.id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const diff = r.cash_difference || 0;
            const diffText = diff === 0 ? '✅ لا فرق' : diff > 0 ? `⬆️ زيادة ${diff.toLocaleString()} ج.م` : `⬇️ عجز ${Math.abs(diff).toLocaleString()} ج.م`;
            await sendNotificationDedup(SHOP_ID, '📋 تقفيل شفت بيع',
              `${r.closed_by || 'كاشير'} — ${r.shift_date || 'اليوم'}\n${r.sales_count || 0} عملية بإجمالي ${(r.sales_total || 0).toLocaleString()} ج.م\nالكاش: ${(r.actual_cash || 0).toLocaleString()} ج.م | ${diffText}`, 'warning');
          }
        } else if (key === 'repairClosings') {
          const recent = db.prepare(`
            SELECT closing_date, closed_by, new_tickets, delivered_tickets, revenue, collections, net_profit
            FROM repair_day_closings WHERE branch_id = ${myBranch} ORDER BY id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            await sendNotificationDedup(SHOP_ID, '📋 تقفيل يومية صيانة',
              `${r.closed_by || 'فني'} — ${r.closing_date || 'اليوم'}\nاستلام: ${r.new_tickets || 0} | تسليم: ${r.delivered_tickets || 0}\nإيرادات: ${(r.revenue || 0).toLocaleString()} ج.م | تحصيل: ${(r.collections || 0).toLocaleString()} ج.م`, 'warning');
          }
        } else if (key === 'repairs') {
          const recent = db.prepare(`
            SELECT ticket_no, customer_name, device_brand, device_model, status, assigned_tech_name
            FROM repair_tickets WHERE branch_id = ${myBranch} ORDER BY id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const device = `${r.device_brand || ''} ${r.device_model || ''}`.trim();
            const statusMap = {received:'استلام جهاز', diagnosing:'جارٍ الفحص', in_repair:'جارٍ الإصلاح', waiting_approval:'بانتظار الموافقة', ready:'جاهز للتسليم', delivered:'تم التسليم', cancelled:'ملغي'};
            const statusText = statusMap[r.status] || r.status;
            const tech = r.assigned_tech_name ? ` — فني: ${r.assigned_tech_name}` : '';
            const type = (r.status === 'received' || r.status === 'open') ? 'info' : (r.status === 'ready' || r.status === 'delivered') ? 'success' : 'warning';
            await sendNotificationDedup(SHOP_ID, `صيانة: ${statusText}`,
              `تذكرة #${r.ticket_no || '-'} — ${device} — ${r.customer_name || 'عميل'}${tech}`, type);
          }
        } else if (key === 'deviceReturns') {
          const recent = db.prepare(`
            SELECT s.invoice_number, d.type, d.model, s.refund_amount, s.return_reason, s.customer_name, s.username
            FROM sales s LEFT JOIN devices d ON s.device_id = d.id
            WHERE s.status = 'returned' AND s.branch_id = ${myBranch} ORDER BY s.returned_at DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const reason = r.return_reason ? `\nالسبب: ${r.return_reason}` : '';
            const seller = r.username ? ` (${r.username})` : '';
            await sendNotificationDedup(SHOP_ID, 'مرتجع جهاز',
              `${r.type || ''} ${r.model || ''} — ${(r.refund_amount || 0).toLocaleString()} ج.م${r.customer_name ? ' — ' + r.customer_name : ''}${seller}${reason}`, 'warning');
          }
        } else if (key === 'accReturns') {
          const recent = db.prepare(`
            SELECT am.invoice_number, a.name, am.refund_amount, am.return_reason, am.returned_quantity, am.quantity, am.client_name
            FROM accessory_movements am LEFT JOIN accessories a ON am.accessory_id = a.id
            WHERE am.status = 'returned' AND am.branch_id = ${myBranch} ORDER BY am.returned_at DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const qty = r.returned_quantity || Math.abs(r.quantity || 1);
            const reason = r.return_reason ? `\nالسبب: ${r.return_reason}` : '';
            await sendNotificationDedup(SHOP_ID, 'مرتجع إكسسوار',
              `${r.name || 'إكسسوار'} × ${qty} — ${(r.refund_amount || 0).toLocaleString()} ج.م${r.client_name ? ' — ' + r.client_name : ''}${reason}`, 'warning');
          }
        } else if (key === 'partsReturns') {
          const recent = db.prepare(`
            SELECT rps.invoice_number, rp.name, rps.refund_amount, rps.return_reason, rps.returned_quantity, rps.quantity, rps.client_name
            FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rps.part_id = rp.id
            WHERE rps.status = 'returned' AND rps.branch_id = ${myBranch} ORDER BY rps.returned_at DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const qty = r.returned_quantity || Math.abs(r.quantity || 1);
            const reason = r.return_reason ? `\nالسبب: ${r.return_reason}` : '';
            await sendNotificationDedup(SHOP_ID, 'مرتجع قطعة غيار',
              `${r.name || 'قطعة غيار'} × ${qty} — ${(r.refund_amount || 0).toLocaleString()} ج.م${r.client_name ? ' — ' + r.client_name : ''}${reason}`, 'warning');
          }
        } else if (key === 'cashExpenses') {
          const recent = db.prepare(`
            SELECT amount, ref, note, username, created_at
            FROM cash_ledger WHERE kind = 'out'
            AND ref IN ('expense','withdraw','trade_in_refund')
            AND branch_id = ${myBranch}
            ORDER BY id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const user = r.username ? ` (${r.username})` : '';
            const desc = r.note || r.ref || 'سحب من الدرج';
            await sendNotificationDedup(SHOP_ID, 'مصروف من الدرج',
              `${desc} — ${(r.amount || 0).toLocaleString()} ج.م${user}`, 'warning');
          }
        } else if (key === 'safeExpenses') {
          const recent = db.prepare(`
            SELECT st.amount, st.category, st.description, st.created_by
            FROM safe_transactions st
            WHERE ${stats.safeExpenseWhere('st')}
              AND st.deleted_at IS NULL
              AND COALESCE(st.sub_type, '') <> 'capital_expense'
              AND COALESCE(st.reference_type, '') <> 'shift_closing'
              AND st.branch_id = ${myBranch}
            ORDER BY st.id DESC LIMIT ?
          `).all(newCount);
          for (const r of recent) {
            const user = r.created_by ? ` (${r.created_by})` : '';
            const desc = r.description || r.category || 'مصروف';
            const cat = r.category && r.description && r.category !== r.description ? ` [${r.category}]` : '';
            await sendNotificationDedup(SHOP_ID, 'مصروف جديد',
              `${desc}${cat} — ${(r.amount || 0).toLocaleString()} ج.م${user}`, 'warning');
          }
        }
      } catch (err) {
        logError(`notification_${key}`, err.message);
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // Phase D: Aggregates (depend on all above - sequential)
    // ═══════════════════════════════════════════════════════════════
    // بالتتابع: الملخصات بتنادي راوتات الديسكتوب (نفس الـevent loop بتاع الواجهة)
    await safeSync(syncWarehouses, 'warehouses', db, SHOP_ID);
    try { require('./db/calc-v2-requeue').requeueCalcV2(db, ownBranchValues(db)); } catch (e) { recordError('calcV2Requeue', e); } // مرة واحدة: أيام الرسوم → touched_days (v5/fix-extra-fees)
    try { require('./db/calc-v2-requeue').requeueCalcV3(db, ownBranchValues(db)); } catch (e) { recordError('calcV3Requeue', e); } // مرة واحدة: أيام مرتجعات الأجهزة → «محصّل» من غير المرتجع
    try { require('./db/calc-v2-requeue').requeueCalcV4(db, ownBranchValues(db)); } catch (e) { recordError('calcV4Requeue', e); } // مرة واحدة: أيام هالك الإكسسوار/القطع → الصافي الجديد
    await safeSync(syncDailyStats, 'daily_stats', db, SHOP_ID);   // + sales_summary لنفس الأيام
    await safeSync(updateInventorySnapshot, 'inventory_snapshot', db, SHOP_ID);
    // P3 (D1): صلاحيات اليوزرز للسحابة (جهاز الإدارة بس) + سحب الأعضاء كل 10 دورات
    await safeSync(require('./main/members-sync').run, 'members', db, SHOP_ID);

    // ═══════════════════════════════════════════════════════════════
    // Phase E (P1): backfill مقنّن → الأشباح → sync_kpis (آخر حاجة: بيقرا كل اللي فوق)
    // ═══════════════════════════════════════════════════════════════
    await safeSync(syncBackfill, 'backfill', db, SHOP_ID);
    await safeSync(reconcileGhostRows, 'ghost_rows', db, SHOP_ID);
    recordDesktopCheckin(db);
    notifyStaleBranches(db);
    if (_errorTimes.length === errorsBefore) _lastSyncOkAt = localDateTimeStr(new Date());
    if (fullSync && _errorTimes.length === errorsBefore) {
      _lastFullSyncAt = localDateTimeStr(new Date());
      // C1-5: أول full sync ناجح على الجهاز ده (شرط قبل أي فحص أشباح)
      setStateRow(db, '__p1_full_ok', _lastFullSyncAt, null, Date.now());
    }
    const changed = _cycleUploads > 0 || deletedNow > 0;
    await safeSync((d, sh) => syncKpis(d, sh, changed), 'kpis', db, SHOP_ID);

    lastSyncTime = new Date().toISOString();
    log(`Sync completed in ${Date.now() - startTime}ms`);
  } catch (err) {
    recordError('runSync', err);
  } finally {
    isSyncing = false;
  }
}

// ═══════════════════════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════════════════════

/**
 * Initialize the sync module.
 * Creates the sync_state SQLite table and the Supabase client.
 * @param {object} db - better-sqlite3 database instance
 */
function initSync(db, opts) {
  try {
    // P1 (2.2): نداء راوتات الديسكتوب للملخصات وsync_kpis (main.js بيمرّر handleProtocolRequest)
    if (opts && typeof opts.callRoute === 'function') _callRoute = opts.callRoute;
    // Re-read SHOP_ID from env in case it was updated by auto-generation
    SHOP_ID = process.env.SUPABASE_SHOP_ID;

    // حمّل sync_token المخزّن (لو الجهاز اتربط قبل كده)
    try {
      const tok = (_ctx.readSetting('mobile_link_sync_token', db) ? { value: _ctx.readSetting('mobile_link_sync_token', db) } : null);
      if (tok && tok.value) transport.setSyncToken(tok.value);
    } catch (_) {}

    if (!transport.hasProxy()) {
      log('ELOS_SYNC_PROXY_URL not set. Cloud sync disabled.');
      return;
    }

    if (!transport.isConfigured()) {
      log('sync_token not set (device not linked yet). Cloud sync disabled until linked.');
      return;
    }

    if (!SHOP_ID) {
      log('SUPABASE_SHOP_ID not set. Sync disabled.');
      return;
    }

    ensureSyncStateTable(db);
    loadNotificationCounts(db);

    // sentinel truthy — المزامنة مُهيّأة (proxy + token + shop)
    supabase = { ready: true };

    log(`Initialized for shop: ${SHOP_ID} (via proxy)`);
  } catch (err) {
    recordError('initSync', err);
  }
}

/**
 * Start the periodic sync timer.
 * @param {object} db - better-sqlite3 database instance
 * @param {number} [interval=60000] - Sync interval in ms (default 60 seconds)
 */
function startSyncTimer(db, interval) {
  try {
    if (!supabase) {
      log('Cannot start timer: Supabase client not initialized. Call initSync first.');
      return;
    }

    const syncInterval = interval || 60 * 1000; // default 60 seconds (was 30s — cut DB requests by 50%)

    // Stop existing timer if any
    stopSyncTimer();

    // Run first sync after a short delay to let the app fully load
    setTimeout(() => {
      triggerFullSync(db).catch(err => recordError('initialSync', err));
    }, 10000);

    syncTimer = setInterval(() => {
      nextSyncTime = new Date(Date.now() + syncInterval).toISOString();
      // التزايد هو الافتراضي (يقرأ ويرفع الجديد فقط منذ آخر مزامنة ناجحة). وكل
      // FULL_SYNC_EVERY دورة نعمل full sync كشبكة أمان تلتقط التعديلات/المرتجعات على
      // صفوف التفاصيل اللي بتتفلتر بـ created_at فقط (الأجهزة، مبيعات الإكسسوار/القطع، الحضور).
      _syncCycle++;
      const doFull = (_syncCycle % FULL_SYNC_EVERY === 0);
      runSync(db, doFull).catch(err => recordError('timerSync', err));
    }, syncInterval);

    nextSyncTime = new Date(Date.now() + syncInterval).toISOString();
    log(`Sync timer started, interval: ${syncInterval / 1000}s`);

    // 📥 مؤقّت طلبات الموبايل السريع (adaptive 5/45 ث) — مستقل عن دورة الـ 60 ث
    if (mobileBridge) {
      try { getMobileInbox(db).start(); } catch (e) { recordError('mobileInbox.start', e); }
    }
  } catch (err) {
    recordError('startSyncTimer', err);
  }
}

/**
 * Stop the periodic sync timer.
 */
function stopSyncTimer() {
  try { if (_inbox) _inbox.stop(); } catch (_) { /* ignore */ }
  try {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
      nextSyncTime = null;
      log('Sync timer stopped');
    }
  } catch (err) {
    recordError('stopSyncTimer', err);
  }
}

/**
 * Trigger a full sync of all tables (resets last sync times).
 * @param {object} db - better-sqlite3 database instance
 * @returns {Promise<void>}
 */
async function triggerFullSync(db) {
  try {
    if (!supabase) {
      log('Cannot trigger full sync: Supabase client not initialized.');
      return;
    }
    await runSync(db, true);
  } catch (err) {
    recordError('triggerFullSync', err);
  }
}

/**
 * Get the current sync status.
 * @returns {{ lastSync: string|null, nextSync: string|null, isRunning: boolean, errors: Array }}
 */
function getSyncStatus() {
  return {
    lastSync: lastSyncTime,
    nextSync: nextSyncTime,
    isRunning: isSyncing,
    errors: syncErrors.slice(-10), // return last 10 errors
    configured: !!(transport.isConfigured() && SHOP_ID),
  };
}

// ═══════════════════════════════════════════════════════════════════
// Instant sync with debounce (real-time sync after actions)
// ═══════════════════════════════════════════════════════════════════

let _syncNowTimer = null;
let _syncNowDb = null;

/**
 * Trigger an instant sync with 2-second debounce.
 * Call this after any data-modifying action (sale, purchase, etc.)
 * Multiple rapid calls will be batched into one sync.
 */
function syncNow(db) {
  if (!supabase) return;
  _syncNowDb = db || _syncNowDb;
  if (!_syncNowDb) return;

  // Clear previous debounce timer
  if (_syncNowTimer) clearTimeout(_syncNowTimer);

  // Run incremental sync after 3 seconds (debounce rapid actions)
  _syncNowTimer = setTimeout(() => {
    _syncNowTimer = null;
    log('⚡ Instant incremental sync triggered');
    // مزامنة تزايدية بدون تصفير — تلتقط العملية الجديدة بسرعة وبأقل حِمل.
    // التعديلات على صفوف قديمة تُمسك في الـ full heal الدوري (كل 5 دقائق).
    runSync(_syncNowDb, false).catch(err => recordError('syncNow', err));
  }, 3000);
}

// Friendly error wrapper — يكشف أخطاء Supabase الشائعة (HTML responses,
// project paused, resource limits) ويحوّلها لرسالة عربية مفهومة.
function explainSupabaseError(err) {
  const msg = String(err?.message || err || '').trim();
  if (!msg) return 'فشل غير معروف من Supabase';

  // HTML response (DOCTYPE) — السيرفر رجع صفحة خطأ بدل JSON
  if (msg.includes('<!DOCTYPE') || msg.includes('Unexpected token') || msg.includes('not valid JSON')) {
    return 'سيرفر Supabase رجّع صفحة خطأ بدل البيانات. غالباً المشروع متوقف أو تجاوز حد الموارد. افحص لوحة Supabase (app.supabase.com) → مشروع elos-acc → Settings → Usage';
  }
  // Network errors
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(msg)) {
    return 'فشل الاتصال بـ Supabase. تأكد من الإنترنت وأن مشروع Supabase شغّال';
  }
  // Auth/permission
  if (/invalid api key|jwt|unauthorized|403|401/i.test(msg)) {
    return 'فشل المصادقة مع سيرفر المزامنة (sync_token غير صالح أو الجهاز موقوف). أعد ربط الجهاز.';
  }
  // Rate limit / quota
  if (/rate limit|quota|too many requests|429/i.test(msg)) {
    return 'تجاوزت حد الطلبات المسموح به على Supabase. جرب بعد دقائق أو رقّي خطة Supabase';
  }
  // Project paused
  if (/project.*paus|paus.*project/i.test(msg)) {
    return 'مشروع Supabase موقوف. روح app.supabase.com وفعّله من جديد';
  }
  return msg;
}

/**
 * 📱 ربط تليفون **فرع** — حساب موبايل خاص بيه تحت نفس المحل.
 *
 * ليه مسار منفصل عن `createMobileUser`: ده بينده `/api/provision` اللي
 * **بيصدر sync_token جديد**. والتوكن ده هو بوابة **مزامنة الفروع**
 * والفروع بتتشاركه عمدًا — فلو الفرع كتب واحد جديد، الفرعين يشتغلوا
 * على حسابين و`branch_changes` تروح لمحلين = **المزامنة تنقسم**.
 *
 * هنا بنعمل الحساب وبس (بالتوكن المشترك للمصادقة)، وبنخزّنه في إعدادات
 * **الفرع** (M145) — فتليفون كل فرع بيدخل على حسابه وطلباته بتيجي له هو.
 */
async function createBranchMobileAccount(shopName, db, machineId, branchId) {
  if (!transport.isConfigured()) {
    throw new Error('الجهاز مش مربوط بسيرفر المزامنة — اربط الفرع الرئيسي الأول');
  }
  let r;
  try {
    r = await transport.createBranchMobileAccount(machineId, shopName || 'ELOS Branch', branchId);
  } catch (err) {
    throw new Error('فشل إنشاء حساب موبايل الفرع: ' + explainSupabaseError(err));
  }
  // ⚠️ **من غير `mobile_link_sync_token`** — التوكن المشترك زي ما هو.
  //    والمفاتيح دي بنطاق الفرع بعد M145، فمابتدوسش على ربط فرع تاني.
  if (db) {
    const w = (k, v) => _ctx.writeSetting(k, v, 'mobile_link', null, db);
    if (r.email) w('mobile_link_email', r.email);
    if (r.password) w('mobile_link_password', r.password);
    if (r.shopId) w('mobile_link_shop_id', r.shopId);
    if (machineId) w('mobile_machine_id', machineId);
  }
  return { email: r.email, password: r.password, shopId: r.shopId, relinked: !!r.relinked };
}

async function createMobileUser(shopName, db, machineId) {
  if (!transport.hasProxy()) {
    throw new Error('سيرفر المزامنة غير مهيّأ (ELOS_SYNC_PROXY_URL غير معيّن).');
  }

  // الـ provisioning (إنشاء/ربط المستخدم + التجربة + إصدار sync_token) بقى على الـ proxy.
  let r;
  try {
    r = await transport.provision(machineId, shopName || 'ELOS Shop');
  } catch (err) {
    throw new Error('فشل إنشاء حساب الموبايل: ' + explainSupabaseError(err));
  }

  // خزّن sync_token + shop_id محلياً، وفعّل المزامنة فوراً
  try {
    if (db) {
      const upsert = { run: (k, v) => _ctx.writeSetting(k, v, 'mobile_link', null, db) };
      if (r.syncToken) upsert.run('mobile_link_sync_token', r.syncToken);
      if (r.shopId) upsert.run('mobile_link_shop_id', r.shopId);
    }
  } catch (persistErr) {
    safeLog('[MOBILE-LINK] Could not persist sync token: ' + persistErr.message);
  }

  if (r.syncToken) transport.setSyncToken(r.syncToken);
  if (r.shopId) { SHOP_ID = r.shopId; process.env.SUPABASE_SHOP_ID = r.shopId; }
  supabase = { ready: true }; // فعّل المزامنة (sentinel)

  return {
    email: r.email,
    password: r.password,
    userId: r.shopId,
    supabaseUrl: r.supabaseUrl || SUPABASE_URL,
    relinked: !!r.relinked,
  };
}

/**
 * 📡 Device check-in — يبلّغ السيرفر إن النسخة دي شغّالة.
 * للمطوّر: معرفة عدد الأجهزة الفعّالة + تصنيفها بالترخيص + كشف النسخ غير المصرّح بها.
 * يُستدعى عند كل تسجيل دخول. upsert بالـ machine_id (كل جهاز صف واحد يتحدّث).
 */
async function sendDeviceCheckin(data) {
  try {
    // محتاج رابط الـproxy بس (مش token): التليمتري بتشتغل للأجهزة غير المتبروجنة كمان.
    if (!transport.hasProxy() || !data || !data.machineId) return false;
    let deviceName = null, osStr = platform.name();
    try { deviceName = require('os').hostname(); osStr = platform.osDescription(); } catch (_) {}
    await transport.checkin({
      machineId: data.machineId,
      companyName: data.companyName || null,
      deviceName,                 // 🆕 اسم الجهاز (hostname) — للعرض في الـCRM
      licenseType: data.licenseType || null,
      isTrial: !!data.isTrial,
      isLifetime: !!data.isLifetime,
      expiryDate: data.expiryDate || null,
      customerName: data.customerName || null,
      appVersion: data.appVersion || null,
      os: osStr,
      // 🌍 دولة المحل → user_metadata بتاع حساب المحل (الموبايل بيقراها). الـproxy بيتجاهلها من غير token
      locale: data.locale || undefined,
    });
    log(`Device check-in sent (${String(data.machineId).substring(0, 8)}…, ${data.licenseType || '-'})`);
    return true;
  } catch (err) {
    recordError('sendDeviceCheckin', err);
    return false;
  }
}

/**
 * 🛑 فحص الإيقاف عن بُعد (kill-switch): هل الجهاز ده متوقف من السيرفر؟
 * يرجّع: true (متوقف) / false (شغّال) / null (أوفلاين أو خطأ → نتجاهل، مانقفلش).
 */
async function checkDeviceRevoked(machineId) {
  try {
    if (!machineId) return null;
    // transport.checkRevoked: true (موقوف) / false (شغّال) / null (أوفلاين/خطأ → grace)
    return await transport.checkRevoked(machineId);
  } catch (err) {
    recordError('checkDeviceRevoked', err);
    return null; // grace: أي فشل → مانقفلش العميل
  }
}

module.exports = { cloudCleanupStatus, cloudResetStatus, branchUploadStatus, initSync, startSyncTimer, stopSyncTimer, triggerFullSync, getSyncStatus, syncNow, createMobileUser, createBranchMobileAccount, deleteFromSupabase, processPendingDeletes, sendDeviceCheckin, checkDeviceRevoked, setMobileRequestBridge, createRouteCaller };
module.exports.__test = Object.freeze({
  // P1 (tests/sync-kpis|touch|cursor|ghost-rows.test.js)
  runSync, takeCursor, ownRowsWhere, requestFullSync, DETAIL_SYNC_TABLES, isFullSyncPending: () => _forceFullNext, uploadBranches, ownBranchValues, upsertToSupabase,
  syncDailyStats, syncBackfill, syncKpis, computeKpiRow, reconcileGhostRows, syncPurchases, syncSupplierTransactions,
  syncClients, syncSuppliers, syncCashLedger, syncWarehouses, computeDayRows, backfillJitterMs,
  CONSTS: { DAY_COMPUTE_CAP, TOUCHED_DAYS_PER_CYCLE, BACKFILL_DAYS_PER_RUN, BACKFILL_EVERY_CYCLES, KPI_HEARTBEAT_EVERY,
    KPI_MIN_UPLOAD_GAP_MS, GHOST_MAX_PER_CYCLE, GHOST_PAGE, GHOST_GUARD_RATIO, SKIP_MAX_ATTEMPTS, GHOST_TABLES,
    GHOST_MIN_AGE_MS, GHOST_TS_MARGIN_MS },
  kpiHash, KPI_PULSE_FIELDS,
  firstRunMs, ghostBlockedReason, cloudCleanupStatus, cloudResetStatus, cloudResetStep,
  CLOUD_RESET_RETRY_CYCLES,
  branchUploadStatus, staleBranches, extraUploadBranches, recordDesktopCheckin, notifyStaleBranches,
  setNotifyDesktop: (fn) => { _notifyDesktop = fn; },
  notificationGate, notificationKeyAllowed, stockShortCountSQL,
  LOCAL_SYNC_PAGE_SIZE,
  syncCreatedAtPages,
  // خانات الماكينة بتطلع لمحلات الخياطة بس (tests/sync-machine-columns.test.js)
  syncDevices, syncSales,
  // كود الملصق للإكسسوار (tests/sync-inventory-codes.test.js)
  syncAccessories,
  // ضمان الصيانة للسحابة (tests/sync-repair-warranty.test.js)
  syncRepairTickets,
  // دورة الراتب الأسبوعية للموبايل (tests/sync-employee-pay-cycle.test.js)
  syncEmployees,
  // طابور الموبايل (tests/mobile-inbox.test.js)
  mobileClaimedBy,
  // الجرد للموبايل (tests/stocktake-mobile.test.js)
  syncStocktakes,
  // يومية التحويلات (scripts/verify-transfers-shift-closing.js)
  syncTransferShiftClosings,
  // اللمس عند السحب (tests/sync-pull-touch.test.js)
  syncClientAdjustments, syncPaymentWallets, syncRepairParts, syncRepairDayClosings, syncRepairShiftClosings,
  syncInstallmentPlans, syncInstallmentPayments, syncUserShifts, syncSafeMonthClosings,
});

