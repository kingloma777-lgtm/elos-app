'use strict';

/**
 * 🔧 مساعدات تذاكر الصيانة المشتركة — منقولة حرفًا من `D:\elos-full\db.js`.
 *
 * كل حاجة هنا كانت **داخل** دالة `createElosDb` في الأصل (كلوزر على `db`)،
 * فمكانها الطبيعي هنا: مساعدات صغيرة بيستخدمها أكتر من راوت. لو نسخناها في
 * كل شريحة كان أي تصحيح في واحدة يخلّي التانيتين تختلفا — وده بالظبط اللي
 * حصل في الأصل مع «نافذة الشفت» اللي كانت مكتوبة أربع مرات.
 *
 * الأصل:
 *   repairScanCode                 db.js:135
 *   repairPublicToken              db.js:141
 *   branchToken / branchSegment    db.js:233 · 237
 *   warrantyDaysOf                 db.js:833
 *   repairTicketPrefix             db.js:891
 *   defaultRepairWarrantyDays      db.js:840
 *   generateRepairTicketNo         db.js:33615
 *   generateAdjustmentTicketNo     db.js:33635
 *   sanitizeTicketAttachments      db.js:34595
 *   repairShiftSince               db.js:37971
 *   repairShiftPayoutWhere         db.js:37986
 *   repairShiftPayoutTotals        db.js:37991
 *
 * ⚠️ الاختلاف الوحيد عن الأصل: كل دالة بتاخد `db` (أو `conn`) صراحةً بدل
 *    ما تكون كلوزر. مفيش أي فرق في النتيجة أو في شكل الاستعلام.
 */

const crypto = require('node:crypto');
const { ValidationError } = require('./errors');
const { currentBranchId, readSetting } = require('./settings');
const { roundMoney, moneyDp } = require('./money');

// ═══════════════════════════════════════════════════════════════════
// 🏷️ كود مسح تذكرة الصيانة (scan_code) — db.js:135
// ═══════════════════════════════════════════════════════════════════
// الكود الكانوني اللي بيتطبع في الباركود على إيصال الاستلام والملصق
// والشاشة = أرقام رقم التذكرة. السبب: مولّد الباركود (BarcodeService)
// بيشيل أي حرف قبل ما يرسم الخطوط، فأي كود فيه حروف (RP000123 /
// R-202608-000012) بيتشفّر ناقص ومابيطابقش اللي متخزّن. الأرقام فقط =
// اللي بيتشفّر فعلاً = اللي بندوّر بيه.
function repairScanCode(ticketNo) {
  return String(ticketNo || '').replace(/[^0-9]/g, '');
}

// 🔗 توكن صفحة متابعة الصيانة (Migration 170) — 12 حرف من أبجدية بدون
//    0/O/1/I عشان يتكتب من غير لبس لو العميل قراه بدل ما يمسح الـQR.
function repairPublicToken() {
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i += 1) out += ALPHA[b[i] % 32];
  return out;
}

// ═══════════════════════════════════════════════════════════════════
// 🏢 مقطع الفرع في الأرقام النصّية — db.js:233
// ═══════════════════════════════════════════════════════════════════
function branchToken(id) {
  return `B${String(id).padStart(2, '0')}`;
}

function branchSegment(db) {
  const id = currentBranchId(db);
  return id === 1 ? '' : `${branchToken(id)}-`;
}

