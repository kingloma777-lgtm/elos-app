'use strict';

/**
 * 🧩 مسارات متنوعة — منقول من `D:\elos-full\db.js`:
 *   · `GET    system-info`                db.js:3716
 *   · `POST   clear-all-data`             db.js:3906
 *   · `POST   auth/verify-admin`          db.js:4386
 *   · `GET    global-device-search`       db.js:4562
 *   · `POST   quick-add`                  db.js:5810
 *   · `GET    sales-general-feed`         db.js:6237
 *   · `POST   delete-device`              db.js:10020
 *   · `DELETE device/:id`                 db.js:10068
 *   · `GET    cash-ledger`                db.js:13965
 *   · `POST   cash-ledger`                db.js:14042
 *   · `POST   branches/set-device`        db.js:15658
 *   · `POST   shop-email/snooze`          db.js:18253
 *   · `POST   reminders-add`              db.js:18275
 *   · `POST   reminders-update`           db.js:18294
 *   · `POST   reminders-complete`         db.js:18315
 *   · `POST   reminders-delete`           db.js:18322
 *   · `GET    users/active`               db.js:23163
 *   · `GET    invoice-counters`           db.js:23610
 *   · `POST   repair-track/enable`        db.js:23921
 *   · `POST   assets-add`                 db.js:26457
 *   · `GET    marketing-audience`         db.js:29050
 *   · `POST   buy-device-from-customer`   db.js:33109
 *   · `POST   trade-in-device`            db.js:33313
 *
 * ═══ فروق معلنة (لا تُخفى) ═══
 *   • `auth/verify-admin`: المصدر يقرأ جدول `users`؛ عندنا الدخول في
 *     `auth_users` (salt منفصل)، فنقرأ منه ونقارن بمطابقة غير حساسة لحالة
 *     الأحرف — نفس ما يفعله `login` عندنا. الشكل والرسائل كما هي.
 *   • `users/active`: نفس السبب — نقرأ `auth_users` (last_login_at · branch_id)
 *     بدل `users` (last_login · work_branch_id). الشكل `{success, users}` كما هو.
 *   • `clear-all-data`: جدول دخولنا `auth_users/auth_roles/auth_sessions` يُبقى
 *     (مثل `users/user_permissions` عندهم) وإلا يُقفل المالك نفسه خارج البرنامج.
 *     وردّ `kept` يذكر ما بقي فعلًا.
 *   • `system-info`: نسخنا الاحتياطية امتدادها `.temo` وتُكتب في `backups/`
 *     مباشرة، فنعدّ `.db` و`.temo` في `backups/daily` و`backups/manual`
 *     و`backups` — وإلا ما شاف البرنامج نسخه هو.
 *   • `repair-track/enable`: لا نقلّد التسجيل السحابي — بلا وسيط مزامنة
 *     نرجّع نفس رسالة المصدر حين لا يكون `ELOS_SYNC_PROXY_URL` مضبوطًا.
 *   • `quick-add`: المصدر يقرأ «النشاط» من `renderer/js/industry.js`؛ لا نشاط
 *     في خلفيتنا فالماركة الافتراضية `Android` (نشاط الموبايل).
 */

const path = require('node:path');
const fs = require('node:fs');

const { BackendError, CODES } = require('./errors');
const { withTransaction } = require('./tx');
const { currentBranchId, readSetting, writeSetting } = require('./settings');
const { posInt, reqStr, num, sanitizeText, sanitizeEnum, sanitizeNotes } = require('./text');
const { normalizeBrand } = require('./brands');
const { autoSellPrice } = require('./auto-price');
const { normalizeBatteryCycles } = require('./battery-cycles');
const { machineFields } = require('./device-fields');
const { ownWarehouseId, mainWarehouseId } = require('./own-warehouse');
const purchaseAttachments = require('./purchase-attachments');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { dateRangeSargable } = require('./date-range');
const { isoDate } = require('./purchases');
const { verifyAdminOnConn } = require('../main/auth');
const backupArchive = require('../main/backup-archive');
const { seedBranchIdRanges } = require('../sync/id-blocks');
const { restampOwnedRows } = require('../sync/engine');
const { BRANCH_OWNED_TABLES } = require('../sync/id-ranges');
const { SEEDED_ROWS, provisionBranchCounters, provisionBranchWarehouses } = require('./branches');
const { safeNegativeBlocked } = require('./safe-balance');
const { moneyDp, isValidMoney, strictNum } = require('./money');
const country = require('./country');

const APP_VERSION = (() => {
  try { return require('../../package.json').version; } catch (_e) { return null; }
})();

/** أسماء المحافظ الافتراضية — `db/wallet-guard.js:43` حرفًا. */
const DEFAULT_WALLET_NAMES = Object.freeze({
  cash: 'كاش سائل - افتراضي',
  mobile_wallet: 'محفظة إلكترونية - افتراضي',
  bank: 'حساب بنكي - افتراضي',
});

/** عناوين جداول البيانات في ملخص «بيانات الجهاز» — db.js:15079 حرفًا. */
const DATA_LABELS = Object.freeze({
  devices: 'جهاز', accessories: 'صنف إكسسوار', repair_parts: 'قطعة غيار',
  clients: 'عميل', suppliers: 'مورّد', sales: 'فاتورة بيع',
  purchases: 'عملية شراء', cash_ledger: 'حركة خزينة', repair_tickets: 'تذكرة صيانة',
  safe_transactions: 'حركة خزنة', employees: 'موظف', installment_plans: 'خطة تقسيط',
  warehouses: 'مخزن', payment_wallets: 'محفظة', transfer_wallets: 'محفظة تحويلات',
  warehouse_items: 'صنف مخزن', money_transfers: 'تحويل أموال',
});

class MiscOpsBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object, auth?: object}} opts */
  constructor({ db, views, auth } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لشريحة المسارات المتنوعة');
    this.app = db;
    this.views = views || null;
    this.auth = auth || null;
  }

  get conn() { return this.app.db; }

  _dp() { return moneyDp(this.conn); }

  _branch() { return currentBranchId(this.conn); }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  /** نطاق الرؤية للقراءات — نفس `views.scope` (يسقط على فرع الجهاز). */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    return this._own(alias);
  }

  _audit(action, details, userId) {
    try {
      const id = Number(userId);
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), Number.isInteger(id) && id > 0 ? id : null);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  /** خطأ برسالة وحالة — نفس `err(msg, status)` في الأصل. */
  _fail(message, status = 400) {
    // 500 عند الأصل خطأ خام (`{error}`) لا خطأ إدخال — و`asResponse` يحوّل
    // أي BackendError غير مصنَّف إلى 400، فنرمي Error عاديًا ليخرج 500.
    if (status >= 500) return new Error(String(message));
    const code = status === 404 ? CODES.NOT_FOUND
      : status === 409 ? CODES.CONFLICT
        : status === 403 ? CODES.FORBIDDEN
          : status === 401 ? CODES.UNAUTHORIZED
            : CODES.INVALID_INPUT;
    return new BackendError(code, String(message));
  }

  _isAdmin(actor) {
    return Boolean(actor && String(actor.role) === 'admin');
  }

  /** مجلد البيانات — جذر `elos.db` عند الأصل؛ عندنا القاعدة في `<dataDir>/db/`. */
  _dataDir() {
    const dbPath = this.app.dbPath || (this.conn && this.conn.file) || '';
    const dir = path.dirname(dbPath);
    return path.basename(dir) === 'db' ? path.dirname(dir) : dir;
  }

  /** خريطة الإعدادات (الشركة ثم فرع الجهاز فوقها) — نفس `getSettingsFromCache`. */
  _settingsMap() {
    const out = {};
    try {
      const rows = this.conn.prepare(
        'SELECT key, value FROM settings WHERE branch_id = 0 OR branch_id = ? ORDER BY branch_id'
      ).all(this._branch());
      for (const r of rows) out[r.key] = r.value;
    } catch (_e) { /* جدول الإعدادات غير موجود بعد */ }
    return out;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /system-info — db.js:3716
  // ══════════════════════════════════════════════════════════════════
  systemInfo() {
    const dataDir = this._dataDir();
    let dbSizeBytes = 0;
    try { dbSizeBytes = fs.statSync(this.app.dbPath).size; } catch (_e) { dbSizeBytes = 0; }
    const dbSize = (dbSizeBytes / (1024 * 1024)).toFixed(2);

    const backupDirs = [
      path.join(dataDir, 'backups', 'daily'),
      path.join(dataDir, 'backups', 'manual'),
      // نسخنا نحن تُكتب في `backups/` مباشرة بامتداد `.temo` (create-backup)
      path.join(dataDir, 'backups'),
    ];
    let lastBackup = null;
    let lastBackupPath = null;
    let backupCount = 0;
    const allBackupFiles = [];
    try {
      for (const backupDir of backupDirs) {
        if (!fs.existsSync(backupDir)) continue;
        for (const f of fs.readdirSync(backupDir)) {
          if (!f.endsWith('.db') && !f.endsWith('.temo')) continue;
          const full = path.join(backupDir, f);
          try {
            const st = fs.statSync(full);
            if (!st.isFile()) continue;
            allBackupFiles.push({ name: f, path: full, time: st.mtime });
          } catch (_e) { /* ملف اختفى بين القراءة والإحصاء */ }
        }
      }
      allBackupFiles.sort((a, b) => b.time - a.time);
      backupCount = allBackupFiles.length;
      if (allBackupFiles.length > 0) {
        lastBackup = allBackupFiles[0].time.toISOString();
        lastBackupPath = allBackupFiles[0].path;
      }
    } catch (_e) { /* لا نسخ */ }

    const deviceCount = this.conn.prepare('SELECT COUNT(*) as count FROM devices').get()?.count || 0;
    const salesCount = this.conn.prepare("SELECT COUNT(*) as count FROM sales WHERE status='completed'").get()?.count || 0;
    const clientCount = this.conn.prepare('SELECT COUNT(*) as count FROM clients').get()?.count || 0;

    return {
      version: 'V 2.1',
      dbSize: dbSize + ' MB',
      dbSizeBytes,
      lastBackup,
      lastBackupPath: lastBackupPath || null,
      backupCount,
      stats: { devices: deviceCount, sales: salesCount, clients: clientCount },
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /clear-all-data — db.js:3906
  // ══════════════════════════════════════════════════════════════════
  clearAllData(p, actor) {
    if (!this._isAdmin(actor)) throw this._fail('هذه العملية مخصصة للمديرين فقط', 403);
    // المسح على الشركة كلها: مدير مربوط بفرع غير الرئيسي لا يمسح
    // بيانات بقية الفروع من جهازه.
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0 && bound !== 1) {
      throw this._fail('مسح كل البيانات لمدير الشركة أو الفرع الرئيسي فقط', 403);
    }

    const CONFIRM_PHRASE = 'حذف جميع البيانات';
    if (!p || String(p.confirm || '').trim() !== CONFIRM_PHRASE) {
      throw this._fail(`لتأكيد العملية اكتب: ${CONFIRM_PHRASE}`, 400);
    }

    // ── ١) نسخة احتياطية إجبارية ──────────────────────────────────
    const dataDir = this._dataDir();
    const backupDir = path.join(dataDir, 'backups', 'pre-wipe');
    let backup;
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      backup = backupArchive.writeArchive({
        db: this.conn,
        destPath: path.join(backupDir, backupArchive.dailyName()),
        dataDir,
        appVersion: APP_VERSION,
      });
    } catch (e) {
      throw this._fail('فشل أخذ النسخة الاحتياطية — لم يُحذف أي شيء. ' + ((e && e.message) || ''), 500);
    }
    if (!backup || !backup.path) {
      throw this._fail('فشل أخذ النسخة الاحتياطية — لم يُحذف أي شيء. ', 500);
    }
    // الأصل يسجّل BACKUP_CREATED من داخل createBackup (db.js:42889) قبل المسح.
    this._audit('BACKUP_CREATED', { type: 'pre-wipe', file: backup.path }, actor.userId);

    // ── ٢) اللي بيفضل: اللي النظام مايشتغلش من غيره + التعريفات ──
    const KEEP = new Set([
      'users', 'user_permissions',
      'settings', 'app_settings',
      'expense_categories',
      'payment_wallets', 'bank_accounts',
      'transfer_wallets',
      'warehouses',
      'barcode_config', 'safe_transaction_templates',
      'employees',
      'invoice_counters',
      'sync_state', 'notification_counts',
      'branches', 'sync_control',
      'sqlite_sequence',
    ]);
    const allTables = this.conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    const present = new Set(allTables);
    // جداول الدخول عندنا غير `users` القديمة — تُبقى كما يُبقى `users` عندهم.
    const AUTH_KEEP = ['auth_users', 'auth_roles', 'auth_sessions'].filter((t) => present.has(t));
    const keepAll = new Set([...KEEP, ...AUTH_KEEP]);
    const toWipe = allTables.filter((t) => !keepAll.has(t) && !t.startsWith('sqlite_'));
    const runIf = (table, sql) => { if (present.has(table)) this.conn.prepare(sql).run(); };

    const wipeBranch = Number(this._branch()) || 1;
    let wipeSingle = true;
    try { wipeSingle = this.conn.prepare('SELECT COUNT(*) AS n FROM branches WHERE is_active = 1').get().n <= 1; } catch (_e) { /* قديم */ }
    let cloudLinked = false;
    try { cloudLinked = !!readSetting('mobile_link_sync_token', this.conn); } catch (_e) { /* بلا إعدادات */ }

    // ── ٣) التنفيذ ──────────────────────────────────────────────
    const fkWasOn = this.conn.pragma('foreign_keys', { simple: true });
    this.conn.pragma('foreign_keys = OFF');
    try { this.conn.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run(); } catch (_e) { /* قديم */ }
    const deleted = {};
    let totalRows = 0;
    try {
      withTransaction(this.conn, () => {
        for (const t of toWipe) {
          const n = Number(this.conn.prepare(`DELETE FROM "${t}"`).run().changes) || 0;
          if (n) { deleted[t] = n; totalRows += n; }
        }
        runIf('sqlite_sequence', 'DELETE FROM sqlite_sequence');
        try { seedBranchIdRanges(this.conn, this._branch()); } catch (_e) { /* نطاقات المفاتيح */ }
        runIf('invoice_counters', `UPDATE invoice_counters SET last_number = 0 WHERE branch_id = ${wipeBranch}`);
        runIf('transfer_wallets', 'UPDATE transfer_wallets SET balance = 0');
        runIf('sync_state', 'DELETE FROM sync_state');
        if (cloudLinked) {
          runIf('sync_state', `INSERT INTO sync_state (table_name, last_sync_at, last_error, synced_count)
            VALUES ('__cloud_reset', datetime('now','localtime'), 'pending|b${wipeBranch}|s${wipeSingle ? 1 : 0}', 0)`);
        }
        runIf('notification_counts', 'DELETE FROM notification_counts');
      });
    } finally {
      try { this.conn.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); } catch (_e) { /* قديم */ }
      this.conn.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
    }

    try { this.conn.pragma('wal_checkpoint(TRUNCATE)'); } catch (_e) { /* تجاهل */ }
    try { this.conn.exec('VACUUM'); } catch (_e) { /* تجاهل */ }

    this._audit('ALL_DATA_CLEARED', {
      backup: backup.path, tables: toWipe.length, rows: totalRows,
    }, actor.userId);

    return {
      success: true,
      backupFile: backup.path,
      tablesCleared: Object.keys(deleted).length,
      rowsDeleted: totalRows,
      cloudReset: cloudLinked ? 'scheduled' : 'not_linked',
      kept: [...keepAll].filter((t) => t !== 'sqlite_sequence'),
      deleted,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /auth/verify-admin — db.js:4386
  // ══════════════════════════════════════════════════════════════════
  verifyAdmin(p, actor) {
    if (!p || typeof p.username !== 'string' || !p.username.trim()
        || typeof p.password !== 'string' || !p.password.trim()) {
      throw this._fail('أدخل اسم المستخدم وكلمة المرور', 400);
    }
    // نفس حماية الدخول موحّدة في auth.verifyAdminOnConn: قصّ/UPPER،
    // base_role=admin، نشط، عدّاد قفل، ربط فرع الجهاز، وتدقيق.
    const r = verifyAdminOnConn(this.conn, {
      username: p.username, password: p.password, source: 'auth/verify-admin',
    });
    if (!r.ok) {
      throw this._fail(r.locked
        ? 'الحساب مقفل مؤقتاً بسبب المحاولات الفاشلة'
        : 'بيانات المدير غير صحيحة أو المستخدم ليس مديراً', r.locked ? 403 : 401);
    }
    void actor;
    return { success: true, isAdmin: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /global-device-search — db.js:4562
  // ══════════════════════════════════════════════════════════════════
  globalDeviceSearch(url) {
    const q = Object.fromEntries(url.searchParams.entries());
    const imei = (q.imei || '').trim();
    if (!imei || imei.length < 3) {
      throw this._fail('يجب إدخال 3 أحرف على الأقل للبحث', 400);
    }
    const sql = `
      SELECT
        d.id, d.type, d.model, d.storage, d.color, d.condition, d.imei1, d.imei2,
        d.purchase_cost, d.expected_price, d.wholesale_price, d.ntra_tax, d.status,
        d.battery_health, d.battery_cycles, d.has_box, d.source, d.notes,
        d.warehouse_id, d.created_at, d.updated_at,
        w.name as warehouse_name,
        w.icon as warehouse_icon,
        CASE
          WHEN d.warehouse_id IS NULL THEN 'مخزن الأجهزة الرئيسي'
          ELSE COALESCE(w.name, 'مخزن غير معروف')
        END as warehouse_display_name
      FROM devices d
      LEFT JOIN warehouses w ON w.id = d.warehouse_id
      WHERE ${this._scope('d', url)} AND (d.imei1 LIKE @imei OR d.imei2 LIKE @imei OR d.model LIKE @imei)
      ORDER BY
        CASE
          WHEN d.imei1 = @exactImei OR d.imei2 = @exactImei THEN 0
          ELSE 1
        END,
        d.id DESC
      LIMIT 20
    `;
    const devices = this.conn.prepare(sql).all({ imei: `%${imei}%`, exactImei: imei });
    return { devices, count: devices.length, search_term: imei };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /quick-add — db.js:5810
  // ══════════════════════════════════════════════════════════════════
  quickAdd(p, actor) {
    const src = p || {};
    if (!src.model || !String(src.model).trim()) throw this._fail('model_required', 400);

    const imei1 = (src.imei1 || '').trim();
    const imei2 = (src.imei2 || '').trim();
    const dupSql = `SELECT id, model, status FROM devices
      WHERE (imei1 = ? OR imei2 = ?) AND status NOT IN ('sold','archived','scrapped','returned')`;
    if (imei1) {
      const ex = this.conn.prepare(dupSql).get(imei1, imei1);
      if (ex) throw this._fail(`IMEI موجود مسبقاً: ${imei1} (${ex.model})`, 409);
    }
    if (imei2) {
      const ex = this.conn.prepare(dupSql).get(imei2, imei2);
      if (ex) throw this._fail(`IMEI موجود مسبقاً: ${imei2} (${ex.model})`, 409);
    }

    // short_code تلقائي 4 أرقام (1000–4999) — نفس مسلسل الأصل
    const lastCode = this.conn.prepare(`
      SELECT MAX(CAST(short_code AS INTEGER)) as lastCode
      FROM devices
      WHERE short_code IS NOT NULL AND short_code != ''
        AND CAST(short_code AS INTEGER) >= 1000
        AND CAST(short_code AS INTEGER) < 5000
    `).get();
    let nextShortCode = ((lastCode && lastCode.lastCode) || 999) + 1;
    if (nextShortCode < 1000) nextShortCode = 1000;
    if (nextShortCode >= 5000) nextShortCode = 4999;
    const autoShortCode = String(nextShortCode).padStart(4, '0');

    const manualShortCode = String(src.short_code || '').trim();
    let shortCode = autoShortCode;
    if (manualShortCode) {
      const takenBy = this.conn.prepare('SELECT id, model FROM devices WHERE short_code = ?').get(manualShortCode);
      if (takenBy) {
        throw this._fail(
          `الباركود ${manualShortCode} متسجّل على جهاز تاني (${takenBy.model || '#' + takenBy.id}). امسح باركود مختلف أو سيبه تلقائي.`,
          409
        );
      }
      shortCode = manualShortCode;
    }

    const quickSourceName = (src.source_name || '').toString().trim() || null;
    const quickSupplierId = src.supplier_id && /^\d+$/.test(String(src.supplier_id)) ? Number(src.supplier_id) : null;
    const type = normalizeBrand(src.type) || 'Android';
    const condition = src.condition || 'used';
    const cost = num(src.purchase_cost, 0);
    const mf = machineFields(src);

    const info = this.conn.prepare(`
      INSERT INTO devices(
        type, model, storage, ram, color, condition, imei1, imei2,
        purchase_cost, expected_price, wholesale_price, ntra_tax,
        source, source_name, supplier_id, notes, battery_health, battery_cycles, has_box,
        warehouse_id, short_code,
        machine_category, thread_count, power_type, needle_type, motor_condition
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      type,
      reqStr(src.model, 'model_required'),
      src.storage || '',
      src.ram || '',
      src.color || '',
      condition,
      src.imei1 || null,
      src.imei2 || null,
      cost,
      autoSellPrice(this.conn, 'devices', cost, num(src.expected_price, 0)),
      num(src.wholesale_price, 0),
      num(src.ntra_tax, 0),
      src.source || null,
      quickSourceName,
      quickSupplierId,
      src.notes || null,
      src.battery_health != null ? num(src.battery_health, null) : null,
      normalizeBatteryCycles(src.battery_cycles, type, condition),
      src.has_box ? 1 : 0,
      ownWarehouseId(this.conn, src.warehouse_id, 'devices'),
      shortCode,
      mf.machine_category, mf.thread_count, mf.power_type, mf.needle_type, mf.motor_condition
    );
    return { id: Number(info.lastInsertRowid) };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /sales-general-feed — db.js:6237
  // ══════════════════════════════════════════════════════════════════
  salesGeneralFeed(url) {
    try {
      const q = Object.fromEntries(url.searchParams.entries());
      const from = isoDate(q.from, '1970-01-01');
      const to = isoDate(q.to, '2999-12-31');
      const args = { from, to };
      const retDate = (alias) => (q.status === 'returned'
        ? `COALESCE(${alias}.returned_at, ${alias}.created_at)` : `${alias}.created_at`);

      const unionSql = `
        SELECT CAST(s.id AS TEXT) AS id, 'device' AS type, 'device' AS sale_type,
               (COALESCE(d.type,'') || '|' || COALESCE(d.model,'') || '|' || COALESCE(d.storage,'')) AS item_id,
               TRIM(COALESCE(d.model,'') || ' ' || COALESCE(d.type,'')) AS product_name,
               TRIM(COALESCE(d.storage,'') || ' ' || COALESCE(d.color,'')) AS product_details,
               COALESCE(s.customer_name, c.name, '') AS customer_name,
               COALESCE(s.customer_phone, '') AS customer_phone,
               COALESCE(s.sell_price, 0) AS price,
               1 AS quantity,
               (COALESCE(s.sell_price,0) - COALESCE(s.discount,0)) AS total,
               COALESCE(s.discount, 0) AS discount,
               s.created_at AS created_at,
               COALESCE(s.status, 'completed') AS status,
               (COALESCE(s.sell_price,0) - COALESCE(s.discount,0) - COALESCE(s.vat_amount,0) - COALESCE(s.cost_at_sale, d.purchase_cost, 0)) AS profit,
               0 AS returned_quantity
          FROM sales s
          LEFT JOIN devices d ON d.id = s.device_id
          LEFT JOIN clients c ON c.id = s.client_id
         WHERE ${this._scope('s', url)} AND ${dateRangeSargable(retDate('s'), '@from', '@to')}

        UNION ALL

        SELECT CAST(am.id AS TEXT), 'accessory', 'accessory',
               CAST(am.accessory_id AS TEXT),
               COALESCE(a.name, 'إكسسوار'),
               COALESCE(a.category, ''),
               COALESCE(am.client_name, '') , '',
               COALESCE(am.unit_price, 0),
               ABS(COALESCE(am.quantity, 0)),
               ABS(COALESCE(am.total_price, 0)),
               0,
               am.created_at,
               CASE WHEN am.type = 'return' THEN 'returned' ELSE COALESCE(am.status, 'completed') END,
               CASE WHEN am.type = 'return' THEN 0
                    ELSE ABS(COALESCE(am.total_price,0)) - COALESCE(am.vat_amount,0) - COALESCE(am.cost_at_sale, a.purchase_price, 0) * ABS(COALESCE(am.quantity,0)) END,
               COALESCE(am.returned_quantity, 0)
          FROM accessory_movements am
          LEFT JOIN accessories a ON a.id = am.accessory_id
         WHERE ${this._scope('am', url)} AND am.type IN ('sale', 'return') AND ${dateRangeSargable(retDate('am'), '@from', '@to')}

        UNION ALL

        SELECT CAST(rii.id AS TEXT), 'repair', 'repair',
               CAST(rii.ref_id AS TEXT),
               COALESCE(rii.name, 'قطعة صيانة'),
               COALESCE(rp.category, ''),
               COALESCE(rt.customer_name, ''), COALESCE(rt.customer_phone, ''),
               COALESCE(rii.unit_price, 0),
               ABS(COALESCE(rii.qty, 1)),
               COALESCE(rii.line_total, 0),
               0,
               ri.created_at,
               CASE WHEN rt.delivered_at IS NOT NULL THEN 'completed' ELSE 'pending' END,
               (COALESCE(rii.line_total,0) - COALESCE(rpm.unit_cost, rp.unit_cost, 0) * ABS(COALESCE(rii.qty,1))),
               0
          FROM repair_invoice_items rii
          JOIN repair_invoices ri ON rii.invoice_id = ri.id
          JOIN repair_tickets rt ON ri.ticket_id = rt.id
          LEFT JOIN repair_parts rp ON rp.id = rii.ref_id
          LEFT JOIN repair_parts_movements rpm ON rpm.part_id = rii.ref_id
            AND rpm.type = 'consume'
            AND rpm.note LIKE '%تذكرة #' || rt.ticket_no || '%'
         WHERE ${this._scope('rii', url)} AND rii.type = 'part'
           AND date(COALESCE(rt.delivered_at, ri.created_at)) BETWEEN @from AND @to

        UNION ALL

        SELECT 'pos_rp_' || rps.id, 'repair_pos', 'repair_pos',
               CAST(rps.part_id AS TEXT),
               COALESCE(rp2.name, 'قطعة غيار'),
               COALESCE(rp2.category, rp2.sku, ''),
               COALESCE(rps.client_name, ''), COALESCE(rps.client_phone, ''),
               COALESCE(rps.unit_price, 0),
               ABS(COALESCE(rps.quantity, 1)),
               COALESCE(rps.total_price, 0),
               COALESCE(rps.discount, 0),
               rps.created_at,
               COALESCE(rps.status, 'completed'),
               COALESCE(rps.profit, 0),
               COALESCE(rps.returned_quantity, 0)
          FROM repair_parts_pos_sales rps
          LEFT JOIN repair_parts rp2 ON rp2.id = rps.part_id
         WHERE ${this._scope('rps', url)} AND ${dateRangeSargable(retDate('rps'), '@from', '@to')}
      `;

      let where = ' WHERE 1=1';
      if (q.type && q.type !== 'all') { where += ' AND f.type = @type'; args.type = q.type; }
      if (q.status === 'returned') where += " AND f.status = 'returned'";
      else if (q.status === 'completed') where += " AND COALESCE(f.status,'') != 'returned'";
      if (q.search) {
        where += ` AND (f.product_name LIKE @search OR f.product_details LIKE @search
                     OR f.customer_name LIKE @search OR f.customer_phone LIKE @search)`;
        args.search = '%' + String(q.search).trim() + '%';
      }
      const base = `FROM (${unionSql}) f${where}`;

      const total = this.conn.prepare(`SELECT COUNT(*) AS c ${base}`).get(args).c || 0;
      const pageSize = Math.min(Math.max(parseInt(q.pageSize || '50', 10) || 50, 1), 500);
      const page = Math.max(parseInt(q.page || '1', 10) || 1, 1);
      args.limit = pageSize;
      args.offset = (page - 1) * pageSize;

      const rows = this.conn.prepare(`
        SELECT f.* ${base}
        ORDER BY f.created_at DESC, f.id DESC
        LIMIT @limit OFFSET @offset
      `).all(args);

      return { data: rows, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
    } catch (e) {
      if (e instanceof BackendError) throw e;
      throw this._fail('تعذّر جلب سجل المبيعات العامة: ' + e.message, 500);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /delete-device — db.js:10020
  // ══════════════════════════════════════════════════════════════════
  deleteDevice(p, actor) {
    const id = posInt(p && p.id, 'invalid_id');
    const dev = this.conn.prepare('SELECT * FROM devices WHERE id=?').get(id);
    if (!dev) throw this._fail('device_not_found', 404);
    if (dev.status === 'sold') throw this._fail('لا يمكن حذف جهاز مباع! استخدم الأرشفة بدلاً من ذلك.', 400);
    if (dev.status === 'reserved') throw this._fail('لا يمكن حذف جهاز محجوز!', 400);

    const salesCount = this.conn.prepare('SELECT COUNT(*) c FROM sales WHERE device_id = ?').get(id).c || 0;
    if (salesCount > 0) {
      this.conn.prepare(`UPDATE devices SET status = 'archived', updated_at = datetime('now', 'localtime') WHERE id = ?`).run(id);
      this._audit('DEVICE_ARCHIVED_INSTEAD_OF_DELETE', {
        device_id: id, model: dev.model, imei1: dev.imei1, sales_count: salesCount,
      }, actor && actor.userId);
      return { ok: true, archived: true, sales_count: salesCount };
    }

    withTransaction(this.conn, () => {
      this.conn.prepare(`UPDATE purchases SET device_id = NULL, notes = COALESCE(notes, '') || ' [جهاز محذوف #${id}]' WHERE device_id=?`).run(id);
      deleteWithTombstones(this.conn, 'devices', 'id=?', id);
      this._audit('DEVICE_DELETED_FROM_INVENTORY', {
        device_id: id, model: dev.model, imei1: dev.imei1, status: dev.status,
      }, actor && actor.userId);
    });
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // DELETE /device/:id — db.js:10068
  // ══════════════════════════════════════════════════════════════════
  deviceDelete(idRaw, actor) {
    const id = posInt(idRaw, 'invalid_id');
    const dev = this.conn.prepare('SELECT * FROM devices WHERE id=?').get(id);
    if (!dev) throw this._fail('device_not_found', 404);
    // Branch guard (PARTIAL-security, Batch19): a branch-bound actor
    // cannot delete another branch's device — hidden as not-found.
    // Ref deletes unscoped (bound admin on HQ device removes branch-1
    // rows). Unbound/HQ actors keep ref behaviour exactly, including
    // the cross-branch delete failing in the sync guard (500).
    const boundBranch = Number(actor && actor.branchId) || 0;
    if (boundBranch && Number(dev.branch_id) !== boundBranch) {
      throw this._fail('device_not_found', 404);
    }
    if (dev.status !== 'archived') throw this._fail('only_archived_can_be_deleted', 400);

    const salesRefs = this.conn.prepare('SELECT COUNT(*) c FROM sales WHERE device_id = ?').get(id).c || 0;
    if (salesRefs > 0) {
      throw this._fail('الجهاز عليه حركات بيع مسجلة — الحذف النهائي هيكسر سجلات المبيعات. سيبه في الأرشيف وتاريخه محفوظ.', 400);
    }

    withTransaction(this.conn, () => {
      this.conn.prepare('UPDATE purchases SET device_id = NULL WHERE device_id=?').run(id);
      deleteWithTombstones(this.conn, 'devices', 'id=?', id);
      this._audit('DEVICE_DELETED', {
        device_id: id, model: dev.model, imei1: dev.imei1,
      }, actor && actor.userId);
    });
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /cash-ledger — db.js:13965
  // ══════════════════════════════════════════════════════════════════
  cashLedgerGet(url, actor) {
    const clientId = url.searchParams.get('client_id');
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const filterUserId = url.searchParams.get('user_id');

    let effectiveUserId = filterUserId;
    if (filterUserId === 'current') {
      effectiveUserId = (actor && actor.userId) || null;
    }

    if (clientId) {
      const paymentsSafe = this.conn.prepare(`
        SELECT id, amount, description as note, created_at, 'in' as kind
        FROM safe_transactions
        WHERE reference_type = 'client_payment' AND reference_id = ? AND deleted_at IS NULL
        ORDER BY created_at DESC
      `).all(Number(clientId));
      const paymentsCash = this.conn.prepare(`
        SELECT * FROM cash_ledger
        WHERE kind = 'in' AND ref = ?
        ORDER BY created_at DESC
      `).all(`client_payment_${clientId}`);
      return [...paymentsSafe, ...paymentsCash].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    }

    let sql = `SELECT * FROM cash_ledger WHERE ${this._own('')} AND 1=1`;
    const params = {};
    if (effectiveUserId) {
      sql += ' AND user_id = @userId';
      params.userId = Number(effectiveUserId);
    }
    const walletId = url.searchParams.get('wallet_id');
    if (walletId) {
      sql += ' AND wallet_id = @walletId';
      params.walletId = Number(walletId);
    }
    if (from && to) {
      sql += ' AND DATE(created_at) BETWEEN @from AND @to';
      params.from = from;
      params.to = to;
    }
    const after = url.searchParams.get('after');
    if (after) {
      sql += ' AND created_at > @after';
      params.after = after;
    }
    const limit = Math.max(1, parseInt(url.searchParams.get('limit') || '1000', 10) || 1000);
    sql += ` ORDER BY created_at DESC LIMIT ${limit}`;
    const stmt = this.conn.prepare(sql);
    return Object.keys(params).length ? stmt.all(params) : stmt.all();
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /cash-ledger — db.js:14042
  // ══════════════════════════════════════════════════════════════════
  cashLedgerPost(p, actor) {
    const src = p || {};
    if (src.kind !== undefined && src.kind !== null && src.kind !== ''
        && !['in', 'out'].includes(String(src.kind).trim().toLowerCase())) {
      throw this._fail('نوع قيد الدرج غير صحيح', 400);
    }
    const kind = sanitizeEnum(src.kind, ['in', 'out'], 'in');
    if (!isValidMoney(src.amount, { positive: true })) throw this._fail('المبلغ يجب أن يكون أكبر من صفر', 400);
    const amount = strictNum(src.amount);
    const ref = sanitizeText(src.ref || '', 50);
    const walletId = src.wallet_id ? posInt(src.wallet_id, 'معرف المحفظة غير صحيح') : null;
    const walletType = sanitizeEnum(src.wallet_type, ['cash', 'mobile_wallet', 'bank'], 'cash');
    const note = sanitizeText(src.note || '', 500);
    const category = sanitizeText(src.category || '', 50) || null;

    if (amount <= 0) throw this._fail('المبلغ يجب أن يكون أكبر من صفر', 400);

    const finalWalletId = this._ensureWalletId(walletType, walletId);
    const writeProfitToSafe = (kind === 'in' && category === 'ربح صافي');
    const ledgerUserId = (actor && actor.userId) || null;
    const ledgerUsername = (actor && actor.username) || 'unknown';

    const insertedId = withTransaction(this.conn, () => {
      const cashRes = this.conn.prepare(`
        INSERT INTO cash_ledger (kind, amount, ref, wallet_type, wallet_id, note, category, user_id, username)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(kind, amount, ref, walletType, finalWalletId, note, category, ledgerUserId, ledgerUsername);

      if (writeProfitToSafe) {
        const safePaymentMethod = walletType === 'mobile_wallet' ? 'card' : walletType === 'bank' ? 'transfer' : 'cash';
        const walletNames = { cash: 'كاش سائل', mobile_wallet: 'محفظة إلكترونية', bank: 'بنك' };
        this.conn.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'ربح صافي', ?, ?, ?, ?, 'cash_ledger_profit', ?, ?)
        `).run(
          amount,
          note || `ربح صافي - ${walletNames[walletType]}`,
          safePaymentMethod,
          walletType,
          finalWalletId,
          Number(cashRes.lastInsertRowid),
          ledgerUsername
        );
      }
      return Number(cashRes.lastInsertRowid);
    });
    return { ok: true, id: insertedId };
  }

  /** `wallet-guard.ensureWalletId` — db/wallet-guard.js:45 حرفًا (بفرع الجهاز). */
  _ensureWalletId(walletType, providedWalletId) {
    const type = DEFAULT_WALLET_NAMES[walletType] ? walletType : 'cash';
    const me = this._branch();
    if (providedWalletId) {
      const id = parseInt(providedWalletId, 10);
      if (!Number.isNaN(id) && id > 0) {
        const exists = this.conn.prepare(
          'SELECT id FROM payment_wallets WHERE id = ? AND type = ? AND is_active = 1 AND branch_id = ?'
        ).get(id, type, me);
        if (exists) return exists.id;
      }
    }
    const defaultWallet = this.conn.prepare(
      'SELECT id FROM payment_wallets WHERE type = ? AND is_default = 1 AND is_active = 1 AND branch_id = ? LIMIT 1'
    ).get(type, me);
    if (defaultWallet) return defaultWallet.id;
    const anyWallet = this.conn.prepare(
      'SELECT id FROM payment_wallets WHERE type = ? AND is_active = 1 AND branch_id = ? LIMIT 1'
    ).get(type, me);
    if (anyWallet) return anyWallet.id;
    const created = this.conn.prepare(
      'INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, ?, 1, 1, ?)'
    ).run(DEFAULT_WALLET_NAMES[type], type, me);
    return Number(created.lastInsertRowid);
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /branches/set-device — db.js:15658
  // ══════════════════════════════════════════════════════════════════
  setDeviceBranch(p, actor) {
    if (!this._isAdmin(actor)) throw this._fail('هذه العملية مخصصة للمديرين فقط', 403);

    const id = posInt(p && p.branch_id, 'معرف الفرع غير صحيح');
    const branch = this.conn.prepare('SELECT * FROM branches WHERE id = ?').get(id);
    if (!branch) throw this._fail('الفرع غير موجود', 404);
    if (!branch.is_active) throw this._fail('لا يمكن ربط الجهاز بفرع موقوف', 400);

    const before = this._branch();
    if (before === id) return { success: true, changed: false, branchId: id };

    const localData = this._deviceDataSummary();
    const carryData = before === 1 && localData.hasData;
    let preJoinBackup = null;
    if (carryData) {
      try {
        const dir = path.join(this._dataDir(), 'backups', 'pre-join');
        fs.mkdirSync(dir, { recursive: true });
        const b = backupArchive.writeArchive({
          db: this.conn,
          destPath: path.join(dir, backupArchive.dailyName()),
          dataDir: this._dataDir(),
          appVersion: APP_VERSION,
        });
        if (!b || !b.path) throw new Error('سبب غير معروف');
        preJoinBackup = b.path;
        // الأصل يسجّل BACKUP_CREATED من داخل createBackup (db.js:42889).
        this._audit('BACKUP_CREATED', { type: 'pre-join', file: b.path }, actor && actor.userId);
      } catch (e) {
        throw this._fail(
          'الجهاز ده عليه بيانات، وماقدرناش ناخد نسخة احتياطية قبل الربط ('
          + (e.message || 'خطأ') + '). الربط اتوقف ومافيش حاجة اتغيّرت.',
          500
        );
      }
    }

    let restamped = 0;
    withTransaction(this.conn, () => {
      this.conn.prepare(
        "UPDATE sync_control SET branch_id = ?, sync_enabled = 1, updated_at = datetime('now', 'localtime') WHERE id = 1"
      ).run(id);
      if (carryData) restamped = restampOwnedRows(this.conn, before, id);
      seedBranchIdRanges(this.conn, id);
      provisionBranchCounters(this.conn, id);
      provisionBranchWarehouses(this.conn, id);
    });

    this._audit('BRANCH_DEVICE_SET', {
      branchId: id, from: before, restamped, preJoinBackup,
    }, actor && actor.userId);

    return {
      success: true,
      changed: true,
      branchId: id,
      restamped,
      preJoinBackup,
      requiresRestart: true,
      message: `تم ربط الجهاز بفرع «${branch.name}».`
        + (restamped ? ` بياناتك (${restamped} سجل) اتنقلت معاك للفرع ده.` : '')
        + ' لازم تقفل البرنامج وتفتحه تاني.',
    };
  }

  /** `deviceDataSummary` — db.js:15097 حرفًا. */
  _deviceDataSummary() {
    const me = this._branch();
    const items = [];
    let total = 0;
    for (const t of BRANCH_OWNED_TABLES) {
      try {
        const cols = this.conn.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
        if (!cols.includes('branch_id')) continue;
        const n = this.conn.prepare(`SELECT COUNT(*) n FROM ${t} WHERE branch_id = ?`).get(me).n || 0;
        const extra = Math.max(0, n - (SEEDED_ROWS[t] || 0));
        if (extra > 0) {
          total += extra;
          items.push({ table: t, rows: extra, label: DATA_LABELS[t] || t });
        }
      } catch (_e) { /* جدول مش موجود */ }
    }
    items.sort((a, b) => b.rows - a.rows);
    return { hasData: total > 0, total, items };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /shop-email/snooze — db.js:18253
  // ══════════════════════════════════════════════════════════════════
  shopEmailSnooze(actor) {
    if (!this._isAdmin(actor)) throw this._fail('هذه العملية مخصصة للمديرين فقط', 403);
    const until = new Date(Date.now() + 14 * 86400000).toISOString();
    writeSetting(this.conn, 'shop_email_notice_snoozed_until', until, 'mobile_link');
    this._audit('SHOP_EMAIL_NOTICE_SNOOZED', { until }, actor && actor.userId);
    return { success: true, until };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /reminders-add · update · complete · delete — db.js:18275-18326
  // ══════════════════════════════════════════════════════════════════
  reminderAdd(p) {
    const src = p || {};
    const info = this.conn.prepare(`
      INSERT INTO reminders(title,description,reminder_date,reminder_time,category,priority,related_type,related_id,notes)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(
      reqStr(src.title, 'title_required'),
      (src.description || '').trim() || null,
      reqStr(src.reminder_date, 'date_required'),
      (src.reminder_time || '').trim() || null,
      src.category || 'other',
      src.priority || 'medium',
      src.related_type || 'none',
      src.related_id ? Number(src.related_id) : null,
      (src.notes || '').trim() || null
    );
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  reminderUpdate(p) {
    const src = p || {};
    const id = posInt(src.id, 'invalid_id');
    const cur = this.conn.prepare('SELECT * FROM reminders WHERE id=?').get(id);
    if (!cur) throw this._fail('not_found', 404);
    this.conn.prepare(`
      UPDATE reminders SET title=?,description=?,reminder_date=?,reminder_time=?,category=?,priority=?,status=?,notes=? WHERE id=?
    `).run(
      src.title != null ? String(src.title).trim() : cur.title,
      src.description != null ? String(src.description).trim() : cur.description,
      src.reminder_date != null ? String(src.reminder_date) : cur.reminder_date,
      src.reminder_time != null ? String(src.reminder_time) : cur.reminder_time,
      src.category != null ? String(src.category) : cur.category,
      src.priority != null ? String(src.priority) : cur.priority,
      src.status != null ? String(src.status) : cur.status,
      src.notes != null ? String(src.notes) : cur.notes,
      id
    );
    return { ok: true };
  }

  reminderComplete(p) {
    const id = posInt(p && p.id, 'invalid_id');
    this.conn.prepare("UPDATE reminders SET status='completed', completed_at=datetime('now', 'localtime') WHERE id=?").run(id);
    return { ok: true };
  }

  reminderDelete(p) {
    this.conn.prepare('DELETE FROM reminders WHERE id=?').run(posInt(p && p.id, 'invalid_id'));
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /users/active — db.js:23163
  // ══════════════════════════════════════════════════════════════════
  usersActive() {
    let users = [];
    try {
      users = this.conn.prepare(`
        SELECT username
        FROM auth_users
        WHERE is_active = 1
          AND COALESCE(branch_id, 0) IN (0, ?)
        ORDER BY last_login_at DESC NULLS LAST, id ASC
        LIMIT 5
      `).all(this._branch());
    } catch (_e) { users = []; }
    return { success: true, users };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /invoice-counters — db.js:23610
  // ══════════════════════════════════════════════════════════════════
  invoiceCounters() {
    try {
      return this.conn.prepare('SELECT * FROM invoice_counters WHERE branch_id = ? ORDER BY type').all(this._branch());
    } catch (error) {
      throw this._fail('فشل جلب العدادات: ' + error.message, 500);
    }
  }

  // PUT /invoice-counters/:type — settings.js save/reset (prefix/padding or
  // last_number). Branch-scoped like the GET; admin only (settings write).
  invoiceCounterUpdate(type, payload, actor) {
    if (!this._isAdmin(actor)) throw this._fail('هذه العملية مخصصة للمديرين فقط', 403);
    const t = String(type || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]*$/.test(t)) throw this._fail('نوع العداد غير صحيح', 400);
    const p = payload || {};
    const sets = []; const vals = [];
    if (p.prefix !== undefined) {
      const prefix = String(p.prefix || '').trim();
      if (!prefix || prefix.length > 20) throw this._fail('البادئة غير صحيحة', 400);
      sets.push('prefix = ?'); vals.push(prefix);
    }
    if (p.padding !== undefined) {
      const padding = Number(p.padding);
      if (!Number.isInteger(padding) || padding < 3 || padding > 10) throw this._fail('عدد الأرقام يجب أن يكون بين 3 و 10', 400);
      sets.push('padding = ?'); vals.push(padding);
    }
    if (p.last_number !== undefined) {
      const last = Number(p.last_number);
      if (!Number.isInteger(last) || last < 0) throw this._fail('آخر رقم غير صحيح', 400);
      sets.push('last_number = ?'); vals.push(last);
    }
    if (!sets.length) throw this._fail('لا توجد قيم لحفظها', 400);
    const branch = this._branch();
    const row = this.conn.prepare('SELECT * FROM invoice_counters WHERE branch_id = ? AND type = ?').get(branch, t);
    if (!row) throw this._fail('العداد غير موجود', 404);
    this.conn.prepare(`UPDATE invoice_counters SET ${sets.join(', ')}, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = ?`)
      .run(...vals, branch, t);
    return { success: true, counter: this.conn.prepare('SELECT * FROM invoice_counters WHERE branch_id = ? AND type = ?').get(branch, t) };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /repair-track/enable — db.js:23921
  // ══════════════════════════════════════════════════════════════════
  repairTrackEnable(actor) {
    if (!this._isAdmin(actor)) throw this._fail('هذه العملية مخصصة للمديرين فقط', 403);
    let provisioned = !!readSetting('mobile_link_sync_token', this.conn);
    let provisionError = null;
    if (!provisioned) {
      // لا وسيط مزامنة في النسخة المحلية — نفس رسالة المصدر حين لا يكون
      // `ELOS_SYNC_PROXY_URL` مضبوطًا (main/provisioning.js:101).
      provisionError = 'خدمة المزامنة مش متضبطة على الجهاز ده (ELOS_SYNC_PROXY_URL).';
    }
    return { ok: true, provisioned, error: provisionError };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /assets-add — db.js:26457
  // ══════════════════════════════════════════════════════════════════
  assetsAdd(p, actor) {
    try {
      const src = p || {};
      const name = reqStr(src.name, 'اسم الأصل مطلوب');
      const warehouseId = posInt(src.warehouse_id, 'معرف المخزن غير صحيح');
      const value = num(src.value, 0);
      const quantity = Math.max(1, parseInt(src.quantity, 10) || 1);
      const category = (src.category || '').trim();
      const notes = src.notes ? sanitizeNotes(String(src.notes)) : '';
      const acquisition = (src.acquisition || 'capital').trim();

      if (value < 0) throw this._fail('قيمة الأصل غير صحيحة', 400);
      if (!['capital', 'purchase'].includes(acquisition)) throw this._fail('نوع الاقتناء غير صحيح', 400);

      const warehouse = this.conn.prepare('SELECT id, type FROM warehouses WHERE id = ? AND is_active = 1').get(warehouseId);
      if (!warehouse) throw this._fail('المخزن غير موجود', 404);
      if (warehouse.type !== 'fixed_assets') throw this._fail('المخزن المحدد ليس مخزن أصول ثابتة', 400);

      let finalWalletType = null;
      let finalWalletId = null;
      let totalCost = 0;
      if (acquisition === 'purchase') {
        totalCost = value * quantity;
        finalWalletType = src.wallet_type || 'cash';
        finalWalletId = src.wallet_id ? posInt(src.wallet_id, 'معرف المحفظة غير صحيح') : null;
        if (finalWalletId) {
          const wallet = this.conn.prepare(
            `SELECT * FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`
          ).get(finalWalletId);
          if (!wallet) throw this._fail('المحفظة غير موجودة أو معطلة', 404);
          finalWalletType = wallet.type;
        } else {
          const defaultWallet = this.conn.prepare(
            `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1 LIMIT 1`
          ).get(finalWalletType);
          if (defaultWallet) finalWalletId = defaultWallet.id;
        }

        const balRow = (sql, ...args) => this.conn.prepare(sql).get(...args).total || 0;
        const walletCond = finalWalletId
          ? '(wallet_id = ? OR (wallet_id IS NULL AND wallet_type = ?))'
          : "(wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash'))";
        const walletArgs = finalWalletId ? [finalWalletId, finalWalletType] : [finalWalletType, finalWalletType];
        const own = this._own('');

        const deposits = balRow(
          `SELECT COALESCE(SUM(amount),0) total FROM safe_transactions
           WHERE deleted_at IS NULL AND ${own} AND type IN ('deposit','sale') AND ${walletCond}`, ...walletArgs);
        const withdrawals = balRow(
          `SELECT COALESCE(SUM(amount),0) total FROM safe_transactions
           WHERE deleted_at IS NULL AND ${own} AND type IN ('withdrawal','purchase','expense','transfer') AND ${walletCond}`, ...walletArgs);
        const incomingTransfers = balRow(
          `SELECT COALESCE(SUM(amount),0) total FROM safe_transactions
           WHERE deleted_at IS NULL AND ${own} AND type = 'transfer' AND target_wallet = ?`, finalWalletType);
        const currentBalance = deposits - withdrawals + incomingTransfers;

        if (safeNegativeBlocked(this.conn) && totalCost > currentBalance) {
          const walletNames = { cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };
          throw this._fail(
            `رصيد ${walletNames[finalWalletType] || 'المحفظة'} غير كافٍ. الرصيد الحالي: ${currentBalance.toFixed(this._dp())} ج.م`,
            400
          );
        }
      }

      const username = (actor && actor.username) || 'system';
      let assetId;
      withTransaction(this.conn, () => {
        const result = this.conn.prepare(`
          INSERT INTO accessories (
            warehouse_id, name, category, condition,
            purchase_price, sale_price, sell_price, quantity, min_stock,
            notes, status
          ) VALUES (?, ?, ?, 'جديد', ?, 0, 0, ?, 0, ?, 'أصل ثابت')
        `).run(warehouseId, name, category, value, quantity, notes);
        assetId = Number(result.lastInsertRowid);

        if (quantity > 0) {
          this.conn.prepare(`
            INSERT INTO accessory_movements (
              accessory_id, type, quantity, quantity_before, quantity_after,
              unit_price, total_price, reference_type, notes, user_id
            ) VALUES (?, 'adjustment', ?, 0, ?, ?, ?, 'asset_acquisition', ?, ?)
          `).run(
            assetId, quantity, quantity, value, value * quantity,
            acquisition === 'purchase' ? 'اقتناء أصل (شراء من الخزنة)' : 'اقتناء أصل (مساهمة رأس مال)',
            (actor && actor.userId) || null
          );
        }

        if (acquisition === 'purchase') {
          this.conn.prepare(`
            INSERT INTO safe_transactions(
              type, sub_type, amount, category, description,
              payment_method, wallet_type, wallet_id,
              reference_type, reference_id, affects_capital, affects_profit, created_by
            ) VALUES ('withdrawal', 'asset_purchase', ?, 'شراء أصل ثابت', ?, ?, ?, ?, 'asset_purchase', ?, 0, 0, ?)
          `).run(
            totalCost, `شراء أصل ثابت: ${name}`, finalWalletType, finalWalletType, finalWalletId, assetId, username
          );
        }
      });

      this._audit('FIXED_ASSET_CREATED', {
        id: assetId, name, value, quantity, acquisition,
        wallet_type: finalWalletType, total_cost: totalCost,
      }, actor && actor.userId);

      return { success: true, id: assetId, message: `تم إضافة الأصل "${name}" بنجاح` };
    } catch (error) {
      if (error instanceof BackendError) throw error;
      throw this._fail(error.message, 500);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /marketing-audience — db.js:29050
  // ══════════════════════════════════════════════════════════════════
  marketingAudience(url) {
    try {
      const s = this._settingsMap();
      const profile = country.get(s);
      const waNormalizePhone = (raw) => {
        const r = country.normalizePhone(raw, profile);
        return { ok: r.ok, e164: r.e164 };
      };

      const audMap = new Map();
      let skippedInvalid = 0;
      const touch = (rawPhone, name, src, opts) => {
        const o = opts || {};
        const norm = waNormalizePhone(rawPhone);
        if (!norm.ok) { skippedInvalid++; return; }
        let e = audMap.get(norm.e164);
        if (!e) {
          e = { phone_e164: norm.e164, name: '', registered: false, sources: new Set(), last_sale_at: null, last_repair_at: null };
          audMap.set(norm.e164, e);
        }
        const nm = (name || '').trim();
        if (o.registered && nm) e.name = nm;
        else if (nm && !e.name) e.name = nm;
        if (o.registered) e.registered = true;
        e.sources.add(src);
        if (o.saleAt && (!e.last_sale_at || o.saleAt > e.last_sale_at)) e.last_sale_at = o.saleAt;
        if (o.repairAt && (!e.last_repair_at || o.repairAt > e.last_repair_at)) e.last_repair_at = o.repairAt;
      };

      this.conn.prepare(`SELECT name, phone FROM clients
                  WHERE COALESCE(is_active,1)=1 AND phone IS NOT NULL AND TRIM(phone)<>''`).all()
        .forEach((r) => touch(r.phone, r.name, 'client', { registered: true }));
      this.conn.prepare(`SELECT customer_phone p, MAX(customer_name) n, MAX(created_at) t FROM sales
                  WHERE customer_phone IS NOT NULL AND TRIM(customer_phone)<>'' GROUP BY customer_phone`).all()
        .forEach((r) => touch(r.p, r.n, 'sale', { saleAt: r.t }));
      this.conn.prepare(`SELECT customer_phone p, MAX(customer_name) n, MAX(created_at) t FROM repair_tickets
                  WHERE ${this._scope('', url)} AND customer_phone IS NOT NULL AND TRIM(customer_phone)<>'' GROUP BY customer_phone`).all()
        .forEach((r) => touch(r.p, r.n, 'repair', { repairAt: r.t }));
      this.conn.prepare(`SELECT client_phone p, MAX(client_name) n, MAX(created_at) t FROM accessory_movements
                  WHERE type='sale' AND client_phone IS NOT NULL AND TRIM(client_phone)<>'' GROUP BY client_phone`).all()
        .forEach((r) => touch(r.p, r.n, 'accessory', { saleAt: r.t }));
      this.conn.prepare(`SELECT client_phone p, MAX(client_name) n, MAX(created_at) t FROM repair_parts_pos_sales
                  WHERE client_phone IS NOT NULL AND TRIM(client_phone)<>'' GROUP BY client_phone`).all()
        .forEach((r) => touch(r.p, r.n, 'part', { saleAt: r.t }));

      const customers = Array.from(audMap.values()).map((e) => ({
        phone_e164: e.phone_e164, name: e.name, registered: e.registered,
        sources: Array.from(e.sources), last_sale_at: e.last_sale_at, last_repair_at: e.last_repair_at,
      }));
      const lastOf = (c) => ((c.last_sale_at || '') > (c.last_repair_at || '') ? (c.last_sale_at || '') : (c.last_repair_at || ''));
      customers.sort((a, b) => lastOf(b).localeCompare(lastOf(a)));

      return { ok: true, customers, total: customers.length, skippedInvalid };
    } catch (error) {
      throw this._fail('فشل تجميع قاعدة العملاء: ' + error.message, 500);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /buy-device-from-customer — db.js:33109
  // ══════════════════════════════════════════════════════════════════
  buyDeviceFromCustomer(p, actor) {
    try {
      const src = p || {};
      const customerName = (src.customer_name || '').trim();
      const customerPhone = (src.customer_phone || '').trim();
      const type = normalizeBrand(src.type || '');
      const model = (src.model || '').trim();
      const imei = (src.imei || '').trim();
      const imei2 = (src.imei2 || '').trim();
      const storage = (src.storage || '').trim();
      const ram = (src.ram || '').trim();
      const color = (src.color || '').trim();
      const condition = src.condition || 'used';
      const battery = src.battery || '';
      const box = src.box || 'without_box';
      const purchaseCost = num(src.purchase_cost, 0);
      const expectedPrice = num(src.expected_price, 0)
        || autoSellPrice(this.conn, 'devices', purchaseCost, 0)
        || Math.round(purchaseCost * 1.2);
      const ntraTax = num(src.ntra_tax, 0);
      const paymentMethod = src.payment_method || 'cash';
      const notes = (src.notes || '').trim();
      const clientId = src.client_id ? Number(src.client_id) : null;
      const saveAsClient = src.save_as_client === true;

      if (!customerName) throw this._fail('اسم الزبون مطلوب', 400);
      if (!type) throw this._fail('نوع الجهاز مطلوب', 400);
      if (!model) throw this._fail('موديل الجهاز مطلوب', 400);
      if (purchaseCost <= 0) throw this._fail('سعر الشراء غير صحيح', 400);

      let purchaseAttach = null;
      try { purchaseAttach = purchaseAttachments.sanitizeAttachments(src.attachments); }
      catch (e) { throw this._fail(e.message, 400); }

      const dupSql = `SELECT id, model, status FROM devices
        WHERE (imei1 = ? OR imei2 = ?) AND status NOT IN ('sold','archived','scrapped','returned')`;
      if (imei) {
        const existingIMEI = this.conn.prepare(dupSql).get(imei, imei);
        if (existingIMEI) throw this._fail(`IMEI موجود مسبقاً: ${imei} (${existingIMEI.model})`, 409);
      }
      if (imei2) {
        const existingIMEI2 = this.conn.prepare(dupSql).get(imei2, imei2);
        if (existingIMEI2) throw this._fail(`IMEI2 موجود مسبقاً: ${imei2} (${existingIMEI2.model})`, 409);
      }

      const result = withTransaction(this.conn, () => {
        let finalClientId = clientId;
        if (!clientId && saveAsClient && customerName) {
          const existingClient = this.conn.prepare(
            `SELECT id FROM clients WHERE ${this._own('')} AND phone = ? OR (name = ? AND phone IS NULL)`
          ).get(customerPhone || null, customerName);
          if (existingClient) {
            finalClientId = existingClient.id;
          } else {
            const newClient = this.conn.prepare(
              'INSERT INTO clients(name, phone, notes) VALUES (?, ?, ?)'
            ).run(customerName, customerPhone || null, 'تم الإضافة من عملية شراء جهاز');
            finalClientId = Number(newClient.lastInsertRowid);
          }
        }

        const lastDev = this.conn.prepare(`
          SELECT MAX(CAST(short_code AS INTEGER)) as max_code
          FROM devices
          WHERE short_code IS NOT NULL AND short_code != '' AND short_code NOT LIKE 'DV%'
            AND CAST(short_code AS INTEGER) >= 1 AND CAST(short_code AS INTEGER) < 500000
        `).get();
        let nextNum = ((lastDev && lastDev.max_code) || 0) + 1;
        if (nextNum < 1) nextNum = 1;
        if (nextNum >= 500000) nextNum = 499999;
        const short_code = String(nextNum).padStart(6, '0');

        const mf = machineFields(src);
        const deviceResult = this.conn.prepare(`
          INSERT INTO devices(
            type, model, storage, ram, color, imei1, imei2,
            purchase_cost, expected_price, wholesale_price, ntra_tax, status, condition, source, notes, battery_health, battery_cycles, has_box, warehouse_id, short_code,
            machine_category, thread_count, power_type, needle_type, motor_condition
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, 'customer_purchase', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          type, model, storage, ram, color, imei, imei2,
          purchaseCost, expectedPrice, num(src.wholesale_price, 0), ntraTax, condition,
          notes ? `شراء من: ${customerName}. ${notes}` : `شراء من: ${customerName}`,
          battery ? Number(battery) : null,
          normalizeBatteryCycles(src.battery_cycles, type, condition),
          box === 'with_box' ? 1 : 0,
          mainWarehouseId(this.conn, 'devices', this._branch()),
          short_code,
          mf.machine_category, mf.thread_count, mf.power_type, mf.needle_type, mf.motor_condition
        );
        const deviceId = Number(deviceResult.lastInsertRowid);

        let walletType = src.wallet_type || 'cash';
        const walletId = src.wallet_id ? parseInt(src.wallet_id, 10) : null;
        let validPaymentMethod = 'cash';
        if (paymentMethod === 'transfer' || paymentMethod === 'mobile_wallet' || paymentMethod === 'card') {
          if (!walletType || walletType === 'cash') walletType = 'mobile_wallet';
          validPaymentMethod = 'transfer';
        } else if (paymentMethod === 'bank') {
          if (!walletType || walletType === 'cash') walletType = 'bank';
          validPaymentMethod = 'transfer';
        }

        const purchaseRes = this.conn.prepare(`
          INSERT INTO purchases(
            device_id, source_type, party_name, party_phone, client_id,
            total_cost, paid_now, payment_method, notes,
            device_type, device_model, device_color, device_storage,
            device_condition, imei1, expected_price, purchase_type
          )
          VALUES (?, 'customer', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'customer')
        `).run(
          deviceId, customerName, customerPhone, finalClientId || null,
          purchaseCost, purchaseCost, validPaymentMethod, notes,
          type, model, color, storage, condition, imei, expectedPrice
        );

        this.conn.prepare(`
          INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
          VALUES ('out', ?, 'pos_purchase', ?, ?, ?, ?, ?)
        `).run(
          purchaseCost, `شراء ${type} ${model} من ${customerName}`, walletType, walletId,
          (actor && actor.userId) || null, (actor && actor.username) || null
        );

        const purchaseId = Number(purchaseRes.lastInsertRowid);
        const attachmentId = purchaseAttach
          ? purchaseAttachments.attachToNewPurchases(this.conn, [purchaseId], purchaseAttach, actor && actor.userId)
          : null;

        return { deviceId, clientId: finalClientId, short_code, purchaseId, attachmentId };
      });

      this._audit('CUSTOMER_DEVICE_PURCHASE', {
        deviceId: result.deviceId,
        clientId: result.clientId,
        customerName,
        customerPhone,
        type,
        model,
        purchaseCost,
        paymentMethod,
        short_code: result.short_code,
        attachments: purchaseAttach ? purchaseAttach.count : 0,
      }, actor && actor.userId);

      return {
        success: true,
        deviceId: result.deviceId,
        clientId: result.clientId,
        short_code: result.short_code,
        purchase_id: result.purchaseId,
        attachment_id: result.attachmentId,
        clientCreated: saveAsClient && result.clientId && !clientId,
        message: `تم شراء ${type} ${model} من ${customerName} بنجاح`,
      };
    } catch (error) {
      if (error instanceof BackendError) throw error;
      throw this._fail('فشل عملية الشراء: ' + error.message, 500);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /trade-in-device — db.js:33313
  // ══════════════════════════════════════════════════════════════════
  tradeInDevice(p, actor) {
    try {
      const src = p || {};
      const customerName = (src.customer_name || '').trim();
      const customerPhone = (src.customer_phone || '').trim();
      const type = normalizeBrand(src.type || '');
      const model = (src.model || '').trim();
      const imei = (src.imei || '').trim();
      const storage = (src.storage || '').trim();
      const ram = (src.ram || '').trim();
      const battery = (src.battery || '').trim();
      const color = (src.color || '').trim();
      const condition = src.condition || 'used';
      const tradeinValue = num(src.tradein_value, 0);
      const expectedPrice = num(src.expected_price, 0)
        || autoSellPrice(this.conn, 'devices', tradeinValue, 0)
        || Math.round(tradeinValue * 1.2);
      const notes = (src.notes || '').trim();
      const relatedSaleId = src.related_sale_id || null;

      if (!customerName) throw this._fail('اسم الزبون مطلوب', 400);
      if (!type) throw this._fail('نوع الجهاز مطلوب', 400);
      if (!model) throw this._fail('موديل الجهاز مطلوب', 400);
      if (tradeinValue <= 0) throw this._fail('قيمة الاستبدال غير صحيحة', 400);

      let purchaseAttach = null;
      try { purchaseAttach = purchaseAttachments.sanitizeAttachments(src.attachments); }
      catch (e) { throw this._fail(e.message, 400); }

      const result = withTransaction(this.conn, () => {
        const lastDev = this.conn.prepare(`
          SELECT MAX(CAST(short_code AS INTEGER)) as max_code
          FROM devices
          WHERE short_code IS NOT NULL AND short_code != '' AND short_code NOT LIKE 'DV%'
            AND CAST(short_code AS INTEGER) >= 1 AND CAST(short_code AS INTEGER) < 500000
        `).get();
        let nextNum = ((lastDev && lastDev.max_code) || 0) + 1;
        if (nextNum < 1) nextNum = 1;
        if (nextNum >= 500000) nextNum = 499999;
        const short_code = String(nextNum).padStart(6, '0');

        const deviceResult = this.conn.prepare(`
          INSERT INTO devices(
            type, model, storage, ram, battery_health, battery_cycles, color, imei1,
            purchase_cost, expected_price, wholesale_price, status, condition, source, notes, warehouse_id, short_code
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, 'trade_in', ?, ?, ?)
        `).run(
          type, model, storage, ram, battery || null,
          normalizeBatteryCycles(src.battery_cycles, type, condition),
          color, imei,
          tradeinValue, expectedPrice, num(src.wholesale_price, 0), condition,
          notes ? `استبدال من: ${customerName}. ${notes}` : `استبدال من: ${customerName}`,
          mainWarehouseId(this.conn, 'devices', this._branch()),
          short_code
        );
        const deviceId = Number(deviceResult.lastInsertRowid);

        const purchaseRes = this.conn.prepare(`
          INSERT INTO purchases(
            device_id, source_type, party_name, party_phone,
            total_cost, paid_now, payment_method, notes,
            device_type, device_model, device_color, device_storage,
            device_condition, imei1, expected_price, purchase_type
          )
          VALUES (?, 'customer', ?, ?, ?, 0, 'cash', ?, ?, ?, ?, ?, ?, ?, ?, 'trade_in')
        `).run(
          deviceId, customerName, customerPhone,
          tradeinValue,
          relatedSaleId ? `استبدال - فاتورة بيع #${relatedSaleId}. ${notes}` : `استبدال. ${notes}`,
          type, model, color, storage, condition, imei, expectedPrice
        );

        const purchaseId = Number(purchaseRes.lastInsertRowid);
        const attachmentId = purchaseAttach
          ? purchaseAttachments.attachToNewPurchases(this.conn, [purchaseId], purchaseAttach, actor && actor.userId)
          : null;

        return { deviceId, short_code, purchaseId, attachmentId };
      });

      this._audit('TRADE_IN_DEVICE', {
        deviceId: result.deviceId,
        customerName,
        customerPhone,
        type,
        model,
        tradeinValue,
        relatedSaleId,
        short_code: result.short_code,
        attachments: purchaseAttach ? purchaseAttach.count : 0,
      }, actor && actor.userId);

      return {
        success: true,
        deviceId: result.deviceId,
        short_code: result.short_code,
        purchase_id: result.purchaseId,
        attachment_id: result.attachmentId,
        message: `تم إضافة جهاز الاستبدال ${type} ${model} بقيمة ${tradeinValue} ج.م`,
      };
    } catch (error) {
      if (error instanceof BackendError) throw error;
      throw this._fail('فشل عملية الاستبدال: ' + error.message, 500);
    }
  }
}

module.exports = { MiscOpsBackend, DATA_LABELS, DEFAULT_WALLET_NAMES };
