'use strict';

/**
 * 🧹 تكرار صفوف المشتريات في «التوريد المتعدد» — `db/purchase-dedupe.js` حرفًا.
 *
 * «التوريد المتعدد» يضيف الأجهزة بـ`inventory-bulk-add` (يسجّل صف مشتريات
 * «placeholder»: paid_now = 0، purchase_type = 'quick') ثم يسجّل التوريد
 * الحقيقي بـ`purchase-add` (purchase_type = 'bulk'). قبل هذا التنظيف كان
 * لكل جهاز صفّان: التكلفة والتقارير تتضاعف، وMigration 133 تكتب قيد مورد
 * للـplaceholder فيتضاعف مستحق المورد المشتق.
 *
 * الـplaceholder يُعرف بإنه: source_type='vendor' وpurchase_type='quick'
 * وpaid_now=0، لنفس الجهاز اللي له صف 'bulk' بنفس التكلفة (ونفس المورد لو
 * عليه مورد) خلال 10 دقائق، وبلا مرتجع ولا حركة خزنة ولا قيد مورد يدوي.
 */

const { withTransaction } = require('./tx');
const { deleteWithTombstones } = require('./cloud-tombstones');

const BACKFILL_ONLY = `
  AND NOT EXISTS (SELECT 1 FROM purchase_returns pr WHERE pr.purchase_id = ph.id)
  AND NOT EXISTS (SELECT 1 FROM safe_transactions st WHERE st.reference_type = 'purchase' AND st.reference_id = ph.id)
  AND NOT EXISTS (SELECT 1 FROM supplier_transactions sx
                  WHERE sx.reference_type = 'purchase' AND sx.reference_id = ph.id
                    AND COALESCE(sx.created_by, '') <> 'migration')`;

/** الصفوف المكررة تاريخيًا (placeholder جنب صف bulk لنفس الجهاز خلال 10 دقائق). */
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
  let ledger = 0;
  let purchases = 0;
  withTransaction(db, () => {
    for (const id of ids) {
      ledger += deleteWithTombstones(db, 'supplier_transactions',
        "reference_type = 'purchase' AND reference_id = ? AND COALESCE(created_by, '') = 'migration'", id) || 0;
      purchases += deleteWithTombstones(db, 'purchases', 'id = ?', id) || 0;
    }
  });
  return { purchases, ledger };
}

/** تنظيف التكرارات القديمة — {purchases, ledger}. */
function removeDuplicatePlaceholders(db) {
  const rows = findDuplicatePlaceholders(db);
  return deletePlaceholderRows(db, rows.map((r) => r.id));
}

/**
 * قبل ما purchase-add يسجّل صف التوريد الحقيقي لجهاز: شيل الـplaceholder
 * اللي bulk-add عمله له في آخر 10 دقائق. بيرجّع عدد اللي اتشال.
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
  `).all(id).map((r) => r.id);
  return deletePlaceholderRows(db, ids).purchases;
}

module.exports = { findDuplicatePlaceholders, removeDuplicatePlaceholders, removeFreshPlaceholderForDevice };
