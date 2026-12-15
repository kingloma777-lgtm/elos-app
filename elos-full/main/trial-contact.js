// ═══════════════════════════════════════════════════════════════════
// 📱 رقم واتساب صاحب المحل — بيتكتب في شاشة بدء التجربة المجانية (إجباري)
// ───────────────────────────────────────────────────────────────────
// التجربة بتبدأ من غير ما العميل يكلم حد، ففريق المبيعات ماكانش بيعرف مين بدأ.
// الرقم بيتبعت مع trial-claim لسيرفر التراخيص (license.js) وهو بيبلّغ بيه الـCRM:
// عميل عندنا → التجربة تتربط بملفه؛ رقم جديد → ليد جديد.
//
// بيتحفظ في ملف صغير جنب ملفات الترخيص (مش في الداتابيز): لازم يتقري عند الإقلاع
// (main/windows.js) قبل ما الداتابيز تتفتح — عشان تجربة بدأت أوفلاين تبعت الرقم مع
// أول اتصال (refreshTrialTelemetry).
// ═══════════════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const country = require('../renderer/js/country.js');

const FILE_NAME = 'trial-contact.json';
const ERR_EMPTY = 'اكتب رقم الواتساب بتاعك عشان نبدأ التجربة';
const ERR_INVALID = 'الرقم ده مش مظبوط — اكتب رقم واتساب صحيح (ولو برّه مصر اكتبه بكود الدولة وقبله +)';

/**
 * @param {string} raw الرقم زي ما العميل كتبه
 * @returns {{ok:boolean, e164:string|null, error:string|null}} e164 = دولي من غير +
 */
function parseTrialPhone(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) return { ok: false, e164: null, error: ERR_EMPTY };

  // مصر محلي/دولي + الخليج — نفس مصدر التحقق بتاع أرقام العملاء
  const v = country.validatePhone(text);
  if (v.valid && v.e164) return { ok: true, e164: v.e164, error: null };

  // أي دولة تانية: لازم يتكتب دولي (+ أو 00) — مانمنعش عميل من بلد مش في القايمة
  const intl = /^\s*(\+|00)/.test(text);
  const digits = String(v.value || '').replace(/\D/g, '');
  if (intl && digits.length >= 9 && digits.length <= 15) return { ok: true, e164: digits, error: null };

  return { ok: false, e164: null, error: ERR_INVALID };
}

function filePath(dataPath) {
  return path.join(dataPath, FILE_NAME);
}

/** بيحفظ الرقم (دولي من غير +). مابيرميش — فشل الحفظ مايوقّفش بدء التجربة. */
function save(dataPath, e164) {
  try {
    if (!dataPath || !e164) return false;
    fs.writeFileSync(filePath(dataPath), JSON.stringify({ phone: String(e164), savedAt: new Date().toISOString() }), 'utf8');
    return true;
  } catch (_) { return false; }
}

/** الرقم المحفوظ أو null. مابيرميش. */
function read(dataPath) {
  try {
    if (!dataPath) return null;
    const o = JSON.parse(fs.readFileSync(filePath(dataPath), 'utf8'));
    return o && /^\d{9,15}$/.test(String(o.phone || '')) ? String(o.phone) : null;
  } catch (_) { return null; }
}

module.exports = { parseTrialPhone, save, read, FILE_NAME };

