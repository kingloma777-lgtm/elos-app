'use strict';

/**
 * جداول الملكية — **قوائم فقط**. منطق النطاقات انتقل إلى `id-blocks.js`
 * حين قرّر المالك إزالة قاعدة الباقي `%100` (§3 تمنعها).
 *
 * هذا الملف يبقى مصدرًا واحدًا لتصنيف الجداول: من يريد «جداول الفرع» أو
 * «جداول الإدارة» يجده هنا، ومن يريد «هل هذا المفتاح لي؟» يذهب إلى
 * `id-blocks.idBelongsToBranch(db, id, branchId)` — وهي تسأل الجدول، لا
 * الباقي.
 *
 * وتُعاد تصدير دوال النطاقات من هنا للتوافق: كل مستدعٍ قديم يستورد من
 * `id-ranges` كما كان، لكن الدوال نفسها في مكان واحد.
 */

/** الجداول المملوكة للفرع — مصدر واحد تستخدمه المزامنة وحارس الملكية. */
const BRANCH_OWNED_TABLES = Object.freeze([
  'devices', 'accessories', 'accessory_movements', 'repair_parts',
  'repair_parts_movements', 'warehouses', 'warehouse_items',
  'warehouse_movements', 'damaged_items', 'sales', 'sales_commissions',
  'repair_parts_pos_sales', 'purchase_returns', 'purchases',
  'purchase_invoices', 'purchase_invoice_items', 'payment_wallets',
  'safe_transactions', 'safe_transaction_edits', 'cash_ledger',
  'wallet_transactions', 'wallet_sms_transfers', 'money_transfers',
  'transfer_wallets', 'transfer_wallet_movements', 'repair_tickets',
  'repair_events', 'repair_status_history', 'repair_ticket_parts',
  'repair_payments', 'repair_invoices', 'repair_invoice_items',
  'repair_day_closings', 'repair_shift_closings', 'technician_commissions',
  'employees', 'employee_advances', 'employee_attendance',
  'attendance_sessions', 'employee_bonuses', 'employee_deductions',
  'employee_salaries', 'employee_salary_deductions', 'employee_targets',
  'employee_vacations', 'user_shifts', 'shift_closings', 'safe_month_closings', 'stocktakes',
  'stocktake_items', 'stocktake_adjustments', 'installment_plans', 'reminders',
  'warehouse_transfers', 'warehouse_transfer_receipts',
  'branch_item_requests', 'branch_item_request_replies',
  'clients', 'client_adjustments', 'loyalty_transactions',
  'installment_payments', 'installment_collections',
  'suppliers', 'supplier_transactions',
  'client_payment_allocations',
  'inventory_cost_changes',
  'transfer_shift_closings', 'transfer_shift_closing_lines',
]);

/** جداول مشتركة «إضافة فقط»: الكل يضيف، لا أحد يعدّل، والرصيد مشتق. */
const SHARED_APPEND_TABLES = Object.freeze(['device_blacklist']);

/** جداول الإدارة: HQ يكتب والفروع تأخذ نسخة قراءة فقط. */
const HQ_OWNED_TABLES = Object.freeze([
  'users', 'user_permissions', 'partners', 'partner_transactions',
  'partner_profit_distributions', 'expense_categories',
  'safe_transaction_templates', 'bank_accounts',
]);

const blocks = require('./id-blocks');

module.exports = {
  BRANCH_OWNED_TABLES, SHARED_APPEND_TABLES, HQ_OWNED_TABLES,
  BRANCH_ID_BLOCK: blocks.BLOCK,
  MAX_SAFE_ID: blocks.MAX_BLOCK_INDEX * blocks.BLOCK,
  blockOf: blocks.blockOf,
  legacyOwner: blocks.legacyOwner,
  idBelongsToBranch: blocks.idBelongsToBranch,
  nextOwnedBlockStart: blocks.nextOwnedBlockStart,
  pkOf: blocks.pkOf,
  claimIdBlocks: blocks.claimIdBlocks,
  seedBranchIdRanges: blocks.seedBranchIdRanges,
  ensureIdBlockTable: blocks.ensureIdBlockTable,
  seedIdBlocks: blocks.seedIdBlocks,
};
