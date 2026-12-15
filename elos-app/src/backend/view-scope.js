'use strict';

/**
 * نطاق عرض الفروع — منقول من `D:\elos-full\db.js:310 · 435`:
 *   `setViewScope(v, sessionId)` · `getViewScope(sessionId)` · `_viewScope`.
 *
 * 🔭 **لماذا على الجلسة لا على المتصفح:** صفحات البرنامج تُحمَّل في مستندات
 * مختلفة (SPA + iframes) على `file://`، و`localStorage` لا يتشارك بينها
 * بشكل مضمون — فالقائمة كانت تحفظ الاختيار والـiframe يقرأ فاضيًا ويرجع
 * للافتراضي. التخزين هنا يجعل **كل** الشاشات ترى نفس النطاق فورًا.
 *
 * 🔴 **لماذا لكل جلسة لا متغيّر عام:** في وضع الشبكة كل الأجهزة الفرعية
 * تضرب على **نفس** عملية السيرفر، فالمدير لما يبدّل لـ«كل الفروع» كان
 * يغيّر اللي كل الكاشيرات بيشوفوه — أرقام مخلوطة في نقطة البيع من غير ما
 * حد يطلبها.
 *
 * النطاق المقبول: `'me'` أو `'all'` أو رقم فرع. أي شيء آخر يُطبَّع إلى
 * `'me'` — نفس `applyViewScopeRoute` عندهم حرفيًا.
 */

/** sid → 'me' | 'all' | '<id>' */
const bySession = new Map();

/** احتياطي للطلبات بلا جلسة (سكربتات تحقّق ومسارات داخلية). */
let fallback = 'me';

/** سقف بسيط: الجلسات في قاعدة البيانات لا في الذاكرة، فلا تتسرّب الخريطة. */
const MAX_ENTRIES = 500;

function normalize(value) {
  const s = String(value == null ? 'me' : value);
  return (s === 'all' || /^\d+$/.test(s)) ? s : 'me';
}

function get(sessionId) {
  if (sessionId) {
    const hit = bySession.get(String(sessionId));
    if (hit) return hit;
  }
  return fallback || 'me';
}

function set(value, sessionId) {
  const applied = normalize(value);
  if (sessionId) {
    const key = String(sessionId);
    bySession.delete(key);
    bySession.set(key, applied);
    if (bySession.size > MAX_ENTRIES) {
      const oldest = bySession.keys().next();
      if (!oldest.done) bySession.delete(oldest.value);
    }
  } else {
    fallback = applied;
  }
  return applied;
}

/** عند إنهاء جلسة أو خروجها — لا يبقى اختيارها لغيرها. */
function forget(sessionId) {
  if (sessionId) bySession.delete(String(sessionId));
}

module.exports = { get, set, forget, normalize };
