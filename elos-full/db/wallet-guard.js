// db/wallet-guard.js
// ═══════════════════════════════════════════════════════════════════
// 🛡️ Wallet Guard - حماية مركزية لكل عمليات cash_ledger
// ═══════════════════════════════════════════════════════════════════

const { getDb, currentBranchId } = require('./context');
const { moneyDp, moneyEps } = require('./money');

// ═══════════════════════════════════════════════════════════════════
// 🔒 نطاق الفرع في الموديول ده = **فرع الجهاز دايمًا**
// ═══════════════════════════════════════════════════════════════════
// كل دالة هنا **حارس صرف** أو فحص سلامة على دفتر الجهاز — مفيش ولا واحدة
// شاشة عرض. عشان كده مفيش `branchScope` هنا خالص ولا باراميتر نطاق:
// لو حارس الدرج اتبع نطاق الرؤية، الإدارة وهي شايفة «كل الفروع مجمّعة»
// تقدر تصرف من درج فرع تاني.
//
// (التفرقة الكاملة عرض/حارس متوثّقة جنب `ownBranchOnly` في db.js.)
const MINE = (alias) => `${alias ? alias + '.' : ''}branch_id = ${Number(currentBranchId())}`;

// ═══════════════════════════════════════════════════════════════════
// 🔍 ensureWalletId - ضمان وجود wallet_id دائماً (لا يرجع NULL)
// ═══════════════════════════════════════════════════════════════════
// 🔴 **كل بحث هنا مقصور على فرع الجهاز.** من غير كده الـfallback بيلقط
//    **محفظة فرع تاني** (أول محفظة نشطة من النوع)، وبعدين `insertLedger`
//    بيكتب صف درج مربوط بيها. حارس الملكية بيختم الصف بفرعنا بس
//    `wallet_id` بيفضل شاور على محفظة الفرع التاني → الفلوس بتتنسب لمحفظة
//    مش بتاعتنا، والرصيدين يبقوا غلط في الفرعين مع بعض وبصمت.
//
// 🔴 **ومن نفس النوع.** الـfallback القديم كان بيرجع «أي محفظة كاش» لو الفرع مالوش
//    محفظة من النوع المطلوب: بيعة «تحويل بنكي» في فرع من غير محفظة بنكية كانت
//    بتتسجّل `wallet_type='bank'` على **id محفظة الكاش** — رصيد المحفظة (بالـid)
//    يشيلها كاش ورصيد النوع يشيلها بنك، والخزنة تبان مش مظبوطة (الداتابيز التجريبية
//    2026-11-10: 134,450 «بنك» في طنطا جوّه محفظة الكاش).
//    لو مفيش محفظة من النوع في الفرع بنعمل **الافتراضية بتاعته** — نفس المحفظة اللي
//    صفحة الخزينة بتعملها لوحدها (self-healing في راوت safe-balance) وبنفس الاسم.
//    ليه مش رفض: الفلوس اتقبضت فعلاً من العميل، والرفض بيوقع البيعة كلها عند
//    الكاشير على حاجة مايقدرش يصلّحها من نقطة البيع، والمحفظة دي هتتعمل كده كده
//    أول ما حد يفتح الخزينة.
const DEFAULT_WALLET_NAMES = {
  cash: 'كاش سائل - افتراضي',
  mobile_wallet: 'محفظة إلكترونية - افتراضي',
  bank: 'حساب بنكي - افتراضي',
};

function ensureWalletId(walletType, providedWalletId) {
  const db = getDb();
  // نوع مش معروف (مش من الأنواع التلاتة) = كاش، زي السلوك القديم
  const type = DEFAULT_WALLET_NAMES[walletType] ? walletType : 'cash';

  // لو wallet_id موجود — نتحقق إنه صالح **وإنه بتاع فرعنا** و(لو النوع متحدد) **من نفس النوع**
  if (providedWalletId) {
    const id = parseInt(providedWalletId);
    if (!isNaN(id) && id > 0) {
      const exists = walletType
        ? db.prepare(`SELECT id FROM payment_wallets WHERE id = ? AND type = ? AND is_active = 1 AND ${MINE()}`).get(id, type)
        : db.prepare(`SELECT id FROM payment_wallets WHERE id = ? AND is_active = 1 AND ${MINE()}`).get(id);
      if (exists) return id;
    }
  }

  // Fallback: جلب المحفظة الافتراضية من النوع المطلوب
  const defaultWallet = db.prepare(
    `SELECT id FROM payment_wallets WHERE type = ? AND is_default = 1 AND is_active = 1 AND ${MINE()} LIMIT 1`
  ).get(type);

  if (defaultWallet) return defaultWallet.id;

  // آخر محاولة: أي محفظة نشطة من هذا النوع
  const anyWallet = db.prepare(
    `SELECT id FROM payment_wallets WHERE type = ? AND is_active = 1 AND ${MINE()} LIMIT 1`
  ).get(type);

  if (anyWallet) return anyWallet.id;

  // مفيش ولا محفظة من النوع ده في الفرع → الافتراضية بتاعته (مش محفظة من نوع تاني)
  const created = db.prepare(
    `INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, ?, 1, 1, ?)`
  ).run(DEFAULT_WALLET_NAMES[type], type, Number(currentBranchId()));
  return Number(created.lastInsertRowid);
}

