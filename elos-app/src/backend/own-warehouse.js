'use strict';

/**
 * 📦 مخزن **فرع الجهاز** للكتابة — `ownWarehouseId` عندهم (`db.js:1623`).
 *
 * 🔴 الفرق بين هذه و`branchScope` جوهري: هذه **حارس كتابة**، فلا تتبع نطاق
 *    الرؤية. الإدارة وهي شايفة «كل الفروع» تُدخل جهازًا في مخزن **فرعها**
 *    هي — لا في مخزن الفرع المعروض. غير ذلك يُنتج جهازًا `branch_id = 1`
 *    و`warehouse_id` لمخزن فرع آخر: الصنف يظهر في قائمة فرع ولا يُعدّ في
 *    جرده.
 *
 * والمخزن المطلوب يُقبل فقط إن كان في فرعنا؛ وإلا نرجع للمخزن الرئيسي
 * لنوعه. لا نرفض الطلب: الإدخال صحيح، والمخزن هو الخطأ القابل للتصحيح.
 */

const { currentBranchId } = require('./settings');

/** المخزن الرئيسي لنوع — `null` للقطع إن لم يوجد (كما عندهم). */
function mainWarehouseId(conn, type, branchId) {
  const branch = Number(branchId) || 1;
  try {
    const row = conn.prepare(
      `SELECT id FROM warehouses
        WHERE branch_id = ? AND type = ?
          AND COALESCE(is_storage_only, 0) = 0 AND COALESCE(is_active, 1) = 1
        ORDER BY id ASC LIMIT 1`
    ).get(branch, type);
    if (row) return Number(row.id);
    // لا أرضية 1: المخزن رقم 1 قد يخص فرعًا آخر (حين لم تُزرع مخازن
    // فرعنا) فيُسجَّل الصنف في مخزن غيره ويختفي من قائمة مخزنه الرئيسي.
    // null = المخزن الرئيسي ضمنيًا في كل الشاشات، وهو الصادق هنا.
    return null;
  } catch (_e) {
    return null;
  }
}

/**
 * مخزن صالح للكتابة: المطلوب إن كان في فرع الجهاز، وإلا الرئيسي لنوعه.
 *
 * @param {{prepare:Function}} conn
 * @param {number|string|null} requested
 * @param {'devices'|'accessories'|'repair_parts'} kind
 * @returns {number|null}
 */
function ownWarehouseId(conn, requested, kind) {
  const me = Number(currentBranchId(conn)) || 1;
  const type = kind || 'devices';
  const fallback = () => mainWarehouseId(conn, type, me);

  const id = Number(requested);
  if (!Number.isInteger(id) || id <= 0) return fallback();

  const w = conn.prepare('SELECT id, branch_id FROM warehouses WHERE id = ?').get(id);
  if (!w) return fallback();
  if (Number(w.branch_id) === me) return id;
  return fallback();
}

module.exports = { ownWarehouseId, mainWarehouseId };
