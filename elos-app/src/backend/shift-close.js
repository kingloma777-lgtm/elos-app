'use strict';

/**
 * 🧾 تقفيل الشفت — `POST shift-close` (db.js:20004-21200) منقولًا حرفًا.
 *
 * الفكرة: الواجهة تبعت مجاميع الشفت (مبيعات/إيداعات/سحوبات/تحصيلات/مشتريات
 * POS/فائض سحب…) والسيرفر يكتب في معاملة واحدة:
 *   1) صف `shift_closings` + ختم صفوف الدرج `cash_ledger.shift_id` + إغلاق
 *      `user_shifts` المفتوح لنفس المستخدم على فرع الجهاز.
 *   2) إيداعات/سحوبات الخزنة لكل محفظة من دفتر الدرج نفسه (لا من أرقام
 *      الواجهة): مبيعات الأجهزة/الإكسسوار/قطع الغيار صافيًا، عمولات
 *      التحويلات، تحصيلات العملاء، التحويلات الداخلية (wallet_transfer)،
 *      تحويلات الأموال، فائض سحب الخزنة موزَّعًا نسبيًّا، مصروف مشتريات
 *      POS غير الممول من سحب خزنة، ثم فرق الكاش (زيادة/عجز).
 *   3) حارس الرصيد السالب يعمل بوضع «دفعة» (`__safe_guard_batch`): التريجرز
 *      تسكت جوّه المعاملة، ثم يُفحص الناتج النهائي لكل محفظة اتلمست
 *      (`settleBatch`) قبل الالتزام — فشل = تراجع كامل.
 *
 * الراوت مسجَّل `POST shift-close` تحت مورد `cash_ledger` (كتابة) في البوابة.
 * الأخطاء: `ShiftCloseError` برسالة `{error}` وحالتها (400/500) كما في الأصل.
 */

const { withTransaction } = require('./tx');
const { currentBranchId } = require('./settings');
const { roundMoney, moneyDp } = require('./money');

const BATCH_KEY = '__safe_guard_batch';
const POLICY_KEY = 'safeNegativePolicy';
const BLOCK_MESSAGE = 'رصيد الخزنة غير كافٍ — الرصيد السالب ممنوع في الإعدادات (المحافظ ← الرصيد السالب في الخزنة والمحافظ)';

class ShiftCloseError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ShiftCloseError';
    this.status = status;
  }
}

/** حارس الرصيد السالب — وضع الدفعة (db/safe-negative-guard.js:256-273) */
function beginBatch(db) {
  db.prepare('INSERT OR IGNORE INTO settings(branch_id, key, value) VALUES (0, ?, \'1\')').run(BATCH_KEY);
}
function endBatch(db) {
  try { db.prepare('DELETE FROM settings WHERE key = ?').run(BATCH_KEY); } catch (_e) { /* ignore */ }
}
function settleBatch(db, referenceType, referenceId, balanceOf) {
  const wallets = db.prepare(`SELECT DISTINCT wallet_id, COALESCE(wallet_type, 'cash') AS wallet_type FROM safe_transactions
    WHERE reference_type = ? AND reference_id = ? AND deleted_at IS NULL`).all(referenceType, referenceId);
  const policy = ((db.prepare('SELECT value FROM settings WHERE branch_id = 0 AND key = ?').get(POLICY_KEY) || {}).value) || 'block';
  for (const w of wallets) {
    const bal = Number(balanceOf({ wallet_id: w.wallet_id, wallet_type: w.wallet_type })) || 0;
    if (bal >= -0.005) continue;
    if (policy === 'block') { const e = new Error(BLOCK_MESSAGE); e.code = 'SQLITE_CONSTRAINT_TRIGGER'; throw e; }
    db.prepare('INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after) VALUES (NULL, ?, ?, ?)').run(w.wallet_type, w.wallet_id, roundMoney(bal, moneyDp(db)));
  }
}

class ShiftCloseBackend {
  constructor({ db, safeReport } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة تقفيل الشفت');
    this.app = db;
    this.safeReport = safeReport || null;
  }

  get conn() { return this.app.db; }

