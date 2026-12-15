// db/safe-negative-guard.js
// ═══════════════════════════════════════════════════════════════════
// 🛡️ حارس الرصيد السالب — الخزنة الرئيسية والمحافظ (safe_transactions)
// ═══════════════════════════════════════════════════════════════════
//
// الإعداد `safeNegativePolicy` (شركة — branch_id = 0):
//   block       → أي حركة صرف تخلّي رصيد المحفظة تحت الصفر بتترفض (الافتراضي)
//   allow_warn  → الحركة بتتم، وبيتسجّل حدث في `safe_negative_events`
//                 عشان الرد يرجع للواجهة بتحذير (header `x-elos-safe-warning`).
//
// ليه على مستوى قاعدة البيانات (triggers) مش في الكود؟
//   الخزنة مالهاش دالة صرف مركزية — فيه ~35 موضع `INSERT INTO safe_transactions`
//   في db.js، نصّهم بيفحص الرصيد قبلها بصيغ مختلفة والنص التاني بيسيب
//   الرصيد يسالب بصمت (مرتبات، سلف، حصص شركاء، تقفيل الشفت، مصروف
//   متكرر…). حارس واحد على الجدول نفسه بيغطّي الكل — القديم والجديد —
//   من غير ما نلف على كل موضع. الحرّاس اللي في الكود فضلوا (رسايلهم فيها
//   الأرقام) بس بقوا تابعين لنفس الإعداد عبر `safeNegativeBlocked()` في db.js.
//
// تعريف الرصيد هنا **نسخة حرفية** من `stats.safeWalletBalance` (المصدر
// الواحد للحرّاس): فرع الجهاز بس (`sync_control.branch_id`)، الصفوف الحيّة
// بس، والمحفظة بالـid مع التوافق مع الصفوف القديمة اللي `wallet_id` فيها NULL.
// الصف الجديد بيتستبعد بالـid ويتطرح مبلغه صراحةً — عشان الحساب مايتأثرش
// بترتيب تشغيل trigger ختم الفرع (اللي ممكن يغيّر `branch_id` بتاعه بعدنا).
//
// نافذة الترقيات/المزامنة (`sync_control.applying = 1`) بتعطّل الحارس —
// نفس آلية حرّاس الملكية في Migration 141/162.

const POLICY_KEY = 'safeNegativePolicy';
const HEADER = 'x-elos-safe-warning';
const DEBIT_TYPES = "('withdrawal','purchase','expense','transfer')";

const CUR = '(SELECT branch_id FROM sync_control WHERE id = 1)';
const APPLYING = '(SELECT applying FROM sync_control WHERE id = 1)';
// 🧷 وضع الدفعة: معاملة بتكتب حركات كتير بترتيب تاريخي (تقفيل الشفت) بتحط علامة
//    مؤقتة في settings جوّه المعاملة نفسها، فالتريجرز بتسكت وبيتفحص الناتج النهائي
//    لكل محفظة مرة واحدة قبل الالتزام (settleBatch). العلامة بتتشال مع نهاية المعاملة
//    أو بتتراجع معاها لو فشلت — مستحيل تفضل. (مراجعة Codex الجولة 2 #6)
const BATCH_KEY = '__safe_guard_batch';
const NOT_IN_BATCH = `NOT EXISTS (SELECT 1 FROM settings WHERE key = '${BATCH_KEY}')`;
const POLICY = `COALESCE((SELECT value FROM settings WHERE branch_id = 0 AND key = '${POLICY_KEY}'), 'block')`;
const WT = "COALESCE(NEW.wallet_type, 'cash')";

const SUMCASE = `COALESCE(SUM(CASE
        WHEN st.type IN ('deposit','sale') THEN st.amount
        WHEN st.type IN ${DEBIT_TYPES} THEN -st.amount
        ELSE 0 END), 0)`;

