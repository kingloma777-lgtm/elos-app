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

const PLAN_NAMES = { trial: 'تجربة مجانية', annual: 'سنوي', lifetime: 'مدى الحياة' };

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
  const isTrial = payload.status === 'trial' || payload.plan === 'trial';
  const isLifetime = payload.plan === 'lifetime'
    || (!payload.expires_at && !payload.trial_ends_at);
  const end = isLifetime ? null
    : (isTrial ? (payload.trial_ends_at || payload.expires_at)
      : (payload.expires_at || null));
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

/** `YYYY-MM-DD` كما يردّ الأصل في status/trial-status (db.js:2915/2902). */
function dateOnly(iso) {
  return iso ? String(iso).slice(0, 10) : null;
}

/**
 * شكل `GET license/status` عندهم (db.js:2915-2940): الحمولة المتحقَّقة
 * مضافًا إليها حقول العرض (`key` مقنّع، `businessName`، `type`،
 * `activationDate`، وانتهاء «مدى الحياة» نصًّا). بلا حمولة: شكل
 * `needsActivation` حرفًا — الشاشة تقرأ `valid` وحدها لتقرر.
 * الحقول التي لا تحملها حمولتنا (حدّ مستخدمين/مزايا مدفوعة) لا تُختلق:
 * تُنقل إن وُجدت في الحمولة الموقّعة فقط، عدا التجربة فحدودها عندهم
 * ثابتة (999/كل المزايا، license.js LICENSE_TYPES.TRIAL).
 */
function statusOf(gate) {
  const payload = gate && gate.payload ? gate.payload : null;
  const display = {
    key: gate && gate.allow ? '****-****-****' : null,
    businessName: null,
    type: 'تجاري',
    activationDate: null,
  };
  if (!payload) {
    return { valid: false, error: 'لا يوجد ترخيص مفعل', needsActivation: true, ...display };
  }
  const isTrial = payload.status === 'trial' || payload.plan === 'trial';
  if (!gate.allow) {
    if (gate.reason === 'trial_expired') {
      // تجربة منتهية عندهم = لا ترخيص مفعّل (license.js getCurrentLicense).
      return { valid: false, error: 'لا يوجد ترخيص مفعل', needsActivation: true, ...display };
    }
    if (gate.reason === 'expired') {
      return {
        valid: false,
        error: 'انتهت صلاحية الترخيص',
        expiryDate: dateOnly(payload.expires_at),
        activatedAt: payload.activated_at || null,
        ...display,
        activationDate: payload.activated_at || null,
      };
    }
    // suspended/revoked: إيقاف الخادم عندهم `revoked` برسالة الدعم.
    return {
      valid: false,
      revoked: true,
      error: 'تم إيقاف هذا الترخيص. برجاء التواصل مع الدعم.',
      ...display,
    };
  }
  const detail = detailOf(payload);
  const customerName = isTrial
    ? 'تجربة مجانية'
    : (payload.customer_name || payload.business_name || null);
  const out = { valid: true };
  if (isTrial) {
    out.isTrial = true;
    out.licenseType = 'TRIAL';
    out.typeName = PLAN_NAMES.trial;
    out.maxUsers = 999;
    out.features = ['all'];
  } else {
    if (payload.plan) out.licenseType = String(payload.plan).toUpperCase();
    out.typeName = detail.typeName;
    if (payload.max_users !== undefined) out.maxUsers = payload.max_users;
    if (Array.isArray(payload.features)) out.features = payload.features;
  }
  out.expiryDate = detail.isLifetime ? 'مدى الحياة' : dateOnly(detail.expiryDate);
  out.customerName = customerName;
  if (!isTrial) {
    out.addons = Array.isArray(payload.addons)
      ? payload.addons.filter((a) => typeof a === 'string')
      : [];
  }
  out.isLifetime = detail.isLifetime;
  out.daysRemaining = detail.daysRemaining;
  out.key = display.key;
  out.businessName = customerName;
  out.type = out.typeName || 'تجاري';
  out.activationDate = payload.activated_at || null;
  return out;
}

/**
 * شكل `GET license/trial-status` عندهم (license.js getTrialStatus):
 * `{exists, active, used, expiryDate?, daysRemaining?}` — بلا تجربة لا
 * تاريخ ولا أيام. الحمولة المحلية المتحقَّقة تحسم وحدها؛ الخادم يُسأل
 * فقط حين لا حمولة تجربة عندنا، وغياب جوابه يُقال `unavailable` بدل
 * ادّعاء أن التجربة متاحة.
 */
function trialStatusOf(gate, server) {
  const payload = gate && gate.payload ? gate.payload : null;
  if (payload && payload.trial_ends_at
    && (payload.status === 'trial' || payload.plan === 'trial')) {
    const active = Boolean(gate.allow);
    return {
      exists: true,
      active,
      used: true,
      expiryDate: dateOnly(payload.trial_ends_at),
      daysRemaining: active ? daysLeft(payload.trial_ends_at) : 0,
    };
  }
  if (server && server.ok) {
    const used = server.used === true;
    const active = server.active === true;
    if (!used) return { exists: false, active: false, used: false };
    return {
      exists: true,
      active,
      used: true,
      expiryDate: dateOnly(server.trial_ends_at),
      daysRemaining: active
        ? (server.days_left === undefined ? null : server.days_left)
        : 0,
    };
  }
  return { exists: false, active: false, used: false, unavailable: true };
}

