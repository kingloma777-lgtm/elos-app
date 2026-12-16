'use strict';

/**
 * الشريحة الرأسية الثانية: مرتجع بيع إكسسوار — كامل أو جزئي.
 *
 * كل رقم هنا مأخوذ من مسار المرتجع في الأصل (راوت return-invoice، db.js:8496)،
 * وفرع الإكسسوار تحديدًا db.js:8600-8664 — لا من اختراع:
 *
 *   totalQty          = abs(quantity)                       db.js:8602
 *   returnedQty       = returned_quantity || 0              db.js:8603
 *   availableQty      = totalQty - returnedQty              db.js:8606
 *   qtyToReturn       = return_quantity || availableQty     db.js:8609
 *   qtyToReturn > availableQty → رفض صريح، بلا قصّ صامت     db.js:8613
 *   unitPrice         = (paid_amount || total_price) / totalQty   db.js:8619
 *   maxRefund         = roundMoney(unitPrice * qtyToReturn)  db.js:8621
 *   refundAmount      = resolveRefund(requested, maxRefund) db.js:8622 — لكن بلا قصّ:
 *                       فوق السقف يُرفض، وتحته يُقبل كرسوم      انظر §5.2
 *   feeNow            = roundMoney(maxRefund - refundAmount) db.js:8623
 *
 *   رقم المرتجع       = nextReturnInvoiceNumber()           db.js:1734، النداء 8692
 *   وحدة حركة الإرجاع = refund_amount / qtyToReturn          db.js:9004
 *   ملاحظة الحركة     = «مرتجع من فاتورة#<ACC>» + qtyNote    db.js:9001 + 9024
 *   حركة الإرجاع      = type='return'، total/paid سالبان     db.js:9011-9026
 *   رصيد الدرج        = getDrawerBalance(type, wallet_id)   db.js:8774-8800
 *   صف البيع: status/return_reason/refund_amount/return_fee/returned_quantity/returned_at
 *                                                            db.js:8955-8972
 *   المخزون يعود: UPDATE accessories SET quantity = quantity + ?   db.js:8980
 *   الدرج: cash_ledger kind='out', ref='accessory_return'    db.js:9041
 *
 * ثلاث ثوابت نقدية تُفرَض هنا ولا تُترك للحسن:
 *   1) سقف تراكمي: مجموع ما خرج لا يتجاوز المدفوع — آخر مرتجع يمتص فرق التقريب.
 *   2) رقم RET- من عدّاده، يُحجز داخل المعاملة فلا يُحرق عند الفشل.
 *   3) الدرج لا يصير سالبًا: صرف أكبر من الرصيد يُرفض قبل أي كتابة.
 *
 * ما لا يفعله هذا الملف، لأنه خارج النطاق: مرتجع آجل، سحب من الخزنة عند العجز،
 * عكس عمولة، نقاط ولاء، إرجاع تالف (restock=false)، مفتاح تكرار للمرتجع.
 */

const {
  BackendError,
  ValidationError,
  NotFoundError,
} = require('./errors');
const { moneyDp, moneyEpsilon, roundMoney, strictNum, strictId } = require('./money');
const { ensureWalletId, walletTypeFor, walletBalance } = require('./wallets');
const { withTransaction } = require('./tx');
const { nextInvoiceNumber } = require('./counters');

// ══════════════════════════════════════════════════════════════════════
// مرتجع الراوترات — نقل حرفي لمعالجَي الأصل:
//   POST return-sale    db.js:9707-9848
//   POST return-invoice db.js:8496-9233
// الدوال أعلاه (createReturn/createDeviceReturn/lookupInvoice) شريحة
// IPC الداخلية وتبقى كما هي؛ ما يلي هو سطح الراوترات بلا قصّ ولا
// اختصار: تعدد أصناف، return_all، مفتاح تكرار، restock لكل بند،
// مرتجع آجل، اشتقاق محفظة، قصّ الاسترداد مع return_fee، سحب تلقائي
// من الخزنة عند عجز الدرج، وعكس مورد/عمولة/ولاء.
// الأخطاء تُرمى BackendError برسالة الأصل حرفًا؛ الحالة تُشتق من
// الكود في asResponse (NOT_FOUND→404، DUPLICATE/CONFLICT→409، غيرها 400).
// ══════════════════════════════════════════════════════════════════════

const { ensureWalletId: ensureWalletIdGuard } = require('./wallet-guard');
const { currentBranchId } = require('./settings');
const { safeNegativeBlocked } = require('./safe-balance');
const { supplierSaleLedger } = require('./supplier-ledger');
const { reverseSalesCommission } = require('./sale-reversals');
const loyalty = require('./loyalty');

function routeError(status, message) {
  const code = status === 404 ? 'E_RETURN_NOT_FOUND'
    : status === 409 ? 'E_RETURN_DUPLICATE_CONFLICT'
      : 'E_RETURN_INVALID';
  return new BackendError(code, message, {});
}

/** posInt/posNum عندهم (db/context.js:93-105): رفض 400 بالرسالة نفسها. */
function posIntRoute(v, msg) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) throw routeError(400, msg);
  return n;
}
function posNumRoute(v, msg) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw routeError(400, msg);
  return n;
}
function numRoute(v, f = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : f;
}

/** ownBranchOnly عندهم (db.js:381): فرع الجهاز من sync_control. */
function ownBranchOnly(db, alias) {
  const col = alias ? `${alias}.branch_id` : 'branch_id';
  return `${col} = ${Number(currentBranchId(db))}`;
}

/** getDrawerBalance (db/wallet-guard.js:127) — بلا تقريب، كنصّهم. */
function drawerBalanceRoute(db, walletType, walletId) {
  const type = walletType || 'cash';
  let id = null;
  if (walletId) {
    const n = parseInt(walletId, 10);
    if (!Number.isNaN(n) && n > 0) id = n;
  }
  if (!id) {
    try { id = ensureWalletIdGuard(db, type, null); } catch (_e) { id = null; }
  }
  const legacy = `(wallet_id IS NULL AND (wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash')))`;
  const where = id ? `(wallet_id = ? OR ${legacy})` : legacy;
  const params = id ? [id, type, type] : [type, type];
  const lastClosing = db.prepare(
    `SELECT closed_at FROM shift_closings WHERE ${ownBranchOnly(db, '')} ORDER BY closed_at DESC LIMIT 1`
  ).get();
  let windowSql = '';
  const windowParams = [];
  if (lastClosing && lastClosing.closed_at) {
    windowSql = ` AND datetime(created_at) > datetime(?)`;
    windowParams.push(lastClosing.closed_at);
  }
  const row = db.prepare(`
    SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) AS bal
    FROM cash_ledger
    WHERE ${ownBranchOnly(db, '')} AND (${where})${windowSql}
  `).get(...params, ...windowParams);
  return row ? row.bal : 0;
}

/** stats.safeWalletBalance (db/stats.js:450) — حارس صرف، فرع الجهاز فقط. */
function safeWalletBalanceRoute(db, sel, dp) {
  const id = sel && sel.wallet_id ? Number(sel.wallet_id) : null;
  const type = (sel && sel.wallet_type) || 'cash';
  const mine = (a) => `${a}.deleted_at IS NULL AND ${a}.branch_id = ${Number(currentBranchId(db))}`;
  const branchW = `w.branch_id = ${Number(currentBranchId(db))}`;
  if (id) {
    const row = db.prepare(`
      SELECT ROUND(COALESCE(SUM(CASE
          WHEN st.type IN ('deposit','sale') THEN st.amount
          WHEN st.type IN ('withdrawal','purchase','expense') THEN -st.amount
          WHEN st.type = 'transfer' THEN -st.amount
          ELSE 0 END), 0)
        + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                    WHERE ${mine('t')}
                      AND t.type = 'transfer'
                      AND (t.target_wallet_id = ?
                           OR (t.target_wallet_id IS NULL AND t.target_wallet = ?
                               AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = ? AND w.type = ?
                                          AND w.is_default = 1 AND ${branchW})))), 0), ${dp}) AS bal
      FROM safe_transactions st
      WHERE ${mine('st')}
        AND (st.wallet_id = ? OR (st.wallet_id IS NULL AND st.wallet_type = ?
             AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = ? AND w.type = ?
                        AND w.is_default = 1 AND ${branchW})))
    `).get(id, type, id, type, id, type, id, type) || {};
    return roundMoney(Number(row.bal) || 0, dp);
  }
  const row = db.prepare(`
    SELECT ROUND(COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense') THEN -st.amount
        WHEN st.type = 'transfer' THEN -st.amount
        ELSE 0 END), 0)
      + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                  WHERE ${mine('t')}
                    AND t.type = 'transfer' AND t.target_wallet = ?), 0), ${dp}) AS bal
    FROM safe_transactions st
    WHERE ${mine('st')}
      AND (st.wallet_type = ? OR (st.wallet_type IS NULL AND ? = 'cash'))
  `).get(type, type, type) || {};
  return roundMoney(Number(row.bal) || 0, dp);
}

/**
 * nextReturnInvoiceNumber (db.js:1734): عدّاد فرع الجهاز، وغيابه =
 * RET-<timestamp> بلا إنشاء صف. موضع النداء هو السلوك: return-invoice
 * ينادي قبل المعاملة فيُحرق الرقم عند فشلها، وreturn-sale داخلها.
 */
function nextReturnInvoiceNumberRoute(db) {
  const bid = currentBranchId(db);
  try {
    const counter = db.prepare(
      "SELECT last_number, prefix, padding FROM invoice_counters WHERE branch_id = ? AND type = 'return'"
    ).get(bid);
    if (!counter) return `RET-${Date.now()}`;
    const next = (counter.last_number || 0) + 1;
    db.prepare(
      "UPDATE invoice_counters SET last_number = ?, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = 'return'"
    ).run(next, bid);
    return `${counter.prefix}${String(next).padStart(counter.padding, '0')}`;
  } catch (e) {
    console.error('[RETURN] فشل توليد رقم المرتجع:', e.message);
    return `RET-${Date.now()}`;
  }
}