// رصيد المحفظة بتاعة الصف الجديد **بعد** الحركة (من غير الصف نفسه − مبلغه)
// رصيد محفظة (بالـid أو بالنوع للصفوف القديمة) من غير صف معيّن — بيتبني لـNEW أو OLD
// نفس تعريف stats.safeWalletBalances بالحرف: الصف القديم (wallet_id NULL) والتحويل
//    القديم الوارد (target_wallet_id NULL) بيتبعوا المحفظة الافتراضية من نوعهم
//    (مراجعة Codex الجولة 3 #1). الحساب ده مشترك للجهتين (الصرف والدائنة).
function walletBalanceSQL(wid, wt, excludeId) {
  const isDefault = `EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = ${wid} AND w.type = ${wt} AND w.is_default = 1 AND w.branch_id = ${CUR})`;
  return `(CASE WHEN ${wid} IS NOT NULL THEN (
      SELECT ${SUMCASE}
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = ${CUR} AND t.id <> ${excludeId}
                         AND t.type = 'transfer'
                         AND (t.target_wallet_id = ${wid}
                              OR (t.target_wallet_id IS NULL AND t.target_wallet = ${wt} AND ${isDefault}))), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = ${CUR} AND st.id <> ${excludeId}
        AND (st.wallet_id = ${wid}
             OR (st.wallet_id IS NULL AND st.wallet_type = ${wt}
                 AND EXISTS(SELECT 1 FROM payment_wallets w WHERE w.id = ${wid}
                            AND w.type = ${wt} AND w.is_default = 1 AND w.branch_id = ${CUR})))
    ) ELSE (
      SELECT ${SUMCASE}
           + COALESCE((SELECT SUM(t.amount) FROM safe_transactions t
                       WHERE t.deleted_at IS NULL AND t.branch_id = ${CUR} AND t.id <> ${excludeId}
                         AND t.type = 'transfer' AND t.target_wallet = ${wt}), 0)
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND st.branch_id = ${CUR} AND st.id <> ${excludeId}
        AND (st.wallet_type = ${wt} OR (st.wallet_type IS NULL AND ${wt} = 'cash'))
    ) END)`;
}
// ── الجهة الدائنة (مراجعة Codex #6): حذف إيداع/بيعة (soft أو فعلي)، تقليل
//    مبلغه، أو نقله لمحفظة تانية بيقلّل رصيد المحفظة اللي كان بيغذيها —
//    الحارس كان بيراقب الصرف بس. المحفظة المتأثرة = محفظة OLD (أو هدف التحويل).
const CREDIT_TYPES = "('deposit','sale','transfer')";
// الصف القديم (wallet_id NULL) بيتبع المحفظة الافتراضية من نوعه — نفس تعريف الرصيد
//    المعروض. من غير الحلّ ده كان بيتجمّع على كل محافظ النوع (مراجعة Codex الجولة 2 #1)
const DEFAULT_WID = (t) => `(SELECT w.id FROM payment_wallets w WHERE w.type = ${t} AND w.is_default = 1 AND w.branch_id = ${CUR} LIMIT 1)`;
const RESOLVE = (id, t) => `COALESCE(${id}, ${DEFAULT_WID(t)})`;
const OW_ID = `(CASE WHEN OLD.type = 'transfer' THEN ${RESOLVE('OLD.target_wallet_id', "COALESCE(OLD.target_wallet, 'cash')")} ELSE ${RESOLVE('OLD.wallet_id', "COALESCE(OLD.wallet_type, 'cash')")} END)`;
const OW_T = `(CASE WHEN OLD.type = 'transfer' THEN COALESCE(OLD.target_wallet, 'cash') ELSE COALESCE(OLD.wallet_type, 'cash') END)`;
const sameWallet = (id, t) => `((${OW_ID} IS NOT NULL AND ${RESOLVE(id, `COALESCE(${t}, 'cash')`)} = ${OW_ID}) OR (${OW_ID} IS NULL AND ${RESOLVE(id, `COALESCE(${t}, 'cash')`)} IS NULL AND COALESCE(${t}, 'cash') = ${OW_T}))`;
// مساهمة الصف بعد التعديل في نفس المحفظة (صفر لو اتحذف أو اتنقل)
const NEW_CONTRIB = `(CASE WHEN NEW.deleted_at IS NOT NULL THEN 0
    WHEN NEW.type IN ('deposit','sale') AND ${sameWallet('NEW.wallet_id', 'NEW.wallet_type')} THEN NEW.amount
    WHEN NEW.type = 'transfer' AND ${sameWallet('NEW.target_wallet_id', 'NEW.target_wallet')} THEN NEW.amount
    WHEN NEW.type IN ${DEBIT_TYPES} AND ${sameWallet('NEW.wallet_id', 'NEW.wallet_type')} THEN -NEW.amount
    ELSE 0 END)`;
const CREDIT_BALANCE_AFTER_UPD = `(${walletBalanceSQL(OW_ID, OW_T, 'OLD.id')} + ${NEW_CONTRIB})`;
const CREDIT_BALANCE_AFTER_DEL = walletBalanceSQL(OW_ID, OW_T, 'OLD.id');
const CREDIT_WHEN = `WHEN ${APPLYING} = 0
    AND ${NOT_IN_BATCH}
    AND OLD.deleted_at IS NULL
    AND OLD.type IN ${CREDIT_TYPES}
    AND OLD.amount > 0`;
