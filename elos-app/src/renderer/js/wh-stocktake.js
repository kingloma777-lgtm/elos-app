/**
 * ELOS — «جرد المخزن ده» من صفحة أي مخزن
 * ───────────────────────────────────────────────────────────────
 * قبل كده الجرد كان بيتفتح من الهب بس، والمستخدم لازم يختار المخزن
 * من قائمة تاني رغم إنه واقف جواه أصلاً. الملف ده بيوفّر دالة واحدة
 * بتاخده على صفحة الجرد والمخزن الحالي متحدد.
 *
 * الاستخدام في صفحة مخزن:
 *   <button onclick="startWarehouseStocktake('devices', window.__whPageWarehouseId)">جرد المخزن ده</button>
 *
 * الأنواع: 'devices' | 'accessories' | 'repair_parts'
 *
 * ⚠️ الـid بيتبعت **صراحة** من الصفحة (window.__whPageWarehouseId بتحطه
 * كل صفحة وقت الـbootstrap بتاعها). ماينفعش نقرا currentWarehouseId من
 * localStorage هنا: المفتاح ده بتديره صفحة الأجهزة بس، فلو المستخدم فتح
 * مخزن تخزيني وبعدين راح لقطع الغيار من النافبار كانت القيمة الباقية
 * بتودّي الجرد لمخزن تاني خالص.
 */
(function () {
  'use strict';

  // مفيش id من الصفحة (المخزن الرئيسي مثلاً) → نلاقي المخزن الرئيسي للنوع
  async function resolveMainWarehouseId(kind) {
    try {
      const res = await fetch('elos-db://warehouses');
      if (!res.ok) return null;
      const list = (await res.json()).warehouses || [];
      const main = list.find(w =>
        w.is_storage_only !== 1 &&
        (w.type === kind || (kind === 'repair_parts' && w.type === 'spare_parts'))
      );
      return main ? main.id : null;
    } catch (e) {
      console.warn('[Stocktake] تعذّر تحديد المخزن:', e);
      return null;
    }
  }

  window.startWarehouseStocktake = async function (kind, warehouseId) {
    const id = warehouseId || await resolveMainWarehouseId(kind);
    const params = id ? { warehouse_id: id, autostart: '1' } : {};

    if (window.parent && window.parent.router) {
      window.parent.router.navigate('stocktake', params);
    } else {
      const qs = id ? `?warehouse_id=${id}&autostart=1` : '';
      window.location.href = 'stocktake.html' + qs;
    }
  };
})();

