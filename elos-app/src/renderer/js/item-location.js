/* مكان الصنف في المحل (رف كذا) — اقتراحات من الأماكن المستخدمة قبل كده.
   window.ElosItemLocation.fill(datalistId, kind[, warehouseId])
   kind: devices | accessories | repair_parts */
(function () {
  'use strict';

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function fill(datalistId, kind, warehouseId) {
    const dl = document.getElementById(datalistId);
    if (!dl) return;
    try {
      let url = 'elos-db://inventory-locations?kind=' + encodeURIComponent(kind);
      if (warehouseId) url += '&warehouse_id=' + encodeURIComponent(warehouseId);
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.json();
      const list = Array.isArray(data && data.locations) ? data.locations : [];
      dl.innerHTML = list
        .filter(l => l && l.location)
        .map(l => '<option value="' + esc(l.location) + '"></option>')
        .join('');
    } catch (e) {
      // الاقتراحات مجرد مساعدة — لو فشلت الخانة تفضل شغالة بالكتابة
    }
  }

  window.ElosItemLocation = { fill: fill, esc: esc };
})();