// ═══════════════════════════════════════════════════════════════════
// 💰 getWalletBalance - حساب الرصيد الفعلي لمحفظة معينة
// ═══════════════════════════════════════════════════════════════════
function getWalletBalance(walletId, userId) {
  const db = getDb();
  let sql = `SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) as balance FROM cash_ledger WHERE ${MINE()} AND wallet_id = ?`;
  const params = [walletId];

  if (userId) {
    sql += ' AND user_id = ?';
    params.push(userId);
  }

  const row = db.prepare(sql).get(...params);
  return row ? row.balance : 0;
}

// ═══════════════════════════════════════════════════════════════════
// 🛡️ getDrawerBalance - التعريف المعتمد الوحيد لأي **حارس صرف**
// ═══════════════════════════════════════════════════════════════════
//
// ليه موجودة:
//   `cash_ledger` جدول متعدد المحافظ (كاش · محفظة إلكترونية · بنك). كان في
//   ستة حرّاس صرف في `db.js` بيسألوا «الكاش يكفي؟» بـ:
//
//       SELECT SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END)
//       FROM cash_ledger            ← من غير أي شرط محفظة
//
//   يعني بيجمعوا الكاش على البنك على المحفظة في رقم واحد. اتقاس على قاعدة
//   فحص معزولة: إيداع 5,000 على **البنك** والكاش صفر →
//   `check-cash-balance?amount=2000` رد `cashDrawerBalance: 5000` و
//   `sufficient: true`، يعني وافق على صرف 2,000 كاش من درج فيه صفر كاش
//   **ومن غير ما يسحب من الخزنة يغطّيه**.
//
// الفرق عن `getWalletBalance`:
//   دي بتاخد **نوع** المحفظة كمان، عشان تلحق الصفوف القديمة اللي
//   `wallet_id` فيها NULL (الوسم اتضاف في نسخة لاحقة) — نفس منطق راوت
//   `wallet-balance` بالظبط. `getWalletBalance` بتقارن `wallet_id` بس
//   وبتستخدمها `insertLedger` داخليًا.
//
// ⚠️ النافذة الزمنية **مش** داخلة هنا عن قصد: `shift-close` بيفضّي الدرج
//    للخزنة بـ`UPDATE cash_ledger SET shift_id` من غير ما يكتب صف `out`
//    مقابل، فالمجموع التاريخي أكبر من محتوى الدرج الفعلي. تصحيح ده بيغيّر
//    سلوك الحرّاس للشوب (بيبقوا أصرم) — قرار منفصل لصاحب المشروع، متسجّل
//    في `docs/pos-audit-plan.md`.
function getDrawerBalance(walletType, walletId) {
  const db = getDb();
  const type = walletType || 'cash';

  let id = null;
  if (walletId) {
    const n = parseInt(walletId);
    if (!isNaN(n) && n > 0) id = n;
  }
  if (!id) {
    // مانرميش لو مفيش محفظة — الحارس لازم يشتغل حتى على قاعدة ناقصة
    try { id = ensureWalletId(type, null); } catch (e) { id = null; }
  }

  const legacy = `(wallet_id IS NULL AND (wallet_type = ? OR (wallet_type IS NULL AND ? = 'cash')))`;
  const where = id ? `(wallet_id = ? OR ${legacy})` : legacy;
  const params = id ? [id, type, type] : [type, type];

  // ⏱️ نافذة الشفت — قرار صاحب المشروع (15 أغسطس 2026)
  //
  //   `shift-close` بيفضّي الدرج للخزنة بـ`UPDATE cash_ledger SET shift_id`
  //   **من غير ما يكتب صف `out` مقابل**. يعني الصفوف القديمة بتفضل في
  //   الجدول، فجمع **كل التاريخ** بيدي رصيد أكبر من محتوى الدرج الفعلي
  //   وبيكبر مع كل تقفيلة — والحارس بيوافق على صرف مش موجود.
  //
  //   الفلتر بالتوقيت مش بـ`shift_id` **عن قصد**: البيانات القديمة ممكن
  //   `shift_id` فيها NULL حتى لشفتات مقفولة (الوسم اتضاف في نسخة لاحقة)،
  //   فالاعتماد عليه بيحسب كل تاريخ الكاشير. ده **نفس** اللي راوت
  //   `cash-balance` بيعمله، فالحارس والشاشة بقوا على رقم واحد.
  //
  //   ⚠️ فجوة معروفة: `cash-balance` بيضيّق كمان على `user_id` لما فيه
  //   جلسة (كل كاشير ودرجه). الحارس هنا system-wide لأن `getDrawerBalance`
  //   مابتاخدش الجلسة — تضييقه للمستخدم محتاج تمرير `req` لستة مواضع،
  //   وده تغيير أوسع اتساب لقرار منفصل.
  //
  //   🔴 **آخر تقفيلة بتاعة فرعنا هو.** تقفيلة فرع تاني ماتخصّناش خالص،
  //   وفي الاتجاهين: تقفيلة أحدث من فرع تاني بتقصّر نافذتنا فالحارس يشوف
  //   فلوس أقل ويرفض صرف سليم؛ وتقفيلتنا الأحدث بتتلغي بتقفيلة فرع تاني
  //   أقدم فالحارس يشوف فلوس أكتر ويسمح بصرف مش موجود.
  const lastClosing = db.prepare(
    `SELECT closed_at FROM shift_closings WHERE ${MINE()} ORDER BY closed_at DESC LIMIT 1`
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
    WHERE ${MINE()} AND (${where})${windowSql}
  `).get(...params, ...windowParams);

  return row ? row.bal : 0;
}

// ═══════════════════════════════════════════════════════════════════
// 📝 insertLedger - إدخال حركة في cash_ledger مع كل الحمايات
// ═══════════════════════════════════════════════════════════════════
//
// params: { kind, amount, ref, note, walletType, walletId, userId, username, blockNegative }
//
// blockNegative:
//   true  → يمنع العملية لو الرصيد هيروح بالسالب (default للسحب والتحويلات)
//   false → يسمح بالسالب (للمرتجعات والإلغاءات)
//   undefined → يعتمد على نوع العملية (out = true, in = false)
//
// Returns: { ok: true, id, warning? } أو throws error
//
function insertLedger(params) {
  const db = getDb();
  const {
    kind,
    amount,
    ref,
    note = '',
    walletType = 'cash',
    walletId = null,
    userId = null,
    username = 'unknown',
    blockNegative
  } = params;

  // === Validation ===
  if (!kind || !['in', 'out'].includes(kind)) {
    throw new Error('kind must be "in" or "out"');
  }
  const numAmount = Math.abs(Number(amount) || 0);
  if (numAmount <= 0) {
    throw new Error('amount must be > 0');
  }

  // === Resolve wallet_id (لا يمكن أن يكون NULL) ===
  const resolvedWalletId = ensureWalletId(walletType, walletId);

  // === Resolve wallet_type from wallet_id ===
  let resolvedWalletType = walletType;
  const walletInfo = db.prepare(`SELECT type FROM payment_wallets WHERE id = ? AND ${MINE()}`).get(resolvedWalletId);
  if (walletInfo) {
    resolvedWalletType = walletInfo.type;
  }

  // === Balance check for 'out' operations ===
  let warning = null;
  if (kind === 'out') {
    const shouldBlock = blockNegative !== undefined ? blockNegative : true;
    const currentBalance = getWalletBalance(resolvedWalletId);

    if (numAmount > currentBalance) {
      const shortfall = numAmount - currentBalance;
      if (shouldBlock) {
        throw new Error(
          `رصيد المحفظة غير كافي. الرصيد: ${currentBalance.toFixed(moneyDp())} ج.م، المطلوب: ${numAmount.toFixed(moneyDp())} ج.م، العجز: ${shortfall.toFixed(moneyDp())} ج.م`
        );
      } else {
        // Soft warning — allow but log
        warning = `تحذير: الرصيد سيصبح سالباً بـ ${shortfall.toFixed(moneyDp())} ج.م`;
        try {
          console.warn(`[WALLET-GUARD] ⚠️ Negative balance warning: wallet_id=${resolvedWalletId}, balance=${currentBalance}, amount=${numAmount}, ref=${ref}`);
        } catch (e) { /* ignore log errors */ }
      }
    }
  }

  // === INSERT ===
  const result = db.prepare(`
    INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    kind,
    numAmount,
    ref || '',
    note || '',
    resolvedWalletType,
    resolvedWalletId,
    userId,
    username || 'unknown'
  );

  return {
    ok: true,
    id: result.lastInsertRowid,
    walletId: resolvedWalletId,
    walletType: resolvedWalletType,
    warning
  };
}

