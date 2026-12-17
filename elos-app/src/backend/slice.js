'use strict';

/**
 * الشريحة الرأسية الأولى: صنف ← مخزون ← فاتورة بيع ← خصم مخزون ← قيد نقدي ← تقرير.
 *
 * كل الاستعلامات على مخطط المرجع المعتمد كما هو — لا جدول مُخترع ولا عمود مُضاف.
 * الجداول: accessories · accessory_movements · cash_ledger · invoice_counters
 *          · payment_wallets (المحفظة التي يقف عليها القيد النقدي)
 *
 * دلالة الحركات مأخوذة حرفيًا من الأصل:
 *   إنشاء صنف بكمية افتتاحية  → accessory_movements.type = 'adjustment'  (db.js:26408)
 *   إدخال مخزون               → accessory_movements.type = 'in'          (db.js:26912)
 *   بيع                       → accessory_movements.type = 'sale' و quantity سالبة (db.js:27166)
 *   قيد الدرج                 → cash_ledger(kind='in', ref='accessory_sale_<movementId>') (db.js:27269)
 *
 * الفلوس والمحافظ خارج هذا الملف: money.js و wallets.js — الشريحة الثانية
 * (المرتجع) تحتاجهما أيضًا، ولا يُعاد بناؤهما مرتين.
 */

const {
  CODES,
  BackendError,
  ValidationError,
  NotFoundError,
} = require('./errors');
const { moneyDp, roundMoney } = require('./money');
const { ensureWalletId, walletTypeFor, walletBalance } = require('./wallets');
const { withTransaction } = require('./tx');
const { nextInvoiceNumber } = require('./counters');
const { accessorySaleRoute } = require('./sell-accessory');

function reqString(field, v) {
  if (v === undefined || v === null || String(v).trim() === '') {
    throw new ValidationError('slice', field, `الحقل «${field}» مطلوب`);
  }
  return String(v).trim();
}

function reqNumber(field, v, { min = null, allowZero = true } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ValidationError('slice', field, `«${field}» يجب أن يكون رقمًا`);
  if (!allowZero && n === 0) throw new ValidationError('slice', field, `«${field}» يجب أن يكون أكبر من صفر`);
  if (min !== null && n < min) throw new ValidationError('slice', field, `«${field}» لا يقل عن ${min}`);
  return n;
}

class SliceBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لشريحة البيع');
    this.app = db;
  }

  get conn() { return this.app.db; }

  // ── معاملة واحدة: لا كتابة خارجها ───────────────────────────────
  _tx(fn) {
    return withTransaction(this.conn, fn);
  }

  /** منازل العملة من الإعداد — تُقرأ عند كل استخدام لا مرة واحدة. */
  moneyDp() {
    return moneyDp(this.conn);
  }

  /** كل تقريب نقدي في الشريحة يمر من هنا. */
  _money(x) {
    return roundMoney(x, this.moneyDp());
  }

  // ══════════════════════════════════════════════════════════════
  // التهيئة: عدّاد الفواتير
  // الأصل يزرعه في الكتلة الأساسية للمخطط (db/schema.js:797-803) بقيم
  //   ('accessory_sale', 'ACC-', 0, 6)
  // وملف المرجع DDL فقط بلا بيانات، فالزرع مسؤولية طبقتنا. idempotent.
  // ══════════════════════════════════════════════════════════════
  provision() {
    const db = this.conn;
    const before = db.prepare(
      "SELECT count(*) c FROM invoice_counters WHERE branch_id = 1 AND type = 'accessory_sale'"
    ).get().c;
    if (before === 0) {
      db.prepare(
        `INSERT INTO invoice_counters (branch_id, type, prefix, last_number, padding)
         VALUES (1, 'accessory_sale', 'ACC-', 0, 6)`
      ).run();
    }
    // عدّادات الفواتير الافتراضية — نفس زرع `db/schema.js:797-803` عند الأصل
    // (sale · return · purchase · accessory_sale · expense). بلا «purchase»
    // يرفض `GET /invoice-number/purchase` بـ404 على أي فرع جديد.
    // كل العدّادات التي يزرعها الأصل: الأساسية (schema.js:797) + repair
    // (ترحيل 30) + stocktake (ترحيل 44) + held/held_purchase (ترحيل 185).
    const DEFAULT_COUNTERS = [
      ['sale', 'SAL-', 6], ['return', 'RET-', 6], ['purchase', 'PUR-', 6],
      ['accessory_sale', 'ACC-', 6], ['expense', 'EXP-', 6],
      ['repair', 'REP-', 6], ['stocktake', 'ST-', 4],
      ['held', 'H-', 4], ['held_purchase', 'HP-', 4],
    ];
    const seedCounter = db.prepare(
      `INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding)
       VALUES (1, ?, ?, 0, ?)`
    );
    for (const [type, prefix, padding] of DEFAULT_COUNTERS) seedCounter.run(type, prefix, padding);
    // فئات المصروف الافتراضية — الأصل يزرعها في الترحيل 98 (db/schema.js:5955).
    // بلا زرعها تفتح شاشة المصروفات على قائمة فئات فارغة، و«مشتريات» (فئة
    // افتراضية هناك) تخرج من تعريف المصروف الموحّد.
    const DEFAULT_EXPENSE_CATEGORIES = [
      ['إيجار', 'operating', 10], ['كهرباء', 'operating', 20], ['مياه', 'operating', 30],
      ['غاز', 'operating', 40], ['إنترنت', 'operating', 50], ['صيانة', 'operating', 60],
      ['مشتريات', 'operating', 70], ['نقل', 'operating', 80], ['مواصلات', 'operating', 90],
      ['تسويق', 'operating', 100], ['ضرائب', 'operating', 110], ['أكل ومشروبات', 'operating', 120],
      ['مصروف يومي', 'operating', 130], ['أخرى', 'operating', 999],
      ['رواتب', 'salary', 5], ['سحب شخصي', 'owner_withdrawal', 8],
    ];
    const seedCat = db.prepare('INSERT OR IGNORE INTO expense_categories (name, kind, sort) VALUES (?, ?, ?)');
    for (const [name, kind, sort] of DEFAULT_EXPENSE_CATEGORIES) seedCat.run(name, kind, sort);

    // محافظ التحويلات الافتراضية الخمس — الأصل يزرعها عند إنشاء الجدول
    // (Migration 83 — db/schema.js:5558). شاشة التحويلات ومطابقة رسائل
    // المحافظ تعتمد على وجودها من أول تشغيل.
    const twCount = db.prepare('SELECT COUNT(*) c FROM transfer_wallets').get().c;
    if (twCount === 0) {
      // الحدود الشهرية من ترحيل 85 عند الأصل (db/schema.js:5661):
      // المحفظة الإلكترونية 200,000 وانستاباي 400,000 والكاش بلا حد.
      // بلا زرعها كانت المحافظ الافتراضية بلا حد ولا «متبقٍ شهري».
      const seedTw = db.prepare(
        `INSERT INTO transfer_wallets (name, type, is_default, icon, sort_order, limit_monthly)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const [name, type, isDefault, icon, sort, limit] of [
        ['كاش التحويلات', 'cash', 1, 'banknote', 0, 0],
        ['فودافون كاش', 'mobile_wallet', 0, 'smartphone', 1, 200000],
        ['انستاباي', 'mobile_wallet', 0, 'smartphone', 2, 400000],
        ['اتصالات كاش', 'mobile_wallet', 0, 'smartphone', 3, 200000],
        ['أورنج كاش', 'mobile_wallet', 0, 'smartphone', 4, 200000],
      ]) seedTw.run(name, type, isDefault, icon, sort, limit);
    }
    // قواعد وُلدت قبل زرع الحدود: الافتراضية الخمس بحدّ صفر تُصلَح مرة
    // واحدة بعلامة — بعدها الصفر اختيار مستخدم («بلا حد») لا يُدهس.
    const twLimitMark = db.prepare(
      "SELECT value FROM settings WHERE branch_id = 0 AND key = 'transferWalletLimitsSeededV1'",
    ).get();
    if (!twLimitMark) {
      db.prepare(
        `UPDATE transfer_wallets
         SET limit_monthly = CASE WHEN name = 'انستاباي' THEN 400000 ELSE 200000 END
         WHERE type = 'mobile_wallet' AND COALESCE(limit_monthly, 0) = 0
           AND name IN ('فودافون كاش', 'انستاباي', 'اتصالات كاش', 'أورنج كاش')`,
      ).run();
      db.prepare(
        `INSERT OR IGNORE INTO settings (branch_id, key, value, category)
         VALUES (0, 'transferWalletLimitsSeededV1', '1', 'transfers')`,
      ).run();
    }

    // إعدادات عمولة التحويلات الافتراضية — الأصل يزرعها في الترحيل 56
    // (db/schema.js:4150). بلا زرعها: عمولة «انستاباي» تطلع 10 بدل 5،
    // وشاشة إعدادات التحويلات تفتح على حقول فاضية.
    const seedSetting = db.prepare(
      `INSERT OR IGNORE INTO settings (branch_id, key, value, category, description)
       VALUES (0, ?, ?, 'transfers', ?)`
    );
    for (const [key, value, desc] of [
      ['transferCommissionRate_vodafone_cash', '10', 'عمولة تحويل فودافون كاش (لكل 1000 ج.م)'],
      ['transferCommissionRate_etisalat_cash', '10', 'عمولة تحويل اتصالات كاش (لكل 1000 ج.م)'],
      ['transferCommissionRate_orange_cash', '10', 'عمولة تحويل اورنج كاش (لكل 1000 ج.م)'],
      ['transferCommissionRate_we_pay', '10', 'عمولة تحويل وي باي (لكل 1000 ج.م)'],
      ['transferCommissionRate_instapay', '5', 'عمولة تحويل انستاباي (لكل 1000 ج.م)'],
      ['transferCommissionRate_other', '10', 'عمولة تحويل أخرى (لكل 1000 ج.م)'],
      ['transferCommissionType', 'per_1000', 'نوع حساب العمولة: per_1000 أو percentage أو fixed'],
      ['transferEnabled', 'true', 'تفعيل خدمة التحويلات'],
    ]) seedSetting.run(key, value, desc);

    // شفاء قواعد وُلدت قبل زرع مخازن الرئيسي في first-setup: فرع الجهاز
    // موجود لكن بلا أي مخزن ⇒ تُزرع الأربعة الافتراضية. الصفر وحده هو
    // الشرط — حذف مخزن واحد قصدًا لا يُبعث من جديد عند كل إقلاع.
    // وأصناف فرعنا المسجّلة في مخزن فرع آخر (أرضية warehouse_id=1
    // القديمة) تُعاد لمخزن نوعها عندنا أو null، وإلا بقيت مختفية من
    // قائمة المخزن الرئيسي رغم أنها في فرعنا.
    try {
      const ctl = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
      const me = Number(ctl && ctl.branch_id) || 0;
      if (me > 0 && db.prepare('SELECT id FROM branches WHERE id = ?').get(me)) {
        const whCount = db.prepare(
          'SELECT COUNT(*) c FROM warehouses WHERE branch_id = ?').get(me).c;
        if (whCount === 0) {
          require('./branches').provisionBranchWarehouses(db, me);
        }
        for (const [table, type] of [
          ['devices', 'devices'], ['accessories', 'accessories'],
          ['repair_parts', 'repair_parts'],
        ]) {
          const main = db.prepare(
            `SELECT id FROM warehouses WHERE branch_id = ? AND type = ?
              AND COALESCE(is_storage_only, 0) = 0 AND COALESCE(is_active, 1) = 1
              ORDER BY id ASC LIMIT 1`).get(me, type);
          db.prepare(
            `UPDATE ${table} SET warehouse_id = ?
              WHERE branch_id = ? AND warehouse_id IS NOT NULL
                AND warehouse_id IN (SELECT id FROM warehouses WHERE branch_id <> ?)`
          ).run(main ? Number(main.id) : null, me, me);
        }
      }
    } catch (_e) { /* قاعدة قديمة بلا جداول الفروع — الإقلاع لا يقف هنا */ }

    return { seeded: before === 0 };
  }

  // ══════════════════════════════════════════════════════════════
  // الخطوة 1 — إنشاء صنف بسعر تكلفة وسعر بيع
  // ══════════════════════════════════════════════════════════════
  createItem({ name, category = 'عام', purchasePrice, salePrice, openingQty = 0 } = {}) {
    const itemName = reqString('name', name);
    const cost = reqNumber('purchasePrice', purchasePrice, { min: 0 });
    const price = reqNumber('salePrice', salePrice, { min: 0 });
    const qty = reqNumber('openingQty', openingQty, { min: 0 });

    return this._tx(() => {
      const db = this.conn;
      const ins = db.prepare(
        `INSERT INTO accessories
           (name, category, purchase_price, sale_price, sell_price, quantity, branch_id)
         VALUES (?, ?, ?, ?, ?, ?, 1)`
      ).run(itemName, String(category), cost, price, price, qty);

      const itemId = Number(ins.lastInsertRowid);

      // الحركة الافتتاحية — نفس نمط الأصل (db.js:26408)
      let movementId = null;
      if (qty > 0) {
        const mv = db.prepare(
          `INSERT INTO accessory_movements
             (accessory_id, type, quantity, quantity_before, quantity_after,
              unit_price, total_price, reference_type, notes, branch_id)
           VALUES (?, 'adjustment', ?, 0, ?, ?, ?, 'manual', 'كمية افتتاحية', 1)`
        ).run(itemId, qty, qty, cost, this._money(cost * qty));
        movementId = Number(mv.lastInsertRowid);
      }

      return { itemId, movementId, name: itemName, purchasePrice: cost, salePrice: price, quantity: qty };
    });
  }

  // ══════════════════════════════════════════════════════════════
  // الخطوة 2 — إدخال مخزون: كمية + حركة
  // ══════════════════════════════════════════════════════════════
  stockIn({ itemId, quantity, unitCost = null, notes = '' } = {}) {
    const id = reqNumber('itemId', itemId, { min: 1 });
    const qty = reqNumber('quantity', quantity, { min: 1, allowZero: false });

    return this._tx(() => {
      const db = this.conn;
      const item = db.prepare('SELECT id, name, purchase_price, quantity FROM accessories WHERE id = ?').get(id);
      if (!item) throw new NotFoundError('slice', `الصنف #${id}`);

      const cost = unitCost === null || unitCost === '' ? Number(item.purchase_price) : reqNumber('unitCost', unitCost, { min: 0 });
      const before = Number(item.quantity);
      const after = before + qty;

      db.prepare("UPDATE accessories SET quantity = quantity + ?, updated_at = datetime('now','localtime') WHERE id = ?").run(qty, id);

      // نفس نمط الأصل (db.js:26912): type='in'
      const mv = db.prepare(
        `INSERT INTO accessory_movements
           (accessory_id, type, quantity, quantity_before, quantity_after,
            unit_price, total_price, notes, branch_id)
         VALUES (?, 'in', ?, ?, ?, ?, ?, ?, 1)`
      ).run(id, qty, before, after, cost, this._money(cost * qty), String(notes || ''));

      return {
        itemId: id,
        movementId: Number(mv.lastInsertRowid),
        quantityBefore: before,
        quantityAfter: after,
        added: qty,
      };
    });
  }

  _nextInvoiceNumber() {
    // العدّاد مشترك مع المرتجع والجهاز — counters.js، لا نسخة ثالثة
    return nextInvoiceNumber(this.conn, { type: 'accessory_sale' });
  }

  /**
   * البيعة المسجَّلة بنفس رقم الفاتورة ونفس الصنف — إن وُجدت.
   * الأصل يفعل هذا بالحرف (db.js:27143) ليمنع خصمًا مزدوجًا عند إعادة المحاولة.
   */
  _findDuplicateSale(invoiceNumber, itemId) {
    return this.conn.prepare(
      `SELECT id, quantity, quantity_before, quantity_after, unit_price, total_price,
              invoice_number, accessory_id
         FROM accessory_movements
        WHERE invoice_number = ? AND accessory_id = ? AND type = 'sale'`
    ).get(invoiceNumber, itemId) || null;
  }

  // ══════════════════════════════════════════════════════════════
  // الخطوة 3 + 4 — فاتورة بيع: خصم مخزون + حركة تشير للفاتورة
  // الاثنان في معاملة واحدة: فاتورة بلا خصم ليست ناقصة، بل خاطئة.
  //
  // رقم الفاتورة يُحجز داخل نفس المعاملة، فالفشل بعده (أي فشل) يرجعه:
  // العدّاد لا يُحرق أبدًا.
  //
  // ولو جاء رقم فاتورة من الخارج (إعادة محاولة بعد شبكة متقطعة)، نتحقق أولًا
  // من عدم وجود بيعة مسجَّلة بنفس الرقم والصنف: نجاح بلا كتابة، لا خصم مزدوج.
  // ══════════════════════════════════════════════════════════════
  createSale({ itemId, quantity, unitPrice = null, customerName = '', clientId = null, paymentMethod = 'cash', walletId = null, invoiceNumber = null } = {}) {
    const id = reqNumber('itemId', itemId, { min: 1 });
    const qty = reqNumber('quantity', quantity, { min: 1, allowZero: false });
    const method = String(paymentMethod === null || paymentMethod === undefined || paymentMethod === ''
      ? 'cash'
      : paymentMethod).trim().toLowerCase();
    const walletType = walletTypeFor(method);   // النوع من طريقة الدفع، لا نص في موضع النداء

    const externalNumber = invoiceNumber === null || invoiceNumber === undefined || String(invoiceNumber).trim() === ''
      ? null
      : String(invoiceNumber).trim();

    return this._tx(() => {
      const db = this.conn;
      const item = db.prepare('SELECT id, name, sale_price, quantity FROM accessories WHERE id = ?').get(id);
      if (!item) throw new NotFoundError('slice', `الصنف #${id}`);

      // ── العميل: يُحلّ هنا لا في الشاشة ───────────────────────────
      // الحركة تحمل client_id (schema:349) ولقطة نصية client_name/
      // client_phone (schema:353) كما يفعل الأصل في بيع الجهاز
      // (db.js:7406). اللقطة تُكتب وقت البيع: تغيير اسم العميل بعدها
      // لا يعيد كتابة فاتورة مضت.
      let client = null;
      if (clientId !== null && clientId !== undefined && String(clientId).trim() !== '') {
        client = db.prepare('SELECT id, name, phone FROM clients WHERE id = ? AND is_active = 1').get(Number(clientId));
        if (!client) throw new NotFoundError('slice', `العميل #${clientId}`);
      }

      // منع التكرار قبل أي كتابة (db.js:27140-27147)
      if (externalNumber) {
        const dup = this._findDuplicateSale(externalNumber, id);
        if (dup) {
          const cash = db.prepare(
            "SELECT id FROM cash_ledger WHERE ref = ? AND kind = 'in' ORDER BY id LIMIT 1"
          ).get(`accessory_sale_${dup.id}`);
          return {
            duplicate: true,
            invoiceNumber: dup.invoice_number,
            saleId: Number(dup.id),
            itemId: id,
            quantity: Math.abs(Number(dup.quantity)),
            unitPrice: Number(dup.unit_price),
            total: Number(dup.total_price),
            quantityBefore: Number(dup.quantity_before),
            quantityAfter: Number(dup.quantity_after),
            cashEntryId: cash ? Number(cash.id) : null,
            cashAmount: Number(dup.total_price),
          };
        }
      }

      const price = unitPrice === null || unitPrice === '' ? Number(item.sale_price) : reqNumber('unitPrice', unitPrice, { min: 0 });
      const before = Number(item.quantity);

      // المحفظة تُحسم قبل أي كتابة: محفظة غير صالحة تُفشل البيع كله
      const cashWalletId = ensureWalletId(db, walletType, walletId);
      const dp = this.moneyDp();
      const drawerBefore = walletBalance(db, cashWalletId, dp);

      // خصم مشروط: لو المخزون نقص بين القراءة والكتابة، changes=0 فنرفض
      const dec = db.prepare(
        "UPDATE accessories SET quantity = quantity - ?, updated_at = datetime('now','localtime') WHERE id = ? AND quantity >= ?"
      ).run(qty, id, qty);
      if (dec.changes === 0) {
        throw new BackendError(
          CODES.INSUFFICIENT_STOCK,
          `الكمية المتاحة (${before}) أقل من المطلوبة (${qty})`,
          { itemId: id, available: before, requested: qty }
        );
      }

      const after = before - qty;
      const total = this._money(qty * price);
      // رقم خارجي يُستخدم كما هو (العميل يملكه)، وغير ذلك يُحجز من العدّاد
      const number = externalNumber || this._nextInvoiceNumber();

      // حركة البيع: quantity سالبة، وتربط الفاتورة برقمها (db.js:27166)
      const mv = db.prepare(
        `INSERT INTO accessory_movements
           (accessory_id, type, quantity, quantity_before, quantity_after,
            unit_price, total_price, paid_amount, discount, vat_amount, vat_rate,
            client_id, client_name, client_phone,
            payment_method, invoice_number, branch_id, created_at)
         VALUES (?, 'sale', ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, 1, datetime('now','localtime'))`
      ).run(
        id, -qty, before, after, price, total, total,
        client ? Number(client.id) : null,
        String(client ? client.name : (customerName || '')),
        client ? (client.phone || null) : null,
        method, number
      );

      const movementId = Number(mv.lastInsertRowid);

      // قيد الدرج — نفس مرجع الأصل (db.js:27269)، وعلى محفظة حقيقية
      const cash = db.prepare(
        `INSERT INTO cash_ledger
           (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
         VALUES ('in', ?, ?, ?, ?, ?, 1, datetime('now','localtime'))`
      ).run(total, `accessory_sale_${movementId}`, `بيع ${item.name} - ${qty} قطعة`, walletType, cashWalletId);

      const drawerAfter = walletBalance(db, cashWalletId, dp);

      return {
        duplicate: false,
        invoiceNumber: number,
        saleId: movementId,
        itemId: id,
        itemName: item.name,
        quantity: qty,
        unitPrice: price,
        total,
        clientId: client ? Number(client.id) : null,
        clientName: client ? client.name : null,
        quantityBefore: before,
        quantityAfter: after,
        cashEntryId: Number(cash.lastInsertRowid),
        cashAmount: total,
        walletType,
        walletId: cashWalletId,
        drawerBefore,
        drawerAfter,
      };
    });
  }

  // ══════════════════════════════════════════════════════════════
  // قراءات
  // ══════════════════════════════════════════════════════════════
  /**
   * POST accessory-sale (db.js:27072) — عقد الريندرر كاملًا في
   * sell-accessory.js: سعر/مدفوع صريحان، آجل، تقسيم محافظ، حجز
   * معلّق، تكرار فاتورة. `createSale` أعلاه يبقى لقناة IPC الداخلية.
   */
  accessorySaleRoute(payload, session) {
    return accessorySaleRoute(this.app, payload, session);
  }

  listItems() {
    return this.conn.prepare(
      'SELECT id, name, category, purchase_price AS purchasePrice, sale_price AS salePrice, quantity FROM accessories ORDER BY id'
    ).all();
  }

  getItem(itemId) {
    const row = this.conn.prepare(
      'SELECT id, name, category, purchase_price AS purchasePrice, sale_price AS salePrice, quantity FROM accessories WHERE id = ?'
    ).get(Number(itemId));
    if (!row) throw new NotFoundError('slice', `الصنف #${itemId}`);
    return row;
  }

  stock(itemId) {
    return Number(this.getItem(itemId).quantity);
  }

  movements(itemId) {
    return this.conn.prepare(
      `SELECT id, type, quantity, quantity_before AS quantityBefore, quantity_after AS quantityAfter,
              unit_price AS unitPrice, total_price AS totalPrice, invoice_number AS invoiceNumber,
              created_at AS createdAt
         FROM accessory_movements WHERE accessory_id = ? ORDER BY id`
    ).all(Number(itemId));
  }

  /** مجموع حركات صنف = رصيده على الرف. هذا ما يثبته t2. */
  movementSum(itemId) {
    const r = this.conn.prepare(
      'SELECT COALESCE(SUM(quantity), 0) s FROM accessory_movements WHERE accessory_id = ?'
    ).get(Number(itemId));
    return Number(r.s);
  }

  cashBalance() {
    const r = this.conn.prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b
         FROM cash_ledger WHERE wallet_type = 'cash'`
    ).get();
    return this._money(r.b);
  }

  /** تقرير المبيعات — يقرأ من القاعدة، لا من ذاكرة */
  salesReport() {
    const rows = this.conn.prepare(
      `SELECT m.id, m.invoice_number AS invoiceNumber, a.name AS itemName,
              -m.quantity AS quantity, m.unit_price AS unitPrice, m.total_price AS total,
              m.created_at AS createdAt
         FROM accessory_movements m
         JOIN accessories a ON a.id = m.accessory_id
        WHERE m.type = 'sale'
        ORDER BY m.id`
    ).all();
    const total = this._money(rows.reduce((s, r) => s + Number(r.total), 0));
    return { invoices: rows, count: rows.length, total };
  }

  /** حالة كاملة للواجهة في نداء واحد */
  state() {
    return {
      items: this.listItems(),
      cashBalance: this.cashBalance(),
      report: this.salesReport(),
      counter: this.conn.prepare(
        "SELECT prefix, padding, last_number FROM invoice_counters WHERE branch_id = 1 AND type = 'accessory_sale'"
      ).get() || null,
    };
  }
}

module.exports = { SliceBackend };
