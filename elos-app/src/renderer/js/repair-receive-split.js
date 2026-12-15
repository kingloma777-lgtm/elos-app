// 🧮 توزيع «استلام دفعة» على تذاكر العميل (صفحة الصيانة)
//
// القرار (أسامة 2026-11-01): الكاشير يكتب مبلغ واحد، والبرنامج يوزّعه على التذاكر
// المفتوحة **الأقدم الأول**، والكاشير يقدر يعدّل مبلغ كل تذكرة بإيده. دوال نقية
// (من غير DOM) عشان تتختبر بـjest، والمودال في repairs.js بيستخدمها.
//
// الحساب بالوحدات الصغرى (قروش/فلوس) عشان مفيش كسور عشرية عايمة، و dp = عدد خانات
// العملة (2 لمصر، 3 للكويت).
(function (root) {
  'use strict';

  const scaleOf = (dp) => Math.pow(10, Number.isInteger(dp) ? dp : 2);
  const toUnits = (n, dp) => Math.round((Number(n) || 0) * scaleOf(dp));
  const fromUnits = (u, dp) => u / scaleOf(dp);

  // ترتيب الأقدم الأول: بتاريخ الإنشاء ثم رقم المعرّف
  function sortOldestFirst(rows) {
    return rows.slice().sort((a, b) => {
      const da = String(a.created_at || ''), db = String(b.created_at || '');
      if (da !== db) return da < db ? -1 : 1;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
  }

  /**
   * بيوزّع total على rows (كل صف { id, remaining, created_at }) الأقدم الأول،
   * كل تذكرة بحد أقصى متبقيها. بيرجع:
   *   amounts   : { [id]: مبلغ } (صفر للي ماخدش حاجة)
   *   distributed: المتوزّع فعلاً
   *   leftover  : الباقي اللي مالقاش تذاكر يتحط عليها (total أكبر من مجموع المتبقي)
   */
  function distributeOldestFirst(total, rows, dp) {
    let left = Math.max(0, toUnits(total, dp));
    const amounts = {};
    let distributed = 0;
    for (const r of sortOldestFirst(rows || [])) {
      const cap = Math.max(0, toUnits(r.remaining, dp));
      const take = Math.min(left, cap);
      amounts[r.id] = fromUnits(take, dp);
      left -= take;
      distributed += take;
    }
    return { amounts, distributed: fromUnits(distributed, dp), leftover: fromUnits(left, dp) };
  }

  /** مجموع المبالغ (بالوحدات الصغرى عشان يطلع رقم نضيف) */
  function sumAmounts(amounts, dp) {
    let u = 0;
    for (const k of Object.keys(amounts || {})) u += Math.max(0, toUnits(amounts[k], dp));
    return fromUnits(u, dp);
  }

  /**
   * تحقق قبل الإرسال. rows = الصفوف المختارة { id, remaining, ticket_no }،
   * amounts = { [id]: مبلغ }. بيرجع { ok, errors:[{id, message}], items:[{ticket_id, amount}], total }.
   * التذكرة بمبلغ صفر بتتشال من items (مش خطأ)، ولازم يبقى فيه مبلغ واحد على الأقل.
   */
  function validateBatch(rows, amounts, dp) {
    const errors = [];
    const items = [];
    let totalUnits = 0;
    for (const r of sortOldestFirst(rows || [])) {
      const a = toUnits(amounts ? amounts[r.id] : 0, dp);
      if (a < 0) { errors.push({ id: r.id, message: `مبلغ تذكرة #${r.ticket_no ?? r.id} غير صحيح` }); continue; }
      if (a === 0) continue;
      const cap = toUnits(r.remaining, dp);
      if (a > cap) {
        errors.push({
          id: r.id,
          message: `مبلغ تذكرة #${r.ticket_no ?? r.id} أكبر من المتبقي (${fromUnits(cap, dp)})`
        });
        continue;
      }
      items.push({ ticket_id: r.id, amount: fromUnits(a, dp) });
      totalUnits += a;
    }
    if (!errors.length && items.length === 0) {
      errors.push({ id: null, message: 'أدخل مبلغ على تذكرة واحدة على الأقل' });
    }
    return { ok: errors.length === 0, errors, items, total: fromUnits(totalUnits, dp) };
  }

  const api = { distributeOldestFirst, validateBatch, sumAmounts, sortOldestFirst };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ElosRepairSplit = api;
})(typeof window !== 'undefined' ? window : globalThis);

