// db/safe-period-lock.js
// ═══════════════════════════════════════════════════════════════════
// 🔒 قفل الفترة — التقفيل الشهري للخزنة الرئيسية (safe_month_closings)
// ═══════════════════════════════════════════════════════════════════
//
// التقفيل الشهري **لقطة** مش قيود: رصيد الخزنة محسوب من مجموع حركاتها،
// فمفيش فلوس تتنقل آخر الشهر (عكس تقفيل درج الكاش اليومي اللي بينقل مبيعات
// الكاشير للخزنة). اللي بيحمي اللقطة إن الحركات اللي تاريخها جوّه شهر
// متقفّل **ماتتعدّلش وماتتحذفش** — وإلا رصيد الشهر المقفول يتغيّر من ورا
// التقفيلة والافتتاحي بتاع الشهر اللي بعده مايطابقش.
//
// ليه trigger مش فحص في الراوت: التعديل والحذف من صفحة الخزنة أدمن-only
// وسهل قفلهم، لكن فيه 6 مواضع في صفحات تانية بتحذف حركات خزنة حذفًا فعليًا
// (حذف توريدة، عكس توريدات، تعديل/حذف فاتورة توريد، حذف حركة إكسسوار، حذف
// حركة قطعة غيار) — نفس منطق `safe-negative-guard.js`: حارس واحد على الجدول.
//
// الإدخال مش محتاج حماية: كل حركات الخزنة بتتسجل بتاريخ اللحظة (مفيش إدخال
// بتاريخ سابق في الكود)، والراوت بيرفض تقفيل شهر لسه ماخلصش — فالصف الجديد
// دايمًا بعد آخر فترة مقفولة، وtrigger ختم الفرع (UPDATE بعد الإدخال) بيعدّي.
//
// «فتح الشهر» (قرار أسامة 2026-09-07): الأدمن بيفتح الشهر بسبب مسجّل،
// يعدّل عادي، ويقفله تاني. الفتح = `reopened_at` على صف التقفيلة — الحارس
// بيتجاهل التقفيلات المفتوحة تلقائيًا. نافذة الترقيات/المزامنة
// (`sync_control.applying = 1`) بتعطّل الحارس زي باقي الحرّاس.

const APPLYING = '(SELECT applying FROM sync_control WHERE id = 1)';
const LOCK_MESSAGE = 'الفترة مقفولة — الحركة دي في شهر متقفّل في الخزنة الرئيسية. افتح الشهر من صفحة الخزنة ← التقفيلات الأول';

// الصف القديم (OLD) واقع جوّه تقفيلة شهرية **سارية** لنفس فرعه؟
const LOCKED = `EXISTS(
      SELECT 1 FROM safe_month_closings c
      WHERE c.branch_id = OLD.branch_id
        AND (c.reopened_at IS NULL OR c.reopened_at = '')
        AND date(OLD.created_at) <= date(c.period_to)
    )`;

const TRIGGERS = {
  trg_safe_period_lock_upd_v1: `BEFORE UPDATE ON safe_transactions
  WHEN ${APPLYING} = 0 AND ${LOCKED}
  BEGIN
    SELECT RAISE(ABORT, '${LOCK_MESSAGE}');
  END`,
  trg_safe_period_lock_del_v1: `BEFORE DELETE ON safe_transactions
  WHEN ${APPLYING} = 0 AND ${LOCKED}
  BEGIN
    SELECT RAISE(ABORT, '${LOCK_MESSAGE}');
  END`,
};

/** تركيب الحارس — بيتنده في آخر initSchema بعد كل الترقيات. idempotent. */
function installSafePeriodLock(db) {
  const old = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_safe_period_lock_%'"
  ).all().map(r => r.name);
  for (const name of old) {
    if (!TRIGGERS[name]) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
  }
  for (const [name, body] of Object.entries(TRIGGERS)) {
    if (!old.includes(name)) db.exec(`CREATE TRIGGER ${name} ${body}`);
  }
}

/** آخر يوم مقفول لفرع معيّن (أو null لو مفيش تقفيلة سارية) */
function lockedUntil(db, branchId) {
  try {
    const r = db.prepare(`
      SELECT MAX(period_to) AS until FROM safe_month_closings
      WHERE branch_id = ? AND (reopened_at IS NULL OR reopened_at = '')
    `).get(Number(branchId));
    return r && r.until ? r.until : null;
  } catch (_) { return null; }
}

function isPeriodLockError(e) {
  return !!(e && String(e.message || e).includes('الفترة مقفولة'));
}

module.exports = { installSafePeriodLock, lockedUntil, isPeriodLockError, LOCK_MESSAGE, TRIGGERS };

