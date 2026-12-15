'use strict';

/**
 * 🛡️ حارس الخزنة — تعريف واحد لـ«المتاح» يُستدعى من كل كاتب نقدي.
 *
 * المرجع: `D:\elos-full\db.js:30038` (توريد الإكسسوار) و`:39986` (توريد قطع
 * الصيانة) — النصّان يكتبان نفس الحسبة مرتين، ولذلك انتقلت هنا مرة واحدة:
 *   المتاح هو `stats.safeWalletBalance` في الأصل حرفًا: الداخل
 *   (deposit/sale) − الخارج (withdrawal/purchase/expense) − التحويل
 *   القديم الصادر (`transfer`) + التحويل القديم الوارد إلى المحفظة
 *   المحددة (أو إلى نوعها عند غياب المعرّف). إسقاط `transfer` كان يجعل
 *   الحارس يسمح بصرف مبلغ خرج فعلًا بتحويل قديم.
 *
 * `deleted_at IS NULL` شرط دائم: القيد الممسوح لا رصيد له. و`wallet_type IS
 * NULL` يُقرأ نقدًا — البيانات القديمة سبقت عمود النوع (نفس تعبير الأصل).
 *
 * سياسة السالب: الافتراضي **منع** (db.js:464)، ولا يُسمح بالمرور إلا إذا كان
 * `safeNegativePolicy = 'allow_warn'` صراحةً.
 */

const { roundMoney } = require('./money');

/**
 * رصيد المحفظة المتاح.
 * @param {{prepare:Function}} db
 * @param {string} walletType cash · mobile_wallet · bank
 * @param {number|string|null} walletId محفظة بعينها، أو null لكل محافظ النوع
 * @param {number} branchId
 * @param {number} dp منازل العملة — إلزامية
 */
function walletAvailable(db, walletType, walletId, branchId, dp) {
  const branch = Number(branchId) || 1;
  const type = walletType || 'cash';
  const wid = walletId === null || walletId === undefined || walletId === '' ? null : Number(walletId);

  if (wid) {
    const row = db.prepare(`
      SELECT ROUND(COALESCE(SUM(CASE
          WHEN st.type IN ('deposit','sale') THEN st.amount
          WHEN st.type IN ('withdrawal','purchase','expense') THEN -st.amount
          WHEN st.type = 'transfer' THEN -st.amount
          ELSE 0 END), 0)
        + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                    WHERE t.deleted_at IS NULL AND t.branch_id = ? AND t.type = 'transfer'
                      AND (t.target_wallet_id = ?
                           OR (t.target_wallet_id IS NULL AND t.target_wallet = ?
                               AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = ? AND w.type = ?
                                          AND w.is_default = 1 AND w.branch_id = ?)))), 0), ?) AS bal
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = ?
        AND (st.wallet_id = ? OR (st.wallet_id IS NULL AND st.wallet_type = ?
             AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = ? AND w.type = ?
                        AND w.is_default = 1 AND w.branch_id = ?)))
    `).get(branch, wid, type, wid, type, branch, dp, branch, wid, type, wid, type, branch) || {};
    return roundMoney(Number(row.bal) || 0, dp);
  }

  const row = db.prepare(`
    SELECT ROUND(COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ('withdrawal','purchase','expense') THEN -st.amount
        WHEN st.type = 'transfer' THEN -st.amount
        ELSE 0 END), 0)
      + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                  WHERE t.deleted_at IS NULL AND t.branch_id = ? AND t.type = 'transfer'
                    AND t.target_wallet = ?), 0), ?) AS bal
    FROM safe_transactions st
    WHERE st.deleted_at IS NULL AND st.branch_id = ?
      AND (st.wallet_type = ? OR (st.wallet_type IS NULL AND ? = 'cash'))
  `).get(branch, type, dp, branch, type, type) || {};
  return roundMoney(Number(row.bal) || 0, dp);
}

/** هل سياسة الخزنة تمنع السالب؟ الافتراضي «منع» كما عندهم (db.js:464). */
function safeNegativeBlocked(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'safeNegativePolicy' AND branch_id = 0").get();
  return !(row && String(row.value) === 'allow_warn');
}

/** أسماء المحافظ في رسالة الرفض — نفس نصوص الأصل. */
const WALLET_NAMES = Object.freeze({
  cash: 'الكاش',
  mobile_wallet: 'المحفظة الإلكترونية',
  bank: 'الحساب البنكي',
});

/** رسالة رفض الرصيد غير الكافي — db.js:30042 · 40003 (نفس الصياغة). */
function insufficientMessage(walletType, available, needed, dp) {
  const name = WALLET_NAMES[walletType] || 'المحفظة';
  return `رصيد ${name} غير كافٍ (المتاح ${available.toFixed(dp)} ج.م، المطلوب ${needed.toFixed(dp)} ج.م). `
    + 'اشحن الخزنة الأول أو سجّل المدفوع فعلياً والباقي آجل.';
}

module.exports = { walletAvailable, safeNegativeBlocked, insufficientMessage, WALLET_NAMES };