  /**
   * POST /shift-close — db.js:20004
   * @param {object} payload جسم الطلب كما ترسله شاشة نقطة البيع
   * @param {{userId?:number, username?:string}} session جلسة المستخدم
   */
  close(p = {}, session = null) {
    const db = this.conn;
    const dp = moneyDp(db);
    const r2 = (v) => roundMoney(v, dp);
    const branchId = currentBranchId(db);
    const ownBranchOnly = (alias) => `${alias ? alias + '.' : ''}branch_id = ${branchId}`;
    const num = (v, f = 0) => { const n = Number(v); return Number.isFinite(n) ? n : f; };
    const fail = (message, status = 400) => { throw new ShiftCloseError(message, status); };
    const safeReport = this.safeReport;

    // 🔐 Get session for user tracking
    const userId = session?.userId || null;
    const username = session?.username || 'system';

    p = p || {};
    // 🛡️ Audit-A: أرقام الشفت من الشاشة كانت تُقبل سالبة/ضخمة فتُودع
    // مبالغ وهمية في الخزنة عند التقفيل.
    for (const [k, v] of Object.entries(p)) {
      if (v === null || v === undefined || v === '') continue;
      if (/_count$/.test(k) && (!Number.isInteger(Number(v)) || Number(v) < 0 || Number(v) > 1000000)) {
        fail('عدد غير صالح في بيانات تقفيل الشفت');
      }
      if (/(_total|_cash|_card|_transfer|_mobile|_bank|final_|_commissions|sales_)/.test(k)
          && typeof v !== 'object'
          && (!Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > 1000000000)) {
        fail('مبلغ غير صالح في بيانات تقفيل الشفت');
      }
    }
    for (const arrKey of ['deposits_details', 'withdraws_details']) {
      if (Array.isArray(p[arrKey])) {
        for (const row of p[arrKey]) {
          const amt = row && (row.amount !== undefined ? row.amount : row.total);
          if (amt !== undefined && (!Number.isFinite(Number(amt)) || Number(amt) < 0 || Number(amt) > 1000000000)) {
            fail('مبلغ غير صالح في تفاصيل تقفيل الشفت');
          }
        }
      }
    }

    // Required data
    const shiftDate = p.shift_date || new Date().toISOString().split('T')[0];
    const closedBy = p.closed_by || username;

    // Sales data
    const salesCount = num(p.sales_count, 0);
    const salesCash = num(p.sales_cash, 0);
    const salesCard = num(p.sales_card, 0);
    const salesTransfer = num(p.sales_transfer, 0);
    const salesTotal = salesCash + salesCard + salesTransfer;

    // Cash drawer transactions (يدوية فقط)
    const depositsCount = num(p.deposits_count, 0);
    const depositsTotal = num(p.deposits_total, 0);
    // إيداعات مفصلة حسب المحفظة
    const depositsTotalCash = num(p.deposits_total_cash, depositsTotal); // fallback للتوافق
    const depositsTotalMobile = num(p.deposits_total_mobile, 0);
    const depositsTotalBank = num(p.deposits_total_bank, 0);
    const withdrawsCount = num(p.withdraws_count, 0);
    const withdrawsTotal = num(p.withdraws_total, 0);
    // سحوبات مفصلة حسب المحفظة
    const withdrawsTotalCash = num(p.withdraws_total_cash, withdrawsTotal); // fallback للتوافق
    const withdrawsTotalMobile = num(p.withdraws_total_mobile, 0);
    const withdrawsTotalBank = num(p.withdraws_total_bank, 0);

    // تفاصيل الإيداعات والسحوبات (للتسجيل المنفصل)
    const depositsDetails = Array.isArray(p.deposits_details) ? p.deposits_details : [];
    const withdrawsDetails = Array.isArray(p.withdraws_details) ? p.withdraws_details : [];

    // Returns (مرتجعات) - مفصلة حسب المحفظة
    const returnsCount = num(p.returns_count, 0);
    const returnsTotal = num(p.returns_total, 0);
    const returnsTotalCash = num(p.returns_total_cash, returnsTotal);
    const returnsTotalMobile = num(p.returns_total_mobile, 0);
    const returnsTotalBank = num(p.returns_total_bank, 0);

    // POS Purchases (مشتريات أجهزة من نقطة البيع) - مفصلة حسب المحفظة
    const posPurchasesCount = num(p.pos_purchases_count, 0);
    const posPurchasesTotal = num(p.pos_purchases_total, 0);
    // مشتريات مفصلة حسب نوع المحفظة
    const posPurchasesCash = num(p.pos_purchases_cash, posPurchasesTotal); // fallback للتوافق
    const posPurchasesMobile = num(p.pos_purchases_mobile, 0);
    const posPurchasesBank = num(p.pos_purchases_bank, 0);

    // سحب من الخزنة - مفصل حسب المحفظة
    const safeWithdrawsTotal = num(p.safe_withdraws_total, 0);
    const safeWithdrawsCash = num(p.safe_withdraws_cash, safeWithdrawsTotal);
    const safeWithdrawsMobile = num(p.safe_withdraws_mobile, 0);
    const safeWithdrawsBank = num(p.safe_withdraws_bank, 0);

    // 💱 تحويلات خارجة من الدرج (عادية أو آجلة) - تخصم من المتوقع وتظهر في حركات الخزنة
    const transfersOutCount = num(p.transfers_out_count, 0);
    const transfersOutTotal = num(p.transfers_out_total, 0);
    const transfersOutCash = num(p.transfers_out_cash, 0);
    const transfersOutMobile = num(p.transfers_out_mobile, 0);
    const transfersOutBank = num(p.transfers_out_bank, 0);

    // 💱 تحويلات واردة (الطرف الآخر من التحويل) - لتسجيل الدخول في المحفظة الهدف بالخزنة
    const transfersInTotal = num(p.transfers_in_total, 0);
    const transfersInCash = num(p.transfers_in_cash, 0);
    const transfersInMobile = num(p.transfers_in_mobile, 0);
    const transfersInBank = num(p.transfers_in_bank, 0);

    // 💱 عمولات التحويلات - تُضاف للكاش المتوقع في الدرج
    const transferCommissions = num(p.transfer_commissions_total, 0);

    // 💰 تحصيلات العملاء (بند منفصل عن المبيعات) - تُضاف للكاش المتوقع وتُسجل في الخزنة كـ "تحصيل ديون"
    const clientPaymentsCash = num(p.client_payments_cash, 0);
    const clientPaymentsMobile = num(p.client_payments_mobile, 0);
    const clientPaymentsBank = num(p.client_payments_bank, 0);
    const clientPaymentsTotal = clientPaymentsCash + clientPaymentsMobile + clientPaymentsBank;

    // 💰 أرصدة المحافظ الفعلية في الدرج (من الفرونت إند)
    // تشمل كل التحويلات الداخلية والعمولات - تعكس الواقع الفعلي في الدرج
    const finalCash = num(p.final_cash, 0);
    const finalMobile = num(p.final_mobile, 0);
    const finalBank = num(p.final_bank, 0);

    // ✅ ملاحظة: حساب الفائض (safeWithdrawsSurplus) يتم داخل الـ transaction بعد حساب walletTransferNet
    // المتغيرات التالية يتم حسابها لاحقاً داخل closeShift transaction
    let safeWithdrawsSurplusCash = 0, safeWithdrawsSurplusMobile = 0, safeWithdrawsSurplusBank = 0, safeWithdrawsSurplusTotal = 0;

    // 🆕 Bug 1 + Bug 2: احسب آخر وقت تقفيل لهذا المستخدم مرة واحدة هنا (قبل الـ transaction)
    // ونستخدمه كنافذة موحّدة في: (أ) حساب الكاش المتوقع، (ب) ختم حركات الدرج، (ج) كل إيداعات الخزنة.
    // مصدر واحد + نافذة واحدة = مفيش فرق وهمي بين "المتوقع" و"المُودَع" (Bug 2)،
    // ولا ختم رجعي لصفوف قديمة اتودعت في تقفيلة سابقة (Bug 1).
    // (مفيش صف جديد في shift_closings لسه، فمش محتاجين نستثني closingId.)
    // 🔴 **لازم يتقصر على فرع الجهاز.** ده مصدر النافذة اللي بيتحدد بيها
    //    إيه اللي يتودع في الخزنة وإيه اللي يتختم كمقفول. من غير الفلتر،
    //    الفرعين بيستخدموا نفس المستخدم فتقفيلة فرع بتلاقي تقفيلة الفرع
    //    التاني وتتخذها بداية النافذة → **مبيعات قبلها بتقع بره الإيداع**
    //    والدرج يتقفل عليها.
    //    وقع فعلاً على داتا حقيقية (16 أغسطس 2026): طنطا قفل بـ19,000
    //    ووصل الخزنة 6,000 بس، لأن النافذة بدأت من تقفيلة الرئيسي اللي
    //    حصلت قبلها بدقيقتين — و13,000 خرجوا من الدرج وماوصلوش الخزنة.
    let lastClosingLookup = `SELECT closed_at FROM shift_closings WHERE ${ownBranchOnly('')}`;
    const lastClosingLookupParams = [];
    if (userId) { lastClosingLookup += ` AND user_id = ?`; lastClosingLookupParams.push(userId); }
    lastClosingLookup += ` ORDER BY closed_at DESC LIMIT 1`;
    const lastClosingRow = db.prepare(lastClosingLookup).get(...lastClosingLookupParams);
    const lastClosingTime = lastClosingRow ? lastClosingRow.closed_at : null;

    // 🆕 Bug 2: الكاش السائل المتوقع = رصيد الكاش الفعلي من cash_ledger في نفس النافذة (السلطة).
    // بنطابق منطق drawer-wallets-balance بالظبط (نفس الاستثناءات) عشان يساوي actual_cash
    // اللي الفرونت بيبعته (هو نفسه بيتحسب من drawer-wallets-balance). قبل كده كان expectedCash
    // بيتبني من أرقام الفرونت المجمّعة (salesCash + ...) بنافذة مختلفة → فرق وهمي (زيادة/عجز)
    // كان بيتودع في الخزنة فوق الإيداع الكامل للإيرادات.
    // الاستثناءات (زي drawer-wallets-balance): مشتريات + مدفوعات موردين + مرتجعات توريد (فلوس داخلة).
    let expectedCashLedger = 0;
    {
      let ecQuery = `
        SELECT COALESCE(SUM(CASE WHEN cl.kind = 'in' THEN cl.amount ELSE -cl.amount END), 0) as cash_balance
        FROM cash_ledger cl
        LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
        WHERE ${ownBranchOnly('cl')} AND COALESCE(pw.type, cl.wallet_type, 'cash') = 'cash'
          AND cl.ref NOT IN ('purchase','device_purchase','accessory_purchase','accessory_invoice','accessory_sale')
          AND (cl.ref IS NULL OR cl.ref NOT LIKE 'supplier_payment_%')
          AND NOT (cl.kind = 'in' AND (
                cl.ref IN ('purchase_return_settlement','invoice_return','quick_return')
                OR cl.ref LIKE '%purchase_return%'
              ))
      `;
      const ecParams = [];
      if (userId) { ecQuery += ` AND cl.user_id = ?`; ecParams.push(userId); }
      // 🛡️ حد النافذة `>=` مش `>`: `created_at` بدقة **ثانية**، فحركة اتسجلت في
      //    نفس ثانية التقفيلة كانت بتقع من الشفت ده ومن كل الشفتات بعده (تفضل
      //    `shift_id = NULL` للأبد) — اتمسكت في SHIFT-009. `shift_id IS NULL`
      //    بيمنع إن صف اتختم في تقفيلة سابقة يتعدّ تاني مع `>=`.
      ecQuery += ` AND cl.shift_id IS NULL`;
      if (lastClosingTime) { ecQuery += ` AND datetime(cl.created_at) >= datetime(?)`; ecParams.push(lastClosingTime); }
      expectedCashLedger = r2((Number(db.prepare(ecQuery).get(...ecParams)?.cash_balance || 0)));
    }

    // Cash reconciliation (الكاش السائل فقط) — expected من cash_ledger (Bug 2)
    const expectedCash = expectedCashLedger;

    // ✅ Bug 2: الفرق (زيادة/عجز) يتسجل فقط لو الكاشير عمل "مطابقة درج" (عدّ فعلي للكاش).
    //   - مع المطابقة: actual_cash = العدّ اليدوي الفعلي → الفرق = عجز/زيادة حقيقي.
    //   - من غير مطابقة: الفرونت بيبعت رصيد الدرج نفسه (= expected) فبنثبّت الفرق على صفر
    //     عشان منسجّلش فرق وهمي ناتج عن اختلاف طريقة/نافذة الحساب.
    const cashVerified = p.cash_verified === true || p.cash_verified === 1;
    const actualCash = cashVerified ? num(p.actual_cash, expectedCash) : expectedCash;
    const cashDifference = cashVerified ? (r2((actualCash - expectedCash))) : 0;

    // Total to add to safe (صافي ما يضاف للخزنة)
    // = مبيعات + تحصيلات عملاء + إيداعات + فائض السحب من الخزنة + عمولات تحويلات - مسحوبات يدوية - مرتجعات
    // ⚠️ سحب من الخزنة لا يحسب لأنه أصلاً خرج من الخزنة
    // ⚠️ مشتريات POS لا تُخصم لأن المبلغ خرج من الخزنة أصلاً عند السحب للدرج
    // ⚠️ فائض السحب (المسحوب - المستخدم في الشراء) يرجع للخزنة
    // ⚠️ المرتجعات تُخصم لأنها فلوس رجعت للعميل
    // ✅ العمولات تُضاف لأنها إيرادات حقيقية (بتتسجل منفصلة من cash_ledger لكن لازم تظهر في الإجمالي)
    // ✅ تحصيلات العملاء تُضاف لأنها فلوس فعلاً دخلت الدرج ولازم تتسجل في الخزنة
    const totalToSafe = salesTotal + clientPaymentsTotal + depositsTotal + safeWithdrawsSurplusTotal + transferCommissions - withdrawsTotal - returnsTotal;

    const notes = (p.notes || '').trim();

    // 🛡️ تقفيلة مكررة (دبل-كليك / إعادة إرسال): النافذة بقت فاضية بعد التقفيلة
    //    الأولى، لكن أرقام الواجهة لسه شايلة قيم نفس الشفت — والـfallback بتاع
    //    التوافق العكسي تحت كان بيودّعها في الخزنة **تاني** (اتمسكت في SHIFT-006:
    //    تقفيلة نافذتها expected_cash = 0 أودعت 1,000 كمان مرة).
    //    السلطة هنا هي دفتر الدرج: لو مفيش أي صف غير مختوم في النافذة، مفيش
    //    حاجة تتقفل. الـfallback يفضل شغال للقواعد القديمة اللي مالهاش دفتر درج أصلاً.
    // 🧾 مبيعات آجلة في النافذة (بيعة لعميل/مورد من غير كاش): مابتكتبش صف في دفتر
    //    الدرج، فالحارسين تحت كانوا بيرفضوا التقفيل بـ«الدرج فارغ» رغم إن الواجهة
    //    بتقول «1 عملية بيع» وبتسمح بالتقفيل (2026-09-21: بيعة آجلة لمورد أول الشفت
    //    → التقفيل مرفوض). التقفيلة هنا بتتسجل بأصفار كاش — مفيش إيداع مكرر.
    //    نفس نافذة الدرج بالظبط (المستخدم + آخر تقفيلة) عشان مانفتحش باب لتقفيلة
    //    مكررة على بيعة قديمة.
    let deferredSalesInWindow = 0;
    try {
      const parts = [
        { sql: `SELECT COUNT(*) n FROM sales s WHERE ${ownBranchOnly('s')} AND s.status = 'completed'`, a: 's' },
        { sql: `SELECT COUNT(*) n FROM accessory_movements s WHERE ${ownBranchOnly('s')} AND s.type = 'sale' AND COALESCE(s.status,'') != 'returned'`, a: 's' },
        { sql: `SELECT COUNT(*) n FROM repair_parts_pos_sales s WHERE ${ownBranchOnly('s')} AND COALESCE(s.status,'') != 'returned'`, a: 's' },
      ];
      for (const part of parts) {
        let q = part.sql; const qp = [];
        if (userId) { q += ` AND ${part.a}.user_id = ?`; qp.push(userId); }
        if (lastClosingTime) { q += ` AND datetime(${part.a}.created_at) >= datetime(?)`; qp.push(lastClosingTime); }
        deferredSalesInWindow += Number(db.prepare(q).get(...qp)?.n || 0);
      }
    } catch (e) { console.warn('[SHIFT-CLOSE] deferred sales lookup failed:', e.message); }

    // 🔁 4.3.1: شفت فيه تحويلات بين محافظ الدرج بس (wallet_transfer / rollback):
    //    كل قيم الـpayload صفر والحارس تحت كان هيرفض التقفيل والصفوف تفضل
    //    مش مختومة. بنعدّها من الدفتر بنفس نافذة الحارس الأول (db.js:20231-20254).
    let walletTransferRowsInWindow = 0;
    {
      const ledgerInUse = db.prepare(`SELECT 1 FROM cash_ledger cl WHERE ${ownBranchOnly('cl')} LIMIT 1`).get();
      if (ledgerInUse) {
        let windowQuery = `SELECT COUNT(*) AS n FROM cash_ledger cl WHERE ${ownBranchOnly('cl')} AND cl.shift_id IS NULL`;
        const windowParams = [];
        if (userId) { windowQuery += ` AND cl.user_id = ?`; windowParams.push(userId); }
        else { windowQuery += ` AND cl.user_id IS NULL`; }
        if (lastClosingTime) { windowQuery += ` AND datetime(cl.created_at) >= datetime(?)`; windowParams.push(lastClosingTime); }
        const windowRows = Number(db.prepare(windowQuery).get(...windowParams)?.n || 0);
        walletTransferRowsInWindow = Number(db.prepare(
          windowQuery.replace('COUNT(*) AS n FROM cash_ledger cl WHERE', `COUNT(*) AS n FROM cash_ledger cl WHERE cl.ref IN ('wallet_transfer', 'wallet_transfer_rollback') AND`)
        ).get(...windowParams)?.n || 0);
        if (windowRows === 0 && deferredSalesInWindow === 0) {
          console.log('[SHIFT-CLOSE] ⚠️ Rejected: no unstamped drawer rows since the last closing');
          return fail('لا توجد حركات جديدة لتقفيلها منذ آخر تقفيل', 400);
        }
        if (windowRows === 0) console.log(`[SHIFT-CLOSE] ℹ️ deferred-only shift: ${deferredSalesInWindow} sale(s) without drawer rows`);
      }
    }

    // 🛡️ حماية من التكرار: رفض التقفيل إذا كانت كل القيم صفر
    // (يعني الدرج فاضي ومفيش حركات جديدة) — إلا لو فيه مبيعات آجلة في النافذة
    // ✅ FIX: إضافة clientPaymentsTotal للحماية (لو فيه تحصيلات بس يسمح بالتقفيل)
    if (salesTotal === 0 && clientPaymentsTotal === 0 && depositsTotal === 0 && withdrawsTotal === 0 && posPurchasesTotal === 0 && safeWithdrawsTotal === 0 && deferredSalesInWindow === 0 && walletTransferRowsInWindow === 0) {
      console.log('[SHIFT-CLOSE] ⚠️ Rejected: All values are zero - nothing to close');
      return fail('لا توجد حركات لتقفيلها - الدرج فارغ', 400);
    }

    // Transaction to ensure atomicity
    const closeShift = () => withTransaction(db, () => {
      // 🛡️ التقفيلة بتكتب إيداعات وسحوبات كتير بترتيب تاريخي مش مالي — حارس الرصيد
      //    السالب بيسكت جوّه المعاملة دي (علامة بتتراجع معاها) وبيتفحص الناتج النهائي
      //    لكل محفظة اتلمست مرة واحدة قبل الالتزام (مراجعة Codex الجولة 2 #6)
      beginBatch(db);
      // 1. Insert shift closing record (with user_id for per-user tracking)
      const closingInfo = db.prepare(`
        INSERT INTO shift_closings(
          shift_date, closed_by, user_id,
          sales_count, sales_cash, sales_card, sales_transfer, sales_total,
          deposits_count, deposits_total, withdraws_count, withdraws_total,
          expected_cash, actual_cash, cash_difference,
          total_to_safe, notes
        ) VALUES (
          @shiftDate, @closedBy, @userId,
          @salesCount, @salesCash, @salesCard, @salesTransfer, @salesTotal,
          @depositsCount, @depositsTotal, @withdrawsCount, @withdrawsTotal,
          @expectedCash, @actualCash, @cashDifference,
          @totalToSafe, @notes
        )
      `).run({
        shiftDate, closedBy, userId,
        salesCount, salesCash, salesCard, salesTransfer, salesTotal,
        depositsCount, depositsTotal, withdrawsCount, withdrawsTotal,
        expectedCash, actualCash, cashDifference,
        totalToSafe, notes
      });

      const closingId = closingInfo.lastInsertRowid;

      // 🆕 Fix 3 (مسار أ) + Bug 1: ختم حركات الدرج بالـ shift_id بتاع التقفيلة دي.
      // ⚠️ Bug 1: قبل كده كان الشرط "shift_id IS NULL" بس — من غير حد زمني. الصفوف القديمة
      //   اللي اتعملت قبل ميجريشن الختم بتفضل shift_id=NULL رغم إنها اتودعت في تقفيلة قديمة،
      //   فأي تقفيلة جديدة كانت بتكنسها لجواها وتظهر مبيعات/تحصيلات عمرها شهور تحت شفت جديد.
      //   الحل: نحصر الختم بنفس نافذة الإيداع (created_at > آخر تقفيلة) فالصفوف القديمة تتساب زي ما هي.
      //   لو مفيش تقفيلة سابقة (lastClosingTime = null) بنسيب السلوك القديم (كل الصفوف = أول شفت).
      // 🛡️ **فرع الجهاز بس**: صفوف درج الفروع التانية بتوصل بالمزامنة
      //    (cash_ledger مملوك بالفرع) وأرقام المستخدمين مشتركة — من غير
      //    النطاق الختم كان بيلقطها، وحارس الملكية (M141) يرمي «هذا السجل
      //    يخص فرعاً آخر» → التقفيلة **كلها** تفشل في وش الكاشير.
      if (userId != null) {
        if (lastClosingTime) {
          db.prepare(`UPDATE cash_ledger SET shift_id = ? WHERE ${ownBranchOnly('')} AND shift_id IS NULL AND user_id = ? AND datetime(created_at) >= datetime(?)`).run(closingId, userId, lastClosingTime);
        } else {
          db.prepare(`UPDATE cash_ledger SET shift_id = ? WHERE ${ownBranchOnly('')} AND shift_id IS NULL AND user_id = ?`).run(closingId, userId);
        }
      } else {
        if (lastClosingTime) {
          db.prepare(`UPDATE cash_ledger SET shift_id = ? WHERE ${ownBranchOnly('')} AND shift_id IS NULL AND user_id IS NULL AND datetime(created_at) >= datetime(?)`).run(closingId, lastClosingTime);
        } else {
          db.prepare(`UPDATE cash_ledger SET shift_id = ? WHERE ${ownBranchOnly('')} AND shift_id IS NULL AND user_id IS NULL`).run(closingId);
        }
      }

      // إغلاق شفت المستخدم في جدول user_shifts
      // 🛡️ فرع الجهاز بس — نفس المستخدم ممكن يكون له شفت مفتوح متزامن من
      //    فرع تاني؛ من غير النطاق كنا بنقفل شفت الفرع التاني (أو الحارس يرفض)
      if (userId) {
        db.prepare(`
          UPDATE user_shifts
          SET status = 'closed',
              closed_at = datetime('now', 'localtime'),
              closing_balance = ?,
              shift_closing_id = ?
          WHERE ${ownBranchOnly('')} AND user_id = ? AND status = 'open'
        `).run(actualCash, closingId, userId);
      }

      // 2. ✅ Record sales revenue to safe by wallet_id (كل محفظة بشكل منفصل)
      // ℹ️ lastClosingTime اتحسب فوق (قبل الـ transaction) ونستخدمه هنا كنافذة موحّدة
      //    لكل إيداعات الخزنة — نفس النافذة اللي بنيت بيها expectedCash والختم (Bug 1 + Bug 2).

      // ✅ حساب صافي التحويلات الداخلية بين محافظ الدرج (wallet_transfer) حسب نوع المحفظة
      // هذه تحويلات داخلية (مثل نقل كاش→إلكتروني جوا الدرج) تؤثر على finalCash/finalMobile/finalBank
      // لازم نخصمها من حساب الفائض عشان ما تتحسبش مزدوج (مرة في الفائض ومرة في حركات wallet_transfer)
      let walletTransferNetCash = 0, walletTransferNetMobile = 0, walletTransferNetBank = 0;
      {
        let wtQuery = `
          SELECT cl.wallet_id, cl.kind, cl.wallet_type,
                 SUM(cl.amount) as total,
                 pw.type as pw_type
          FROM cash_ledger cl
          LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
          WHERE ${ownBranchOnly('cl')} AND cl.ref IN ('wallet_transfer', 'wallet_transfer_rollback')
        `;
        let wtParams = [];
        if (userId) {
          wtQuery += ` AND cl.user_id = ?`;
          wtParams.push(userId);
        }
        // 🛡️ بعد الختم، صفوف الشفت دي بالظبط هي `shift_id = closingId` —
        //    أدق من مقارنة زمنية بدقة ثانية على حدود التقفيل (SHIFT-009).
        wtQuery += ` AND cl.shift_id = ?`;
        wtParams.push(closingId);
        wtQuery += ` GROUP BY cl.wallet_id, cl.kind`;

        const wtRows = db.prepare(wtQuery).all(...wtParams);
        wtRows.forEach(row => {
          const wType = row.pw_type || row.wallet_type || 'cash';
          const amt = Number(row.total || 0);
          const net = row.kind === 'in' ? amt : -amt;
          if (wType === 'mobile_wallet') walletTransferNetMobile += net;
          else if (wType === 'bank') walletTransferNetBank += net;
          else walletTransferNetCash += net;
        });
      }

      // ✅ حساب فائض السحب من الخزنة (بعد حساب walletTransferNet)
      // = الرصيد الفعلي النهائي - كل مصادر الفلوس (غير سحب الخزنة)
      safeWithdrawsSurplusCash = Math.max(0, finalCash + returnsTotalCash - salesCash - clientPaymentsCash - depositsTotalCash - transferCommissions - transfersInCash + transfersOutCash - walletTransferNetCash);
      safeWithdrawsSurplusMobile = Math.max(0, finalMobile + returnsTotalMobile - salesCard - clientPaymentsMobile - depositsTotalMobile - transfersInMobile + transfersOutMobile - walletTransferNetMobile);
      safeWithdrawsSurplusBank = Math.max(0, finalBank + returnsTotalBank - salesTransfer - clientPaymentsBank - depositsTotalBank - transfersInBank + transfersOutBank - walletTransferNetBank);
      safeWithdrawsSurplusTotal = safeWithdrawsSurplusCash + safeWithdrawsSurplusMobile + safeWithdrawsSurplusBank;

      // ✅ حساب المبيعات من cash_ledger حسب wallet_id
      // 🔄 Per-User: فلترة حسب المستخدم
      // ✅ FIX: صافي مبيعات الأجهزة = مبيعات (kind='in', ref='sale') - مرتجعات (kind='out', ref='return')
      // بدل تسجيل المرتجعات كقيد منفصل، نخصمها من الإيداع مباشرة → قيد واحد نظيف
      // ✅ FIX: استخدام cl.wallet_type و cl.wallet_id مباشرة بدل LEFT JOIN المعقد
      // الـ JOIN القديم كان بيسبب wallet_type غلط لما يكون في أكتر من محفظة
      // ═══════════════════════════════════════════════════════════════
      // ✏️ **تعديل فاتورة = زوج قيود، والتقفيلة كانت بتودّع نصه.**
      // ───────────────────────────────────────────────────────────────
      // تعديل البيعة (edit-invoice-item) بيكتب `out sale_edit_reversal` بقيمة
      // الفاتورة القديمة كاملة + `in sale` بالجديدة. الاستعلامات تحت كانت بتجمع
      // كل `in sale` (القديمة والجديدة) ومابتطرحش العاكس → جهاز اتباع بـ8,500
      // واتعدّل لـ8,200 وصل الخزنة **16,700** (عميل 2026-09-12). الدرج نفسه كان
      // صح لأنه بيتحسب من الدفتر كله. القيد العاكس بيتنسب لسلّته من `category`
      // (بتتختم من راوت التعديل)، والصفوف الأقدم من غير ختم بتتعرف من النص،
      // وأي عاكس مش متعرّف بيتحسب على الأجهزة عشان مايتساقطش من الإيداع.
      // ═══════════════════════════════════════════════════════════════
      const REV_ROW = `(cl.ref = 'sale_edit_reversal' AND cl.kind = 'out')`;
      // ⚠️ COALESCE إلزامي: `NULL = 'x'` بيطلع NULL، و`NOT NULL` برضه NULL → الصف بيتساقط بصمت
      const REV_ACC = `(COALESCE(cl.category, '') = 'sale_edit:accessory' OR (COALESCE(cl.category, '') NOT LIKE 'sale_edit:%' AND COALESCE(cl.note, '') LIKE '%إكسسوار%'))`;
      const REV_PART = `(COALESCE(cl.category, '') = 'sale_edit:repair_part' OR (COALESCE(cl.category, '') NOT LIKE 'sale_edit:%' AND COALESCE(cl.note, '') LIKE '%قطعة غيار%'))`;
      const REV_DEVICE = `(${REV_ROW} AND NOT ${REV_ACC} AND NOT ${REV_PART})`;

      let salesQuery = `
        SELECT
          cl.wallet_id,
          cl.wallet_type,
          COALESCE(SUM(CASE WHEN cl.kind = 'in' THEN cl.amount ELSE -cl.amount END), 0) as total
        FROM cash_ledger cl
        WHERE ${ownBranchOnly('cl')} AND (
          (cl.ref = 'sale' AND cl.kind = 'in')
          OR (cl.ref = 'return' AND cl.kind = 'out')
          OR ${REV_DEVICE}
        )
      `;
      let salesParams = [];

      // 🔄 Per-User: إضافة فلتر المستخدم
      if (userId) {
        salesQuery += ` AND cl.user_id = ?`;
        salesParams.push(userId);
      }

      // 🛡️ بعد الختم، صفوف الشفت دي بالظبط هي `shift_id = closingId` —
      //    أدق من مقارنة زمنية بدقة ثانية على حدود التقفيل (SHIFT-009).
      salesQuery += ` AND cl.shift_id = ?`;
      salesParams.push(closingId);

      salesQuery += ` GROUP BY cl.wallet_id, cl.wallet_type`;

      const deviceSalesByWallet = db.prepare(salesQuery).all(...salesParams);
      // 🛡️ صفوف التقفيلة الموجبة (إيداعات) بتتسجّل في مكانها، والسالبة (سحب صافي
      //    مرتجعات) بتتأجّل لآخر التقفيلة — حارس الرصيد السالب كان بيرفض تقفيلة
      //    صافيها موجب لمجرد إن سحب المرتجع اتكتب قبل إيداع المبيعات (مراجعة Codex #7)
      const deferredShiftWithdrawals = [];
      const shiftSafeInsert = db.prepare(`
        INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
        VALUES (@type, @amount, @category, @desc, @method, @walletType, @walletId, 'shift_closing', @refId, @by)
      `);
      const postShiftSafeRow = (r) => { if (r.type === 'withdrawal') deferredShiftWithdrawals.push(r); else shiftSafeInsert.run(r); };
      const flushShiftWithdrawals = () => { for (const r of deferredShiftWithdrawals.splice(0)) shiftSafeInsert.run(r); };

      // ✅ تسجيل كل محفظة بشكل منفصل
      const insertSalesByWallet = db.prepare(`
        INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
        VALUES ('deposit', @amount, @category, @desc, @method, @walletType, @walletId, 'shift_closing', @refId, @by)
      `);

      deviceSalesByWallet.forEach(row => {
        const walletId = row.wallet_id;
        const walletType = row.wallet_type || 'cash';
        const walletName = row.wallet_name || (walletType === 'cash' ? 'كاش سائل' : walletType === 'mobile_wallet' ? 'محفظة إلكترونية' : 'حساب بنكي');
        const amount = Number(row.total || 0);

        // ✅ FIX Bug#3: تسجيل حتى لو الصافي سالب (مرتجعات أكثر من المبيعات)
        if (amount !== 0) {
          // تحديد payment_method حسب wallet_type
          let paymentMethod = 'cash';
          let category = amount > 0 ? 'إيرادات مبيعات أجهزة' : 'مرتجعات أجهزة';
          let txType = amount > 0 ? 'deposit' : 'withdrawal';
          if (walletType === 'mobile_wallet') {
            paymentMethod = 'card';
            category += ' (محفظة)';
          } else if (walletType === 'bank') {
            paymentMethod = 'transfer';
            category += ' (تحويل)';
          } else {
            category += ' (نقدي)';
          }

          postShiftSafeRow({
            type: txType,
            amount: Math.abs(amount),
            category: category,
            desc: `تقفيل شفت ${shiftDate} - ${category} ${walletName}`,
            method: paymentMethod,
            walletType: walletType,
            walletId: walletId,
            refId: closingId,
            by: closedBy
          });
        }
      });

      // ✅ صافي مبيعات الإكسسوارات = مبيعات - مرتجعات
      // 🔄 Per-User: فلترة حسب المستخدم
      let accessorySalesQuery = `
        SELECT
          cl.wallet_id,
          cl.wallet_type,
          COALESCE(SUM(CASE WHEN cl.kind = 'in' THEN cl.amount ELSE -cl.amount END), 0) as total
        FROM cash_ledger cl
        WHERE ${ownBranchOnly('cl')} AND (
          (cl.ref LIKE 'accessory_sale_%' AND cl.kind = 'in')
          OR (cl.ref = 'accessory_return' AND cl.kind = 'out')
          OR (${REV_ROW} AND ${REV_ACC} AND NOT ${REV_PART})
        )
      `;
      let accessorySalesParams = [];

      if (userId) {
        accessorySalesQuery += ` AND cl.user_id = ?`;
        accessorySalesParams.push(userId);
      }

      // 🛡️ بعد الختم، صفوف الشفت دي بالظبط هي `shift_id = closingId` —
      //    أدق من مقارنة زمنية بدقة ثانية على حدود التقفيل (SHIFT-009).
      accessorySalesQuery += ` AND cl.shift_id = ?`;
      accessorySalesParams.push(closingId);

      accessorySalesQuery += ` GROUP BY cl.wallet_id, cl.wallet_type`;

      const accessorySalesByWallet = db.prepare(accessorySalesQuery).all(...accessorySalesParams);

      // ✅ تسجيل مبيعات الإكسسوارات لكل محفظة
      accessorySalesByWallet.forEach(row => {
        const walletId = row.wallet_id;
        const walletType = row.wallet_type || 'cash';
        const walletName = row.wallet_name || (walletType === 'cash' ? 'كاش سائل' : walletType === 'mobile_wallet' ? 'محفظة إلكترونية' : 'حساب بنكي');
        const amount = Number(row.total || 0);

        // ✅ FIX Bug#3: تسجيل حتى لو الصافي سالب (مرتجعات أكثر من المبيعات)
        if (amount !== 0) {
          // تحديد payment_method حسب wallet_type
          let paymentMethod = 'cash';
          let category = amount > 0 ? 'إيرادات مبيعات إكسسوارات' : 'مرتجعات إكسسوارات';
          let txType = amount > 0 ? 'deposit' : 'withdrawal';
          if (walletType === 'mobile_wallet') {
            paymentMethod = 'card';
            category += ' (محفظة)';
          } else if (walletType === 'bank') {
            paymentMethod = 'transfer';
            category += ' (تحويل)';
          } else {
            category += ' (نقدي)';
          }

          postShiftSafeRow({
            type: txType,
            amount: Math.abs(amount),
            category: category,
            desc: `تقفيل شفت ${shiftDate} - ${category} ${walletName}`,
            method: paymentMethod,
            walletType: walletType,
            walletId: walletId,
            refId: closingId,
            by: closedBy
          });
        }
      });

      // 🔧 صافي مبيعات قطع الغيار = مبيعات - مرتجعات
      let repairPartsSalesQuery = `
        SELECT
          cl.wallet_id,
          cl.wallet_type,
          COALESCE(SUM(CASE WHEN cl.kind = 'in' THEN cl.amount ELSE -cl.amount END), 0) as total
        FROM cash_ledger cl
        WHERE ${ownBranchOnly('cl')} AND (
          (cl.ref LIKE 'repair_part_sale_%' AND cl.kind = 'in')
          OR (cl.ref = 'repair_part_return' AND cl.kind = 'out')
          OR (${REV_ROW} AND ${REV_PART})
        )
      `;
      let repairPartsParams = [];

      if (userId) {
        repairPartsSalesQuery += ` AND cl.user_id = ?`;
        repairPartsParams.push(userId);
      }

      // 🛡️ بعد الختم، صفوف الشفت دي بالظبط هي `shift_id = closingId` —
      //    أدق من مقارنة زمنية بدقة ثانية على حدود التقفيل (SHIFT-009).
      repairPartsSalesQuery += ` AND cl.shift_id = ?`;
      repairPartsParams.push(closingId);

      repairPartsSalesQuery += ` GROUP BY cl.wallet_id, cl.wallet_type`;

      const repairPartsSalesByWallet = db.prepare(repairPartsSalesQuery).all(...repairPartsParams);

      repairPartsSalesByWallet.forEach(row => {
        const walletId = row.wallet_id;
        const walletType = row.wallet_type || 'cash';
        const walletName = row.wallet_name || (walletType === 'cash' ? 'كاش سائل' : walletType === 'mobile_wallet' ? 'محفظة إلكترونية' : 'حساب بنكي');
        const amount = Number(row.total || 0);

        // ✅ FIX Bug#3: تسجيل حتى لو الصافي سالب
        if (amount !== 0) {
          let paymentMethod = 'cash';
          let category = amount > 0 ? 'إيرادات مبيعات قطع غيار' : 'مرتجعات قطع غيار';
          let txType = amount > 0 ? 'deposit' : 'withdrawal';
          if (walletType === 'mobile_wallet') {
            paymentMethod = 'card';
            category += ' (محفظة)';
          } else if (walletType === 'bank') {
            paymentMethod = 'transfer';
            category += ' (تحويل)';
          } else {
            category += ' (نقدي)';
          }

          postShiftSafeRow({
            type: txType,
            amount: Math.abs(amount),
            category: category,
            desc: `تقفيل شفت ${shiftDate} - ${category} ${walletName}`,
            method: paymentMethod,
            walletType: walletType,
            walletId: walletId,
            refId: closingId,
            by: closedBy
          });
        }
      });

      // 💱 عمولات التحويلات (من cash_ledger)
      let transferCommQuery = `
        SELECT
          cl.wallet_id,
          cl.wallet_type,
          COALESCE(SUM(cl.amount), 0) as total
        FROM cash_ledger cl
        WHERE ${ownBranchOnly('cl')} AND cl.ref LIKE 'money_transfer_commission_%' AND cl.kind = 'in'
      `;
      let transferCommParams = [];

      if (userId) {
        transferCommQuery += ` AND cl.user_id = ?`;
        transferCommParams.push(userId);
      }

      // 🛡️ بعد الختم، صفوف الشفت دي بالظبط هي `shift_id = closingId` —
      //    أدق من مقارنة زمنية بدقة ثانية على حدود التقفيل (SHIFT-009).
      transferCommQuery += ` AND cl.shift_id = ?`;
      transferCommParams.push(closingId);

      transferCommQuery += ` GROUP BY cl.wallet_id, cl.wallet_type`;

      const transferCommByWallet = db.prepare(transferCommQuery).all(...transferCommParams);

      transferCommByWallet.forEach(row => {
        const amount = Number(row.total || 0);
        if (amount > 0) {
          insertSalesByWallet.run({
            amount: amount,
            category: 'إيرادات عمولات تحويلات',
            desc: `تقفيل شفت ${shiftDate} - عمولات تحويلات`,
            method: 'cash',
            walletType: row.wallet_type || 'cash',
            walletId: row.wallet_id,
            refId: closingId,
            by: closedBy
          });
        }
      });

      // ✅ تحصيلات العملاء - تُسجل كبند منفصل "تحصيل ديون" في الخزنة
      // هذه فلوس دخلت الدرج من سداد ديون العملاء (ليست إيرادات مبيعات)
      if (clientPaymentsTotal > 0) {
        // جلب تحصيلات العملاء من cash_ledger حسب wallet_id
        let clientPaymentsQuery = `
          SELECT
            cl.wallet_id,
            cl.wallet_type,
            COALESCE(SUM(cl.amount), 0) as total
          FROM cash_ledger cl
          WHERE ${ownBranchOnly('cl')} AND cl.ref LIKE 'client_payment_%' AND cl.kind = 'in'
        `;
        let clientPaymentsParams = [];

        if (userId) {
          clientPaymentsQuery += ` AND cl.user_id = ?`;
          clientPaymentsParams.push(userId);
        }

        // 🛡️ بعد الختم، صفوف الشفت دي بالظبط هي `shift_id = closingId` —
        //    أدق من مقارنة زمنية بدقة ثانية على حدود التقفيل (SHIFT-009).
        clientPaymentsQuery += ` AND cl.shift_id = ?`;
        clientPaymentsParams.push(closingId);

        clientPaymentsQuery += ` GROUP BY cl.wallet_id, cl.wallet_type`;

        const clientPaymentsByWallet = db.prepare(clientPaymentsQuery).all(...clientPaymentsParams);

        clientPaymentsByWallet.forEach(row => {
          const walletId = row.wallet_id;
          const walletType = row.wallet_type || 'cash';
          const walletName = row.wallet_name || (walletType === 'cash' ? 'كاش سائل' : walletType === 'mobile_wallet' ? 'محفظة إلكترونية' : 'حساب بنكي');
          const amount = Number(row.total || 0);

          if (amount > 0) {
            let paymentMethod = 'cash';
            let category = 'تحصيل ديون (نقدي)';
            if (walletType === 'mobile_wallet') {
              paymentMethod = 'card';
              category = 'تحصيل ديون (محفظة)';
            } else if (walletType === 'bank') {
              paymentMethod = 'transfer';
              category = 'تحصيل ديون (تحويل)';
            }

            insertSalesByWallet.run({
              amount: amount,
              category: category,
              desc: `تقفيل شفت ${shiftDate} - تحصيل ديون عملاء ${walletName}`,
              method: paymentMethod,
              walletType: walletType,
              walletId: walletId,
              refId: closingId,
              by: closedBy
            });
          }
        });

        // Fallback: لو مفيش سجلات في cash_ledger (للتوافق العكسي)
        if (clientPaymentsByWallet.length === 0) {
          if (clientPaymentsCash > 0) {
            const defaultCashW = db.prepare(`SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1`).get();
            insertSalesByWallet.run({
              amount: clientPaymentsCash,
              category: 'تحصيل ديون (نقدي)',
              desc: `تقفيل شفت ${shiftDate} - تحصيل ديون عملاء كاش`,
              method: 'cash',
              walletType: 'cash',
              walletId: defaultCashW?.id || null,
              refId: closingId,
              by: closedBy
            });
          }
          if (clientPaymentsMobile > 0) {
            const defaultMobileW = db.prepare(`SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'mobile_wallet' AND is_default = 1 AND is_active = 1 LIMIT 1`).get();
            insertSalesByWallet.run({
              amount: clientPaymentsMobile,
              category: 'تحصيل ديون (محفظة)',
              desc: `تقفيل شفت ${shiftDate} - تحصيل ديون عملاء محفظة`,
              method: 'card',
              walletType: 'mobile_wallet',
              walletId: defaultMobileW?.id || null,
              refId: closingId,
              by: closedBy
            });
          }
          if (clientPaymentsBank > 0) {
            const defaultBankW = db.prepare(`SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'bank' AND is_default = 1 AND is_active = 1 LIMIT 1`).get();
            insertSalesByWallet.run({
              amount: clientPaymentsBank,
              category: 'تحصيل ديون (تحويل)',
              desc: `تقفيل شفت ${shiftDate} - تحصيل ديون عملاء بنك`,
              method: 'transfer',
              walletType: 'bank',
              walletId: defaultBankW?.id || null,
              refId: closingId,
              by: closedBy
            });
          }
        }
      }

      // ✅ المرتجعات: تم خصمها تلقائياً من استعلامات المبيعات أعلاه
      // (كل استعلام بيحسب صافي المبيعات = مبيعات kind='in' - مرتجعات kind='out')
      // فلا حاجة لتسجيل المرتجعات كقيد expense منفصل
      // هذا يعطي قيد واحد نظيف بدل 3 قيود (إيداع كبير + مصروف مرتجع + زيادة كاش)

      // ✅ للتوافق العكسي: إذا لم يتم العثور على أي سجلات في cash_ledger، نستخدم القيم المرسلة من frontend
      // ⚠️ نتحقق من وجود سجلات (rows) وليس من المجموع، لأن المجموع قد يكون 0 بعد خصم المرتجعات
      const hasLedgerEntries = deviceSalesByWallet.length > 0 || accessorySalesByWallet.length > 0 || repairPartsSalesByWallet.length > 0;

      if (!hasLedgerEntries && salesTotal > 0) {
        // Fallback: استخدام القيم المرسلة من frontend (للتوافق العكسي)
        if (salesCash > 0) {
          // الحصول على default wallet للكاش
          const defaultCashWallet = db.prepare(`
            SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1
          `).get();

          db.prepare(`
            INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
            VALUES ('deposit', @amount, 'إيرادات مبيعات نقدي', @desc, 'cash', 'cash', @walletId, 'shift_closing', @refId, @by)
          `).run({
            amount: salesCash,
            desc: `تقفيل شفت ${shiftDate} - مبيعات نقدي`,
            walletId: defaultCashWallet?.id || null,
            refId: closingId,
            by: closedBy
          });
        }
        if (salesCard > 0) {
          const defaultMobileWallet = db.prepare(`
            SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'mobile_wallet' AND is_default = 1 AND is_active = 1 LIMIT 1
          `).get();

          db.prepare(`
            INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
            VALUES ('deposit', @amount, 'إيرادات مبيعات محفظة', @desc, 'card', 'mobile_wallet', @walletId, 'shift_closing', @refId, @by)
          `).run({
            amount: salesCard,
            desc: `تقفيل شفت ${shiftDate} - مبيعات فودافون كاش/محفظة`,
            walletId: defaultMobileWallet?.id || null,
            refId: closingId,
            by: closedBy
          });
        }
        if (salesTransfer > 0) {
          const defaultBankWallet = db.prepare(`
            SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'bank' AND is_default = 1 AND is_active = 1 LIMIT 1
          `).get();

          db.prepare(`
            INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
            VALUES ('deposit', @amount, 'إيرادات مبيعات تحويل', @desc, 'transfer', 'bank', @walletId, 'shift_closing', @refId, @by)
          `).run({
            amount: salesTransfer,
            desc: `تقفيل شفت ${shiftDate} - مبيعات تحويل بنكي/إنستاباي`,
            walletId: defaultBankWallet?.id || null,
            refId: closingId,
            by: closedBy
          });
        }
      }

      // 2.5 ✅ ترحيل التحويلات الداخلية بين المحافظ
      // نحسب صافي التحويلات من cash_ledger مباشرة (ref = 'wallet_transfer' + رجوع التحويل 'wallet_transfer_rollback' — 4.3.1)
      {
        let walletTransfersQuery = `
          SELECT cl.wallet_id, cl.kind,
                 SUM(cl.amount) as total,
                 pw.name as wallet_name, pw.type as pw_type
          FROM cash_ledger cl
          LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
          WHERE ${ownBranchOnly('cl')} AND cl.ref IN ('wallet_transfer', 'wallet_transfer_rollback')
        `;
        let wtParams = [];

        if (userId) {
          walletTransfersQuery += ` AND cl.user_id = ?`;
          wtParams.push(userId);
        }
        // 🛡️ بعد الختم، صفوف الشفت دي بالظبط هي `shift_id = closingId` —
        //    أدق من مقارنة زمنية بدقة ثانية على حدود التقفيل (SHIFT-009).
        walletTransfersQuery += ` AND cl.shift_id = ?`;
        wtParams.push(closingId);

        walletTransfersQuery += ` GROUP BY cl.wallet_id, cl.kind`;

        console.log(`[SHIFT-CLOSE] Wallet transfer query params: userId=${userId}, lastClosingTime=${lastClosingTime}`);
        console.log(`[SHIFT-CLOSE] Wallet transfer SQL:`, walletTransfersQuery, 'params:', wtParams);

        const walletTransfers = db.prepare(walletTransfersQuery).all(...wtParams);
        console.log(`[SHIFT-CLOSE] Found ${walletTransfers.length} wallet transfer groups`);

        if (walletTransfers.length > 0) {

          // حساب صافي التحويلات لكل محفظة
          const adj = {};
          walletTransfers.forEach(t => {
            const wId = t.wallet_id || 'default';
            if (!adj[wId]) adj[wId] = { net: 0, type: t.pw_type || 'cash', name: t.wallet_name || 'محفظة', id: t.wallet_id };
            if (t.kind === 'in') adj[wId].net += Number(t.total || 0);
            if (t.kind === 'out') adj[wId].net -= Number(t.total || 0);
          });

          console.log('[SHIFT-CLOSE] Transfer adjustments:', JSON.stringify(adj));

          for (const [key, w] of Object.entries(adj)) {
            if (w.net === 0 || !w.id) continue;
            const pm = w.type === 'mobile_wallet' ? 'card' : w.type === 'bank' ? 'transfer' : 'cash';

            if (w.net > 0) {
              db.prepare(`INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by) VALUES ('deposit', ?, 'تحويل داخلي وارد', ?, ?, ?, ?, 'shift_closing', ?, ?)`).run(
                w.net, `شفت ${shiftDate} - وارد ${w.name}`, pm, w.type, w.id, closingId, closedBy);
            } else {
              db.prepare(`INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by) VALUES ('withdrawal', ?, 'تحويل داخلي صادر', ?, ?, ?, ?, 'shift_closing', ?, ?)`).run(
                Math.abs(w.net), `شفت ${shiftDate} - صادر ${w.name}`, pm, w.type, w.id, closingId, closedBy);
            }
          }
        }
      }

      // 3. Record deposits (إيداعات/أرباح) to safe - كل إيداع بشكل منفصل مع فئته
      // ⚠️ ملاحظة: إيداعات "ربح صافي" بتتسجل فوراً في safe_transactions وقت الإيداع
      // (في handler الـ cash-ledger POST)، فلازم نتخطاها هنا عشان منعملش double-count
      if (depositsDetails.length > 0) {
        // تسجيل كل إيداع بشكل منفصل مع فئته
        const defaultCashWalletForDeposits = db.prepare(`
          SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1
        `).get();
        const insertDeposit = db.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', @amount, @category, @desc, 'cash', 'cash', @walletId, 'shift_closing', @refId, @by)
        `);

        for (const dep of depositsDetails) {
          const amount = num(dep.amount, 0);
          // ✅ تخطي ربح صافي - متسجل فعلاً وقت الإيداع
          if (amount > 0 && dep.category !== 'ربح صافي') {
            const category = dep.category || 'إيداع';
            const description = dep.description || '';
            insertDeposit.run({
              amount: amount,
              category: category,
              desc: description ? `${category} - ${description}` : `تقفيل شفت ${shiftDate} - ${category}`,
              walletId: defaultCashWalletForDeposits?.id || null,
              refId: closingId,
              by: closedBy
            });
          }
        }
      } else if (depositsTotal > 0) {
        // Fallback للتوافق مع الكود القديم (لما localStorage مش متاح)
        // ✅ FIX: نخصم إيداعات "ربح صافي" المتسجلة فعلاً عشان منعملش double-count
        let profitDepositsThisShift = 0;
        {
          let pdQuery = `
            SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger
            WHERE ${ownBranchOnly('')} AND kind = 'in' AND ref = 'deposit' AND category = 'ربح صافي'
          `;
          const pdParams = [];
          if (userId) { pdQuery += ` AND user_id = ?`; pdParams.push(userId); }
          if (lastClosingTime) {
            pdQuery += ` AND datetime(created_at) > datetime(?)`;
            pdParams.push(lastClosingTime);
          }
          profitDepositsThisShift = Number(db.prepare(pdQuery).get(...pdParams)?.total || 0);
        }

        const remainingDepositsTotal = Math.max(0, depositsTotal - profitDepositsThisShift);
        if (remainingDepositsTotal > 0) {
          const defaultCashWalletFallback = db.prepare(`
            SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1
          `).get();
          db.prepare(`
            INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
            VALUES ('deposit', @amount, 'إيداعات درج الكاش', @desc, 'cash', 'cash', @walletId, 'shift_closing', @refId, @by)
          `).run({
            amount: remainingDepositsTotal,
            desc: `تقفيل شفت ${shiftDate} - ${depositsCount} إيداع`,
            walletId: defaultCashWalletFallback?.id || null,
            refId: closingId,
            by: closedBy
          });
        }
      }

      // 4. Record withdrawals (مصروفات) from cash wallet - كل سحب بشكل منفصل مع فئته
      if (withdrawsDetails.length > 0) {
        // تسجيل كل مصروف بشكل منفصل مع فئته
        const defaultCashWalletForExpenses = db.prepare(`
          SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1
        `).get();
        const insertExpense = db.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('expense', @amount, @category, @desc, 'cash', 'cash', @walletId, 'shift_closing', @refId, @by)
        `);

        for (const wd of withdrawsDetails) {
          const amount = num(wd.amount, 0);
          if (amount > 0) {
            const category = wd.category || 'مصروفات أخرى';
            const description = wd.description || '';
            insertExpense.run({
              amount: amount,
              category: category,
              desc: description ? `${category} - ${description}` : `تقفيل شفت ${shiftDate} - ${category}`,
              walletId: defaultCashWalletForExpenses?.id || null,
              refId: closingId,
              by: closedBy
            });
          }
        }
      } else if (withdrawsTotal > 0) {
        // Fallback للتوافق مع الكود القديم
        const defaultCashWalletExpFallback = db.prepare(`
          SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1
        `).get();
        db.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('expense', @amount, 'مسحوبات درج الكاش', @desc, 'cash', 'cash', @walletId, 'shift_closing', @refId, @by)
        `).run({
          amount: withdrawsTotal,
          desc: `تقفيل شفت ${shiftDate} - ${withdrawsCount} سحب`,
          walletId: defaultCashWalletExpFallback?.id || null,
          refId: closingId,
          by: closedBy
        });
      }

      // 4.5 Returns - ✅ تم نقل تسجيل المرتجعات لأعلى (يُقرأ مباشرة من cash_ledger بدل الاعتماد على الفرونتند)
      // الكود الجديد في قسم "FIX: تسجيل المرتجعات كـ expense" أعلاه

      // 4.55 ✅ تسجيل تحويلات الأموال (فودافون كاش وغيرها) في الخزنة
      // التحويلات تنقل فلوس بين محافظ الدرج (كاش↔إلكتروني)
      // لازم تتسجل في الخزنة عشان كل محفظة تعكس رصيدها الصحيح
      // ✅ نقرأ من cash_ledger مباشرة حسب wallet_id عشان نسجل في المحفظة الصحيحة
      //    (مش المحفظة الافتراضية) - مهم لو عندك أكتر من محفظة من نفس النوع
      // العمولة بتتسجل منفصلة من كود العمولات أعلاه
      {
        let moneyTransferQuery = `
          SELECT cl.wallet_id, cl.kind, cl.wallet_type,
                 SUM(cl.amount) as total,
                 pw.name as wallet_name, pw.type as pw_type
          FROM cash_ledger cl
          LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
          WHERE ${ownBranchOnly('cl')} AND (cl.ref LIKE 'money_transfer_out_%' OR cl.ref LIKE 'money_transfer_in_%')
            AND cl.ref NOT LIKE 'money_transfer_commission_%'
        `;
        let mtParams = [];

        if (userId) {
          moneyTransferQuery += ` AND cl.user_id = ?`;
          mtParams.push(userId);
        }
        // 🛡️ بعد الختم، صفوف الشفت دي بالظبط هي `shift_id = closingId` —
        //    أدق من مقارنة زمنية بدقة ثانية على حدود التقفيل (SHIFT-009).
        moneyTransferQuery += ` AND cl.shift_id = ?`;
        mtParams.push(closingId);

        moneyTransferQuery += ` GROUP BY cl.wallet_id, cl.kind`;

        const moneyTransfers = db.prepare(moneyTransferQuery).all(...mtParams);

        moneyTransfers.forEach(row => {
          const amount = Number(row.total || 0);
          if (amount <= 0) return;

          const walletId = row.wallet_id || null;
          const walletType = row.pw_type || row.wallet_type || 'cash';
          const walletName = row.wallet_name || (walletType === 'cash' ? 'كاش سائل' : walletType === 'mobile_wallet' ? 'محفظة إلكترونية' : 'حساب بنكي');
          const pm = walletType === 'mobile_wallet' ? 'card' : walletType === 'bank' ? 'transfer' : 'cash';

          if (row.kind === 'out') {
            // تحويل صادر (مثلاً: 5000 خرجت من الكاش)
            db.prepare(`INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by) VALUES ('withdrawal', ?, 'تحويل أموال صادر', ?, ?, ?, ?, 'shift_closing', ?, ?)`).run(
              amount, `شفت ${shiftDate} - تحويل أموال صادر (${walletName})`, pm, walletType, walletId, closingId, closedBy);
          } else if (row.kind === 'in') {
            // تحويل وارد (مثلاً: 5000 دخلت المحفظة الإلكترونية)
            db.prepare(`INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by) VALUES ('deposit', ?, 'تحويل أموال وارد', ?, ?, ?, ?, 'shift_closing', ?, ?)`).run(
              amount, `شفت ${shiftDate} - تحويل أموال وارد (${walletName})`, pm, walletType, walletId, closingId, closedBy);
          }
        });
      }

      // 4.6 POS purchases (مشتريات أجهزة من نقطة البيع)
      // ⚠️ مشتريات POS لا تُسجل كـ expense في الخزنة!
      // السبب:
      // - عند شراء جهاز من زبون، يتم أولاً سحب من الخزنة للدرج (safe_to_drawer_transfer)
      // - هذا السحب يُسجل كـ expense في الخزنة وقتها
      // - ثم يتم الشراء من الدرج (cash_ledger فقط)
      // - لذلك لو سجلنا المشتريات مرة تانية = خصم مزدوج!
      //
      // مثال: خزنة فيها 100، سحب 15 للدرج، اشتريت جهاز بـ 10
      // - السحب: خزنة = 85 (expense -15)
      // - الشراء: جهاز دخل + 5 فاضلة في الدرج
      // - البيع بـ 15: مبيعات +15
      // - عند التقفيل: نسجل مبيعات +15 فقط، والخزنة = 85 + 15 = 100 (صحيح)
      // - لو سجلنا مشتريات -10 كمان = 85 + 15 - 10 = 90 (غلط!)
      //
      // الحالة الوحيدة لتسجيل المشتريات: لو مفيش سحب من الخزنة (شراء من أرباح اليوم)
      // لكن حتى في هذه الحالة، الأرباح (مبيعات) ستُسجل، والمشتريات استخدمت جزء منها
      // فالصافي صحيح بدون تسجيل المشتريات
      //
      // ملخص: لا نسجل مشتريات POS في safe_transactions - السحب من الخزنة كافي

      // 4.6 Record safe withdraws surplus (فائض السحب من الخزنة) per wallet_id
      // Distribute each type's surplus proportionally to the specific wallets
      // that had safe_withdraw entries this shift, so the refund goes back to
      // the *same* wallet the money was withdrawn from (not the default wallet).
      const distributeSurplusByWallet = (surplusAmount, walletType, paymentMethod, typeLabel) => {
        if (!(surplusAmount > 0)) return;

        let swQ = `
          SELECT cl.wallet_id, SUM(cl.amount) as total, pw.name as wallet_name
          FROM cash_ledger cl
          LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
          WHERE ${ownBranchOnly('cl')} AND cl.ref = 'safe_withdraw' AND cl.kind = 'in'
            AND cl.wallet_type = ? AND cl.wallet_id IS NOT NULL
        `;
        const swP = [walletType];
        if (userId) { swQ += ' AND cl.user_id = ?'; swP.push(userId); }
        if (lastClosingTime) { swQ += ' AND datetime(cl.created_at) > datetime(?)'; swP.push(lastClosingTime); }
        swQ += ' GROUP BY cl.wallet_id';

        const rows = db.prepare(swQ).all(...swP);
        const totalWithdraws = rows.reduce((s, r) => s + Number(r.total || 0), 0);

        const insertDeposit = db.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'استرداد رصيد سحب الخزنة', ?, ?, ?, ?, 'shift_closing', ?, ?)
        `);

