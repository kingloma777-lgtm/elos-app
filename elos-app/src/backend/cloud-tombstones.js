'use strict';

/**
 * ☁️ شواهد الحذف للسحابة — **منقول حرفًا** من `D:\elos-full\db\cloud-tombstones.js`.
 *
 * لماذا ننقله الآن: كل حذف حقيقي على جدول يُرفع للسحابة بلا شاهد يبقى
 * محسوبًا على تطبيق الموبايل للأبد (الحذف السحابي upsert فقط، والسحابي
 * لا يعرف بالحذف إلا من `pending_supabase_deletes`). وحذف قطعة صيانة
 * (db.js:40382) وحذف عميل ومورد ومسح بيانات كلها على جداول مرفوعة.
 *
 * الفرق الوحيد عن الأصل: مصدر المعاملة. الأصل `db.transaction(run)()` (better-
 * sqlite3 يفتح SAVEPOINT عند التداخل)؛ عندنا `withTransaction` يفتح
 * `BEGIN IMMEDIATE` ويرفض التداخل — فيُسأل `db.inTransaction` أولًا كما كان
 * الأصل يسأل، ولا تُفتح معاملة إلا إن لم يكن المستدعي داخل واحدة.
 */

// ═══════════════════════════════════════════════════════════════════
// ☁️ شواهد الحذف للسحابة (S1 — PLAN-mobile-v5-big-update.md)
// ═══════════════════════════════════════════════════════════════════
// الرفع للسحابة upsert بس — الحذف النهائي المحلي **مابيوصلش** Supabase إلا
// بشاهد في `pending_supabase_deletes` (M79)، و`processPendingDeletes` في
// supabase-sync.js بيبعته للبروكسي (حذف بـ shop_id + local_id).
// من غير الشاهد: بيعة/حركة درج/توريد/سداد مورد/حضور اتمسح من الديسكتوب بيفضل
// محسوب على الموبايل **للأبد** (S1).
//
// القاعدة: أي `DELETE FROM <جدول بيترفع>` يعدّي من `deleteWithTombstones`.
// الدالة بتجمع المفاتيح **قبل** الحذف بنفس شرط الـWHERE، وبتكتب الشاهد في
// نفس الـtransaction (لو المستدعي مش جوه transaction بتفتح واحدة).
// الحارس: tests/tombstone-coverage.test.js بيفشل لو حذف على جدول بيترفع
// مابيعدّيش من هنا (أو مش متسجّل في قايمة الاستثناءات بسببه).
//
// موديول pure (مفيش ctx ولا شبكة) — بياخد الـdb من المستدعي.
// ═══════════════════════════════════════════════════════════════════

const { withTransaction } = require('./tx');

