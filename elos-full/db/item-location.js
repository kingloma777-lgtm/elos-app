'use strict';

// 📍 مكان الصنف في المحل (رف 3، الفاترينة اليمين...) — نص حر اختياري.
//    عمود `location TEXT` على جداول المخزون: devices / accessories / repair_parts
//    (و warehouse_items عنده العمود من الأول). مفيش جدول أماكن: القايمة اللي
//    بتطلع اقتراحات للشاشة = الأماكن المكتوبة قبل كده (DISTINCT).
//
//    ☁️ بيطلع السحابة (قرار أسامة 2026-11-29): supabase-sync بيبعت location في
//       sync_devices / sync_accessories / sync_repair_parts (docs/cloud-migrations/
//       2026-11-29-item-location.sql + إعادة رفع Migration 197). مزامنة الفروع
//       (sync-engine) بتنقله مع الصف عادي (SELECT * والمطبّق بياخد الأعمدة المشتركة بس).

const MAX_LEN = 100;

// الجداول اللي محتاجة العمود — Migration 196
const LOCATION_TABLES = ['devices', 'accessories', 'repair_parts', 'warehouse_items'];

// نوع المخزن في الراوت ← الجدول (القيم دي بس، فمفيش حقن في اسم الجدول)
const KIND_TABLE = {
  devices: 'devices',
  accessories: 'accessories',
  repair_parts: 'repair_parts',
};

/** فاضي/مسافات = NULL، غير كده نص متقصّ على MAX_LEN ومن غير مسافات زيادة */
function normalizeLocation(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.slice(0, MAX_LEN);
}

/** بيضيف العمود للجداول اللي ناقصاه — idempotent. بيرجّع أسماء الجداول اللي اتعدّلت */
function ensureLocationColumns(db) {
  const added = [];
  for (const t of LOCATION_TABLES) {
    const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
    if (!exists) continue;
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    if (!cols.includes('location')) {
      db.prepare(`ALTER TABLE ${t} ADD COLUMN location TEXT`).run();
      added.push(t);
    }
  }
  return added;
}

/**
 * الأماكن المستخدمة قبل كده في مخزن واحد — للاقتراحات وقت الكتابة.
 * @param {string} scopeSql شرط الفرع جاهز (branchScope) على الجدول من غير alias
 * @returns {Array<{location:string, count:number}>} الأكتر استخداماً الأول
 */
function listLocations(db, kind, { scopeSql = '1=1', warehouseId = null, limit = 200 } = {}) {
  const tbl = KIND_TABLE[kind];
  if (!tbl) return null;
  const cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map(c => c.name);
  if (!cols.includes('location')) return [];
  const where = [`TRIM(COALESCE(location, '')) <> ''`, `(${scopeSql})`];
  const args = [];
  // المحذوف (is_active = 0) مايطلعش في الاقتراحات
  if (cols.includes('is_active')) where.push('COALESCE(is_active, 1) = 1');
  if (warehouseId != null) { where.push('warehouse_id = ?'); args.push(warehouseId); }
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

