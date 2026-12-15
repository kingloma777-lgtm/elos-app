// ═══════════════════════════════════════════════════════════════════
// 💰 مسحوب الشريك الشهري الثابت — تحت حساب الأرباح (Migration 180)
// ───────────────────────────────────────────────────────────────────
// الشريك بياخد مبلغ ثابت كل شهر في يوم معيّن (partners.monthly_draw_*).
// السيستم بيفكّر (الرئيسية + صفحة الشركاء) والصرف بإيد المستخدم (المحفظة
// والتأكيد) — مفيش فلوس بتطلع من الخزنة لوحدها.
// المسحوب = صف withdrawal في partner_transactions بـdraw_month، وعند توزيع
// الأرباح بيتخصم من نصيب الشريك:
//     الصافي = النصيب − مسحوبات تحت الحساب (لحد شهر التوزيع) − المرحّل
// والصافي السالب (المسحوبات أكبر من النصيب) بيترحّل على التوزيع اللي بعده
// (قرار أسامة 2026-10-16) — net_payable السالب نفسه هو الدين المرحّل.
// ═══════════════════════════════════════════════════════════════════
'use strict';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

function monthOf(d) {
  const dt = d || new Date();
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}
function isMonth(m) { return MONTH_RE.test(String(m || '')); }

// يوم الصرف الفعلي في الشهر — 31 في شهر 30 يوم (أو فبراير) = آخر يوم فيه
function dueDayIn(month, day) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return Math.min(Math.max(1, parseInt(day, 10) || 1), last);
}

/** المسحوبات المستحقة النهارده ولسه ماتصرفتش (شهر النهارده بس) */
function dueDraws(db, today) {
  const now = today || new Date();
  const month = monthOf(now);
  const rows = db.prepare(`
    SELECT id, name, monthly_draw_amount AS amount, monthly_draw_day AS day
    FROM partners
    WHERE COALESCE(monthly_draw_enabled, 0) = 1 AND COALESCE(monthly_draw_amount, 0) > 0
      AND COALESCE(status, 'active') = 'active'
  `).all();
  const drawn = db.prepare(`
    SELECT 1 FROM partner_transactions WHERE partner_id = ? AND draw_month = ? LIMIT 1
  `);
  return rows
    .map(p => {
      const d = dueDayIn(month, p.day);
      return { partner_id: p.id, name: p.name, amount: r2(p.amount), day: Number(p.day) || 1,
               month, due_date: `${month}-${String(d).padStart(2, '0')}`, due: now.getDate() >= d };
    })
    .filter(x => x.due && !drawn.get(x.partner_id, month));
}

/** مسحوبات تحت الحساب اللي لسه ماتخصمتش من توزيع — لحد شهر معيّن */
function unsettledDraws(db, partnerId, uptoMonth) {
  return db.prepare(`
    SELECT id, amount, draw_month, created_at FROM partner_transactions
    WHERE partner_id = ? AND type = 'withdrawal' AND draw_month IS NOT NULL
      AND settled_distribution_id IS NULL AND draw_month <= ?
    ORDER BY draw_month, id
  `).all(partnerId, uptoMonth);
}

/** الدين المرحّل من آخر توزيع قبل الشهر ده (صافي سالب) */
function carryIn(db, partnerId, month) {
  const prev = db.prepare(`
    SELECT net_payable FROM partner_profit_distributions
    WHERE partner_id = ? AND month < ? AND status <> 'cancelled' AND net_payable IS NOT NULL
    ORDER BY month DESC, id DESC LIMIT 1
  `).get(partnerId, month);
  return prev && Number(prev.net_payable) < 0 ? r2(-prev.net_payable) : 0;
}

/** النصيب ← الخصم ← الصافي (للمعاينة والتأكيد بنفس الحساب) */
function settlementFor(db, partnerId, month, totalShare) {
  const draws = unsettledDraws(db, partnerId, month);
  const drawsDeducted = r2(draws.reduce((s, d) => s + (Number(d.amount) || 0), 0));
  const carry = carryIn(db, partnerId, month);
  return {
    draws_deducted: drawsDeducted,
    draws_count: draws.length,
    carry_in: carry,
    net_payable: r2((Number(totalShare) || 0) - drawsDeducted - carry),
    draw_ids: draws.map(d => d.id),
  };
}

module.exports = { MONTH_RE, monthOf, isMonth, dueDayIn, dueDraws, unsettledDraws, carryIn, settlementFor };

