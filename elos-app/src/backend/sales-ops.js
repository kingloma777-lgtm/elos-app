'use strict';

/**
 * 🧾 عمليات المبيعات — منقول من `D:\elos-full\db.js`:
 *   · `GET  check-wallet-balance`   db.js:5112
 *   · `GET  cash-in-shop`           db.js:19492 → `db/stats.js:508` (في `db-views`)
 *   · `GET  return-lookup/:code`    db.js:8143
 *   · `GET  invoice-by-code/:code`  db.js:8192
 *   · `POST invoice-seller`         db.js:7603
 *   · `POST delete-sale`            db.js:9921
 *
 * ═══ ما تحرسه هذه الشريحة ═══
 *   • `check-wallet-balance`: رصيد محفظة **بفرع الجهاز** (لا نطاق الرؤية)،
 *     مع فلتر `user_id` الاختياري — نفس `wallet-guard.getWalletBalance`.
 *   • `return-lookup/:code`: بحث فقط (بلا أي كتابة) عن آخر بيعة مفتوحة
 *     للصنف بأي كود عليه: جهاز (imei1/imei2/short_code/barcode) أو إكسسوار
 *     (barcode/short_code/sku) أو قطعة غيار (barcode/sku).
 *   • `invoice-by-code/:code`: الباركود المطبوع يشيل الشرطات والحروف، فالمسح
 *     يطابق على مستويات: الرقم الكامل ← بلا فواصل ← آخر الأرقام (≥3) مع حارس
 *     التباس — لا تخمين.
 *   • `invoice-seller`: نقل بائع الفاتورة (مدير/مشرف): تحديث `seller_employee_id`
 *     على الأسطر الثلاثة + عكس العمولة القديمة + تسجيل عمولة البائع الجديد
 *     للأسطر الحيّة فقط.
 *   • `delete-sale`: حذف بيعة نهائيًا مع شواهد سحابة: إرجاع الجهاز للمخزون،
 *     عكس نقاط الولاء، حذف قيود الدرج المرتبطة (`فاتورة#id`)، عكس «فرق
 *     الاستبدال» (حذف إن لم يُقفل عليه شفت، وصفّ `in` عكسي إن أُقفل)،
 *     وحذف صف البيعة + تدقيق.
 */

const { BackendError, CODES } = require('./errors');
const { moneyDp, roundMoney } = require('./money');
const { withTransaction } = require('./tx');
const { currentBranchId } = require('./settings');
const { posInt } = require('./text');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { reverseSalesCommission } = require('./sale-reversals');
const loyalty = require('./loyalty');
const { drawerBalance } = require('./wallets');
const { walletAvailable } = require('./safe-balance');
const { supplierSaleLedger } = require('./supplier-ledger');
const PayWeek = require('../renderer/js/pay-week.js');

// ══════════════════════════════════════════════════════════════════
// البائع والعمولة — db.js:1017 · 1077 · 1094
// ══════════════════════════════════════════════════════════════════

/** `resolvePosSeller(p)` — db.js:1017. */
function resolvePosSeller(db, p) {
  const raw = p && p.seller_employee_id;
  if (raw === undefined || raw === null || raw === '') return { seller: null };
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return { error: 'البائع غير صحيح' };
  const emp = db.prepare("SELECT id, name FROM employees WHERE id = ? AND status = 'active'").get(id);
  if (!emp) return { error: 'البائع ده مش موظف نشط' };
  return { seller: emp };
}

/** `getSellerEmployee(userId, sellerEmployeeId)` — db.js:1058. */
function getSellerEmployee(db, userId, sellerEmployeeId) {
  // البائع المختار في نقطة البيع بيغلب الموظف المربوط بالمستخدم
  if (sellerEmployeeId) {
    try {
      const e = db.prepare("SELECT id, name, sales_commission_pct FROM employees WHERE id = ? AND status = 'active'").get(sellerEmployeeId);
      return (e && (e.sales_commission_pct || 0) > 0) ? e : null;
    } catch (_e) { return null; }
  }
  if (!userId) return null;
  try {
    const emp = db.prepare(`
      SELECT e.id, e.name, e.sales_commission_pct
      FROM users u JOIN employees e ON e.id = u.employee_id
      WHERE u.id = ? AND e.status = 'active'
    `).get(userId);
    return (emp && (emp.sales_commission_pct || 0) > 0) ? emp : null;
  } catch (_e) { return null; }
}

/**
 * `recordSalesCommission({ userId, sellerEmployeeId, invoiceNumber, saleType, saleId, profit })`
 * — db.js:1077. لا تُفشل العملية: فشلها يُسجَّل تحذيرًا فقط (نفس الأصل).
 */
function recordSalesCommission(db, { userId, sellerEmployeeId, invoiceNumber, saleType, saleId, profit }) {
  try {
    const emp = getSellerEmployee(db, userId, sellerEmployeeId);
    if (!emp) return; // المستخدم مش مربوط بموظف بائع (أو نسبته صفر) — مفيش عمولة
    const profitBase = roundMoney(Number(profit) || 0, moneyDp(db));
    if (profitBase <= 0) return; // مفيش عمولة على بيع خاسر/بدون ربح
    const pct = Number(emp.sales_commission_pct) || 0;
    const amount = moneyDp(db) === 3 ? Math.round(profitBase * pct * 10) / 1000 : Math.round(profitBase * pct) / 100;
    if (amount <= 0) return;
    db.prepare(`
      INSERT INTO sales_commissions (employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'commission', 'pending')
    `).run(emp.id, emp.name, userId, invoiceNumber || null, saleType, saleId, profitBase, pct, amount);
  } catch (e) { console.warn('[SALES-COMM] record failed:', e.message); }
}

