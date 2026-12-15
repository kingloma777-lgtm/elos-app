'use strict';

/**
 * 📍 مكان الصنف في المحل (رف 3، الفاترينة اليمين…) — نص حر اختياري.
 * **منقول حرفًا** من `D:\elos-full\db\item-location.js`.
 *
 * العمود `location TEXT` على جداول المخزون: devices / accessories / repair_parts
 * (و warehouse_items عنده العمود من الأول). لا جدول أماكن: القائمة التي تظهر
 * اقتراحات للشاشة = الأماكن المكتوبة قبل كده (DISTINCT).
 *
 * الأصل (db.js:5019) يمرّر `ownBranchOnly('')` شرطًا للفرع: المكان شيء في
 * المحل الفيزيائي نفسه، ورفوف فرع آخر لا معنى لها هنا — فهذا الملف يأخذ
 * الشرط جاهزًا من المستدعي ولا يخترعه.
 */

const MAX_LEN = 100;

/** الجداول التي تحتاج العمود — Migration 196 */
const LOCATION_TABLES = ['devices', 'accessories', 'repair_parts', 'warehouse_items'];

/** نوع المخزن في المسار ← الجدول (هذه القيم فقط، فلا حقن في اسم الجدول) */
const KIND_TABLE = {
  devices: 'devices',
  accessories: 'accessories',
  repair_parts: 'repair_parts',
};

/** فاضي/مسافات = NULL، وغير ذلك نص مقصوص على MAX_LEN بلا مسافات زائدة */
function normalizeLocation(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.slice(0, MAX_LEN);
}

/** يضيف العمود للجداول الناقصة — idempotent. يعيد أسماء الجداول المعدَّلة. */
function ensureLocationColumns(db) {
  const added = [];
  for (const t of LOCATION_TABLES) {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    if (!exists) continue;
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (!cols.includes('location')) {
      db.prepare(`ALTER TABLE ${t} ADD COLUMN location TEXT`).run();
      added.push(t);
    }
  }
  return added;
}

/**
 * الأماكن المستخدمة قبل كده في مخزن واحد — للاقتراحات وقت الكتابة.
 * @param {string} scopeSql شرط الفرع جاهز على الجدول بلا alias
 * @returns {Array<{location:string, count:number}>} الأكثر استخدامًا أولًا
 */
function listLocations(db, kind, { scopeSql = '1=1', warehouseId = null, limit = 200 } = {}) {
  const tbl = KIND_TABLE[kind];
  if (!tbl) return null;
  const cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map((c) => c.name);
  if (!cols.includes('location')) return [];
  const where = ["TRIM(COALESCE(location, '')) <> ''", `(${scopeSql})`];
  const args = [];
  // المحذوف (is_active = 0) لا يظهر في الاقتراحات
  if (cols.includes('is_active')) where.push('COALESCE(is_active, 1) = 1');
  if (warehouseId !== null && warehouseId !== undefined) { where.push('warehouse_id = ?'); args.push(warehouseId); }
  args.push(Math.min(500, Math.max(1, parseInt(limit, 10) || 200)));
  return db.prepare(`
    SELECT TRIM(location) AS location, COUNT(*) AS count
    FROM ${tbl}
    WHERE ${where.join(' AND ')}
    GROUP BY TRIM(location)
    ORDER BY count DESC, location ASC
    LIMIT ?
  `).all(...args);
}

module.exports = { normalizeLocation, ensureLocationColumns, listLocations, LOCATION_TABLES, KIND_TABLE, MAX_LEN };
