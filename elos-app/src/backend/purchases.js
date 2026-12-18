'use strict';

/**
 * 📦 المشتريات — سجل المشتريات الموحّد وتفاصيله (Phase 5).
 *
 * المرجع: `D:\elos-full\db.js` — 6496 (purchases-feed) · 6650 (purchases-feed-details).
 *
 * السجل الموحّد اتحاد ثلاثي (`UNION ALL`) على نفس الأعمدة:
 *   device      ← `purchases` (مع `purchase_returns` لوسم المرتجع)
 *   accessory   ← `accessory_movements WHERE type='purchase'` (المدفوع موزّع
 *                 على سطور الفاتورة بنسبة قيمة السطر من `purchase_invoices`)
 *   repair_part ← `repair_parts_movements WHERE type='in'` (المدفوع مجموع
 *                 `safe_transactions` بمرجع `repair_parts_movement`)
 * ثم فلترة وترقيم وتجميع (`stats=true`) على نفس الاتحاد.
 */

const { BackendError, CODES } = require('./errors');
const { moneyDp, roundMoney, isValidMoney } = require('./money');
const { withTransaction } = require('./tx');
const { currentBranchId } = require('./settings');
const { posInt, reqStr, num } = require('./text');
const { dateRangeSargable } = require('./date-range');
const { normalizeBrand } = require('./brands');
const { autoSellPrice } = require('./auto-price');
const { ownWarehouseId } = require('./own-warehouse');
const { ensureWalletId } = require('./wallet-guard');
const { drawerBalance } = require('./wallets');
const { normalizeBatteryCycles, parseBatteryCycles } = require('./battery-cycles');
const { machineFields } = require('./device-fields');
const { safeNegativeBlocked } = require('./safe-balance');
const { SafeReportBackend } = require('./safe-report');
const { deviceHeldResponse } = require('./held-guard');
const { deleteWithTombstones } = require('./cloud-tombstones');
const purchaseAttachments = require('./purchase-attachments');
const purchaseDedupe = require('./purchase-dedupe');
const purchaseEdit = require('./purchase-edit');
const purchaseOrders = require('./purchase-orders');
const { PurchaseInvoicesBackend } = require('./purchase-invoices');

const { PoError } = purchaseOrders;

/** `stats.isoDate(v, fallback)` — db/stats.js:177: تاريخ صالح YYYY-MM-DD أو البديل. */
function isoDate(v, fallback) {
  return (v && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) ? String(v) : fallback;
}

class PurchasesBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة المشتريات');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _dp() { return moneyDp(this.conn); }

  _r(v) { return roundMoney(Number(v) || 0, this._dp()); }

  _branch() { return currentBranchId(this.conn); }

  /** Effective branch: bound user's branch overrides the device branch. */
  _viewBranch() {
    if (this.views && typeof this.views.currentBranch === 'function') {
      return Number(this.views.currentBranch()) || this._branch();
    }
    return this._branch();
  }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  /** `branchScope(alias, url)` — نطاق العرض (db.js:348). */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    return this._own(alias);
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /purchases-feed — db.js:6506
  //   ?from&to&type&supplier&search&page&pageSize&stats=true
  // ══════════════════════════════════════════════════════════════════
  feed(url) {
    const q = Object.fromEntries((url && url.searchParams ? url.searchParams : new URLSearchParams()).entries());
    const from = isoDate(q.from, '1970-01-01');
    const to = isoDate(q.to, '2999-12-31');

    const unionSql = `
      SELECT 'device' AS kind, p.id AS id, p.created_at AS created_at,
             TRIM(COALESCE(p.device_model, d.model, '') || ' ' || COALESCE(p.device_type, d.type, '')) AS product_name,
             TRIM(COALESCE(p.device_storage, d.storage, '') || ' ' || COALESCE(p.device_color, d.color, '')) AS product_details,
             COALESCE(s.name, p.party_name, '') AS supplier_name,
             COALESCE(p.total_cost, 0) AS unit_price,
             1 AS quantity,
             COALESCE(p.total_cost, 0) AS total,
             COALESCE(p.paid_now, 0) AS paid,
             COALESCE(p.payment_method, '') AS payment_method,
             CASE WHEN pr.id IS NOT NULL OR d.status = 'returned' THEN 'returned' ELSE 'completed' END AS status,
             COALESCE(p.purchase_type, 'quick') AS ref_kind
        FROM purchases p
        LEFT JOIN suppliers s ON s.id = p.supplier_id
        LEFT JOIN devices d ON d.id = p.device_id
        LEFT JOIN purchase_returns pr ON pr.purchase_id = p.id
       WHERE ${this._scope('p', url)} AND ${dateRangeSargable('p.created_at', '@from', '@to')}

      UNION ALL

      SELECT 'accessory', am.id, am.created_at,
             COALESCE(a.name, 'إكسسوار'),
             COALESCE(a.category, ''),
             COALESCE(sup.name, ''),
             COALESCE(am.unit_price, 0),
             ABS(COALESCE(am.quantity, 0)),
             COALESCE(am.total_price, am.unit_price * ABS(COALESCE(am.quantity, 0)), 0),
             CASE WHEN am.reference_type = 'invoice' AND am.reference_id IS NOT NULL THEN
                    COALESCE((SELECT pi.paid_amount * (COALESCE(am.total_price, 0) / NULLIF(pi.total_amount, 0))
                                FROM purchase_invoices pi WHERE pi.id = am.reference_id), 0)
                  ELSE COALESCE(am.paid_amount, 0) END,
             COALESCE(am.payment_method, ''),
             COALESCE(am.status, 'completed'),
             COALESCE(am.reference_type, 'quick')
        FROM accessory_movements am
        LEFT JOIN accessories a ON a.id = am.accessory_id
        LEFT JOIN suppliers sup ON sup.id = am.supplier_id
       WHERE ${this._scope('am', url)} AND am.type = 'purchase' AND ${dateRangeSargable('am.created_at', '@from', '@to')}

      UNION ALL

      SELECT 'repair_part', m.id, m.created_at,
             COALESCE(rp.name, 'قطعة غيار'),
             COALESCE(rp.category, ''),
             COALESCE(sup2.name, ''),
             COALESCE(m.unit_cost, 0),
             ABS(COALESCE(m.qty, 0)),
             ABS(COALESCE(m.qty, 0) * COALESCE(m.unit_cost, 0)),
             COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                        WHERE st.deleted_at IS NULL AND st.type = 'purchase'
                          AND st.reference_type = 'repair_parts_movement'
                          AND st.reference_id = m.id), 0),
             '',
             COALESCE(m.status, 'completed'),
             COALESCE(m.reference_type, 'quick')
        FROM repair_parts_movements m
        LEFT JOIN repair_parts rp ON rp.id = m.part_id
        LEFT JOIN suppliers sup2 ON sup2.id = m.supplier_id
       WHERE ${this._scope('m', url)} AND m.type = 'in' AND COALESCE(m.qty, 0) > 0 AND date(m.created_at) BETWEEN @from AND @to
    `;

    const args = { from, to };
    let where = ' WHERE 1=1';
    if (q.type) { where += ' AND f.kind = @kind'; args.kind = q.type; }
    if (q.supplier) { where += ' AND f.supplier_name = @supplier'; args.supplier = q.supplier; }
    if (q.status) { where += ' AND f.status = @status'; args.status = q.status; }
    if (q.search) {
      where += ' AND (f.product_name LIKE @search OR f.product_details LIKE @search OR f.supplier_name LIKE @search)';
      args.search = '%' + String(q.search).trim() + '%';
    }
    const base = `FROM (${unionSql}) f${where}`;

    if (q.stats === 'true') {
      const row = this.conn.prepare(`
        SELECT COUNT(*) AS count,
               COALESCE(SUM(CASE WHEN f.status = 'returned' THEN 0 ELSE f.total END), 0) AS total,
               COALESCE(SUM(CASE WHEN f.status = 'returned' THEN 0 ELSE f.paid END), 0) AS paid,
               COALESCE(SUM(CASE WHEN f.status = 'returned' THEN 0 ELSE f.quantity END), 0) AS qty,
               COUNT(CASE WHEN f.status = 'returned' THEN 1 END) AS returned_count
        ${base}
      `).get(args);
      const byKind = this.conn.prepare(`
        SELECT f.kind, COUNT(*) AS count,
               COALESCE(SUM(CASE WHEN f.status = 'returned' THEN 0 ELSE f.total END), 0) AS total
        ${base} GROUP BY f.kind
      `).all(args);
      const bySupplier = this.conn.prepare(`
        SELECT COALESCE(NULLIF(f.supplier_name, ''), 'بدون مورد') AS name, COUNT(*) AS count,
               COALESCE(SUM(CASE WHEN f.status = 'returned' THEN 0 ELSE f.total END), 0) AS total
        ${base} GROUP BY COALESCE(NULLIF(f.supplier_name, ''), 'بدون مورد') ORDER BY total DESC
      `).all(args);
      return {
        from, to,
        count: row.count || 0,
        qty: this._r(row.qty),
        total: this._r(row.total),
        paid: this._r(row.paid),
        remaining: this._r((row.total || 0) - (row.paid || 0)),
        returned_count: row.returned_count || 0,
        by_kind: byKind.map((r) => ({ kind: r.kind, count: r.count, total: this._r(r.total) })),
        by_supplier: bySupplier.map((r) => ({ name: r.name, count: r.count, total: this._r(r.total) })),
      };
    }

    const total = this.conn.prepare(`SELECT COUNT(*) AS c ${base}`).get(args).c || 0;
    const pageSize = Math.min(Math.max(parseInt(q.pageSize || '50', 10) || 50, 1), 500);
    const page = Math.max(parseInt(q.page || '1', 10) || 1, 1);
    args.limit = pageSize;
    args.offset = (page - 1) * pageSize;

    const rows = this.conn.prepare(`
      SELECT f.*, (f.total - f.paid) AS remaining
      ${base}
      ORDER BY f.created_at DESC, f.id DESC
      LIMIT @limit OFFSET @offset
    `).all(args);

    return { data: rows, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /purchases-feed-details — db.js:6653
  //   ?kind=device|accessory|repair_part&id=
  // ══════════════════════════════════════════════════════════════════
  feedDetails(url) {
    const sp = (url && url.searchParams) || new URLSearchParams();
    const kind = sp.get('kind');
    const id = posInt(sp.get('id'), 'رقم العملية مطلوب', 'id');

    if (kind === 'device') {
      const row = this.conn.prepare(`
        SELECT p.*, s.name AS supplier_name, s.phone AS supplier_phone,
               d.type AS dev_type, d.model AS dev_model, d.storage AS dev_storage,
               d.color AS dev_color, d.imei1 AS dev_imei1, d.imei2 AS dev_imei2,
               d.status AS device_status, w.name AS warehouse_name,
               CASE WHEN pr.id IS NOT NULL OR d.status = 'returned' THEN 'returned' ELSE 'completed' END AS status
          FROM purchases p
          LEFT JOIN suppliers s ON s.id = p.supplier_id
          LEFT JOIN devices d ON d.id = p.device_id
          LEFT JOIN warehouses w ON w.id = d.warehouse_id
          LEFT JOIN purchase_returns pr ON pr.purchase_id = p.id
         WHERE p.id = ?`).get(id);
      if (!row) throw new BackendError(CODES.NOT_FOUND, 'التوريدة غير موجودة');
      return { kind, row };
    }

    if (kind === 'accessory') {
      const row = this.conn.prepare(`
        SELECT am.*, a.name AS item_name, a.category, a.barcode, a.brand,
               s.name AS supplier_name, s.phone AS supplier_phone
          FROM accessory_movements am
          LEFT JOIN accessories a ON a.id = am.accessory_id
          LEFT JOIN suppliers s ON s.id = am.supplier_id
         WHERE am.id = ?`).get(id);
      if (!row) throw new BackendError(CODES.NOT_FOUND, 'الحركة غير موجودة');
      return { kind, row };
    }

    if (kind === 'repair_part') {
      const row = this.conn.prepare(`
        SELECT m.*, rp.name AS item_name, rp.category, rp.sku,
               s.name AS supplier_name, s.phone AS supplier_phone,
               COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                          WHERE st.deleted_at IS NULL AND st.type = 'purchase'
                            AND st.reference_type = 'repair_parts_movement'
                            AND st.reference_id = m.id), 0) AS paid_amount
          FROM repair_parts_movements m
          LEFT JOIN repair_parts rp ON rp.id = m.part_id
          LEFT JOIN suppliers s ON s.id = m.supplier_id
         WHERE m.id = ?`).get(id);
      if (!row) throw new BackendError(CODES.NOT_FOUND, 'الحركة غير موجودة');
      return { kind, row };
    }

    throw new BackendError(CODES.INVALID_INPUT, 'نوع غير معروف');
  }

  // ══════════════════════════════════════════════════════════════════
  // أدوات داخلية
  // ══════════════════════════════════════════════════════════════════
  _safeReport() {
    if (!this._sr) this._sr = new SafeReportBackend({ db: this.app, views: this.views });
    return this._sr;
  }

  _audit(action, details, userId) {
    try {
      const id = Number(userId);
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), Number.isInteger(id) && id > 0 ? id : null);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /purchase-add — db.js:11192 · تسجيل توريد جهاز
  // ══════════════════════════════════════════════════════════════════
  add(p = {}, actor = {}) {
    const conn = this.conn;
    const dp = this._dp();
    const deviceId = posInt(p.device_id, 'رقم الجهاز مطلوب', 'device_id');
    const sourceType = p.source_type || 'vendor';
    const partyName = String(p.party_name || '').trim();
    const partyPhone = String(p.party_phone || '').trim();
    const supplierId = p.supplier_id ? Number(p.supplier_id) : null;
    const totalCost = num(p.total_cost, 0);
    const paidNow = num(p.paid_now, 0);
    let paymentMethod = String(p.payment_method || 'cash').toLowerCase();
    if (!['cash', 'card', 'transfer'].includes(paymentMethod)) paymentMethod = 'cash';
    const notes = String(p.notes || '').trim();
    // 🛡️ Audit-A: تكلفة/مدفوع سالب أو غير رقمي أو مدفوع أكبر من التكلفة
    // كان يحرّك رصيد المورد بالسالب ويخلق دينًا وهميًا.
    if (!isValidMoney(p.total_cost) || !(totalCost > 0)) {
      throw new BackendError(CODES.INVALID_INPUT, 'تكلفة التوريد يجب أن تكون أكبر من صفر');
    }
    if (p.paid_now !== undefined && p.paid_now !== null && p.paid_now !== '' && !isValidMoney(p.paid_now)) {
      throw new BackendError(CODES.INVALID_INPUT, 'المدفوع عند التوريد غير صالح');
    }
    if (paidNow > totalCost + 0.005) {
      throw new BackendError(CODES.INVALID_INPUT, 'المدفوع أكبر من تكلفة التوريد');
    }
    for (const f of ['ntra_tax', 'expected_price']) {
      if (p[f] !== undefined && p[f] !== null && p[f] !== '' && !isValidMoney(p[f])) {
        throw new BackendError(CODES.INVALID_INPUT, 'مبلغ التوريد غير صالح');
      }
    }

    const deviceType = normalizeBrand(String(p.device_type || ''));
    const deviceModel = String(p.device_model || '').trim();
    const deviceColor = String(p.device_color || '').trim();
    const deviceStorage = String(p.device_storage || '').trim();
    const deviceCondition = String(p.device_condition || '').trim();
    const imei1 = String(p.imei1 || '').trim();
    const imei2 = String(p.imei2 || '').trim();
    const batteryHealth = String(p.battery_health == null ? '' : p.battery_health);
    let batteryCycles = null;
    if (p.battery_cycles !== undefined) {
      batteryCycles = normalizeBatteryCycles(p.battery_cycles, deviceType, deviceCondition);
    } else if (deviceId) {
      const bc = conn.prepare('SELECT battery_cycles FROM devices WHERE id = ?').get(deviceId);
      batteryCycles = bc ? (bc.battery_cycles ?? null) : null;
    }
    const hasBox = String(p.has_box == null ? '' : p.has_box);
    const ntraTax = num(p.ntra_tax, 0);
    const expectedPrice = num(p.expected_price, 0);
    const purchaseType = p.purchase_type || 'quick';
    const warehouseId = (p.warehouse_id !== undefined && p.warehouse_id !== null && p.warehouse_id !== '')
      ? parseInt(p.warehouse_id, 10) : null;
    const walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;

    // باقي فلوس بلا مورد ولا اسم: الدين كان يضيع — نرفض قبل أي كتابة (الموبايل مستثنى).
    if (purchaseType !== 'mobile' && totalCost - paidNow > 0.005 && !supplierId && !partyName) {
      throw new BackendError(CODES.INVALID_INPUT, `فيه ${(totalCost - paidNow).toFixed(dp)} ج.م باقيين — اختار مورد أو اكتب اسمه عشان يتسجلوا عليه، أو ادفع المبلغ كله`);
    }

    // صور الشراء تُفحص قبل أي كتابة: صورة غلط = التوريد كله يترفض.
    let purchaseAttach = null;
    try { purchaseAttach = purchaseAttachments.sanitizeAttachments(p.attachments); }
    catch (e) { throw new BackendError(CODES.INVALID_INPUT, e.message); }

    const walletTypeMap = { cash: 'cash', card: 'mobile_wallet', transfer: 'bank' };
    if (paidNow > 0) {
      const gWalletType = p.wallet_type || walletTypeMap[paymentMethod] || 'cash';
      const gBal = this._safeReport().walletBalance({ walletId, walletType: gWalletType });
      if (safeNegativeBlocked(conn) && gBal < paidNow) {
        const walletNames = { cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };
        throw new BackendError(CODES.INVALID_INPUT,
          `رصيد ${walletNames[gWalletType] || 'المحفظة'} غير كافٍ (المتاح ${gBal.toFixed(dp)} ج.م، المطلوب ${paidNow.toFixed(dp)} ج.م). اشحن الخزنة الأول، أو سجّل المدفوع فعلياً والباقي آجل على المورّد.`);
      }
    }

    // Audit-456: مخزن مجهول/فرع آخر كان ينقل الجهاز له، وتوريد نفس
    // الجهاز الموجود بالمخزن مرتين كان يكرر الدين والسحب (double-submit)،
    // وIMEI جهاز آخر كان يُقيَّد على توريد جديد.
    if (warehouseId != null && !isNaN(warehouseId)) {
      const wh = conn.prepare('SELECT id, branch_id FROM warehouses WHERE id = ?').get(warehouseId);
      if (!wh) throw new BackendError(CODES.INVALID_INPUT, 'المخزن غير موجود');
      if (wh.branch_id != null && Number(wh.branch_id) !== Number(this._branch())
        && !(this.views && this.views.isHq && this.views.isHq())) {
        throw new BackendError(CODES.INVALID_INPUT, 'المخزن تابع لفرع آخر');
      }
      if (wh.branch_id != null && Number(wh.branch_id) !== Number(this._branch())) {
        const devRow = conn.prepare('SELECT branch_id FROM devices WHERE id = ?').get(deviceId);
        if (devRow && Number(devRow.branch_id) !== Number(wh.branch_id)) {
          throw new BackendError(CODES.INVALID_INPUT, 'المخزن تابع لفرع آخر غير فرع الجهاز');
        }
      }
    }
    {
      const devRow = conn.prepare('SELECT status FROM devices WHERE id = ?').get(deviceId);
      if (devRow && devRow.status === 'in_stock') {
        const prior = conn.prepare(
          `SELECT p.id FROM purchases p
            WHERE p.device_id = ?
              AND NOT EXISTS (SELECT 1 FROM purchase_returns pr WHERE pr.purchase_id = p.id)
            LIMIT 1`).get(deviceId);
        if (prior) {
          throw new BackendError(CODES.CONFLICT || CODES.INVALID_INPUT,
            'الجهاز ده متورّد بالفعل وموجود بالمخزن — التوريد المكرر مرفوض');
        }
      }
      if (imei1) {
        const dupImei = conn.prepare(
          'SELECT id FROM devices WHERE imei1 = ? AND id != ? LIMIT 1').get(imei1, deviceId);
        if (dupImei) {
          throw new BackendError(CODES.CONFLICT || CODES.INVALID_INPUT,
            'رقم IMEI ده مسجل على جهاز آخر بالفعل');
        }
      }
    }

    return withTransaction(conn, () => {
      purchaseDedupe.removeFreshPlaceholderForDevice(conn, deviceId);
      const machine = machineFields(p);
      const result = conn.prepare(`
        INSERT INTO purchases(
          device_id, source_type, party_name, party_phone,
          supplier_id, total_cost, paid_now, payment_method, notes,
          device_type, device_model, device_color, device_storage,
          device_condition, imei1, imei2, battery_health, battery_cycles, has_box,
          ntra_tax, expected_price, purchase_type,
          machine_category, thread_count, power_type, needle_type, motor_condition
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        deviceId, sourceType, partyName, partyPhone,
        supplierId, totalCost, paidNow, paymentMethod, notes,
        deviceType, deviceModel, deviceColor, deviceStorage,
        deviceCondition, imei1, imei2, batteryHealth, batteryCycles, hasBox,
        ntraTax, expectedPrice, purchaseType,
        machine.machine_category, machine.thread_count, machine.power_type, machine.needle_type, machine.motor_condition
      );
      const purchaseId = Number(result.lastInsertRowid);

      if (warehouseId != null && !isNaN(warehouseId)) {
        conn.prepare("UPDATE devices SET warehouse_id = ?, updated_at = datetime('now', 'localtime') WHERE id = ?").run(warehouseId, deviceId);
      }

      let balanceWarning = null;
      let supplierDebt = 0;
      if (paidNow > 0) {
        const walletType = p.wallet_type || walletTypeMap[paymentMethod] || 'cash';
        const currentWalletBalance = this._safeReport().walletBalance({ walletId, walletType });
        const walletNames = { cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };
        if (currentWalletBalance < paidNow) {
          balanceWarning = `تحذير: رصيد ${walletNames[walletType] || 'المحفظة'} غير كافٍ! الرصيد الحالي: ${currentWalletBalance.toFixed(dp)} ج.م، المطلوب: ${paidNow.toFixed(dp)} ج.م. الرصيد سيصبح بالسالب.`;
        }
        conn.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('purchase', ?, 'توريد أجهزة', ?, ?, ?, ?, 'purchase', ?, 'system')
        `).run(paidNow, `توريد ${deviceType} ${deviceModel} - ${partyName || 'مورد'}`, paymentMethod, walletType, walletId, purchaseId);
      }

      const remaining = roundMoney(totalCost - paidNow, this._dp());
      let ledgerSupplierId = supplierId || null;
      let ledgerBalanceBefore = 0;

      if (supplierId) {
        const row = conn.prepare('SELECT balance FROM suppliers WHERE id = ?').get(supplierId);
        ledgerBalanceBefore = Number(row && row.balance) || 0;
        if (remaining !== 0) {
          conn.prepare('UPDATE suppliers SET balance = ROUND(balance + ?, ?) WHERE id = ?').run(remaining, this._dp(), supplierId);
          if (remaining > 0) supplierDebt = remaining;
        }
      }

      if (!supplierId && remaining > 0 && partyName) {
        const existingSupplier = conn.prepare(
          `SELECT id, balance FROM suppliers WHERE ${this._own('')} AND LOWER(TRIM(name)) = LOWER(TRIM(?)) ORDER BY id LIMIT 1`
        ).get(partyName);
        let supplierIdToUse;
        if (existingSupplier) {
          supplierIdToUse = existingSupplier.id;
          ledgerBalanceBefore = Number(existingSupplier.balance) || 0;
          conn.prepare('UPDATE suppliers SET balance = ROUND(balance + ?, ?) WHERE id = ?').run(remaining, this._dp(), existingSupplier.id);
        } else {
          const newSupplier = conn.prepare(`
            INSERT INTO suppliers(name, phone, balance, notes)
            VALUES (?, ?, ?, ?)
          `).run(partyName, partyPhone || null, remaining, `تم إنشاؤه تلقائياً من توريد #${purchaseId}`);
          supplierIdToUse = Number(newSupplier.lastInsertRowid);
          ledgerBalanceBefore = 0;
        }
        conn.prepare('UPDATE purchases SET supplier_id = ? WHERE id = ?').run(supplierIdToUse, purchaseId);
        supplierDebt = remaining;
        ledgerSupplierId = supplierIdToUse;
      }

      // قيدا دفتر المورد: purchase بالتكلفة + payment بالمدفوع (المشتق = المخزّن بالبناء).
      if (ledgerSupplierId && (totalCost > 0 || paidNow > 0)) {
        const afterPurchase = ledgerBalanceBefore + totalCost;
        if (totalCost > 0) {
          conn.prepare(`
            INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
            VALUES (?, 'purchase', ?, ?, ?, 'purchase', ?, ?, 'system')
          `).run(
            ledgerSupplierId, totalCost, ledgerBalanceBefore, afterPurchase,
            purchaseId,
            `توريد جهاز - ${deviceType} ${deviceModel}`.trim()
          );
        }
        if (paidNow > 0) {
          conn.prepare(`
            INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, payment_method, reference_type, reference_id, notes, created_by)
            VALUES (?, 'payment', ?, ?, ?, ?, 'purchase', ?, ?, 'system')
          `).run(
            ledgerSupplierId, paidNow, afterPurchase, afterPurchase - paidNow,
            paymentMethod, purchaseId,
            `دفعة عند التوريد - ${deviceType} ${deviceModel}`.trim()
          );
        }
      }

      const attachmentId = purchaseAttach
        ? purchaseAttachments.attachToNewPurchases(conn, [purchaseId], purchaseAttach, actor.userId)
        : null;

      this._audit('PURCHASE_ADDED', {
        purchaseId,
        deviceId,
        sourceType,
        cost: totalCost,
        paid: paidNow,
        supplierDebt,
        attachments: purchaseAttach ? purchaseAttach.count : 0,
      }, actor.userId);

      return {
        success: true,
        id: purchaseId,
        supplierDebt,
        balanceWarning,
        attachment_id: attachmentId,
      };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /purchase-edit — db.js:11467 · تعديل توريد أجهزة في مكانه
  // ══════════════════════════════════════════════════════════════════
  edit(p = {}, actor = {}) {
    const conn = this.conn;
    const dp = this._dp();
    const fail = (msg, status = 400) => {
      const code = status === 404 ? CODES.NOT_FOUND : status === 409 ? CODES.CONFLICT : CODES.INVALID_INPUT;
      throw new BackendError(code, msg);
    };
    const r2 = (v) => roundMoney(Number(v) || 0, dp);
    const EPS = 0.005;
    const normStr = (v) => String(v == null ? '' : v).trim();
    const normBox = (v) => ((v === true || v === 1 || v === '1' || v === 'with_box') ? 1 : 0);
    const normBat = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? Math.min(100, n) : null; };
    const IDF = {
      type: (v) => normalizeBrand(normStr(v)), model: normStr, storage: normStr, ram: normStr, color: normStr,
      condition: normStr, imei1: normStr, imei2: normStr, battery_health: normBat, has_box: normBox,
      battery_cycles: parseBatteryCycles,
    };

    let result;
    try {
      result = withTransaction(conn, () => {
      const ids = [...new Set((Array.isArray(p.purchase_ids) ? p.purchase_ids : []).map((x) => parseInt(x, 10)).filter(Number.isFinite))];
      if (!ids.length) fail('مفيش توريدات للتعديل');
      const byId = new Map((Array.isArray(p.rows) ? p.rows : []).map((r) => [Number(r.purchase_id), r]));
      for (const k of byId.keys()) if (!ids.includes(k)) fail('فيه جهاز في الطلب مش من الفاتورة دي — لإضافة أجهزة جديدة اعمل توريد جديد.');
      if (!byId.size) fail('لازم يفضل جهاز واحد على الأقل في الفاتورة — لو عايز تلغيها كلها استخدم «حذف التوريد».');

      const supplierId = p.supplier_id ? Number(p.supplier_id) : null;
      let supplierName = null;
      if (supplierId) {
        const s = conn.prepare('SELECT id, name FROM suppliers WHERE id = ?').get(supplierId);
        if (!s) fail('المورد غير موجود', 404);
        supplierName = s.name;
      }
      const method = String(p.payment_method || 'cash').toLowerCase();
      const isCredit = method === 'credit' || method === 'deferred';
      const walletType = p.wallet_type || ({ cash: 'cash', mobile_wallet: 'mobile_wallet', bank: 'bank', card: 'mobile_wallet', transfer: 'bank' })[method] || 'cash';
      const walletId = !isCredit && p.wallet_id ? parseInt(p.wallet_id, 10) : null;
      const pmCol = ['cash', 'card', 'transfer'].includes(method) ? method : 'cash';

      const rows = [];
      for (const id of ids) {
        const pr = conn.prepare(`SELECT * FROM purchases WHERE id = ? AND branch_id = ${this._viewBranch()}`).get(id);
        if (!pr) fail(`التوريد #${id} مش موجود في الفرع ده`, 404);
        if (pr.source_type === 'customer' || ['customer', 'trade_in', 'mobile'].includes(pr.purchase_type)) {
          fail('شراء جهاز من زبون/استبدال اتدفع من الدرج — مابيتعدّلش من فاتورة المورد.');
        }
        const dev = pr.device_id ? conn.prepare('SELECT * FROM devices WHERE id = ?').get(pr.device_id) : null;
        const returned = !!conn.prepare('SELECT 1 FROM purchase_returns WHERE purchase_id = ?').get(id);
        const input = byId.get(id) || null;
        const name = `${pr.device_type || (dev && dev.type) || ''} ${pr.device_model || (dev && dev.model) || ''}`.trim()
          + (dev && dev.imei1 ? ` (${dev.imei1})` : '');
        let identityChanged = false;
        let costChanged = false;
        let newCost = r2(pr.total_cost);
        const newVals = {};
        if (input) {
          if (input.total_cost !== undefined) {
            newCost = r2(num(input.total_cost, 0));
            if (!(newCost > 0)) fail(`تكلفة ${name} لازم تكون أكبر من صفر`);
            costChanged = Math.abs(newCost - r2(pr.total_cost)) >= EPS;
          }
          if (dev) {
            for (const [f, norm] of Object.entries(IDF)) {
              if (input[f] === undefined) continue;
              newVals[f] = norm(input[f]);
              if (newVals[f] !== norm(dev[f])) identityChanged = true;
            }
            if (newVals.battery_cycles !== undefined || newVals.type !== undefined || newVals.condition !== undefined) {
              const bc = normalizeBatteryCycles(
                newVals.battery_cycles !== undefined ? newVals.battery_cycles : dev.battery_cycles,
                newVals.type !== undefined ? newVals.type : dev.type,
                newVals.condition !== undefined ? newVals.condition : dev.condition);
              if (newVals.battery_cycles !== undefined || bc !== (dev.battery_cycles ?? null)) newVals.battery_cycles = bc;
            }
          }
        }
        const block = purchaseEdit.deviceEditBlock({
          name, status: dev ? dev.status : 'in_stock', returned, removed: !input, identityChanged, costChanged,
        });
        if (block) fail(block, 409);
        if (dev && dev.status === 'sold' && costChanged) {
          const lockedMonth = conn.prepare(`
            SELECT d.month FROM sales s
            JOIN partner_profit_distributions d ON d.month = strftime('%Y-%m', s.created_at) AND COALESCE(d.status, 'pending') <> 'cancelled'
            WHERE s.device_id = ? AND s.cost_at_sale IS NOT NULL LIMIT 1
          `).get(dev.id);
          if (lockedMonth) fail(`${name}: اتباع في شهر ${lockedMonth.month} واتوزّعت أرباحه على الشركاء — مينفعش تغيّر تكلفته. صحّح الفرق بقيد على حساب المورد.`, 409);
        }
        const liveSafePaid = r2(purchaseEdit.safeNetByWallet(conn, 'purchase', id, dp).reduce((t, w) => t + w.net, 0));
        if (Math.abs(liveSafePaid - r2(pr.paid_now || 0)) >= EPS) {
          fail(`${name}: المدفوع المسجّل (${r2(pr.paid_now || 0)}) مش مطابق لحركات الخزنة (${liveSafePaid}) — غالبًا حركة اتمسحت من الخزنة. راجعها قبل التعديل.`, 409);
        }
        rows.push({ id, pr, dev, returned, input, name, newCost, costChanged, identityChanged, newVals });
      }

      const supplierChanged = rows.some((r) => (r.pr.supplier_id ? Number(r.pr.supplier_id) : null) !== supplierId);
      if (supplierChanged && rows.some((r) => r.returned)) {
        fail('الفاتورة فيها جهاز اترجع للمورد — مينفعش تغيّر المورد (المرتجع اتقيّد على المورد القديم).', 409);
      }

      const kept = rows.filter((r) => r.input);
      const removed = rows.filter((r) => !r.input);
      const total = r2(kept.reduce((s, r) => s + r.newCost, 0));
      const paidTotal = isCredit ? 0 : r2(num(p.paid_total, 0));
      if (paidTotal < 0) fail('المدفوع مينفعش يبقى سالب');
      if (paidTotal - total > EPS) fail(`المدفوع (${paidTotal}) أكبر من إجمالي الفاتورة (${total})`);
      if (total - paidTotal > EPS && !supplierId) {
        fail(`فيه ${(total - paidTotal).toFixed(dp)} ج.م باقيين — اختار المورد عشان يتسجلوا عليه، أو ادفع المبلغ كله.`);
      }
      const paidSplit = purchaseEdit.distributePaid(paidTotal, kept.map((r) => r.newCost), dp);

      // IMEI: مايتكررش مع جهاز تاني متاح ولا جوه الفاتورة.
      const seen = new Set();
      for (const r of kept) {
        if (!r.dev) continue;
        const im1 = r.newVals.imei1 !== undefined ? r.newVals.imei1 : normStr(r.dev.imei1);
        const im2 = r.newVals.imei2 !== undefined ? r.newVals.imei2 : normStr(r.dev.imei2);
        if (im1 && im2 && im1 === im2) fail(`${r.name}: IMEI 1 و IMEI 2 متطابقين`);
        for (const im of [im1, im2].filter(Boolean)) {
          if (seen.has(im)) fail(`IMEI ${im} متكرر في الفاتورة`);
          seen.add(im);
          if (!r.identityChanged) continue;
          const dup = conn.prepare("SELECT id, model FROM devices WHERE (imei1 = ? OR imei2 = ?) AND id <> ? AND status NOT IN ('sold','archived','scrapped','returned')").get(im, im, r.dev.id);
          if (dup) fail(`IMEI ${im} موجود بالفعل في المخزون (${dup.model})`, 409);
        }
      }

      // خطة الخزنة + حارس السالب قبل أي كتابة.
      const plans = kept.map((r, i) => ({
        r,
        paid: paidSplit[i],
        safe: purchaseEdit.planSafeEntries(purchaseEdit.safeNetByWallet(conn, 'purchase', r.id, dp),
          { wallet_type: walletType, wallet_id: walletId, paid: paidSplit[i] }, dp),
      }));
      const removedRefunds = removed.flatMap((r) => purchaseEdit.safeNetByWallet(conn, 'purchase', r.id, dp)
        .map((w) => ({ type: 'deposit', amount: w.net, wallet_type: w.wallet_type, wallet_id: w.wallet_id })));
      if (safeNegativeBlocked(conn)) {
        const out = purchaseEdit.safeOutflowByWallet(plans.flatMap((x) => x.safe).concat(removedRefunds), dp);
        for (const w of Object.values(out)) {
          if (!(w.out > EPS)) continue;
          const bal = this._safeReport().walletBalance({ walletId: w.wallet_id, walletType: w.wallet_type });
          if (bal < w.out) fail(`رصيد الخزنة مش مكفّي زيادة المدفوع: المتاح ${bal.toFixed(dp)} ج.م والمطلوب ${w.out.toFixed(dp)} ج.م. اشحن الخزنة أو خلّي الزيادة آجل على المورد.`);
        }
      }

      // 1) الأجهزة اللي اتشالت = حذف التوريد (in_stock مؤكد من الحارس).
      for (const r of removed) {
        if (!purchaseEdit.reverseRefLedger(conn, 'purchase', r.id, dp) && r.pr.supplier_id) {
          const remaining = roundMoney((r.pr.total_cost || 0) - (r.pr.paid_now || 0), dp);
          if (remaining !== 0) conn.prepare('UPDATE suppliers SET balance = ROUND(balance - ?, ?) WHERE id = ?').run(remaining, dp, r.pr.supplier_id);
        }
        deleteWithTombstones(conn, 'safe_transactions', "reference_type = 'purchase' AND reference_id = ?", r.id);
        deleteWithTombstones(conn, 'purchases', 'id = ?', r.id);
        if (r.dev) deleteWithTombstones(conn, 'devices', 'id = ?', r.dev.id);
      }

      // 2) الأجهزة اللي فضلت.
      const devCols = new Set(conn.prepare('PRAGMA table_info(devices)').all().map((c) => c.name));
      const partyName = supplierId ? supplierName : (normStr(p.party_name) || null);
      const partyPhone = normStr(p.party_phone) || null;
      let supplierEntryCount = 0;
      let safeEntryCount = 0;
      let soldCostFixes = 0;
      for (const { r, paid, safe } of plans) {
        const delta = r2(r.newCost - r2(r.pr.total_cost));
        if (r.dev) {
          const sets = [];
          const args = [];
          if (r.dev.status === 'in_stock' && !r.returned) {
            for (const [f, v] of Object.entries(r.newVals)) {
              if (f === 'imei1' || f === 'imei2') { sets.push(`${f} = ?`); args.push(v || null); } else { sets.push(`${f} = ?`); args.push(v); }
            }
            if (r.input.expected_price !== undefined) { sets.push('expected_price = ?'); args.push(num(r.input.expected_price, 0)); }
            if (r.input.ntra_tax !== undefined) { sets.push('ntra_tax = ?'); args.push(num(r.input.ntra_tax, 0)); }
          }
          if (Math.abs(delta) >= EPS) { sets.push('purchase_cost = ROUND(COALESCE(purchase_cost, 0) + ?, ?)'); args.push(delta, dp); }
          if (supplierChanged && devCols.has('supplier_id') && supplierId) { sets.push('supplier_id = ?'); args.push(supplierId); }
          if (sets.length) {
            if (devCols.has('updated_at')) sets.push("updated_at = datetime('now', 'localtime')");
            conn.prepare(`UPDATE devices SET ${sets.join(', ')} WHERE id = ?`).run(...args, r.dev.id);
          }
          if (r.dev.status === 'sold' && Math.abs(delta) >= EPS) {
            soldCostFixes += conn.prepare('UPDATE sales SET cost_at_sale = ROUND(cost_at_sale + ?, ?) WHERE device_id = ? AND cost_at_sale IS NOT NULL').run(delta, dp, r.dev.id).changes;
          }
        }

        const snap = r.dev && r.dev.status === 'in_stock' ? r.newVals : {};
        const label = `توريد جهاز ${r.name}`;
        conn.prepare(`
          UPDATE purchases SET total_cost = ?, paid_now = ?, supplier_id = ?, party_name = ?, party_phone = COALESCE(?, party_phone),
            payment_method = ?,
            device_type = COALESCE(?, device_type), device_model = COALESCE(?, device_model),
            device_storage = COALESCE(?, device_storage), device_color = COALESCE(?, device_color),
            device_condition = COALESCE(?, device_condition), imei1 = COALESCE(?, imei1), imei2 = COALESCE(?, imei2),
            expected_price = COALESCE(?, expected_price), ntra_tax = COALESCE(?, ntra_tax),
            battery_cycles = CASE WHEN ? THEN ? ELSE battery_cycles END
          WHERE id = ?
        `).run(r.newCost, paid, supplierId, partyName, partyPhone, pmCol,
          snap.type ?? null, snap.model ?? null, snap.storage ?? null, snap.color ?? null, snap.condition ?? null,
          snap.imei1 ?? null, snap.imei2 ?? null,
          r.dev && r.dev.status === 'in_stock' && r.input.expected_price !== undefined ? num(r.input.expected_price, 0) : null,
          r.dev && r.dev.status === 'in_stock' && r.input.ntra_tax !== undefined ? num(r.input.ntra_tax, 0) : null,
          snap.battery_cycles !== undefined ? 1 : 0, snap.battery_cycles ?? null,
          r.id);

        const sEntries = purchaseEdit.planSupplierEntries(
          { supplierId: r.pr.supplier_id, total: r.pr.total_cost, paid: r.pr.paid_now },
          { supplierId, total: r.newCost, paid }, label, dp);
        purchaseEdit.applySupplierEntries(conn, sEntries, { refType: 'purchase', refId: r.id, paymentMethod: pmCol, user: actor.username || 'system', dp });
        purchaseEdit.applySafeEntries(conn, safe, { refType: 'purchase', refId: r.id, category: 'توريد أجهزة', description: `${label} - ${partyName || 'مورد'}` });
        supplierEntryCount += sEntries.length;
        safeEntryCount += safe.length;
      }

      return {
        kept: kept.length, removed: removed.length, total, paid: paidTotal,
        supplierEntries: supplierEntryCount, safeEntries: safeEntryCount, soldCostFixes,
        old: rows.map((r) => ({ id: r.id, total: r.pr.total_cost, paid: r.pr.paid_now, supplier_id: r.pr.supplier_id })),
      };
    });
    } catch (error) {
      // Original wraps non-domain errors: 'فشل تعديل التوريد: ...' 500 (db.js:11732).
      if (error instanceof BackendError) throw error;
      throw new Error('فشل تعديل التوريد: ' + (error && error.message));
    }

    this._audit('DEVICE_PURCHASE_EDITED', { purchase_ids: p.purchase_ids, supplier_id: p.supplier_id || null, ...result }, actor.userId);
    const { old, ...out } = result;
    return { success: true, ...out };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /purchase-return — db.js:11873 · مرتجع مشتريات الأجهزة
  // ══════════════════════════════════════════════════════════════════
  returnPurchase(p = {}, actor = {}) {
    const conn = this.conn;
    const dp = this._dp();
    const purchaseId = posInt(p.purchase_id, 'رقم التوريد مطلوب', 'purchase_id');
    const returnReason = String(p.reason || '').trim();
    const refundAmount = num(p.refund_amount, 0);
    if (p.refund_amount !== undefined && p.refund_amount !== null && p.refund_amount !== ''
        && !isValidMoney(p.refund_amount)) {
      throw new BackendError(CODES.INVALID_INPUT, 'مبلغ استرداد التوريد غير صالح');
    }
    const settlementOption = p.settlement_option || null;

    const purchase = conn.prepare('SELECT * FROM purchases WHERE id = ?').get(purchaseId);
    if (!purchase) throw new BackendError(CODES.NOT_FOUND, 'التوريد غير موجود');
    // Batch19 cluster C (PARTIAL-security): الأصل يرجّع توريد أي فرع من
    // أي جهاز/حساب (db.js:11917 بلا نطاق) — مرتجع مربوط بفرع لتوريد
    // فرع آخر كان يحرّك مال المورد/الخزنة عبر الفروع. عندنا: المربوط
    // وجهاز الفرع = فرعهما فقط و404 كالمجهول قبل أي كتابة؛ إدارة جهاز
    // HQ ترجّع أي فرع كما الأصل (إشراف).
    const actorBranch = Number(actor && actor.branchId) || 0;
    if ((actorBranch > 0 && Number(purchase.branch_id) !== actorBranch)
        || (this.views && typeof this.views.canAccessBranch === 'function'
          && !this.views.canAccessBranch(purchase.branch_id))) {
      throw new BackendError(CODES.NOT_FOUND, 'التوريد غير موجود');
    }

    if (purchase.device_id) {
      const device = conn.prepare('SELECT * FROM devices WHERE id = ?').get(purchase.device_id);
      if (device && device.status === 'sold') {
        throw new BackendError(CODES.INVALID_INPUT, 'لا يمكن إرجاع جهاز تم بيعه بالفعل');
      }
      if (device && device.status === 'reserved') {
        const hd = deviceHeldResponse(conn, device);
        if (hd) throw new BackendError(CODES.CONFLICT, hd.body.error, hd.body);
      }
    }

    const existingReturn = conn.prepare(`SELECT id FROM purchase_returns WHERE ${this._own('')} AND purchase_id = ?`).get(purchaseId);
    if (existingReturn) throw new BackendError(CODES.INVALID_INPUT, 'تم إرجاع هذا التوريد مسبقاً');

    const walletNames = { cash: 'كاش سائل', mobile_wallet: 'محفظة إلكترونية', bank: 'بنك' };
    let settlementRefund = 0;

    withTransaction(conn, () => {
      conn.prepare(`
        INSERT INTO purchase_returns(purchase_id, item_type, return_reason, refund_amount, status, created_at)
        VALUES (?, 'device', ?, ?, 'completed', datetime('now', 'localtime'))
      `).run(purchaseId, returnReason, refundAmount);

      if (purchase.device_id) {
        conn.prepare(`
          UPDATE devices SET status = 'returned', notes = COALESCE(notes, '') || ' | مرتجع للمورد: ' || ?
          WHERE id = ?
        `).run(returnReason || 'مرتجع', purchase.device_id);
      }

      if (purchase.supplier_id) {
        const supplier = conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(purchase.supplier_id);
        const balanceBefore = parseFloat(supplier && supplier.balance) || 0;
        const totalCost = parseFloat(purchase.total_cost) || refundAmount;

        if (totalCost > balanceBefore && balanceBefore >= 0) {
          settlementRefund = totalCost - balanceBefore;
          if (settlementOption === 'keep_credit' || !settlementOption) {
            const balanceAfter = balanceBefore - totalCost;
            conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(balanceAfter, purchase.supplier_id);
            conn.prepare(`
              INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
              VALUES (?, 'adjustment', ?, ?, ?, 'purchase_return', ?, ?, 'system')
            `).run(
              purchase.supplier_id, -totalCost, balanceBefore, balanceAfter, purchaseId,
              `مرتجع توريد #${purchaseId} - ${returnReason || 'بدون سبب'} (رصيد دائن: ${Math.abs(balanceAfter).toFixed(dp)} ج.م)`
            );
          } else {
            conn.prepare('UPDATE suppliers SET balance = 0 WHERE id = ?').run(purchase.supplier_id);
            conn.prepare(`
              INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
              VALUES (?, 'adjustment', ?, ?, 0, 'purchase_return', ?, ?, 'system')
            `).run(
              purchase.supplier_id, -totalCost, balanceBefore, purchaseId,
              `مرتجع توريد #${purchaseId} - ${returnReason || 'بدون سبب'} | تسوية دين ${balanceBefore.toFixed(dp)} ج.م`
            );
            const refundWalletType = { refund_cash: 'cash', refund_wallet: 'mobile_wallet', refund_bank: 'bank' }[settlementOption] || 'cash';
            const safePaymentMethod = refundWalletType === 'cash' ? 'cash' : 'transfer';
            conn.prepare(`
              INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, reference_type, reference_id, created_by)
              VALUES ('deposit', ?, 'استرداد مرتجع مورد', ?, ?, ?, 'purchase_return_settlement', ?, 'system')
            `).run(
              settlementRefund,
              `استرداد فرق مرتجع #${purchaseId} - ${walletNames[refundWalletType]}`,
              safePaymentMethod, refundWalletType, purchaseId
            );
            conn.prepare(`
              INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
              VALUES (?, 'receipt', ?, ?, 0, 'settlement_refund', ?, ?, 'system')
            `).run(
              purchase.supplier_id, settlementRefund, -settlementRefund, purchaseId,
              `استرداد فرق مرتجع: ${settlementRefund.toFixed(dp)} ج.م - ${walletNames[refundWalletType]}`
            );
          }
        } else {
          const balanceAfter = balanceBefore - totalCost;
          conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(balanceAfter, purchase.supplier_id);
          conn.prepare(`
            INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
            VALUES (?, 'adjustment', ?, ?, ?, 'purchase_return', ?, ?, 'system')
          `).run(
            purchase.supplier_id, -totalCost, balanceBefore, balanceAfter, purchaseId,
            `مرتجع توريد #${purchaseId} - ${returnReason || 'بدون سبب'}`
          );
        }
      } else if ((parseFloat(purchase.paid_now) || 0) > 0) {
        settlementRefund = parseFloat(purchase.paid_now) || refundAmount;
        const refundWalletType = { refund_cash: 'cash', refund_wallet: 'mobile_wallet', refund_bank: 'bank' }[settlementOption] || 'cash';
        const safePaymentMethod = refundWalletType === 'cash' ? 'cash' : 'transfer';
        conn.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'استرداد مرتجع شراء من زبون', ?, ?, ?, 'purchase_return_settlement', ?, 'system')
        `).run(
          settlementRefund,
          `استرداد مرتجع توريد #${purchaseId} - ${purchase.party_name || 'زبون'} - ${walletNames[refundWalletType]}`,
          safePaymentMethod, refundWalletType, purchaseId
        );
      }

      conn.prepare("UPDATE purchases SET notes = COALESCE(notes, '') || ' | [مرتجع]' WHERE id = ?").run(purchaseId);
    });

    this._audit('PURCHASE_RETURNED', {
      purchaseId,
      deviceId: purchase.device_id,
      supplierId: purchase.supplier_id,
      refundAmount,
      settlementOption,
      settlementRefund,
      reason: returnReason,
    }, actor.userId);

    return { success: true, message: 'تم إرجاع التوريد بنجاح', settlementRefund, settlementOption };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /purchase-attachments — db.js:11148
  // ══════════════════════════════════════════════════════════════════
  attachmentsGet(url) {
    const conn = this.conn;
    const q = Object.fromEntries((url && url.searchParams ? url.searchParams : new URLSearchParams()).entries());
    let purchaseId = null;
    // Security (PARTIAL): original returns any branch's seller-ID photos by
    // purchase/device id (db.js:11179, unscoped). Bound/non-HQ-device users
    // only see their branch; HQ-device admin keeps review access.
    const canSee = (branchId) => !(this.views && typeof this.views.canAccessBranch === 'function')
      || this.views.canAccessBranch(branchId);
    if (q.purchase_id) {
      purchaseId = posInt(q.purchase_id, 'رقم عملية الشراء غير صحيح', 'purchase_id');
      const row = conn.prepare('SELECT branch_id FROM purchases WHERE id = ?').get(purchaseId);
      if (!row || !canSee(row.branch_id)) {
        throw new BackendError(CODES.NOT_FOUND, 'عملية الشراء غير موجودة');
      }
    } else if (q.device_id) {
      const deviceId = posInt(q.device_id, 'رقم الجهاز غير صحيح', 'device_id');
      const last = conn.prepare('SELECT id, branch_id FROM purchases WHERE device_id = ? ORDER BY id DESC LIMIT 1').get(deviceId);
      if (!last || !canSee(last.branch_id)) return { purchase_id: null, attachment_id: null, purchase_ids: [], count: 0, attachments: [] };
      purchaseId = last.id;
    } else {
      throw new BackendError(CODES.INVALID_INPUT, 'purchase_id أو device_id مطلوب');
    }
    return Object.assign({ purchase_id: purchaseId }, purchaseAttachments.getForPurchase(conn, purchaseId));
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /purchase-attachments — db.js:11165
  // ══════════════════════════════════════════════════════════════════
  attachmentsSave(p = {}, actor = {}) {
    const conn = this.conn;
    const rawIds = p.purchase_ids != null ? p.purchase_ids : p.purchase_id;
    if (rawIds == null || (Array.isArray(rawIds) && !rawIds.length)) {
      throw new BackendError(CODES.INVALID_INPUT, 'رقم عملية الشراء مطلوب');
    }
    try {
      const sanitized = purchaseAttachments.sanitizeAttachments(p.attachments);
      const ids = [...new Set((Array.isArray(rawIds) ? rawIds : [rawIds]).map(Number))];
      if (ids.some((n) => !Number.isInteger(n) || n <= 0)) {
        throw new BackendError(CODES.INVALID_INPUT, 'أرقام عمليات الشراء غير صحيحة');
      }
      const ph = ids.map(() => '?').join(',');
      const found = conn.prepare(`SELECT id, branch_id FROM purchases WHERE id IN (${ph})`).all(...ids);
      if (found.length !== ids.length) throw new BackendError(CODES.NOT_FOUND, 'عملية شراء غير موجودة');
      const me = Number(this._viewBranch());
      if (found.some((r) => r.branch_id != null && Number(r.branch_id) !== me)) {
        throw new BackendError(CODES.FORBIDDEN, 'عملية الشراء دي تبع فرع تاني — الصور بتتضاف من جهاز الفرع نفسه');
      }
      const linkedGroups = conn.prepare(`SELECT COUNT(DISTINCT attachment_id) AS n FROM device_purchase_attachment_links WHERE purchase_id IN (${ph})`).get(...ids).n;
      if (linkedGroups > 1) {
        throw new BackendError(CODES.INVALID_INPUT, 'الصفوف دي من أكتر من عملية شراء ليها صور — عدّل صور كل عملية لوحدها');
      }
      const out = withTransaction(conn, () => purchaseAttachments.replaceForPurchases(conn, ids, sanitized, actor.userId));
      this._audit('PURCHASE_ATTACHMENTS_UPDATED', { purchase_ids: out.purchase_ids, count: out.count }, actor.userId);
      return { ok: true, attachment_id: out.attachment_id, purchase_ids: out.purchase_ids, count: out.count };
    } catch (error) {
      if (error instanceof BackendError) throw error;
      throw new BackendError(CODES.INVALID_INPUT, (error && error.message) || 'فشل حفظ الصور');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /invoice-number/:type — db.js:23576
  // ══════════════════════════════════════════════════════════════════
  invoiceNumber(type) {
    const conn = this.conn;
    const branchId = this._viewBranch();
    return withTransaction(conn, () => {
      const counter = conn.prepare('SELECT * FROM invoice_counters WHERE branch_id = ? AND type = ?').get(branchId, type);
      if (!counter) {
        throw new BackendError(CODES.NOT_FOUND, `نوع الفاتورة غير موجود لهذا الفرع: ${type}`);
      }
      const newNumber = counter.last_number + 1;
      conn.prepare("UPDATE invoice_counters SET last_number = ?, updated_at = datetime('now', 'localtime') WHERE branch_id = ? AND type = ?")
        .run(newNumber, branchId, type);
      const formattedNumber = String(newNumber).padStart(counter.padding, '0');
      return { success: true, invoiceNumber: `${counter.prefix}${formattedNumber}`, type, number: newNumber };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // طلبات التوريد — db.js:29494-29560 · db/purchase-orders.js
  // ══════════════════════════════════════════════════════════════════
  ordersList(url, canCost) {
    const conn = this.conn;
    const sp = (url && url.searchParams) || new URLSearchParams();
    const me = this._viewBranch();
    const id = sp.get('id');
    if (id) {
      const o = purchaseOrders.getOrder(conn, id, me);
      if (!o) throw new BackendError(CODES.NOT_FOUND, 'الطلب غير موجود');
      return canCost ? o : { order: purchaseOrders.stripCosts(o.order), items: purchaseOrders.stripCosts(o.items) };
    }
    const r = purchaseOrders.listOrders(conn, {
      branchId: me, status: sp.get('status'), page: sp.get('page'), pageSize: sp.get('pageSize'),
    });
    if (!canCost) r.data = purchaseOrders.stripCosts(r.data);
    return r;
  }

  ordersSave(p = {}, actor = {}, canCost = true) {
    const saved = purchaseOrders.saveOrders(this.conn, p.orders, {
      branchId: this._viewBranch(), username: actor.username, userId: actor.userId,
    });
    this._audit('PURCHASE_ORDER_SAVE', { orders: saved.map((o) => o.order_number) }, actor.userId);
    return { ok: true, orders: canCost ? saved : purchaseOrders.stripCosts(saved) };
  }

  ordersMarkSent(p = {}, actor = {}, canCost = true) {
    const order = purchaseOrders.markSent(this.conn, posInt(p.id, 'رقم الطلب غير صحيح', 'id'), p.channel, this._viewBranch());
    this._audit('PURCHASE_ORDER_SENT', { id: order.id, order_number: order.order_number, channel: order.last_send_channel }, actor.userId);
    return { ok: true, order: canCost ? order : purchaseOrders.stripCosts(order) };
  }

  ordersDelete(p = {}, actor = {}) {
    const r = purchaseOrders.deleteOrder(this.conn, posInt(p.id, 'رقم الطلب غير صحيح', 'id'), this._viewBranch());
    this._audit('PURCHASE_ORDER_DELETE', { id: Number(p.id), ...r }, actor.userId);
    return Object.assign({ ok: true }, r);
  }

  // ══════════════════════════════════════════════════════════════════
  // فواتير توريد الإكسسوارات/القطع — purchase-invoices.js
  // POST/PUT/DELETE /purchase-invoices[/:id] (db.js:31338/31357/31466)
  // ══════════════════════════════════════════════════════════════════
  _invoices() {
    if (!this._inv) this._inv = new PurchaseInvoicesBackend({ db: this.app });
    return this._inv;
  }

  createInvoice(p = {}, actor = {}) { return this._invoices().create(p, actor); }

  editInvoice(id, p = {}, actor = {}) { return this._invoices().edit(id, p, actor); }

  deleteInvoice(id, actor = {}) { return this._invoices().remove(id, actor); }

  cancelInvoice(id, actor = {}) { return this._invoices().cancel(id, actor); }

  // ══════════════════════════════════════════════════════════════════
  // POST /pos-purchase — db.js:5275 · شراء جهاز من نقطة البيع
  // جهاز + توريد مدفوع بالكامل + خصم من درج الكاش، وسحب الفرق من
  // الخزنة لدرج الكاش إن قصّر الدرج. فروق مقصودة: مال سالب/ضخم
  // مرفوض، ومورد فرع آخر لا يُربط بالتوريد (عزل فروع).
  // ══════════════════════════════════════════════════════════════════
  posPurchase(p = {}, actor = {}) {
    const conn = this.conn;
    const dp = this._dp();
    const src = p || {};
    if (!src.model || !String(src.model).trim()) {
      throw new BackendError(CODES.INVALID_INPUT, 'model_required');
    }
    for (const f of ['purchase_cost', 'expected_price', 'wholesale_price', 'ntra_tax']) {
      if (src[f] !== undefined && src[f] !== null && src[f] !== '' && !isValidMoney(src[f])) {
        throw new BackendError(CODES.INVALID_INPUT, 'مبلغ الشراء غير صالح');
      }
    }
    const purchaseCost = num(src.purchase_cost, 0);
    const paymentMethod = src.payment_method || 'cash';
    const sourceType = src.source_type || 'vendor';
    const branch = Number(currentBranchId(conn)) || 1;
    const supplierId = src.supplier_id ? Number(src.supplier_id) : null;
    if (supplierId !== null) {
      const sup = Number.isInteger(supplierId) && supplierId > 0
        ? conn.prepare('SELECT id FROM suppliers WHERE id = ? AND branch_id = ?').get(supplierId, branch)
        : null;
      if (!sup) throw new BackendError(CODES.NOT_FOUND, 'المورد غير موجود');
    }

    let result;
    try {
      result = withTransaction(conn, () => {
        const lastCode = conn.prepare(`
          SELECT MAX(CAST(short_code AS INTEGER)) as lastCode
          FROM devices
          WHERE short_code IS NOT NULL AND short_code != ''
            AND CAST(short_code AS INTEGER) >= 1000
            AND CAST(short_code AS INTEGER) < 5000
        `).get();
        let nextShortCode = ((lastCode && lastCode.lastCode) || 999) + 1;
        if (nextShortCode < 1000) nextShortCode = 1000;
        if (nextShortCode >= 5000) nextShortCode = 4999;
        const shortCode = String(nextShortCode).padStart(4, '0');
        const type = normalizeBrand(src.type) || 'Android';
        const condition = src.condition || 'used';
        const mf = machineFields(src);

        const deviceInfo = conn.prepare(`
          INSERT INTO devices(type,model,storage,ram,color,condition,imei1,imei2,purchase_cost,expected_price,wholesale_price,ntra_tax,source,notes,battery_health,battery_cycles,has_box,warehouse_id,short_code,machine_category,thread_count,power_type,needle_type,motor_condition)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          type,
          reqStr(src.model, 'model_required'),
          src.storage || '',
          src.ram || '',
          src.color || '',
          condition,
          src.imei1 || null,
          src.imei2 || null,
          purchaseCost,
          autoSellPrice(conn, 'devices', purchaseCost, num(src.expected_price, 0)),
          num(src.wholesale_price, 0),
          num(src.ntra_tax, 0),
          src.source || null,
          src.notes ? `[POS] ${src.notes}` : '[POS] شراء من نقطة البيع',
          src.battery_health != null ? num(src.battery_health, null) : null,
          normalizeBatteryCycles(src.battery_cycles, type, condition),
          src.has_box ? 1 : 0,
          ownWarehouseId(conn, src.warehouse_id, 'devices'),
          shortCode,
          mf.machine_category, mf.thread_count, mf.power_type, mf.needle_type, mf.motor_condition
        );
        const deviceId = Number(deviceInfo.lastInsertRowid);

        conn.prepare(`
          INSERT INTO purchases(device_id, source_type, party_name, party_phone, supplier_id, total_cost, paid_now, payment_method, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          deviceId, sourceType, src.source || null, src.party_phone || null,
          supplierId, purchaseCost, purchaseCost, paymentMethod,
          `[POS] شراء من نقطة البيع - ${src.type || ''} ${src.model}`
        );

        let cashDrawerBalance = 0;
        let withdrawFromSafe = 0;
        if (purchaseCost > 0) {
          cashDrawerBalance = drawerBalance(conn, 'cash', null, branch, dp);
          const userId = (actor && actor.userId) || null;
          const username = (actor && actor.username) || 'unknown';
          if (cashDrawerBalance < purchaseCost) {
            withdrawFromSafe = this._r(purchaseCost - cashDrawerBalance);
            conn.prepare(`
              INSERT INTO safe_transactions(type, amount, category, description, payment_method, reference_type, reference_id, created_by)
              VALUES ('withdrawal', ?, 'سحب لدرج الكاش', ?, 'cash', 'pos_purchase', ?, 'pos')
            `).run(withdrawFromSafe, `[POS] سحب لشراء جهاز: ${src.type || ''} ${src.model}`, deviceId);
            conn.prepare(`
              INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
              VALUES ('in', ?, 'safe_withdraw', ?, 'cash', ?, ?, ?)
            `).run(withdrawFromSafe, '[POS] سحب من الخزنة لشراء جهاز',
              ensureWalletId(conn, 'cash', null), userId, username);
          }
          conn.prepare(`
            INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
            VALUES ('out', ?, 'pos_purchase', ?, 'cash', ?, ?, ?)
          `).run(purchaseCost, `[POS] شراء جهاز: ${src.type || ''} ${src.model}`,
            ensureWalletId(conn, 'cash', null), userId, username);
        }
        return { deviceId, cashDrawerBalance, withdrawFromSafe };
      });
    } catch (error) {
      if (error instanceof BackendError) throw error;
      throw new Error('فشل تسجيل الشراء: ' + (error && error.message));
    }

    this._audit('POS_DEVICE_PURCHASE', {
      device_id: result.deviceId, model: src.model,
      cost: purchaseCost, withdraw_from_safe: result.withdrawFromSafe,
    }, actor && actor.userId);
    return {
      success: true,
      id: result.deviceId,
      message: `تم شراء ${src.type || ''} ${src.model} بنجاح`,
      cost: purchaseCost,
      withdrawFromSafe: result.withdrawFromSafe,
      safeWithdrawInfo: result.withdrawFromSafe > 0
        ? `تم سحب ${result.withdrawFromSafe.toFixed(dp)} ج.م من الخزنة (رصيد الدرج كان غير كافٍ)`
        : null,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /bulk-purchase-reverse — db.js:11835 · عكس فاتورة جملة كاملة
  // ذرّيًا (مدير فقط): أي جهاز غير in_stock أو عليه مرتجع يرفض الكل.
  // فروق مقصودة: تكرار المعرّف يُعكس مرة واحدة، وتوريد فرع آخر
  // يُقرأ «غير موجود» (عزل فروع) — والرسائل والحالة 400 كما الأصل.
  // ══════════════════════════════════════════════════════════════════
  bulkReverse(p = {}, actor = {}) {
    if (!actor || actor.role !== 'admin') {
      throw new BackendError(CODES.FORBIDDEN, 'هذه العملية مخصصة للمديرين فقط');
    }
    const conn = this.conn;
    const dp = this._dp();
    const branch = Number(currentBranchId(conn)) || 1;
    const ids = [...new Set((Array.isArray(p && p.purchase_ids) ? p.purchase_ids : [])
      .map((x) => parseInt(x, 10)).filter(Number.isFinite))];
    if (!ids.length) {
      throw new BackendError(CODES.INVALID_INPUT, 'لا توجد توريدات للعكس');
    }
    const boundOther = Number(actor.branchId) > 0 && Number(actor.branchId) !== branch;
    try {
      withTransaction(conn, () => {
        const purchases = [];
        for (const id of ids) {
          const purchase = boundOther ? null : conn.prepare(
            'SELECT * FROM purchases WHERE id = ? AND branch_id = ?'
          ).get(id, branch);
          if (!purchase) throw new Error(`التوريد #${id} غير موجود`);
          if (purchase.device_id) {
            const device = conn.prepare('SELECT id, status, branch_id FROM devices WHERE id = ?')
              .get(purchase.device_id);
            if (!device || Number(device.branch_id) !== branch) {
              throw new Error(`جهاز التوريد #${id} غير موجود`);
            }
            if (device.status !== 'in_stock') {
              throw new Error('لا يمكن تعديل الفاتورة: تحتوي على جهاز مباع أو محجوز أو مرتجع');
            }
          }
          const ret = conn.prepare(
            'SELECT id FROM purchase_returns WHERE purchase_id = ? AND branch_id = ?'
          ).get(id, branch);
          if (ret) throw new Error('لا يمكن تعديل الفاتورة: تحتوي على جهاز مرتجع');
          purchases.push(purchase);
        }
        for (const purchase of purchases) {
          const id = purchase.id;
          deleteWithTombstones(conn, 'safe_transactions',
            "reference_type = 'purchase' AND reference_id = ?", id);
          if (!purchaseEdit.reverseRefLedger(conn, 'purchase', id, dp) && purchase.supplier_id) {
            const remaining = this._r((Number(purchase.total_cost) || 0)
              - (Number(purchase.paid_now) || 0));
            if (remaining !== 0) {
              conn.prepare('UPDATE suppliers SET balance = ROUND(balance - ?, ?) WHERE id = ? AND branch_id = ?')
                .run(remaining, dp, purchase.supplier_id, branch);
            }
            deleteWithTombstones(conn, 'supplier_transactions',
              "reference_type = 'purchase' AND reference_id = ?", id);
          }
          deleteWithTombstones(conn, 'purchases', 'id = ?', id);
          if (purchase.device_id) {
            deleteWithTombstones(conn, 'devices', 'id = ?', purchase.device_id);
          }
        }
      });
    } catch (error) {
      if (error instanceof BackendError) throw error;
      throw new BackendError(CODES.INVALID_INPUT, (error && error.message) || 'فشل عكس الفاتورة');
    }
    this._audit('BULK_PURCHASE_REVERSED', { purchase_ids: ids }, actor.userId);
    return { success: true, reversed: ids.length };
  }

  // ══════════════════════════════════════════════════════════════════
  // DELETE /purchases/:id — db.js:11738 · حذف توريد جهاز مع العكس
  // مدير فقط. فروق مقصودة عن الأصل: توريد فرع آخر 404، وعليه مرتجع
  // مرفوض، وجهاز خرج من المخزون (مباع/محجوز/مرتجع/تالف/مؤرشف) يمنع
  // الحذف — الأصل كان يعكس المال ويبقي الجهاز المباع فيفسد الحساب.
  // ══════════════════════════════════════════════════════════════════
  deletePurchase(rawId, actor = {}) {
    if (!actor || actor.role !== 'admin') {
      throw new BackendError(CODES.FORBIDDEN, 'هذه العملية مخصصة للمديرين فقط');
    }
    const conn = this.conn;
    const dp = this._dp();
    const id = posInt(rawId, 'رقم التوريد غير صحيح', 'id');
    const branch = Number(currentBranchId(conn)) || 1;
    if (Number(actor.branchId) > 0 && Number(actor.branchId) !== branch) {
      throw new BackendError(CODES.NOT_FOUND, 'التوريد غير موجود');
    }
    const purchase = conn.prepare(
      'SELECT * FROM purchases WHERE id = ? AND branch_id = ?'
    ).get(id, branch);
    if (!purchase) throw new BackendError(CODES.NOT_FOUND, 'التوريد غير موجود');

    const ret = conn.prepare(
      'SELECT id FROM purchase_returns WHERE purchase_id = ? AND branch_id = ?'
    ).get(id, branch);
    if (ret) {
      throw new BackendError(CODES.CONFLICT,
        'التوريد ده عليه مرتجع — مينفعش يتحذف، عدّل من المرتجع');
    }

    let device = null;
    if (purchase.device_id) {
      device = conn.prepare('SELECT * FROM devices WHERE id = ?').get(purchase.device_id) || null;
      if (device && Number(device.branch_id) !== branch) {
        throw new BackendError(CODES.CONFLICT, 'الجهاز المرتبط بالتوريد في فرع تاني — مينفعش يتحذف من هنا');
      }
      if (device && device.status !== 'in_stock') {
        const held = deviceHeldResponse(conn, device);
        if (held) throw new BackendError(CODES.CONFLICT, held.body.error, held.body);
        throw new BackendError(CODES.CONFLICT,
          `الجهاز المرتبط بالتوريد حالته «${device.status}» — حذف التوريد وعكس ماله وهو خارج المخزون يفسد الحساب. رجّعه للمخزون الأول لو ده مقصود.`);
      }
    }

    let deviceDeleted = false;
    withTransaction(conn, () => {
      deleteWithTombstones(conn, 'safe_transactions',
        "reference_type = 'purchase' AND reference_id = ?", id);
      const reversed = purchaseEdit.reverseRefLedger(conn, 'purchase', id, dp);
      if (!reversed && purchase.supplier_id) {
        // توريد قديم بلا قيود دفتر: الدين المضاف = الباقي غير المدفوع.
        const remaining = this._r((Number(purchase.total_cost) || 0) - (Number(purchase.paid_now) || 0));
        if (remaining > 0) {
          conn.prepare('UPDATE suppliers SET balance = ROUND(balance - ?, ?) WHERE id = ? AND branch_id = ?')
            .run(remaining, dp, purchase.supplier_id, branch);
        }
        deleteWithTombstones(conn, 'supplier_transactions',
          "reference_type = 'purchase' AND reference_id = ?", id);
      }
      deleteWithTombstones(conn, 'purchases', 'id = ?', id);
      if (device) {
        deleteWithTombstones(conn, 'devices', 'id = ?', device.id);
        deviceDeleted = true;
      }
    });

    this._audit('PURCHASE_DELETED_WITH_REVERSAL', {
      purchase_id: id, device_id: purchase.device_id || null,
      device_deleted: deviceDeleted, total: purchase.total_cost,
      supplier_id: purchase.supplier_id || null,
    }, actor.userId);

    return {
      success: true,
      message: 'تم حذف التوريد وعكس جميع العمليات المحاسبية',
      reversed: { device_deleted: deviceDeleted, total: purchase.total_cost },
    };
  }
}

module.exports = { PurchasesBackend, isoDate };