const BALANCE_AFTER = `(${walletBalanceSQL('NEW.wallet_id', WT, 'NEW.id')} - NEW.amount)`;

const GUARD_WHEN = `WHEN ${APPLYING} = 0
    AND ${NOT_IN_BATCH}
    AND NEW.deleted_at IS NULL
    AND NEW.type IN ${DEBIT_TYPES}
    AND NEW.amount > 0`;

const BLOCK_MESSAGE = 'رصيد الخزنة غير كافٍ — الرصيد السالب ممنوع في الإعدادات (المحافظ ← الرصيد السالب في الخزنة والمحافظ)';

// أسماء التريجرز — لو الصيغة اتغيّرت غيّر الرقم عشان القديم يتشال ويتعمل من جديد
const TRIGGERS = {
  trg_safe_negative_block_ins_v3: `AFTER INSERT ON safe_transactions
  ${GUARD_WHEN}
    AND ${POLICY} = 'block'
    AND ${BALANCE_AFTER} < -0.005
  BEGIN
    SELECT RAISE(ABORT, '${BLOCK_MESSAGE}');
  END`,
  trg_safe_negative_block_upd_v3: `AFTER UPDATE OF amount, type, wallet_type, wallet_id ON safe_transactions
  ${GUARD_WHEN}
    AND ${POLICY} = 'block'
    AND ${BALANCE_AFTER} < -0.005
  BEGIN
    SELECT RAISE(ABORT, '${BLOCK_MESSAGE}');
  END`,
  trg_safe_negative_warn_ins_v3: `AFTER INSERT ON safe_transactions
  ${GUARD_WHEN}
    AND ${POLICY} <> 'block'
    AND ${BALANCE_AFTER} < -0.005
  BEGIN
    INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after)
    VALUES (NEW.id, ${WT}, NEW.wallet_id, ROUND(${BALANCE_AFTER}, 2));
  END`,
  trg_safe_negative_block_credit_upd_v3: `AFTER UPDATE OF amount, type, wallet_type, wallet_id, target_wallet, target_wallet_id, deleted_at ON safe_transactions
  ${CREDIT_WHEN}
    AND ${POLICY} = 'block'
    AND ${CREDIT_BALANCE_AFTER_UPD} < -0.005
  BEGIN
    SELECT RAISE(ABORT, '${BLOCK_MESSAGE}');
  END`,
  trg_safe_negative_block_credit_del_v3: `BEFORE DELETE ON safe_transactions
  ${CREDIT_WHEN}
    AND ${POLICY} = 'block'
    AND ${CREDIT_BALANCE_AFTER_DEL} < -0.005
  BEGIN
    SELECT RAISE(ABORT, '${BLOCK_MESSAGE}');
  END`,
  trg_safe_negative_warn_credit_upd_v3: `AFTER UPDATE OF amount, type, wallet_type, wallet_id, target_wallet, target_wallet_id, deleted_at ON safe_transactions
  ${CREDIT_WHEN}
    AND ${POLICY} <> 'block'
    AND ${CREDIT_BALANCE_AFTER_UPD} < -0.005
  BEGIN
    INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after)
    VALUES (OLD.id, ${OW_T}, ${OW_ID}, ROUND(${CREDIT_BALANCE_AFTER_UPD}, 2));
  END`,
  trg_safe_negative_warn_credit_del_v3: `BEFORE DELETE ON safe_transactions
  ${CREDIT_WHEN}
    AND ${POLICY} <> 'block'
    AND ${CREDIT_BALANCE_AFTER_DEL} < -0.005
  BEGIN
    INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after)
    VALUES (OLD.id, ${OW_T}, ${OW_ID}, ROUND(${CREDIT_BALANCE_AFTER_DEL}, 2));
  END`,
  trg_safe_negative_warn_upd_v3: `AFTER UPDATE OF amount, type, wallet_type, wallet_id ON safe_transactions
  ${GUARD_WHEN}
    AND ${POLICY} <> 'block'
    AND ${BALANCE_AFTER} < -0.005
  BEGIN
    INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after)
    VALUES (NEW.id, ${WT}, NEW.wallet_id, ROUND(${BALANCE_AFTER}, 2));
  END`,
};

/**
 * تركيب الحارس — بيتنده في آخر initSchema بعد كل الترقيات.
 * بيشيل أي نسخة قديمة من التريجرز (بالاسم `trg_safe_negative_%`) ويعمل الحالية.
 */