/** `R-B02-202612-` — db.js:891 */
function repairTicketPrefix(kind, when, db) {
  const d = when || new Date();
  const ym = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`;
  return `${kind}-${branchSegment(db)}${ym}-`;
}

// ═══════════════════════════════════════════════════════════════════
// 📅 مدة الضمان — db.js:833 · 840
// ═══════════════════════════════════════════════════════════════════
function warrantyDaysOf(v, msg) {
  if (v === null || v === undefined || v === '') return null;
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n < 0 || n > 3650) {
    throw new ValidationError('repairs', 'input', msg || 'مدة الضمان غير صحيحة');
  }
  return n;
}

/** الافتراضي من الإعدادات (repairWarrantyDays) — للي بيسلّم من غير ما يبعت مدة. */
function defaultRepairWarrantyDays() {
  const n = parseInt(readSetting('repairWarrantyDays') || '0', 10);
  return Number.isFinite(n) && n > 0 && n <= 3650 ? n : 0;
}

// ═══════════════════════════════════════════════════════════════════
// 🔢 توليد أرقام التذاكر — db.js:33615 · 33635
// ═══════════════════════════════════════════════════════════════════
/**
 * ⚠️ `ownBranchOnly` هنا **بقصد**: أرقام التذاكر متفرّعة (البادئة نفسها فيها
 *    مقطع الفرع)، فالفرع بيعدّ أرقامه هو. عكس مولّد الباركود في `POST /repairs`
 *    اللي بيتعمّد يكون على مستوى الشركة (فهرس فريد عام).
 */
function _nextRepairNo(conn, kind) {
  const monthPrefix = repairTicketPrefix(kind, undefined, conn);
  const branchId = currentBranchId();
  const maxTicket = conn.prepare(`
    SELECT ticket_no FROM repair_tickets
    WHERE branch_id = ? AND ticket_no LIKE ?
    ORDER BY ticket_no DESC
    LIMIT 1
  `).get(branchId, `${monthPrefix}%`);

  let nextNumber = 1;
  if (maxTicket) {
    const numberPart = maxTicket.ticket_no.slice(monthPrefix.length);
    const lastNum = parseInt(numberPart, 10);
    if (!Number.isNaN(lastNum)) nextNumber = lastNum + 1;
  }
  return monthPrefix + String(nextNumber).padStart(6, '0');
}

function generateRepairTicketNo(conn) {
  return _nextRepairNo(conn, 'R');
}

function generateAdjustmentTicketNo(conn) {
  return _nextRepairNo(conn, 'ADJ');
}

// ═══════════════════════════════════════════════════════════════════
// 📎 صور التذكرة — db.js:34595
// ═══════════════════════════════════════════════════════════════════
const ATTACH_MAX_ITEMS = 6;
const ATTACH_MAX_ITEM_CHARS = 2_000_000; // ≈ 1.5MB بعد الضغط
const ATTACH_MAX_TOTAL_CHARS = 8_000_000; // ≈ 6MB
const ATTACH_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;

function sanitizeTicketAttachments(raw) {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new ValidationError('repairs', 'input', 'صيغة الصور غير صحيحة');
  if (raw.length === 0) return null;
  if (raw.length > ATTACH_MAX_ITEMS) {
    throw new ValidationError('repairs', 'input', `الحد الأقصى ${ATTACH_MAX_ITEMS} صور للتذكرة`);
  }
  let total = 0;
  for (const item of raw) {
    if (typeof item !== 'string' || !ATTACH_RE.test(item)) {
      throw new ValidationError('repairs', 'input', 'فيه ملف مش صورة صالحة (JPEG/PNG/WebP)');
    }
    if (item.length > ATTACH_MAX_ITEM_CHARS) {
      throw new ValidationError('repairs', 'input', 'فيه صورة أكبر من الحد المسموح (~1.5MB بعد الضغط)');
    }
    total += item.length;
  }
  if (total > ATTACH_MAX_TOTAL_CHARS) {
    throw new ValidationError('repairs', 'input', 'إجمالي حجم الصور أكبر من الحد المسموح (~6MB)');
  }
  return JSON.stringify(raw);
}

// ═══════════════════════════════════════════════════════════════════
// 🪟 نافذة شفت الصيانة — db.js:37971
// ═══════════════════════════════════════════════════════════════════
// «الشفت» = من آخر تقفيل صيانة **مش متفتح تاني** لحد الآن. نفس التعريف في
// `repairs/stats` و`repairs/shift-details` و`repairs/close-day` و
// `repairs/shift-cash` — ولهذا هو هنا مرة واحدة.
function repairShiftSince(conn) {
  try {
    const last = conn.prepare(`
      SELECT closed_at FROM repair_day_closings
      WHERE branch_id = ? AND (reopened_at IS NULL OR reopened_at = '')
      ORDER BY closed_at DESC LIMIT 1
    `).get(currentBranchId(conn));
    return last ? last.closed_at : null;
  } catch (_e) {
    return null; // الجدول لسه ماتعملش = مفيش تقفيلات
  }
}

/**
 * 🧾 صفوف الخزنة اللي طالعة من درج الصيانة (أو داخلة له كتمويل): مصروف صيانة
 *    وعمولة فني وتمويل (reference_type='repair_shift')، وراتب من الدرج وسداد
 *    مورد من اليومية (ليهم reference_type مسارهم الأصلي — salary/supplier_payment —
 *    فبيتعرفوا بالـsub_type).
 * دالة مش ثابت: `supplierPaymentTx` بتنده `repairShiftCashAvailable` قبل ما
 * السطر ده يتنفّذ في الأصل — وهنا الترتيب مش محفوظ، فالثابت الزمني أأمن.
 */
function repairShiftPayoutWhere() {
  return "(reference_type = 'repair_shift' OR sub_type IN ('repair_shift_salary', 'repair_shift_supplier_payment'))";
}

/** تصنيف صرف اليومية — نفس القسمة في المعاينة والتقفيل وتفاصيل الشفت. */
function repairShiftPayoutTotals(rows) {
  const sum = (pred) => rows.filter(pred).reduce((s, x) => s + (Number(x.amount) || 0), 0);
  return {
    expenses: sum((x) => !['repair_tech_commission', 'repair_shift_fund', 'repair_shift_supplier_payment'].includes(x.sub_type)),
    commissions: sum((x) => x.sub_type === 'repair_tech_commission'),
    funds: sum((x) => x.sub_type === 'repair_shift_fund'),
    supplierPayments: sum((x) => x.sub_type === 'repair_shift_supplier_payment'),
  };
}

// ═══════════════════════════════════════════════════════════════════
// 💵 تعبير التكلفة بعد الخصم — db.js:33754 (`EFFECTIVE_COST`)
// ═══════════════════════════════════════════════════════════════════
// نفس تعبير `ticketNetSQL` في `repair-allocations.js` بالحرف — لكن مكتوب
// هنا مستقلًا لأنه يُستخدم على `rt` في استعلامات الشفت والتقفيل، والاعتماد
// على دالة أخرى كان هيخلّي أي تغيير فيها يغيّر أرقام التقفيل بصمت.
function effectiveCostSQL(A) {
  return `(CASE
      WHEN ${A}.discount_type = 'percentage' AND COALESCE(${A}.discount_value, 0) > 0
        THEN COALESCE(${A}.total_cost, ${A}.package_price, 0) * (1 - MIN(${A}.discount_value, 100) / 100.0)
      WHEN ${A}.discount_type = 'fixed' AND COALESCE(${A}.discount_value, 0) > 0
        THEN MAX(0, COALESCE(${A}.total_cost, ${A}.package_price, 0) - ${A}.discount_value)
      ELSE COALESCE(${A}.total_cost, ${A}.package_price, 0)
    END)`;
}

/** المدقّق المالي — `roundMoney` عندنا يطلب `dp` صراحةً (قاعدة المشروع). */
function money(conn, v) {
  return roundMoney(Number(v) || 0, moneyDp(conn));
}

// ═══════════════════════════════════════════════════════════════════
// 🔒 قفل فترة الصيانة — `db/middleware.js:958` · 988
// ═══════════════════════════════════════════════════════════════════
// ⚠️ قفل صريح على **فرع الجهاز** (`currentBranchId`) ما لم يُطلب غيره:
//    الإدارة لو بصّت على «كل الفروع» ما يصحّش القفل يتحسب من فرع تاني.
function isRepairPeriodClosed(conn, datetime) {
  try {
    if (!datetime) return false;
    const closing = conn.prepare(`
      SELECT id FROM repair_day_closings
      WHERE closed_at >= ? AND (reopened_at IS NULL OR reopened_at = '')
        AND branch_id = ?
      LIMIT 1
    `).get(datetime, currentBranchId(conn));
    return !!closing;
  } catch (_e) {
    return false;
  }
}

function isRepairDayClosed(conn, date) {
  try {
    const closing = conn.prepare(`
      SELECT id FROM repair_day_closings
      WHERE closing_date = ? AND (reopened_at IS NULL OR reopened_at = '')
        AND branch_id = ?
    `).get(date, currentBranchId(conn));
    return !!closing;
  } catch (_e) {
    return false;
  }
}

const REPAIR_LOCK_MESSAGE = 'فترة الصيانة اللي فيها التذكرة دي مقفولة، فالتعديل عليها هيخالف ' +
  'أرقام التقفيلة. البدائل: لزيادة المبلغ اعمل «تذكرة تعديل» ' +
  '(بتتسجّل بتاريخ النهاردة وبتشيل الفرق بس) · ولرد فلوس للعميل ' +
  'سجّل «استرداد» من التذكرة · ولو التقفيلة نفسها فيها غلط، ' +
  'الأدمن يقدر يعيد فتح اليوم.';

/**
 * بيرجّع رسالة الرفض أو null. المدير معفى (لأنه الوحيد اللي يقدر يعيد فتح اليوم).
 * التذاكر غير النهائية مفتوحة دائمًا.
 */
function checkRepairTicketLock(conn, ticket, actor) {
  if (actor && String(actor.role) === 'admin') return null;
  if (!['delivered', 'cancelled', 'canceled'].includes(ticket && ticket.status)) return null;
  const ticketDatetime = (ticket && (ticket.delivered_at || ticket.created_at)) || null;
  return ticketDatetime && isRepairPeriodClosed(conn, ticketDatetime) ? REPAIR_LOCK_MESSAGE : null;
}

// ═══════════════════════════════════════════════════════════════════
// 👷 خصم القطعة التالفة على الفني — db.js:577 · 585 · 610 · 619
// ═══════════════════════════════════════════════════════════════════
/** حالة الخصم: pending (يتشال) · reserved (محجوز لراتب لسه ما اتصرفش) · applied (اتخصم من راتب اتصرف) */
function deductionState(d) {
  if (!d) return null;
  if (d.status === 'applied') return 'applied';
  if (d.applied_salary_id) return 'reserved';
  return 'pending';
}

/** فني التذكرة كموظف ينفع يتخصم عليه — نفس ربط العمولة: الـID الأول والاسم احتياطي */
function resolveTicketTechForCharge(conn, ticket) {
  const name = ticket && ticket.assigned_tech_name ? String(ticket.assigned_tech_name).trim() : '';
  const no = (code, message, extra = {}) => ({ available: false, employee_id: null, employee_name: extra.employee_name || name || null, reason: code, message });
  if (!ticket) return no('no_ticket', 'التذكرة غير موجودة');
  const my = Number(currentBranchId(conn));
  if (ticket.branch_id != null && Number(ticket.branch_id) !== my) {
    return no('ticket_other_branch', 'التذكرة دي تبع فرع تاني — الخصم على الفني من جهاز الفرع بتاعها');
  }
  if (!ticket.assigned_tech_id && !name) return no('no_tech', 'التذكرة مفيش عليها فني معيّن — عيّن الفني الأول أو احسبها هالك عادي');
  let emp = ticket.assigned_tech_id
    ? conn.prepare('SELECT id, name, status, branch_id FROM employees WHERE id = ?').get(ticket.assigned_tech_id)
    : null;
  if (!emp && name) {
    emp = conn.prepare(`SELECT id, name, status, branch_id FROM employees
      WHERE branch_id = ? AND TRIM(name) = TRIM(?) COLLATE NOCASE AND status = 'active'`).get(my, name);
  }
  if (!emp) return no('tech_not_employee', `الفني «${name || ticket.assigned_tech_id}» مش مربوط بموظف — مينفعش يتخصم عليه`);
  if (emp.status !== 'active') return no('tech_inactive', `الموظف «${emp.name}» مش نشط — مينفعش يتخصم عليه`, { employee_name: emp.name });
  if (emp.branch_id != null && Number(emp.branch_id) !== my) {
    return no('tech_other_branch', `الموظف «${emp.name}» تبع فرع تاني — مينفعش يتخصم عليه من الجهاز ده`, { employee_name: emp.name });
  }
  return { available: true, employee_id: emp.id, employee_name: emp.name, reason: null, message: null };
}

/** الخصم المربوط بصف قطعة التذكرة (أو null) */
function damagedPartDeduction(conn, ticketPartId) {
  return conn.prepare(`
    SELECT d.id, d.employee_id, d.amount, d.status, d.applied_salary_id, d.applied_at, d.created_at, d.created_by,
           e.name AS employee_name
    FROM employee_deductions d LEFT JOIN employees e ON e.id = d.employee_id
    WHERE d.repair_ticket_part_id = ?`).get(ticketPartId) || null;
}

/** شكل الخصم في الردود */
function damageChargeView(d) {
  if (!d) return null;
  const state = deductionState(d);
  return {
    deduction_id: d.id, employee_id: d.employee_id, employee_name: d.employee_name || null,
    amount: d.amount, status: state, can_undo: state === 'pending',
    applied_at: d.applied_at || null, created_at: d.created_at || null,
  };
}

module.exports = {
  deductionState,
  resolveTicketTechForCharge,
  damagedPartDeduction,
  damageChargeView,
  repairScanCode,
  repairPublicToken,
  branchToken,
  branchSegment,
  repairTicketPrefix,
  warrantyDaysOf,
  defaultRepairWarrantyDays,
  generateRepairTicketNo,
  generateAdjustmentTicketNo,
  sanitizeTicketAttachments,
  ATTACH_MAX_ITEMS,
  repairShiftSince,
  repairShiftPayoutWhere,
  repairShiftPayoutTotals,
  effectiveCostSQL,
  money,
  isRepairPeriodClosed,
  isRepairDayClosed,
  checkRepairTicketLock,
  REPAIR_LOCK_MESSAGE,
};
