'use strict';

/**
 * 🏦 المحافظ — كل قيد نقدي يقف على صف حقيقي في payment_wallets.
 *
 * wallet_type مش نص مكتوب في موضع النداء: يأتي من طريقة الدفع عبر
 * walletTypeFor(). اليوم النقد وحده مدعوم، وأي طريقة أخرى ترمي ValidationError
 * صريحًا — لا سقوط صامت على 'cash'.
 *
 * المحفظة الافتراضية تُنشأ مرة واحدة وتُعاد للأبد: لا تُنشأ محفظة لكل بيعة.
 */

const { ValidationError } = require('./errors');
const { roundMoney, moneyScale } = require('./money');
const { currentBranchId } = require('./settings');

const WALLET_TYPE_BY_METHOD = Object.freeze({
  cash: 'cash',
});

const DEFAULT_WALLET_NAME = Object.freeze({
  cash: 'الخزنة النقدية',
});

/**
 * نوع المحفظة من طريقة الدفع.
 * @param {string} method طريقة الدفع كما تُخزَّن على الحركة
 * @returns {'cash'}
 */
function walletTypeFor(method) {
  const m = String(method === undefined || method === null || method === '' ? 'cash' : method)
    .trim()
    .toLowerCase();
  const t = WALLET_TYPE_BY_METHOD[m];
  if (!t) {
    throw new ValidationError('wallets', 'paymentMethod', `طريقة الدفع «${m}» غير مدعومة بعد`);
  }
  return t;
}

/**
 * محفظة الفرع الافتراضية لهذا النوع — موجودة تُعاد، وغائبة تُنشأ مرة واحدة.
 * @param {{prepare: Function}} db
 * @param {string} walletType
 */
function defaultWalletId(db, walletType) {
  const found = db.prepare(
    `SELECT id FROM payment_wallets
      WHERE type = ? AND branch_id = 1 AND is_active = 1
      ORDER BY is_default DESC, id
      LIMIT 1`
  ).get(walletType);
  if (found) return Number(found.id);

  const name = DEFAULT_WALLET_NAME[walletType] || `خزنة ${walletType}`;
  const ins = db.prepare(
    `INSERT INTO payment_wallets (name, type, is_active, is_default, notes, branch_id)
     VALUES (?, ?, 1, 1, 'محفظة افتراضية — تُنشأ مرة واحدة عند أول قيد', 1)`
  ).run(name, walletType);
  return Number(ins.lastInsertRowid);
}

/**
 * يعيد معرّف محفظة صالحًا لهذا النوع: المعرّف المُمرَّر إن كان موجودًا
 * ونشطًا ومن نفس النوع وعلى الفرع 1، وإلا محفظة الفرع الافتراضية لهذا النوع.
 * @param {{prepare: Function}} db
 * @param {string} walletType
 * @param {number|string|null} providedId
 */
function ensureWalletId(db, walletType, providedId = null) {
  const type = String(walletType === undefined || walletType === null ? '' : walletType).trim();
  if (!type) throw new ValidationError('wallets', 'walletType', 'الحقل «walletType» مطلوب');

  if (providedId !== null && providedId !== undefined && String(providedId).trim() !== '') {
    const id = Number(providedId);
    if (Number.isInteger(id) && id > 0) {
      const w = db.prepare(
        `SELECT id FROM payment_wallets
          WHERE id = ? AND type = ? AND is_active = 1 AND branch_id = 1`
      ).get(id, type);
      if (w) return Number(w.id);
    }
  }

  return defaultWalletId(db, type);
}

/**
 * رصيد محفظة واحدة: مجموع الداخل ناقص مجموع الخارج، مقرَّبًا بمنازل العملة.
 *
 * الحصر بـ wallet_id لا بـ wallet_type: درج فرع آخر أو محفظة أخرى ليست درجًا
 * ندفع منه. هذا هو نفس حساب الحارس في المرحلة 4.1، مرفوعًا إلى مكان واحد
 * لأن شاشة البيع تحتاجه أيضًا (رصيد الدرج قبل/بعد).
 *
 * @param {{prepare: Function}} db
 * @param {number} walletId
 * @param {number} dp منازل العملة — إلزامية، لا افتراضي
 */