// ═══════════════════════════════════════════════════════════════════
// 🔍 runIntegrityCheck - فحص سلامة البيانات
// ═══════════════════════════════════════════════════════════════════
function runIntegrityCheck() {
  const db = getDb();
  const issues = [];

  // 1. Entries بدون wallet_id
  const nullWallet = db.prepare(`SELECT COUNT(*) as cnt FROM cash_ledger WHERE ${MINE()} AND wallet_id IS NULL`).get();
  if (nullWallet.cnt > 0) {
    issues.push({
      type: 'null_wallet_id',
      severity: 'warning',
      count: nullWallet.cnt,
      message: `${nullWallet.cnt} حركة بدون wallet_id`
    });
  }

  // 2. Entries بدون user_id
  const nullUser = db.prepare(`SELECT COUNT(*) as cnt FROM cash_ledger WHERE ${MINE()} AND user_id IS NULL`).get();
  if (nullUser.cnt > 0) {
    issues.push({
      type: 'null_user_id',
      severity: 'info',
      count: nullUser.cnt,
      message: `${nullUser.cnt} حركة بدون user_id`
    });
  }

  // 3. محافظ برصيد سالب
  const negativeBalances = db.prepare(`
    SELECT wallet_id, pw.name as wallet_name, pw.type as wallet_type,
      COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) as balance
    FROM cash_ledger cl
    LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
    WHERE ${MINE('cl')} AND cl.wallet_id IS NOT NULL
    GROUP BY cl.wallet_id
    HAVING balance < -${moneyEps()}
  `).all();

  negativeBalances.forEach(w => {
    issues.push({
      type: 'negative_balance',
      severity: 'critical',
      walletId: w.wallet_id,
      walletName: w.wallet_name || 'Unknown',
      walletType: w.wallet_type,
      balance: w.balance,
      message: `محفظة "${w.wallet_name}" (ID: ${w.wallet_id}) رصيدها سالب: ${w.balance.toFixed(moneyDp())} ج.م`
    });
  });

  // 4. Orphaned wallet_id (يشير لمحفظة غير موجودة)
  const orphaned = db.prepare(`
    SELECT COUNT(*) as cnt FROM cash_ledger cl
    LEFT JOIN payment_wallets pw ON cl.wallet_id = pw.id
    WHERE ${MINE('cl')} AND cl.wallet_id IS NOT NULL AND pw.id IS NULL
  `).get();
  if (orphaned.cnt > 0) {
    issues.push({
      type: 'orphaned_wallet_id',
      severity: 'warning',
      count: orphaned.cnt,
      message: `${orphaned.cnt} حركة تشير لمحفظة غير موجودة`
    });
  }

  // 5. حركات مكررة محتملة (نفس المبلغ والمرجع في أقل من 2 ثانية)
  const duplicates = db.prepare(`
    SELECT COUNT(*) as cnt FROM (
      SELECT a.id FROM cash_ledger a, cash_ledger b
      WHERE ${MINE('a')} AND ${MINE('b')} AND a.id < b.id
        AND a.amount = b.amount AND a.ref = b.ref
        AND a.wallet_id = b.wallet_id AND a.kind = b.kind
        AND ABS(julianday(a.created_at) - julianday(b.created_at)) * 86400 < 2
      LIMIT 100
    )
  `).get();
  if (duplicates.cnt > 0) {
    issues.push({
      type: 'potential_duplicates',
      severity: 'info',
      count: duplicates.cnt,
      message: `${duplicates.cnt} حركة يحتمل أنها مكررة`
    });
  }

  return {
    ok: issues.length === 0,
    issues,
    checkedAt: new Date().toISOString()
  };
}

module.exports = {
  ensureWalletId,
  getWalletBalance,
  getDrawerBalance,
  insertLedger,
  runIntegrityCheck
};

