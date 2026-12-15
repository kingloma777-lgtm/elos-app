'use strict';

/**
 * 🛡️ حارس الخزنة — تعريف واحد لـ«المتاح» يُستدعى من كل كاتب نقدي.
 *
 * المرجع: `D:\elos-full\db.js:30038` (توريد الإكسسوار) و`:39986` (توريد قطع
 * الصيانة) — النصّان يكتبان نفس الحسبة مرتين، ولذلك انتقلت هنا مرة واحدة:
 *   المتاح = Σ(deposit, sale) − Σ(withdrawal, purchase, expense)
 *   مقيَّدًا بالفرع، وبالمحفظة المحددة إن أُرسلت وإلا بكل محافظ النوع.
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
  const wid = walletId === null || walletId === undefined || walletId === '' ? null : Number(walletId);
  const cond = wid
    ? { sql: '(wallet_id = ? OR (wallet_id IS NULL AND wallet_type = ?))', args: [wid, walletType] }
    : { sql: "(wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash'))", args: [walletType, walletType] };

  const one = (types) => Number(db.prepare(
    `SELECT COALESCE(SUM(amount), 0) AS v FROM safe_transactions
      WHERE deleted_at IS NULL AND branch_id = ? AND type IN (${types}) AND ${cond.sql}`
  ).get(branch, ...cond.args).v) || 0;

  return roundMoney(one("'deposit','sale'") - one("'withdrawal','purchase','expense'"), dp);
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
