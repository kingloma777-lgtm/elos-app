// db/client-statement.js — بيانات كشف حساب العميل (راوت client-statement)
//
// اتنقل **بالحرف** من db.js (راوت client-statement) من غير أي تغيير في المنطق،
// عشان خدمة واتساب في الـmain process تبني كشف الحساب لحظة الإرسال الفعلي
// (تذكير المديونية) من نفس المصدر اللي الشاشة بتقرا منه. الراوت بقى غلاف عليها.
// المساواة متثبّتة بلقطة من الكود القديم: tests/client-statement-data.test.js
// (tests/fixtures/client-statement-golden.json) — أي فرق = توقف، مش تعديل لقطة.
//
//   clientStatementData(db, clientId, { from, to }, helpers?)
//     → { client, sales, accessory_sales, repair_parts_sales, repair_tickets,
//         deferred_transfers, payments, payouts, purchases, adjustments }
//     → أو { error, status } (400 من غير رقم، 404 عميل مش موجود)
//   helpers = { clientBalanceSQL, dateRangeSargable } — الافتراضي من db.js نفسه.
'use strict';

function clientStatementData(db, clientIdRaw, range, helpers) {
  const h = helpers || require('../db');
  const clientBalanceSQL = h.clientBalanceSQL;
  const dateRangeSargable = h.dateRangeSargable;
  const clientId = clientIdRaw == null || clientIdRaw === '' ? null : clientIdRaw;
  const dateFrom = (range && range.from) || null;
  const dateTo = (range && range.to) || null;

  if (!clientId) return { error: 'معرف العميل مطلوب', status: 400 };
  
  const client = db.prepare(`SELECT * FROM clients WHERE id=?`).get(Number(clientId));
  if (!client) return { error: 'العميل غير موجود', status: 404 };
  
  // جلب المبيعات (بما فيها المرتجعة)
  let salesSql = `
    SELECT
      s.id,
      s.sell_price,
      s.paid_now,
      s.discount,
      COALESCE(s.extra_fees, 0) AS extra_fees,
      s.created_at,
      s.status,
      s.refund_amount,
      COALESCE(s.return_fee, 0) AS return_fee,
      s.returned_at,
      s.return_reason,
      s.payment_method,
      s.invoice_number,
      d.type,
      d.model,
      d.storage,
      d.color,
      d.imei1,
      d.imei2,
      d.has_box
    FROM sales s
    LEFT JOIN devices d ON d.id = s.device_id
    WHERE s.client_id = ?
    AND s.status IN ('completed', 'returned')
  `;
  
  const salesArgs = [Number(clientId)];
  
  if (dateFrom) {
    salesSql += ` AND ${dateRangeSargable('s.created_at', '?', null)}`;
    salesArgs.push(dateFrom);
  }
  
  if (dateTo) {
    salesSql += ` AND ${dateRangeSargable('s.created_at', null, '?')}`;
    salesArgs.push(dateTo);
  }
  
  salesSql += ` ORDER BY s.created_at DESC`;
  
  const sales = db.prepare(salesSql).all(...salesArgs);
  
  // جلب الدفعات من safe_transactions (الجديدة) + cash_ledger (القديمة)
  let paymentsSafeQuery = `
    SELECT
      amount,
      created_at,
      description as note
    FROM safe_transactions
    WHERE reference_type = 'client_payment'
    AND reference_id = ?
    AND deleted_at IS NULL
  `;

  const paymentsSafeArgs = [Number(clientId)];

  if (dateFrom) {
    paymentsSafeQuery += ` AND ${dateRangeSargable('created_at', '?', null)}`;
    paymentsSafeArgs.push(dateFrom);
  }

  if (dateTo) {
    paymentsSafeQuery += ` AND ${dateRangeSargable('created_at', null, '?')}`;
    paymentsSafeArgs.push(dateTo);
  }

  const paymentsSafe = db.prepare(paymentsSafeQuery).all(...paymentsSafeArgs);

  // الدفعات القديمة من cash_ledger
  let paymentsCashQuery = `
    SELECT
      amount,
      created_at,
      note
    FROM cash_ledger
    WHERE kind = 'in'
    AND ref = ?
  `;

  const paymentsCashArgs = [`client_payment_${clientId}`];

  if (dateFrom) {
    paymentsCashQuery += ` AND ${dateRangeSargable('created_at', '?', null)}`;
    paymentsCashArgs.push(dateFrom);
  }

  if (dateTo) {
    paymentsCashQuery += ` AND ${dateRangeSargable('created_at', null, '?')}`;
    paymentsCashArgs.push(dateTo);
  }

  const paymentsCash = db.prepare(paymentsCashQuery).all(...paymentsCashArgs);

  // دمج الدفعات من المصدرين
  const payments = [...paymentsSafe, ...paymentsCash].sort((a, b) =>
    new Date(b.created_at) - new Date(a.created_at)
  );

  // جلب المدفوعات للعميل (payouts)
  let payoutsQuery = `
    SELECT amount, created_at, description as note
    FROM safe_transactions
    WHERE reference_type = 'client_payout' AND reference_id = ? AND deleted_at IS NULL
  `;
  const payoutsArgs = [Number(clientId)];
  if (dateFrom) { payoutsQuery += ` AND ${dateRangeSargable('created_at', '?', null)}`; payoutsArgs.push(dateFrom); }
  if (dateTo) { payoutsQuery += ` AND ${dateRangeSargable('created_at', null, '?')}`; payoutsArgs.push(dateTo); }
  const payouts = db.prepare(payoutsQuery).all(...payoutsArgs);

  // جلب المشتريات (الأجهزة اللي اشتريناها من العميل)
  let purchasesQuery = `
    SELECT
      p.id,
      p.total_cost,
      p.paid_now,
      p.created_at,
      p.device_type as type,
      p.device_model as model,
      p.device_storage as storage,
      p.device_color as color,
      p.notes
    FROM purchases p
    WHERE p.client_id = ?
    AND p.source_type = 'customer'
  `;

  const purchasesArgs = [Number(clientId)];

  if (dateFrom) {
    purchasesQuery += ` AND ${dateRangeSargable('p.created_at', '?', null)}`;
    purchasesArgs.push(dateFrom);
  }

  if (dateTo) {
    purchasesQuery += ` AND ${dateRangeSargable('p.created_at', null, '?')}`;
    purchasesArgs.push(dateTo);
  }

  purchasesQuery += ` ORDER BY p.created_at DESC`;


  // ✅ FIX: جلب مبيعات الإكسسوارات للعميل
  let accessorySalesQuery = `
    SELECT
      am.id,
      am.total_price,
      am.paid_amount,
      am.discount,
      am.created_at,
      a.name as accessory_name,
      ABS(am.quantity) as quantity,
      am.unit_price,
      am.payment_method,
      am.notes,
      am.invoice_number,
      -- ↩️ حالة المرتجع: من غيرها الكشف كان بيسيب آجل الإكسسوار المرتجع على العميل
      --    ورصيد القائمة (clientBalanceSQL) بيشيله → رقمين لنفس العميل
      COALESCE(am.status, 'completed') as status,
      COALESCE(am.refund_amount, 0) as refund_amount,
      COALESCE(am.return_fee, 0) as return_fee,
      COALESCE(am.returned_quantity, 0) as returned_quantity,
      am.returned_at,
      am.return_reason
    FROM accessory_movements am
    LEFT JOIN accessories a ON a.id = am.accessory_id
    WHERE am.client_id = ?
    AND am.type = 'sale'
  `;

  const accessorySalesArgs = [Number(clientId)];

  if (dateFrom) {
    accessorySalesQuery += ` AND ${dateRangeSargable('am.created_at', '?', null)}`;
    accessorySalesArgs.push(dateFrom);
  }

  if (dateTo) {
    accessorySalesQuery += ` AND ${dateRangeSargable('am.created_at', null, '?')}`;
    accessorySalesArgs.push(dateTo);
  }

  accessorySalesQuery += ` ORDER BY am.created_at DESC`;

  const accessorySales = db.prepare(accessorySalesQuery).all(...accessorySalesArgs);
  console.log('[CLIENT-STATEMENT] Accessory sales found:', accessorySales.length);

  // ✅ FIX: جلب مبيعات قطع الغيار للعميل (بما فيها المرتجعة)
  let repairPartSalesQuery = `
    SELECT
      rps.id,
      rps.total_price,
      rps.paid_amount,
      rps.discount,
      rps.created_at,
      rp.name as part_name,
      rps.quantity,
      rps.unit_price,
      rps.payment_method,
      rps.notes,
      rps.invoice_number,
      COALESCE(rps.status, 'completed') as status,
      COALESCE(rps.refund_amount, 0) as refund_amount,
      COALESCE(rps.return_fee, 0) as return_fee,
      COALESCE(rps.returned_quantity, 0) as returned_quantity,
      rps.returned_at,
      rps.return_reason
    FROM repair_parts_pos_sales rps
    LEFT JOIN repair_parts rp ON rp.id = rps.part_id
    WHERE rps.client_id = ?
  `;

  const repairPartSalesArgs = [Number(clientId)];

  if (dateFrom) {
    repairPartSalesQuery += ` AND ${dateRangeSargable('rps.created_at', '?', null)}`;
    repairPartSalesArgs.push(dateFrom);
  }

  if (dateTo) {
    repairPartSalesQuery += ` AND ${dateRangeSargable('rps.created_at', null, '?')}`;
    repairPartSalesArgs.push(dateTo);
  }

  repairPartSalesQuery += ` ORDER BY rps.created_at DESC`;

  const repairPartSales = db.prepare(repairPartSalesQuery).all(...repairPartSalesArgs);
  console.log('[CLIENT-STATEMENT] Repair parts sales found:', repairPartSales.length);

  // ✅ جلب تذاكر الصيانة للعميل (الخدمة + المدفوعات)
  let repairTicketsQuery = `
    SELECT
      rt.id,
      rt.ticket_no,
      rt.customer_name,
      rt.device_category,
      rt.device_brand,
      rt.device_model,
      rt.issue_description,
      rt.status,
      rt.total_cost,
      rt.package_price,
      rt.discount_type,
      rt.discount_value,
      rt.created_at,
      rt.delivered_at,
      COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END) FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0) as total_paid
    FROM repair_tickets rt
    WHERE rt.client_id = ?
    AND rt.status NOT IN ('cancelled','refunded') AND COALESCE(rt.cancel_pending, 0) = 0 AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')
  `;

  const repairTicketsArgs = [Number(clientId)];

  if (dateFrom) {
    repairTicketsQuery += ` AND ${dateRangeSargable('rt.created_at', '?', null)}`;
    repairTicketsArgs.push(dateFrom);
  }

  if (dateTo) {
    repairTicketsQuery += ` AND ${dateRangeSargable('rt.created_at', null, '?')}`;
    repairTicketsArgs.push(dateTo);
  }

  repairTicketsQuery += ` ORDER BY rt.created_at DESC`;

  const repairTickets = db.prepare(repairTicketsQuery).all(...repairTicketsArgs);
  console.log('[CLIENT-STATEMENT] Repair tickets found:', repairTickets.length);

  // ✅ تحويلات آجلة للعميل (تُسجّل في حسابه كدين: مبلغ التحويل + العمولة)
  let transferDebtsQuery = `
    SELECT
      mt.id,
      mt.transfer_type,
      mt.transfer_amount,
      mt.commission,
      (mt.transfer_amount + mt.commission) as total_debt,
      mt.created_at,
      mt.notes
    FROM money_transfers mt
    WHERE mt.client_id = ?
  `;
  const transferDebtsArgs = [Number(clientId)];
  if (dateFrom) {
    transferDebtsQuery += ` AND ${dateRangeSargable('mt.created_at', '?', null)}`;
    transferDebtsArgs.push(dateFrom);
  }
  if (dateTo) {
    transferDebtsQuery += ` AND ${dateRangeSargable('mt.created_at', null, '?')}`;
    transferDebtsArgs.push(dateTo);
  }
  transferDebtsQuery += ` ORDER BY mt.created_at DESC`;
  const deferred_transfers = db.prepare(transferDebtsQuery).all(...transferDebtsArgs);

  // حساب رصيد العميل الكلي (شامل دين التحويلات الآجلة + المرتجعات)
  const openingBalance = Number(client.opening_balance) || 0;
  const deviceDebt = sales.reduce((sum, s) => {
    if (s.status === 'returned') {
      // ✅ المرتجع: نطرح المديونية (sell_price - discount - paid_now) ونضيف refund_amount كدائن
      // 💸 رسوم المرتجع اتخصمت من المدفوع — مش دين على العميل (Migration 174)
      return sum - (Number(s.refund_amount || 0) + Number(s.return_fee || 0) - Number(s.paid_now || 0));
    }
    // 💳 + الرسوم الإضافية (فايدة/مصاريف التقسيط، رسوم POS) — نفس معادلة clientBalanceSQL
    return sum + (Number(s.sell_price) - Number(s.discount) + Number(s.extra_fees || 0) - Number(s.paid_now || 0));
  }, 0);
  // ↩️ الإكسسوار المرتجع بالكامل مش دين (زي clientBalanceSQL)
  const _unreturned = (r) => 1 - Math.min(1, Math.max(0, Number(r.returned_quantity) || 0) / Math.max(1, Math.abs(Number(r.quantity) || 1)));
  const accessoryDebt = accessorySales.reduce((sum, a) => a.status === 'returned' ? sum : sum + (Number(a.total_price) - Number(a.paid_amount || 0)) * _unreturned(a), 0);
  const repairPartDebt = repairPartSales.reduce((sum, r) => {
    if (r.status === 'returned') {
      return sum - (Number(r.refund_amount || 0) + Number(r.return_fee || 0) - Number(r.paid_amount || 0));
    }
    return sum + (Number(r.total_price) - Number(r.paid_amount || 0)) * _unreturned(r);
  }, 0);
  const transferDebtTotal = deferred_transfers.reduce((sum, t) => sum + Number(t.total_debt || 0), 0);
  // ✅ دين الصيانة = التكلفة الإجمالية (بعد الخصم) - المدفوع
  const repairServiceDebt = repairTickets.reduce((sum, rt) => {
    let cost = Number(rt.total_cost || rt.package_price || 0);
    // حساب الخصم
    if (rt.discount_type === 'percentage' && (rt.discount_value || 0) > 0) {
      cost = cost - (cost * Math.min(rt.discount_value, 100) / 100);
    } else if (rt.discount_type === 'fixed' && (rt.discount_value || 0) > 0) {
      cost = Math.max(0, cost - rt.discount_value);
    }
    const paid = Number(rt.total_paid || 0);
    return sum + (cost - paid);
  }, 0);
  const totalPayments = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);

  // القيود اليدوية (تعديلات الذمم) — مع فلتر التاريخ
  let adjustmentsQuery = `SELECT id, amount, description, created_at, created_by FROM client_adjustments WHERE client_id = ? AND deleted_at IS NULL`;
  const adjustmentsArgs = [Number(clientId)];
  if (dateFrom) { adjustmentsQuery += ` AND ${dateRangeSargable('created_at', '?', null)}`; adjustmentsArgs.push(dateFrom); }
  if (dateTo) { adjustmentsQuery += ` AND ${dateRangeSargable('created_at', null, '?')}`; adjustmentsArgs.push(dateTo); }
  adjustmentsQuery += ` ORDER BY created_at DESC`;
  const adjustments = db.prepare(adjustmentsQuery).all(...adjustmentsArgs);
  const totalAdjustments = adjustments.reduce((sum, a) => sum + Number(a.amount || 0), 0);

  // ═══════════════════════════════════════════════════════════════
  // ✅ رصيد كشف الحساب = **الرصيد الحقيقي** مش مجموع المدى المفلتر
  // ═══════════════════════════════════════════════════════════════
  // كان بيتحسب من نفس الاستعلامات المفلترة بالتاريخ فوق — يعني لو
  // المستخدم فلتر على آخر شهر، «الرصيد» بيطلع مجموع حركات الشهر ده
  // بس. ده مش رصيد أصلاً، وكان بيختلف عن الجدول والتفاصيل والحارس.
  // الرصيد رقم مطلق مالوش مدى زمني — من المصدر الموحّد.
  const _stBal = db.prepare(
    `SELECT ${clientBalanceSQL('c')} AS balance FROM clients c WHERE c.id = ?`
  ).get(Number(clientId));
  client.balance = _stBal?.balance || 0;
  // ومجاميع المدى المفلتر بتتبعت منفصلة عشان الشاشة تعرضها كـ«حركة الفترة»
  client.period_debits = deviceDebt + accessoryDebt + repairPartDebt + transferDebtTotal + repairServiceDebt;
  client.period_credits = totalPayments;
  client.period_adjustments = totalAdjustments;

  const purchases = db.prepare(purchasesQuery).all(...purchasesArgs);


  return {
    client: client,
    sales: sales,
    accessory_sales: accessorySales,
    repair_parts_sales: repairPartSales,
    repair_tickets: repairTickets,
    deferred_transfers: deferred_transfers,
    payments: payments,
    payouts: payouts,
    purchases: purchases,
    adjustments: adjustments
  };
}

module.exports = { clientStatementData };

