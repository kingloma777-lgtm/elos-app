'use strict';

/**
 * 🎫 أفعال تذكرة الصيانة التسعة — راوتات كانت الشاشة بتناديها ومفيش معالج:
 *
 *   POST repairs/:id/create-adjustment   POST repairs/:id/generate-invoice
 *   POST repairs/:id/parts/cancel        POST repairs/:id/parts/price
 *   POST repairs/:id/parts/damaged       POST repairs/:id/parts/damage-charge
 *   POST repairs/:id/redeem-loyalty      POST repairs/:id/refund
 *   PUT  repairs/:id/payments/:paymentId
 *
 * الدلالات من الأصل 4.3.1 (db.js:35491 · 37280 · 37359 · 37601 · 39068 ·
 * 40975 · 41035 · 41091 · 41276) مكتوبة بكودنا، مع ثلاث قواعد فوق الأصل:
 *
 *   • **عزل الفروع**: التذكرة/القطعة/الدفعة برّه فرع الجهاز = غير موجودة
 *     (404) — الأصل كان بيجيبها من غير مرشّح فرع (PARTIAL-security مقصود،
 *     نفس قاعدة `reservePart` و`clientBatchPayment`).
 *   • **لا كتابة جزئية**: كل فعل في transaction واحدة تشمل الأحداث
 *     (`repair_events`) — الأصل كان بيكتب الحدث برّه الـtransaction في
 *     مسارات القطع، ففشل الحدث يسيب العملية من غير أثر في السجل.
 *   • **حراس مال/مخزون**: مبالغ صارمة (موجبة، محدودة، محفظة صالحة من فرع
 *     الجهاز ونوعها مطابق)، وخصم التالف لا يُقنَّع بـ`MAX(0,…)` لو المخزون
 *     أقل من المحجوز — يترفض بدل ما الخسارة تختفي.
 *
 * كل دالة تاخد `rb` (RepairBackend) وتستخدم أدواته (`_tx` · `_branch` ·
 * `_net` · `_paidDirect` · `_allocated` · `_syncRepairInvoice` · `_audit`)
 * عشان مفيش نسخة تانية من أي معادلة.
 */

const {
  ValidationError, NotFoundError, ConflictError, ForbiddenError,
} = require('./errors');
const { posInt, sanitizeNotes, sanitizeEnum } = require('./text');
const { roundMoney } = require('./money');
const loyalty = require('./loyalty');
const allocations = require('./repair-allocations');
const helpers = require('./repair-helpers');
const authz = require('../main/authz');

const {
  repairScanCode, checkRepairTicketLock, isRepairPeriodClosed,
  resolveTicketTechForCharge, damagedPartDeduction, damageChargeView, deductionState,
} = helpers;

const MAX_MONEY = 100000000;
const DAMAGE_CHARGE_MAX = 1e9;
const WALLET_TYPES = ['cash', 'mobile_wallet', 'bank'];

/** فاعل + صلاحياته (rb._actor بيسقط الصلاحيات، فبنحتفظ بيها على جنب). */
function actorOf(rb, actor) {
  return { ...rb._actor(actor), permissions: actor ? actor.permissions : null };
}
function isAdmin(a) { return a.role === 'admin' || a.role === 'super_admin'; }

/** تذكرة فرع الجهاز فقط — برّه الفرع تُقرأ غير موجودة. */
function ownTicket(rb, id, notFoundMsg = 'التذكرة غير موجودة') {
  const tid = posInt(id, 'معرف التذكرة غير صحيح');
  const ticket = rb.conn.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(tid);
  if (!ticket || (ticket.branch_id != null && Number(ticket.branch_id) !== rb._branch())) {
    throw new NotFoundError('repairs', notFoundMsg);
  }
  return ticket;
}

/** صف قطعة التذكرة + اسمها وسعر بيعها — بفحص فرع الصف والقطعة نفسها. */
function ownTicketPart(rb, ticketId, rawTicketPartId) {
  const ticketPartId = posInt(rawTicketPartId, 'معرف حجز القطعة غير صحيح');
  const row = rb.conn.prepare(`
    SELECT rtp.*, rp.name AS part_name, rp.sell_price AS part_sell_price,
           rp.qty AS part_qty, rp.branch_id AS part_branch_id
    FROM repair_ticket_parts rtp
    JOIN repair_parts rp ON rp.id = rtp.part_id
    WHERE rtp.id = ? AND rtp.ticket_id = ?
  `).get(ticketPartId, ticketId);
  if (!row
    || (row.branch_id != null && Number(row.branch_id) !== rb._branch())
    || (row.part_branch_id != null && Number(row.part_branch_id) !== rb._branch())) {
    throw new NotFoundError('repairs/parts', 'حجز القطعة غير موجود');
  }
  return row;
}

function event(rb, ticketId, type, note, a) {
  rb.conn.prepare(
    'INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, ?, ?, ?, ?)'
  ).run(ticketId, type, note, a.username, rb._branch());
}

/** قفل الفترة — مسارات القطع 403 كما الأصل، وباقي الأفعال 409. */
function assertNotLocked(rb, ticket, a, ErrClass) {
  const lock = checkRepairTicketLock(rb.conn, ticket, a);
  if (lock) throw new ErrClass('repairs', lock);
}

/** مبلغ صارم: رقم حقيقي موجب محدود — لا نصوص ولا سالب ولا ضخم. */
function moneyAmount(raw, field, label, max = MAX_MONEY) {
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > max) {
    throw new ValidationError('repairs', field, `${label} يجب أن يكون أكبر من صفر`);
  }
  return n;
}

/**
 * محفظة صالحة من فرع الجهاز: النوع من القائمة، والـid (لو مبعوت) نشط
 * ونوعه مطابق، ولو مش مبعوت بناخد الافتراضية لنوعها (نفس باقي مسارات
 * الاسترداد عندنا). بيرجع {walletType, walletId}.
 */
function resolveWallet(rb, rawType, rawId, field = 'wallet_type') {
  const walletType = sanitizeEnum(rawType, WALLET_TYPES, '');
  if (!walletType) throw new ValidationError('repairs', field, 'طريقة الدفع غير صحيحة');
  let walletId = rawId ? posInt(rawId, 'معرف المحفظة غير صحيح') : null;
  if (walletId) {
    const w = rb.conn.prepare(
      `SELECT * FROM payment_wallets WHERE ${rb._own('')} AND id = ? AND is_active = 1`
    ).get(walletId);
    if (!w) throw new NotFoundError('repairs', 'wallet', 'المحفظة غير موجودة أو معطلة');
    if (w.type !== walletType) {
      throw new ValidationError('repairs', 'wallet_id', 'نوع المحفظة لا يتطابق مع طريقة الدفع');
    }
  } else {
    const dw = rb._wallet(walletType);
    if (dw) walletId = dw.id;
  }
  return { walletType, walletId };
}

/** خصم القطعة التالفة على الفني محتاج صلاحية تعديل الموظفين (db.js:41155). */
function assertEmployeesWrite(a) {
  if (isAdmin(a)) return;
  if (a.permissions && authz.hasPermission(a.permissions, 'employees', 'write')) return;
  throw new ForbiddenError('repairs', 'الخصم على الفني محتاج صلاحية تعديل الموظفين');
}

/** مبلغ الخصم: الافتراضي تكلفة القطعة، وقابل للتعديل (db.js:633). */
function damageChargeAmount(rb, raw, costTotal) {
  if (raw === undefined || raw === null || raw === '') {
    return roundMoney(Number(costTotal) || 0, rb._dp());
  }
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0 || v > DAMAGE_CHARGE_MAX) {
    throw new ValidationError('repairs', 'charge_amount', 'مبلغ الخصم على الفني غير صحيح');
  }
  return roundMoney(v, rb._dp());
}