/** recordReturnDamage (db.js:1761): صف هالك توثيقي لمرتجع restock=false. */
function recordReturnDamageRoute(db, { itemType, itemId, itemName, qty, unitCost, reason, warehouseId, user }, dp) {
  const q = Number(qty) || 0;
  if (!(q > 0)) return;
  const u = Number(unitCost) || 0;
  db.prepare(`INSERT INTO damaged_items (item_type, item_id, item_name, qty, unit_cost, total_loss, reason, warehouse_id, created_by)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(itemType, itemId || null, itemName || null, q, u, roundMoney(u * q, dp), reason || null, warehouseId || null, user || null);
}

/** supplierDueOfSaleRow (db.js:1819): الآجل المقيّد على المورد من صف بيعة جهاز. */
function supplierDueOfSaleRowRoute(sale, dp) {
  if (!sale || !sale.buyer_supplier_id) return 0;
  const due = (Number(sale.sell_price) || 0)
            - (Number(sale.discount) || 0)
            + (Number(sale.extra_fees) || 0)
            - Math.max(0, Number(sale.paid_now) || 0);
  return Math.max(0, roundMoney(due, dp));
}

/** logAudit (db/middleware.js:916): user_id غير مُمرَّر من المرتجعات = NULL. */
function logAuditRoute(db, action, details) {
  try {
    db.prepare(`INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)`)
      .run(action, JSON.stringify(details), null);
  } catch (e) {
    console.error('[AUDIT] Failed to log:', e.message);
  }
}

/**
 * أكواد أخطاء المرتجع. معلنة هنا لا في errors.js — تلك طبقة المرحلة 2
 * ولا تُلمس في هذه المرحلة. الكود ثابت ومقروء، وهذا ما يهم المستدعي.
 */
const RETURN_CODES = Object.freeze({
  QUANTITY_EXCEEDED: 'E_RETURN_QUANTITY_EXCEEDED',
  INVALID_AMOUNT: 'E_RETURN_INVALID_AMOUNT',
  NOT_RETURNABLE: 'E_RETURN_NOT_RETURNABLE',
  INSUFFICIENT_DRAWER: 'E_RETURN_INSUFFICIENT_DRAWER',
  STALE_VIEW: 'E_RETURN_STALE_VIEW',
});

/**
 * مبلغ الاسترداد — يُقبل كما طُلب، أو يُرفض. لا يُقصّ صامتًا.
 *
 * كان الأصل ولا يزال يقصّ: db.js:8622 يمرّر الطلب إلى pickRefund الذي يُعيد
 * `Math.min(maxRefund, requested)` (db.js:8558-8563). طلب 999 على وحدة بـ 40
 * يعطي 40 بلا اعتراض، والكاشير يظن أنه أرجع 999. الفرق هنا ليس تجميليًا:
 * القصّ يُنتج واقعة نقدية لم يقصدها أحد.
 *
 * حالتان، ولا ثالثة:
 *   refund >  السقف  ⇒ over=true، والمستدعي يرفض. لا كتابة.
 *   refund ≤  السقف  ⇒ refund كما طُلب.
 *
 * **ولماذا لا «رسوم» هنا؟** لأن الفرق حين يُسترد أقلّ ليس غرامة، بل مال
 * ما زال مستحقًا للعميل: `refundable` ينقص، و`openQty` لا ينقص. الحالة
 * القديمة (fee = السقف − المسترد) كانت الوجه الآخر للقصّ نفسه: طلب أقلّ،
 * فسكت النظام عن الباقي وأغلقه باسم «رسوم» — وهو ما جعل الـ10 في t41 لا
 * سبيل إلى استردادها. الرسوم تحتاج نيّة صريحة، لا أثرًا جانبيًا لطلب ناقص.
 * انظر KNOWN-GAPS.
 *
 * المقارنة بهامش العملة لا بالمساواة: 40.0000001 مقابل 40 هو ضجيج عائم،
 * لا طلب أكبر. الهامش نصف أصغر وحدة (moneyEpsilon)، فلا يمرّ فرق حقيقي.
 *
 * @returns {{asked:number, refund:number|null, over:boolean}}
 */
function resolveRefund(requested, maxRefund, dp) {
  const absent = requested === undefined || requested === null || String(requested).trim() === '';
  if (absent) return { asked: maxRefund, refund: maxRefund, over: false };

  const n = Number(requested);
  if (!Number.isFinite(n)) return { asked: maxRefund, refund: maxRefund, over: false };

  // السالب يُقصّ إلى صفر ثم يرفضه فحص «أكبر من صفر» القائم — لا سالب في الدرج
  const askedRaw = Math.max(0, n);
  const asked = roundMoney(askedRaw, dp);

  // المقارنة على الرقم كما وصل، لا بعد التقريب. لو قارنّا بعد التقريب لصار
  // الهامش زخرفة: roundMoney تمحو الضجيج العائم بنفسها، فيمرّ 40.0000001
  // حتى بمساواة صارمة — ولا يُختبر الهامش أبدًا. القارئ يظن أن الحماية من
  // الفرق العائم في moneyEpsilon، وهي في الحقيقة في التقريب.
  const over = askedRaw > maxRefund + moneyEpsilon(dp);
  if (over) return { asked, refund: null, over: true };

  const refund = roundMoney(Math.min(askedRaw, maxRefund), dp);
  return { asked, refund, over: false };
}

/**
 * كم وحدة ما زال لها مال غير مسترد — من المال وحده، لا من عدّاد كمية.
 *
 * القاعدة: **المرتجع يحرّك المال، ولا يُغلق وحدة إلا عندما يغطّي المسترد
 * ثمنها.** لذلك المتاح = ceil(الباقي من المدفوع ÷ سعر الوحدة)، بحد أقصى
 * عدد وحدات الفاتورة.
 *
 * بعد استرداد 30 من 40 على وحدة واحدة: الباقي 10، والسعر 40 ⇒ المتاح 1.
 * وهي بعينها الحالة التي كان t41 يُثبت فيها أن الباقي (10) لا سبيل إلى
 * استرداده: كان المتاح يصير 0 لأن العدّاد نزل بالكمية لا بالمال.
 *
 * ولماذا ceil لا floor: الباقي 10 على وحدة بـ 40 يعني وحدةً واحدة لم
 * تُسترد كاملة — لا صفرًا. وfloor(10/40) = 0 كان سيُغلق الفاتورة على
 * عميل باقٍ له 10.
 *
 * التقريب إلى أقرب عدد صحيح حين يكون الفرق داخل هامش العملة: قسمة 40/40
 * قد تعطي 1.0000000000000002 في العوم، وceil لها يعطي 2 — وحدة لم تُبع.
 */
function openUnits(totalQty, unitPrice, refundable, dp) {
  if (!(refundable > 0) || !(unitPrice > 0)) return 0;
  const raw = refundable / unitPrice;
  const nearest = Math.round(raw);
  const eps = moneyEpsilon(dp);
  const n = Math.abs(raw - nearest) * unitPrice <= eps ? nearest : Math.ceil(raw);
  return Math.max(0, Math.min(totalQty, n));
}

class ReturnBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لمرتجع البيع');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) {
    return withTransaction(this.conn, fn);
  }

  _moneyDp() {
    return moneyDp(this.conn);
  }

  _money(x) {
    return roundMoney(x, this._moneyDp());
  }

  /** صف البيع الذي سيُرجع منه — حركة type='sale' واحدة. */
  _saleRow(saleId) {
    const row = this.conn.prepare(
      `SELECT id, accessory_id, invoice_number, quantity, unit_price, total_price,
              paid_amount, payment_method, status, returned_quantity, refund_amount,
              return_fee, returned_at
         FROM accessory_movements
        WHERE id = ? AND type = 'sale'`
    ).get(saleId);
    if (!row) throw new NotFoundError('returns', `فاتورة البيع #${saleId}`);
    return row;
  }

  /**
   * رصيد محفظة واحدة — مُعرَّف في wallets.js لأن شاشة البيع تحتاجه أيضًا.
   * (الأصل يستدعي getDrawerBalance(walletType, walletId)، db.js:8775.)
   */
  _walletBalance(walletId) {
    return walletBalance(this.conn, walletId, this._moneyDp());
  }

  /**
   * رقم المرتجع من عدّاد 'return' — db.js:1734، والنداء db.js:8692.
   *
   * يختلف عن الأصل في موضع واحد مقصود: الأصل يستدعيه **قبل** فتح المعاملة
   * (8692 قبل 8750)، فأي فشل بعد ذلك يحرق الرقم. هنا يُستدعى داخل المعاملة،
   * فالفشل يرجعه مع بقية الكتابة.
   *
   * الصف يُنشأ عند أول مرتجع إن لم يكن مزروعًا، وبنفس بادئة الأصل 'RET-'.
   */
  _nextReturnInvoiceNumber() {
    // العدّاد مشترك — counters.js. يُنشأ صفّه إن غاب، بخلاف عدّاد الإكسسوار
    // المزروع في provision(): المرتجع قد يقع قبل أي تهيئة صريحة.
    return nextInvoiceNumber(this.conn, {
      type: 'return',
      prefix: 'RET-',
      padding: 6,
      createIfMissing: true,
    });
  }

  /**
   * يرجع كمية من بيعة إكسسوار، ويعيد المال من المحفظة التي دخلت فيها.
   *
   * @param {object} p
   * @param {number} p.saleId       معرّف حركة البيع (accessory_movements.id)
   * @param {number} [p.quantity]   الكمية المرتجعة؛ غائبة ⇒ كل المتاح
   * @param {number} [p.refundAmount] المبلغ المطلوب؛ غائب ⇒ السقف كامل
   * @param {number} p.openQtySeen  المتاح كما رآه المستدعي — إلزامي، انظر أدناه
   * @param {string} [p.reason]
   * @param {number} [p.walletId]   محفظة صريحة؛ غائبة ⇒ محفظة البيعة نفسها
   */
  createReturn({
    saleId,
    quantity = null,
    refundAmount = null,
    openQtySeen = null,
    reason = '',
    walletId = null,
  } = {}) {
    const id = Number(saleId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError('returns', 'saleId', 'الحقل «saleId» مطلوب');
    }

    // ── رمز الرؤية: ما رآه المستدعي لحظة القرار ─────────────────────
    // إلزامي، ولا قيمة افتراضية: حارس يُتجاوَز بغياب حقل هو حارس معطّل.
    // الواجهة تُرسل ما أعادته `return:lookup` كما هو؛ وإعادة إرسال رقم
    // أعاده الـbackend ليست حسابًا. القارئ المباشر (اختبار أو أداة) يمرّر
    // ما قرأه هو نفسه. لا مسار كتابة ثانٍ.
    if (openQtySeen === null || openQtySeen === undefined || String(openQtySeen).trim() === '') {
      throw new ValidationError('returns', 'openQtySeen', 'الحقل «openQtySeen» مطلوب — المتاح كما رأيته');
    }
    const seen = Number(openQtySeen);
    if (!Number.isFinite(seen)) {
      throw new ValidationError('returns', 'openQtySeen', `«openQtySeen» يجب أن يكون رقمًا (وصلك «${openQtySeen}»)`);
    }

    const dp = this._moneyDp();

    return this._tx(() => {
      const db = this.conn;
      const sale = this._saleRow(id);

      const totalQty = Math.abs(Number(sale.quantity));
      if (!(totalQty > 0)) {
        throw new BackendError(RETURN_CODES.NOT_RETURNABLE, `البيعة #${id} بلا كمية قابلة للإرجاع`, { saleId: id });
      }

      const alreadyReturned = Number(sale.returned_quantity) || 0;   // وحدات عادت فعلًا
      const alreadyRefunded = Number(sale.refund_amount) || 0;       // مال خرج فعلًا

      // ── سعر الوحدة من المدفوع فعليًا، لا من سعر الكتالوج (db.js:8619) ──
      const paidTotal = Number(sale.paid_amount) || Number(sale.total_price) || 0;
      const unitPrice = paidTotal / totalQty;

      // ── المتاح: من المال، لا من عدّاد الكمية ───────────────────────
      // هذا هو التصحيح. كان المتاح = الكمية − returned_quantity، وعدّاد
      // الكمية ينزل بأي مرتجع؛ فاسترداد 30 من 40 على وحدة واحدة كان
      // يُغلق الفاتورة ويُضيّع الـ10 (t41 كان يوثّق ذلك لا يمنعه).
      const refundable = Math.max(0, roundMoney(paidTotal - alreadyRefunded, dp));
      const openQty = openUnits(totalQty, unitPrice, refundable, dp);

      // الوحدات التي يمكن أن تعود فعليًا — قد تكون أقل من المالي حين
      // تكون الوحدة عادت وبقي من ثمنها شيء.
      const physicalOpen = Math.max(0, totalQty - alreadyReturned);

      // ── الرؤية القديمة تُرفض قبل أي كتابة ───────────────────────────
      // يُعاد حساب المتاح هنا، داخل المعاملة، من الصف المقروء تحت قفل
      // الكتابة. لو اختلف عمّا رآه المستدعي، فالقرار الذي بنى عليه نيّته
      // بُني على شاشة قديمة: لا حركة، لا مخزون، لا قيد، لا رقم محروق.
      if (seen !== openQty) {
        throw new BackendError(
          RETURN_CODES.STALE_VIEW,
          `المتاح تغيّر: رأيت ${seen} وهو الآن ${openQty} — أعد فتح الفاتورة`,
          { saleId: id, seen, available: openQty }
        );
      }

      // الكمية: صريحة أو كل المتاح — ثم رفض صريح لا قصّ صامت (db.js:8613)
      const requestedQty = (quantity === null || quantity === undefined || String(quantity).trim() === '')
        ? openQty
        : Number(quantity);
      if (!Number.isFinite(requestedQty) || requestedQty <= 0) {
        throw new ValidationError('returns', 'quantity', `«quantity» يجب أن يكون رقمًا أكبر من صفر`);
      }
      if (requestedQty > openQty) {
        throw new BackendError(
          RETURN_CODES.QUANTITY_EXCEEDED,
          `الكمية المطلوب إرجاعها (${requestedQty}) أكبر من المتاح للإرجاع (${openQty})`,
          { saleId: id, requested: requestedQty, available: openQty }
        );
      }

      // ── السقف التراكمي ────────────────────────────────────────────
      // تقريب كل مرتجع على حدة يتجاوز المدفوع: 10.00 على 6 وحدات تعطي
      // 1.67 ست مرات = 10.02. السقف هنا محدود بالباقي من المدفوع، فيمتص
      // آخر مرتجع فرق التقريب بدل أن يدفعه العميل.
      const remainingPaid = refundable;

      const maxRefund = Math.min(roundMoney(unitPrice * requestedQty, dp), remainingPaid);

      // ── المبلغ: لا قصّ. طلب فوق السقف خطأ يُرفض، لا هدية تُقبل ──────
      // الرسالة تحمل الرقمين: ما طُلب، وما هو السقف لهذه الكمية. بلا
      // الرقمين لا يستطيع الكاشير تصحيح الطلب، فيُصلحه بالتخمين.
      const resolved = resolveRefund(refundAmount, maxRefund, dp);
      if (resolved.over) {
        throw new BackendError(
          RETURN_CODES.INVALID_AMOUNT,
          `مبلغ الاسترداد المطلوب (${resolved.asked}) أكبر من سقف هذه الكمية (${maxRefund}) — عدّل المبلغ`,
          { saleId: id, requested: resolved.asked, cap: maxRefund, quantity: requestedQty }
        );
      }

      const refund = resolved.refund;

      if (!(refund > 0)) {
        throw new BackendError(
          RETURN_CODES.INVALID_AMOUNT,
          `مبلغ المرتجع يجب أن يكون أكبر من صفر (السقف ${maxRefund})`,
          { saleId: id, maxRefund, requested: refundAmount, remainingPaid }
        );
      }

      // ── المحفظة التي خرج منها البيع ────────────────────────────────
      const walletType = walletTypeFor(sale.payment_method || 'cash');

      const saleCash = db.prepare(
        "SELECT wallet_id FROM cash_ledger WHERE ref = ? AND kind = 'in' ORDER BY id LIMIT 1"
      ).get(`accessory_sale_${sale.id}`);

      const cashWalletId = ensureWalletId(
        db,
        walletType,
        walletId !== null && walletId !== undefined && String(walletId).trim() !== ''
          ? walletId
          : (saleCash ? saleCash.wallet_id : null)
      );

      // ── الدرج لا يصير سالبًا (db.js:8774-8800) ──────────────────────
      // الأصل يسحب العجز من الخزنة ويكمل الصرف. نحن لا نملك خزنة في هذه
      // الشريحة، فنرفض قبل أي كتابة: لا حركة، لا مخزون، لا قيد، لا رقم محروق.
      const balance = this._walletBalance(cashWalletId);
      if (refund > balance) {
        throw new BackendError(
          RETURN_CODES.INSUFFICIENT_DRAWER,
          `رصيد الدرج (${balance}) لا يكفي لاسترداد ${refund} — السحب من الخزنة غير مدعوم بعد`,
          { saleId: id, walletId: cashWalletId, balance, refund }
        );
      }

      // ── رقم المرتجع: داخل المعاملة، فلا يُحرق عند الفشل (db.js:1734/8692) ──
      const returnInvoiceNumber = this._nextReturnInvoiceNumber();

      // ── المخزون يعود (db.js:8980) — بالوحدات التي عادت فعلًا فقط ────
      // لو عادت الوحدة في مرتجع سابق وبقي من ثمنها 10، فهذا المرتجع مال
      // لا بضاعة: stockDelta = 0، والصف يُكتب بكمية 0. بدون هذا القيد
      // كانت الوحدة الواحدة تعود إلى الرف مرتين.
      const acc = db.prepare('SELECT id, name, quantity FROM accessories WHERE id = ?').get(sale.accessory_id);
      if (!acc) throw new NotFoundError('returns', `الصنف #${sale.accessory_id}`);

      const stockDelta = Math.min(requestedQty, physicalOpen);
      const qtyBefore = Number(acc.quantity);
      const qtyAfter = qtyBefore + stockDelta;

      if (stockDelta > 0) {
        db.prepare(
          "UPDATE accessories SET quantity = quantity + ?, updated_at = datetime('now','localtime') WHERE id = ?"
        ).run(stockDelta, acc.id);
      }

      // ── حركة الإرجاع: رقم RET-، كمية = ما عاد فعلًا، قيمة سالبة (db.js:9001-9026) ──
      const qtyNote = stockDelta < totalQty ? ` (${stockDelta} من ${totalQty})` : '';

      const mv = db.prepare(
        `INSERT INTO accessory_movements
           (accessory_id, type, quantity, quantity_before, quantity_after,
            unit_price, total_price, paid_amount, payment_method,
            invoice_number, notes, reason, status, branch_id, created_at)
         VALUES (?, 'return', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', 1, datetime('now','localtime'))`
      ).run(
        acc.id,
        stockDelta,
        qtyBefore,
        qtyAfter,
        // سعر الوحدة هو سعر البيعة، لا `refund/qty` (db.js:9004): القسمة
        // تُعيد السعر الحقيقي فقط حين يكون الاسترداد كاملًا؛ وفي استرداد
        // جزئي تُنتج سعرًا مخفّضًا لم يُبَع به شيء.
        unitPrice,
        -refund,                                                 // db.js:9018 — سالب
        -refund,                                                 // db.js:9019 — سالب
        String(sale.payment_method || 'cash'),
        returnInvoiceNumber,                                     // db.js:9024 — رقم المرتجع
        `مرتجع من فاتورة#${sale.invoice_number}${qtyNote}`,       // db.js:9025 — يسمّي فاتورة البيع
        String(reason || 'مرتجع')
      );

      const movementId = Number(mv.lastInsertRowid);

      // ── صف البيع: التراكم على returned_quantity (db.js:8955-8972) ──
      // رقم الفاتورة ACC- لا يُلمس: المرتجع وثيقة أخرى برقمها.
      // `return_fee` لا يُزاد: لا رسوم في هذا النموذج (انظر resolveRefund).
      const newReturned = alreadyReturned + stockDelta;
      const refundableAfter = Math.max(0, roundMoney(refundable - refund, dp));
      const status = refundableAfter === 0 ? 'returned' : (sale.status || 'completed');

      db.prepare(
        `UPDATE accessory_movements
            SET status = ?, return_reason = ?,
                refund_amount = COALESCE(refund_amount, 0) + ?,
                returned_quantity = ?, returned_at = datetime('now','localtime')
          WHERE id = ?`
      ).run(status, String(reason || 'مرتجع'), refund, newReturned, sale.id);

      // ── الدرج: خروج من نفس المحفظة التي دخل فيها البيع (db.js:9041) ──
      // رقم المرتجع في الملاحظة هو الرابط بين القيد وحركته: بدونه لا يستطيع
      // أي تدقيق أن يجمع «كم خرج لهذا المرتجع» إلا بالتخمين على المبالغ.
      const cash = db.prepare(
        `INSERT INTO cash_ledger
           (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
         VALUES ('out', ?, 'accessory_return', ?, ?, ?, 1, datetime('now','localtime'))`
      ).run(
        refund,
        `مرتجع فاتورة#${sale.invoice_number} - ${acc.name}${qtyNote} · ${returnInvoiceNumber}`,
        walletType,
        cashWalletId
      );

      return {
        kind: 'accessory',
        saleId: Number(sale.id),
        invoiceNumber: sale.invoice_number,
        returnInvoiceNumber,
        itemId: Number(acc.id),
        accessoryName: acc.name,
        quantity: requestedQty,
        stockDelta,
        totalQuantity: totalQty,
        returnedQuantity: newReturned,
        availableAfter: openUnits(totalQty, unitPrice, refundableAfter, dp),
        quantityBefore: qtyBefore,
        quantityAfter: qtyAfter,
        unitPrice: roundMoney(unitPrice, dp),
        paidTotal,
        alreadyRefunded,
        remainingPaid,
        maxRefund,
        refundAmount: refund,
        // المال الذي لم يُسترد بعد — لا «رسوم». صفر يعني فاتورة أُغلقت.
        refundableAfter,
        status,
        movementId,
        cashEntryId: Number(cash.lastInsertRowid),
        walletType,
        walletId: cashWalletId,
        drawerBalanceBefore: balance,
        drawerBalanceAfter: this._money(balance - refund),
      };
    });
  }

  /**
   * المتاح للإرجاع من بيعة — من المال، بنفس معادلة createReturn.
   * (كان `الكمية − returned_quantity`، وهو العدّاد الذي أضاع الـ10 في t41.)
   */
  availableToReturn(saleId) {
    const sale = this._saleRow(Number(saleId));
    const totalQty = Math.abs(Number(sale.quantity));
    const paidTotal = Number(sale.paid_amount) || Number(sale.total_price) || 0;
    const refundable = Math.max(0, roundMoney(paidTotal - (Number(sale.refund_amount) || 0), this._moneyDp()));
    return openUnits(totalQty, paidTotal / totalQty, refundable, this._moneyDp());
  }

  /**
   * البيعة برقم فاتورتها — ما تحتاجه شاشة المرتجع بعد إدخال رقم ACC-.
   *
   * الشاشة تُدخل رقمًا لا معرّفًا: الرقم هو ما بيد العميل، والمعرّف الداخلي
   * لا يُعرض. لذلك يُحلّ الرقم إلى صف هنا، في العملية الرئيسية، لا في الواجهة.
   *
   * لا كتابة هنا: قراءة خالصة، وكل مبالغها محسوبة بنفس معادلات createReturn
   * (db.js:8619/8621) حتى يرى الكاشير نفس السقف الذي سيُطبَّق فعلًا.
   */
  findSaleByInvoice(invoiceNumber) {
    const number = String(invoiceNumber === undefined || invoiceNumber === null ? '' : invoiceNumber).trim();
    if (!number) throw new ValidationError('returns', 'invoiceNumber', 'الحقل «invoiceNumber» مطلوب');

    const dp = this._moneyDp();

    const row = this.conn.prepare(
      `SELECT m.id, m.accessory_id, m.invoice_number, m.quantity, m.unit_price,
              m.total_price, m.paid_amount, m.returned_quantity, m.refund_amount,
              m.return_fee, m.status, m.payment_method, m.created_at,
              a.name AS accessory_name, a.quantity AS stock
         FROM accessory_movements m
         JOIN accessories a ON a.id = m.accessory_id
        WHERE m.invoice_number = ? AND m.type = 'sale'
        ORDER BY m.id
        LIMIT 1`
    ).get(number);

    if (!row) throw new NotFoundError('returns', `فاتورة البيع «${number}»`);

    const totalQty = Math.abs(Number(row.quantity));
    const returnedQty = Number(row.returned_quantity) || 0;
    const paidTotal = Number(row.paid_amount) || Number(row.total_price) || 0;
    const alreadyRefunded = Number(row.refund_amount) || 0;
    const unitPrice = totalQty > 0 ? paidTotal / totalQty : 0;
    const remainingPaid = Math.max(0, roundMoney(paidTotal - alreadyRefunded, dp));

    // ── المتاح من المال، لا من عدّاد الكمية ─────────────────────────
    // نفس معادلة createReturn بالحرف: الشاشة تعرض ما سيُطبَّق فعلًا، وإلا
    // رأى الكاشير رقمًا ثم رُفض طلبه على رقم آخر.
    const openQty = openUnits(totalQty, unitPrice, remainingPaid, dp);

    // ── سقفان، لا سقف واحد ─────────────────────────────────────────
    // الشاشة كانت تعرض سقف الكمية المتاحة (كل الفاتورة) بينما الـbackend
    // يقصّ على الكمية المطلوبة. كاشير يرى 120 على فاتورة متاح منها 3،
    // ويطلب 120 لوحدة واحدة: الطلب 120 والسقف 40، فيبدو القصّ معقولًا.
    // عرض السقفين معًا يُزيل الالتباس من أصله بدل أن يُصلح القصّ.
    const unitCap = Math.min(roundMoney(unitPrice, dp), remainingPaid);
    // سقف الفاتورة = كل ما بقي من المدفوع: المتاح بالمال لا بالوحدات،
    // لأن الوحدة قد تكون عادت وبقي من ثمنها شيء.
    const invoiceCap = remainingPaid;

    // هل سقف الوحدة أقل من سعرها؟ يقع ذلك عندما يكون الباقي من المدفوع أصغر
    // من سعر وحدة — أي أن جزءًا من ثمنها خرج بالفعل. الشاشة تعرض السبب بدل
    // أن تترك الكاشير يظن أن السقف خطأ. الهامش يمنع ضجيج العوم.
    //
    // وبعد التصحيح: هذا السبب لا يظهر إلا مع openQty > 0، لأن remainingPaid
    // أقل من سعر وحدة (ومعه مال باقٍ) يعني أن شيئًا لم يُسترد كاملًا ⇒
    // openQty ≥ 1. والشرط `remainingPaid > 0` لازم: بدونه كان السقف 0 بعد
    // إغلاق الفاتورة يوصف بأنه «أقل من السعر»، فيُشرح سقف لا وجود له.
    const unitCapBelowPrice = remainingPaid > 0
      && unitCap < roundMoney(unitPrice, dp) - moneyEpsilon(dp);

    const saleCash = this.conn.prepare(
      "SELECT wallet_id FROM cash_ledger WHERE ref = ? AND kind = 'in' ORDER BY id LIMIT 1"
    ).get(`accessory_sale_${row.id}`);

    const walletId = saleCash ? Number(saleCash.wallet_id) : null;
    const drawerBalance = walletId === null ? null : this._walletBalance(walletId);

    return {
      kind: 'accessory',
      saleId: Number(row.id),
      invoiceNumber: row.invoice_number,
      accessoryId: Number(row.accessory_id),
      accessoryName: row.accessory_name,
      stock: Number(row.stock),
      totalQty,
      returnedQty,
      openQty,
      unitPrice: roundMoney(unitPrice, dp),
      paidTotal,
      alreadyRefunded,
      remainingPaid,
      // سقف الوحدة الواحدة، وسقف كل المتاح. الـbackend يقصّ على الكمية
      // المطلوبة، وهو ما يقع بينهما — والشاشة تعرض الطرفين لا الناتج.
      unitCap,
      invoiceCap,
      unitCapBelowPrice,
      status: row.status,
      paymentMethod: row.payment_method,
      createdAt: row.created_at,
      walletId,
      drawerBalance,
      canReturn: openQty > 0 && invoiceCap > 0,
    };
  }

  /**
   * الرقم وحده لا يقول نوعه: ACC- للإكسسوار وSAL- للجهاز. الشاشة تُدخل
   * الرقم، فهذا هو المكان الذي يُقرَّر فيه النوع — مرة واحدة، في الـbackend،
   * لا بفحص بادئة في الواجهة. الترتيب مقصود: الإكسسوار أولًا لأنه الحالة
   * الغالبة، ثم الجهاز عند NotFound فقط — لا عند أي خطأ آخر.
   */
  lookupInvoice(invoiceNumber) {
    try {
      return this.findSaleByInvoice(invoiceNumber);
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err;
      return this.findDeviceSaleByInvoice(invoiceNumber);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // مرتجع الجهاز — البيع كله، وحدة واحدة
  // ══════════════════════════════════════════════════════════════════

  /**
   * بيعة جهاز برقم فاتورتها (SAL-). قراءة خالصة، مثل شقيقتها للإكسسوار.
   *
   * الجهاز وحدة واحدة تُباع مرة واحدة (devices.js:7364/7434)، فلا كمية ولا
   * سقفان: مدفوع واحد، ومتبقٍّ واحد. والمفتاح للاسترداد هو `paid_now` لأن
   * البيع الآجل غير مدعوم — لا مال لم يُقبض بعد كي يُرد.
   */
  findDeviceSaleByInvoice(invoiceNumber) {
    const number = String(invoiceNumber === undefined || invoiceNumber === null ? '' : invoiceNumber).trim();
    if (!number) throw new ValidationError('returns', 'invoiceNumber', 'الحقل «invoiceNumber» مطلوب');

    const dp = this._moneyDp();

    const row = this.conn.prepare(
      `SELECT s.id, s.invoice_number, s.device_id, s.sell_price, s.discount, s.paid_now,
              s.status, s.refund_amount, s.return_invoice_number, s.payment_method,
              s.created_at, s.client_id,
              d.type, d.model, d.storage, d.color, d.imei1, d.status AS device_status
         FROM sales s
         JOIN devices d ON d.id = s.device_id
        WHERE s.invoice_number = ?
        ORDER BY s.id
        LIMIT 1`
    ).get(number);

    if (!row) throw new NotFoundError('returns', `فاتورة البيع «${number}»`);

    const paidTotal = Number(row.paid_now) || 0;
    const alreadyRefunded = Number(row.refund_amount) || 0;
    const refundable = Math.max(0, roundMoney(paidTotal - alreadyRefunded, dp));

    const saleCash = this.conn.prepare(
      "SELECT wallet_id FROM cash_ledger WHERE ref = 'sale' AND kind = 'in' AND note LIKE ? ORDER BY id LIMIT 1"
    ).get(`%فاتورة#${row.id}%`);

    const walletId = saleCash ? Number(saleCash.wallet_id) : null;
    const drawerBalance = walletId === null ? null : this._walletBalance(walletId);

    return {
      kind: 'device',
      saleId: Number(row.id),
      invoiceNumber: row.invoice_number,
      returnInvoiceNumber: row.return_invoice_number || null,
      deviceId: Number(row.device_id),
      label: [row.type, row.model, row.storage, row.color].filter(Boolean).join(' - ') || `جهاز #${row.device_id}`,
      imei1: row.imei1,
      sellPrice: Number(row.sell_price) || 0,
      discount: Number(row.discount) || 0,
      paidTotal,
      alreadyRefunded,
      refundable,
      // الجهاز وحدة واحدة: المتاح 1 ما دام هناك مال، و0 بعد الاسترداد.
      openQty: refundable > 0 ? 1 : 0,
      totalQty: 1,
      status: row.status,
      deviceStatus: row.device_status,
      paymentMethod: row.payment_method,
      createdAt: row.created_at,
      clientId: row.client_id === null || row.client_id === undefined ? null : Number(row.client_id),
      walletId,
      drawerBalance,
      canReturn: refundable > 0 && row.status !== 'returned',
    };
  }

  /**
   * مرتجع جهاز: الجهاز يعود `in_stock`، قيد نقدي واحد يخرج من نفس المحفظة،
   * و`cost_at_sale` لا يُلمس.
   *
   * أين «صف المرتجع»؟ في الأصل ليس للمرتجع صف مستقل: يُكتب على صف البيعة
   * نفسه (status/refund_amount/return_invoice_number، db.js:9758-9762) مع
   * قيد واحد في `cash_ledger` (db.js:9810-9813). هذا ما نفعله: صف واحد في
   * الدفتر + تحديث صف البيعة + إعادة حالة الجهاز. لا جدول ولا عمود جديد.
   */
  createDeviceReturn({ saleId, refundAmount = null, reason = '', walletId = null, openQtySeen = null } = {}) {
    const id = Number(saleId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError('returns', 'saleId', 'الحقل «saleId» مطلوب');
    }

    if (openQtySeen === null || openQtySeen === undefined || String(openQtySeen).trim() === '') {
      throw new ValidationError('returns', 'openQtySeen', 'الحقل «openQtySeen» مطلوب — المتاح كما رأيته');
    }
    const seen = Number(openQtySeen);
    if (!Number.isFinite(seen)) {
      throw new ValidationError('returns', 'openQtySeen', `«openQtySeen» يجب أن يكون رقمًا (وصلك «${openQtySeen}»)`);
    }

    const dp = this._moneyDp();

    return this._tx(() => {
      const db = this.conn;

      const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
      if (!sale) throw new NotFoundError('returns', `فاتورة البيع #${id}`);

      const paidTotal = Number(sale.paid_now) || 0;
      const alreadyRefunded = Number(sale.refund_amount) || 0;
      const refundable = Math.max(0, roundMoney(paidTotal - alreadyRefunded, dp));
      const openQty = refundable > 0 ? 1 : 0;

      if (seen !== openQty) {
        throw new BackendError(
          RETURN_CODES.STALE_VIEW,
          `المتاح تغيّر: رأيت ${seen} وهو الآن ${openQty} — أعد فتح الفاتورة`,
          { saleId: id, seen, available: openQty }
        );
      }
      if (openQty === 0) {
        throw new BackendError(
          RETURN_CODES.NOT_RETURNABLE,
          `البيعة #${id} لا مال فيها قابل للاسترداد`,
          { saleId: id, paidTotal, alreadyRefunded }
        );
      }

      const resolved = resolveRefund(refundAmount, refundable, dp);
      if (resolved.over) {
        throw new BackendError(
          RETURN_CODES.INVALID_AMOUNT,
          `مبلغ الاسترداد المطلوب (${resolved.asked}) أكبر من المدفوع المتاح (${refundable}) — عدّل المبلغ`,
          { saleId: id, requested: resolved.asked, cap: refundable, quantity: 1 }
        );
      }
      const refund = resolved.refund;
      if (!(refund > 0)) {
        throw new BackendError(
          RETURN_CODES.INVALID_AMOUNT,
          `مبلغ المرتجع يجب أن يكون أكبر من صفر (السقف ${refundable})`,
          { saleId: id, maxRefund: refundable, requested: refundAmount }
        );
      }

      const walletType = walletTypeFor(sale.payment_method || 'cash');
      const saleCash = db.prepare(
        "SELECT wallet_id FROM cash_ledger WHERE ref = 'sale' AND kind = 'in' AND note LIKE ? ORDER BY id LIMIT 1"
      ).get(`%فاتورة#${id}%`);

      const cashWalletId = ensureWalletId(
        db,
        walletType,
        walletId !== null && walletId !== undefined && String(walletId).trim() !== ''
          ? walletId
          : (saleCash ? saleCash.wallet_id : null)
      );

      const balance = this._walletBalance(cashWalletId);
      if (refund > balance) {
        throw new BackendError(
          RETURN_CODES.INSUFFICIENT_DRAWER,
          `رصيد الدرج (${balance}) لا يكفي لاسترداد ${refund} — السحب من الخزنة غير مدعوم بعد`,
          { saleId: id, walletId: cashWalletId, balance, refund }
        );
      }

      const returnInvoiceNumber = this._nextReturnInvoiceNumber();

      // الجهاز يعود للمخزون — مرة واحدة. المرتجع الثاني على نفس البيعة مال
      // لا بضاعة: الجهاز عاد بالفعل، فإعادته ثانيةً تجعل المخزون يكذب.
      const dev = db.prepare('SELECT id, status, type, model, storage, color FROM devices WHERE id = ?').get(sale.device_id);
      if (!dev) throw new NotFoundError('returns', `الجهاز #${sale.device_id}`);

      let deviceReturnedNow = false;
      if (dev.status === 'sold') {
        const upd = db.prepare(
          "UPDATE devices SET status = 'in_stock', updated_at = datetime('now','localtime') WHERE id = ? AND status = 'sold'"
        ).run(dev.id);
        if (Number(upd.changes) !== 1) {
          throw new BackendError(
            RETURN_CODES.NOT_RETURNABLE,
            `الجهاز #${dev.id} تغيّرت حالته أثناء المرتجع — لم يُكتب شيء`,
            { saleId: id, deviceId: Number(dev.id), changes: Number(upd.changes) }
          );
        }
        deviceReturnedNow = true;
      } else if (dev.status !== 'in_stock') {
        throw new BackendError(
          RETURN_CODES.NOT_RETURNABLE,
          `الجهاز #${dev.id} حالته «${dev.status}» — لا يعود للمخزون من هذه الحالة`,
          { saleId: id, deviceId: Number(dev.id), status: dev.status }
        );
      }

      // صف البيعة: مغلق، ورقم المرتجع عليه. `cost_at_sale` غير مذكور هنا
      // عن قصد: تكلفة البيعة لقطة تاريخية، وإرجاع البضاعة لا يعيد كتابة التاريخ.
      const refundableAfter = Math.max(0, roundMoney(refundable - refund, dp));
      const status = refundableAfter === 0 ? 'returned' : 'completed';

      db.prepare(
        `UPDATE sales
            SET status = ?, refund_amount = COALESCE(refund_amount, 0) + ?,
                return_reason = ?, returned_at = datetime('now','localtime'),
                return_invoice_number = ?
          WHERE id = ?`
      ).run(status, refund, String(reason || 'مرتجع'), returnInvoiceNumber, id);

      const label = [dev.type, dev.model, dev.storage, dev.color].filter(Boolean).join(' - ') || `جهاز #${dev.id}`;

      const cash = db.prepare(
        `INSERT INTO cash_ledger
           (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
         VALUES ('out', ?, 'return', ?, ?, ?, ?, datetime('now','localtime'))`
      ).run(
        refund,
        `مرتجع ${label} - فاتورة#${id} · ${returnInvoiceNumber}`,
        walletType,
        cashWalletId,
        Number(sale.branch_id) || 1
      );

      return {
        kind: 'device',
        saleId: id,
        invoiceNumber: sale.invoice_number,
        returnInvoiceNumber,
        deviceId: Number(sale.device_id),
        label,
        refundAmount: refund,
        paidTotal,
        alreadyRefunded,
        refundableAfter,
        availableAfter: refundableAfter > 0 ? 1 : 0,
        maxRefund: refundable,
        status,
        deviceStatus: 'in_stock',
        deviceReturnedNow,
        cashEntryId: Number(cash.lastInsertRowid),
        walletType,
        walletId: cashWalletId,
        drawerBalanceBefore: balance,
        drawerBalanceAfter: this._money(balance - refund),
      };
    });
  }
  /**
   * POST return-sale — db.js:9707-9848 حرفًا.
   * @param {object} p جسم الطلب كما وصل
   * @param {{userId:number|null, username:string|null}} actor جلسة الطلب
   * @returns {{ok:true, withdrew_from_safe:number, return_invoice_number:string}}
   */
  returnSale(p, actor) {
    const db = this.conn;
    const dp = this._moneyDp();
    const round = (x) => roundMoney(x, dp);
    p = p || {};
    const saleId = posIntRoute(p.sale_id, 'invalid_sale_id');
    let refund = posNumRoute(p.refund_amount, 'invalid_refund_amount');
    const reason = (p.reason || '').trim();
    const restock = p.restock !== false;
    const isDeferredReturn = p.is_deferred_return === true;
    let retInvoiceNumber = null;

    const returnUserId = (actor && actor.userId) || null;
    const returnUsername = (actor && actor.username) || 'system';

    const sale = db.prepare(`SELECT * FROM sales WHERE id=?`).get(saleId);
    if (!sale) throw routeError(404, 'sale_not_found');
    if (sale.status === 'returned') throw routeError(409, 'already_returned');

    let returnFee = 0;
    if (!isDeferredReturn) {
      const _net = Math.max(0, Number(sale.sell_price || 0) - Number(sale.discount || 0));
      const _collected = round(Number(sale.paid_now || _net || 0));
      if (refund > _collected + 0.005) refund = _collected;
      returnFee = round(Math.max(0, _collected - refund));
    }

    const saleWalletType = sale.payment_method === 'card' ? 'mobile_wallet' : sale.payment_method === 'transfer' ? 'bank' : 'cash';
    const walletType = p.wallet_type || saleWalletType;
    const saleWalletId = p.wallet_id ? parseInt(p.wallet_id) : ensureWalletIdGuard(db, walletType, sale.wallet_id);

    try {
      const withdrew = this._tx(() => {
        let withdrewFromSafe = 0;
        if (!isDeferredReturn && walletType === 'cash') {
          const currentBalance = drawerBalanceRoute(db, walletType, saleWalletId);
          if (refund > currentBalance) {
            const shortfall = round((refund - currentBalance));
            const safeBal = safeWalletBalanceRoute(db, { wallet_id: saleWalletId, wallet_type: walletType }, dp);
            if (safeNegativeBlocked(db) && shortfall > safeBal + 0.005) {
              throw new Error(`INSUFFICIENT_BALANCE:${currentBalance.toFixed(dp)}:${safeBal.toFixed(dp)}`);
            }
            db.prepare(`
              INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
              VALUES ('withdrawal', ?, 'سحب لمرتجع', ?, 'cash', ?, ?, 'return', ?, ?)
            `).run(shortfall, `سحب لتغطية مرتجع بيعة#${saleId}`, walletType, saleWalletId, saleId, returnUsername);
            db.prepare(`
              INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
              VALUES ('in', ?, 'safe_withdraw', ?, ?, ?, ?, ?)
            `).run(shortfall, `سحب من الخزنة لمرتجع بيعة#${saleId}`, walletType, saleWalletId, returnUserId, returnUsername);
            withdrewFromSafe = shortfall;
          }
        }

        retInvoiceNumber = nextReturnInvoiceNumberRoute(db);
        db.prepare(
          "UPDATE sales SET status='returned', refund_amount=?, return_fee=?, return_reason=?, " +
          "returned_at=datetime('now', 'localtime'), return_invoice_number=? WHERE id=?"
        ).run(refund, returnFee, reason, retInvoiceNumber, saleId);
        {
          const supDue = supplierDueOfSaleRowRoute(sale, dp);
          if (supDue > 0) {
            supplierSaleLedger(db, {
              supplierId: sale.buyer_supplier_id, amount: supDue,
              invoiceNumber: retInvoiceNumber, refType: 'pos_sale_return', refId: saleId,
              user: returnUsername, reverse: true,
              note: `مرتجع بيعة للمورد - بيعة#${saleId}`,
            });
          }
        }
        reverseSalesCommission(db, {
          saleType: 'device', saleId, fraction: 1,
          note: `عكس عمولة - مرتجع بيعة#${saleId}`, branchId: currentBranchId(db),
        });
        loyalty.reverseForSaleRef(db, { refType: 'sale', refId: saleId, fraction: 1, note: `عكس نقاط - مرتجع بيعة#${saleId}` });
        const newDeviceStatus = restock ? 'in_stock' : 'scrapped';
        db.prepare(`UPDATE devices SET status=?, updated_at=datetime('now', 'localtime'), notes = COALESCE(notes, '') || ? WHERE id=?`).run(
          newDeviceStatus,
          restock ? '' : ` | تالف من مرتجع فاتورة#${saleId}${reason ? ': ' + reason : ''}`,
          sale.device_id
        );
        const retDev = db.prepare('SELECT type, model, storage, color, purchase_cost, warehouse_id FROM devices WHERE id=?').get(sale.device_id);
        const retDevLabel = retDev ? [retDev.type, retDev.model, retDev.storage, retDev.color].filter(Boolean).join(' - ') : 'جهاز';
        if (!restock && retDev) {
          recordReturnDamageRoute(db, {
            itemType: 'device', itemId: sale.device_id,
            itemName: [retDev.type, retDev.model, retDev.storage].filter(Boolean).join(' ') || `جهاز #${sale.device_id}`,
            qty: 1, unitCost: Number(retDev.purchase_cost || 0),
            reason: `مرتجع تالف - ${retInvoiceNumber} (بيعة#${saleId})${reason ? ': ' + reason : ''}`,
            warehouseId: retDev.warehouse_id, user: returnUsername,
          }, dp);
        }
        if (!isDeferredReturn) {
          db.prepare(`INSERT INTO cash_ledger(kind,amount,ref,note,wallet_type,wallet_id,user_id,username) VALUES ('out',?,'return',?,?,?,?,?)`).run(
            refund, `مرتجع ${retDevLabel} - فاتورة#${saleId}${!restock ? ' (تالف)' : ''}`, walletType, saleWalletId, returnUserId, returnUsername
          );
        }
        logAuditRoute(db, 'SALE_RETURNED', { sale_id: saleId, device_id: sale.device_id, refund_amount: refund, restock, marked_as_scrapped: !restock, wallet_type: isDeferredReturn ? 'deferred' : walletType, withdrew_from_safe: withdrewFromSafe });
        return withdrewFromSafe;
      });
      return { ok: true, withdrew_from_safe: withdrew || 0, return_invoice_number: retInvoiceNumber };
    } catch (txError) {
      if (txError.message && txError.message.startsWith('INSUFFICIENT_BALANCE:')) {
        const [, drawerBal, safeBal] = txError.message.split(':');
        throw routeError(400, `الكاش مش مكفي للمرتجع — درج الكاش: ${drawerBal} ج.م والمتاح في الخزنة (نفس المحفظة): ${safeBal} ج.م. اشحن الخزنة أو اختار محفظة تانية.`);
      }
      throw txError;
    }
  }

  /**
   * POST return-invoice — db.js:8496-9233. Audit-A أصلح عيبَي الأصل:
   * return_all لم يعد يعيد كامل المدفوع/الكمية لبند مُرجع جزئيًا،
   * والبنود المكررة تُرفض. يبقى: بنود الجهاز/الإكسسوار بلا نطاق فرع (قطع
   * الغيار بنطاق فرع الجهاز)، والسحب من الخزنة بلا حارس رصيد في
   * المعالج (تريجر الخزنة السالبة هو الحارس الوحيد)، ورقم RET يُولَّد
   * قبل المعاملة فيُحرق عند فشلها.
   * @param {object} p جسم الطلب كما وصل
   * @param {{userId:number|null, username:string|null}} actor جلسة الطلب
   */
  returnInvoice(p, actor) {
    const db = this.conn;
    const dp = this._moneyDp();
    const round = (x) => roundMoney(x, dp);
    p = p || {};
    const invoiceNumber = p.invoice_number;
    const itemsToReturn = p.items || [];
    const reason = (p.reason || '').trim();
    const returnAll = p.return_all === true;
    const idempotencyKey = typeof p.idempotency_key === 'string' ? p.idempotency_key.trim() : '';
    const restockInvoice = p.restock !== false;
    const lineRestock = (type, saleId) => {
      const li = itemsToReturn.find(r => r && r.item_type === type && r.sale_id === saleId);
      return (li && li.restock !== undefined && li.restock !== null) ? li.restock !== false : restockInvoice;
    };

    if (!invoiceNumber) throw routeError(400, 'رقم الفاتورة مطلوب');
    if (!idempotencyKey) throw routeError(400, 'مفتاح طلب المرتجع مطلوب');
    if (idempotencyKey.length > 200) throw routeError(400, 'مفتاح طلب المرتجع غير صالح');

    const previousReturnRequest = db.prepare(
      'SELECT id FROM return_request_keys WHERE idempotency_key = ?'
    ).get(idempotencyKey);
    if (previousReturnRequest) {
      throw routeError(409, 'تم تنفيذ طلب المرتجع مسبقاً');
    }

    const deviceItems = db.prepare(`
        SELECT s.*, d.type, d.model FROM sales s
        LEFT JOIN devices d ON s.device_id = d.id
        WHERE s.invoice_number = ? AND s.status = 'completed'
      `).all(invoiceNumber);

    const accessoryItems = db.prepare(`
        SELECT am.*, a.name as accessory_name FROM accessory_movements am
        LEFT JOIN accessories a ON am.accessory_id = a.id
        WHERE am.invoice_number = ? AND am.type = 'sale' AND (am.status IS NULL OR am.status = 'completed')
      `).all(invoiceNumber);

    const repairPartItems = db.prepare(`
        SELECT rps.*, rp.name as part_name FROM repair_parts_pos_sales rps
        LEFT JOIN repair_parts rp ON rps.part_id = rp.id
        WHERE ${ownBranchOnly(db, 'rps')} AND rps.invoice_number = ? AND (rps.status IS NULL OR rps.status = 'completed')
      `).all(invoiceNumber);

    if (deviceItems.length === 0 && accessoryItems.length === 0 && repairPartItems.length === 0) {
      throw routeError(404, 'لا توجد عناصر قابلة للإرجاع في هذه الفاتورة');
    }

    let totalRefund = 0;
    const itemsToProcess = [];
    let overQuantity = null;

    const _deferredReturnReq = p.is_deferred_return === true;
    const pickRefund = (requested, maxRefund) => {
      if (_deferredReturnReq || requested === undefined) return maxRefund;
      const n = strictNum(requested);
      if (n === null || n < 0) throw routeError(400, 'مبلغ الاسترداد غير صالح');
      // Violent-audit: فوق السقف كان يُقصّ صامتًا فيتحول الفرق رسومًا
      // بلا علم الكاشير — الرفض الصريح كما في شريحة المرتجع (§5.2).
      if (n > maxRefund + 0.01) throw routeError(400, 'مبلغ الاسترداد أكبر من المستحق');
      return round(Math.min(maxRefund, n));
    };

    // 🛡️ Audit-A: بنود مكررة في نفس الطلب كانت تُعالج مرتين (استرداد
    // وإعادة مخزون مضاعفة)، وreturn_all كان يعيد كامل المدفوع/الكمية
    // لبند مُرجع جزئيًا. السقف تراكمي: المدفوع − ما استُرد، والكمية
    // المتاحة فقط.
    if (!returnAll && Array.isArray(itemsToReturn)) {
      const seenLines = new Set();
      for (const ri of itemsToReturn) {
        if (!ri || typeof ri !== 'object') throw routeError(400, 'بند مرتجع غير صالح');
        const key = `${ri.item_type}:${ri.sale_id}`;
        if (seenLines.has(key)) throw routeError(400, 'بند مرتجع مكرر في نفس الطلب');
        seenLines.add(key);
        if (strictId(ri.sale_id) === null) throw routeError(400, 'بند مرتجع غير صالح');
        if (ri.refund_amount !== undefined
            && (strictNum(ri.refund_amount) === null || strictNum(ri.refund_amount) < 0)) {
          throw routeError(400, 'مبلغ الاسترداد غير صالح');
        }
        // Violent-audit: كمية 0/''/null/true كانت تسقط إلى «المتاح كله»
        // (Number(x)||available) فيُرجع الكل ويُسترد كاملًا بلا قصد.
        if (ri.return_quantity !== undefined && strictId(ri.return_quantity) === null) {
          throw routeError(400, 'كمية المرتجع يجب أن تكون عددًا صحيحًا أكبر من صفر');
        }
      }
    }
    const remainingRefund = (paid, already) => Math.max(0, round((Number(paid) || 0) - (Number(already) || 0)));

    if (returnAll) {
      deviceItems.forEach(item => {
        const netPrice = Math.max(0, Number(item.sell_price || 0) - Number(item.discount || 0));
        const refundAmount = remainingRefund(Number(item.paid_now || netPrice || 0), item.refund_amount);
        if (!(refundAmount > 0)) return;
        totalRefund += refundAmount;
        itemsToProcess.push({ ...item, item_type: 'device', refund_amount: refundAmount, fee_now: 0, line_restock: lineRestock('device', item.id) });
      });
      accessoryItems.forEach(item => {
        const totalQty = Math.abs(Number(item.quantity) || 1);
        const returnedQty = Number(item.returned_quantity) || 0;
        const availableQty = Math.max(0, totalQty - returnedQty);
        const refundAmount = remainingRefund(Number(item.paid_amount || item.total_price || 0), item.refund_amount);
        if (!(refundAmount > 0) || !(availableQty > 0)) return;
        totalRefund += refundAmount;
        itemsToProcess.push({ ...item, item_type: 'accessory', refund_amount: refundAmount, fee_now: 0, line_restock: lineRestock('accessory', item.id), return_quantity: availableQty, total_quantity: totalQty, already_returned: returnedQty });
      });
      repairPartItems.forEach(item => {
        const totalQty = Math.abs(Number(item.quantity) || 1);
        const returnedQty = Number(item.returned_quantity) || 0;
        const availableQty = Math.max(0, totalQty - returnedQty);
        const refundAmount = remainingRefund(Number(item.paid_amount || item.total_price || 0), item.refund_amount);
        if (!(refundAmount > 0) || !(availableQty > 0)) return;
        totalRefund += refundAmount;
        itemsToProcess.push({ ...item, item_type: 'repair_part', refund_amount: refundAmount, fee_now: 0, line_restock: lineRestock('repair_part', item.id), return_quantity: availableQty, total_quantity: totalQty, already_returned: returnedQty });
      });
    } else {
      itemsToReturn.forEach(returnItem => {
        if (returnItem.item_type === 'device') {
          const item = deviceItems.find(d => d.id === returnItem.sale_id);
          if (item) {
            const netPrice = Math.max(0, Number(item.sell_price || 0) - Number(item.discount || 0));
            const maxRefund = remainingRefund(Number(item.paid_now || netPrice || 0), item.refund_amount);
            const refundAmount = pickRefund(returnItem.refund_amount, maxRefund);
            totalRefund += refundAmount;
            itemsToProcess.push({ ...item, item_type: 'device', refund_amount: refundAmount, fee_now: round(maxRefund - refundAmount), line_restock: lineRestock('device', item.id) });
          }
        } else if (returnItem.item_type === 'accessory') {
          const item = accessoryItems.find(a => a.id === returnItem.sale_id);
          if (item) {
            const totalQty = Math.abs(Number(item.quantity) || 1);
            const returnedQty = Number(item.returned_quantity) || 0;
            const availableQty = totalQty - returnedQty;
            const qtyToReturn = Number(returnItem.return_quantity) || availableQty;
            if (qtyToReturn > availableQty) {
              overQuantity = { name: item.name || 'إكسسوار', requested: qtyToReturn, available: availableQty };
              return;
            }
            if (qtyToReturn > 0) {
              const unitPrice = Number(item.paid_amount || item.total_price || 0) / totalQty;
              const maxRefund = Math.min(round(unitPrice * qtyToReturn), remainingRefund(Number(item.paid_amount || item.total_price || 0), item.refund_amount));
              const refundAmount = pickRefund(returnItem.refund_amount, maxRefund);
              const feeNow = round(maxRefund - refundAmount);
              totalRefund += refundAmount;
              itemsToProcess.push({
                ...item,
                item_type: 'accessory',
                refund_amount: refundAmount,
                fee_now: feeNow,
                line_restock: lineRestock('accessory', item.id),
                return_quantity: qtyToReturn,
                total_quantity: totalQty,
                already_returned: returnedQty
              });
            }
          }
        } else if (returnItem.item_type === 'repair_part') {
          const item = repairPartItems.find(r => r.id === returnItem.sale_id);
          if (item) {
            const totalQty = Math.abs(Number(item.quantity) || 1);
            const returnedQty = Number(item.returned_quantity) || 0;
            const availableQty = totalQty - returnedQty;
            const qtyToReturn = Number(returnItem.return_quantity) || availableQty;
            if (qtyToReturn > availableQty) {
              overQuantity = { name: item.name || 'قطعة غيار', requested: qtyToReturn, available: availableQty };
              return;
            }
            if (qtyToReturn > 0) {
              const unitPrice = Number(item.paid_amount || item.total_price || 0) / totalQty;
              const maxRefund = Math.min(round(unitPrice * qtyToReturn), remainingRefund(Number(item.paid_amount || item.total_price || 0), item.refund_amount));
              const refundAmount = pickRefund(returnItem.refund_amount, maxRefund);
              const feeNow = round(maxRefund - refundAmount);
              totalRefund += refundAmount;
              itemsToProcess.push({
                ...item,
                item_type: 'repair_part',
                refund_amount: refundAmount,
                fee_now: feeNow,
                line_restock: lineRestock('repair_part', item.id),
                return_quantity: qtyToReturn,
                total_quantity: totalQty,
                already_returned: returnedQty
              });
            }
          }
        }
      });
    }

    if (overQuantity) {
      throw routeError(400,
        `الكمية المطلوب إرجاعها من "${overQuantity.name}" (${overQuantity.requested}) ` +
        `أكبر من المتاح للإرجاع (${overQuantity.available})`);
    }

    if (itemsToProcess.length === 0) {
      throw routeError(400, 'لم يتم تحديد عناصر صالحة للإرجاع');
    }

    if (totalRefund <= 0) {
      throw routeError(400, 'مبلغ المرتجع يجب أن يكون أكبر من صفر');
    }

    // قبل المعاملة عندهم (db.js:8692): فشل المعاملة يحرق الرقم لا المفتاح.
    const returnInvoiceNumber = nextReturnInvoiceNumberRoute(db);

    const isDeferredReturn = p.is_deferred_return === true;
    const withdrawFromSafe = numRoute(p.withdraw_from_safe, 0);
    const adminApproved = p.admin_approved === true;
    const approvedBy = p.approved_by || null;
    void withdrawFromSafe; void adminApproved;
    let walletType = p.wallet_type || 'cash';
    let walletId = p.wallet_id ? parseInt(p.wallet_id) : null;

    if (!walletId && !p.wallet_type) {
      const methodToWallet = {
        cash: 'cash',
        visa: 'mobile_wallet', card: 'mobile_wallet', instapay: 'mobile_wallet', mobile_wallet: 'mobile_wallet',
        bank: 'bank', transfer: 'bank'
      };
      const derived = new Set();
      for (const it of itemsToProcess) {
        const mapped = methodToWallet[String(it.payment_method || '').trim()];
        if (mapped) derived.add(mapped);
      }
      if (derived.size === 1) {
        walletType = [...derived][0];
      }
    }

    if (!walletId) {
      const defaultWallet = db.prepare(`
          SELECT id FROM payment_wallets
          WHERE ${ownBranchOnly(db, '')} AND type = ? AND is_default = 1 AND is_active = 1
          LIMIT 1
        `).get(walletType);
      if (defaultWallet) {
        walletId = defaultWallet.id;
      }
    }

    const returnUserId = (actor && actor.userId) || null;
    const returnUsername = (actor && actor.username) || null;

    try {
      const result = this._tx(() => {
        try {
          db.prepare(`
            INSERT INTO return_request_keys
              (idempotency_key, invoice_number, return_invoice_number)
            VALUES (?, ?, ?)
          `).run(idempotencyKey, invoiceNumber, returnInvoiceNumber);
        } catch (keyError) {
          if (keyError && String(keyError.code || '').startsWith('SQLITE_CONSTRAINT')) {
            const duplicateError = new Error('duplicate_return_request');
            duplicateError.code = 'E_DUPLICATE_RETURN_REQUEST';
            throw duplicateError;
          }
          throw keyError;
        }

        let actualWithdrawFromSafe = 0;

        if (!isDeferredReturn) {
          if (walletType === 'cash') {
            const currentBalance = drawerBalanceRoute(db, walletType, walletId);
            if (totalRefund > currentBalance) {
              actualWithdrawFromSafe = totalRefund - currentBalance;
              const returnOriginalSaleId = (itemsToProcess.length === 1 && itemsToProcess[0].id) ? itemsToProcess[0].id : null;
              db.prepare(`
                INSERT INTO safe_transactions(type, amount, category, description, payment_method, reference_type, reference_id, created_by)
                VALUES ('withdrawal', ?, 'سحب لمرتجع', ?, 'cash', 'return', ?, ?)
              `).run(
                actualWithdrawFromSafe,
                `سحب لتغطية مرتجع فاتورة#${invoiceNumber}`,
                returnOriginalSaleId,
                approvedBy || 'system'
              );
              db.prepare(`
                INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
                VALUES ('in', ?, 'safe_withdraw', ?, ?, ?, ?, ?)
              `).run(
                actualWithdrawFromSafe,
                `سحب من الخزنة لمرتجع فاتورة#${invoiceNumber}`,
                walletType,
                walletId,
                returnUserId,
                returnUsername
              );
            }
          }
        }

        let devicesReturned = 0;
        let accessoriesReturned = 0;
        let repairPartsReturned = 0;
        let withdrawnFromSafe = actualWithdrawFromSafe;
        let supRefundDue = 0;
        let supRefundSupplierId = null;

        const walletNames = {
          'cash': 'كاش',
          'mobile_wallet': 'محفظة إلكترونية',
          'bank': 'بنك'
        };

        itemsToProcess.forEach(item => {
          const restock = item.line_restock !== false;
          {
            let _revFraction = 1;
            if (item.item_type !== 'device') {
              const _tq = item.total_quantity || Math.abs(Number(item.quantity) || 1);
              const _rq = (item.return_quantity != null)
                ? Number(item.return_quantity)
                : Math.max(0, _tq - (Number(item.returned_quantity) || 0));
              _revFraction = _tq > 0 ? (_rq / _tq) : 1;
            }
            {
              const src = item.item_type === 'device'
                ? db.prepare('SELECT buyer_supplier_id, sell_price, discount, extra_fees, paid_now FROM sales WHERE id = ?').get(item.id)
                : item.item_type === 'accessory'
                  ? db.prepare('SELECT buyer_supplier_id, total_price, paid_amount FROM accessory_movements WHERE id = ?').get(item.id)
                  : db.prepare('SELECT buyer_supplier_id, total_price, paid_amount FROM repair_parts_pos_sales WHERE movement_id = ? OR id = ? LIMIT 1').get(item.movement_id || item.id, item.id);
              if (src && src.buyer_supplier_id) {
                const lineDue = item.item_type === 'device'
                  ? supplierDueOfSaleRowRoute(src, dp)
                  : Math.max(0, (Number(src.total_price) || 0) - Math.max(0, Number(src.paid_amount) || 0));
                supRefundDue += lineDue * _revFraction;
                supRefundSupplierId = src.buyer_supplier_id;
              }
            }
            reverseSalesCommission(db, {
              saleType: item.item_type,
              saleId: item.item_type === 'repair_part' ? (item.movement_id || item.id) : item.id,
              fraction: _revFraction,
              note: `عكس عمولة - مرتجع فاتورة#${invoiceNumber}`,
              branchId: currentBranchId(db),
            });
            const _loyRefType = item.item_type === 'device' ? 'sale'
              : item.item_type === 'accessory' ? 'accessory_sale' : 'repair_part_sale';
            loyalty.reverseForSaleRef(db, {
              refType: _loyRefType, refId: item.id, fraction: _revFraction,
              note: `عكس نقاط - مرتجع فاتورة#${invoiceNumber}`
            });
          }

          if (item.item_type === 'device') {
            db.prepare(`
              UPDATE sales SET status='returned', refund_amount=?, return_fee=?, return_reason=?,
                     returned_at=datetime('now', 'localtime'), return_invoice_number=?
              WHERE id=?
            `).run(item.refund_amount, item.fee_now || 0, reason, returnInvoiceNumber, item.id);

            const newDeviceStatus = restock ? 'in_stock' : 'scrapped';
            const scrapNote = restock ? '' : ` | تالف من مرتجع فاتورة#${invoiceNumber}${reason ? ': ' + reason : ''}`;
            db.prepare(`UPDATE devices SET status=?, updated_at=datetime('now', 'localtime'), notes = COALESCE(notes, '') || ? WHERE id=?`).run(
              newDeviceStatus, scrapNote, item.device_id
            );
            if (!restock) {
              const _dv = db.prepare(`SELECT type, model, storage, purchase_cost, warehouse_id FROM devices WHERE id = ?`).get(item.device_id);
              if (_dv) recordReturnDamageRoute(db, {
                itemType: 'device', itemId: item.device_id,
                itemName: [_dv.type, _dv.model, _dv.storage].filter(Boolean).join(' ') || `جهاز #${item.device_id}`,
                qty: 1, unitCost: Number(_dv.purchase_cost || 0),
                reason: `مرتجع تالف - ${returnInvoiceNumber} (فاتورة#${invoiceNumber})${reason ? ': ' + reason : ''}`,
                warehouseId: _dv.warehouse_id, user: returnUsername,
              }, dp);
            }

            if (!isDeferredReturn) {
              let walletName = walletNames[walletType] || walletType;
              if (walletId) {
                const wallet = db.prepare(`SELECT name FROM payment_wallets WHERE ${ownBranchOnly(db, '')} AND id = ?`).get(walletId);
                if (wallet) walletName = wallet.name;
              }
              if (walletType === 'cash') {
                db.prepare(`INSERT INTO cash_ledger(kind,amount,ref,note,wallet_type,wallet_id,user_id,username) VALUES ('out',?,'return',?,?,?,?,?)`).run(
                  item.refund_amount,
                  `مرتجع فاتورة#${invoiceNumber} - ${item.type} ${item.model}`,
                  walletType,
                  walletId,
                  returnUserId,
                  returnUsername
                );
              } else if (walletType === 'mobile_wallet' || walletType === 'bank') {
                db.prepare(`INSERT INTO cash_ledger(kind,amount,ref,note,wallet_type,wallet_id,user_id,username) VALUES ('out',?,'return',?,?,?,?,?)`).run(
                  item.refund_amount,
                  `مرتجع فاتورة#${invoiceNumber} - ${item.type} ${item.model} (${walletName})`,
                  walletType,
                  walletId,
                  returnUserId,
                  returnUsername
                );
              }
            }

            logAuditRoute(db, 'SALE_RETURNED', {
              invoice_number: invoiceNumber,
              sale_id: item.id,
              device_id: item.device_id,
              refund_amount: item.refund_amount,
              wallet_type: isDeferredReturn ? 'deferred' : walletType
            });

            devicesReturned++;
          } else if (item.item_type === 'accessory') {
            const totalQty = item.total_quantity || Math.abs(Number(item.quantity) || 1);
            const qtyToReturn = item.return_quantity || totalQty;
            const alreadyReturned = item.already_returned || 0;
            const newReturnedTotal = alreadyReturned + qtyToReturn;
            const isFullReturn = newReturnedTotal >= totalQty;

            if (isFullReturn) {
              db.prepare(`
                UPDATE accessory_movements
                SET status='returned', return_reason=?, refund_amount=COALESCE(refund_amount,0)+?,
                    return_fee=COALESCE(return_fee,0)+?,
                    returned_quantity=?, returned_at=datetime('now', 'localtime')
                WHERE id=?
              `).run(reason, item.refund_amount, item.fee_now || 0, totalQty, item.id);
            } else {
              db.prepare(`
                UPDATE accessory_movements
                SET return_reason=?, refund_amount=COALESCE(refund_amount,0)+?,
                    return_fee=COALESCE(return_fee,0)+?,
                    returned_quantity=?, returned_at=datetime('now', 'localtime')
                WHERE id=?
              `).run(reason, item.refund_amount, item.fee_now || 0, newReturnedTotal, item.id);
            }

            const accBeforeRow = db.prepare(`SELECT quantity FROM accessories WHERE id = ?`).get(item.accessory_id);
            const qtyBefore = accBeforeRow ? accBeforeRow.quantity : 0;
            if (restock) {
              db.prepare(`UPDATE accessories SET quantity = quantity + ?, updated_at=datetime('now', 'localtime') WHERE id=?`).run(
                qtyToReturn, item.accessory_id
              );
            }
            const qtyAfter = restock ? qtyBefore + qtyToReturn : qtyBefore;
            if (!restock) {
              const _ac = db.prepare(`SELECT name, purchase_price, warehouse_id FROM accessories WHERE id = ?`).get(item.accessory_id) || {};
              const _cs = (item.cost_at_sale !== null && item.cost_at_sale !== undefined) ? item.cost_at_sale : _ac.purchase_price;
              recordReturnDamageRoute(db, {
                itemType: 'accessory', itemId: item.accessory_id,
                itemName: item.accessory_name || _ac.name || 'إكسسوار',
                qty: qtyToReturn, unitCost: Number(_cs || 0),
                reason: `مرتجع تالف - ${returnInvoiceNumber} (فاتورة#${invoiceNumber})${reason ? ': ' + reason : ''}`,
                warehouseId: _ac.warehouse_id, user: returnUsername,
              }, dp);
            }

            const damagedNote = restock ? '' : ' (تالف)';
            const qtyNote = (qtyToReturn < totalQty ? ` (${qtyToReturn} من ${totalQty})` : '') + damagedNote;
            const unitPriceForDisplay = item.refund_amount / qtyToReturn;

            db.prepare(`
              INSERT INTO accessory_movements (
                accessory_id, type, quantity, quantity_before, quantity_after,
                unit_price, total_price, paid_amount, payment_method,
                client_id, client_name, client_phone, invoice_number, notes, reason, status
              ) VALUES (?, 'return', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed')
            `).run(
              item.accessory_id,
              qtyToReturn,
              qtyBefore,
              qtyAfter,
              unitPriceForDisplay,
              -item.refund_amount,
              -item.refund_amount,
              isDeferredReturn ? 'deferred' : (walletType === 'cash' ? 'cash' : (walletType === 'mobile_wallet' ? 'card' : 'transfer')),
              item.client_id || null,
              item.client_name || null,
              item.client_phone || null,
              returnInvoiceNumber,
              isDeferredReturn ? `مرتجع آجل من فاتورة#${invoiceNumber}${qtyNote}` : `مرتجع من فاتورة#${invoiceNumber}${qtyNote}`,
              reason || 'مرتجع'
            );

            if (!isDeferredReturn) {
              let walletName = walletNames[walletType] || walletType;
              if (walletId) {
                const wallet = db.prepare(`SELECT name FROM payment_wallets WHERE ${ownBranchOnly(db, '')} AND id = ?`).get(walletId);
                if (wallet) walletName = wallet.name;
              }
              if (walletType === 'cash') {
                db.prepare(`INSERT INTO cash_ledger(kind,amount,ref,note,wallet_type,wallet_id,user_id,username) VALUES ('out',?,'accessory_return',?,?,?,?,?)`).run(
                  item.refund_amount,
                  `مرتجع فاتورة#${invoiceNumber} - ${item.accessory_name}${qtyNote}`,
                  walletType,
                  walletId,
                  returnUserId,
                  returnUsername
                );
              } else if (walletType === 'mobile_wallet' || walletType === 'bank') {
                db.prepare(`INSERT INTO cash_ledger(kind,amount,ref,note,wallet_type,wallet_id,user_id,username) VALUES ('out',?,'accessory_return',?,?,?,?,?)`).run(
                  item.refund_amount,
                  `مرتجع فاتورة#${invoiceNumber} - ${item.accessory_name}${qtyNote} (${walletName})`,
                  walletType,
                  walletId,
                  returnUserId,
                  returnUsername
                );
              }
            }

            logAuditRoute(db, 'ACCESSORY_RETURNED', {
              invoice_number: invoiceNumber,
              sale_id: item.id,
              accessory_id: item.accessory_id,
              quantity_returned: qtyToReturn,
              total_quantity: totalQty,
              is_partial: !isFullReturn,
              refund_amount: item.refund_amount,
              wallet_type: isDeferredReturn ? 'deferred' : walletType
            });

            accessoriesReturned++;
          } else if (item.item_type === 'repair_part') {
            const totalQty = item.total_quantity || Math.abs(Number(item.quantity) || 1);
            const qtyToReturn = item.return_quantity || totalQty;
            const alreadyReturned = item.already_returned || 0;
            const newReturnedTotal = alreadyReturned + qtyToReturn;
            const isFullReturn = newReturnedTotal >= totalQty;

            if (isFullReturn) {
              db.prepare(`
                UPDATE repair_parts_pos_sales
                SET status='returned', return_reason=?, refund_amount=COALESCE(refund_amount,0)+?,
                    return_fee=COALESCE(return_fee,0)+?,
                    returned_quantity=?, returned_at=datetime('now', 'localtime')
                WHERE id=?
              `).run(reason, item.refund_amount, item.fee_now || 0, totalQty, item.id);
            } else {
              db.prepare(`
                UPDATE repair_parts_pos_sales
                SET return_reason=?, refund_amount=COALESCE(refund_amount,0)+?,
                    return_fee=COALESCE(return_fee,0)+?,
                    returned_quantity=?, returned_at=datetime('now', 'localtime')
                WHERE id=?
              `).run(reason, item.refund_amount, item.fee_now || 0, newReturnedTotal, item.id);
            }

            if (restock) {
              db.prepare(`UPDATE repair_parts SET qty = qty + ? WHERE id=?`).run(
                qtyToReturn, item.part_id
              );
            }

            if (!restock) {
              const _rp = db.prepare(`SELECT name, unit_cost FROM repair_parts WHERE id = ?`).get(item.part_id) || {};
              const _cs = (item.cost_price !== null && item.cost_price !== undefined) ? item.cost_price : _rp.unit_cost;
              recordReturnDamageRoute(db, {
                itemType: 'repair_part', itemId: item.part_id,
                itemName: item.part_name || _rp.name || 'قطعة غيار',
                qty: qtyToReturn, unitCost: Number(_cs || 0),
                reason: `مرتجع تالف - ${returnInvoiceNumber} (فاتورة#${invoiceNumber})${reason ? ': ' + reason : ''}`,
                warehouseId: null, user: returnUsername,
              }, dp);
            }

            const qtyNote = (qtyToReturn < totalQty ? ` (${qtyToReturn} من ${totalQty})` : '') + (restock ? '' : ' (تالف)');

            db.prepare(`
              INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note)
              VALUES (?, 'return', ?, ?, ?)
            `).run(
              item.part_id,
              qtyToReturn,
              item.refund_amount / qtyToReturn,
              isDeferredReturn ? `مرتجع آجل من فاتورة#${invoiceNumber}${qtyNote}` : `مرتجع من فاتورة#${invoiceNumber}${qtyNote}`
            );

            if (!isDeferredReturn) {
              let walletName = walletNames[walletType] || walletType;
              if (walletId) {
                const wallet = db.prepare(`SELECT name FROM payment_wallets WHERE ${ownBranchOnly(db, '')} AND id = ?`).get(walletId);
                if (wallet) walletName = wallet.name;
              }
              if (walletType === 'cash') {
                db.prepare(`INSERT INTO cash_ledger(kind,amount,ref,note,wallet_type,wallet_id,user_id,username) VALUES ('out',?,'repair_part_return',?,?,?,?,?)`).run(
                  item.refund_amount,
                  `مرتجع فاتورة#${invoiceNumber} - ${item.part_name}${qtyNote}`,
                  walletType,
                  walletId,
                  returnUserId,
                  returnUsername
                );
              } else if (walletType === 'mobile_wallet' || walletType === 'bank') {
                db.prepare(`INSERT INTO cash_ledger(kind,amount,ref,note,wallet_type,wallet_id,user_id,username) VALUES ('out',?,'repair_part_return',?,?,?,?,?)`).run(
                  item.refund_amount,
                  `مرتجع فاتورة#${invoiceNumber} - ${item.part_name}${qtyNote} (${walletName})`,
                  walletType,
                  walletId,
                  returnUserId,
                  returnUsername
                );
              }
            }

            logAuditRoute(db, 'REPAIR_PART_RETURNED', {
              invoice_number: invoiceNumber,
              sale_id: item.id,
              part_id: item.part_id,
              quantity_returned: qtyToReturn,
              total_quantity: totalQty,
              is_partial: !isFullReturn,
              refund_amount: item.refund_amount,
              wallet_type: isDeferredReturn ? 'deferred' : walletType
            });

            repairPartsReturned++;
          }
        });

        if (supRefundSupplierId && supRefundDue > 0.005) {
          supplierSaleLedger(db, {
            supplierId: supRefundSupplierId,
            amount: round(supRefundDue),
            invoiceNumber: returnInvoiceNumber,
            refType: 'pos_sale_return', refId: null,
            user: returnUsername, reverse: true,
            note: 'مرتجع بيعة للمورد - فاتورة ' + invoiceNumber,
          });
        }

        return { devicesReturned, accessoriesReturned, repairPartsReturned, withdrawnFromSafe, walletType };
      });

      if (result.withdrawnFromSafe > 0) {
        logAuditRoute(db, 'RETURN_WITH_SAFE_WITHDRAW', {
          invoice_number: invoiceNumber,
          total_refund: totalRefund,
          withdrawn_from_safe: result.withdrawnFromSafe,
          approved_by: approvedBy
        });
      }

      return {
        ok: true,
        invoice_number: invoiceNumber,
        return_invoice_number: returnInvoiceNumber,
        items_returned: itemsToProcess.length,
        devices_returned: result.devicesReturned,
        accessories_returned: result.accessoriesReturned,
        repair_parts_returned: result.repairPartsReturned,
        total_refund: totalRefund,
        withdrawn_from_safe: result.withdrawnFromSafe || 0
      };
    } catch (txError) {
      if (txError && txError.code === 'E_DUPLICATE_RETURN_REQUEST') {
        throw routeError(409, 'تم تنفيذ طلب المرتجع مسبقاً');
      }
      throw txError;
    }
  }

}

module.exports = { ReturnBackend, RETURN_CODES, resolveRefund, openUnits };
