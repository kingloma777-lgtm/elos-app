// ═══════════════════════════════════════════════════════════════════════════
// db/purchase-attachments.js — صور مرفقة بشراء الأجهزة (بطاقة البائع غالبًا)
// ───────────────────────────────────────────────────────────────────────────
// طلب أسامة: الأجهزة اللي بتتشرى من غير كرتونة بناخد معاها صورة بطاقة البائع.
//
// التخزين **نفس نمط صور تذاكر الصيانة** (repair_tickets.attachments — M156):
// مصفوفة data URLs مضغوطة في الرندرر (≤1000px JPEG 0.7) متخزنة JSON في عمود
// TEXT، بنفس حدود العدد/الحجم/الأنواع ونفس الرفض بصوت عالي.
//
// الفرق الوحيد: الصور **مش** عمود على purchases ولا devices، لكن في جدولين
// **محليين** (زي purchase_orders — M199):
//   • device_purchase_attachments       مجموعة صور (صف واحد لعملية الشراء)
//   • device_purchase_attachment_links  purchase_id → المجموعة
// ليه مش عمود على purchases/devices:
//   1) مزامنة الفروع بتبعت الصف كامل (SELECT * في db/sync-engine.js) لجدول
//      branch_changes على السحابة — صورة بطاقة كانت هتطلع السحابة، وتتبعت
//      تاني مع كل تعديل على الصف (والجهاز بيتعدّل كتير: حالة/مخزن/سعر).
//   2) الدفعة بتتبعت في طلب واحد سقفه 8MB على الـhub — صف فيه صور ممكن يعدّي
//      السقف ويقفّل رفع الفرع كله.
//   3) الشراء المتعدد = صف purchases لكل جهاز؛ عمود عليه كان هيكرر نفس الصورة
//      N مرة. المجموعة الواحدة بتتربط بكل صفوف العملية.
//   4) القوايم (inventory/purchases/التقرير اليومي) مستحيل ترجّع محتوى الصور
//      بالغلط — العمود مش في جداولها أصلاً.
// الجدولين مش في BRANCH_OWNED_TABLES (مالهمش حارس ملكية ولا صندوق صادر) ومش في
// supabase-sync.js. المفتاح purchase_id فريد على مستوى المحل (نطاقات الفروع)،
// فصف شراء جاي من فرع تاني عمره ما هيلاقي رابط هنا.
//
// الحذف: trigger على purchases — أي مسار بيمسح صف شراء (حذف التوريد، تعديل
// الفاتورة، عكس الجملة، تنضيف الـplaceholder) بيشيل الرابط، والمجموعة اللي
// مابقاش ليها روابط بتتمسح (صورة بطاقة مالهاش لازمة تفضل).
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

// نفس حدود sanitizeTicketAttachments في db.js بالظبط
const MAX_PHOTOS = 6;
const MAX_ITEM_CHARS = 2_000_000;   // ~1.5MB بعد الضغط
const MAX_TOTAL_CHARS = 8_000_000;  // ~6MB
const MAX_PURCHASE_IDS = 1000;      // نفس سقف inventory-bulk-add
const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;

const T_GROUPS = 'device_purchase_attachments';
const T_LINKS = 'device_purchase_attachment_links';

