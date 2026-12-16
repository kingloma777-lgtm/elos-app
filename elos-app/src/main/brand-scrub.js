'use strict';
/**
 * تطهير الهوية وقت التقديم — ملفات البائع على القرص لا تُلمس.
 * بيانات الشركة الأم (بريد/واتساب/مواعيد/اسم النظام) لا تخرج في تيمو أبدًا:
 * تُستبدل ببيانات دعم تيمو من البيئة، وإن لم تُضبط تُخفى القيم وتُعطَّل الروابط.
 * كود الاستعادة بالبريد كان يذهب لخادم الشركة الأم؛ لا خادم تيمو له بعد،
 * فالنص يقول ذلك بصراحة بدل وعد كود لا يصل.
 */
// أيقونة تيمو بنفس هوية أيقونة المثبّت (tools/make-icon.js):
// أرضية ink-teal وإطار ذهبي وحرف T كريمي ونقطة ذهبية.
const TEMO_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
  + '<rect width="512" height="512" fill="#0a1215"/>'
  + '<rect x="36" y="36" width="440" height="440" fill="none" stroke="#d7a13c" stroke-width="10"/>'
  + '<rect x="146" y="130" width="220" height="60" fill="#f6f2ea"/>'
  + '<rect x="226" y="130" width="60" height="252" fill="#f6f2ea"/>'
  + '<circle cx="380" cy="380" r="24" fill="#d7a13c"/></svg>';
const TEMO_ICON_URL = 'app://elos/__owned/temo-icon.svg';
function supportConfig(env = process.env) {
  const email = String(env.TEMO_SUPPORT_EMAIL || '').trim();
  const whatsapp = String(env.TEMO_SUPPORT_WHATSAPP || '').replace(/\D/g, '');
  const hours = String(env.TEMO_SUPPORT_HOURS || '').trim();
  return {
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '',
    whatsapp: /^\d{8,15}$/.test(whatsapp) ? whatsapp : '',
    hours,
  };
}
const PARENT_PATTERNS = [
  /ossama3abss@gmail\.com/i, /201550320914/, /01550320914/,
  /155\s?032\s?0914/, /EL OS ACCOUNTING/i, /elos-system\.com/i,
  /support@elos\.com/i,
];
function scrubBrand(text, cfg = supportConfig()) {
  let out = String(text);
  const waLink = cfg.whatsapp ? `https://wa.me/${cfg.whatsapp}` : '#';
  const mailLink = cfg.email ? `mailto:${cfg.email}` : '#';
  out = out
    // شعار البائع المرئي (دخول/إعداد أولي/شل) يُستبدل بأيقونة تيمو
    // وقت التقديم؛ ملف البائع على القرص لا يُلمس.
    .replace(/(?:\.\/)?assets\/elos-icon-128\.png/g, TEMO_ICON_URL)
    .replace(/https:\/\/wa\.me\/201550320914/g, waLink)
    .replace(/mailto:ossama3abss@gmail\.com/gi, mailLink)
    .replace(/ossama3abss@gmail\.com/gi, cfg.email || '—')
    .replace(/support@elos\.com/gi, cfg.email || '—')
    .replace(/\+20\s?155\s?032\s?0914/g, cfg.whatsapp ? `+${cfg.whatsapp}` : '—')
    .replace(/\+20\s?1550320914/g, cfg.whatsapp ? `+${cfg.whatsapp}` : '—')
    .replace(/201550320914/g, cfg.whatsapp || '')
    .replace(/01550320914/g, cfg.whatsapp || '')
    .replace(/www\.elos-system\.com/gi, 'inseka.net')
    .replace(/elos-system\.com/gi, 'inseka.net')
    .replace(/EL OS ACCOUNTING SYSTEM/gi, 'تيمو — نظام كاشير ومخزون لمحلات الموبايلات')
    .replace(/ELOS Accounting System/gi, 'تيمو')
    .replace(/ELOs System/g, 'تيمو')
    .replace(/Developed by ElOs \| 4Accounting System © 2025/g, 'تيمو © 2026')
    .replace(/مواعيد الدعم: كل يوم من 12 مساءً إلى 12 صباحاً عدا الجمعة والإجازات الرسمية\.?/g,
      cfg.hours ? `مواعيد الدعم: ${cfg.hours}` : '')
    .replace(/مواعيد الدعم: كل يوم من 12 مساءً إلى 12 صباحاً عدا الجمعة والإجازات[^<]*/g,
      cfg.hours ? `مواعيد الدعم: ${cfg.hours}` : '')
    // وعد كود بريدي عبر خادم الشركة الأم — غير متاح في تيمو بعد، بصراحة.
    .replace(/هنبعت كود على <b>بريد المحل<\/b>، وبيه تغيّر كلمة مرور المستخدم على الجهاز ده\. <b>محتاج إنترنت<\/b>\./g,
      'استعادة كلمة المرور بكود بريدي غير متاحة بعد في تيمو. كلّم دعم تيمو أو صاحب المحل لإعادة تعيينها.')
    .replace(/لو البريد ده مسجّل عندنا، هيوصله كود خلال دقايق\./g,
      'الاستعادة بالبريد غير متاحة بعد — كلّم دعم تيمو.')
    // اسم النظام الظاهر فقط؛ المعرفات الداخلية (elos-db، elos-theme، ELOS_*) تبقى.
    .replace(/(?<![\w-])ELOS(?![\w-])/g, 'تيمو')
    .replace(/(?<![\w-])ElOs(?![\w-])/g, 'تيمو');
  return out;
}
module.exports = { scrubBrand, supportConfig, PARENT_PATTERNS, TEMO_ICON_SVG, TEMO_ICON_URL };