function walletBalance(db, walletId, dp) {
  const r = db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b
       FROM cash_ledger WHERE wallet_id = ?`
  ).get(walletId);
  return roundMoney(Number(r.b), dp);
}

/**
 * رصيد **الدرج** — منقول من `elos-full/db/wallet-guard.js:127`.
 *
 * ⚠️ ليس `walletBalance` فوق: هذا يقيس درجًا واحدًا بنوعه ومحفظته، ويشمل
 *    الصفوف القديمة التي سبقت عمود `wallet_id` (`wallet_id IS NULL`)،
 *    ويقف عند **آخر تقفيلة شفت للفرع** — لأن `shift-close` يفرّغ الدرج إلى
 *    الخزنة بـ`UPDATE shift_id` بلا صفّ `out` مقابل، فجمع كل التاريخ يعطي
 *    رصيدًا أكبر من محتوى الدرج ويوافق على صرف غير موجود.
 *
 * @param {{prepare:Function}} db
 * @param {string} walletType cash · mobile_wallet · bank
 * @param {number|string|null} walletId محفظة بعينها؛ غائبة ⇒ افتراضية النوع
 * @param {number} branchId فرع **الجهاز** — الحارس لا يتبع نطاق الرؤية
 * @param {number} dp منازل العملة
 */
function drawerBalance(db, walletType, walletId, branchId, dp) {
  const type = walletType || 'cash';
  const branch = Number(branchId) || 1;

  let id = null;
  if (walletId) {
    const n = parseInt(walletId, 10);
    if (!Number.isNaN(n) && n > 0) id = n;
  }
  if (!id) {
    // الحارس يعمل حتى على قاعدة ناقصة — لا نرمي لأن محفظة غائبة
    try { id = ensureWalletId(db, type, null); } catch (_e) { id = null; }
  }

  const legacy = "(wallet_id IS NULL AND (wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash')))";
  const where = id ? `(wallet_id = ? OR ${legacy})` : legacy;
  const params = id ? [id, type, type] : [type, type];

  const lastClosing = db.prepare(
    'SELECT closed_at FROM shift_closings WHERE branch_id = ? ORDER BY closed_at DESC LIMIT 1'
  ).get(branch);

  let windowSql = '';
  const windowParams = [];
  if (lastClosing && lastClosing.closed_at) {
    windowSql = ' AND datetime(created_at) > datetime(?)';
    windowParams.push(lastClosing.closed_at);
  }

  const row = db.prepare(`
    SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) AS bal
    FROM cash_ledger
    WHERE branch_id = ? AND (${where})${windowSql}
  `).get(branch, ...params, ...windowParams);

  return roundMoney(row ? Number(row.bal) || 0 : 0, dp);
}

/**
 * 🔍 فحص سلامة دفتر النقد — منقول من `elos-full/db/wallet-guard.js:281`.
 *
 * خمسة فحوص، كلها على **فرع الجهاز** (`MINE()` عندهم) لا على نطاق الرؤية:
 * الحارس لا يعرض «كل الفروع مجمّعة»، وإلا لعدّ رصيد فرع آخر سالبًا في فرعنا.
 *
 * ⚠️ **السماحية هنا ليست `moneyEpsilon`.** الأصل يستخدم `moneyEps()`
 *    (`db/money.js:47`) وهي **وحدة نقدية كاملة** = `1 / moneyScale` = 0.01
 *    لمصر، بينما `moneyEpsilon(dp)` في هذا المشروع = **نصف وحدة** = 0.005.
 *    استبدال إحداهما بالأخرى يغيّر النتيجة: محفظة برصيد -0.006 تُبلَّغ في
 *    الجديد ولا تُبلَّغ في الأصل. نُبقي 1/scale حرفًا.
 *
 * @param {{prepare: Function}} db
 * @param {number} dp منازل العملة — إلزامية
 * @returns {{ok: boolean, issues: Array<object>, checkedAt: string}}
 */
function runIntegrityCheck(db, dp) {
  const branchId = Number(currentBranchId(db)) || 1;
  const eps = 1 / moneyScale(dp);                 // moneyEps() لا moneyEpsilon()
  const issues = [];

  // 1) حركات بلا wallet_id
  const nullWallet = db.prepare(
    'SELECT COUNT(*) AS cnt FROM cash_ledger WHERE branch_id = ? AND wallet_id IS NULL'
  ).get(branchId);
  if (nullWallet.cnt > 0) {
    issues.push({
      type: 'null_wallet_id',
      severity: 'warning',
      count: nullWallet.cnt,
      message: `${nullWallet.cnt} حركة بدون wallet_id`,
    });
  }

  // 2) حركات بلا user_id
  const nullUser = db.prepare(
    'SELECT COUNT(*) AS cnt FROM cash_ledger WHERE branch_id = ? AND user_id IS NULL'
  ).get(branchId);
  if (nullUser.cnt > 0) {
    issues.push({
      type: 'null_user_id',
      severity: 'info',
      count: nullUser.cnt,
      message: `${nullUser.cnt} حركة بدون user_id`,
    });
  }

  // 3) محافظ برصيد سالب — صف لكل محفظة
  const negativeBalances = db.prepare(`
    SELECT cl.wallet_id AS wallet_id, pw.name AS wallet_name, pw.type AS wallet_type,
      COALESCE(SUM(CASE cl.kind WHEN 'in' THEN cl.amount ELSE -cl.amount END), 0) AS balance
    FROM cash_ledger cl
    LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
    WHERE cl.branch_id = ? AND cl.wallet_id IS NOT NULL
    GROUP BY cl.wallet_id
    HAVING balance < -${eps}
  `).all(branchId);

  negativeBalances.forEach((w) => {
    issues.push({
      type: 'negative_balance',
      severity: 'critical',
      walletId: w.wallet_id,
      walletName: w.wallet_name || 'Unknown',
      walletType: w.wallet_type,
      balance: w.balance,
      message: `محفظة "${w.wallet_name}" (ID: ${w.wallet_id}) رصيدها سالب: ${Number(w.balance).toFixed(dp)} ج.م`,
    });
  });

  // 4) wallet_id يشير لمحفظة غير موجودة
  const orphaned = db.prepare(`
    SELECT COUNT(*) AS cnt FROM cash_ledger cl
    LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
    WHERE cl.branch_id = ? AND cl.wallet_id IS NOT NULL AND pw.id IS NULL
  `).get(branchId);
  if (orphaned.cnt > 0) {
    issues.push({
      type: 'orphaned_wallet_id',
      severity: 'warning',
      count: orphaned.cnt,
      message: `${orphaned.cnt} حركة تشير لمحفظة غير موجودة`,
    });
  }

  // 5) حركات مكررة محتملة (نفس المبلغ والمرجع والمحفظة والاتجاه في أقل من ثانيتين)
  const duplicates = db.prepare(`
    SELECT COUNT(*) AS cnt FROM (
      SELECT a.id FROM cash_ledger a, cash_ledger b
      WHERE a.branch_id = ? AND b.branch_id = ? AND a.id < b.id
        AND a.amount = b.amount AND a.ref = b.ref
        AND a.wallet_id = b.wallet_id AND a.kind = b.kind
        AND ABS(julianday(a.created_at) - julianday(b.created_at)) * 86400 < 2
      LIMIT 100
    )
  `).get(branchId, branchId);
  if (duplicates.cnt > 0) {
    issues.push({
      type: 'potential_duplicates',
      severity: 'info',
      count: duplicates.cnt,
      message: `${duplicates.cnt} حركة يحتمل أنها مكررة`,
    });
  }

  return {
    ok: issues.length === 0,
    issues,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  ensureWalletId,
  defaultWalletId,
  walletTypeFor,
  walletBalance,
  drawerBalance,
  runIntegrityCheck,
  WALLET_TYPE_BY_METHOD,
  DEFAULT_WALLET_NAME,
};