// ───────────────────────────── Migration 203 ─────────────────────────────
// CREATE IF NOT EXISTS بس — 0 صف بيتغيّر. الـtrigger بيتعمل كل تشغيل (IF NOT
// EXISTS) عشان لو ترقية لاحقة أعادت بناء purchases يرجع لوحده.
function ensurePurchaseAttachmentTables(db) {
  const before = new Set(db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name IN ('device_purchase_attachments','device_purchase_attachment_links')`
  ).all().map(r => r.name));
  // photo_count قبل attachments عن قصد: قراءة العدد في القوايم مابتلمسش صفحات الصور
  db.exec(`CREATE TABLE IF NOT EXISTS device_purchase_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    photo_count INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    attachments TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS device_purchase_attachment_links (
    purchase_id INTEGER PRIMARY KEY,
    attachment_id INTEGER NOT NULL REFERENCES device_purchase_attachments(id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_dpa_links_attachment ON device_purchase_attachment_links(attachment_id)`);
  let trigger = false;
  if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='purchases'`).get()) {
    trigger = !db.prepare(`SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_dpa_purchase_deleted'`).get();
    // المجموعة بتتمسح بس لو الصف المحذوف كان آخر رابط ليها
    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_dpa_purchase_deleted
      AFTER DELETE ON purchases
      WHEN EXISTS (SELECT 1 FROM device_purchase_attachment_links WHERE purchase_id = OLD.id)
      BEGIN
        DELETE FROM device_purchase_attachments
         WHERE id = (SELECT attachment_id FROM device_purchase_attachment_links WHERE purchase_id = OLD.id)
           AND NOT EXISTS (SELECT 1 FROM device_purchase_attachment_links l2
                            WHERE l2.attachment_id = device_purchase_attachments.id AND l2.purchase_id <> OLD.id);
        DELETE FROM device_purchase_attachment_links WHERE purchase_id = OLD.id;
      END`);
  }
  return { tables: [T_GROUPS, T_LINKS].filter(t => !before.has(t)), trigger };
}

// ───────────────────────────── الحارس ─────────────────────────────
/**
 * نفس sanitizeTicketAttachments: null/[] = مفيش صور، غير كده مصفوفة data URLs
 * صور بس بالحدود. أي عنصر غلط = رفض بصوت عالي (مش بيتشال بصمت).
 * @returns {null | {json:string, count:number}}
 */
function sanitizeAttachments(raw) {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new Error('صيغة الصور غير صحيحة');
  if (raw.length === 0) return null;
  if (raw.length > MAX_PHOTOS) throw new Error(`الحد الأقصى ${MAX_PHOTOS} صور لعملية الشراء`);
  let total = 0;
  for (const item of raw) {
    if (typeof item !== 'string' || !DATA_URL_RE.test(item)) {
      throw new Error('فيه ملف مش صورة صالحة (JPEG/PNG/WebP)');
    }
    if (item.length > MAX_ITEM_CHARS) throw new Error('فيه صورة أكبر من الحد المسموح (~1.5MB بعد الضغط)');
    total += item.length;
  }
  if (total > MAX_TOTAL_CHARS) throw new Error('إجمالي حجم الصور أكبر من الحد المسموح (~6MB)');
  return { json: JSON.stringify(raw), count: raw.length };
}

function normIds(ids) {
  const arr = (Array.isArray(ids) ? ids : [ids]).map(Number);
  if (!arr.length || arr.some(n => !Number.isInteger(n) || n <= 0)) throw new Error('أرقام عمليات الشراء غير صحيحة');
  const uniq = [...new Set(arr)];
  if (uniq.length > MAX_PURCHASE_IDS) throw new Error(`أقصى ${MAX_PURCHASE_IDS} عملية شراء في المرة`);
  return uniq;
}

// ───────────────────────────── الكتابة ─────────────────────────────
/**
 * مجموعة صور جديدة مربوطة بصفوف شراء (لسه متعملة — مفيش روابط قديمة).
 * بتتنادى جوه نفس transaction/savepoint بتاع الإنشاء.
 * @param sanitized ناتج sanitizeAttachments (مش null)
 * @returns {number} attachment_id
 */
function attachToNewPurchases(db, purchaseIds, sanitized, userId) {
  const ids = normIds(purchaseIds);
  const g = db.prepare(`INSERT INTO device_purchase_attachments(photo_count, created_by, attachments) VALUES (?, ?, ?)`)
    .run(sanitized.count, userId == null ? null : Number(userId) || null, sanitized.json);
  const link = db.prepare(`INSERT OR REPLACE INTO device_purchase_attachment_links(purchase_id, attachment_id) VALUES (?, ?)`);
  for (const id of ids) link.run(id, g.lastInsertRowid);
  return Number(g.lastInsertRowid);
}

/**
 * تحديث (استبدال) صور عملية شراء من التفاصيل — زي repairs/attachments: الرندرر
 * بيبعت الحالة النهائية كاملة.
 *
 * النطاق = الصفوف المطلوبة + كل الصفوف اللي بتشاركها نفس المجموعة (صورة البطاقة
 * بتاعة العملية كلها، مش جهاز واحد). بعد النداء: كلهم على مجموعة واحدة فيها
 * الصور الجديدة، أو مفيش مجموعة لو المصفوفة فاضية.
 * لازم يتنادى جوه transaction.
 * @returns {{attachment_id:number|null, purchase_ids:number[], count:number}}
 */
function replaceForPurchases(db, purchaseIds, sanitized, userId) {
  const ids = normIds(purchaseIds);
  const ph = ids.map(() => '?').join(',');
  const groups = db.prepare(`SELECT DISTINCT attachment_id FROM device_purchase_attachment_links WHERE purchase_id IN (${ph})`)
    .all(...ids).map(r => r.attachment_id);
  let scope = ids;
  if (groups.length) {
    const gph = groups.map(() => '?').join(',');
    const siblings = db.prepare(`SELECT purchase_id FROM device_purchase_attachment_links WHERE attachment_id IN (${gph})`)
      .all(...groups).map(r => r.purchase_id);
    scope = [...new Set([...ids, ...siblings])].sort((a, b) => a - b);
    db.prepare(`DELETE FROM device_purchase_attachment_links WHERE attachment_id IN (${gph})`).run(...groups);
    db.prepare(`DELETE FROM device_purchase_attachments WHERE id IN (${gph})`).run(...groups);
  }
  if (!sanitized) return { attachment_id: null, purchase_ids: scope, count: 0 };
  const attachment_id = attachToNewPurchases(db, scope, sanitized, userId);
  return { attachment_id, purchase_ids: scope, count: sanitized.count };
}

// ───────────────────────────── القراءة ─────────────────────────────
/** الصور نفسها — لراوت التفاصيل بس */
function getForPurchase(db, purchaseId) {
  const row = db.prepare(`
    SELECT g.id, g.photo_count, g.created_at, g.updated_at, g.created_by, g.attachments
      FROM device_purchase_attachment_links l JOIN device_purchase_attachments g ON g.id = l.attachment_id
     WHERE l.purchase_id = ?`).get(Number(purchaseId));
  if (!row) return { attachment_id: null, purchase_ids: [Number(purchaseId)], count: 0, attachments: [] };
  let attachments = [];
  try { attachments = JSON.parse(row.attachments) || []; } catch (_) { attachments = []; }
  const purchase_ids = db.prepare(`SELECT purchase_id FROM device_purchase_attachment_links WHERE attachment_id = ? ORDER BY purchase_id`)
    .all(row.id).map(r => r.purchase_id);
  return {
    attachment_id: row.id, purchase_ids, count: attachments.length, attachments,
    created_at: row.created_at, updated_at: row.updated_at, created_by: row.created_by,
  };
}

/** شظية SQL للقوايم: عدد الصور بس (من غير ما تلمس عمود الصور) */
function countSql(purchaseIdExpr) {
  return `COALESCE((SELECT g.photo_count FROM device_purchase_attachment_links l JOIN device_purchase_attachments g ON g.id = l.attachment_id
                     WHERE l.purchase_id = ${purchaseIdExpr}), 0)`;
}

module.exports = {
  ensurePurchaseAttachmentTables, sanitizeAttachments,
  attachToNewPurchases, replaceForPurchases, getForPurchase, countSql,
  MAX_PHOTOS, MAX_ITEM_CHARS, MAX_TOTAL_CHARS, T_GROUPS, T_LINKS,
};

