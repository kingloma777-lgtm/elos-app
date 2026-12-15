// ═══════════════════════════════════════════════════════════════════════════
// main/detached-guard.js — قفل نسخة التشخيص عن الشبكة
// ───────────────────────────────────────────────────────────────────────────
// السيناريو: المطوّر بياخد نسخة من قاعدة عميل عشان يشوف عطل على داتا حقيقية.
// النسخة دي **متوصّلة بالكامل**: نفس توكن المزامنة، نفس حساب المحل، نفس
// الترخيص. أول ما تتفتح:
//
//   • النسخة السحابية بترفع **ملف القاعدة نفسه** بعد 30 ثانية من الإقلاع،
//     وبتدوس على نسخة العميل الحقيقية في السحابة (`cloud-backup.js`).
//   • مزامنة الموبايل بتدفع المبيعات والعملاء لحساب العميل، فأي صف تجريبي
//     بيظهر على موبايله (`supabase-sync.js`).
//   • والترخيص ممكن ينقل المقعد للجهاز ده ويوقف جهاز العميل (`license.js`).
//
// 🔴 **الفخ**: `config.js` بيحقن رابط الـproxy الإنتاجي في `process.env`
//    افتراضياً لو مش موجود في `.env` — فمسح `.env` **مابيقطعش** أي حاجة،
//    والنسخة المحزومة أصلاً مابتقراش `.env`.
//
// العلاج: كل القنوات (`sync-transport` · `branch-sync` · `license`) بتقرا
// `process.env.ELOS_SYNC_PROXY_URL` وبتقف لو فاضي. فبنفضّيه عند الإقلاع لو
// المجلد فيه علامة الفصل — نقطة واحدة بتغطي حتى الكود اللي ما اتراجعش.
//
// العلامة **ملف في مجلد البيانات** مش إعداد في القاعدة: بتنجو من استعادة
// نسخة احتياطية، ومابتتزامنش، ومربوطة بالمجلد نفسه — فمستحيل تتسرّب لقاعدة
// المطوّر الحقيقية لو فتحها بعد كده.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');

/** اسم ملف العلامة داخل مجلد البيانات */
const MARKER = '.ELOS_DETACHED';

/** القنوات اللي بتموت لما الـproxy يتفضّى — للعرض والتسجيل */
const CUT_CHANNELS = [
  'النسخة السحابية (رفع ملف القاعدة)',
  'مزامنة الموبايل (Supabase)',
  'مزامنة الفروع',
  'التسجيل التلقائي على الخدمة',
  'الترخيص (نقل/ترحيل المقعد)',
];

/** هل المجلد ده متفصول؟ بيرجّع محتوى العلامة أو null */
function readMarker(dataPath) {
  try {
    const p = path.join(dataPath, MARKER);
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, 'utf8');
    try { return JSON.parse(raw); } catch (_) { return { note: String(raw).slice(0, 400) }; }
  } catch (_) { return null; }
}

/**
 * بيقفل كل الاتصال الخارجي لو مجلد البيانات متعلّم كنسخة مفصولة.
 *
 * لازم يتنادى عند الإقلاع **بعد** ما مسار البيانات يتحدد و**قبل** أي نداء
 * شبكة (تهيئة الترخيص أول واحد فيهم).
 *
 * @param {string} dataPath مجلد بيانات المحل
 * @param {(msg:string)=>void} [log]
 * @returns {{detached:boolean, marker?:object, cleared?:string[]}}
 */
function applyDetachedGuard(dataPath, log) {
  const say = typeof log === 'function' ? log : () => {};
  const marker = readMarker(dataPath);
  if (!marker) return { detached: false };

  // 🔴 العلامة **قبل** التفضية: `config.js` بيحقن العناوين الإنتاجية بشرط
  //    `if (!process.env[key])`، فلو اتحمّل تاني بعدنا كان هيرجّعها والقفل
  //    يتلغي في صمت. الشرط عنده بيفحص المتغير ده، فلازم يبقى مضبوط الأول.
  //    (`delete` مش `= ''`: المستهلكين بيفحصوا `!proxyUrl()` وعايزين
  //     `undefined` مش سلسلة فاضية تعدّي كقيمة.)
  process.env.ELOS_DETACHED_CLONE = '1';

  // التفضية هي القطع نفسه — كل مستهلك بيفحص المتغير ده قبل أي نداء
  const cleared = [];
  for (const key of ['ELOS_SYNC_PROXY_URL', 'SUPABASE_SHOP_ID', 'SUPABASE_URL']) {
    if (process.env[key]) cleared.push(key);
    delete process.env[key];
  }

  const banner = '═'.repeat(70);
  say(banner);
  say('🔌 نسخة مفصولة عن الشبكة — مجلد البيانات متعلّم بـ' + MARKER);
  if (marker.reason) say('   السبب : ' + marker.reason);
  if (marker.detachedAt) say('   وقت الفصل : ' + marker.detachedAt);
  say('   القنوات المقطوعة:');
  for (const c of CUT_CHANNELS) say('     ✂️  ' + c);
  say('   مافيش أي حاجة من النسخة دي هتوصل حساب العميل.');
  say(banner);

  return { detached: true, marker, cleared };
}

/** فحص سريع لأي كود عايز يعرف إحنا على نسخة مفصولة */
function isDetached() {
  return process.env.ELOS_DETACHED_CLONE === '1';
}

module.exports = { applyDetachedGuard, readMarker, isDetached, MARKER, CUT_CHANNELS };

