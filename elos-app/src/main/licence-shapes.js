'use strict';

/**
 * أشكال شاشة الترخيص — التحويل من حمولتنا إلى حقولهم.
 *
 * لماذا هذا الملف منفصل عن `elos-db.js`: الجسر ينقل ولا يحسب (t54). و`t54`
 * يفحص `elos-db.js` لأنه الكود الذي نملكه بين الشاشة والـbackend، ويجب ألا
 * يجمع ولا يطرح. وهذا الملف يطرح تواريخ — لا مالًا ولا مخزونًا، لكن `t54`
 * لا يفرّق، ولا يجوز أن يفرّق: الحارس الذي يبدأ في الاستثناءات ينتهي بلا
 * حارس. فنُخرج الحساب من طبقة النقل، ويبقى الجسر نقلًا خالصًا.
 *
 * وكل ما هنا مشتقّ من حمولة **موقّعة** أو من ردّ خادم، ولا شيء منه يُنتج
 * قرارًا: القرار في `licence-client.js` وحده.
 */

const DAY_MS = 86400000;

/** أيام متبقية، مقرّبة لأعلى: نصف يوم يبقى يومًا في عين التاجر. */
function daysLeft(iso) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((at - Date.now()) / DAY_MS));
}

const PLAN_NAMES = { trial: 'تجربة', annual: 'سنوي', lifetime: 'مدى الحياة' };

/**
 * الحقول التي تقرأها شاشتهم من ردّ التفعيل.
 *
 * `expiryDate` بصيغة ISO هنا، لأن شاشتهم تمرّرها إلى `new Date()` مباشرةً.
 * و`/license/trial-status` وحدها تريد `YYYY-MM-DD`، لأنها تضيف `T00:00:00`
 * بيدها — وهذا فرقهم لا اختيارنا.
 */
function detailOf(payload) {
  if (!payload) {
    return { isLifetime: false, expiryDate: null, daysRemaining: null, typeName: null };
  }
  const isLifetime = !payload.expires_at && !payload.trial_ends_at;
  const end = payload.trial_ends_at || payload.expires_at || null;
  return {
    isLifetime,
    expiryDate: end,
    daysRemaining: end ? daysLeft(end) : null,
    typeName: PLAN_NAMES[String(payload.plan)] || null,
  };
}

/** سببٌ يُقال للتاجر. `transport` يفرّق بين «الخادم رفض» و«الخادم غايب». */
function messageFor(reason, transport) {
  if (transport && transport !== 'answer') {
    return 'مش قادرين نوصل لخادم الترخيص. جرّب تاني بعد شوية.';
  }
  switch (String(reason)) {
    case 'no-payload':
      return 'المفتاح ده مش مقبول. راجع الرقم وجرّب تاني.';
    case 'expired':
      return 'الترخيص ده انتهى. محتاج تجديد.';
    case 'trial_expired':
      return 'التجربة المجانية خلصت. محتاج مفتاح ترخيص للاستمرار.';
    case 'status:suspended':
      return 'الترخيص موقوف. كلّم الدعم.';
    case 'status:revoked':
      return 'الترخيص ملغي. كلّم الدعم.';
    case 'unverifiable':
      return 'ردّ الخادم مش موثوق. جرّب تاني.';
    default:
      return 'فشل في تفعيل الترخيص';
  }
}

module.exports = { DAY_MS, daysLeft, PLAN_NAMES, detailOf, messageFor };
