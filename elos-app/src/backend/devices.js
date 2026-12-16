'use strict';

/**
 * الشريحة الرأسية الثالثة: جهاز يدخل، يُباع مرة واحدة، ويترك قيدًا نقديًا واحدًا.
 *
 * ═══════════════════════════════════════════════════════════════════
 * أي نموذج جهاز؟ **وحدة واحدة، لا كمية.**
 *
 * جدول `devices` يحمل الاثنين: `imei1`/`imei2` مع `status`، و`quantity`
 * بقيمة افتراضية 1. النموذجان لا يجتمعان. والأصل يستخدم **الوحدة الواحدة**
 * لبيع الهاتف، والدليل من الكود نفسه لا من التخمين:
 *
 *   db.js:7364-7366   البيع يتحقق من `dev.status !== 'in_stock'` ويرفض.
 *                     لا ذكر لـ`quantity` في أي شرط بيع.
 *   db.js:7434        البيع يكتب `UPDATE devices SET status='sold'`.
 *                     لا ينقص `quantity` أبدًا — لا في البيع ولا في الإرجاع.
 *   db.js:1998 و5044  قوائم نقطة البيع تفلتر بـ`status = 'in_stock'`،
 *                     لا بـ`quantity > 0`.
 *   db.js:7428        `cost_at_sale = dev.purchase_cost` — تكلفة واحدة للصف،
 *                     لا `× quantity`. لو كان النموذج كمّيًا لكانت التكلفة
 *                     الكلية مضروبة في الكمية.
 *   db.js:9890        الإرجاع يعيد `status='in_stock'`، ولا يزيد كمية.
 *
 * و`quantity` في الجدول عمود أُضيف لموديلات أخرى (آلات، قطع) وتُرك افتراضيًا
 * 1 لكل جهاز. هنا يُكتب صراحةً 1 عند الإدخال ويُقرأ للتحقق، ولا يُستخدم كعداد.
 * ═══════════════════════════════════════════════════════════════════
 *
 * ما يفعله هذا الملف، بلا زيادة:
 *   إدخال   → INSERT INTO devices (status='in_stock'، quantity=1)  db.js:5291
 *   بيع     → حارس status داخل المعاملة                            db.js:7364
 *             INSERT INTO sales(..., cost_at_sale)                 db.js:7406
 *             UPDATE devices SET status='sold'                     db.js:7434
 *             INSERT INTO cash_ledger(kind='in', ref='sale')       db.js:7507
 *   الترقيم → invoice_counters(type='sale', prefix='SAL-')         db/schema.js:798
 *
 * خارج النطاق صراحةً: موردون، فواتير شراء، استبدال، تقسيط، مرتجع جهاز،
 * ضريبة محسوبة من إعداد، عمولات، نقاط ولاء، short_code، أعمدة الآلات.
 */

const {
  BackendError,
  ValidationError,
  NotFoundError,
} = require('./errors');
const { moneyDp, roundMoney, isValidMoney, strictNum } = require('./money');
const { posInt, sanitizeText, reqStr, num } = require('./text');
const { normalizeBrand } = require('./brands');
const { autoSellPrice } = require('./auto-price');
const { normalizeBatteryCycles } = require('./battery-cycles');
const { machineFields } = require('./device-fields');
const { ownWarehouseId } = require('./own-warehouse');
const { normalizeLocation } = require('./item-location');
const { currentBranchId } = require('./settings');
const { ensureSku, materializeSkus, registerSqlFunctions } = require('./device-sku');
const { deviceHeldResponse } = require('./held-guard');
const { ensureWalletId, walletTypeFor } = require('./wallets');
const { withTransaction } = require('./tx');
const { nextInvoiceNumber } = require('./counters');
const { trackCostChange } = require('./inventory-revaluation');
const { sellRoute } = require('./sell-accessory');

/** أكواد الجهاز — معلنة هنا كأكواد المرتجع، لا تُضاف إلى errors.js */
const DEVICE_CODES = Object.freeze({
  NOT_IN_STOCK: 'E_DEVICE_NOT_IN_STOCK',
  INVALID_PRICE: 'E_DEVICE_INVALID_PRICE',
  CREDIT_NOT_SUPPORTED: 'E_DEVICE_CREDIT_NOT_SUPPORTED',
});

const CONDITIONS = ['new', 'like_new', 'used', 'faulty'];

/** تسمية الجهاز كما يبنيها الأصل: النوع - الموديل - السعة - اللون (db.js:7499) */
function deviceLabel(d) {
  return [d.type, d.model, d.storage, d.color].filter(Boolean).join(' - ') || 'جهاز';
}

class DeviceBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة الجهاز');
    this.app = db;
    // bulk-add returns skus via elos_sku_key; do not depend on the SKU
    // backend having been constructed first (batch10 cluster A).
    try { registerSqlFunctions(this.conn); } catch (_e) {}
  }

  /** HQ device? Original dup/barcode checks are global; on a non-HQ device
   *  that leaks/blocks on other branches' IMEIs/barcodes — scope to own
   *  branch there (security fix), keep HQ global as original. */
  _isHq() {
    try {
      const me = Number(currentBranchId(this.conn)) || 1;
      const row = this.conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(me);
      return Boolean(row && row.is_hq);
    } catch (_e) { return true; }
  }
  _dupScope() {
    return this._isHq() ? '' : ` AND branch_id = ${Number(currentBranchId(this.conn)) || 1}`;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _moneyDp() { return moneyDp(this.conn); }

  _money(x) { return roundMoney(x, this._moneyDp()); }

  // ══════════════════════════════════════════════════════════════════
  // الإدخال — جهاز واحد بحالته، لا كمية
  // ══════════════════════════════════════════════════════════════════

  /**
   * إدخال جهاز إلى المخزون. `status` و`quantity` لا يُمرَّران: الأول يبدأ
   * `in_stock` بالضرورة، والثاني 1 لأن الجهاز وحدة. تمريرهما كان سيجعل
   * الإدخال قادرًا على اختراع جهاز مباع — باب لا لزوم له.
   *
   * @param {object} p
   * @param {string} p.type
   * @param {string} p.model
   * @param {number} p.purchaseCost
   * @param {number} [p.expectedPrice]  السعر المتوقع للبيع
   * @param {string} [p.imei1] @param {string} [p.imei2]
   * @param {string} [p.condition]      'new' | 'like_new' | 'used' | 'faulty'
   */
  createDevice({
    type,
    model,
    storage = null,
    ram = null,
    color = null,
    condition = 'used',
    imei1 = null,
    imei2 = null,
    purchaseCost = 0,
    expectedPrice = 0,
    wholesalePrice = 0,
    ntraTax = 0,
    source = null,
    notes = null,
    batteryHealth = null,
    hasBox = 0,
    branchId = 1,
  } = {}) {
    const brand = String(type === undefined || type === null ? '' : type).trim();
    const name = String(model === undefined || model === null ? '' : model).trim();
    if (!brand) throw new ValidationError('devices', 'type', 'الحقل «type» مطلوب');
    if (!name) throw new ValidationError('devices', 'model', 'الحقل «model» مطلوب');

    const cond = String(condition || 'used').trim();
    if (!CONDITIONS.includes(cond)) {
      throw new ValidationError('devices', 'condition', `«condition» يجب أن يكون أحد: ${CONDITIONS.join(' · ')}`);
    }

    const cost = Number(purchaseCost);
    if (!Number.isFinite(cost) || cost < 0) {
      throw new ValidationError('devices', 'purchaseCost', '«purchaseCost» يجب أن يكون رقمًا لا يقل عن صفر');
    }

    const price = Number(expectedPrice);
    if (!Number.isFinite(price) || price < 0) {
      throw new ValidationError('devices', 'expectedPrice', '«expectedPrice» يجب أن يكون رقمًا لا يقل عن صفر');
    }

    return this._tx(() => {
      const res = this.conn.prepare(
        `INSERT INTO devices
           (type, model, storage, ram, color, condition, imei1, imei2,
            purchase_cost, expected_price, wholesale_price, ntra_tax,
            status, quantity, source, notes, battery_health, has_box,
            branch_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', 1, ?, ?, ?, ?, ?, datetime('now','localtime'))`
      ).run(
        brand, name,
        storage === null ? null : String(storage),
        ram === null ? null : String(ram),
        color === null ? null : String(color),
        cond,
        imei1 === null || String(imei1).trim() === '' ? null : String(imei1).trim(),
        imei2 === null || String(imei2).trim() === '' ? null : String(imei2).trim(),
        cost,
        price,
        Number(wholesalePrice) || 0,
        Number(ntraTax) || 0,
        source === null ? null : String(source),
        notes === null ? null : String(notes),
        batteryHealth === null || batteryHealth === '' ? null : Number(batteryHealth),
        hasBox ? 1 : 0,
        Number(branchId) || 1
      );

      const deviceId = Number(res.lastInsertRowid);
      const row = this.conn.prepare(
        'SELECT id, type, model, imei1, imei2, status, quantity, purchase_cost, expected_price FROM devices WHERE id = ?'
      ).get(deviceId);

      return {
        deviceId,
        type: row.type,
        model: row.model,
        imei1: row.imei1,
        imei2: row.imei2,
        status: row.status,
        quantity: Number(row.quantity),
        purchaseCost: Number(row.purchase_cost),
        expectedPrice: Number(row.expected_price),
      };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // البيع — وحدة واحدة، مرة واحدة
  // ══════════════════════════════════════════════════════════════════

  /**
   * بيع جهاز. الحارس على `status` **داخل** المعاملة، والكتابة نفسها مشروطة
   * بـ`status='in_stock'` — نفس مبدأ حارس المخزون في شريحة الإكسسوار:
   * القراءة وحدها ليست ضمانًا، والشرط في جملة الكتابة هو الضمان.
   *
   * @param {object} p
   * @param {number} p.deviceId
   * @param {number} p.sellPrice     سعر البيع قبل الخصم
   * @param {number} [p.discount]
   * @param {number} [p.paidNow]     غائب ⇒ الصافي كاملًا (نقدًا)
   * @param {number} [p.clientId]    اختياري — يُكتب كما هو، وقد يكون NULL
   * @param {string} [p.paymentMethod] 'cash' فقط في هذه الشريحة
   * @param {number} [p.walletId]
   */
  sellDevice({
    deviceId,
    sellPrice,
    discount = 0,
    paidNow = null,
    clientId = null,
    paymentMethod = 'cash',
    walletId = null,
  } = {}) {
    const id = Number(deviceId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError('devices', 'deviceId', 'الحقل «deviceId» مطلوب');
    }

    const price = Number(sellPrice);
    if (!Number.isFinite(price) || price <= 0) {
      throw new BackendError(
        DEVICE_CODES.INVALID_PRICE,
        `سعر بيع الجهاز يجب أن يكون أكبر من صفر (وصلك «${sellPrice}»)`,
        { deviceId: id, sellPrice }
      );
    }

    const disc = Number(discount === null || discount === undefined || discount === '' ? 0 : discount);
    if (!Number.isFinite(disc) || disc < 0) {
      throw new ValidationError('devices', 'discount', '«discount» يجب أن يكون رقمًا لا يقل عن صفر');
    }

    const dp = this._moneyDp();

    return this._tx(() => {
      const db = this.conn;

      // ── الجهاز، تحت قفل الكتابة ──────────────────────────────────
      const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
      if (!dev) throw new NotFoundError('devices', `الجهاز #${id}`);

      if (dev.status !== 'in_stock') {
        throw new BackendError(
          DEVICE_CODES.NOT_IN_STOCK,
          `الجهاز #${id} ليس في المخزون (حالته «${dev.status}») — لا يمكن بيعه`,
          { deviceId: id, status: dev.status }
        );
      }

      const net = roundMoney(price - disc, dp);
      if (!(net > 0)) {
        throw new BackendError(
          DEVICE_CODES.INVALID_PRICE,
          `الصافي بعد الخصم يجب أن يكون أكبر من صفر (السعر ${price} · الخصم ${disc})`,
          { deviceId: id, sellPrice: price, discount: disc, net }
        );
      }

      // ── المدفوع: نقدًا وكاملًا. الآجل خارج هذه الشريحة ────────────
      // الأصل يرفض بيعًا فيه باقٍ بلا عميل (db.js:7356) ويسمح بالآجل عبر
      // deferred/installment. هنا لا آجل أصلًا، فالمدفوع أقل من الصافي رفض.
      const paid = paidNow === null || paidNow === undefined || String(paidNow).trim() === ''
        ? net
        : Number(paidNow);
      if (!Number.isFinite(paid)) {
        throw new ValidationError('devices', 'paidNow', '«paidNow» يجب أن يكون رقمًا');
      }
      if (paid < net) {
        throw new BackendError(
          DEVICE_CODES.CREDIT_NOT_SUPPORTED,
          `المدفوع (${paid}) أقل من الصافي (${net}) — البيع الآجل غير مدعوم بعد`,
          { deviceId: id, paid, net, due: roundMoney(net - paid, dp) }
        );
      }

      const walletType = walletTypeFor(paymentMethod || 'cash');
      const wallet = ensureWalletId(db, walletType, walletId);

      // ── العميل: يُحلّ هنا، لا رقم حرّ يعبر من الشاشة ──────────────
      // نفس قاعدة createSale في slice.js:212-215: العميل يُقرأ من دليل
      // العملاء (و`is_active = 1`)، ويُرفض إن لم يوجد. الأصل يسمح بالآجل
      // لعميل مسجّل فقط (db.js:7356)، والقيد نفسه يمنع client_id معلّقًا.
      let client = null;
      if (clientId !== null && clientId !== undefined && String(clientId).trim() !== '') {
        client = db
          .prepare('SELECT id, name, phone FROM clients WHERE id = ? AND is_active = 1')
          .get(Number(clientId));
        if (!client) throw new NotFoundError('devices', `العميل #${clientId}`);
      }

      // ── رقم الفاتورة: داخل المعاملة، فلا يُحرق عند الفشل ──────────
      const invoiceNumber = nextInvoiceNumber(db, {
        type: 'sale',
        prefix: 'SAL-',
        padding: 6,
        createIfMissing: true,
      });

      // ── لقطة التكلفة (db.js:7428) ────────────────────────────────
      // لا تُقرأ لاحقًا من `devices`: تغيير تكلفة الشراء بعد البيع لا يجوز
      // أن يحرّك ربح بيعة مضت.
      const costAtSale = dev.purchase_cost === null || dev.purchase_cost === undefined
        ? null
        : Number(dev.purchase_cost);

      // الضريبة: الأصل يحسبها من vatConfig (db.js:497-505)؛ لا إعداد ضريبة
      // في هذه الشريحة، فتُكتب صفرًا صراحةً لا افتراضيًا في المخطط.
      const vatAmount = 0;
      const vatRate = 0;

      const sale = db.prepare(
        `INSERT INTO sales
           (device_id, sell_price, discount, paid_now, invoice_number, client_id,
            cost_at_sale, vat_amount, vat_rate, payment_method, status, branch_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, datetime('now','localtime'))`
      ).run(
        dev.id,
        price,
        disc,
        paid,
        invoiceNumber,
        client ? Number(client.id) : null,
        costAtSale,
        vatAmount,
        vatRate,
        String(paymentMethod || 'cash'),
        Number(dev.branch_id) || 1
      );

      const saleId = Number(sale.lastInsertRowid);

      // ── الكتابة المشروطة: status داخل جملة UPDATE ─────────────────
      // لو تغيّرت الحالة بين القراءة والكتابة (لا يحدث داخل IMMEDIATE، لكن
      // الشرط هو الضمان لا القراءة)، فلا صف يتغير ⇒ نتراجع كاملين.
      const upd = db.prepare(
        "UPDATE devices SET status = 'sold', updated_at = datetime('now','localtime') WHERE id = ? AND status = 'in_stock'"
      ).run(dev.id);
      if (Number(upd.changes) !== 1) {
        throw new BackendError(
          DEVICE_CODES.NOT_IN_STOCK,
          `الجهاز #${dev.id} تغيّرت حالته أثناء البيع — لم يُكتب شيء`,
          { deviceId: dev.id, changes: Number(upd.changes) }
        );
      }

      // ── الدرج: ref='sale' حرفيًا (db.js:7507) ─────────────────────
      // الملاحظة تسمّي رقم صف البيعة لا رقم الفاتورة، كما يفعل الأصل
      // (db.js:7543): `بيع <label> (<method>) - فاتورة#<saleId>`.
      const cash = db.prepare(
        `INSERT INTO cash_ledger
           (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
         VALUES ('in', ?, 'sale', ?, ?, ?, ?, datetime('now','localtime'))`
      ).run(
        paid,
        `بيع ${deviceLabel(dev)} (${paymentMethod || 'cash'}) - فاتورة#${saleId}`,
        walletType,
        wallet,
        Number(dev.branch_id) || 1
      );

      return {
        saleId,
        invoiceNumber,
        deviceId: Number(dev.id),
        label: deviceLabel(dev),
        sellPrice: price,
        discount: disc,
        net,
        paid,
        due: roundMoney(net - paid, dp),
        vatAmount,
        vatRate,
        costAtSale,
        // ربح البيعة كما تحسبه تقارير الأصل (db.js:6268) — باللقطة لا بالحال
        profit: roundMoney(net - vatAmount - (costAtSale || 0), dp),
        paymentMethod: String(paymentMethod || 'cash'),
        walletType,
        walletId: wallet,
        cashEntryId: Number(cash.lastInsertRowid),
        deviceStatus: 'sold',
        clientId: client ? Number(client.id) : null,
        clientName: client ? client.name : null,
      };
    });
  }

  /**
   * الأجهزة المتاحة للبيع — قراءة فقط، لشاشة البيع.
   *
   * الشاشة تحتاج قائمة تختار منها؛ البديل كان كتابة معرّف الجهاز بيد
   * الكاشير، وهو باب خطأ لا باب بيع. السعر المعروض `sale_price` وإن كان
   * صفرًا فـ`expected_price` — نفس ما يبدأ به الأصل (db.js:7499).
   */
  /**
   * POST sell (db.js:7309) — عقد الريندرر كاملًا في sell-accessory.js:
   * آجل/جزئي، خصم/رسوم/ضريبة، تقسيم محافظ، رقم فاتورة المنادي،
   * عمولة/ولاء/دفتر مورد. `sellDevice` أعلاه يبقى لقناة IPC الداخلية.
   */
  sellRoute(payload, session) {
    return sellRoute(this.conn, payload, session);
  }

  listInStock() {
    const rows = this.conn.prepare(
      `SELECT id, type, model, storage, color, condition, imei1, sale_price, expected_price
         FROM devices WHERE status = 'in_stock' ORDER BY id`
    ).all();

    return rows.map((row) => ({
      deviceId: Number(row.id),
      label: deviceLabel(row),
      condition: row.condition,
      imei1: row.imei1,
      salePrice: Number(row.sale_price) > 0 ? Number(row.sale_price) : Number(row.expected_price),
    }));
  }

  /** الجهاز كما هو الآن — قراءة فقط، للحكم على الحالة لا لكتابتها. */
  getDevice(deviceId) {
    const id = Number(deviceId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError('devices', 'deviceId', 'الحقل «deviceId» مطلوب');
    }
    const row = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(id);
    if (!row) throw new NotFoundError('devices', `الجهاز #${id}`);
    return {
      deviceId: Number(row.id),
      type: row.type,
      model: row.model,
      storage: row.storage,
      color: row.color,
      imei1: row.imei1,
      imei2: row.imei2,
      status: row.status,
      quantity: Number(row.quantity),
      purchaseCost: Number(row.purchase_cost),
      expectedPrice: Number(row.expected_price),
      // الحقول التي تعرضها شاشتهم في جدول المخزون (`condition` عمود ظاهر)،
      // وكان غيابها يُطبع «UNDEFINED» في الخلية. تُقرأ من نفس الصفّ.
      condition: row.condition,
      ram: row.ram,
      batteryHealth: row.battery_health,
      warehouseId: row.warehouse_id,
      createdAt: row.created_at,
      label: deviceLabel(row),
    };
  }

  /**
   * GET /devices/:id — db.js:5420.
   *
   * يعيد الصفّ **بأسماء أعمدة القاعدة** (`{ device }`) لا بالشكل المعياري:
   * شاشتهم تقرأ `device.short_code` و`device.purchase_cost` وأمثالهما،
   * فتحويل الأسماء هنا كان سيُرجع undefined في كل خلية.
   */
  deviceRow(deviceId) {
    const id = posInt(deviceId, 'رقم الجهاز غير صحيح', 'deviceId');
    const device = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(id);
    if (!device) throw new NotFoundError('devices', `الجهاز #${id}`);
    return { device };
  }

  /**
   * PATCH /devices/:id — db.js:5430. الحقل الوحيد القابل للتعديل: `short_code`.
   *
   * وأي حقل آخر في الجسم **يُتجاهل بلا خطأ** — هذه دلالة الأصل بالضبط
   * (`if (p.short_code !== undefined)`)، لا نقص فيها. وإرجاع 400 لحقل زائد
   * كان سيختلف عن الأصل ويقطع شاشة ترسل الجسم كاملًا.
   */
  updateShortCode(deviceId, payload = {}) {
    const id = posInt(deviceId, 'رقم الجهاز غير صحيح', 'deviceId');
    const exists = this.conn.prepare('SELECT 1 FROM devices WHERE id = ?').get(id);
    if (!exists) throw new NotFoundError('devices', `الجهاز #${id}`);

    const p = payload || {};
    if (p.short_code !== undefined) {
      this.conn.prepare(
        "UPDATE devices SET short_code = ?, updated_at = datetime('now','localtime') WHERE id = ?"
      ).run(p.short_code, id);
    }

    const device = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(id);
    return { success: true, device };
  }

  /**
   * POST /devices/:id/scrap — db.js:5457 · تعليم جهاز تالف/هالك.
   *
   * المبدأ (مكتوب عندهم): خصم من المخزون فقط + سجل توثيقي في `damaged_items`.
   * **لا حركة خزينة** — التلف ليس نقدًا خرج؛ رأس المال ينقص تلقائيًا بقيمة
   * التكلفة. ولو سُجّل مصروفًا لصار الحساب مزدوجًا.
   *
   * والحالات المرفوضة ثلاث: مباع (400)، معلَّم تالفًا بالفعل (400)، ومحجوز
   * لفاتورة معلّقة (409 من الحارس — وإلا صارت الفاتورة على الهواء).
   *
   * @returns {{ok:true, loss:number}}
   */
  scrapDevice(deviceId, payload = {}, actor = {}) {
    const id = posInt(deviceId, 'رقم الجهاز غير صحيح', 'deviceId');
    const p = payload || {};

    const device = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(id);
    if (!device) throw new NotFoundError('devices', `الجهاز #${id}`);
    if (device.status === 'sold') {
      throw new BackendError('E_INVALID_INPUT', 'لا يمكن تعليم جهاز مباع كتالف', { status: 400 });
    }
    if (device.status === 'scrapped') {
      throw new BackendError('E_INVALID_INPUT', 'الجهاز معلّم تالف بالفعل', { status: 400 });
    }
    if (device.status === 'reserved') {
      const held = deviceHeldResponse(this.conn, device);
      if (held) throw new BackendError('E_CONFLICT', held.body.error, held.body);
    }

    const reason = p.reason ? sanitizeText(p.reason, 200) : null;
    const cost = Number(device.purchase_cost || 0);
    const name = [device.type, device.model, device.storage].filter(Boolean).join(' ') || `جهاز #${id}`;
    const username = actor.username || 'system';

    this._tx(() => {
      this.conn.prepare(`UPDATE devices SET status='scrapped', updated_at=datetime('now','localtime'),
                  notes = TRIM(COALESCE(notes,'') || ?) WHERE id=?`)
        .run(`\n🗑️ تالف/هالك${reason ? ` - ${reason}` : ''}`, id);
      this.conn.prepare(`INSERT INTO damaged_items (item_type, item_id, item_name, qty, unit_cost, total_loss, reason, warehouse_id, created_by)
                  VALUES ('device', ?, ?, 1, ?, ?, ?, ?, ?)`)
        .run(id, name, cost, cost, reason, device.warehouse_id || null, username);
    });

    this._audit('DEVICE_SCRAPPED', { device_id: id, loss: cost, reason }, actor.userId);
    return { ok: true, loss: cost };
  }

  /**
   * POST /devices/average-prices — db.js:11068 · توحيد تكلفة/سعر مجموعة أجهزة.
   *
   * المبدأ: التعديل **جماعي وذرّي على المتاح وحده**. جهاز واحد غير `in_stock`
   * يرفض الدفعة كلها (400) ولا يُعدَّل شيء — لا تعديل جزئي يترك نصف المجموعة
   * بسعر ونصفها بآخر.
   *
   * 📉 تغيير التكلفة يمرّ من `trackCostChange` فيُسجَّل في
   * `inventory_cost_changes` ببند «تغيير أسعار المخزون» — لا كتابة مباشرة،
   * وإلا اختفى أثر إعادة التقييم من الموقف.
   *
   * فرق معلن واحد: الأصل يقرأ `p.avg_cost !== null`، فمفتاح **غائب** يصير
   * `NaN` ويُكتب في العمود. هنا الغائب = «لا تمسّ»، والقيمة غير الرقمية 400
   * صريحة. شاشتهم ترسل المفتاحين دائمًا (أحدهما `null`) فلا يتغيّر سلوكها.
   *
   * @returns {{success:true, updated:number, avg_cost:number|null, avg_price:number|null}}
   */
  averagePrices(payload = {}, actor = {}) {
    const p = payload || {};
    const deviceIds = p.device_ids;
    // Original quirks replicated (db.js:11099): validation returns HTTP 200
    // {success:false} (their json(obj, 400) ignores the status), and a
    // missing/non-numeric avg becomes NaN -> NULL constraint 500.
    if (!Array.isArray(deviceIds) || deviceIds.length < 2) {
      return { success: false, error: 'يجب تحديد جهازين على الأقل' };
    }
    const avgCost = p.avg_cost !== null ? Number(p.avg_cost) : null;
    const avgPrice = p.avg_price !== null ? Number(p.avg_price) : null;
    if (avgCost === null && avgPrice === null) {
      return { success: false, error: 'يجب تحديد قيمة واحدة على الأقل للتوحيد' };
    }
    const placeholders = deviceIds.map(() => '?').join(',');
    const rows = this.conn.prepare(`SELECT id, model, status FROM devices WHERE id IN (${placeholders})`).all(...deviceIds);
    if (rows.length !== deviceIds.length) {
      return { success: false, error: 'بعض الأجهزة غير موجودة' };
    }
    const unavailable = rows.filter((d) => d.status !== 'in_stock');
    if (unavailable.length > 0) {
      return { success: false, error: `${unavailable.length} جهاز غير متاح للتعديل (مباع أو محجوز)` };
    }
    const updates = [];
    const values = [];
    if (avgCost !== null) { updates.push('purchase_cost = ?'); values.push(avgCost); }
    if (avgPrice !== null) { updates.push('expected_price = ?'); values.push(avgPrice); }
    updates.push("updated_at = datetime('now', 'localtime')");
    const branchId = Number(currentBranchId(this.conn)) || 1;
    const stmt = this.conn.prepare(
      `UPDATE devices SET ${updates.join(', ')} WHERE id IN (${placeholders}) AND branch_id = ?`
    );
    const result = this._tx(() => trackCostChange(
      this.conn,
      { type: 'device', ids: deviceIds, source: 'average', user: actor.username || 'system' },
      () => stmt.run(...values, ...deviceIds, branchId)
    ));
    this._audit('DEVICES_PRICES_AVERAGED', {
      device_ids: deviceIds, avg_cost: avgCost, avg_price: avgPrice, updated: result.changes,
    }, actor.userId);
    return { success: true, updated: result.changes, avg_cost: avgCost, avg_price: avgPrice };
  }

  /**
   * POST /archive-device — db.js:10000 · أرشفة جهاز **مباع**.
   *
   * الأرشفة إخفاء من المخزون مع **بقاء** التاريخ المالي: الجهاز المباع لا
   * يُحذف (البيعة تشير إليه)، ولا يبقى في القائمة. لهذا الشرط الوحيد
   * `status === 'sold'` — أي حالة أخرى تُرفض 400.
   *
   * ورسالتا الخطأ **حرفيتان من الأصل** (`device_not_found` ·
   * `only_sold_can_be_archived`) لا مترجمتين: عميل خارجي قد يقرأهما كرمز.
   * الحالة تأتي من الكود (`E_NOT_FOUND` ⇒ 404) لا من نصّ الرسالة.
   *
   * `updated_at = COALESCE(updated_at, …)` كما عندهم: لا نطمس وقت تعديل
   * حقيقي، ونملأ الفراغ فقط.
   */
  archiveDevice(deviceId) {
    const id = posInt(deviceId, 'invalid_id', 'deviceId');
    const dev = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(id);
    if (!dev) throw new BackendError('E_NOT_FOUND', 'device_not_found', { status: 404 });
    if (dev.status !== 'sold') {
      throw new BackendError('E_INVALID_INPUT', 'only_sold_can_be_archived', { status: 400 });
    }

    this.conn.prepare(
      `UPDATE devices SET status = 'archived',
              updated_at = COALESCE(updated_at, datetime('now','localtime'))
        WHERE id = ?`
    ).run(id);

    return { ok: true };
  }

  /**
   * POST /inventory-add — db.js:10413 · إضافة جهاز من شاشة المخزن.
   *
   * عقد مختلف عن `createDevice` أعلاه، لا نسخة منه:
   *   · **باركود**: يدوي يُرفض إن تكرّر (400)، وإلا يُولَّد من مسلسل
   *     000001–499999. التسلسل يستثني `DV%` ويقصّ عند 499999.
   *   · **IMEI مكرر ⇒ 409** مع اسم الموديل، ويُستثنى المباع/المؤرشف/التالف/
   *     المرتجع (إعادة شراء مشروعة). و`IMEI 1 == IMEI 2` ⇒ 400.
   *   · **السعر**: `autoSellPrice` يملأ الفارغ/الصفر من التكلفة بالنسبة.
   *   · **دورات الشحن**: أبل المستعمل وحده، غير ذلك NULL.
   *   · **المخزن**: `ownWarehouseId` — فرع الجهاز لا نطاق الرؤية.
   *
   * لماذا الإضافتان لا واحدة: `createDevice` يبدأ `in_stock` دائمًا ولا
   * يقبل `status`، وهذه تقبل `status` من الجسم (`p.status`) كما عندهم —
   * فدمجهما كان سيُدخل حالةً مخترعة إلى مسار البيع.
   *
   * @param {object} p جسم الطلب كما ترسله الشاشة (أسماء لقطة الشاشة)
   * @param {{userId?:number}} actor
   */
  addFromInventoryForm(p, actor = {}) {
    const src = p || {};
    const type = normalizeBrand(reqStr(src.type, 'نوع الجهاز مطلوب', 'type'));
    const model = reqStr(src.model, 'الموديل مطلوب', 'model');
    const purchaseCost = num(src.purchase_cost, 0);
    // 🛡️ Audit-A: تكلفة/أسعار سالبة كانت تدخل المخزون وتفسد الربح.
    for (const f of ['purchase_cost', 'expected_price', 'selling_price', 'wholesale_price', 'ntra_tax']) {
      if (src[f] !== undefined && src[f] !== null && src[f] !== '' && !isValidMoney(src[f])) {
        throw new BackendError('E_INVALID_INPUT', 'سعر أو تكلفة الجهاز غير صالحة', { status: 400 });
      }
    }
    // فاضي/صفر + التسعير التلقائي شغّال ⇒ من التكلفة بالنسبة
    const expectedPrice = autoSellPrice(this.conn, 'devices', purchaseCost, num(src.selling_price || src.expected_price, 0));
    const wholesalePrice = num(src.wholesale_price, 0);
    const ntraTax = num(src.ntra_tax, 0);
    const storage = String(src.storage || '').trim();
    const ram = String(src.ram || '').trim();
    const condition = src.condition || 'used';
    const imei1 = String(src.imei1 || '').trim();
    const imei2 = String(src.imei2 || '').trim();
    const color = String(src.color || '').trim();
    const batteryHealth = num(src.battery_health, 0);
    const batteryCycles = normalizeBatteryCycles(src.battery_cycles, type, condition);
    const hasBox = src.has_box === 'with_box' || src.has_box === true || src.has_box === 1 ? 1 : 0;
    const box = src.box === 'with_box' ? 1 : 0;
    const finalHasBox = hasBox || box;
    const status = src.status || 'in_stock';
    if (!['in_stock', 'reserved', 'damaged', 'maintenance'].includes(status)) {
      throw new BackendError('E_INVALID_INPUT', 'حالة الجهاز غير صحيحة', { status: 400 });
    }
    if (src.supplier_id !== undefined && src.supplier_id !== null && src.supplier_id !== ''
        && !(Number.isInteger(Number(src.supplier_id)) && Number(src.supplier_id) > 0
          && /^[0-9]+$/.test(String(src.supplier_id).trim()))) {
      throw new BackendError('E_INVALID_INPUT', 'معرف المورد غير صحيح', { status: 400 });
    }
    // الافتراضي 'manual' لا 'purchase': الإضافة اليدوية ليست فاتورة مورد،
    // واسم المورّد/الزبون في `source_name`.
    const source = String(src.source || 'manual').trim() || 'manual';
    const sourceName = String(src.source_name || '').trim() || null;
    const supplierId = src.supplier_id ? Number(src.supplier_id) : null;
    const notes = String(src.notes || '').trim();
    const location = normalizeLocation(src.location);
    const warehouseId = ownWarehouseId(this.conn, src.warehouse_id, 'devices');

    if (imei1 && imei2 && imei1 === imei2) {
      throw new BackendError('E_INVALID_INPUT', 'IMEI 1 و IMEI 2 متطابقين — راجع الأرقام', { status: 400 });
    }
    // الحالات التي يجوز فيها تكرار IMEI: إعادة شراء جهاز خرج من المخزون.
    // Violent-audit: IMEI بحالة أحرف مختلفة كان يمرّ كجهاز ثانٍ.
    const dupSql = `SELECT id, model FROM devices
                     WHERE (imei1 = ? COLLATE NOCASE OR imei2 = ? COLLATE NOCASE)
                       AND status NOT IN ('sold','archived','scrapped','returned')${this._dupScope()}`;
    if (imei1) {
      const dup1 = this.conn.prepare(dupSql).get(imei1, imei1);
      if (dup1) {
        throw new BackendError('E_CONFLICT', `IMEI موجود بالفعل في المخزون: ${imei1} (${dup1.model})`, { status: 409 });
      }
    }
    if (imei2) {
      const dup2 = this.conn.prepare(dupSql).get(imei2, imei2);
      if (dup2) {
        throw new BackendError('E_CONFLICT', `IMEI موجود بالفعل في المخزون: ${imei2} (${dup2.model})`, { status: 409 });
      }
    }

    let shortCode = String(src.short_code || '').trim();
    if (shortCode) {
      if (this.conn.prepare(`SELECT id FROM devices WHERE short_code = ?${this._dupScope()}`).get(shortCode)) {
        throw new BackendError('E_INVALID_INPUT', `الباركود ${shortCode} موجود مسبقاً`, { status: 400 });
      }
    } else {
      // مسلسل الأجهزة: 000001–499999، ولا يلمس باركودات `DV%` القديمة.
      const last = this.conn.prepare(`
        SELECT MAX(CAST(short_code AS INTEGER)) AS max_code
        FROM devices
        WHERE short_code IS NOT NULL AND short_code != '' AND short_code NOT LIKE 'DV%'
          AND CAST(short_code AS INTEGER) >= 1 AND CAST(short_code AS INTEGER) < 500000
      `).get();
      let next = (last && last.max_code ? Number(last.max_code) : 0) + 1;
      if (next < 1) next = 1;
      if (next >= 500000) next = 499999;
      shortCode = String(next).padStart(6, '0');
    }

    const machine = machineFields(src);
    const branchId = Number(currentBranchId(this.conn)) || 1;

    const res = this.conn.prepare(`
      INSERT INTO devices(
        type, model, storage, ram, condition, color,
        imei1, imei2, purchase_cost, expected_price, wholesale_price, ntra_tax,
        status, battery_health, battery_cycles, has_box, source, source_name, supplier_id,
        notes, warehouse_id, short_code,
        machine_category, thread_count, power_type, needle_type, motor_condition, location,
        branch_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      type, model, storage, ram, condition, color,
      imei1, imei2, purchaseCost, expectedPrice, wholesalePrice, ntraTax,
      status, batteryHealth, batteryCycles, finalHasBox, source, sourceName, supplierId,
      notes, warehouseId, shortCode,
      machine.machine_category, machine.thread_count, machine.power_type,
      machine.needle_type, machine.motor_condition, location,
      branchId
    );

    const id = Number(res.lastInsertRowid);
    this._audit('DEVICE_ADDED', { deviceId: id, type, model, cost: purchaseCost, short_code: shortCode }, actor.userId);

    return { success: true, id, short_code: shortCode };
  }

  /**
   * أصناف الأجهزة المُضافة — `skusOfDevices` عندهم (`db.js:776`).
   *
   * التجميع بمفتاح `elos_sku_key` لا بـ`model`: نفس الموديل بسعة مختلفة صنف
   * آخر. والسعر المختار هو سعر **أحدث** صف في المجموعة (`d.id > g.last`)،
   * لأنه أحدث ما أُدخل فعلًا.
   *
   * و`ensureSku` تُنشئ كود الملصق إن غاب — فالشاشة تقدر تطبع ملصقًا فورًا
   * بعد الإضافة بدل انتظار جولة تجميع لاحقة.
   */
  _skusOfDevices(ids) {
    const out = new Map();
    if (!ids || !ids.length) return [];

    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      this.conn.prepare(`
        SELECT id, type, model, storage, ram, condition, expected_price,
               elos_sku_key(type, model, storage, ram, condition) AS k
        FROM devices WHERE id IN (${chunk.map(() => '?').join(',')})
      `).all(...chunk).forEach((d) => {
        const g = out.get(d.k) || { sample: d, count: 0, price: 0, last: 0 };
        g.count += 1;
        if (d.id > g.last) { g.last = d.id; g.price = Number(d.expected_price) || 0; }
        out.set(d.k, g);
      });
    }

    const has = this.conn.prepare('SELECT 1 FROM device_skus WHERE sku_key = ?');
    if ([...out.keys()].some((k) => !has.get(k))) materializeSkus(this.conn);

    return [...out.entries()].map(([k, g]) => {
      const rec = ensureSku(this.conn, k, g.sample);
      return {
        sku_key: k, code: rec.code, type: rec.type, model: rec.model, storage: rec.storage,
        ram: rec.ram, condition: rec.condition, count: g.count, price: g.price,
      };
    });
  }

  /**
   * POST /inventory-bulk-add — db.js:10524 · إضافة دفعة أجهزة.
   *
   * ثلاث قواعد لا تُرى من الشكل:
   *   · **الإضافة بالعدد**: `common.quantity` صفوف بلا IMEI (حتى 500) تأخذ
   *     «لون الكل»؛ الصفوف المفصّلة تُضاف قبلها. والسقف الكلي 1000.
   *   · **قيمة الصف تغلب المشتركة** في كل خانة (النوع/الموديل/السعة/الرام/
   *     التكلفة/السعر/البطارية/الدورات/خانات الماكينة/المكان). هذا ما يجعل
   *     وضع «موديلات مختلفة» يعمل بلا مسار ثانٍ.
   *   · **`atomic`**: أي صف مرفوض يُلغي الدفعة كلها (409 مع أول خمسة أخطاء)،
   *     وإلا يُضاف ما نجح ويُعاد المرفوض في `errors`.
   *
   * وسجل الشراء يُكتب **للشراء وحده**: `supplier_id` موجود أو المصدر
   * `bulk_fast`/`purchase`، وبلا `skip_purchase_record`. الإضافة من المخزن
   * ليست معاملة شرائية، وتسجيلها كان سيضخّم تقارير المشتريات ومستحقات
   * الموردين — وصفحة التوريد تسجّل توريدها بنفسها بـ`purchase-add`.
   */
  bulkAddFromInventoryForm(p, actor = {}) {
    const src = p || {};
    const common = src.common || {};
    const QTY_MAX = 500;

    const qtyNoImei = Math.max(0, parseInt(common.quantity, 10) || 0);
    if (qtyNoImei > QTY_MAX) {
      throw new BackendError('E_INVALID_INPUT', `أقصى عدد في المرة الواحدة ${QTY_MAX} جهاز`, { status: 400 });
    }
    const qtyColor = String(common.color || '').trim();
    const devices = [
      ...(src.devices || []),
      ...Array.from({ length: qtyNoImei }, () => (qtyColor ? { color: qtyColor } : {})),
    ];
    if (devices.length > 1000) {
      throw new BackendError('E_INVALID_INPUT', 'أقصى 1000 جهاز في المرة الواحدة', { status: 400 });
    }
    const atomic = src.atomic === true;

    if (!common.type) throw new BackendError('E_INVALID_INPUT', 'نوع الجهاز مطلوب', { status: 400 });
    if (!common.model) throw new BackendError('E_INVALID_INPUT', 'الموديل مطلوب', { status: 400 });
    if (!devices.length) throw new BackendError('E_INVALID_INPUT', 'يجب إضافة جهاز واحد على الأقل', { status: 400 });

    const type = String(common.type).trim();
    const model = String(common.model).trim();
    const storage = String(common.storage || '').trim();
    const ram = String(common.ram || '').trim();
    const condition = common.condition || 'used';
    const hasBox = common.has_box === 'with_box' || common.has_box === true ? 1 : 0;
    const purchaseCost = num(common.purchase_cost, 0);
    const expectedPrice = num(common.expected_price, 0);
    const wholesalePrice = num(common.wholesale_price, 0);
    const ntraTax = num(common.ntra_tax, 0);
    const batteryHealth = num(common.battery_health, 0);
    const warehouseId = ownWarehouseId(this.conn, common.warehouse_id, 'devices');
    const source = common.source || 'bulk_add';
    const sourceName = String(common.source_name || common.party_name || '').trim() || null;
    const bulkSupplierId = common.supplier_id ? Number(common.supplier_id) : null;
    const notes = String(common.notes || '').trim();
    const branchId = Number(currentBranchId(this.conn)) || 1;
    const commonMachine = machineFields(common);

    const last = this.conn.prepare(`
      SELECT MAX(CAST(short_code AS INTEGER)) AS max_code
      FROM devices
      WHERE short_code IS NOT NULL AND short_code != '' AND short_code NOT LIKE 'DV%'
        AND CAST(short_code AS INTEGER) >= 1 AND CAST(short_code AS INTEGER) < 500000
    `).get();
    let nextNumber = (last && last.max_code ? Number(last.max_code) : 0) + 1;
    if (nextNumber < 1) nextNumber = 1;

    const results = [];
    const errors = [];

    const runBatch = () => {
      for (let i = 0; i < devices.length; i += 1) {
        const dev = devices[i];
        const imei1 = String(dev.imei1 || '').trim();
        const imei2 = String(dev.imei2 || '').trim();
        const color = String(dev.color || '').trim();
        const manualBarcode = String(dev.short_code || '').trim();

        // الفحص ضد المخزون النشط **و**داخل نفس الدفعة: الصفوف المُدرجة قبل
        // هذا الصف ظاهرة للاستعلام لأنها في نفس المعاملة بحالة in_stock.
        const dupCheck = this.conn.prepare(
          `SELECT id FROM devices WHERE (imei1 = ? OR imei2 = ?)
             AND status NOT IN ('sold','archived','scrapped','returned')${this._dupScope()}`
        );
        if (imei1 && imei2 && imei1 === imei2) {
          errors.push({ index: i, imei: imei1, error: 'IMEI 1 و IMEI 2 متطابقين' });
          continue;
        }
        if (imei1 && dupCheck.get(imei1, imei1)) {
          errors.push({ index: i, imei: imei1, error: 'IMEI موجود مسبقاً' });
          continue;
        }
        if (imei2 && dupCheck.get(imei2, imei2)) {
          errors.push({ index: i, imei: imei2, error: 'IMEI 2 موجود مسبقاً' });
          continue;
        }

        let shortCode;
        if (manualBarcode) {
          if (this.conn.prepare(`SELECT id FROM devices WHERE short_code = ?${this._dupScope()}`).get(manualBarcode)) {
            errors.push({ index: i, imei: imei1, barcode: manualBarcode, error: 'الباركود موجود مسبقاً' });
            continue;
          }
          shortCode = manualBarcode;
        } else {
          shortCode = String(nextNumber).padStart(6, '0');
          nextNumber += 1;
          if (nextNumber >= 500000) nextNumber = 499999;
        }

        const rowType = normalizeBrand(String(dev.type || '')) || type;
        const rowCost = dev.purchase_cost !== undefined ? num(dev.purchase_cost, 0) : purchaseCost;
        const rowPrice = dev.expected_price !== undefined ? num(dev.expected_price, 0) : expectedPrice;
        const rowHealth = (dev.battery_health !== undefined && dev.battery_health !== null && dev.battery_health !== '')
          ? Math.max(0, Math.min(100, num(dev.battery_health, 0)))
          : batteryHealth;
        const rowCycles = normalizeBatteryCycles(
          (dev.battery_cycles !== undefined && dev.battery_cycles !== null && dev.battery_cycles !== '')
            ? dev.battery_cycles
            : common.battery_cycles,
          rowType, condition
        );
        // خانات الماكينة: قيمة الصف تغلب المشتركة، والغائبة تأخذ المشتركة.
        const rowMachine = machineFields(dev);
        const machine = Object.fromEntries(
          Object.entries(rowMachine).map(([k, v]) => [k, v !== null ? v : commonMachine[k]])
        );
        const location = normalizeLocation(dev.location) || normalizeLocation(common.location);

        try {
          const res = this.conn.prepare(`
            INSERT INTO devices(
              type, model, storage, ram, condition, color,
              imei1, imei2, purchase_cost, expected_price, wholesale_price, ntra_tax,
              status, battery_health, battery_cycles, has_box, source, source_name, supplier_id,
              notes, warehouse_id, short_code,
              machine_category, thread_count, power_type, needle_type, motor_condition, location,
              branch_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            rowType,
            String(dev.model || '').trim() || model,
            String(dev.storage || '').trim() || storage,
            String(dev.ram || '').trim() || ram,
            condition, color,
            imei1, imei2,
            rowCost,
            // سعر الصف (أو المشترك) صفر + التسعير التلقائي شغّال ⇒ من تكلفة الصف
            autoSellPrice(this.conn, 'devices', rowCost, rowPrice),
            wholesalePrice, ntraTax,
            rowHealth, rowCycles, hasBox, source, sourceName, bulkSupplierId,
            notes, warehouseId, shortCode,
            machine.machine_category, machine.thread_count, machine.power_type,
            machine.needle_type, machine.motor_condition, location,
            branchId
          );

          const id = Number(res.lastInsertRowid);

          const isPurchaseFlow = !src.skip_purchase_record
            && (bulkSupplierId || ['bulk_fast', 'purchase'].includes(String(source).toLowerCase()));
          if (isPurchaseFlow) {
            // فشل سجل الشراء لا يُسقِط الجهاز: الجهاز أُضيف فعلًا، وسجل ناقص
            // أهون من جهاز موجود بلا صف — والفرق مسجَّل في السجل لا مبلوعًا.
            try {
              this.conn.prepare(`
                INSERT INTO purchases(device_id, source_type, party_name, supplier_id, total_cost, paid_now, payment_method, notes)
                VALUES (?, 'vendor', ?, ?, ?, 0, 'cash', ?)
              `).run(id, sourceName, bulkSupplierId, rowCost, notes || 'شراء سريع');
            } catch (pe) {
              this._audit('BULK_PURCHASE_RECORD_FAILED', { device_id: id, error: String(pe && pe.message) }, actor.userId);
            }
          }

          results.push({ id, short_code: shortCode, imei1 });
        } catch (e) {
          errors.push({ index: i, imei: imei1, error: e && e.message ? e.message : String(e) });
        }
      }

      if (atomic && errors.length > 0) throw new Error('BULK_ATOMIC_ABORT');
    };

    try {
      withTransaction(this.conn, runBatch);
    } catch (e) {
      if (e && e.message === 'BULK_ATOMIC_ABORT') {
        const lines = errors.slice(0, 5)
          .map((x) => `جهاز ${x.index + 1}${x.imei ? ` (${x.imei})` : ''}: ${x.error}`)
          .join(' — ');
        throw new BackendError(
          'E_CONFLICT',
          `الفاتورة لم تُسجل: ${lines}${errors.length > 5 ? ` — و${errors.length - 5} أخطاء أخرى` : ''}`,
          { status: 409, errors }
        );
      }
      throw e;
    }

    this._audit('BULK_DEVICES_ADDED', {
      type, model, total: devices.length, added: results.length, failed: errors.length,
    }, actor.userId);

    return {
      success: true,
      added: results.length,
      failed: errors.length,
      devices: results,
      skus: this._skusOfDevices(results.map((r) => r.id)),
      errors: errors.length > 0 ? errors : undefined,
    };
  }

  /**
   * POST /update-device — db.js:10977 · التعديل العام من شاشة المخزون
   * (`inventory.js`) واستعادة الأرشيف (`archive.html`: `{id, status}`).
   *
   * جزئي: الحقول المرسلة فقط. فروق مقصودة عن الأصل (ثوابت مال/مخزون):
   *   · الجهاز لازم يكون في فرع الجهاز، والمربوط بفرع آخر لا يراه (404).
   *   · انتقالات الحالة لا تخترع بيعًا/أرشفة/تلفًا/إرجاعًا — لها مساراتها
   *     المالية. المسموح: نفس الحالة، الاستعادة إلى `in_stock`، و
   *     `in_stock`↔`reserved` لغير المحجوز لفاتورة معلّقة.
   *   · تكلفة/IMEI جهاز خارج المخزون لا تُعدَّل إلا مع استعادته في نفس
   *     الطلب — وإلا تغيّر تاريخ بيعة قائمة بأثر رجعي.
   *   · مال/حالة/شرط غير صالح = 400 صريحة، لا كتابة NaN/سالب.
   * تغيير التكلفة يمرّ بـ`trackCostChange` كما في الأصل.
   */
  updateDevice(payload = {}, actor = {}) {
    const p = payload || {};
    const db = this.conn;
    const id = posInt(p.id, 'رقم الجهاز غير صحيح', 'id');
    const branch = Number(currentBranchId(db)) || 1;
    if (Number(actor && actor.branchId) > 0 && Number(actor.branchId) !== branch) {
      throw new NotFoundError('update-device', 'device', 'الجهاز غير موجود');
    }
    const device = db.prepare('SELECT * FROM devices WHERE id = ? AND branch_id = ?').get(id, branch);
    if (!device) throw new NotFoundError('update-device', 'device', 'الجهاز غير موجود');

    const has = (k) => p[k] !== undefined;
    const updates = {}; // column -> value
    const textOrNull = (v, max) => {
      if (v === null) return null;
      const s = sanitizeText(String(v), max);
      return s === '' ? null : s;
    };

    if (has('type')) {
      const t = normalizeBrand(sanitizeText(String(p.type ?? ''), 100));
      if (!t) throw new ValidationError('update-device', 'type', 'نوع الجهاز مطلوب');
      updates.type = t;
    }
    if (has('model')) {
      const m = sanitizeText(String(p.model ?? ''), 200);
      if (!m) throw new ValidationError('update-device', 'model', 'الموديل مطلوب');
      updates.model = m;
    }
    for (const [field, max] of [['storage', 50], ['ram', 50], ['color', 100],
      ['source', 100], ['source_name', 200]]) {
      if (has(field)) updates[field] = textOrNull(p[field], max);
    }
    if (has('condition')) {
      const c = String(p.condition ?? '').trim();
      if (!CONDITIONS.includes(c)) {
        throw new ValidationError('update-device', 'condition',
          `«condition» يجب أن يكون أحد: ${CONDITIONS.join(' · ')}`);
      }
      updates.condition = c;
    }
    for (const field of ['imei1', 'imei2']) {
      if (has(field)) updates[field] = textOrNull(p[field], 64);
    }
    for (const field of ['purchase_cost', 'expected_price', 'wholesale_price', 'ntra_tax']) {
      if (!has(field)) continue;
      if (!isValidMoney(p[field])) {
        throw new ValidationError('update-device', field, 'سعر أو تكلفة الجهاز غير صالحة');
      }
      updates[field] = this._money(strictNum(p[field]));
    }
    // `selling_price` اسم قديم لـ`expected_price` عندهم.
    if (!has('expected_price') && has('selling_price')) {
      if (!isValidMoney(p.selling_price)) {
        throw new ValidationError('update-device', 'selling_price', 'سعر أو تكلفة الجهاز غير صالحة');
      }
      updates.expected_price = this._money(strictNum(p.selling_price));
    }
    if (has('battery_health')) {
      if (p.battery_health === null || p.battery_health === '') {
        updates.battery_health = null;
      } else {
        const bh = strictNum(p.battery_health);
        if (bh === null || bh < 0 || bh > 100) {
          throw new ValidationError('update-device', 'battery_health', 'صحة البطارية لازم تكون بين 0 و100');
        }
        updates.battery_health = Math.round(bh);
      }
    }
    // دورات الشحن تُعاد حسابها لو وصلت أو تغيّر النوع/الشرط (قاعدة أبل المستعمل).
    if (has('battery_cycles') || has('type') || has('condition')) {
      updates.battery_cycles = normalizeBatteryCycles(
        has('battery_cycles') ? p.battery_cycles : device.battery_cycles,
        updates.type !== undefined ? updates.type : device.type,
        updates.condition !== undefined ? updates.condition : device.condition);
    }
    if (has('has_box') || has('box_status')) {
      const v = has('has_box') ? p.has_box : p.box_status;
      updates.has_box = (v === 1 || v === true || v === '1' || v === 'with_box') ? 1 : 0;
    }
    if (has('notes')) {
      updates.notes = p.notes === null ? null
        : (String(p.notes).trim() === '' ? null : String(p.notes).trim().slice(0, 2000));
    }
    if (has('location')) {
      // تُرسل دائمًا من شاشة المخزون حتى فارغة — الفارغ مسح مقصود.
      updates.location = normalizeLocation(p.location) || null;
    }
    if (has('warehouse_id')) {
      if (p.warehouse_id === null || p.warehouse_id === '') {
        updates.warehouse_id = null;
      } else {
        const wid = posInt(p.warehouse_id, 'المخزن غير صالح', 'warehouse_id');
        const w = db.prepare(
          'SELECT id FROM warehouses WHERE id = ? AND branch_id = ? AND COALESCE(is_active, 1) = 1'
        ).get(wid, branch);
        if (!w) throw new ValidationError('update-device', 'warehouse_id', 'المخزن غير موجود في هذا الفرع');
        updates.warehouse_id = wid;
      }
    }
    // خانات الماكينة: فقط لو وصلت واحدة منها ({} في الموبايل = لا لمس).
    const machineKeys = ['machine_category', 'thread_count', 'power_type', 'needle_type', 'motor_condition'];
    if (machineKeys.some(has)) {
      const mf = machineFields(p);
      for (const k of machineKeys) if (has(k)) updates[k] = mf[k];
    }

    // ── الحالة ──
    const STATUSES = ['in_stock', 'sold', 'reserved', 'returned', 'scrapped', 'archived'];
    const OUT = ['sold', 'returned', 'scrapped', 'archived'];
    let finalStatus = device.status;
    if (has('status')) {
      const st = String(p.status ?? '').trim();
      if (!STATUSES.includes(st)) {
        throw new ValidationError('update-device', 'status', 'حالة الجهاز غير صحيحة');
      }
      if (st !== device.status) {
        if (device.held_invoice_id != null) {
          const held = deviceHeldResponse(db, device);
          if (held) throw new BackendError('E_CONFLICT', held.body.error, held.body);
        }
        const allowed = st === 'in_stock'
          || (device.status === 'in_stock' && st === 'reserved')
          || (device.status === 'reserved' && st === 'in_stock');
        if (!allowed) {
          throw new ValidationError('update-device', 'status',
            'تغيير الحالة ده له مساره الخاص (بيع/أرشفة/تلف/إرجاع) — التعديل العام للاستعادة للمخزون بس');
        }
        updates.status = st;
        finalStatus = st;
      }
    }

    // ── هوية/تكلفة جهاز خارج المخزون ──
    const finalImei1 = updates.imei1 !== undefined ? updates.imei1 : device.imei1;
    const finalImei2 = updates.imei2 !== undefined ? updates.imei2 : device.imei2;
    if (finalImei1 && finalImei2
        && String(finalImei1).toLowerCase() === String(finalImei2).toLowerCase()) {
      throw new ValidationError('update-device', 'imei2', 'IMEI 1 و IMEI 2 متطابقين — راجع الأرقام');
    }
    const imeiChanged = (updates.imei1 !== undefined && updates.imei1 !== device.imei1)
      || (updates.imei2 !== undefined && updates.imei2 !== device.imei2);
    const costChanged = updates.purchase_cost !== undefined
      && Math.abs(updates.purchase_cost - (Number(device.purchase_cost) || 0)) > 0.0005;
    if (OUT.includes(finalStatus) && (imeiChanged || costChanged)) {
      throw new ValidationError('update-device', 'status',
        'الجهاز خارج المخزون — استعده للمخزون الأول قبل تعديل الـIMEI أو التكلفة');
    }
    // تكرار IMEI: عند تغيير الهوية أو الاستعادة للمخزون. النطاق كما في
    // الإضافة (HQ عام، غيره فرعه) مع استبعاد الجهاز نفسه.
    const restoring = OUT.includes(device.status) && finalStatus === 'in_stock';
    if (imeiChanged || restoring) {
      for (const imei of [finalImei1, finalImei2]) {
        if (!imei) continue;
        const dup = db.prepare(`
          SELECT id, model FROM devices
          WHERE id <> ? AND (imei1 = ? COLLATE NOCASE OR imei2 = ? COLLATE NOCASE)
            AND status NOT IN ('sold','archived','scrapped','returned')${this._dupScope()}
        `).get(id, imei, imei);
        if (dup) {
          throw new BackendError('E_CONFLICT',
            `IMEI موجود بالفعل في المخزون: ${imei} (${dup.model})`, { status: 409 });
        }
      }
    }

    // ── الباركود ──
    if (p.regenerate_short_code === true || p.regenerate_short_code === 1) {
      const last = db.prepare(`
        SELECT MAX(CAST(short_code AS INTEGER)) AS max_code FROM devices
        WHERE short_code IS NOT NULL AND short_code != '' AND short_code NOT LIKE 'DV%'
          AND CAST(short_code AS INTEGER) >= 1 AND CAST(short_code AS INTEGER) < 500000
          AND short_code GLOB '[0-9]*' AND short_code NOT GLOB '*[^0-9]*'
      `).get();
      let next = (last && last.max_code ? Number(last.max_code) : 0) + 1;
      // لا نولّد كودًا مستخدمًا في نطاق الرؤية، ولا نتجاوز نطاق الأجهزة.
      while (next < 500000
          && db.prepare(`SELECT id FROM devices WHERE id <> ? AND short_code = ?${this._dupScope()}`)
            .get(id, String(next).padStart(6, '0'))) next += 1;
      if (next >= 500000) {
        throw new BackendError('E_CONFLICT', 'نطاق باركود الأجهزة خلص — اكتب باركود يدوي', { status: 409 });
      }
      updates.short_code = String(next).padStart(6, '0');
    } else if (has('short_code') && p.short_code !== null) {
      const code = sanitizeText(String(p.short_code), 50);
      if (!code) throw new ValidationError('update-device', 'short_code', 'الباركود فاضي');
      if (code !== device.short_code) {
        const taken = db.prepare(
          `SELECT id FROM devices WHERE id <> ? AND short_code = ?${this._dupScope()}`
        ).get(id, code);
        if (taken) {
          throw new BackendError('E_CONFLICT', `الباركود ${code} موجود مسبقاً`, { status: 409 });
        }
      }
      updates.short_code = code;
    }

    const cols = Object.keys(updates);
    if (!cols.length) return { success: true, message: 'لا توجد تغييرات' };

    const sql = `UPDATE devices SET ${cols.map((c) => `${c} = ?`).join(', ')},
                   updated_at = datetime('now', 'localtime')
                 WHERE id = ? AND branch_id = ?`;
    const values = [...cols.map((c) => updates[c]), id, branch];
    this._tx(() => {
      if (costChanged) {
        trackCostChange(db, {
          type: 'device', ids: [id], source: 'edit', user: (actor && actor.username) || 'system',
        }, () => db.prepare(sql).run(...values));
      } else {
        db.prepare(sql).run(...values);
      }
    });
    this._audit('DEVICE_UPDATED', { device_id: id, changes: updates }, actor && actor.userId);
    return { success: true };
  }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const n = Number(userId);
      if (Number.isInteger(n) && n > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(n)) uid = n;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }
}

module.exports = { DeviceBackend, DEVICE_CODES, deviceLabel };