/** شيل خصم القطعة — يرمي 409 لو اتخصم من مرتب أو محجوز لمرتب معلّق. */
function removeDeduction(rb, ticketPartId) {
  const d = damagedPartDeduction(rb.conn, ticketPartId);
  if (!d) return null;
  const state = deductionState(d);
  if (state === 'applied') {
    throw new ConflictError('repairs',
      `الخصم على الفني «${d.employee_name || d.employee_id}» (${d.amount}) اتخصم من مرتب اتصرف بالفعل — مينفعش يتراجع عنه`);
  }
  if (state === 'reserved') {
    throw new ConflictError('repairs',
      `الخصم على الفني «${d.employee_name || d.employee_id}» محسوب في مرتب لسه ما اتصرفش — احذف المرتب ده الأول من شاشة الموظفين`);
  }
  rb.conn.prepare(
    "DELETE FROM employee_deductions WHERE id = ? AND status = 'pending' AND applied_salary_id IS NULL"
  ).run(d.id);
  return d;
}

/** سجّل/عدّل خصمًا معلّقًا مربوطًا بالقطعة — داخل transaction المتصل. */
function upsertDeduction(rb, { ticket, ticketPart, tech, amount, a }) {
  const existing = damagedPartDeduction(rb.conn, ticketPart.id);
  if (existing) {
    if (deductionState(existing) !== 'pending') return removeDeduction(rb, ticketPart.id);
    if (Number(existing.employee_id) !== Number(tech.employee_id)) {
      throw new ConflictError('repairs',
        `القطعة متخصمة بالفعل على «${existing.employee_name || existing.employee_id}» — رجّعها «هالك عادي» الأول وبعدين اخصمها على الفني الجديد`);
    }
    if (Math.abs(Number(existing.amount) - amount) > 1e-9) {
      rb.conn.prepare(
        "UPDATE employee_deductions SET amount = ? WHERE id = ? AND status = 'pending' AND applied_salary_id IS NULL"
      ).run(amount, existing.id);
    }
    return existing.id;
  }
  const reason = `قطعة تالفة على تذكرة ${ticket.ticket_no ? '#' + ticket.ticket_no : '#' + ticket.id} — ${ticketPart.part_name} ×${ticketPart.qty}`;
  const info = rb.conn.prepare(`
    INSERT INTO employee_deductions (employee_id, amount, reason, status, created_by, repair_ticket_part_id, branch_id)
    VALUES (?, ?, ?, 'pending', ?, ?, ?)
  `).run(tech.employee_id, amount, reason, a.username || 'system', ticketPart.id, rb._branch());
  return Number(info.lastInsertRowid);
}

/** تحقق اختيار الحساب + حلّ الفني والمبلغ لخصم على الفني. */
function resolveCharge(rb, ticket, ticketPart, p, a, { keepExistingEmployee = false } = {}) {
  assertEmployeesWrite(a);
  let tech = resolveTicketTechForCharge(rb.conn, ticket);
  if (keepExistingEmployee) {
    const before = damagedPartDeduction(rb.conn, ticketPart.id);
    if (before && deductionState(before) === 'pending') {
      tech = { available: true, employee_id: before.employee_id, employee_name: before.employee_name };
    }
  }
  if (!tech.available) throw new ValidationError('repairs', 'charge_to', tech.message);
  const amount = damageChargeAmount(rb, p.charge_amount, ticketPart.unit_cost * ticketPart.qty);
  if (!(amount > 0)) {
    throw new ValidationError('repairs', 'charge_amount',
      'مبلغ الخصم على الفني لازم يكون أكبر من صفر — لو مش هيتخصم حاجة اختار «هالك عادي»');
  }
  return { tech, amount };
}

// ═══════════════════════════════════════════════════════════════════
// POST /repairs/:id/create-adjustment — db.js:35491 (مدير فقط)
// تذكرة تعديل برقم فرعي (R-...-تN) بتشيل الفرق بس: package_price فاضي.
// ═══════════════════════════════════════════════════════════════════
function createAdjustment(rb, id, p, actor) {
  const a = actorOf(rb, actor);
  if (!isAdmin(a)) throw new ForbiddenError('repairs', 'صلاحيات غير كافية لإنشاء تعديل');
  const original = ownTicket(rb, id, 'التذكرة الأصلية غير موجودة');
  const reason = String((p && p.reason) || '').trim();
  if (reason.length < 10) throw new ValidationError('repairs', 'reason', 'سبب التعديل إلزامي');

  const out = rb._tx(() => {
    const existing = rb.conn.prepare(
      'SELECT ticket_no FROM repair_tickets WHERE original_repair_id = ? AND is_adjustment = 1'
    ).all(original.id);
    let maxN = 0;
    for (const r of existing) {
      const m = /-ت(\d+)$/.exec(r.ticket_no || '');
      if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
    }
    const ticketNo = `${original.ticket_no}-ت${maxN + 1}`;
    const info = rb.conn.prepare(`
      INSERT INTO repair_tickets (
        ticket_no, scan_code, client_id, customer_name, customer_phone,
        device_category, device_brand, device_model, imei_or_serial,
        issue_description, accessories_received, device_passcode,
        status, package_price, warranty_days,
        is_adjustment, original_repair_id, adjustment_reason,
        created_by, branch_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', NULL, ?, 1, ?, ?, ?, ?)
    `).run(
      ticketNo, repairScanCode(ticketNo), original.client_id,
      original.customer_name, original.customer_phone,
      original.device_category, original.device_brand, original.device_model,
      original.imei_or_serial, original.issue_description,
      original.accessories_received, original.device_passcode,
      original.warranty_days, original.id, sanitizeNotes(reason),
      a.username, rb._branch()
    );
    const adjustmentId = Number(info.lastInsertRowid);
    rb.conn.prepare(`
      INSERT INTO repair_status_history (ticket_id, from_status, to_status, note, created_by, branch_id)
      VALUES (?, NULL, 'received', ?, ?, ?)
    `).run(adjustmentId, `تذكرة تعديل - ${reason}`, a.username, rb._branch());
    event(rb, adjustmentId, 'note',
      `تم إنشاء تذكرة تعديل - التذكرة الأصلية: #${original.ticket_no}`, a);
    return { adjustmentId, ticketNo };
  });

  rb._audit('ADJUSTMENT_CREATED', {
    original_ticket_id: Number(original.id), adjustment_ticket_id: out.adjustmentId,
    adjustment_ticket_no: out.ticketNo, reason,
  }, a.userId);
  return { ok: true, adjustment_id: out.adjustmentId, ticket_no: out.ticketNo };
}

