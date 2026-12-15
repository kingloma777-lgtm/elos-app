'use strict';

/**
 * يوم عمل — فتح شفت، بيع جهاز، بيع إكسسوار، مرتجع جهاز، توريد مخزون،
 * مصروف، تقفيل شفت.
 *
 * **لماذا وحدة جديدة.** المراحل 3–5 بنت البيع والمرتجع (slice · devices ·
 * returns). ولم يكن عندنا كاتب للتوريد ولا للمصروف ولا للتقفيل — ولا مسار
 * في `ROUTES` يكتبها. فكان «يوم عمل» في الاختبار يُكتب بـ`INSERT` مباشر،
 * وهذا يقيس SQL الاختبار لا الشريحة. هنا الشريحة.
 *
 * **قاعدة المال.** لا جمع ولا طرح في JavaScript. كل رقم إجمالي أو فرق أو
 * متبقٍّ يخرج من `SELECT` واحد: `qty * unit_cost`، `SUM(...)`، `MAX(0, …)`.
 * `ROUND(?, ?)` تقريب العملة يقع في SQL أيضًا (منازل العملة من الإعداد).
 * ما في JS هو تمرير الوسائط وقراءة العمود.
 *
 * **النماذج منقول عنهم:**
 *   · حركة توريد إكسسوار: `accessory_movements` بالنوع الذي يرسله الطلب —
 *     `'purchase'` للإكسسوار و`'in'` لقطع الغيار (`db.js:29982`، و
 *     `js/item-purchases-adapter.js:100`).
 *   · الخزنة للتوريد: `safe_transactions(type='purchase')` **بلا** قيد درج —
 *     نصّ تعليقهم عند db.js:30146: «مشتريات الإكسسوارات تخصم من الخزنة
 *     (safe_transactions) فقط ولا تؤثر على درج الكاش». القيد السابق في
 *     `cash_ledger` كان ينقص الدرج بمبلغ لم يخرج منه.
 *   · المصروف: `safe_transactions(type='expense')` + قيد درج `kind='out'`
 *     (db.js:9766). الفئة `operating_expense` هي التي يعدّها البيان مصروفًا
 *     تشغيليًا (`db/stats.js` — `EXPENSE_KEYS`).
 *   · التقفيل: صفّ في `shift_closings` ثم **ختم** صفوف الدرج بـ`shift_id`
 *     (db.js:20229 ثم 20252) — الختم بالنافذة الزمنية هو ما يجعل المجاميع
 *     تُقرأ بـ`WHERE shift_id = ?` لا بنافذة وقت قابلة للانزلاق.
 */

const { CODES, BackendError, ValidationError, NotFoundError } = require('./errors');
const { moneyDp } = require('./money');
const { ensureWalletId, walletTypeFor } = require('./wallets');
const { withTransaction } = require('./tx');
const { trackCostChange } = require('./inventory-revaluation');
const { walletAvailable, safeNegativeBlocked } = require('./safe-balance');

function reqNumber(field, v, { min = null, allowZero = true } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ValidationError('day', field, `«${field}» يجب أن يكون رقمًا`);
  if (!allowZero && n === 0) throw new ValidationError('day', field, `«${field}» يجب أن يكون أكبر من صفر`);
  if (min !== null && n < min) throw new ValidationError('day', field, `«${field}» لا يقل عن ${min}`);
  return n;
}

function reqString(field, v) {
  if (v === undefined || v === null || String(v).trim() === '') {
    throw new ValidationError('day', field, `الحقل «${field}» مطلوب`);
  }
  return String(v).trim();
}