// الجدول المحلي ← الجدول السحابي. نفس `SYNC_TABLE_MAP` في supabase-sync.js
// + الجداول اللي بتترفع بدالة خاصة. الـlocal_id في السحابة = `id` المحلي
// في كلهم (`local_id: r.id`). الملخصات (daily_stats / sales_summary /
// inventory_snapshot) مش هنا: صفوفها مش متربطة بمفتاح محلي.
// `where`: لو جزء بس من الجدول بيترفع، الشاهد بيتكتب للجزء ده بس.
const CLOUD_TABLES = Object.freeze({
  sales: 'sync_sales',
  devices: 'sync_devices',
  clients: 'sync_clients',
  suppliers: 'sync_suppliers',
  repair_tickets: 'sync_repair_tickets',
  employees: 'sync_employees',
  employee_attendance: 'sync_employee_attendance',
  cash_ledger: 'sync_cash_ledger',
  payment_wallets: 'sync_payment_wallets',
  safe_transactions: 'sync_safe_transactions',
  accessories: 'sync_accessories',
  purchases: 'sync_purchases',
  purchase_invoices: 'sync_purchase_invoices',
  supplier_transactions: 'sync_supplier_transactions',
  warehouses: 'sync_warehouses',
  damaged_items: 'sync_damaged_items',
  sales_commissions: 'sync_sales_commissions',
  employee_targets: 'sync_employee_targets',
  employee_bonuses: 'sync_employee_bonuses',
  loyalty_transactions: 'sync_loyalty_transactions',
  installment_collections: 'sync_installment_collections',
  branches: 'sync_branches',
  money_transfers: 'sync_money_transfers',
  transfer_wallets: 'sync_transfer_wallets',
  user_shifts: 'sync_user_shifts',
  shift_closings: 'sync_shift_closings',
  safe_month_closings: 'sync_safe_month_closings',
  installment_plans: 'sync_installment_plans',
  installment_payments: 'sync_installment_payments',
  repair_day_closings: 'sync_repair_day_closings',
  repair_shift_closings: 'sync_repair_shift_closings',
  // بدوال رفع خاصة (مش في SYNC_TABLE_MAP)
  client_adjustments: 'sync_client_adjustments',
  repair_parts: 'sync_repair_parts',
  repair_parts_pos_sales: 'sync_parts_sales',
  // P1 (F12): توزيعات الكشف + تغيير أسعار المخزون
  client_payment_allocations: 'sync_client_payment_allocations',
  inventory_cost_changes: 'sync_inventory_cost_changes',
  // الجرد للموبايل (syncStocktakes): الجرد اللي اتمسح من الديسكتوب مايفضلش مفتوح على الموبايل
  stocktakes: 'sync_stocktakes',
  // يومية التحويلات (Migration 200) — مفيش حذف دلوقتي، بس أي حذف مستقبلي لازم يكتب شاهد
  transfer_shift_closings: 'sync_transfer_shift_closings',
  transfer_shift_closing_lines: 'sync_transfer_shift_closing_lines',
  // syncAccessorySales بيرفع حركات البيع بس — حركات التوريد مالهاش صف في السحابة
  accessory_movements: { cloud: 'sync_accessory_sales', where: "type = 'sale'" },
});

const IDENT = /^[a-z_][a-z0-9_]*$/;

/** {cloud, where} للجدول المحلي، أو null لو مابيترفعش */
function cloudTargetOf(table) {
  const t = CLOUD_TABLES[table];
  if (!t) return null;
  return typeof t === 'string' ? { cloud: t, where: null } : t;
}

/** شاهد حذف لصف واحد. INSERT OR IGNORE: نفس الصف مرتين = شاهد واحد. */
function queueTombstone(db, cloudTable, localId) {
  if (localId === undefined || localId === null) return;
  try {
    db.prepare(`INSERT OR IGNORE INTO pending_supabase_deletes (table_name, local_id) VALUES (?, ?)`)
      .run(cloudTable, localId);
  } catch (_) { /* قاعدة قبل M79 */ }
}

/**
 * `DELETE FROM <table> WHERE <whereSql>` + شاهد سحابة لكل صف اتمسح.
 *   deleteWithTombstones(db, 'sales', 'id = ?', saleId)
 *   deleteWithTombstones(db, 'cash_ledger', "ref = 'return' AND note LIKE ?", [`%فاتورة#${id}%`])
 * params: قيمة واحدة أو array (positional) أو object (named).
 * بيرجّع عدد الصفوف اللي اتمسحت (زي `.run().changes`).
 */
function deleteWithTombstones(db, table, whereSql, params) {
  if (!IDENT.test(String(table))) throw new Error(`deleteWithTombstones: اسم جدول غير صالح «${table}»`);
  if (!whereSql || !String(whereSql).trim()) throw new Error('deleteWithTombstones: الشرط مطلوب (مفيش حذف للجدول كله)');
  const args = params === undefined ? [] : (Array.isArray(params) ? params : [params]);
  const target = cloudTargetOf(table);

  const run = () => {
    let ids = [];
    if (target) {
      const extra = target.where ? ` AND (${target.where})` : '';
      ids = db.prepare(`SELECT id FROM ${table} WHERE (${whereSql})${extra}`).all(...args).map(r => r.id);
    }
    const changes = db.prepare(`DELETE FROM ${table} WHERE ${whereSql}`).run(...args).changes;
    for (const id of ids) queueTombstone(db, target.cloud, id);
    return changes;
  };
  return db.inTransaction ? run() : withTransaction(db, run);
}

module.exports = { CLOUD_TABLES, cloudTargetOf, queueTombstone, deleteWithTombstones };