// ═══════════════════════════════════════════════════════════════════
// POST /repairs/:id/generate-invoice — db.js:37601
// فاتورة واحدة للتذكرة (unique index + إعادة فحص داخل الـtransaction،
// ورقم العداد يُحجز داخلها فلا يتكرر ولا يضيع على فشل).
// ═══════════════════════════════════════════════════════════════════
function generateInvoice(rb, id, p, actor) {
  const a = actorOf(rb, actor);
  const ticket = ownTicket(rb, id);
  const body = p || {};
  const discountIn = body.discount == null || body.discount === '' ? 0 : Number(body.discount);
  const taxIn = body.tax == null || body.tax === '' ? 0 : Number(body.tax);
  if (!Number.isFinite(discountIn) || discountIn < 0 || discountIn > MAX_MONEY) {
    throw new ValidationError('repairs', 'discount', 'الخصم غير صحيح');
  }
  if (!Number.isFinite(taxIn) || taxIn < 0 || taxIn > MAX_MONEY) {
    throw new ValidationError('repairs', 'tax', 'الضريبة غير صحيحة');
  }
  const dp = rb._dp();
  const discount = roundMoney(discountIn, dp);
  const tax = roundMoney(taxIn, dp);

  const out = rb._tx(() => {
    const dup = rb.conn.prepare('SELECT invoice_no FROM repair_invoices WHERE ticket_id = ?').get(ticket.id);
    if (dup) throw new ValidationError('repairs', 'invoice', `فاتورة موجودة مسبقاً: ${dup.invoice_no}`);

    // العداد يُبذر كما في _createInvoice (Migration 30 عندهم: REP- · 0 · 6).
    let counter = rb.conn.prepare(
      "SELECT * FROM invoice_counters WHERE branch_id = ? AND type = 'repair'"
    ).get(rb._branch());
    if (!counter) {
      rb.conn.prepare(`
        INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding)
        VALUES (?, 'repair', 'REP-', 0, 6)
      `).run(rb._branch());
      counter = rb.conn.prepare(
        "SELECT * FROM invoice_counters WHERE branch_id = ? AND type = 'repair'"
      ).get(rb._branch());
    }
    if (!counter) throw new ConflictError('repairs', 'عداد فواتير الصيانة غير موجود');
    const next = (Number(counter.last_number) || 0) + 1;
    const invoiceNo = `${counter.prefix}${String(next).padStart(Number(counter.padding) || 6, '0')}`;

    const parts = rb.conn.prepare(`
      SELECT rtp.*, rp.name AS part_name, rp.sell_price AS part_sell_price
      FROM repair_ticket_parts rtp JOIN repair_parts rp ON rp.id = rtp.part_id
      WHERE rtp.ticket_id = ? AND rtp.status IN ('reserved', 'consumed', 'deducted')
    `).all(ticket.id);
    const unitOf = (pt) => (pt.unit_price && pt.unit_price > 0 ? pt.unit_price
      : (pt.part_sell_price && pt.part_sell_price > 0 ? pt.part_sell_price : pt.unit_cost));
    const partsSubtotal = roundMoney(parts.reduce((s, pt) => s + pt.qty * unitOf(pt), 0), dp);
    const labor = roundMoney(Math.max(0, (Number(ticket.total_cost) || 0) - partsSubtotal), dp);
    const subtotal = roundMoney(labor + partsSubtotal, dp);
    if (discount > subtotal + rb._eps()) {
      throw new ValidationError('repairs', 'discount', 'الخصم أكبر من إجمالي الفاتورة');
    }
    const total = roundMoney(subtotal - discount + tax, dp);

    const payments = rb.conn.prepare(`
      SELECT kind, amount, method, wallet_type, created_at FROM repair_payments
      WHERE ticket_id = ? ORDER BY created_at ASC, id ASC
    `).all(ticket.id);
    const paidTotal = roundMoney(
      payments.reduce((s, pm) => s + (pm.kind === 'refund' ? -pm.amount : pm.amount), 0)
        + rb._allocated(ticket.id), dp);
    const remaining = roundMoney(Math.max(0, total - paidTotal), dp);

    rb.conn.prepare(
      "UPDATE invoice_counters SET last_number = ?, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = 'repair'"
    ).run(next, rb._branch());
    const info = rb.conn.prepare(`
      INSERT INTO repair_invoices (
        invoice_no, ticket_id, created_at, delivered_at,
        subtotal_labor, subtotal_parts, discount, tax, total,
        paid_total, remaining, payment_summary_json, created_by, branch_id
      ) VALUES (?, ?, datetime('now','localtime'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(invoiceNo, ticket.id, ticket.delivered_at || null, labor, partsSubtotal,
      discount, tax, total, paidTotal, remaining,
      JSON.stringify(payments.map((pm) => ({
        kind: pm.kind, amount: pm.amount, method: pm.method,
        wallet_type: pm.wallet_type, created_at: pm.created_at,
      }))), a.username, rb._branch());
    const invoiceId = Number(info.lastInsertRowid);

    const insItem = rb.conn.prepare(`
      INSERT INTO repair_invoice_items (invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    if (labor > 0) insItem.run(invoiceId, 'labor', ticket.id, 'أجرة الصيانة', 1, labor, labor, rb._branch());
    for (const pt of parts) {
      const unit = unitOf(pt);
      insItem.run(invoiceId, 'part', pt.id, pt.part_name, pt.qty, unit,
        roundMoney(pt.qty * unit, dp), rb._branch());
    }
    event(rb, ticket.id, 'invoice_created', `تم إنشاء فاتورة: ${invoiceNo}`, a);
    return { invoiceId, invoiceNo, total, paidTotal, remaining };
  });

  rb._audit('REPAIR_INVOICE_CREATED', {
    ticket_id: Number(ticket.id), invoice_id: out.invoiceId, invoice_no: out.invoiceNo,
  }, a.userId);
  return {
    ok: true, invoice_id: out.invoiceId, invoice_no: out.invoiceNo,
    total: out.total, paid_total: out.paidTotal, remaining: out.remaining,
  };
}

// ═══════════════════════════════════════════════════════════════════
// POST /repairs/:id/parts/cancel — db.js:40975
// إلغاء حجز محجوزة فقط؛ المخزون لا يتغيّر (الحجز لم يخصم منه أصلًا).
// ═══════════════════════════════════════════════════════════════════
function cancelPart(rb, id, p, actor) {
  const a = actorOf(rb, actor);
  const ticket = ownTicket(rb, id);
  const tp = ownTicketPart(rb, ticket.id, p && p.ticket_part_id);
  if (tp.status !== 'reserved') {
    throw new ValidationError('repairs/parts', 'status', 'لا يمكن إلغاء الحجز. الحالة الحالية: ' + tp.status);
  }
  assertNotLocked(rb, ticket, a, ForbiddenError);

  rb._tx(() => {
    const upd = rb.conn.prepare(
      "UPDATE repair_ticket_parts SET status = 'cancelled', updated_at = datetime('now','localtime') WHERE id = ? AND status = 'reserved'"
    ).run(tp.id);
    if (!upd.changes) throw new ConflictError('repairs/parts', 'القطعة اتغيرت حالتها — حدّث الشاشة وجرّب تاني');
    rb.conn.prepare(`
      INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id)
      VALUES (?, ?, 'cancel_reserve', ?, ?, ?, ?)
    `).run(tp.part_id, ticket.id, tp.qty, tp.unit_cost, `إلغاء حجز لصالح تذكرة #${ticket.id}`, rb._branch());
    event(rb, ticket.id, 'note', `إلغاء حجز قطعة: ${tp.part_name} ×${tp.qty}`, a);
    rb._syncRepairInvoice(ticket.id);
  });

  rb._audit('REPAIR_PART_CANCELLED', { ticket_id: Number(ticket.id), ticket_part_id: Number(tp.id) }, a.userId);
  return { ok: true };
}

// ═══════════════════════════════════════════════════════════════════
// POST /repairs/:id/parts/price — db.js:41035
// سعر بيع المحجوزة فقط؛ تحت التكلفة للمدير فقط (من غير كشف التكلفة).
// ═══════════════════════════════════════════════════════════════════
function setPartPrice(rb, id, p, actor) {
  const a = actorOf(rb, actor);
  const ticket = ownTicket(rb, id);
  const tp = ownTicketPart(rb, ticket.id, p && p.ticket_part_id);
  const newPrice = Number(p && p.unit_price);
  if (!Number.isFinite(newPrice) || newPrice < 0 || newPrice > 1e9) {
    throw new ValidationError('repairs/parts', 'unit_price', 'سعر القطعة غير صحيح');
  }
  if (tp.status !== 'reserved') {
    throw new ValidationError('repairs/parts', 'status',
      'سعر القطعة بيتعدّل وهي محجوزة بس. الحالة الحالية: ' + tp.status);
  }
  assertNotLocked(rb, ticket, a, ForbiddenError);
  const unitCost = Number(tp.unit_cost) || 0;
  if (newPrice < unitCost && !isAdmin(a)) {
    throw new ForbiddenError('repairs/parts', 'السعر ده أقل من التكلفة — النزول تحت التكلفة للمدير بس');
  }
  const dp = rb._dp();
  const oldPrice = (tp.unit_price && tp.unit_price > 0) ? tp.unit_price : unitCost;
  const rounded = roundMoney(newPrice, dp);
  if (Math.abs(rounded - oldPrice) < 1e-9) return { ok: true, unit_price: rounded, unchanged: true };

  rb._tx(() => {
    const upd = rb.conn.prepare(
      "UPDATE repair_ticket_parts SET unit_price = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = 'reserved'"
    ).run(rounded, tp.id);
    if (!upd.changes) throw new ConflictError('repairs/parts', 'القطعة اتغيرت حالتها — حدّث الشاشة وجرّب تاني');
    event(rb, ticket.id, 'note',
      `💲 سعر ${tp.part_name} اتغيّر من ${Number(oldPrice).toFixed(dp)} لـ ${rounded.toFixed(dp)}${tp.qty > 1 ? ` (×${tp.qty})` : ''}${rounded < unitCost ? ' — تحت التكلفة' : ''}`, a);
    rb._syncRepairInvoice(ticket.id);
  });

  rb._audit('REPAIR_PART_PRICE_CHANGED', {
    ticket_id: Number(ticket.id), ticket_part_id: Number(tp.id), from: oldPrice, to: rounded,
  }, a.userId);
  return { ok: true, unit_price: rounded, below_cost: rounded < unitCost };
}

// ═══════════════════════════════════════════════════════════════════
// POST /repairs/:id/parts/damaged — db.js:41091
// تالف = خصم نهائي من المخزون كخسارة + استرداد اختياري للعميل (بينقص
// total_cost بنفس المبلغ) + خصم اختياري على الفني. إعادة الإرسال بنفس
// الاختيار idempotent؛ بتغيير الحساب → 409 (يُعدَّل من damage-charge).
// ═══════════════════════════════════════════════════════════════════
function markPartDamaged(rb, id, p, actor) {
  const a = actorOf(rb, actor);
  const body = p || {};
  const ticket = ownTicket(rb, id);
  const tp = ownTicketPart(rb, ticket.id, body.ticket_part_id);
  if (body.charge_to != null && body.charge_to !== 'shop' && body.charge_to !== 'technician') {
    throw new ValidationError('repairs/parts', 'charge_to', 'اختيار الحساب غير صحيح (shop أو technician)');
  }
  const chargeToTech = body.charge_to === 'technician';

  if (tp.status === 'damaged') {
    const cur = damagedPartDeduction(rb.conn, tp.id);
    const curTo = cur ? 'technician' : 'shop';
    if (body.charge_to != null && (chargeToTech ? 'technician' : 'shop') !== curTo) {
      throw new ConflictError('repairs/parts',
        'القطعة متعلّمة تالفة بالفعل — لتغيير الحساب (هالك عادي/خصم على الفني) استخدم تعديل الحساب');
    }
    return {
      ok: true, already_damaged: true,
      loss_amount: roundMoney(tp.unit_cost * tp.qty, rb._dp()),
      refund_created: false, refund_amount: 0,
      new_total_cost: ticket.total_cost,
      charge_to: curTo, damage_charge: damageChargeView(cur),
    };
  }
  if (tp.status !== 'reserved') {
    throw new ValidationError('repairs/parts', 'status', 'لا يمكن تسجيل تلف لقطعة في هذه الحالة');
  }
  assertNotLocked(rb, ticket, a, ForbiddenError);

  const charge = chargeToTech ? resolveCharge(rb, ticket, tp, body, a) : null;

  const wantsRefund = body.refund === true;
  let refundAmount = 0;
  let wallet = null;
  if (wantsRefund) {
    refundAmount = roundMoney(moneyAmount(body.refund_amount, 'refund_amount', 'مبلغ الاسترداد'), rb._dp());
    const sellPrice = (tp.unit_price && tp.unit_price > 0) ? tp.unit_price
      : (tp.part_sell_price && tp.part_sell_price > 0 ? tp.part_sell_price : tp.unit_cost);
    const maxRefund = roundMoney(sellPrice * tp.qty, rb._dp());
    if (refundAmount > maxRefund + rb._eps()) {
      throw new ValidationError('repairs/parts', 'refund_amount',
        `مبلغ الاسترداد (${refundAmount}) أكبر من سعر القطعة (${maxRefund})`);
    }
    wallet = resolveWallet(rb, body.refund_wallet_type || 'cash', body.refund_wallet_id, 'refund_wallet_type');
  }

  const lossAmount = roundMoney(tp.unit_cost * tp.qty, rb._dp());
  const out = rb._tx(() => {
    const upd = rb.conn.prepare(
      "UPDATE repair_ticket_parts SET status = 'damaged', updated_at = datetime('now','localtime') WHERE id = ? AND status = 'reserved'"
    ).run(tp.id);
    if (!upd.changes) throw new ConflictError('repairs/parts', 'القطعة اتغيرت حالتها — حدّث الشاشة وجرّب تاني');

    let deductionId = null;
    if (charge) {
      deductionId = upsertDeduction(rb, { ticket, ticketPart: tp, tech: charge.tech, amount: charge.amount, a });
    }

    // خصم المخزون محروس: لو المتاح أقل من المحجوز نرفض بدل تقنيع MAX(0).
    const dec = rb.conn.prepare('UPDATE repair_parts SET qty = qty - ? WHERE id = ? AND qty >= ?')
      .run(tp.qty, tp.part_id, tp.qty);
    if (!dec.changes) {
      throw new ConflictError('repairs/parts',
        `مخزون «${tp.part_name}» أقل من الكمية المحجوزة (${tp.qty}) — صحّح المخزون الأول قبل تسجيل التلف`);
    }
    rb.conn.prepare(`
      INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id)
      VALUES (?, ?, 'damaged', ?, ?, ?, ?)
    `).run(tp.part_id, ticket.id, tp.qty, tp.unit_cost,
      `قطعة تالفة أثناء الإصلاح - تذكرة #${ticket.id}`, rb._branch());

    let refundCreated = false;
    let newTotalCost = ticket.total_cost;
    if (wantsRefund && refundAmount > 0) {
      rb.conn.prepare(`
        INSERT INTO repair_payments (ticket_id, kind, amount, method, wallet_type, wallet_id, note, created_by, branch_id)
        VALUES (?, 'refund', ?, ?, ?, ?, ?, ?, ?)
      `).run(ticket.id, refundAmount, wallet.walletType, wallet.walletType, wallet.walletId,
        `استرداد قطعة تالفة: ${tp.part_name} ×${tp.qty}`, a.username, rb._branch());
      newTotalCost = roundMoney(Math.max(0, (Number(ticket.total_cost) || 0) - refundAmount), rb._dp());
      rb.conn.prepare(
        "UPDATE repair_tickets SET total_cost = ?, updated_at = datetime('now','localtime'), updated_by = ? WHERE id = ?"
      ).run(newTotalCost, a.username, ticket.id);
      refundCreated = true;
    }

    event(rb, ticket.id, 'note',
      `🗑️ قطعة تالفة: ${tp.part_name} ×${tp.qty} (خسارة: ${lossAmount} ج.م - تم الخصم من المخزون)`, a);
    if (charge) {
      event(rb, ticket.id, 'note',
        `👷 القطعة التالفة ${tp.part_name} اتخصمت على الفني ${charge.tech.employee_name}: ${charge.amount} ج.م (خصم معلّق على مرتبه الجاي)`, a);
    }
    if (refundCreated) {
      event(rb, ticket.id, 'payment_refund',
        `💸 استرداد ${refundAmount} ج.م للعميل بسبب قطعة تالفة: ${tp.part_name}`, a);
    }
    rb._syncRepairInvoice(ticket.id);
    return { deductionId, refundCreated, newTotalCost };
  });

  rb._audit('REPAIR_PART_DAMAGED', {
    ticket_id: Number(ticket.id), ticket_part_id: Number(tp.id), part_id: Number(tp.part_id),
    qty: tp.qty, loss_amount: lossAmount, refund: out.refundCreated,
    refund_amount: out.refundCreated ? refundAmount : 0,
    charge_to: charge ? 'technician' : 'shop',
    charge_employee_id: charge ? charge.tech.employee_id : null,
    charge_amount: charge ? charge.amount : 0, deduction_id: out.deductionId,
  }, a.userId);
  return {
    ok: true,
    loss_amount: lossAmount,
    refund_created: out.refundCreated,
    refund_amount: out.refundCreated ? refundAmount : 0,
    new_total_cost: out.newTotalCost,
    charge_to: charge ? 'technician' : 'shop',
    damage_charge: charge ? damageChargeView(damagedPartDeduction(rb.conn, tp.id)) : null,
  };
}

// ═══════════════════════════════════════════════════════════════════
// POST /repairs/:id/parts/damage-charge — db.js:41276
// تغيير حساب قطعة تالفة: هالك عادي ⇄ خصم على الفني / تعديل مبلغه.
// الخصم المحجوز لمرتب أو المخصوم منه لا يُلمس (409).
// ═══════════════════════════════════════════════════════════════════
function setDamageCharge(rb, id, p, actor) {
  const a = actorOf(rb, actor);
  const body = p || {};
  const ticket = ownTicket(rb, id);
  const tp = ownTicketPart(rb, ticket.id, body.ticket_part_id);
  if (body.charge_to !== 'shop' && body.charge_to !== 'technician') {
    throw new ValidationError('repairs/parts', 'charge_to', 'اختيار الحساب غير صحيح (shop أو technician)');
  }
  const toTech = body.charge_to === 'technician';
  if (tp.status !== 'damaged') {
    throw new ValidationError('repairs/parts', 'status',
      'القطعة مش متعلّمة تالفة — الحساب بيتحدد وقت تسجيل التلف');
  }
  assertNotLocked(rb, ticket, a, ForbiddenError);
  assertEmployeesWrite(a);

  const before = damagedPartDeduction(rb.conn, tp.id);
  const charge = toTech
    ? resolveCharge(rb, ticket, tp, body, a, { keepExistingEmployee: true })
    : null;

  const out = rb._tx(() => {
    let removed = null;
    if (toTech) {
      upsertDeduction(rb, { ticket, ticketPart: tp, tech: charge.tech, amount: charge.amount, a });
    } else {
      removed = removeDeduction(rb, tp.id);
    }
    const after = damagedPartDeduction(rb.conn, tp.id);
    let note = null;
    if (toTech && !before) {
      note = `👷 القطعة التالفة ${tp.part_name} اتخصمت على الفني ${charge.tech.employee_name}: ${charge.amount} ج.م (خصم معلّق على مرتبه الجاي)`;
    } else if (toTech && before && Math.abs(Number(before.amount) - charge.amount) > 1e-9) {
      note = `👷 مبلغ الخصم على الفني ${charge.tech.employee_name} للقطعة ${tp.part_name} اتعدّل من ${before.amount} لـ ${charge.amount} ج.م`;
    } else if (!toTech && removed) {
      note = `↩️ اتلغى الخصم على الفني ${removed.employee_name || ''} للقطعة ${tp.part_name} (${removed.amount} ج.م) — القطعة بقت هالك عادي`;
    }
    if (note) event(rb, ticket.id, 'note', note, a);
    return { after, note };
  });

  if (out.note) {
    rb._audit('REPAIR_PART_DAMAGE_CHARGE', {
      ticket_id: Number(ticket.id), ticket_part_id: Number(tp.id), charge_to: body.charge_to,
      amount: toTech ? charge.amount : 0,
      before: before ? { id: before.id, amount: before.amount, employee_id: before.employee_id } : null,
      deduction_id: out.after ? out.after.id : null,
    }, a.userId);
  }
  return {
    ok: true, changed: !!out.note,
    charge_to: out.after ? 'technician' : 'shop',
    damage_charge: damageChargeView(out.after),
  };
}

// ═══════════════════════════════════════════════════════════════════
// POST /repairs/:id/redeem-loyalty — db.js:37359
// الاستبدال خصم ثابت على التذكرة (لا دفعة: الدرج والخزنة لا يُلمسان)،
// مرة واحدة لكل تذكرة، بسقف نسبة الصافي وبحد المتبقي والرصيد.
// ═══════════════════════════════════════════════════════════════════
function redeemLoyalty(rb, id, p, actor) {
  const a = actorOf(rb, actor);
  if (a.role === 'viewer') throw new ForbiddenError('repairs', 'ليس لديك صلاحية لتنفيذ هذا الإجراء');
  const ticket = ownTicket(rb, id);
  const requested = Math.floor(Number(p && p.points) || 0);
  if (requested <= 0) throw new ValidationError('repairs', 'points', 'عدد النقاط غير صحيح');
  if (!ticket.client_id) {
    throw new ValidationError('repairs', 'client_id',
      'التذكرة مش مربوطة بعميل مسجّل — اربطها بعميل الأول عشان تستبدل نقاطه');
  }
  const client = rb.conn.prepare('SELECT id, branch_id FROM clients WHERE id = ?').get(ticket.client_id);
  if (!client || (client.branch_id != null && Number(client.branch_id) !== rb._branch())) {
    throw new ValidationError('repairs', 'client_id', 'عميل التذكرة مش تبع فرع الجهاز');
  }
  assertNotLocked(rb, ticket, a, ConflictError);
  if (['delivered', 'refunded', 'cancelled'].includes(ticket.status) || ticket.cancel_pending) {
    throw new ValidationError('repairs', 'status', 'التذكرة في حالة نهائية — مينفعش استبدال نقاط عليها');
  }

  const out = rb._tx(() => {
    // إعادة قراءة داخل الـtransaction: الخصم/الحالة قد يتغيّرا قبل الكتابة.
    const fresh = rb.conn.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(ticket.id);
    if (['delivered', 'refunded', 'cancelled'].includes(fresh.status) || fresh.cancel_pending) {
      throw new ValidationError('repairs', 'status', 'التذكرة في حالة نهائية — مينفعش استبدال نقاط عليها');
    }
    const cfg = loyalty.getLoyaltyConfig(rb.conn);
    if (!cfg.enabled) throw new ValidationError('repairs', 'points', 'نظام نقاط الولاء غير مفعّل');
    const balance = loyalty.getBalance(rb.conn, fresh.client_id);
    if (balance < cfg.minRedeemPoints) {
      throw new ValidationError('repairs', 'points',
        `الحد الأدنى للاستبدال ${cfg.minRedeemPoints} نقطة (الرصيد ${balance})`);
    }
    const totalCost = Number(fresh.total_cost) || 0;
    const net = rb._net(fresh);
    const currentDiscount = Math.max(0, totalCost - net);
    if (net <= 0) {
      throw new ValidationError('repairs', 'points', 'حدّد تكلفة التذكرة الأول قبل استبدال النقاط');
    }
    const paid = rb._paidDirect(fresh.id) + rb._allocated(fresh.id);
    const remaining = Math.max(0, net - paid);
    if (remaining <= 0) {
      throw new ValidationError('repairs', 'points', 'التذكرة مدفوعة بالكامل — مفيش متبقي يتخصم منه');
    }
    const maxValue = Math.min(net * (cfg.maxRedeemPct / 100), remaining);
    let points = Math.min(requested, balance);
    if (cfg.pointValue > 0) points = Math.min(points, Math.floor(maxValue / cfg.pointValue));
    if (points <= 0) {
      throw new ValidationError('repairs', 'points', 'لا توجد نقاط قابلة للاستبدال على التذكرة دي');
    }
    const value = roundMoney(points * cfg.pointValue, rb._dp());
    const txId = loyalty.insertLoyaltyTx(rb.conn, {
      clientId: fresh.client_id, kind: 'redeem', points: -points,
      refType: 'repair_ticket', refId: fresh.id, amountEgp: value, rateUsed: cfg.pointValue,
      note: `استبدال نقاط على تذكرة صيانة ${fresh.ticket_no || fresh.id}`,
      userId: a.userId, username: a.username,
    });
    if (txId === null) throw new ConflictError('repairs', 'اتعمل استبدال نقاط على التذكرة دي قبل كده');
    const newDiscount = roundMoney(currentDiscount + value, rb._dp());
    rb.conn.prepare(`
      UPDATE repair_tickets SET discount_type = 'fixed', discount_value = ?,
        updated_at = datetime('now','localtime'), updated_by = ? WHERE id = ?
    `).run(newDiscount, a.username, fresh.id);
    event(rb, fresh.id, 'note',
      `استبدال ${points} نقطة ولاء = خصم ${value.toFixed(rb._dp())} ج.م`, a);
    return {
      points, value, clamped: points < requested,
      balance: loyalty.getBalance(rb.conn, fresh.client_id),
      discount_type: 'fixed', discount_value: newDiscount,
      final_total: roundMoney(Math.max(0, net - value), rb._dp()),
      remaining: roundMoney(Math.max(0, remaining - value), rb._dp()),
    };
  });

  rb._audit('LOYALTY_REDEEM_REPAIR', {
    ticket_id: Number(ticket.id), client_id: Number(ticket.client_id),
    requested, applied: out.points, value: out.value,
  }, a.userId);
  return { ok: true, ...out };
}

// ═══════════════════════════════════════════════════════════════════
// PUT /repairs/:id/payments/:paymentId — db.js:37280
// تعديل دفعة قبل تقفيل يومها فقط؛ الإجمالي بعد التعديل لا يتجاوز تكلفة
// التذكرة (شاملًا تحصيل الكشف المتوزّع كما في addPayment).
// ═══════════════════════════════════════════════════════════════════
function editPayment(rb, id, paymentIdRaw, p, actor) {
  const a = actorOf(rb, actor);
  const body = p || {};
  const ticket = ownTicket(rb, id);
  assertNotLocked(rb, ticket, a, ConflictError);
  const paymentId = posInt(paymentIdRaw, 'معرف الدفعة غير صحيح');
  const payment = rb.conn.prepare(
    'SELECT * FROM repair_payments WHERE id = ? AND ticket_id = ?'
  ).get(paymentId, ticket.id);
  if (!payment || (payment.branch_id != null && Number(payment.branch_id) !== rb._branch())) {
    throw new NotFoundError('repairs/payments', 'الدفعة غير موجودة');
  }
  if (payment.kind === 'refund') {
    throw new ValidationError('repairs/payments', 'kind', 'لا يمكن تعديل حركة استرداد');
  }
  if (payment.method === 'deferred') {
    throw new ValidationError('repairs/payments', 'method',
      'لا يمكن تعديل دفعة آجلة من هنا — تُدار من كشف حساب العميل');
  }
  if (isRepairPeriodClosed(rb.conn, payment.created_at)) {
    throw new ConflictError('repairs/payments',
      'تم تقفيل يوم الصيانة الذي يشمل هذه الدفعة وترحيلها للخزينة — لا يمكن تعديلها. سجّل دفعة أو استرداداً جديداً بدلاً من ذلك');
  }

  const newAmount = roundMoney(moneyAmount(body.amount, 'amount', 'المبلغ'), rb._dp());
  const totalCost = Number(ticket.total_cost) || 0;
  if (totalCost > 0) {
    const others = rb.conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) AS t
      FROM repair_payments WHERE ticket_id = ? AND id != ?
    `).get(ticket.id, paymentId).t || 0;
    const newTotalPaid = others + rb._allocated(ticket.id) + newAmount;
    if (newTotalPaid > totalCost + 0.01) {
      throw new ValidationError('repairs/payments', 'amount',
        `الإجمالي بعد التعديل (${newTotalPaid.toFixed(rb._dp())}) أكبر من تكلفة التذكرة (${totalCost.toFixed(rb._dp())})`);
    }
  }

  let walletType = payment.wallet_type || 'cash';
  let walletId = payment.wallet_id;
  if (body.wallet_type !== undefined || body.wallet_id !== undefined) {
    const resolved = resolveWallet(
      rb, body.wallet_type !== undefined ? body.wallet_type : walletType,
      body.wallet_id !== undefined ? body.wallet_id : walletId);
    walletType = resolved.walletType;
    walletId = resolved.walletId;
  }

  const oldAmount = Number(payment.amount) || 0;
  rb._tx(() => {
    // created_at يفضل كما هو — الدفعة تابعة ليومها المالي الأصلي.
    rb.conn.prepare('UPDATE repair_payments SET amount = ?, wallet_type = ?, wallet_id = ? WHERE id = ?')
      .run(newAmount, walletType, walletId, paymentId);
    const kindLabels = { deposit: 'العربون', partial: 'الدفعة', final: 'التسوية' };
    event(rb, ticket.id, 'payment',
      `تعديل ${kindLabels[payment.kind] || 'الدفعة'}: ${oldAmount.toFixed(rb._dp())} ← ${newAmount.toFixed(rb._dp())} ج.م`, a);
    rb._syncRepairInvoice(ticket.id);
  });

  rb._audit('REPAIR_PAYMENT_EDITED', {
    ticket_id: Number(ticket.id), payment_id: Number(paymentId),
    old_amount: oldAmount, new_amount: newAmount, wallet_type: walletType, wallet_id: walletId,
  }, a.userId);
  return { ok: true };
}

// ═══════════════════════════════════════════════════════════════════
// POST /repairs/:id/refund — db.js:39068 (مرتجع بعد التسليم)
// الكاش الراجع بحد المحصّل مباشرةً، والباقي إلغاء دين (التذكرة refunded
// تُستبعد من رصيد العميل)؛ لا سحب فوري من الخزنة (التسوية عند التقفيل).
// القطع المستهلكة ترجع للمخزون أو خسارة حسب قرار المستخدم، والعمولة
// تُعكس، ونقاط الولاء تُعكس بنسبة المسترد وتُرجع المستبدلة عند الكامل.
// ═══════════════════════════════════════════════════════════════════
function refundTicket(rb, id, p, actor) {
  const a = actorOf(rb, actor);
  const body = p || {};
  const ticket = ownTicket(rb, id);
  if (ticket.status !== 'delivered') {
    throw new ValidationError('repairs', 'status', 'لا يمكن عمل مرتجع إلا للتذاكر المُسلَّمة');
  }
  const reason = String(body.reason || '').trim();
  if (!reason) throw new ValidationError('repairs', 'reason', 'يجب كتابة سبب المرتجع');
  const refundAmount = roundMoney(
    moneyAmount(body.refund_amount, 'refund_amount', 'مبلغ الاسترداد'), rb._dp());
  assertNotLocked(rb, ticket, a, ConflictError);

  // سقف المرتجع = الصافي بعد الخصم، وقاعدته عندهم total_cost أو سعر
  // الباقة لو التكلفة لسه صفر (db.js:39100) — بخلاف _net وحده.
  const net = rb._net({ ...ticket, total_cost: Number(ticket.total_cost) || Number(ticket.package_price) || 0 });
  if (refundAmount > net + 0.01) {
    throw new ValidationError('repairs', 'refund_amount',
      `مبلغ الاسترداد (${refundAmount.toFixed(rb._dp())}) أكبر من تكلفة التذكرة بعد الخصم (${net.toFixed(rb._dp())})`);
  }
  const collected = rb._paidDirect(ticket.id);
  const cashRefund = roundMoney(Math.min(refundAmount, Math.max(0, collected)), rb._dp());
  const debtCancelled = roundMoney(refundAmount - cashRefund, rb._dp());
  const wallet = resolveWallet(
    rb, body.refund_wallet_type || 'cash', body.refund_wallet_id, 'refund_wallet_type');

  // قرارات القطع: صارمة — لا مكرر ولا مجهول ولا فعل غير معروف.
  const decisions = new Map();
  if (body.parts_decisions !== undefined) {
    if (!Array.isArray(body.parts_decisions)) {
      throw new ValidationError('repairs', 'parts_decisions', 'قرارات القطع غير صحيحة');
    }
    for (const pd of body.parts_decisions) {
      const pid = posInt(pd && pd.part_id, 'معرف القطعة غير صحيح');
      const action = pd && pd.action ? String(pd.action) : 'return';
      if (action !== 'return' && action !== 'loss') {
        throw new ValidationError('repairs', 'parts_decisions', 'قرار القطعة غير صحيح (return أو loss)');
      }
      if (decisions.has(pid)) {
        throw new ValidationError('repairs', 'parts_decisions', 'قرار القطعة مكرر في الطلب');
      }
      decisions.set(pid, action);
    }
  }

  rb._tx(() => {
    const upd = rb.conn.prepare(
      "UPDATE repair_tickets SET status = 'refunded', updated_at = datetime('now','localtime'), updated_by = ? WHERE id = ? AND status = 'delivered'"
    ).run(a.username, ticket.id);
    if (!upd.changes) throw new ConflictError('repairs', 'التذكرة اتغيرت حالتها — حدّث الشاشة وجرّب تاني');
    rb.conn.prepare(`
      INSERT INTO repair_status_history (ticket_id, from_status, to_status, note, created_by, branch_id)
      VALUES (?, 'delivered', 'refunded', ?, ?, ?)
    `).run(ticket.id, sanitizeNotes(reason), a.username, rb._branch());

    // تحصيل الكشف اللي كان نازل على التذكرة بيتنقل على باقي تذاكر العميل.
    allocations.releaseTicketAllocations(rb.conn, ticket.id, a.username);

    if (ticket.client_id) {
      const fraction = net > 0 ? Math.min(1, refundAmount / net) : 1;
      loyalty.reverseForSaleRef(rb.conn, {
        refType: 'repair_ticket', refId: ticket.id, fraction,
        note: `عكس نقاط - مرتجع تذكرة ${ticket.ticket_no || ticket.id}`,
        userId: a.userId, username: a.username,
      });
      if (fraction >= 0.999) {
        loyalty.restoreRedeemedForRef(rb.conn, {
          refType: 'repair_ticket', refId: ticket.id,
          note: `إرجاع نقاط مستبدلة - مرتجع تذكرة ${ticket.ticket_no || ticket.id}`,
          userId: a.userId, username: a.username,
        });
      }
    }

    if (cashRefund > 0) {
      rb.conn.prepare(`
        INSERT INTO repair_payments (ticket_id, kind, amount, method, wallet_type, wallet_id, note, created_by, branch_id)
        VALUES (?, 'refund', ?, ?, ?, ?, ?, ?, ?)
      `).run(ticket.id, cashRefund, wallet.walletType, wallet.walletType, wallet.walletId,
        `مرتجع بعد التسليم - ${sanitizeNotes(reason)}`, a.username, rb._branch());
    }

    const consumed = rb.conn.prepare(`
      SELECT rtp.*, rp.name AS part_name, rp.branch_id AS part_branch_id
      FROM repair_ticket_parts rtp JOIN repair_parts rp ON rp.id = rtp.part_id
      WHERE rtp.ticket_id = ? AND rtp.status IN ('consumed', 'deducted')
    `).all(ticket.id);
    const consumedIds = new Set(consumed.map((c) => Number(c.id)));
    for (const pid of decisions.keys()) {
      if (!consumedIds.has(pid)) {
        throw new ValidationError('repairs', 'parts_decisions',
          'قرار لقطعة مش مستهلكة على التذكرة دي');
      }
    }
    for (const part of consumed) {
      if (part.part_branch_id != null && Number(part.part_branch_id) !== rb._branch()) {
        throw new ConflictError('repairs', `القطعة «${part.part_name}» تبع فرع تاني — المرتجع من جهاز فرعها`);
      }
      const decision = decisions.get(Number(part.id)) || 'return';
      if (decision === 'return') {
        rb.conn.prepare('UPDATE repair_parts SET qty = qty + ? WHERE id = ?').run(part.qty, part.part_id);
        rb.conn.prepare(
          "UPDATE repair_ticket_parts SET status = 'returned', updated_at = datetime('now','localtime') WHERE id = ?"
        ).run(part.id);
        rb.conn.prepare(`
          INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id)
          VALUES (?, ?, 'return', ?, ?, ?, ?)
        `).run(part.part_id, ticket.id, part.qty, part.unit_cost,
          `إرجاع قطعة عند المرتجع - تذكرة #${ticket.ticket_no}`, rb._branch());
        event(rb, ticket.id, 'part_returned',
          `إرجاع قطعة: ${part.part_name} - الكمية: ${part.qty}`, a);
      } else {
        rb.conn.prepare(
          "UPDATE repair_ticket_parts SET status = 'lost', updated_at = datetime('now','localtime') WHERE id = ?"
        ).run(part.id);
        rb.conn.prepare(`
          INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id)
          VALUES (?, ?, 'loss', ?, ?, ?, ?)
        `).run(part.part_id, ticket.id, part.qty, part.unit_cost,
          `خسارة قطعة عند المرتجع - تذكرة #${ticket.ticket_no}`, rb._branch());
        event(rb, ticket.id, 'part_loss',
          `خسارة قطعة: ${part.part_name} - الكمية: ${part.qty} (لم ترجع للمخزون)`, a);
      }
    }

    reverseCommissionForRefund(rb, ticket, reason, a);
    if (ticket.assigned_tech_id) {
      const delYm = String(ticket.delivered_at || ticket.updated_at || '').slice(0, 7);
      reevaluateTargetReward(rb, ticket.assigned_tech_id, delYm);
    }

    event(rb, ticket.id, 'status_change', `مرتجع بعد التسليم - ${sanitizeNotes(reason)}`, a);
    const walletLabel = wallet.walletType === 'cash' ? 'الكاش'
      : wallet.walletType === 'mobile_wallet' ? 'المحفظة الإلكترونية' : 'البنك';
    const refundParts = [];
    if (cashRefund > 0) refundParts.push(`استرداد ${cashRefund.toFixed(rb._dp())} ج.م عبر ${walletLabel}`);
    if (debtCancelled > 0) {
      refundParts.push(`إلغاء ${debtCancelled.toFixed(rb._dp())} ج.م من حساب العميل (آجل غير مدفوع)`);
    }
    event(rb, ticket.id, 'payment_refund',
      `${refundParts.join(' + ') || 'مرتجع بدون مبالغ'} - السبب: ${sanitizeNotes(reason)}`, a);
    rb._syncRepairInvoice(ticket.id);
  });

  rb._audit('REPAIR_REFUNDED', {
    ticket_id: Number(ticket.id), refund_amount: refundAmount,
    cash_refund: cashRefund, debt_cancelled: debtCancelled,
    wallet_type: wallet.walletType, wallet_id: wallet.walletId, reason,
  }, a.userId);
  return {
    ok: true, message: 'تم المرتجع بنجاح',
    cash_refund: cashRefund, debt_cancelled: debtCancelled,
  };
}