/**
 * 🧾 تفسير صفوف العمولة بالصنف المباع — db.js:1145 (`attachSalesCommissionItems`).
 * `sale_id` يشاور على: device → sales.id · accessory → accessory_movements.id ·
 * repair_part → repair_parts_pos_sales.movement_id (أو id للصفوف القديمة).
 * الاستعلامات مجمّعة بـIN (مش استعلام لكل صف) ولا تغيّر أي حقل موجود.
 */
function attachSalesCommissionItems(db, rows) {
  const blank = { item_name: null, item_code: null, item_qty: null, item_sale_price: null };
  for (const r of rows) Object.assign(r, blank);
  try {
    const dp = moneyDp(db);
    const idsOf = (t) => [...new Set(rows.filter((r) => r.sale_type === t && r.sale_id != null).map((r) => Number(r.sale_id)))];
    const fetchIn = (ids, sqlOf) => {
      const out = [];
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        out.push(...db.prepare(sqlOf(chunk.map(() => '?').join(','))).all(...chunk));
      }
      return out;
    };
    const money = (v) => (v == null ? null : roundMoney(Number(v) || 0, dp));
    const label = (parts) => parts.map((x) => (x == null ? '' : String(x).trim())).filter(Boolean).join(' - ') || null;

    const devMap = new Map(fetchIn(idsOf('device'), (ph) => `
      SELECT s.id, s.sell_price, s.discount, d.type, d.model, d.storage, d.color, d.imei1, d.imei2
      FROM sales s LEFT JOIN devices d ON d.id = s.device_id
      WHERE s.id IN (${ph})`).map((x) => [x.id, x]));

    const accMap = new Map(fetchIn(idsOf('accessory'), (ph) => `
      SELECT am.id, am.quantity, am.total_price, am.extra_fees, a.name, a.barcode, a.code, a.sku
      FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id
      WHERE am.id IN (${ph})`).map((x) => [x.id, x]));

    const partIds = idsOf('repair_part');
    const partCols = 'rps.id, rps.movement_id, rps.invoice_number, rps.quantity, rps.total_price, rps.extra_fees, rp.name, rp.barcode, rp.sku';
    const byMove = new Map(fetchIn(partIds, (ph) => `
      SELECT ${partCols} FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id
      WHERE rps.movement_id IN (${ph})`).map((x) => [x.movement_id, x]));
    const missing = partIds.filter((id) => !byMove.has(id));
    const byRowId = new Map(fetchIn(missing, (ph) => `
      SELECT ${partCols} FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id
      WHERE rps.id IN (${ph})`).map((x) => [x.id, x]));

    for (const r of rows) {
      const sid = Number(r.sale_id);
      if (r.sale_type === 'device') {
        const x = devMap.get(sid);
        if (!x) continue;
        r.item_name = label([x.type, x.model, x.storage, x.color]);
        r.item_code = x.imei1 || x.imei2 || null;
        r.item_qty = 1;
        r.item_sale_price = money((Number(x.sell_price) || 0) - (Number(x.discount) || 0));
      } else if (r.sale_type === 'accessory') {
        const x = accMap.get(sid);
        if (!x) continue;
        r.item_name = x.name || null;
        r.item_code = x.barcode || x.code || x.sku || null;
        r.item_qty = Math.abs(Number(x.quantity) || 0);
        r.item_sale_price = money((Number(x.total_price) || 0) - (Number(x.extra_fees) || 0));
      } else if (r.sale_type === 'repair_part') {
        let x = byMove.get(sid);
        if (!x) {
          const y = byRowId.get(sid);
          // الرجوع لـid الصف بس لو الحركة فاضية أو نفس الفاتورة (يمنع تصادم أرقام بين الجدولين)
          if (y && (y.movement_id == null || (r.invoice_number && y.invoice_number === r.invoice_number))) x = y;
        }
        if (!x) continue;
        r.item_name = x.name || null;
        r.item_code = x.barcode || x.sku || null;
        r.item_qty = Math.abs(Number(x.quantity) || 0);
        r.item_sale_price = money((Number(x.total_price) || 0) - (Number(x.extra_fees) || 0));
      }
    }
  } catch (e) { console.warn('[SALES-COMM] attach items failed:', e.message); }
  return rows;
}

class SalesOpsBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لشريحة عمليات المبيعات');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _dp() { return moneyDp(this.conn); }

  _branch() { return currentBranchId(this.conn); }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  /** نطاق الرؤية للقراءات (التقارير) — نفس `views.scope`؛ الحارس يبقى بفرع الجهاز. */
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
    const code = status === 404 ? CODES.NOT_FOUND
      : status === 409 ? CODES.CONFLICT
        : status === 403 ? CODES.FORBIDDEN
          : status === 401 ? CODES.UNAUTHORIZED
            : CODES.INVALID_INPUT;
    return new BackendError(code, String(message));
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /check-wallet-balance — db.js:5112
  // ══════════════════════════════════════════════════════════════════
  checkWalletBalance(url) {
    const db = this.conn;
    const walletIdRaw = url.searchParams.get('wallet_id');
    const requestedAmount = Number(url.searchParams.get('amount') || 0);
    const userIdRaw = url.searchParams.get('user_id') || null;

    if (!walletIdRaw) throw this._fail('wallet_id مطلوب', 400);

    const walletId = parseInt(walletIdRaw, 10);
    const userId = userIdRaw ? parseInt(userIdRaw, 10) : null;

    // نفس `wallet-guard.getWalletBalance`: فرع الجهاز + wallet_id + user_id اختياري.
    let sql = "SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) as balance FROM cash_ledger WHERE branch_id = ? AND wallet_id = ?";
    const params = [this._branch(), Number.isNaN(walletId) ? null : walletId];
    if (userId) {
      sql += ' AND user_id = ?';
      params.push(Number.isNaN(userId) ? null : userId);
    }
    const row = db.prepare(sql).get(...params);
    const balance = row ? row.balance : 0;
    const sufficient = balance >= requestedAmount;

    return {
      walletId,
      balance,
      requestedAmount,
      sufficient,
      shortfall: sufficient ? 0 : requestedAmount - balance,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /client-returnable-items?client_id= — 4.3.1 db.js:8154 →
  // db/returnable-items.js listForClient. «المرتجع المجمّع»: قراءة بس،
  // كل سطر اتباع للعميل ولسه ممكن يترجع من كل فواتيره على فرع الجهاز.
  // الإرجاع نفسه على return-invoice. مبلغ الوحدة = اللي هيتنفّذ فعلًا:
  // كاش بسقف المحصّل (أو الصافي لو مفيش محصّل)، وآجل = اللي هينزل من
  // المديونية (السعر − المدفوع مقدّم) مع paid_unit منفصل للتنبيه.
  // جهاز: تقريب 2dp للوحدة. سطر كمية: بلا تقريب (التقريب بعد ×الكمية).
  // 🔒 أمني (انحراف مقصود): وصلات الصنف (جهاز/إكسسوار/قطعة) مقيّدة بفرع
  // البيعة نفسه — الأصل يوصل بلا قيد فيسرّب اسم/أكواد (IMEI) صنف فرع تاني
  // لو البيعة أشارت إليه. البيعات نفسها بفرع الجهاز في الأصل كما هنا.
  // العميل نفسه كيان شركة (بحث بالمعرّف بلا فرع في كل النظام) فيبقى كما هو.
  // ══════════════════════════════════════════════════════════════════
  clientReturnableItems(url) {
    const db = this.conn;
    const cid = Number(url.searchParams.get('client_id'));
    if (!Number.isInteger(cid) || cid <= 0) throw this._fail('اختار العميل الأول', 400);
    const client = db.prepare('SELECT id, name, phone FROM clients WHERE id = ?').get(cid) || null;
    if (!client) throw this._fail('العميل غير موجود', 404);
    const b = this._branch();
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const isDeferred = (pm) => {
      const v = String(pm || 'cash').toLowerCase();
      return v === 'deferred' || v === 'credit';
    };
    const codeSelect = (table, alias, wanted) => {
      const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
      return wanted.map((c) => (have.has(c) ? `${alias}.${c}` : 'NULL') + ` AS code_${c}`).join(', ');
    };
    const codesOf = (row) => Object.keys(row).filter((k) => k.startsWith('code_')).map((k) => row[k])
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '').map((v) => String(v).trim());
    const items = [];

    const devices = db.prepare(`
      SELECT s.id AS sale_id, s.invoice_number, s.created_at, s.payment_method,
             s.sell_price, s.discount, s.paid_now,
             TRIM(COALESCE(d.type, '') || ' ' || COALESCE(d.model, '')) AS item_name,
             ${codeSelect('devices', 'd', ['imei1', 'imei2', 'short_code', 'barcode'])}
      FROM sales s LEFT JOIN devices d ON d.id = s.device_id AND d.branch_id = s.branch_id
      WHERE s.client_id = ? AND s.branch_id = ? AND s.status = 'completed' AND s.invoice_number IS NOT NULL`).all(cid, b);
    for (const r of devices) {
      const net = Math.max(0, Number(r.sell_price || 0) - Number(r.discount || 0));
      const paid = Number(r.paid_now || 0);
      const deferred = isDeferred(r.payment_method);
      items.push({
        item_type: 'device', sale_id: r.sale_id, invoice_number: r.invoice_number, created_at: r.created_at,
        item_name: r.item_name || 'جهاز', quantity: 1, returned_quantity: 0, available: 1,
        unit_refund: deferred ? r2(Math.max(0, net - paid)) : r2(paid || net || 0),
        paid_unit: deferred ? r2(paid) : 0, deferred, codes: codesOf(r),
      });
    }

    const qtyRow = (type, r, fallbackName) => {
      const total = Math.abs(Number(r.quantity) || 1);
      const returned = Number(r.returned_quantity) || 0;
      const available = total - returned;
      if (available <= 0) return;
      const price = Number(r.total_price || 0); const paid = Number(r.paid_amount || 0);
      const deferred = isDeferred(r.payment_method);
      items.push({
        item_type: type, sale_id: r.sale_id, invoice_number: r.invoice_number, created_at: r.created_at,
        item_name: r.item_name || fallbackName, quantity: total, returned_quantity: returned, available,
        unit_refund: (deferred ? Math.max(0, price - paid) : (paid || price)) / total,
        paid_unit: deferred ? paid / total : 0, deferred, codes: codesOf(r),
      });
    };

    const accessories = db.prepare(`
      SELECT am.id AS sale_id, am.invoice_number, am.created_at, am.payment_method,
             am.quantity, COALESCE(am.returned_quantity, 0) AS returned_quantity, am.paid_amount, am.total_price,
             a.name AS item_name,
             ${codeSelect('accessories', 'a', ['barcode', 'short_code', 'sku'])}
      FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id AND a.branch_id = am.branch_id
      WHERE am.client_id = ? AND am.branch_id = ? AND am.type = 'sale' AND am.invoice_number IS NOT NULL
        AND (am.status IS NULL OR am.status = 'completed')`).all(cid, b);
    for (const r of accessories) qtyRow('accessory', r, 'إكسسوار');

    const parts = db.prepare(`
      SELECT rps.id AS sale_id, rps.invoice_number, rps.created_at, rps.payment_method,
             rps.quantity, COALESCE(rps.returned_quantity, 0) AS returned_quantity, rps.paid_amount, rps.total_price,
             rp.name AS item_name,
             ${codeSelect('repair_parts', 'rp', ['barcode', 'sku'])}
      FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id AND rp.branch_id = rps.branch_id
      WHERE rps.client_id = ? AND rps.branch_id = ? AND rps.invoice_number IS NOT NULL
        AND (rps.status IS NULL OR rps.status = 'completed')`).all(cid, b);
    for (const r of parts) qtyRow('repair_part', r, 'قطعة غيار');

    items.sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)) || y.sale_id - x.sale_id);
    return { ok: true, client, items };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /return-lookup/:code — db.js:8143
  // ══════════════════════════════════════════════════════════════════
  returnLookup(codeRaw) {
    const db = this.conn;
    let raw = String(codeRaw === undefined || codeRaw === null ? '' : codeRaw);
    try { raw = decodeURIComponent(raw); } catch (_e) { /* يبقى كما هو */ }
    raw = String(raw).trim();
    if (!raw) throw this._fail('الكود مطلوب', 400);

    // الصنف بأي كود عليه (نفس منطق الجرد: db/stocktake-live.js)
    const itemsByCode = (table, nameSql, wanted) => {
      const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
      const cols = wanted.filter((c) => have.has(c));
      if (!cols.length) return [];
      return db.prepare(`SELECT id, ${nameSql} AS name FROM ${table} WHERE ${cols.map((c) => `${c} = @c`).join(' OR ')} LIMIT 20`).all({ c: raw });
    };

    const cands = []; // كل بيعة للصنف: { item_type, sale_id, invoice_number, created_at, item_name, open }
    let seen = false;

    for (const d of itemsByCode('devices', "type || ' ' || model", ['imei1', 'imei2', 'short_code', 'barcode'])) {
      seen = true;
      const rows = db.prepare(`SELECT id, invoice_number, created_at, status FROM sales WHERE device_id = ? AND ${this._own('')} AND invoice_number IS NOT NULL`).all(d.id);
      for (const r of rows) cands.push({ item_type: 'device', sale_id: r.id, invoice_number: r.invoice_number, created_at: r.created_at, item_name: d.name, open: r.status !== 'returned' });
    }
    for (const a of itemsByCode('accessories', 'name', ['barcode', 'short_code', 'sku'])) {
      seen = true;
      const rows = db.prepare(`SELECT id, invoice_number, created_at, status, ABS(quantity) AS q, COALESCE(returned_quantity,0) AS rq FROM accessory_movements WHERE accessory_id = ? AND type = 'sale' AND ${this._own('')} AND invoice_number IS NOT NULL`).all(a.id);
      for (const r of rows) cands.push({ item_type: 'accessory', sale_id: r.id, invoice_number: r.invoice_number, created_at: r.created_at, item_name: a.name, open: (r.status || 'completed') !== 'returned' && r.q - r.rq > 0 });
    }
    for (const p of itemsByCode('repair_parts', 'name', ['barcode', 'sku'])) {
      seen = true;
      // 🔒 فرع الجهاز فقط — الأصل بلا مرشّح فرع هنا فيسرّب رقم فاتورة فرع
      // تاني (PARTIAL-security مقصود، لا يُقلَّد التسريب).
      const rows = db.prepare(`SELECT id, invoice_number, created_at, status, quantity AS q, COALESCE(returned_quantity,0) AS rq FROM repair_parts_pos_sales WHERE part_id = ? AND ${this._own('')} AND invoice_number IS NOT NULL`).all(p.id);
      for (const r of rows) cands.push({ item_type: 'repair_part', sale_id: r.id, invoice_number: r.invoice_number, created_at: r.created_at, item_name: p.name, open: (r.status || 'completed') !== 'returned' && r.q - r.rq > 0 });
    }

    if (!seen) return { ok: true, found: false, reason: 'not_found', error: `مفيش صنف بالكود ${raw}` };
    if (!cands.length) return { ok: true, found: false, reason: 'never_sold', error: 'الصنف ده عمره ما اتباع' };
    cands.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.sale_id - a.sale_id);
    const hit = cands.find((c) => c.open);
    if (!hit) return { ok: true, found: false, reason: 'fully_returned', error: 'الصنف ده اتباع واترجّع بالكامل', last_invoice_number: cands[0].invoice_number };
    return { ok: true, found: true, invoice_number: hit.invoice_number, item_type: hit.item_type, sale_id: hit.sale_id, item_name: hit.item_name };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /invoice-by-code/:code — db.js:8192
  // ══════════════════════════════════════════════════════════════════
  invoiceByCode(codeRaw) {
    const db = this.conn;
    let raw = String(codeRaw === undefined || codeRaw === null ? '' : codeRaw);
    try { raw = decodeURIComponent(raw); } catch (_e) { /* يبقى كما هو */ }
    raw = String(raw).trim();
    if (!raw) throw this._fail('الكود مطلوب', 400);

    const digits = raw.replace(/[^0-9]/g, '');
    const upper = raw.toUpperCase();
    const suffix = '%' + digits;
    const levels = [
      { sql: `SELECT DISTINCT invoice_number FROM sales WHERE ${this._own('')} AND UPPER(invoice_number) = ? LIMIT 5`, args: [upper] },
      { sql: `SELECT DISTINCT invoice_number FROM accessory_movements WHERE ${this._own('')} AND UPPER(invoice_number) = ? LIMIT 5`, args: [upper] },
      digits ? { sql: `SELECT DISTINCT invoice_number FROM sales WHERE ${this._own('')} AND REPLACE(REPLACE(invoice_number,'-',''),' ','') = ? LIMIT 5`, args: [digits] } : null,
      digits ? { sql: `SELECT DISTINCT invoice_number FROM accessory_movements WHERE ${this._own('')} AND REPLACE(REPLACE(invoice_number,'-',''),' ','') = ? LIMIT 5`, args: [digits] } : null,
      digits.length >= 3 ? { sql: `SELECT DISTINCT invoice_number FROM sales WHERE ${this._own('')} AND invoice_number LIKE ? LIMIT 5`, args: [suffix] } : null,
      digits.length >= 3 ? { sql: `SELECT DISTINCT invoice_number FROM accessory_movements WHERE ${this._own('')} AND invoice_number LIKE ? LIMIT 5`, args: [suffix] } : null,
    ].filter(Boolean);

    for (const lv of levels) {
      let rows = [];
      try { rows = db.prepare(lv.sql).all(...lv.args); } catch (_e) { continue; }
      rows = rows.filter((r) => r.invoice_number);
      if (rows.length === 1) return { ok: true, invoice_number: rows[0].invoice_number };
      if (rows.length > 1) {
        return {
          ok: false,
          ambiguous: true,
          error: `الكود ${raw} على أكتر من فاتورة`,
          candidates: rows.map((r) => r.invoice_number),
        };
      }
    }
    throw this._fail(`مفيش فاتورة بالكود ${raw}`, 404);
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /invoice-seller — db.js:7603
  // ══════════════════════════════════════════════════════════════════
  changeInvoiceSeller(p, actor) {
    const db = this.conn;
    const role = actor && actor.role;
    if (!(role === 'admin' || role === 'manager')) throw this._fail('تغيير البائع للمدير بس', 403);

    const inv = String((p && p.invoice_number) || '').trim();
    if (!inv) throw this._fail('رقم الفاتورة مطلوب', 400);
    const r = resolvePosSeller(db, p || {});
    if (r.error) throw this._fail(r.error, 400);
    if (!r.seller) throw this._fail('اختار البائع', 400);
    const seller = r.seller;

    const devices = db.prepare(`
      SELECT s.id, s.user_id, s.status,
             (COALESCE(s.sell_price,0) - COALESCE(s.vat_amount,0) - COALESCE(s.discount,0)
              - COALESCE(s.cost_at_sale, d.purchase_cost, 0)) AS profit
      FROM sales s LEFT JOIN devices d ON d.id = s.device_id
      WHERE ${this._own('s')} AND s.invoice_number = ?`).all(inv);
    const accs = db.prepare(`
      SELECT am.id, am.user_id, am.status,
             ((ABS(COALESCE(am.total_price,0)) - COALESCE(am.vat_amount,0)
               - COALESCE(am.cost_at_sale, a.purchase_price, 0) * ABS(COALESCE(am.quantity,0)))
              * (1.0 - MIN(1.0, COALESCE(am.returned_quantity,0) * 1.0 / MAX(ABS(COALESCE(am.quantity,0)),1)))) AS profit
      FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id
      WHERE ${this._own('am')} AND am.type = 'sale' AND am.invoice_number = ?`).all(inv);
    const parts = db.prepare(`
      SELECT rps.id, rps.movement_id, rps.user_id, rps.status,
             (COALESCE(rps.profit,0)
              * (1.0 - MIN(1.0, COALESCE(rps.returned_quantity,0) * 1.0 / MAX(ABS(COALESCE(rps.quantity,0)),1)))) AS profit
      FROM repair_parts_pos_sales rps
      WHERE ${this._own('rps')} AND rps.invoice_number = ?`).all(inv);
    const total = devices.length + accs.length + parts.length;
    if (!total) throw this._fail('الفاتورة مش موجودة', 404);

    const note = `نقل العمولة — البائع اتغيّر لـ${seller.name}`;
    const branchId = this._branch();
    withTransaction(db, () => {
      const move = (table, rows, saleType, idOf) => {
        for (const row of rows) {
          db.prepare(`UPDATE ${table} SET seller_employee_id = ?, seller_employee_name = ? WHERE id = ?`).run(seller.id, seller.name, row.id);
          const saleId = idOf(row);
          reverseSalesCommission(db, { saleType, saleId, fraction: 1, note, branchId });
          const live = !['returned', 'cancelled'].includes(String(row.status || ''));
          if (live) {
            recordSalesCommission(db, {
              userId: row.user_id, sellerEmployeeId: seller.id, invoiceNumber: inv,
              saleType, saleId, profit: Number(row.profit) || 0,
            });
          }
        }
      };
      move('sales', devices, 'device', (r0) => r0.id);
      move('accessory_movements', accs, 'accessory', (r0) => r0.id);
      move('repair_parts_pos_sales', parts, 'repair_part', (r0) => r0.movement_id || r0.id);
    });
    this._audit('INVOICE_SELLER_CHANGED', { invoice_number: inv, seller_employee_id: seller.id, rows: total }, actor && actor.userId);
    return { ok: true, invoice_number: inv, seller_employee_id: seller.id, seller_name: seller.name, rows: total };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /technician-commissions — db.js:22762
  // ══════════════════════════════════════════════════════════════════
  technicianCommissions(url) {
    const db = this.conn;
    const q = Object.fromEntries(url.searchParams.entries());
    const employeeId = q.employee_id ? Number(q.employee_id) : null;
    const month = q.month || null; // YYYY-MM
    const monthTo = q.month_to || null; // YYYY-MM — الشهر ده وكل اللي قبله
    const statusFilter = q.status || null;

    let sql = `SELECT tc.*, rt.device_brand, rt.device_model, rt.customer_name
               FROM technician_commissions tc
               LEFT JOIN repair_tickets rt ON tc.ticket_id = rt.id
               WHERE ${this._scope('tc', url)} AND 1=1`;
    const params = {};
    if (employeeId) { sql += ' AND tc.employee_id = @empId'; params.empId = employeeId; }
    if (month) { sql += " AND strftime('%Y-%m', tc.created_at) = @month"; params.month = month; }
    if (monthTo) { sql += " AND strftime('%Y-%m', tc.created_at) <= @monthTo"; params.monthTo = monthTo; }
    // 📅 date_to=YYYY-MM-DD → اليوم ده وكل اللي قبله (راتب الأسبوع)
    if (q.date_to && PayWeek.isYmd(q.date_to)) {
      sql += ' AND date(tc.created_at) <= @dateTo';
      params.dateTo = q.date_to;
    }
    if (statusFilter) { sql += ' AND tc.status = @status'; params.status = statusFilter; }
    if (q.available === '1') sql += ' AND tc.applied_salary_id IS NULL';
    sql += ' ORDER BY tc.created_at DESC';

    const commissions = db.prepare(sql).all(params);
    // الصافي يستثني العمولات المعكوسة (status='reversed')، ويضمّن القيود العكسية (سالبة)
    const totalAmount = commissions
      .filter((c) => c.status !== 'reversed')
      .reduce((sum, c) => sum + (c.commission_amount || 0), 0);
    // عدّ الأجهزة = قيود commission فقط (مش reversal ولا target_reward)
    const totalTickets = commissions.filter((c) => c.status !== 'reversed' && c.entry_type === 'commission').length;

    return { commissions, totalAmount, totalTickets };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /sales-commissions — db.js:22879
  // ══════════════════════════════════════════════════════════════════
  salesCommissions(url) {
    const db = this.conn;
    const q = Object.fromEntries(url.searchParams.entries());
    let sql = `SELECT * FROM sales_commissions WHERE ${this._scope('', url)} AND 1=1`;
    const params = {};
    if (q.employee_id) { sql += ' AND employee_id = @empId'; params.empId = Number(q.employee_id); }
    if (q.month) { sql += " AND strftime('%Y-%m', created_at) = @month"; params.month = q.month; }
    if (q.month_to) { sql += " AND strftime('%Y-%m', created_at) <= @monthTo"; params.monthTo = q.month_to; }
    if (q.date_to && PayWeek.isYmd(q.date_to)) { sql += ' AND date(created_at) <= @dateTo'; params.dateTo = q.date_to; }
    if (q.status) { sql += ' AND status = @status'; params.status = q.status; }
    if (q.available === '1') sql += ' AND applied_salary_id IS NULL';
    sql += ' ORDER BY created_at DESC';
    const commissions = attachSalesCommissionItems(db, db.prepare(sql).all(params));
    // القيود العكسية سالبة أصلاً — الجمع المباشر يعطي الصافي
    const totalAmount = roundMoney(commissions.reduce((s, c) => s + (c.commission_amount || 0), 0), this._dp());
    const totalSales = commissions.filter((c) => c.entry_type !== 'reversal').length;
    return { commissions, totalAmount, totalSales };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /check-cash-balance · /drawer-guard-balance · /wallet-balance
  // db.js:5164 · 32204 · 32224 — أسماء API بلا نداء شاشة، كانت 501 صامتة.
  // كلها بفرع الجهاز وحده (عزل فروع).
  // ══════════════════════════════════════════════════════════════════
  _walletTypeParam(raw) {
    return ['cash', 'mobile_wallet', 'bank'].includes(raw) ? raw : 'cash';
  }

  checkCashBalance(url) {
    const amount = Number(url.searchParams.get('amount') || 0) || 0;
    const walletType = this._walletTypeParam(url.searchParams.get('wallet_type'));
    const walletId = url.searchParams.get('wallet_id') || null;
    const cashDrawerBalance = drawerBalance(this.conn, walletType, walletId, this._branch(), this._dp());
    const needsWithdraw = cashDrawerBalance < amount;
    return {
      cashDrawerBalance,
      requestedAmount: amount,
      needsWithdraw,
      withdrawAmount: needsWithdraw ? amount - cashDrawerBalance : 0,
      sufficient: !needsWithdraw,
    };
  }

  drawerGuardBalance(url) {
    const type = this._walletTypeParam(url.searchParams.get('type'));
    const widRaw = parseInt(url.searchParams.get('wallet_id') || '', 10);
    const walletId = Number.isFinite(widRaw) && widRaw > 0 ? widRaw : null;
    const dp = this._dp();
    return {
      balance: roundMoney(drawerBalance(this.conn, type, walletId, this._branch(), dp), dp),
      safe_balance: roundMoney(walletAvailable(this.conn, type, walletId, this._branch(), dp), dp),
    };
  }

  walletBalanceToday(url) {
    const walletType = this._walletTypeParam(url.searchParams.get('type'));
    const today = new Date().toISOString().split('T')[0];
    const walletIds = this.conn.prepare(
      `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_active = 1`
    ).all(walletType).map((w) => w.id);
    const sumKind = (kind) => {
      const placeholders = walletIds.length ? walletIds.map(() => '?').join(',') : 'NULL';
      const row = this.conn.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS total FROM cash_ledger
        WHERE ${this._own('')} AND date(created_at) = ? AND kind = ?
          AND (wallet_id IN (${placeholders})
            OR (wallet_id IS NULL AND (wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash'))))
      `).get(today, kind, ...walletIds, walletType, walletType);
      return Number(row.total) || 0;
    };
    return { balance: sumKind('in') - sumKind('out'), wallet_type: walletType };
  }

  // GET /summary — db.js:4543 · إحصائيات مخزون/خزنة/إكسسوارات بفرع الجهاز
  summary() {
    const db = this.conn;
    const inv = db.prepare(
      `SELECT COUNT(*) c FROM devices WHERE status = 'in_stock' AND ${this._own('')}`
    ).get().c || 0;
    const avgM = db.prepare(
      `SELECT AVG((expected_price - purchase_cost) * 100.0 / NULLIF(purchase_cost, 0)) m
       FROM devices WHERE purchase_cost > 0 AND ${this._own('')}`
    ).get().m || 0;
    const deposits = db.prepare(
      `SELECT COALESCE(SUM(amount), 0) total FROM safe_transactions
       WHERE deleted_at IS NULL AND ${this._own('')} AND type IN ('deposit','sale')`
    ).get().total || 0;
    const withdrawals = db.prepare(
      `SELECT COALESCE(SUM(amount), 0) total FROM safe_transactions
       WHERE deleted_at IS NULL AND ${this._own('')} AND type IN ('withdrawal','purchase','expense')`
    ).get().total || 0;
    const acc = db.prepare(`
      SELECT COUNT(*) AS items_count,
             COALESCE(SUM(quantity), 0) AS total_quantity,
             COALESCE(SUM(quantity * COALESCE(sale_price, sell_price, 0)), 0) AS total_value,
             COUNT(CASE WHEN quantity <= min_stock THEN 1 END) AS low_stock_count
      FROM accessories WHERE is_active = 1 AND ${this._own('')}
    `).get();
    return {
      inventoryCount: inv,
      avgMarginPct: avgM,
      cashBalance: deposits - withdrawals,
      accessoriesCount: (acc && acc.items_count) || 0,
      accessoriesQuantity: (acc && acc.total_quantity) || 0,
      accessoriesValue: (acc && acc.total_value) || 0,
      accessoriesLowStock: (acc && acc.low_stock_count) || 0,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /cancel-sale — db.js:9881 · إلغاء بيعة جهاز (لا حذفها)
  // ══════════════════════════════════════════════════════════════════
  /**
   * الحالة تصير `cancelled` (الصف يبقى للتدقيق)، الجهاز يرجع للمخزون،
   * المدفوع يخرج من الدرج بصف `cancel`، والعمولة/الولاء/دفتر مورد
   * المشتري تُعكس — ذرّيًا، وبعد حارس رصيد درج محفظة التحصيل نفسها.
   * 🔐 عزل فروع: بيعة فرع آخر = 404 (الأصل بلا قيد).
   */
  cancelSale(p, actor) {
    const db = this.conn;
    const saleId = posInt(p && p.sale_id, 'invalid_sale_id');
    const branch = Number(actor && actor.branchId) || this._branch();
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale || Number(sale.branch_id) !== branch) throw this._fail('sale_not_found', 404);
    if (sale.status === 'cancelled') throw this._fail('already_cancelled', 409);
    const paidNow = Number(sale.paid_now) || 0;
    const walletType = sale.payment_method === 'card' ? 'mobile_wallet'
      : sale.payment_method === 'transfer' ? 'bank' : 'cash';
    if (paidNow > 0) {
      const currentBalance = drawerBalance(db, walletType, sale.wallet_id, branch, this._dp());
      if (paidNow > currentBalance) {
        throw this._fail(
          `رصيد الخزنة غير كافٍ للإلغاء. الرصيد الحالي: ${currentBalance.toFixed(this._dp())} ج.م، المطلوب رده: ${paidNow.toFixed(this._dp())} ج.م`,
          400
        );
      }
    }
    withTransaction(db, () => {
      // إعادة فحص داخل القفل: إلغاءان متزامنان لا يردّان المال مرتين.
      const fresh = db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId);
      if (!fresh || fresh.status === 'cancelled') throw this._fail('already_cancelled', 409);
      db.prepare(
        "UPDATE sales SET status = 'cancelled' WHERE id = ?"
      ).run(saleId);
      if (sale.buyer_supplier_id) {
        const due = Math.max(0, roundMoney(
          (Number(sale.sell_price) || 0) - (Number(sale.discount) || 0)
            + (Number(sale.extra_fees) || 0) - Math.max(0, paidNow),
          this._dp()
        ));
        if (due > 0) {
          supplierSaleLedger(db, {
            supplierId: sale.buyer_supplier_id, amount: due,
            refType: 'pos_sale_return', refId: saleId,
            user: (actor && actor.username) || 'system', reverse: true,
            note: `إلغاء بيعة للمورد - بيعة#${saleId}`,
          });
        }
      }
      reverseSalesCommission(db, {
        saleType: 'device', saleId, fraction: 1,
        note: `عكس عمولة - إلغاء بيعة#${saleId}`, branchId: branch,
      });
      loyalty.reverseForSaleRef(db, {
        refType: 'sale', refId: saleId, fraction: 1, note: `عكس نقاط - إلغاء بيعة#${saleId}`,
      });
      if (sale.device_id) {
        db.prepare(
          "UPDATE devices SET status = 'in_stock', updated_at = datetime('now', 'localtime') WHERE id = ?"
        ).run(sale.device_id);
      }
      if (paidNow > 0) {
        const dev = sale.device_id
          ? db.prepare('SELECT type, model, storage, color FROM devices WHERE id = ?').get(sale.device_id)
          : null;
        const label = dev
          ? [dev.type, dev.model, dev.storage, dev.color].filter(Boolean).join(' - ') : 'جهاز';
        let cancelWalletId = null;
        let cancelWalletType = sale.payment_method || 'cash';
        const orig = db.prepare(
          `SELECT wallet_id, wallet_type FROM cash_ledger
           WHERE branch_id = ? AND ref = 'sale' AND note LIKE ? AND kind = 'in'
           ORDER BY created_at DESC LIMIT 1`
        ).get(branch, `%فاتورة#${saleId}%`);
        if (orig && orig.wallet_id) {
          cancelWalletId = orig.wallet_id;
          cancelWalletType = orig.wallet_type || cancelWalletType;
        } else {
          const defW = db.prepare(
            `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ?
             AND is_default = 1 AND is_active = 1 LIMIT 1`
          ).get(cancelWalletType === 'card' ? 'mobile_wallet' : cancelWalletType);
          if (defW) cancelWalletId = defW.id;
        }
        db.prepare(
          `INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
           VALUES ('out', ?, 'cancel', ?, ?, ?, ?, ?)`
        ).run(
          paidNow, `إلغاء بيع ${label} - فاتورة#${saleId}`,
          cancelWalletType, cancelWalletId,
          (actor && actor.userId) || null, (actor && actor.username) || 'unknown'
        );
      }
      this._audit('SALE_CANCELLED', {
        sale_id: saleId, device_id: sale.device_id, refund_amount: paidNow,
      }, null);
    });
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /delete-sale — db.js:9921
  // ══════════════════════════════════════════════════════════════════
  deleteSale(p, actor) {
    const db = this.conn;
    const saleId = posInt(p && p.sale_id, 'invalid_sale_id');

    const sale = db.prepare('SELECT * FROM sales WHERE id=?').get(saleId);
    // 🔐 عزل فروع: مستخدم مربوط بفرع لا يحذف بيعة فرع آخر (404 لا تأكيد وجود).
    const boundBranch = Number(actor && actor.branchId) || 0;
    if (!sale || (boundBranch && Number(sale.branch_id) !== boundBranch)) {
      throw this._fail('sale_not_found', 404);
    }

    let tradeInReversed = 0;
    withTransaction(db, () => {
      // 1. إرجاع الجهاز للمخزون (إذا كان مباع أو مرتجع)
      if (sale.device_id) {
        db.prepare("UPDATE devices SET status='in_stock', updated_at=datetime('now', 'localtime') WHERE id=?").run(sale.device_id);
      }

      // عكس نقاط الولاء قبل الحذف النهائي
      loyalty.reverseForSaleRef(db, { refType: 'sale', refId: saleId, fraction: 1, note: `عكس نقاط - حذف بيعة#${saleId}` });

      // 2. حذف سجلات cash_ledger المرتبطة بهذا البيع
      deleteWithTombstones(db, 'cash_ledger', 'note LIKE ?', `%فاتورة#${saleId}%`);

      // 🔄 صف «فرق استبدال» بتاع بيعة الاستبدال مكتوب برقم الفاتورة (SAL-…) مش #id.
      //    لو الصف لسه في الدرج (شفت مفتوح) بيتشال؛ لو اتقفل عليه شفت بنكتب
      //    صف عكسي «in» عشان حساب التقفيلة القديمة مايتكسرش.
      const invoiceSiblings = sale.invoice_number
        ? db.prepare('SELECT COUNT(*) c FROM sales WHERE invoice_number = ? AND id <> ?').get(sale.invoice_number, saleId).c : 0;
      const tradeInAlreadyReversed = sale.invoice_number
        ? db.prepare(`SELECT COUNT(*) c FROM cash_ledger WHERE ${this._own('')} AND ref = 'trade_in_refund_reversal' AND note LIKE ?`)
          .get(`%حذف بيعة ${sale.invoice_number}%`).c : 0;
      if (sale.invoice_number && invoiceSiblings === 0 && !tradeInAlreadyReversed) {
        const tradeRows = db.prepare(`
          SELECT id, amount, wallet_type, wallet_id, user_id, username, shift_id FROM cash_ledger
          WHERE ${this._own('')} AND ref = 'trade_in_refund' AND note LIKE ?
        `).all(`%فاتورة ${sale.invoice_number}%`);
        for (const r of tradeRows) {
          if (!r.shift_id) {
            deleteWithTombstones(db, 'cash_ledger', 'id = ?', r.id);
          } else {
            db.prepare(`
              INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
              VALUES ('in', ?, 'trade_in_refund_reversal', ?, ?, ?, ?, ?)
            `).run(r.amount, `إلغاء فرق استبدال - حذف بيعة ${sale.invoice_number}`, r.wallet_type || 'cash', r.wallet_id, r.user_id, r.username);
          }
          tradeInReversed += Number(r.amount) || 0;
        }
      }
      // حذف أيضاً سجلات المرتجع المرتبطة
      deleteWithTombstones(db, 'cash_ledger', `ref = 'return' AND note LIKE ?`, `%فاتورة#${saleId}%`);
      deleteWithTombstones(db, 'cash_ledger', `ref = 'cancel' AND note LIKE ?`, `%فاتورة#${saleId}%`);

      // 3. حذف سجل البيع
      deleteWithTombstones(db, 'sales', 'id=?', saleId);

      // 4. تسجيل العملية
      this._audit('SALE_DELETED', {
        sale_id: saleId,
        invoice_number: sale.invoice_number || null,
        device_id: sale.device_id,
        sell_price: sale.sell_price,
        status_before_delete: sale.status,
        trade_in_refund_reversed: tradeInReversed,
      }, null); // الأصل لا يمرّر المستخدم هنا (db.js:9989) — نطابق سلوكه حرفيًا
    });

    return { ok: true };
  }
}

module.exports = {
  SalesOpsBackend,
  resolvePosSeller,
  recordSalesCommission,
  getSellerEmployee,
  attachSalesCommissionItems,
};
