// db/purchase-dedupe.js
// ═══════════════════════════════════════════════════════════════════
// 🧹 تكرار صفوف المشتريات في «التوريد المتعدد» (دخل 4.0.5 — 2026-08-11)
// ═══════════════════════════════════════════════════════════════════
//
// المسار: صفحة المشتريات ← التوريد المتعدد بتضيف الأجهزة بـ`inventory-bulk-add`
// (اللي بقى من 11 أغسطس بيسجّل صف مشتريات «placeholder» لكل جهاز: paid_now = 0،
// purchase_type الافتراضي 'quick'، عشان «تاريخ الجهاز» في الإضافة المتعددة من
// المخزن مايطلعش فاضي) وبعدها بتسجّل التوريد الحقيقي بـ`purchase-add`
// (purchase_type = 'bulk'، بالفلوس والمورد والمحفظة). النتيجة: صفين لكل جهاز،
// والتكلفة في الأعلى والتقارير بتتحسب مرتين.
//
// ⚠️ والأخطر: Migration 133 (ترحيل دفتر المورد) بتشوف الـplaceholder توريد
//    بمورد من غير قيد، فبتكتب له قيد `purchase` «ترحيل تلقائي» في
//    supplier_transactions → **مستحق المورد المشتق بيتضاعف** (صفحة الموردين
//    والحسابات العامة بيقروا المشتق). الخزنة سليمة: ما بتتكتب غير من purchase-add.
//
// الـplaceholder بيتعرف بإنه: زي ما bulk-add بيكتبه بالظبط (source_type = 'vendor'
// و purchase_type الافتراضي 'quick' و paid_now = 0)، لنفس الجهاز اللي ليه صف 'bulk'
// بنفس التكلفة (ونفس المورد لو الـplaceholder عليه مورد) اتسجّل في حدود 10 دقايق،
// ومش مربوط بمرتجع ولا حركة خزنة ولا قيد مورد **يدوي**. صفوف الاستبدال
// (source_type = 'customer' / purchase_type = 'trade_in') والشراء من نقطة البيع
// برّه التعريف خالص (مراجعة Codex #11). قيود المورد اللي كتبتها الترقية (created_by = 'migration')
// بتتشال معاه لأنها هي التضخيم نفسه.
//
// الإصلاح من المصدر: صفحة المشتريات بتبعت `skip_purchase_record` لـbulk-add،
// و`purchase-add` بيشيل أي placeholder حديث لنفس الجهاز قبل ما يسجّل — كده
// حتى الكلاينت القديم (LAN) مايكرّرش. والترقية (قبل Migration 133 في الترتيب)
// بتنظّف اللي حصل قبل كده.

const { deleteWithTombstones } = require('./cloud-tombstones');

// قيود المورد المسموح تتشال مع الـplaceholder = اللي الترقية كتبتها بس
const BACKFILL_ONLY = `
  AND NOT EXISTS (SELECT 1 FROM purchase_returns pr WHERE pr.purchase_id = ph.id)
  AND NOT EXISTS (SELECT 1 FROM safe_transactions st WHERE st.reference_type = 'purchase' AND st.reference_id = ph.id)
  AND NOT EXISTS (SELECT 1 FROM supplier_transactions sx
                  WHERE sx.reference_type = 'purchase' AND sx.reference_id = ph.id
                    AND COALESCE(sx.created_by, '') <> 'migration')`;

/** الصفوف المكررة تاريخيًا (placeholder جنب صف bulk لنفس الجهاز خلال 10 دقايق) */
function findDuplicatePlaceholders(db) {
  return db.prepare(`
    SELECT ph.id, ph.device_id, ph.supplier_id, ph.total_cost, ph.created_at, b.id AS bulk_id
    FROM purchases ph
    JOIN purchases b ON b.device_id = ph.device_id AND b.id <> ph.id AND b.purchase_type = 'bulk'
      AND COALESCE(b.total_cost, 0) = COALESCE(ph.total_cost, 0)
      AND (ph.supplier_id IS NULL OR ph.supplier_id = b.supplier_id)
    WHERE ph.device_id IS NOT NULL
      AND COALESCE(ph.source_type, '') = 'vendor'
      AND COALESCE(ph.purchase_type, 'quick') = 'quick'
      AND COALESCE(ph.paid_now, 0) = 0
      AND ABS(julianday(b.created_at) - julianday(ph.created_at)) <= (10.0 / 1440.0)
      ${BACKFILL_ONLY}
    ORDER BY ph.id
  `).all();
}

function deletePlaceholderRows(db, ids) {
  if (!ids.length) return { purchases: 0, ledger: 0 };
  // ☁️ الـplaceholder وقيده ممكن يكونوا اترفعوا — الحذف بشاهد سحابة (S1)
  let ledger = 0, purchases = 0;
  const tx = db.transaction(() => {
    for (const id of ids) {
      ledger += deleteWithTombstones(db, 'supplier_transactions',
        `reference_type = 'purchase' AND reference_id = ? AND COALESCE(created_by, '') = 'migration'`, id) || 0;
      purchases += deleteWithTombstones(db, 'purchases', 'id = ?', id) || 0;
    }
  });
  tx();
  return { purchases, ledger };
}

/** تنظيف التكرارات القديمة — بيرجّع {purchases, ledger} اللي اتشالوا (للترقية) */
function removeDuplicatePlaceholders(db) {
  const rows = findDuplicatePlaceholders(db);
  return deletePlaceholderRows(db, rows.map(r => r.id));
}

/**
 * قبل ما purchase-add يسجّل صف التوريد الحقيقي لجهاز: شيل الـplaceholder اللي
 * bulk-add عمله له في آخر 10 دقايق (بلا فلوس وبلا مراجع يدوية). بيرجّع عدد اللي اتشال.
 */
function removeFreshPlaceholderForDevice(db, deviceId) {
  const id = Number(deviceId);
  if (!(id > 0)) return 0;
  const ids = db.prepare(`
    SELECT ph.id FROM purchases ph
    WHERE ph.device_id = ?
      AND COALESCE(ph.source_type, '') = 'vendor'
      AND COALESCE(ph.purchase_type, 'quick') = 'quick'
      AND COALESCE(ph.paid_now, 0) = 0
      AND julianday('now', 'localtime') - julianday(ph.created_at) BETWEEN 0 AND (10.0 / 1440.0)
      ${BACKFILL_ONLY}
  `).all(id).map(r => r.id);
  return deletePlaceholderRows(db, ids).purchases;
}

module.exports = { findDuplicatePlaceholders, removeDuplicatePlaceholders, removeFreshPlaceholderForDevice };

