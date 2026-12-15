'use strict';

/**
 * ⏰ مواعيد الموظف والتأخير — حساب صافي بلا قاعدة بيانات (قابل للاختبار).
 *
 * المرجع: `D:\elos-full\db\lateness.js` — نقل حرفي. الحساب كله هنا، والكتابة
 * في `employees.js` (`_applyLatenessOnCheckIn`).
 *
 * على ملف الموظف: `shift_start` / `shift_end` (HH:MM)، `late_grace_minutes`
 * (فترة سماح)، `late_deduct_mode` و`late_deduct_value`:
 *   none        → مفيش خصم (بيتسجّل التأخير بس)
 *   per_minute  → القيمة × دقايق التأخير (من ميعاد الحضور، مش من بعد السماح)
 *   per_hour    → القيمة × كل ساعة تأخير (الساعة اللي بدأت بتتحسب)
 *   fixed       → مبلغ ثابت عن اليوم لو اتأخر أكتر من السماح
 *
 * جوّه فترة السماح: الحالة «حاضر» وبتتسجّل دقايق التأخير للمعلومة بس، بلا خصم.
 * بعد السماح: الحالة «متأخر» + خصم بالوضع المضبوط.
 */

const { roundMoney } = require('./money');

const MODES = Object.freeze(['none', 'per_minute', 'per_hour', 'fixed']);

function toMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

function normalizeMode(mode) {
  return MODES.includes(mode) ? mode : 'none';
}

/**
 * @param {object} emp {shift_start, shift_end, late_grace_minutes, late_deduct_mode, late_deduct_value}
 * @param {string} checkIn 'HH:MM'
 * @param {number} [dp] منازل العملة — تُمرَّر من المستدعي الذي يملك الاتصال.
 *   غيابها يعني 2 (منازل EGP) — القيمة التي كان الأصل يستخدمها قبل أن تصبح
 *   المنازل تابعة للدولة، وهي الافتراض الآمن لفارق دقائق التأخير.
 * @returns {{late_minutes:number, within_grace:boolean, is_late:boolean, deduction:number, mode:string}}
 */
function computeLateness(emp, checkIn, dp) {
  const start = toMinutes(emp && emp.shift_start);
  let at = toMinutes(checkIn);
  const out = {
    late_minutes: 0, within_grace: false, is_late: false, deduction: 0, mode: normalizeMode(emp && emp.late_deduct_mode),
  };
  if (start == null || at == null) return out;
  // 🌙 شفت بيعدّي نص الليل (22:00–06:00): حضور 01:00 بعد بداية الشفت مش قبلها —
  //    أي وقت لحد نهاية الشفت بيتحسب على اليوم التالي.
  const end = toMinutes(emp && emp.shift_end);
  if (end != null && end < start && at < start && at <= end) at += 24 * 60;
  const diff = at - start;
  if (diff <= 0) return out;
  out.late_minutes = diff;
  const grace = Math.max(0, Number(emp.late_grace_minutes) || 0);
  if (diff <= grace) { out.within_grace = true; return out; }
  out.is_late = true;
  const v = Math.max(0, Number(emp.late_deduct_value) || 0);
  let d = 0;
  if (out.mode === 'per_minute') d = diff * v;
  else if (out.mode === 'per_hour') d = Math.ceil(diff / 60) * v;
  else if (out.mode === 'fixed') d = v;
  out.deduction = roundMoney(d, Number.isInteger(dp) ? dp : 2);
  return out;
}

function fmtMinutes(min) {
  const m = Math.max(0, Number(min) || 0);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h && r) return `${h} ساعة و${r} دقيقة`;
  if (h) return `${h} ساعة`;
  return `${r} دقيقة`;
}

function deductionReason(emp, date, checkIn, late) {
  return `خصم تأخير ${fmtMinutes(late.late_minutes)} يوم ${date} — حضر ${checkIn} وميعاده ${emp.shift_start}`;
}

module.exports = {
  MODES, toMinutes, normalizeMode, computeLateness, fmtMinutes, deductionReason,
};
