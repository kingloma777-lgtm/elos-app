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
const { moneyDp, moneyEpsilon, roundMoney } = require('./money');
const { ensureWalletId, walletTypeFor, walletBalance } = require('./wallets');
const { withTransaction } = require('./tx');
const { nextInvoiceNumber } = require('./counters');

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
}

module.exports = { ReturnBackend, RETURN_CODES, resolveRefund, openUnits };