class DayBackend {
  constructor({ db } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة ليوم العمل');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  /** منازل العملة — تُقرأ من الإعداد عند كل استخدام. */
  moneyDp() { return moneyDp(this.conn); }

  /** `qty × unitCost` في SQL، لا في JS. */
  _product(a, b) {
    return Number(this.conn.prepare('SELECT ROUND(? * ?, ?) AS v').get(Number(a), Number(b), this.moneyDp()).v);
  }

  // ══════════════════════════════════════════════════════════════
  // ١. فتح الشفت
  // ══════════════════════════════════════════════════════════════
  /**
   * صفّ `shift_closings` بـ`is_open = 1` هو نافذة الشفت: `closed_at` وقت
   * الفتح، و`expected_cash` الرصيد الافتتاحي. لا جدول جديد.
   *
   * يرفض فتح شفت ثانٍ ما دام الأول مفتوحًا — شفتان مفتوحان يجعلان كل
   * مجموع لاحق قابلًا لقراءتين.
   */
  openShift({ userId = null, username = null, openingCash = 0, branchId = 1 } = {}) {
    const opening = reqNumber('openingCash', openingCash, { min: 0 });

    return this._tx(() => {
      const open = this.conn.prepare(
        'SELECT id FROM shift_closings WHERE is_open = 1 AND branch_id = ? LIMIT 1'
      ).get(Number(branchId) || 1);
      if (open) {
        throw new BackendError(CODES.CONFLICT, `يوجد شفت مفتوح بالفعل (#${open.id})`, { shiftId: Number(open.id) });
      }

      const info = this.conn.prepare(`
        INSERT INTO shift_closings
          (shift_date, closed_by, user_id, expected_cash, actual_cash, cash_difference,
           total_to_safe, is_open, branch_id, closed_at)
        VALUES (date('now','localtime'), ?, ?, ?, 0, 0, 0, 1, ?, datetime('now','localtime'))
      `).run(username, userId === null ? null : Number(userId), opening, Number(branchId) || 1);

      const shiftId = Number(info.lastInsertRowid);
      return { shiftId, openingCash: opening, openedAt: this._openedAt(shiftId) };
    });
  }

  _openedAt(shiftId) {
    const row = this.conn.prepare('SELECT closed_at FROM shift_closings WHERE id = ?').get(Number(shiftId));
    return row ? row.closed_at : null;
  }

  /**
   * النقد المتوقع في الدرج — **تعريف واحد** يستعمله التقفيل والاختبار.
   *
   * الشرط يقبل الصفوف المختومة بالشفت **وأيضًا** غير المختومة التي وقعت بعد
   * وقت الفتح: البيع والمرتجع لا يكتبان `shift_id` (لا يعرفان الشفت)، فالختم
   * يقع في `closeShift`. قبل الختم يلزم هذا الشرط، وبعده ينطبق نصفه الأول
   * وحده — فالدالة تعطي نفس الرقم قبل التقفيل وبعده. لو كان لها تعريفان
   * لاختلف الرقم الذي يُقاس عن الرقم الذي يُكتب.
   */
  expectedCash(shiftId) {
    const id = Number(shiftId);
    const shift = this.conn.prepare('SELECT expected_cash, closed_at, branch_id FROM shift_closings WHERE id = ?').get(id);
    if (!shift) throw new NotFoundError('day', `الشفت #${id}`);

    const row = this.conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) AS net
      FROM cash_ledger
      WHERE branch_id = ?
        AND (shift_id = ?
             OR (shift_id IS NULL AND datetime(created_at) >= datetime(?)))
    `).get(Number(shift.branch_id) || 1, id, shift.closed_at);

    return Number(this.conn.prepare('SELECT ROUND(? + ?, ?) AS v')
      .get(Number(shift.expected_cash), Number(row.net), this.moneyDp()).v);
  }

  // ══════════════════════════════════════════════════════════════
  // ٥. توريد مخزون — `POST /accessory-movements`
  // ══════════════════════════════════════════════════════════════
  /**
   * حركة إكسسوار واحدة — منقولة من `db.js:29982-30290`.
   *
   * **كاتب واحد للمخزون.** لا نسخة ثانية تلمس `accessories.quantity`: كل
   * زيادة أو نقص في كمية إكسسوار تمرّ من هنا، والحركة (`accessory_movements`)
   * تُكتب في نفس المعاملة — فلا كمية بلا حركة ولا حركة بلا كمية.
   *
   * الفروق عن النسخة السابقة لهذه الدالة — كلها تصحيح لا توسيع:
   *   · `type` يأتي من الطلب. الإكسسوار في شاشتهم `'purchase'` وقطع الغيار
   *     `'in'` (`js/item-purchases-adapter.js:100`)، والنسخة السابقة كانت
   *     تكتب `'in'` دائمًا فتختفي توريدات الإكسسوار من شاشتها.
   *   · `total_price` يُقرأ من الطلب إن وُجد — فهو يحمل الرسوم الموزَّعة
   *     (`additional_fees`)، و`qty × unitCost` لا يعرفها.
   *   · المدفوع يُسجَّل في `safe_transactions` لا في `cash_ledger`: الأصل
   *     يقولها صريحًا عندهم (db.js:30146) «مشتريات الإكسسوارات تخصم من الخزنة
   *     (safe_transactions) فقط ولا تؤثر على درج الكاش». قيد الدرج السابق كان
   *     ينقص الدرج بمبلغ لم يخرج منه، فيظهر فرق في التقفيل.
   *   · المورد: رصيد `suppliers.balance` يزيد بالمتبقي، ويُكتب صفّا
   *     `supplier_transactions` (توريد + سداد) — بلوك `if (supplierId)` عندهم.
   *   · التوريد بـ«آخر سعر» يغيّر تكلفة المخزون القديم، فيُسجَّل الفرق في
   *     `inventory_cost_changes` (db.js:30071). بلا هذا ينقص رأس المال بلا سبب.
   *   · `is_active = 1` في البحث عن الصنف (db.js:30015) — صنف مؤرشف لا يُورَّد.
   *
   * ما **لم** يُنقل بعد، ويُرفض صراحةً بدل تنفيذ شكلّي:
   *   · أنواع الحركة غير التوريد (`sale`/`return`/`damage`/`adjustment`) لها
   *     في الأصل معالجة مالية مختلفة تمامًا (درج + خزنة + دين عميل). المسار
   *     يرفضها بـ501 مسمّى (انظر `elos-db.js`)، فلا تُكتب حركة ناقصة الأثر.
   *   · `itemLocation` وحرّاس الخزنة السالبة (`safeNegativePolicy`) — الحارس
   *     منقول، وتحديث موقع الصنف مؤجّل (يحتاج `itemLocation` كاملًا).
   *
   * @returns {{movementId:number, itemId:number, itemName:string, quantity:number,
   *   unitCost:number, total:number, paid:number, quantityBefore:number,
   *   quantityAfter:number, supplierId:number|null, supplierDebt:number,
   *   balanceWarning:string|null, newQuantity:number}}
   */
  purchaseStock({
    itemId, quantity, unitCost = 0, type = 'in',
    totalPrice = null, supplierId = null, clientId = null,
    paidNow = null, paymentMethod = 'cash', walletId = null,
    notes = '', reason = '', referenceType = 'manual', referenceId = null,
    warehouseId = null, location = '',
    userId = null, username = null, weightedAvg = false, branchId = 1,
  } = {}) {
    const id = reqNumber('itemId', itemId, { min: 1 });
    const moveType = reqString('type', type);
    const qty = reqNumber('quantity', quantity, { min: null, allowZero: false });
    const cost = reqNumber('unitCost', unitCost, { min: 0 });
    const method = String(paymentMethod || 'cash').trim().toLowerCase();

    // طرق الدفع الثلاث المعروفة + الآجل. غيرها خطأ إدخال لا سقوط صامت على نقد.
    const WALLET_BY_METHOD = { cash: 'cash', mobile_wallet: 'mobile_wallet', bank: 'bank', deferred: null };
    const SAFE_METHOD = { cash: 'cash', mobile_wallet: 'transfer', bank: 'transfer', deferred: 'cash' };
    if (!Object.prototype.hasOwnProperty.call(WALLET_BY_METHOD, method)) {
      throw new ValidationError('day', 'paymentMethod', `طريقة الدفع «${method}» غير معروفة`);
    }
    const walletType = WALLET_BY_METHOD[method];
    const safeMethod = SAFE_METHOD[method];
    const branch = Number(branchId) || 1;

    return this._tx(() => {
      const db = this.conn;

      const item = db.prepare(
        'SELECT id, name, quantity, purchase_price FROM accessories WHERE id = ? AND is_active = 1'
      ).get(id);
      if (!item) throw new NotFoundError('day', `الصنف #${id}`);

      const before = Number(item.quantity);
      const after = before + qty;
      if (after < 0 && !['damage', 'adjustment'].includes(moveType)) {
        throw new ValidationError('day', 'quantity', 'الكمية غير كافية');
      }

      // الآجل دين على مورد بالتعريف — بلا مورد يتبخّر الدين (db.js:30032).
      if (moveType === 'purchase' && method === 'deferred' && !supplierId) {
        throw new ValidationError('day', 'supplierId',
          'التوريد الآجل لازم يُسجَّل على مورد — اختر المورد أولًا أو غيّر طريقة الدفع');
      }

      const total = (totalPrice === null || totalPrice === undefined || totalPrice === '')
        ? this._product(qty, cost)
        : reqNumber('totalPrice', totalPrice, { min: 0 });
      const paid = (paidNow === null || paidNow === undefined || paidNow === '')
        ? total
        : reqNumber('paidNow', paidNow, { min: 0 });

      // حارس الخزنة السالبة — قبل أي كتابة، فلا حركة يتيمة (db.js:30039).
      let balanceWarning = null;
      if (moveType === 'purchase' && total > 0 && paid > 0 && method !== 'deferred') {
        const avail = this._walletAvailable(db, walletType, walletId, branch);
        if (this._safeNegativeBlocked(db) && avail < paid) {
          const names = { cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };
          throw new ValidationError('day', 'paidNow',
            `رصيد ${names[walletType] || 'المحفظة'} غير كافٍ (المتاح ${avail.toFixed(this.moneyDp())} ج.م، المطلوب ${paid.toFixed(this.moneyDp())} ج.م). اشحن الخزنة أولًا أو سجّل المدفوع فعليًا والباقي آجل.`);
        }
        if (avail < paid) {
          balanceWarning = `تحذير: رصيد ${walletType} غير كافٍ — المتاح ${avail.toFixed(this.moneyDp())}`;
        }
      }

      const cashWalletId = walletType ? ensureWalletId(db, walletType, walletId) : null;

      // ── تحديث الكمية والتكلفة ──────────────────────────────────
      const setQty = (newQty, newCost) => db.prepare(
        "UPDATE accessories SET quantity = ?, purchase_price = ?, updated_at = datetime('now','localtime') WHERE id = ?"
      ).run(newQty, newCost, id);

      if (moveType === 'purchase' && cost > 0) {
        const oldCost = Number(item.purchase_price) || 0;
        const isAvg = weightedAvg === true && before > 0 && oldCost > 0;
        let newCost = cost;
        if (isAvg) {
          // المتوسط المرجّح: قيمة القديم + قيمة الجديد ÷ الكمية الجديدة.
          newCost = Number(db.prepare('SELECT ROUND((? * ? + ? * ?) / ?, ?) AS v')
            .get(before, oldCost, qty, cost, after, this.moneyDp()).v);
          setQty(after, newCost);
        } else {
          // آخر سعر: قيمة القديم تتغيّر ⇒ إعادة تقييم تُسجَّل.
          trackCostChange(db, {
            type: 'accessory', ids: [id], source: 'receive_last_price',
            user: username || 'system',
          }, () => setQty(after, cost));
        }
      } else {
        db.prepare("UPDATE accessories SET quantity = ?, updated_at = datetime('now','localtime') WHERE id = ?")
          .run(after, id);
      }

      if (moveType === 'purchase' && warehouseId !== null && warehouseId !== undefined && warehouseId !== '') {
        const wid = Number(warehouseId);
        if (Number.isInteger(wid) && wid > 0) {
          db.prepare("UPDATE accessories SET warehouse_id = ?, updated_at = datetime('now','localtime') WHERE id = ?")
            .run(wid, id);
        }
      }
      if (moveType === 'purchase' && String(location || '').trim()) {
        db.prepare("UPDATE accessories SET location = ?, updated_at = datetime('now','localtime') WHERE id = ?")
          .run(String(location).trim(), id);
      }

      // ── الحركة ────────────────────────────────────────────────
      const mv = db.prepare(`
        INSERT INTO accessory_movements
          (accessory_id, type, quantity, quantity_before, quantity_after,
           unit_price, total_price, reference_type, reference_id,
           supplier_id, client_id, notes, reason, user_id, paid_amount, payment_method,
           branch_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
      `).run(
        id, moveType, qty, before, after, cost, total,
        referenceType || 'manual',
        referenceId === null || referenceId === undefined || referenceId === '' ? null : Number(referenceId),
        supplierId === null || supplierId === undefined || supplierId === '' ? null : Number(supplierId),
        clientId === null || clientId === undefined || clientId === '' ? null : Number(clientId),
        String(notes || ''), String(reason || ''),
        this._userIdOrNull(db, userId),
        paid, method, branch
      );
      const movementId = Number(mv.lastInsertRowid);

      // ── الأثر المالي للتوريد ──────────────────────────────────
      let supplierDebt = 0;
      let safeId = null;

      if (moveType === 'purchase' && total > 0) {
        // ١. الخزنة: المدفوع الآن، غير الآجل. لا درج — الأصل صريح (db.js:30146).
        if (paid > 0 && method !== 'deferred') {
          const st = db.prepare(`
            INSERT INTO safe_transactions
              (type, amount, category, description, payment_method,
               wallet_type, wallet_id, reference_type, reference_id, created_by, branch_id, created_at)
            VALUES ('purchase', ?, 'مشتريات إكسسوارات', ?, ?, ?, ?, 'accessory_movement', ?, ?, ?, datetime('now','localtime'))
          `).run(
            paid, `توريد ${item.name} - ${Math.abs(qty)} قطعة`, safeMethod, walletType,
            cashWalletId, movementId, username || 'system', branch
          );
          safeId = Number(st.lastInsertRowid);
        }

        // ٢. المورد: المتبقي دين، والدفتر يشهد بالحركتين.
        if (supplierId !== null && supplierId !== undefined && supplierId !== '') {
          const sid = Number(supplierId);
          const supplier = db.prepare('SELECT id, balance FROM suppliers WHERE id = ?').get(sid);
          if (!supplier) throw new NotFoundError('day', `المورد #${sid}`);

          const balanceBefore = Number(supplier.balance) || 0;
          const remaining = Number(db.prepare('SELECT ROUND(? - ?, ?) AS v').get(total, paid, this.moneyDp()).v);
          if (remaining > 0) {
            db.prepare('UPDATE suppliers SET balance = balance + ? WHERE id = ?').run(remaining, sid);
            supplierDebt = remaining;
          }
          const balanceAfter = Number(db.prepare('SELECT ROUND(? + ?, ?) AS v')
            .get(balanceBefore, remaining, this.moneyDp()).v);

          const stx = db.prepare(`
            INSERT INTO supplier_transactions
              (supplier_id, type, amount, balance_before, balance_after, payment_method,
               reference_type, reference_id, notes, created_by, branch_id)
            VALUES (?, ?, ?, ?, ?, ?, 'quick_purchase', ?, ?, ?, ?)
          `);
          stx.run(sid, 'purchase', total, balanceBefore, balanceAfter, method, movementId,
            `توريد سريع: ${item.name} (${qty} قطعة)`, username || 'system', branch);
          if (paid > 0) {
            stx.run(sid, 'payment', paid, balanceAfter, balanceAfter, method, movementId,
              `سداد توريد سريع: ${item.name}`, username || 'system', branch);
          }
        } else {
          const remaining = Number(db.prepare('SELECT ROUND(? - ?, ?) AS v').get(total, paid, this.moneyDp()).v);
          if (remaining > 0) supplierDebt = remaining;
        }
      }

      return {
        movementId, itemId: id, itemName: item.name, type: moveType, quantity: qty,
        unitCost: cost, total, paid, quantityBefore: before, quantityAfter: after,
        newQuantity: after, supplierId: supplierId === null || supplierId === undefined || supplierId === '' ? null : Number(supplierId),
        supplierDebt, safeId, balanceWarning,
      };
    });
  }

  /**
   * `accessory_movements.user_id` مفتاح خارجي إلى `users` — وهي **فارغة**
   * عندنا: جدول حساباتنا `auth_users` (المرحلة 13). فتمرير معرّف `auth_users`
   * هنا يفشل بـ`FOREIGN KEY constraint failed`. الأصل يكتب `user_id` لأن
   * `users` عنده هي جدول الحسابات.
   *
   * الحل: نكتب المعرّف **فقط** إن كان له صفّ حقيقي في `users` (يحدث عند
   * مزامنة قاعدة أصلية)، وإلا `NULL` — والاسم يُكتب في `username` وهو
   * العمود الذي تقرأه الشاشة. لا معرّف مخترع ولا فقدان لهوية الفاعل.
   */
  _userIdOrNull(db, userId) {
    if (userId === null || userId === undefined || userId === '') return null;
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
    return row ? id : null;
  }

  /**
   * رصيد المحفظة المتاح — نفس تعريف الأصل (db.js:30038): داخل − خارج.
   * التعريف نفسه في `safe-balance.js` لأن كاتبَي التوريد (إكسسوار وقطعة
   * صيانة) يحتاجانه معًا؛ لا نسختان تختلفان بعد أول تعديل.
   */
  _walletAvailable(db, walletType, walletId, branch) {
    return walletAvailable(db, walletType, walletId, branch, this.moneyDp());
  }

  /** هل سياسة الخزنة تمنع السالب؟ الافتراضي «منع» كما عندهم (db.js:464). */
  _safeNegativeBlocked(db) {
    return safeNegativeBlocked(db);
  }

  // ══════════════════════════════════════════════════════════════
  // ٦. مصروف تشغيلي
  // ══════════════════════════════════════════════════════════════
  /**
   * صفّ `safe_transactions` **وقيد درج** — الاثنان معًا، كما عندهم
   * (db.js:9766): بلا قيد الدرج لا ينقص النقد، وبلا صفّ الخزنة لا يظهر
   * المصروف في البيان. الفئة `operating_expense` هي التي يعدّها
   * `profitExpenseWhere` مصروفًا تشغيليًا.
   */
  recordExpense({
    shiftId = null, amount, category = 'operating_expense', note = '',
    paymentMethod = 'cash', walletId = null, userId = null, username = null, branchId = 1,
  } = {}) {
    const value = reqNumber('amount', amount, { min: 0, allowZero: false });
    const method = String(paymentMethod || 'cash').trim().toLowerCase();
    const walletType = walletTypeFor(method);

    return this._tx(() => {
      const db = this.conn;
      const cashWalletId = ensureWalletId(db, walletType, walletId);

      const safe = db.prepare(`
        INSERT INTO safe_transactions
          (type, amount, category, sub_type, description, payment_method,
           wallet_type, wallet_id, affects_profit, created_by, branch_id, created_at)
        VALUES ('expense', ?, ?, 'operating_expense', ?, ?, ?, ?, 1, ?, ?, datetime('now','localtime'))
      `).run(
        value, String(category), String(note || ''), method, walletType,
        cashWalletId, username, Number(branchId) || 1
      );
      const safeId = Number(safe.lastInsertRowid);

      const cash = db.prepare(`
        INSERT INTO cash_ledger
          (kind, amount, ref, note, wallet_type, wallet_id, user_id, username, shift_id, category, branch_id, created_at)
        VALUES ('out', ?, ?, ?, ?, ?, ?, ?, ?, 'operating_expense', ?, datetime('now','localtime'))
      `).run(
        value, `safe_${safeId}`, String(note || ''), walletType, cashWalletId,
        userId === null ? null : Number(userId), username,
        shiftId === null ? null : Number(shiftId), Number(branchId) || 1
      );

      return {
        safeId, cashEntryId: Number(cash.lastInsertRowid),
        amount: value, category: String(category), walletId: cashWalletId,
      };
    });
  }

  // ══════════════════════════════════════════════════════════════
  // ٧. تقفيل الشفت
  // ══════════════════════════════════════════════════════════════
  /**
   * يختم صفوف الدرج بـ`shift_id` (نفس ترتيبهم: التقفيلة أولًا ثم الختم،
   * db.js:20229 → :20252)، ثم يكتب كل مجموع من `SELECT` واحد على
   * `WHERE shift_id = ?`.
   *
   * `cash_difference = actual − expected` في SQL. `total_to_safe` هو
   * النقد المودَع في الخزنة = `actual − opening` بحدّ أدنى صفر — وهو
   * المبلغ الذي **خرج من الدرج** لا الذي بقي فيه.
   */
  closeShift({ shiftId, actualCash, notes = '' } = {}) {
    const id = reqNumber('shiftId', shiftId, { min: 1 });
    const actual = reqNumber('actualCash', actualCash, { min: 0 });

    return this._tx(() => {
      const db = this.conn;
      const shift = db.prepare('SELECT * FROM shift_closings WHERE id = ?').get(id);
      if (!shift) throw new NotFoundError('day', `الشفت #${id}`);
      if (!shift.is_open) {
        throw new BackendError(CODES.CONFLICT, `الشفت #${id} مقفول بالفعل`, { shiftId: id });
      }

      // الختم: كل صفّ درج غير مختوم في نفس الفرع من وقت الفتح فصاعدًا.
      db.prepare(`
        UPDATE cash_ledger SET shift_id = ?
        WHERE shift_id IS NULL AND branch_id = ?
          AND datetime(created_at) >= datetime(?)
      `).run(id, Number(shift.branch_id) || 1, shift.closed_at);

      const sums = db.prepare(`
        SELECT
          COUNT(CASE WHEN ref = 'sale' OR ref LIKE 'accessory_sale_%' THEN 1 END) AS sales_count,
          COALESCE(SUM(CASE WHEN ref = 'sale' OR ref LIKE 'accessory_sale_%' THEN amount ELSE 0 END), 0) AS sales_total,
          COUNT(CASE WHEN kind = 'in' AND NOT (ref = 'sale' OR ref LIKE 'accessory_sale_%') THEN 1 END) AS deposits_count,
          COALESCE(SUM(CASE WHEN kind = 'in' AND NOT (ref = 'sale' OR ref LIKE 'accessory_sale_%') THEN amount ELSE 0 END), 0) AS deposits_total,
          COUNT(CASE WHEN kind = 'out' THEN 1 END) AS withdraws_count,
          COALESCE(SUM(CASE WHEN kind = 'out' THEN amount ELSE 0 END), 0) AS withdraws_total,
          COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) AS net
        FROM cash_ledger WHERE shift_id = ?
      `).get(id);

      // نفس تعريف `expectedCash` — بعد الختم ينطبق نصفه الأول وحده.
      const expected = this.expectedCash(id);

      const diff = Number(this.conn.prepare('SELECT ROUND(? - ?, ?) AS v')
        .get(actual, expected, this.moneyDp()).v);
      const toSafe = Number(this.conn.prepare('SELECT ROUND(MAX(0, ? - ?), ?) AS v')
        .get(actual, Number(shift.expected_cash), this.moneyDp()).v);

      db.prepare(`
        UPDATE shift_closings SET
          is_open = 0, closed_at = datetime('now','localtime'), notes = ?,
          sales_count = ?, sales_cash = ?, sales_card = 0, sales_transfer = 0, sales_total = ?,
          deposits_count = ?, deposits_total = ?, withdraws_count = ?, withdraws_total = ?,
          expected_cash = ?, actual_cash = ?, cash_difference = ?, total_to_safe = ?
        WHERE id = ?
      `).run(
        String(notes || ''), sums.sales_count, sums.sales_total, sums.sales_total,
        sums.deposits_count, sums.deposits_total, sums.withdraws_count, sums.withdraws_total,
        expected, actual, diff, toSafe, id
      );

      return {
        shiftId: id, salesCount: Number(sums.sales_count), salesTotal: Number(sums.sales_total),
        depositsCount: Number(sums.deposits_count), depositsTotal: Number(sums.deposits_total),
        withdrawsCount: Number(sums.withdraws_count), withdrawsTotal: Number(sums.withdraws_total),
        expectedCash: expected, actualCash: actual, cashDifference: diff, totalToSafe: toSafe,
      };
    });
  }

  // ══════════════════════════════════════════════════════════════
  // قراءات — كلها SQL
  // ══════════════════════════════════════════════════════════════
  /** رصيد الخزنة الرئيسية: مجموع حركاتها بإشارتها. */
  treasury(branchId = 1) {
    const row = this.conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) AS v
      FROM cash_ledger WHERE branch_id = ?
    `).get(Number(branchId) || 1);
    return Number(row.v);
  }

  /** مجموع الحركات بإشارتها لكل محفظة — المعادلة التي يجب أن تطابق الخزنة. */
  treasuryByWallet(branchId = 1) {
    return this.conn.prepare(`
      SELECT wallet_type,
             COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) AS v
      FROM cash_ledger WHERE branch_id = ? GROUP BY wallet_type ORDER BY wallet_type
    `).all(Number(branchId) || 1);
  }
}

module.exports = { DayBackend };