/** `GET license/addons` (db.js:2942): إضافات الحمولة الصالحة وحدها. */
function addonsOf(gate) {
  const payload = gate && gate.payload ? gate.payload : null;
  if (!gate || !gate.allow || !payload || !Array.isArray(payload.addons)) return [];
  return payload.addons.filter((a) => typeof a === 'string');
}

/**
 * شكل `GET license/transfer-info` عندهم (db.js:2466): هل الحمولة
 * الموقَّعة المحفوظة مربوطة بجهاز آخر؟ الحكم من سبب البوابة نفسه
 * (`device-mismatch` مقاس على بصمة الجهاز الحالي)، والحقول من
 * الحمولة المتحقَّقة وحدها. بلا حمولة/بلا اختلاف: `hasMismatch:false`
 * وبقية الحقول null عدا معرّف هذا الجهاز — لا اختراع عميل ولا تاريخ.
 */
function transferInfoOf(gate, machineId) {
  const payload = gate && gate.payload ? gate.payload : null;
  const mismatch = Boolean(payload && gate.reason === 'device-mismatch');
  return {
    hasMismatch: mismatch,
    machineId: machineId || null,
    savedMachineId: mismatch ? (payload.device_fingerprint || null) : null,
    customerName: mismatch
      ? (payload.customer_name || payload.business_name || null) : null,
    expiryDate: mismatch
      ? dateOnly(payload.trial_ends_at || payload.expires_at) : null,
  };
}

/**
 * شكل `GET license/check-user-limit` عندهم (db.js:2948 +
 * license.js:808): حكم الحدّ من الحمولة الصالحة وحدها، و`currentUsers`
 * يضيفه الجسر. بلا ترخيص صالح: رفض برسالة `statusOf` نفسها. حمولة
 * صالحة بلا `max_users` لا يُختلق لها حدّ: مسموح و`remaining:null`
 * (التجربة حدّها الثابت عندهم 999 كما في `statusOf`).
 */
function checkUserLimitOf(gate, currentUsers) {
  const status = statusOf(gate);
  if (!status.valid) {
    return { allowed: false, error: status.error || 'لا يوجد ترخيص مفعل' };
  }
  const maxUsers = Number(status.maxUsers);
  if (!Number.isFinite(maxUsers) || maxUsers <= 0) {
    return { allowed: true, remaining: null };
  }
  const current = Number(currentUsers) || 0;
  if (current >= maxUsers) {
    return {
      allowed: false,
      error: `وصلت للحد الأقصى من المستخدمين (${maxUsers}) لنوع الترخيص ${status.typeName || ''}`.trim(),
      maxUsers,
      currentUsers: current,
    };
  }
  return { allowed: true, remaining: maxUsers - current };
}

/**
 * فحص رقم واتساب بدء التجربة — نفس قواعد `main/trial-contact.js` +
 * `renderer/js/country.js:validatePhone` (مصر افتراضيًا) ورسائلها حرفًا.
 * الرقم لا يُحفظ ولا يُرسل من هنا؛ الفحص محلي قبل أي نداء خادم.
 */
const TRIAL_PHONE_EMPTY = 'اكتب رقم الواتساب بتاعك عشان نبدأ التجربة';
const TRIAL_PHONE_INVALID = 'الرقم ده مش مظبوط — اكتب رقم واتساب صحيح (ولو برّه مصر اكتبه بكود الدولة وقبله +)';
const INTL_RULES = {
  20: /^1[0125]\d{8}$/,
  966: /^5\d{8}$/,
  971: /^5\d{8}$/,
  965: /^\d{8}$/,
  973: /^\d{8}$/,
  974: /^\d{8}$/,
  968: /^\d{8}$/,
};

function parseTrialPhone(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) return { ok: false, e164: null, error: TRIAL_PHONE_EMPTY };
  let s = text
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0))
    .replace(/[\s\-().‎‏]/g, '');
  const intlPrefix = /^(\+|00)/.test(s);
  const plus = s.charAt(0) === '+';
  if (plus) s = s.slice(1);
  let e164 = null;
  if (!/^\d+$/.test(s) && intlPrefix) {
    // قاعدة trial-contact الاحتياطية تقرأ الأرقام وحدها من نص دولي.
    const digits = s.replace(/\D/g, '').replace(/^00/, '');
    if (digits.length >= 9 && digits.length <= 15) e164 = digits;
  }
  if (!e164 && /^\d+$/.test(s)) {
    let intl = plus;
    if (!intl && s.indexOf('00') === 0) { s = s.slice(2); intl = true; }
    const matchIntl = (d) => {
      for (const dial of Object.keys(INTL_RULES)) {
        if (d.indexOf(dial) === 0 && INTL_RULES[dial].test(d.slice(dial.length))) return d;
      }
      return null;
    };
    if (intl) {
      e164 = matchIntl(s);
      // أي دولة أخرى بصيغة دولية صريحة تُقبل (trial-contact.js).
      if (!e164 && s.length >= 9 && s.length <= 15) e164 = s;
    } else if (/^01[0125]\d{8}$/.test(s)) {
      e164 = '20' + s.slice(1);
    } else {
      e164 = matchIntl(s);
    }
  }
  if (!e164) return { ok: false, e164: null, error: TRIAL_PHONE_INVALID };
  return { ok: true, e164, error: null };
}

module.exports = {
  DAY_MS, daysLeft, PLAN_NAMES, detailOf, messageFor,
  dateOnly, statusOf, trialStatusOf, addonsOf, transferInfoOf, checkUserLimitOf, parseTrialPhone,
};