/**
 * عكس عمولة الفني عند المرتجع (db.js:39200): المعلّقة تُعلَّم reversed
 * (لا تُحذف — بخلاف إلغاء التذكرة)، والمحجوزة لراتب معلّق تنقص منه،
 * والمصروفة تُعكس بقيد سالب يخصم من الراتب الجاي.
 */
function reverseCommissionForRefund(rb, ticket, reason, a) {
  const orig = rb.conn.prepare(`
    SELECT * FROM technician_commissions
    WHERE ${rb._own('')} AND ticket_id = ? AND entry_type = 'commission' AND status != 'reversed'
    ORDER BY id LIMIT 1
  `).get(ticket.id);
  if (!orig) return;
  const amt = Number(orig.commission_amount) || 0;
  let clawback = orig.status === 'paid';
  if (!clawback && orig.applied_salary_id) {
    const sal = rb.conn.prepare(
      'SELECT id, payment_status FROM employee_salaries WHERE id = ?'
    ).get(orig.applied_salary_id);
    if (sal && sal.payment_status === 'pending' && amt !== 0) {
      rb.conn.prepare(`
        UPDATE employee_salaries
        SET repair_commission = MAX(0, COALESCE(repair_commission,0) - ?),
            net_salary = MAX(0, net_salary - ?)
        WHERE id = ?
      `).run(amt, amt, sal.id);
    } else if (sal && sal.payment_status === 'paid') {
      clawback = true;
    }
  }
  if (clawback) {
    rb.conn.prepare(`
      INSERT INTO technician_commissions
        (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base,
         commission_pct, commission_amount, entry_type, status, note, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reversal', 'pending', ?, ?)
    `).run(orig.employee_id, orig.employee_name, ticket.id, orig.ticket_no,
      -(orig.ticket_cost || 0), -(orig.commission_base || 0), orig.commission_pct, -amt,
      `عكس عمولة مدفوعة - مرتجع تذكرة ${orig.ticket_no}: ${sanitizeNotes(reason)}`, rb._branch());
  }
  rb.conn.prepare(
    "UPDATE technician_commissions SET status = 'reversed', note = COALESCE(note,'') || ' | عُكست بالمرتجع: ' || ? WHERE id = ?"
  ).run(sanitizeNotes(reason), orig.id);
  event(rb, ticket.id, 'commission_reversed',
    `عكس عمولة الفني ${orig.employee_name}: ${amt.toFixed(rb._dp())} ج.م${orig.status === 'paid' ? ' (كانت مصروفة — هتتخصم من الراتب الجاي)' : ''}`, a);
}

