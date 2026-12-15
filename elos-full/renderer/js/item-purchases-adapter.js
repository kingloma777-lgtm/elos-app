/**
 * ELOS — مُحوِّل نوع الصنف في صفحة المشتريات الموحّدة
 * ───────────────────────────────────────────────────────────────
 * صفحتا «مشتريات الإكسسوارات» و«مشتريات قطع الغيار» كانوا فورك بتطابق
 * قِيس فعليًا: **101 دالة في كل ملف، 96 منهم مشتركة بالاسم (95%)**،
 * والخمسة المختلفة في كل واحد هم **نفس الدوال بأسماء مختلفة**
 * (`openAddAccessoryFromPurchaseModal` مقابل `openAddPartFromPurchaseModal`…).
 * وبعد تطبيع أسماء النوع: **51% من الأجسام متطابقة حرفيًا**، والباقي
 * فرقه **أسماء حقول وendpoints مش منطق** — `updateStats` مثلاً بتختلف
 * في **سطرين** بس.
 *
 * فبدل نسختين بتتباعدا مع كل تعديل (وده اللي حصل فعلاً: دوال باسم
 * `executeAccessoryReturn` هي الشغالة جوه فورك قطع الغيار)، الصفحة بقت
 * واحدة والفرق كله متغلّف هنا.
 *
 * الاستخدام:
 *   ItemPurchases.init('accessories' | 'repair_parts')
 *   ItemPurchases.cfg.endpoints.items      → 'accessories' | 'repair-parts'
 *   ItemPurchases.qtyOf(row)               → row.quantity | row.qty
 *   ItemPurchases.costOf(row)              → سعر الوحدة حسب النوع
 *
 * ⚠️ القاعدة: أي كود في الصفحة الموحّدة **ممنوع** يكتب اسم حقل أو
 * endpoint خاص بنوع. لو احتجت حاجة جديدة، ضيفها هنا.
 */
