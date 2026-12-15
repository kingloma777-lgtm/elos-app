// 🛡️ ضمان الصيانة في رسايل الواتساب والورق — دوال نقية (من غير DOM)
//
// المدة بقت تتحدد على التذكرة من الاستلام (repair_tickets.warranty_days):
//   NULL = لسه ماتحددش (وقت التسليم بياخد الافتراضي repairWarrantyDays)
//   0    = «من غير ضمان» قرار صريح
//   N>0  = ضمان N يوم بيبدأ من يوم التسليم
// قبل التسليم مفيش تاريخ انتهاء («N يوم من تاريخ التسليم») — تاريخ محسوب من
// النهارده كان بيطلع غلط على ورقة اتطبعت قبل التسليم.
//
// ونص {repair_result} (النتيجة + سبب «لم يتم»/«رفض» — Migration 189؛ الراوت
// في db.js بيستخدم نفس القاعدة)، وسلسلة الافتراضيات القديمة لقالب واتساب الصيانة (المحفوظ المطابق لها بالحرف
// بيترقّى للافتراضي الحالي). repairs.js و settings.js بيستخدموها،
// والتستات: tests/repair-warranty-text.test.js
(function (root) {
  'use strict';

  const CANCELLED = ['cancelled', 'canceled', 'refunded'];

  function isCancelled(t) {
    return !!(t && (t.cancel_pending || CANCELLED.includes(t.status)));
  }

  // المدة المتسجّلة على التذكرة فعلاً (مش الافتراضي) — null لو لسه ماتحددتش
  function storedWarrantyDays(t) {
    if (!t || t.warranty_days == null || t.warranty_days === '') return null;
    const n = parseInt(t.warranty_days, 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function localDate(s) {
    if (!s) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s));
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }

  function fmtDate(d) {
    if (!d) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
  }

  // نهاية الضمان لتذكرة متسلّمة: يوم التسليم (أو today لو مش متسجّل) + المدة
  function untilDate(t, days, today) {
    const base0 = today ? new Date(today) : new Date();
    base0.setHours(0, 0, 0, 0);
    const base = localDate(t && t.delivered_at) || base0;
    return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  }

  // {warranty} في رسالة الواتساب — من المدة المتسجّلة بس:
  //   > 0 ولسه ماتسلّمتش → «30 يوم من تاريخ التسليم»
  //   > 0 ومتسلّمة        → «30 يوم — حتى 16/12/2026»
  //   غير كده (أو ملغية) → '' (والسطر بيتشال من الرسالة)
  function waWarrantyText(t, today) {
    if (!t || isCancelled(t)) return '';
    const days = storedWarrantyDays(t);
    if (!days) return '';
    if (t.status !== 'delivered') return `${days} يوم من تاريخ التسليم`;
    return `${days} يوم — حتى ${fmtDate(untilDate(t, days, today))}`;
  }

  // «لو موجود»: أي سطر فيه متغيّر من دول بيتشال من القالب
  function dropTemplateLines(template, keys) {
    const ks = (keys || []).filter(Boolean);
    if (!ks.length) return String(template || '');
    return String(template || '').split('\n').filter(l => !ks.some(k => l.includes(k))).join('\n');
  }

  // ═══════════════ قالب واتساب الصيانة ═══════════════
  // الافتراضي الحالي نفسه في repairs.js (WA_DEFAULT_TEMPLATE_REPAIR / _SEWING) و
  // settings.js (WA_DEFAULT_TEMPLATE) — متثبّت في print-golden. هنا الافتراضيات
  // **القديمة** بس: المحفوظ المطابق لأي واحد فيهم بالحرف (يعني صاحبه عمره ما عدّله)
  // بياخد الافتراضي الحالي؛ أي قالب متخصص بيتساب زي ما هو.
  // افتراضي جديد؟ ضيف اللي كان قبله في آخر السلسلة (ومحل اترقّى قبل كده للحلقة
  // اللي قبلها بس ماحفظش، المحفوظ عنده لسه الأقدم — فكلهم بيفضلوا في السلسلة).
  const toSewing = (tpl) => String(tpl).replace('تحديث حالة جهازك:', 'تحديث حالة ماكينتك:').replace('📱 الجهاز:', '🧵 الماكينة:');

  //   1) الأول خالص: من غير النتيجة ولا الخصم
  const PREV_LEGACY = `السلام عليكم {customer_name}
من {company_name}

تحديث حالة جهازك:
📱 الجهاز: {device}
🔖 رقم التذكرة: {ticket_no}
📌 الحالة: {status}
💰 التكلفة: {total_cost} ج.م

شكراً لثقتكم 🙏`;
  //   2) قبل 2026-10-16: الخصم فوق و{total_cost} = بعد الخصم
  const PREV_DISCOUNT_ABOVE = `السلام عليكم {customer_name}
من {company_name}

تحديث حالة جهازك:
📱 الجهاز: {device}
🔖 رقم التذكرة: {ticket_no}
📌 الحالة: {status}
🔧 النتيجة: {repair_result}
🏷️ الخصم: {discount} ج.م
💰 التكلفة: {total_cost} ج.م

شكراً لثقتكم 🙏`;
  //   3) 2026-10-16 → 2026-11: التكلفة قبل الخصم + بعد الخصم، من غير سطر الضمان
  const PREV_NO_WARRANTY = `السلام عليكم {customer_name}
من {company_name}

تحديث حالة جهازك:
📱 الجهاز: {device}
🔖 رقم التذكرة: {ticket_no}
📌 الحالة: {status}
🔧 النتيجة: {repair_result}
💰 التكلفة: {total_cost} ج.م
🏷️ الخصم: {discount} ج.م
✅ بعد الخصم: {final_total} ج.م

شكراً لثقتكم 🙏`;

  const PREV_DEFAULTS = [PREV_LEGACY, PREV_DISCOUNT_ABOVE, PREV_NO_WARRANTY];
  // + نسخ الخياطة (كل حلقة بمسميات الماكينة)
  const ALL_PREV = PREV_DEFAULTS.concat(PREV_DEFAULTS.map(toSewing));

  function isPreviousDefault(tpl) {
    const s = String(tpl || '').trim();
    return !!s && ALL_PREV.some(p => p.trim() === s);
  }

  // القالب اللي يتبعت/يتعرض: المحفوظ، أو الافتراضي الحالي لو فاضي أو افتراضي قديم بالحرف
  function resolveTemplate(saved, currentDefault) {
    if (!saved || !String(saved).trim() || isPreviousDefault(saved)) return String(currentDefault || '');
    return String(saved);
  }

  // ═══════════════ نتيجة الصيانة + السبب ═══════════════
  // {repair_result} في الواتساب: القيمة اللي الفني اختارها بتغلب الاشتقاق من
  // الحالة. ومع «لم يتم التصليح» / «العميل رفض الإصلاح» السبب بيتلزق على نفس
  // القيمة («… — السبب: …») — من غير متغيّر جديد، فكل قالب (افتراضي أو متعدّل)
  // بيطلّعه لوحده. من غير سبب = نفس النص القديم بالحرف.
  // الراوت (db.js) بيستخدم resultTakesReason/cleanResultReason عشان القاعدة واحدة.
  const REPAIR_RESULT_LABEL = {
    repaired: 'تم التصليح',
    not_repaired: 'لم يتم التصليح',
    // 🙅 العميل رفض الإصلاح: الجهاز اتفحص واتقال له السعر ورفض. ده **مش**
    //    «لم يتم التصليح» — الأول قرار العميل والتاني عجز عن الإصلاح.
    refused: 'العميل رفض الإصلاح',
  };
  const REASON_RESULTS = ['not_repaired', 'refused'];
  const RESULT_REASON_MAX = 200;

  // الاشتقاق القديم — الافتراضي لما الفني مايحددش نتيجة (repair_result = NULL)
  function derivedRepairResult(t) {
    if (isCancelled(t)) return 'لم يتم التصليح';
    return t && ['ready', 'delivered'].includes(t.status) ? 'تم التصليح' : 'جاري التصليح';
  }

  function resultTakesReason(result) {
    return REASON_RESULTS.includes(result);
  }

  // سطر واحد، من غير مسافات زيادة، 200 حرف بالكتير ('' لو فاضي)
  function cleanResultReason(raw) {
    if (raw == null) return '';
    let s = String(raw).replace(/\s+/g, ' ').trim();
    if (s.length > RESULT_REASON_MAX) {
      s = s.slice(0, RESULT_REASON_MAX).replace(/[\uD800-\uDBFF]$/, '').trim();
    }
    return s;
  }

  // اسم خانة السبب حسب النتيجة
  function resultReasonLabel(result) {
    return result === 'refused' ? 'سبب الرفض' : 'سبب عدم التصليح';
  }

  // قيمة {repair_result}: «لم يتم التصليح — السبب: …» أو النص القديم بالحرف.
  // السبب بيتقري بس مع نتيجة صريحة بتاخد سبب — سبب قديم على «تلقائي» أو
  // «تم التصليح» بيتجاهل.
  function repairResultText(t) {
    if (!t) return '';
    const label = REPAIR_RESULT_LABEL[t.repair_result];
    if (!label) return derivedRepairResult(t);
    const reason = resultTakesReason(t.repair_result) ? cleanResultReason(t.repair_result_reason) : '';
    return reason ? `${label} — السبب: ${reason}` : label;
  }

  const api = {
    isCancelled, storedWarrantyDays, localDate, fmtDate, untilDate,
    waWarrantyText, dropTemplateLines,
    toSewing, PREV_DEFAULTS, isPreviousDefault, resolveTemplate,
    REPAIR_RESULT_LABEL, REASON_RESULTS, RESULT_REASON_MAX,
    derivedRepairResult, resultTakesReason, cleanResultReason, resultReasonLabel, repairResultText
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ElosRepairWarranty = api;
})(typeof window !== 'undefined' ? window : globalThis);