function installSafeNegativeGuard(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS safe_negative_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      safe_tx_id INTEGER,
      wallet_type TEXT,
      wallet_id INTEGER,
      balance_after REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    )
  `);
  const old = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_safe_negative_%'"
  ).all().map(r => r.name);
  for (const name of old) {
    if (!TRIGGERS[name]) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
  }
  for (const [name, body] of Object.entries(TRIGGERS)) {
    if (!old.includes(name)) db.exec(`CREATE TRIGGER ${name} ${body}`);
  }
  // الأحداث القديمة مالهاش لازمة بعد ما التحذير اتعرض — نضافة دورية
  try { db.prepare("DELETE FROM safe_negative_events WHERE created_at < datetime('now', 'localtime', '-30 days')").run(); } catch (_) {}
}

/** آخر رقم حدث — بيتاخد قبل الطلب عشان نعرف الأحداث اللي هو سبّبها */
function lastEventId(db) {
  try { return db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM safe_negative_events').get().m || 0; } catch (_) { return 0; }
}

function eventsAfter(db, afterId) {
  try {
    return db.prepare('SELECT * FROM safe_negative_events WHERE id > ? ORDER BY id').all(afterId);
  } catch (_) { return []; }
}

const WALLET_TYPE_NAMES = { cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };

function fmtMoney(n) {
  return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** نص التحذير — آخر رصيد لكل محفظة اتأثرت في الطلب */
function warningText(db, events) {
  if (!events || !events.length) return '';
  const last = new Map();
  for (const ev of events) last.set(ev.wallet_id ? `id:${ev.wallet_id}` : `type:${ev.wallet_type}`, ev);
  const parts = [];
  for (const ev of last.values()) {
    let label = WALLET_TYPE_NAMES[ev.wallet_type] || ev.wallet_type || 'المحفظة';
    if (ev.wallet_id) {
      try {
        const w = db.prepare('SELECT name FROM payment_wallets WHERE id = ?').get(ev.wallet_id);
        if (w && w.name) label = w.name;
      } catch (_) {}
    }
    parts.push(`«${label}» بقى ${fmtMoney(ev.balance_after)} ج.م`);
  }
  return '⚠️ رصيد الخزنة بالسالب: ' + parts.join(' · ');
}

/**
 * لو الطلب سبّب أحداث رصيد سالب ورجع بنجاح — بنرجّع نسخة من الرد عليها
 * header التحذير (مشفّر بـencodeURIComponent عشان يعدّي في HTTP headers).
 */
function attachWarning(db, response, evBefore) {
  if (!(response instanceof Response)) return response;
  if (response.status < 200 || response.status >= 300) return response;
  const events = eventsAfter(db, evBefore);
  if (!events.length) return response;
  const text = warningText(db, events);
  if (!text) return response;
  const headers = new Headers(response.headers);
  headers.set(HEADER, encodeURIComponent(text));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function beginBatch(db) {
  db.prepare(`INSERT OR IGNORE INTO settings(branch_id, key, value) VALUES (0, ?, '1')`).run(BATCH_KEY);
}
function endBatch(db) {
  try { db.prepare('DELETE FROM settings WHERE key = ?').run(BATCH_KEY); } catch (_) {}
}
/** فحص الناتج النهائي لكل محفظة اتلمست في الدفعة — بيرمي رسالة الحارس نفسها في وضع المنع، وبيسجّل حدث في وضع التحذير */
function settleBatch(db, referenceType, referenceId, balanceOf) {
  const wallets = db.prepare(`SELECT DISTINCT wallet_id, COALESCE(wallet_type, 'cash') AS wallet_type FROM safe_transactions
    WHERE reference_type = ? AND reference_id = ? AND deleted_at IS NULL`).all(referenceType, referenceId);
  const policy = ((db.prepare('SELECT value FROM settings WHERE branch_id = 0 AND key = ?').get(POLICY_KEY) || {}).value) || 'block';
  for (const w of wallets) {
    const bal = Number(balanceOf({ wallet_id: w.wallet_id, wallet_type: w.wallet_type })) || 0;
    if (bal >= -0.005) continue;
    if (policy === 'block') { const e = new Error(BLOCK_MESSAGE); e.code = 'SQLITE_CONSTRAINT_TRIGGER'; throw e; }
    db.prepare('INSERT INTO safe_negative_events(safe_tx_id, wallet_type, wallet_id, balance_after) VALUES (NULL, ?, ?, ROUND(?, 2))').run(w.wallet_type, w.wallet_id, bal);
  }
}
module.exports = {
  POLICY_KEY, HEADER, TRIGGERS, BATCH_KEY, beginBatch, endBatch, settleBatch, walletBalanceSQL,
  installSafeNegativeGuard, lastEventId, eventsAfter, warningText, attachWarning,
};

