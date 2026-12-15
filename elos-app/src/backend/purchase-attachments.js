'use strict';

/**
 * 📎 صور مرفقة بشراء الأجهزة (بطاقة البائع غالبًا) — `db/purchase-attachments.js` حرفًا.
 *
 * التخزين نفس نمط صور تذاكر الصيانة: مصفوفة data URLs في عمود TEXT، بحدود
 * العدد/الحجم/الأنواع نفسها، والرفض بصوت عالٍ (لا حذف صامت).
 * الجدولان **محليان** (لا يُرفعان للسحابة ولا مع مزامنة الفروع):
 *   • device_purchase_attachments       مجموعة صور (صف واحد لعملية الشراء)
 *   • device_purchase_attachment_links  purchase_id → المجموعة
 * والـtrigger على `purchases` (trg_dpa_purchase_deleted) يشيل الرابط والمجموعة
 * اليتيمة عند حذف أي صف شراء.
 */

const MAX_PHOTOS = 6;
const MAX_ITEM_CHARS = 2_000_000;
const MAX_TOTAL_CHARS = 8_000_000;
const MAX_PURCHASE_IDS = 1000;
const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;

const T_GROUPS = 'device_purchase_attachments';
const T_LINKS = 'device_purchase_attachment_links';

/**
 * `sanitizeAttachments` — null/[] = مفيش صور، غير كده مصفوفة data URLs
 * بحدود العدد والحجم. أي عنصر غلط يرمي برسالة الأصل نفسها.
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
  if (!arr.length || arr.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error('أرقام عمليات الشراء غير صحيحة');
  const uniq = [...new Set(arr)];
  if (uniq.length > MAX_PURCHASE_IDS) throw new Error(`أقصى ${MAX_PURCHASE_IDS} عملية شراء في المرة`);
  return uniq;
}

/** مجموعة صور جديدة مربوطة بصفوف شراء (تُنادى داخل معاملة الإنشاء). */
function attachToNewPurchases(db, purchaseIds, sanitized, userId) {
  const ids = normIds(purchaseIds);
  const g = db.prepare('INSERT INTO device_purchase_attachments(photo_count, created_by, attachments) VALUES (?, ?, ?)')
    .run(sanitized.count, userId == null ? null : Number(userId) || null, sanitized.json);
  const gid = Number(g.lastInsertRowid);
  const link = db.prepare('INSERT OR REPLACE INTO device_purchase_attachment_links(purchase_id, attachment_id) VALUES (?, ?)');
  for (const id of ids) link.run(id, gid);
  return gid;
}

/**
 * استبدال صور عملية شراء من التفاصيل. النطاق = الصفوف المطلوبة + كل الصفوف
 * اللي بتشاركها نفس المجموعة. لازم يُنادى داخل transaction.
 */
function replaceForPurchases(db, purchaseIds, sanitized, userId) {
  const ids = normIds(purchaseIds);
  const ph = ids.map(() => '?').join(',');
  const groups = db.prepare(`SELECT DISTINCT attachment_id FROM device_purchase_attachment_links WHERE purchase_id IN (${ph})`)
    .all(...ids).map((r) => r.attachment_id);
  let scope = ids;
  if (groups.length) {
    const gph = groups.map(() => '?').join(',');
    const siblings = db.prepare(`SELECT purchase_id FROM device_purchase_attachment_links WHERE attachment_id IN (${gph})`)
      .all(...groups).map((r) => r.purchase_id);
    scope = [...new Set([...ids, ...siblings])].sort((a, b) => a - b);
    db.prepare(`DELETE FROM device_purchase_attachment_links WHERE attachment_id IN (${gph})`).run(...groups);
    db.prepare(`DELETE FROM device_purchase_attachments WHERE id IN (${gph})`).run(...groups);
  }
  if (!sanitized) return { attachment_id: null, purchase_ids: scope, count: 0 };
  const attachment_id = attachToNewPurchases(db, scope, sanitized, userId);
  return { attachment_id, purchase_ids: scope, count: sanitized.count };
}

/** الصور نفسها — لراوت التفاصيل فقط. */
function getForPurchase(db, purchaseId) {
  const row = db.prepare(`
    SELECT g.id, g.photo_count, g.created_at, g.updated_at, g.created_by, g.attachments
      FROM device_purchase_attachment_links l JOIN device_purchase_attachments g ON g.id = l.attachment_id
     WHERE l.purchase_id = ?`).get(Number(purchaseId));
  if (!row) return { attachment_id: null, purchase_ids: [Number(purchaseId)], count: 0, attachments: [] };
  let attachments = [];
  try { attachments = JSON.parse(row.attachments) || []; } catch (_e) { attachments = []; }
  const purchase_ids = db.prepare('SELECT purchase_id FROM device_purchase_attachment_links WHERE attachment_id = ? ORDER BY purchase_id')
    .all(row.id).map((r) => r.purchase_id);
  return {
    attachment_id: row.id, purchase_ids, count: attachments.length, attachments,
    created_at: row.created_at, updated_at: row.updated_at, created_by: row.created_by,
  };
}

/** شظية SQL للقوايم: عدد الصور فقط بلا لمس عمود الصور. */
function countSql(purchaseIdExpr) {
  return `COALESCE((SELECT g.photo_count FROM device_purchase_attachment_links l JOIN device_purchase_attachments g ON g.id = l.attachment_id
                     WHERE l.purchase_id = ${purchaseIdExpr}), 0)`;
}

module.exports = {
  sanitizeAttachments, attachToNewPurchases, replaceForPurchases, getForPurchase, countSql,
  MAX_PHOTOS, MAX_ITEM_CHARS, MAX_TOTAL_CHARS, T_GROUPS, T_LINKS,
};