(function () {
  'use strict';

  if (window.ItemPurchases) return;

  var CONFIGS = {
    accessories: {
      key: 'accessories',
      // ── الهوية ──
      label: 'الإكسسوارات',
      itemWord: 'إكسسوار',
      itemWordPlural: 'إكسسوارات',
      pageTitle: 'توريدات الإكسسوارات',
      pageSub: 'سجل توريدات الإكسسوارات ومرتجعاتها',
      icon: 'headphones',
      newItemExtraLabel: 'البراند',
      storageType: 'accessories',
      pageType: 'accessory_purchases',   // data-page-type لـwarehouse-handler
      ledgerKind: 'accessories',

      // ── الـendpoints ──
      endpoints: {
        items: 'accessories',
        itemsList: 'accessories',    // قايمة الكتالوج وقت التحميل
        itemById: function (id) { return 'accessories/' + id; },
        movements: 'accessory-movements',
        movementById: function (id) { return 'accessory-movements/' + id; },
        purchaseReturn: 'accessory-purchase-return',
        purchaseReturns: 'accessory-purchase-returns',
        invoicesQuery: 'purchase-invoices?type=accessories'
      },

      // ── أسماء الحقول ──
      fields: {
        itemId: 'accessory_id',
        itemName: 'accessory_name',
        qty: 'quantity',
        unitCost: 'unit_price',      // في حركة التوريد
        itemCost: 'purchase_price',  // على الصنف نفسه
        sellPrice: 'sale_price',
        minStock: 'min_stock',
        lineTotal: 'total_price'
      },

      /** الإكسسوار عنده total_price على السطر */
      lineTotal: function (row) {
        var t = Number(row.total_price);
        if (Number.isFinite(t) && t !== 0) return t;
        return (Number(row.unit_price) || 0) * Math.abs(Number(row.quantity) || 0);
      },

      /** جسم إنشاء صنف جديد */
      newItemBody: function (v) {
        return {
          name: v.name, category: v.category || '', brand: v.brand || '',
          warehouse_id: v.warehouseId || null,
          quantity: 0,
          purchase_price: v.cost || 0,
          sale_price: v.sell || 0, sell_price: v.sell || 0,
          wholesale_price: v.wholesale || 0,
          min_stock: v.min || 5,
          barcode: v.barcode || null,
          location: v.location || ''
        };
      },

      /** جسم حركة التوريد السريع */
      supplyBody: function (v) {
        return {
          accessory_id: v.itemId,
          type: 'purchase',
          quantity: v.qty,
          quantity_before: v.before,
          quantity_after: v.after,
          unit_price: v.unitCost,
          total_price: v.grandTotal,
          paid_amount: v.paid,
          payment_method: v.method,
          wallet_type: v.method !== 'deferred' ? v.method : null,
          wallet_id: v.method !== 'deferred' ? v.walletId : null,
          warehouse_id: v.warehouseId,
          location: v.location || '',
          reference_type: 'quick',
          supplier_id: v.supplierId || null,
          notes: v.notes,
          reason: 'توريد سريع',
          use_weighted_avg: v.weightedAvg,
          additional_fees: v.fees,
          distribute_fees: v.distributeFees
        };
      },

      /**
       * صفوف التوريد السريع من ردّ الـmovements.
       * ⚠️ الفلتر مختلف جوهريًا بين النوعين — مش مجرد اسم حقل:
       *    الإكسسوار نوعه 'purchase' وقطع الغيار نوعها 'in'.
       */
      isQuickPurchase: function (m) {
        return m && m.type === 'purchase'
          && Number(m.quantity) > 0
          && (Number(m.unit_price) > 0 || Number(m.total_price) > 0)
          && m.reference_type !== 'invoice';
      },

      /** جسم تحديث الصنف بعد التوريد السريع (تكلفة/أسعار بيع) */
      itemUpdateBody: function (v) {
        var body = { purchase_price: v.cost };
        if (v.sell > 0) { body.sale_price = v.sell; body.sell_price = v.sell; }
        if (v.wholesale > 0) body.wholesale_price = v.wholesale;
        return body;
      },

      /** غلاف المرتجع المتعدد — الإكسسوار بيستخدم type/purchase_id */
      returnEnvelope: function (v) {
        return { type: v.refType, purchase_id: v.refId };
      },

      /** سطر في المرتجع المتعدد */
      returnItemBody: function (line) {
        return {
          item_id: line.item_id,
          accessory_id: line.itemId,
          quantity: line.quantity,
          unit_price: line.unitCost,
          refund_amount: line.total
        };
      },

      /** سطر فاتورة راجع من الـAPI (وضع التعديل / المرتجع) */
      invoiceLineFromApi: function (it) {
        return {
          id: it.id,
          itemId: it.accessory_id,
          quantity: Number(it.quantity) || 0,
          unitCost: Number(it.unit_price) || 0,
          newSell: it.new_sell_price || null,
          newWholesale: it.new_wholesale_price || null
        };
      },

      /** كمية المرتجع في صف من `purchaseReturns` */
      returnRowQty: function (r) { return Math.abs(Number(r.quantity) || 0); },

      /** خانتين إضافيتين في كارت معلومات الصنف — كل نوع وحقوله الحقيقية */
      infoExtra: function (item) {
        return [
          { label: 'الماركة', value: item.brand || '-' },
          { label: 'الموقع', value: item.location || '-' }
        ];
      },

      /** الحقول اللي البحث في الكتالوج بيدوّر فيها */
      searchFields: function (item) {
        return [item.name, item.category, item.brand, item.barcode];
      }
    },

    repair_parts: {
      key: 'repair_parts',
      label: 'قطع الغيار',
      itemWord: 'قطعة غيار',
      itemWordPlural: 'قطع الغيار',
      pageTitle: 'توريدات قطع الغيار',
      pageSub: 'سجل توريدات قطع الغيار ومرتجعاتها',
      icon: 'wrench',
      newItemExtraLabel: 'اللون',
      storageType: 'spare_parts',
      pageType: 'repair_parts_purchases',
      ledgerKind: 'repair_parts',

      endpoints: {
        items: 'repair-parts',
        // ⚠️ `?all=true` مقصود: من غيره الراوت بيفلتر بالمخزن الافتراضي،
        //    وصفحة المشتريات لازم تشوف كل القطع عشان تورّد لأي مخزن.
        itemsList: 'repair-parts?all=true',
        itemById: function (id) { return 'repair-parts/' + id; },
        movements: 'repair-parts-movements',
        movementById: function (id) { return 'repair-parts-movements/' + id; },
        purchaseReturn: 'repair-parts-purchase-return',
        purchaseReturns: 'repair-parts-purchase-returns',
        invoicesQuery: 'purchase-invoices?type=repair_parts'
      },

      fields: {
        itemId: 'part_id',
        itemName: 'part_name',
        qty: 'qty',
        unitCost: 'unit_cost',
        itemCost: 'unit_cost',
        sellPrice: 'sell_price',
        minStock: 'min_qty',
        lineTotal: null              // مفيش عمود — بيتحسب
      },

      /** ⚠️ قطع الغيار مالهاش عمود total_price — الإجمالي محسوب */
      lineTotal: function (row) {
        return (Number(row.qty) || Number(row.quantity) || 0)
             * (Number(row.unit_cost) || Number(row.unit_price) || 0);
      },

      newItemBody: function (v) {
        return {
          name: v.name, category: v.category || null, sku: null,
          color: v.color || null,
          unit_cost: v.cost || 0,
          sell_price: v.sell || 0,
          wholesale_price: v.wholesale || 0,
          qty: 0,
          min_qty: v.min || 0,
          notes: null,
          warehouse_id: v.warehouseId || null,
          barcode: v.barcode || null,
          location: v.location || ''
        };
      },

      supplyBody: function (v) {
        return {
          part_id: v.itemId,
          // ⚠️ الراوت بيفهم 'in' مش 'purchase' — بـ'purchase' بينجح ويزوّد
          //    الكمية بس بيسيب دين المورد **صفر** (اتمسك في Phase 0)
          type: 'in',
          qty: v.qty,
          unit_cost: v.unitCost,
          sell_price: v.sell || null,
          total_price: v.grandTotal,
          paid_amount: v.paid,
          payment_method: v.method,
          wallet_type: v.method !== 'deferred' ? v.method : null,
          wallet_id: v.method !== 'deferred' ? v.walletId : null,
          warehouse_id: v.warehouseId,
          location: v.location || '',
          reference_type: 'quick',
          supplier_id: v.supplierId || null,
          note: v.notes,
          use_weighted_avg: v.weightedAvg,
          additional_fees: v.fees,
          distribute_fees: v.distributeFees
        };
      },

      /**
       * ⚠️ قطع الغيار: التوريد نوعه `'in'`، وفيه fallback بالنص لأن
       * الـmigration اللي بتملّى `reference_type='invoice'` ممكن تكون
       * لسه ماشتغلتش على قواعد قديمة — من غيره سطور الفواتير بتتعدّ مرتين.
       */
      isQuickPurchase: function (m) {
        return m && m.type === 'in'
          && Number(m.qty) > 0
          && Number(m.unit_cost) >= 0
          && m.reference_type !== 'invoice'
          && !(m.note && String(m.note).startsWith('فاتورة توريد'));
      },

      itemUpdateBody: function (v) {
        var body = { unit_cost: v.cost };
        if (v.sell > 0) body.sell_price = v.sell;
        if (v.wholesale > 0) body.wholesale_price = v.wholesale;
        return body;
      },

      /** غلاف المرتجع المتعدد — قطع الغيار بتستخدم reference_type/reference_id */
      returnEnvelope: function (v) {
        return { reference_type: v.refType, reference_id: v.refId };
      },

      returnItemBody: function (line) {
        return {
          item_id: line.item_id,
          part_id: line.itemId,
          quantity: line.quantity,
          unit_cost: line.unitCost,
          refund_amount: line.total
        };
      },

      invoiceLineFromApi: function (it) {
        return {
          id: it.id,
          itemId: it.part_id,
          quantity: Number(it.qty != null ? it.qty : it.quantity) || 0,
          unitCost: Number(it.unit_cost != null ? it.unit_cost : it.unit_price) || 0,
          newSell: it.new_sell_price || null,
          newWholesale: it.new_wholesale_price || null
        };
      },

      returnRowQty: function (r) { return Math.abs(Number(r.quantity != null ? r.quantity : r.qty) || 0); },

      /** قطع الغيار مالهاش brand/location — عندها sku ولون */
      infoExtra: function (item) {
        return [
          { label: 'الكود', value: item.sku || '-' },
          { label: 'اللون', value: item.color || '-' }
        ];
      },

      searchFields: function (item) {
        return [item.name, item.category, item.sku, item.barcode];
      }
    }
  };

  var current = null;

  var ItemPurchases = {
    /** نوع الصفحة الحالي — بيتحدد من ?type= أو الافتراضي */
    init: function (type) {
      var t = type || new URLSearchParams(location.search).get('type') || 'accessories';
      if (!CONFIGS[t]) t = 'accessories';
      current = CONFIGS[t];
      return current;
    },

    get cfg() {
      if (!current) this.init();
      return current;
    },

    get type() { return this.cfg.key; },

    /** الكمية من صف — بيقرا الحقل الصح حسب النوع (والتاني كـfallback) */
    qtyOf: function (row) {
      if (!row) return 0;
      var f = this.cfg.fields.qty;
      var v = row[f];
      if (v == null) v = (f === 'qty' ? row.quantity : row.qty);
      return Math.abs(Number(v) || 0);
    },

    /** سعر وحدة التوريد من صف الحركة */
    costOf: function (row) {
      if (!row) return 0;
      var f = this.cfg.fields.unitCost;
      var v = row[f];
      if (v == null) v = (f === 'unit_cost' ? row.unit_price : row.unit_cost);
      return Number(v) || 0;
    },

    /** إجمالي السطر — الإكسسوار من العمود، وقطع الغيار محسوب */
    lineTotalOf: function (row) { return this.cfg.lineTotal(row || {}); },

    /** اسم الصنف من صف */
    nameOf: function (row) {
      if (!row) return '';
      return row[this.cfg.fields.itemName] || row.accessory_name || row.part_name || row.name || '';
    },

    /** معرّف الصنف من صف */
    itemIdOf: function (row) {
      if (!row) return null;
      return row[this.cfg.fields.itemId] || row.accessory_id || row.part_id || null;
    },

    /** الكمية المتاحة على الصنف نفسه (الكتالوج) */
    stockOf: function (item) {
      if (!item) return 0;
      var v = this.cfg.key === 'accessories' ? item.quantity : item.qty;
      if (v == null) v = (item.quantity != null ? item.quantity : item.qty);
      return Number(v) || 0;
    },

    /** تكلفة الصنف الحالية من الكتالوج */
    itemCostOf: function (item) {
      if (!item) return 0;
      return Number(item[this.cfg.fields.itemCost]) || 0;
    },

    /** سعر البيع من الكتالوج (الإكسسوار عنده sale_price و sell_price) */
    sellPriceOf: function (item) {
      if (!item) return 0;
      return Number(item[this.cfg.fields.sellPrice]) || Number(item.sell_price) || Number(item.sale_price) || 0;
    },

    /** الحد الأدنى من الكتالوج */
    minStockOf: function (item) {
      if (!item) return 0;
      return Number(item[this.cfg.fields.minStock]) || 0;
    },

    /**
     * جسم سطر الفاتورة وقت الإرسال.
     * ⚠️ الحالة الداخلية للصفحة بتستخدم أسماء محايدة (item_id/quantity/
     * unit_price)، والتحويل لأسماء الـAPI بيحصل **هنا بس** — عشان مايبقاش
     * فيه اسم حقل خاص بنوع مبعثر في الصفحة.
     */
    invoiceItemBody: function (line) {
      var body = {
        quantity: parseInt(line.quantity) || 0,
        unit_price: parseFloat(line.unit_price) || 0,
        new_sell_price: line.new_sell_price ? parseFloat(line.new_sell_price) : null,
        new_wholesale_price: line.new_wholesale_price ? parseFloat(line.new_wholesale_price) : null,
        warehouse_id: line.warehouse_id || null
      };
      body[this.cfg.fields.itemId] = parseInt(line.item_id);
      // 📍 فاضي = السيرفر ما يلمسش المكان الحالي
      var loc = String(line.location || '').trim();
      if (loc) body.location = loc;
      return body;
    },

    /** هل صف الحركة ده «توريد سريع» يخص الصفحة؟ */
    isQuickPurchase: function (m) { return this.cfg.isQuickPurchase(m); },

    /** جسم تحديث الصنف بعد التوريد — { cost, sell, wholesale } */
    itemUpdateBody: function (v) { return this.cfg.itemUpdateBody(v || {}); },

    /** سطر فاتورة جاي من الـAPI → شكل محايد { id, itemId, quantity, unitCost, ... } */
    invoiceLineFromApi: function (it) { return this.cfg.invoiceLineFromApi(it || {}); },

    /** كمية المرتجع من صف في `purchaseReturns` */
    returnRowQty: function (r) { return this.cfg.returnRowQty(r || {}); },

    /** خانتين إضافيتين في كارت معلومات الصنف */
    infoExtraOf: function (item) { return this.cfg.infoExtra(item || {}); },

    /** هل الصنف ده مطابق لنص بحث في الكتالوج؟ */
    matchesSearch: function (item, term) {
      if (!term) return true;
      var t = String(term).toLowerCase();
      return this.cfg.searchFields(item || {}).some(function (f) {
        return String(f || '').toLowerCase().indexOf(t) !== -1;
      });
    },

    /**
     * جسم المرتجع المتعدد كامل.
     * ⚠️ الغلاف نفسه مختلف بين النوعين (type/purchase_id مقابل
     * reference_type/reference_id) — مش أسماء حقول سطور بس. أي خلط بينهم
     * بيخلّي السيرفر يرمي «معرف التوريد مطلوب» أو يرجّع للحركة الغلط.
     */
    returnBody: function (v) {
      var self = this;
      var body = this.cfg.returnEnvelope({ refType: v.refType, refId: v.refId });
      body.supplier_id = v.supplierId;
      body.items = (v.lines || []).map(function (l) { return self.cfg.returnItemBody(l); });
      body.total_refund = v.totalRefund;
      body.refund_to_wallet = v.refundToWallet;
      body.wallet_type = v.walletType;
      body.wallet_id = v.walletId;
      body.settlement_option = v.settlementOption;
      body.settlement_wallet_type = (v.settlementOption === 'refund_wallet') ? 'mobile_wallet'
        : (v.settlementOption === 'refund_bank') ? 'bank' : null;
      body.settlement_wallet_id = v.settlementWalletId;
      body.reason = v.reason;
      body.notes = v.notes;
      return body;
    },

    /** URL كامل لأي endpoint من الإعداد */
    url: function (name, arg) {
      var e = this.cfg.endpoints[name];
      var path = (typeof e === 'function') ? e(arg) : e;
      return 'elos-db://' + path;
    }
  };

  window.ItemPurchases = ItemPurchases;
})();