        if (totalWithdraws <= 0 || rows.length === 0) {
          // Fallback: no per-wallet safe_withdraw rows found — use default wallet.
          const def = db.prepare(
            `SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = ? AND is_default = 1 AND is_active = 1 LIMIT 1`
          ).get(walletType);
          insertDeposit.run(
            surplusAmount,
            `تقفيل شفت ${shiftDate} - استرداد رصيد سحب الخزنة (${typeLabel})`,
            paymentMethod, walletType, def?.id || null, closingId, closedBy
          );
          return;
        }

        // Proportional distribution; last row absorbs rounding drift.
        let remaining = r2(surplusAmount);
        rows.forEach((row, idx) => {
          const walletId = row.wallet_id;
          const walletName = row.wallet_name || typeLabel;
          const share = idx === rows.length - 1
            ? r2(remaining)
            : r2((surplusAmount * Number(row.total || 0) / totalWithdraws));
          remaining = r2((remaining - share));
          if (share <= 0) return;
          insertDeposit.run(
            share,
            `تقفيل شفت ${shiftDate} - استرداد رصيد سحب الخزنة (${walletName})`,
            paymentMethod, walletType, walletId, closingId, closedBy
          );
        });
      };

      distributeSurplusByWallet(safeWithdrawsSurplusCash,   'cash',          'cash',     'كاش');
      distributeSurplusByWallet(safeWithdrawsSurplusMobile, 'mobile_wallet', 'card',     'محفظة');
      distributeSurplusByWallet(safeWithdrawsSurplusBank,   'bank',          'transfer', 'بنك');

      // 4.7 ✅ POS purchases - record expense for the portion paid from drawer cash (sales)
      // الكومنت في 4.6 صحيح فقط لما الدرج كان فاضي ومحتاج يسحب من الخزنة الأول.
      // لو الدرج كان فيه فلوس كافية من المبيعات، الشراء بيتم من الدرج بدون سحب من الخزنة،
      // فالخزنة لازم نسجلها كـ expense هنا، وإلا الخزنة تقبض كامل المبيعات بدون خصم تكلفة الشراء.
      // نطرح أي سحوبات خزنة كانت بسبب شراء POS (متسجلة كـ expense وقت الشراء) لمنع الخصم المزدوج.
      let posPurchaseExpenseToRecord = 0;
      if (posPurchasesTotal > 0) {
        // 🔧 FIX: سحب الخزنة لتمويل شراء جهاز بيتسجل عبر مسارين:
        //   - الحالي (pos.js → safe-to-drawer-transfer): note = "سحب لشراء جهاز من زبون (..)"
        //   - القديم (pos-purchase-device): note = "[POS] سحب من الخزنة لشراء جهاز"
        // الاتنين بيحتووا "لشراء جهاز". الفلتر القديم كان بيطابق '[POS]%' بس،
        // فكان بيفوّت سحوبات المسار الحالي → posSafeWithdrawSum=0 → خصم مزدوج (مصروف + سحب).
        // بنطابق "%لشراء جهاز%" عشان نمسك المسارين، ومنمسكش تحويلات الدرج اليدوية
        // (note بتاعها "تحويل لدرج الكاش" أو سبب مخصص من غير "لشراء جهاز").
        let posSwQuery = `
          SELECT COALESCE(SUM(amount), 0) as total
          FROM cash_ledger
          WHERE ${ownBranchOnly('')} AND ref = 'safe_withdraw' AND kind = 'in'
            AND (note LIKE '%لشراء جهاز%' OR note LIKE '[POS]%')
        `;
        const posSwParams = [];
        if (userId) { posSwQuery += ` AND user_id = ?`; posSwParams.push(userId); }
        if (lastClosingTime) {
          posSwQuery += ` AND datetime(created_at) > datetime(?)`;
          posSwParams.push(lastClosingTime);
        }
        const posSafeWithdrawSum = Number(db.prepare(posSwQuery).get(...posSwParams)?.total || 0);
        posPurchaseExpenseToRecord = Math.max(0, posPurchasesTotal - posSafeWithdrawSum);

        if (posPurchaseExpenseToRecord > 0) {
          const defaultCashWalletForPos = db.prepare(`
            SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1
          `).get();
          db.prepare(`
            INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
            VALUES ('expense', @amount, 'شراء أجهزة من العملاء', @desc, 'cash', 'cash', @walletId, 'shift_closing', @refId, @by)
          `).run({
            amount: posPurchaseExpenseToRecord,
            desc: `تقفيل شفت ${shiftDate} - شراء ${posPurchasesCount} جهاز (مدفوع من رصيد الدرج)`,
            walletId: defaultCashWalletForPos?.id || null,
            refId: closingId,
            by: closedBy
          });
        }
      }

      // 5. Record cash difference (عجز/زيادة) in cash wallet
      if (cashDifference !== 0) {
        const defaultCashWalletForDiff = db.prepare(`
          SELECT id FROM payment_wallets WHERE ${ownBranchOnly('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1
        `).get();
        if (cashDifference > 0) {
          // Surplus - زيادة
          db.prepare(`
            INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
            VALUES ('deposit', @amount, 'زيادة كاش', @desc, 'cash', 'cash', @walletId, 'shift_closing', @refId, @by)
          `).run({
            amount: cashDifference,
            desc: `تقفيل شفت ${shiftDate} - زيادة في الكاش`,
            walletId: defaultCashWalletForDiff?.id || null,
            refId: closingId,
            by: closedBy
          });
        } else {
          // Shortage - عجز
          db.prepare(`
            INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
            VALUES ('expense', @amount, 'عجز كاش', @desc, 'cash', 'cash', @walletId, 'shift_closing', @refId, @by)
          `).run({
            amount: Math.abs(cashDifference),
            desc: `تقفيل شفت ${shiftDate} - عجز في الكاش`,
            walletId: defaultCashWalletForDiff?.id || null,
            refId: closingId,
            by: closedBy
          });
        }
      }

      // 6. لا نسجل في cash_ledger لأن:
      // - المبيعات/الإيداعات/المسحوبات اليدوية تذهب للخزنة مباشرة
      // - مشتريات POS أصلاً مسجلة في cash_ledger من وقت الشراء
      // - سحب من الخزنة أصلاً مسجل في cash_ledger
      //
      // الـ cash_ledger يُستخدم فقط لتتبع رصيد الدرج اللحظي
      // وبيتم فلترته بناءً على lastClosingTime في pos.js

      // ✅ تحديث total_to_safe ليعكس مصروف شراء POS المسجل بالأعلى
      const finalTotalToSafe = totalToSafe - posPurchaseExpenseToRecord;
      if (posPurchaseExpenseToRecord > 0) {
        db.prepare(`UPDATE shift_closings SET total_to_safe = ? WHERE id = ?`).run(finalTotalToSafe, closingId);
      }

      flushShiftWithdrawals();
      settleBatch(db, 'shift_closing', closingId, (w) => safeReport.walletBalance({ walletId: w.wallet_id, walletType: w.wallet_type }));
      endBatch(db);
      return { closingId, totalToSafe: finalTotalToSafe, cashDifference, posPurchasesTotal };
    });

    try {
      const result = closeShift();
      // 🕐 وقت التقفيلة بساعة القاعدة — الواجهة بتبدأ منه الشفت الجديد. ساعة JS
      //    ممكن تبعد عنها ساعة (توقيت صيفي في ICU ومش في ويندوز: DR.IPHONE
      //    2026-10-24، SQLite = UTC+2 والواجهة UTC+3) فمبيعات الساعة اللي بعد
      //    التقفيل كانت بتختفي من الدرج وهي لسه ماتقفلتش.
      const closedAtRow = db.prepare(`SELECT closed_at FROM shift_closings WHERE id = ?`).get(result.closingId);
      return {
        ok: true,
        id: result.closingId,
        closed_at: closedAtRow ? closedAtRow.closed_at : null,
        total_to_safe: result.totalToSafe,
        cash_difference: result.cashDifference,
        pos_purchases_total: result.posPurchasesTotal
      };
    } catch (error) {
      return fail('shift_close_failed: ' + error.message, 500);
    }

  }

  // ══════════════════════════════════════════════════════════════════
  // شفت المستخدم — db.js:19670-19760 (4.3.1)
  // لا تناديها شاشة الريندرر (عميل موبايل/LAN)، وغيابها كان 501.
  // العزل: فرع الجهاز وحده — الأصل يقرأ الشفت المفتوح بلا فحص فرع
  // في current/ledger، وذاك تسريب لا يُنسخ (PARTIAL-security مقصود).
  // ══════════════════════════════════════════════════════════════════

  _userShiftSession(session) {
    const userId = Number(session && session.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new ShiftCloseError('غير مصرح', 401);
    }
    return { userId, username: String((session && session.username) || 'system') };
  }

  _openUserShift(userId) {
    return this.conn.prepare(
      `SELECT * FROM user_shifts WHERE branch_id = ? AND user_id = ? AND status = 'open'`,
    ).get(currentBranchId(this.conn), userId) || null;
  }

  /** POST /user-shift/open — db.js:19670 · شفت مفتوح واحد لكل فرع. */
  openUserShift(p = {}, session = null) {
    const { userId, username } = this._userShiftSession(session);
    const raw = p && p.opening_balance !== undefined && p.opening_balance !== null
      ? Number(p.opening_balance) : 0;
    if (!Number.isFinite(raw) || raw < 0 || raw > 1000000000) {
      throw new ShiftCloseError('رصيد افتتاحي غير صحيح', 400);
    }
    if (this._openUserShift(userId)) {
      throw new ShiftCloseError('لديك شفت مفتوح بالفعل. يجب إغلاقه أولاً', 400);
    }
    const info = this.conn.prepare(`
      INSERT INTO user_shifts (user_id, username, opening_balance, status, branch_id)
      VALUES (?, ?, ?, 'open', ?)
    `).run(userId, username, raw, currentBranchId(this.conn));
    return {
      ok: true,
      shift_id: Number(info.lastInsertRowid),
      message: `تم فتح الشفت بنجاح برصيد افتتاحي ${raw} ج.م`,
    };
  }

  /** GET /user-shift/current — db.js:19706 · الشفت + ملخص دفتر الدرج. */
  currentUserShift(session = null) {
    const { userId } = this._userShiftSession(session);
    const shift = this._openUserShift(userId);
    if (!shift) return { shift: null, has_open_shift: false };
    const summary = this.conn.prepare(`
      SELECT
        COUNT(CASE WHEN kind = 'in' AND ref = 'sale' THEN 1 END) AS sales_count,
        COALESCE(SUM(CASE WHEN kind = 'in' AND ref = 'sale' AND wallet_type = 'cash' THEN amount ELSE 0 END), 0) AS sales_cash,
        COALESCE(SUM(CASE WHEN kind = 'in' AND ref = 'sale' AND wallet_type = 'mobile_wallet' THEN amount ELSE 0 END), 0) AS sales_mobile,
        COALESCE(SUM(CASE WHEN kind = 'in' AND ref = 'sale' AND wallet_type = 'bank' THEN amount ELSE 0 END), 0) AS sales_bank,
        COALESCE(SUM(CASE WHEN kind = 'in' AND ref = 'sale' THEN amount ELSE 0 END), 0) AS sales_total,
        COUNT(CASE WHEN kind = 'in' AND ref = 'deposit' THEN 1 END) AS deposits_count,
        COALESCE(SUM(CASE WHEN kind = 'in' AND ref = 'deposit' THEN amount ELSE 0 END), 0) AS deposits_total,
        COUNT(CASE WHEN kind = 'out' AND ref = 'withdraw' THEN 1 END) AS withdraws_count,
        COALESCE(SUM(CASE WHEN kind = 'out' AND ref = 'withdraw' THEN amount ELSE 0 END), 0) AS withdraws_total
      FROM cash_ledger
      WHERE branch_id = ? AND user_id = ? AND shift_id = ?
    `).get(currentBranchId(this.conn), userId, shift.id);
    return { shift, has_open_shift: true, summary };
  }

  /** GET /user-shift/ledger — db.js:19742 · حركات درج الشفت المفتوح. */
  userShiftLedger(session = null) {
    const { userId } = this._userShiftSession(session);
    const shift = this._openUserShift(userId);
    if (!shift) return { ledger: [], shift_id: null };
    const ledger = this.conn.prepare(`
      SELECT * FROM cash_ledger
      WHERE branch_id = ? AND user_id = ? AND shift_id = ?
      ORDER BY created_at DESC
    `).all(currentBranchId(this.conn), userId, shift.id);
    return { ledger, shift_id: shift.id };
  }
}

module.exports = { ShiftCloseBackend, ShiftCloseError, beginBatch, endBatch, settleBatch, BATCH_KEY, BLOCK_MESSAGE };