/**
 * إعادة تقييم مكافأة تارجت الصيانة بعد مرتجع (db.js:1256): العدد نزل
 * تحت التارجت → المعلّقة تتشال (مع تنقيص راتبها المعلّق) والمصروفة
 * تُعكس بقيد سالب. حوافز فوق التارجت تفضل كما هي (تبسيط الأصل الموثق).
 */
function reevaluateTargetReward(rb, employeeId, ym) {
  if (!employeeId || !/^\d{4}-\d{2}$/.test(String(ym || ''))) return;
  const emp = rb.conn.prepare(
    'SELECT repair_incentive_mode, repair_target_count FROM employees WHERE id = ?'
  ).get(employeeId);
  if (!emp || emp.repair_incentive_mode !== 'target' || !(emp.repair_target_count > 0)) return;
  const n = rb.conn.prepare(`
    SELECT COUNT(*) AS c FROM repair_tickets
    WHERE ${rb._own('')} AND assigned_tech_id = ? AND status = 'delivered'
      AND strftime('%Y-%m', COALESCE(delivered_at, updated_at)) = ?
  `).get(employeeId, ym).c;
  if (n >= emp.repair_target_count) return;
  const reward = rb.conn.prepare(`
    SELECT * FROM technician_commissions
    WHERE ${rb._own('')} AND employee_id = ? AND entry_type = 'target_reward'
      AND status != 'reversed' AND strftime('%Y-%m', created_at) = ?
  `).get(employeeId, ym);
  if (!reward) return;
  if (reward.status === 'pending') {
    if (reward.applied_salary_id) {
      const sal = rb.conn.prepare(
        'SELECT id, payment_status FROM employee_salaries WHERE id = ?'
      ).get(reward.applied_salary_id);
      const amt = Number(reward.commission_amount) || 0;
      if (sal && sal.payment_status === 'pending' && amt !== 0) {
        rb.conn.prepare(`
          UPDATE employee_salaries
          SET repair_commission = MAX(0, COALESCE(repair_commission,0) - ?),
              net_salary = MAX(0, net_salary - ?)
          WHERE id = ?
        `).run(amt, amt, sal.id);
      }
    }
    rb.conn.prepare('DELETE FROM technician_commissions WHERE id = ?').run(reward.id);
  } else if (reward.status === 'paid') {
    rb.conn.prepare(`
      INSERT INTO technician_commissions
        (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base,
         commission_pct, commission_amount, entry_type, status, note, branch_id)
      VALUES (?, ?, NULL, NULL, 0, 0, 0, ?, 'reversal', 'pending', ?, ?)
    `).run(reward.employee_id, reward.employee_name,
      -(Number(reward.commission_amount) || 0),
      `عكس مكافأة تارجت ${ym} — العدد نزل تحت التارجت بعد مرتجع`, rb._branch());
    rb.conn.prepare(
      "UPDATE technician_commissions SET status = 'reversed', note = COALESCE(note,'') || ' | عُكست: العدد نزل تحت التارجت' WHERE id = ?"
    ).run(reward.id);
  }
}

module.exports = {
  createAdjustment,
  generateInvoice,
  cancelPart,
  setPartPrice,
  markPartDamaged,
  setDamageCharge,
  redeemLoyalty,
  editPayment,
  refundTicket,
};
