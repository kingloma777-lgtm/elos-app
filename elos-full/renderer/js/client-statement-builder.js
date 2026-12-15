// 📄 كشف حساب العميل — بناء الحركات والإجماليات والرصيد التراكمي في مكان واحد
//
// الشاشة (clients.html loadStatementData) والطباعة والـPDF (clients.js) كانوا كل واحد
// بيبني الكشف لوحده من رد `client-statement`، فاختلفوا: الطباعة/الـPDF مكانش فيها
// «دفع للعميل» خالص ورصيدها بيتجاهله، والصيانة كانت بتتحسب بطريقة تانية. دلوقتي
// التلاتة بيستخدموا الدوال دي، فالمطبوع = اللي على الشاشة بالحرف.
//
//   buildStatementTransactions(stData, opts) → حركات الشاشة (نفس الشكل القديم بالظبط)
//   statementTotals(transactions, opening)   → إجماليات ملخص الشاشة + الرصيد
//   statementLedger(transactions, opening, openingDate)
//       → صفوف بالترتيب الزمني بعليه/دفع/رصيد — نفس منطق renderStatementTable:
//         البيع (+) وبعده سطر «مدفوع مقدم» (−)، التحويل الآجل (+)، دفع للعميل (+)،
//         القيد اليدوي بإشارته، والتحصيل/المرتجع (−).
//   mergeInfoRows(rows, infoRows) → صفوف معلومات بس (مشتريات منه) من غير ما تأثر على الرصيد
//
// دوال نقية (من غير DOM) — tests/client-statement-builder.test.js
(function (root) {
  'use strict';

  const Reason = (typeof module !== 'undefined' && module.exports)
    ? require('./client-statement-reason.js')
    : root.ElosClientStatementReason;

  const deviceCatNames = { mobile: 'موبايل', tablet: 'تابلت', laptop: 'لابتوب', desktop: 'كمبيوتر', printer: 'طابعة', other: 'أخرى' };
  const transferTypeNames = { vodafone_cash: 'فودافون كاش', etisalat_cash: 'اتصالات كاش', orange_cash: 'اورنج كاش', we_pay: 'وي باي', instapay: 'انستاباي', other: 'أخرى' };

  const SALE_TYPES = ['sale', 'accessory_sale', 'repair_part_sale', 'repair_service'];

  // مبلغ الإكسسوار/قطعة الغيار بعد الخصم
  function itemAmount(it) {
    const quantity = Math.abs(it.quantity || 1);
    const unitPrice = it.unit_price || 0;
    const discount = it.discount || 0;
    const calculatedAmount = (unitPrice * quantity) - discount;
    const storedAmount = it.total_price || 0;
    const amountBeforeDiscount = unitPrice * quantity;
    return (Math.abs(storedAmount - amountBeforeDiscount) < 0.01) ? calculatedAmount : storedAmount;
  }

  // ↩️ مرتجع جزئي (status لسه مش returned و returned_quantity > 0): الجزء اللي كان لسه
  //    على العميل من القطع المرتجعة بيتشال — نفس معادلة القائمة (unreturnedShareSQL في db.js):
  //    الباقي = (القيمة − المدفوع) × (غير المرتجع ÷ الكمية).
  function partialReturnCredit(it, amount) {
    const qty = Math.max(1, Math.abs(Number(it.quantity) || 1));
    const returned = Math.min(qty, Math.max(0, Number(it.returned_quantity) || 0));
    if (!(returned > 0)) return 0;
    const due = amount - Number(it.paid_amount || 0);
    return due > 0 ? due * (returned / qty) : 0;
  }

  function repairTicketCost(rt) {
    let cost = Number(rt.total_cost || rt.package_price || 0);
    if (rt.discount_type === 'percentage' && (rt.discount_value || 0) > 0) {
      cost = cost - (cost * Math.min(rt.discount_value, 100) / 100);
    } else if (rt.discount_type === 'fixed' && (rt.discount_value || 0) > 0) {
      cost = Math.max(0, cost - rt.discount_value);
    }
    return cost;
  }

  function reasonLabel(kind, note, clientName) {
    return Reason ? Reason.clientStatementLabel(kind, note, clientName) : (kind === 'payout' ? 'دفع للعميل' : 'تحصيل دفعة');
  }

  /**
   * حركات الكشف من رد client-statement — نفس اللي كانت الشاشة بتبنيه.
   * @param {object} stData رد client-statement
   * @param {{clientName?: string, showItemDetails?: boolean}} opts
   */
  function buildStatementTransactions(stData, opts) {
    const o = opts || {};
    const d = stData || {};
    const showItemDetails = o.showItemDetails !== false;
    const transactions = [];

    (d.sales || []).forEach(s => {
      // تفاصيل الجهاز تتبع نفس إعداد «إظهار تفاصيل الأصناف» في الفواتير.
      let deviceName = 'جهاز غير محدد';
      if (s.device_type && s.device_model) {
        deviceName = `${s.device_type} ${s.device_model}`;
        if (s.device_storage) deviceName += ` ${s.device_storage}`;
      } else if (s.type || s.model) {
        deviceName = [s.type, s.model, s.storage].filter(Boolean).join(' ');
      }
      if (showItemDetails) {
        const details = [
          s.color ? `اللون: ${s.color}` : '',
          s.imei1 ? `IMEI: ${s.imei1}` : '',
          s.imei2 ? `IMEI2: ${s.imei2}` : '',
          Number(s.has_box) === 1 ? 'بالعلبة' : ''
        ].filter(Boolean);
        if (details.length) deviceName += ` — ${details.join(' • ')}`;
      }

      // 💳 السعر − الخصم + الرسوم الإضافية (فايدة/مصاريف التقسيط، رسوم POS) — «عليه» لازم
      //    يطابق رصيد العميل في القائمة (clientBalanceSQL)
      const sellPrice = s.sell_price || 0;
      const discount = s.discount || 0;
      const amount = sellPrice - discount + Number(s.extra_fees || 0);

      if (s.status === 'cancelled') return;

      // ✅ المرتجع = البيعة الأصلية + المدفوع مقدم + سطر المرتجع
      if (s.status === 'returned') {
        const paidNow = Number(s.paid_now || 0);
        // ↩️ المرتجع بيلغي الجزء اللي لسه على العميل من البيعة (القيمة − المدفوع مقدم)، زي رصيد القائمة (clientBalanceSQL: المرتجع = 0).
        const netReturn = Math.max(0, amount - paidNow);
        transactions.push({ id: s.id, type: 'sale', amount, paid_now: 0, discount, description: `${deviceName} (مرتجع)`, created_at: s.created_at, invoice_id: s.id });
        if (paidNow > 0) {
          transactions.push({ id: s.id, type: 'payment', amount: paidNow, description: `مدفوع مقدم - ${deviceName}`, created_at: s.created_at });
        }
        if (netReturn > 0) {
          transactions.push({ id: s.id, type: 'return', amount: netReturn, description: `مرتجع - ${deviceName}`, created_at: s.returned_at || s.created_at });
        }
        return;
      }

      transactions.push({ id: s.id, type: 'sale', amount, paid_now: s.paid_now || 0, discount, description: deviceName, created_at: s.created_at, invoice_id: s.id });
    });

    (d.accessory_sales || []).forEach(a => {
      const accessoryName = a.accessory_name || a.name || 'إكسسوار';
      const quantity = Math.abs(a.quantity || 1);
      const description = quantity > 1 ? `${accessoryName} (${quantity} قطعة)` : accessoryName;

      // ↩️ مرتجع كامل = البيعة + المدفوع مقدم + سطر مرتجع بالباقي — زي الأجهزة وقطع الغيار.
      //    من غيره آجل الإكسسوار المرتجع كان بيفضل على العميل في الكشف والقائمة شايلاه.
      if ((a.status || 'completed') === 'returned') {
        const amount = itemAmount(a);
        const paidNow = Number(a.paid_amount || 0);
        const netReturn = Math.max(0, amount - paidNow);
        transactions.push({ id: a.id, type: 'accessory_sale', amount, paid_now: 0, discount: a.discount || 0, description: `${description} (مرتجع)`, created_at: a.created_at, invoice_id: a.id });
        if (paidNow > 0) {
          transactions.push({ id: a.id, type: 'payment', amount: paidNow, description: `مدفوع مقدم - ${description}`, created_at: a.created_at });
        }
        if (netReturn > 0) {
          transactions.push({ id: a.id, type: 'return', amount: netReturn, description: `مرتجع - ${description}`, created_at: a.returned_at || a.created_at });
        }
        return;
      }

      transactions.push({
        id: a.id, type: 'accessory_sale', amount: itemAmount(a), paid_now: a.paid_amount || 0,
        discount: a.discount || 0, description, created_at: a.created_at, invoice_id: a.id
      });
      const accPartial = partialReturnCredit(a, itemAmount(a));
      if (accPartial > 0) {
        transactions.push({ id: a.id, type: 'return', amount: accPartial, description: `مرتجع جزئي (${a.returned_quantity} من ${quantity}) - ${accessoryName}`, created_at: a.returned_at || a.created_at });
      }
    });

    (d.repair_parts_sales || []).forEach(rp => {
      const partName = rp.part_name || 'قطعة غيار';
      const quantity = Math.abs(rp.quantity || 1);
      const description = quantity > 1 ? `${partName} (${quantity} قطعة)` : partName;
      const discount = rp.discount || 0;
      const amount = itemAmount(rp);

      if ((rp.status || 'completed') === 'returned') {
        const paidNow = Number(rp.paid_amount || 0);
        const netReturn = Math.max(0, amount - paidNow);
        transactions.push({ id: rp.id, type: 'repair_part_sale', amount, paid_now: 0, discount, description: `${description} (مرتجع)`, created_at: rp.created_at, invoice_id: rp.id, invoice_number: rp.invoice_number });
        if (paidNow > 0) {
          transactions.push({ id: rp.id, type: 'payment', amount: paidNow, description: `مدفوع مقدم - ${description}`, created_at: rp.created_at });
        }
        if (netReturn > 0) {
          transactions.push({ id: rp.id, type: 'return', amount: netReturn, description: `مرتجع - ${description}`, created_at: rp.returned_at || rp.created_at });
        }
        return;
      }

      transactions.push({ id: rp.id, type: 'repair_part_sale', amount, paid_now: rp.paid_amount || 0, discount, description, created_at: rp.created_at, invoice_id: rp.id, invoice_number: rp.invoice_number });
      const partPartial = partialReturnCredit(rp, amount);
      if (partPartial > 0) {
        transactions.push({ id: rp.id, type: 'return', amount: partPartial, description: `مرتجع جزئي (${rp.returned_quantity} من ${quantity}) - ${partName}`, created_at: rp.returned_at || rp.created_at });
      }
    });

    // تذاكر الصيانة (تكلفة الخدمة + المدفوع) — بعد الخصم
    (d.repair_tickets || []).forEach(rt => {
      // 🧾 التذاكر المؤجّلة لكشف الحساب متظهرش إلا بعد التسليم (نفس منطق الباك في client-statement)
      if (Number(rt.ledger_defer) === 1 && rt.status !== 'delivered') return;
      const cost = repairTicketCost(rt);
      const paid = Number(rt.total_paid || 0);
      const catName = deviceCatNames[rt.device_category] || rt.device_category || 'جهاز';
      const deviceInfo = [rt.device_brand, rt.device_model].filter(Boolean).join(' ') || catName;
      const desc = `صيانة #${rt.ticket_no} - ${deviceInfo}`;
      if (cost > 0) {
        transactions.push({ id: 'rt-' + rt.id, type: 'repair_service', amount: cost, paid_now: paid, description: desc, created_at: rt.created_at });
      } else if (paid > 0) {
        // 💵 تذكرة لسه ما اتسعّرتش (التكلفة 0) والعميل دفع عربون: الفلوس دي مادفوعة فعلاً
        //    ورصيد القائمة (clientBalanceSQL: التكلفة − المدفوع) بيخصمها — فلازم تظهر في
        //    الكشف كسطر دفع، وإلا رصيد الكشف يطلع أكبر من القائمة بقيمة العربون.
        //    أول ما التذكرة تتسعّر بيرجع سطر الصيانة + «مدفوع مقدم» العادي بداله (مفيش عدّ مزدوج).
        transactions.push({ id: 'rt-' + rt.id, type: 'payment', amount: paid, description: `مدفوع مقدم - ${desc}`, created_at: rt.created_at });
      } else if (paid < 0) {
        // المسترد أكبر من المدفوع على تذكرة من غير تكلفة → بيزوّد اللي على العميل (زي القائمة)
        transactions.push({ id: 'rt-' + rt.id, type: 'payout', amount: -paid, description: `مسترد للعميل - ${desc}`, created_at: rt.created_at });
      }
    });

    // تحويلات آجلة (مدين = مبلغ التحويل + العمولة)
    (d.deferred_transfers || []).forEach(mt => {
      const totalDebt = Number(mt.transfer_amount || 0) + Number(mt.commission || 0);
      const typeName = transferTypeNames[mt.transfer_type] || mt.transfer_type || 'تحويل';
      transactions.push({
        id: 'mt-' + mt.id, type: 'deferred_transfer', amount: totalDebt, paid_now: 0,
        description: 'تحويل آجل - ' + typeName + ' (مبلغ ' + (mt.transfer_amount || 0) + ' + عمولة ' + (mt.commission || 0) + ')',
        created_at: mt.created_at
      });
    });

    // 📝 التحصيل/الدفع للعميل: «تحصيل دفعة» / «دفع للعميل» + السبب لو اتكتب (client-statement-reason.js)
    (d.payments || []).forEach(p => {
      transactions.push({ id: p.id, type: 'payment', amount: p.amount || 0, description: reasonLabel('payment', p.note, o.clientName), created_at: p.created_at });
    });
    (d.payouts || []).forEach(p => {
      transactions.push({ id: p.id, type: 'payout', amount: p.amount || 0, description: reasonLabel('payout', p.note, o.clientName), created_at: p.created_at });
    });

    (d.adjustments || []).forEach(a => {
      transactions.push({
        id: a.id, type: 'adjustment',
        amount: Number(a.amount) || 0, // موجب = دين على العميل، سالب = لصالحه
        description: a.description || 'قيد يدوي',
        created_at: a.created_at
      });
    });

    return transactions;
  }

  /** إجماليات الملخص — نفس updateStatementSummary في الشاشة. */
  function statementTotals(transactions, openingBalance) {
    let totalSales = 0, totalPayments = 0, totalReturns = 0, totalAdjustments = 0, totalPayouts = 0;
    (transactions || []).forEach(t => {
      if (SALE_TYPES.includes(t.type)) {
        totalSales += t.amount;
        if (t.paid_now) totalPayments += t.paid_now;
      } else if (t.type === 'deferred_transfer') {
        totalSales += t.amount;
      } else if (t.type === 'return') {
        totalReturns += t.amount;
      } else if (t.type === 'payment') {
        totalPayments += t.amount;
      } else if (t.type === 'adjustment') {
        totalAdjustments += t.amount;
      } else if (t.type === 'payout') {
        // دفع للعميل = فلوس خرجت له → بتزوّد اللي عليه (زي clientBalanceSQL)
        totalPayouts += Math.abs(t.amount || 0);
      }
    });
    const opening = Number(openingBalance) || 0;
    const currentBalance = opening + totalSales - totalPayments - totalReturns + totalAdjustments + totalPayouts;
    return { totalSales, totalPayments, totalReturns, totalAdjustments, totalPayouts, currentBalance };
  }

  /**
   * صفوف الكشف بالترتيب الزمني مع الرصيد التراكمي — نفس منطق renderStatementTable.
   * كل صف: { date, type, description, debit, credit, balance }
   * type: opening | sale | accessory_sale | repair_part_sale | repair_service | prepaid |
   *       deferred_transfer | return | payment | payout | adjustment
   */
  function statementLedger(transactions, openingBalance, openingDate) {
    const opening = Number(openingBalance) || 0;
    const rows = [];
    let bal = opening;
    if (opening !== 0) {
      rows.push({ date: openingDate, type: 'opening', description: 'رصيد افتتاحي', debit: opening > 0 ? opening : 0, credit: opening < 0 ? Math.abs(opening) : 0, balance: bal });
    }
    const sorted = [...(transactions || [])].sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    sorted.forEach(t => {
      const amount = Math.abs(t.amount);
      const isSale = SALE_TYPES.includes(t.type);
      const desc = t.description || (isSale ? `فاتورة رقم ${t.invoice_id || t.id}` : 'تحصيل دفعة');
      if (t.type === 'payout' || t.type === 'deferred_transfer') {
        bal += amount;
        rows.push({ date: t.created_at, type: t.type, description: t.type === 'payout' ? (t.description || 'دفع للعميل') : desc, debit: amount, credit: 0, balance: bal });
      } else if (t.type === 'adjustment') {
        bal += t.amount;
        rows.push({ date: t.created_at, type: 'adjustment', description: desc, debit: t.amount >= 0 ? amount : 0, credit: t.amount >= 0 ? 0 : amount, balance: bal });
      } else if (isSale) {
        bal += amount;
        rows.push({ date: t.created_at, type: t.type, description: (t.type === 'repair_service' ? '' : 'بيع ') + desc, debit: amount, credit: 0, balance: bal });
        const paidNow = Number(t.paid_now || 0);
        if (paidNow > 0) {
          bal -= paidNow;
          rows.push({ date: t.created_at, type: 'prepaid', description: `مدفوع مقدم - ${desc}`, debit: 0, credit: paidNow, balance: bal });
        }
      } else {
        // تحصيل / مرتجع / مدفوع مقدم لبيعة مرتجعة
        bal -= amount;
        rows.push({ date: t.created_at, type: t.type === 'return' ? 'return' : 'payment', description: desc, debit: 0, credit: amount, balance: bal });
      }
    });
    return rows;
  }

  /**
   * صفوف معلومات بس (debit = credit = 0، زي «شراء منه») في مكانها الزمني،
   * والرصيد بتاعها = رصيد الصف اللي قبلها. الرصيد الافتتاحي يفضل أول صف.
   */
  function mergeInfoRows(rows, infoRows) {
    const head = rows.length && rows[0].type === 'opening' ? [rows[0]] : [];
    const rest = rows.slice(head.length).map((r, i) => ({ r, k: 0, i }));
    (infoRows || []).forEach((r, i) => rest.push({ r: Object.assign({ debit: 0, credit: 0 }, r), k: 1, i }));
    rest.sort((a, b) => (new Date(a.r.date) - new Date(b.r.date)) || (a.k - b.k) || (a.i - b.i));
    const out = head.slice();
    let bal = head.length ? head[0].balance : 0;
    rest.forEach(({ r, k }) => {
      if (k === 1) out.push(Object.assign({}, r, { balance: bal }));
      else { bal = r.balance; out.push(r); }
    });
    return out;
  }

  /**
   * الطباعة والـPDF (clients.js): صفوف بعليه/دفع/رصيد + الملخص — من نفس حركات وإجماليات الشاشة.
   * المشتريات من العميل صفوف معلومات بس (عليه = دفع = 0) زي ما كانت في المطبوع.
   * @param {object} stData رد client-statement
   * @param {object} client { name, opening_balance, created_at }
   * @param {{showItemDetails?: boolean, money?: (n:number)=>string}} opts
   */
  function printableStatement(stData, client, opts) {
    const o = opts || {};
    const c = client || {};
    const money = typeof o.money === 'function' ? o.money : (n) => String(Number(n || 0));
    const transactions = buildStatementTransactions(stData, { clientName: c.name, showItemDetails: o.showItemDetails });
    const openingBalance = c.opening_balance || 0;
    const totals = statementTotals(transactions, openingBalance);
    const purchases = (stData && stData.purchases) || [];
    const purchaseRows = purchases.map(p => ({
      date: p.created_at,
      type: 'purchase',
      description: `شراء منه: ${p.type || 'جهاز'} ${p.model || ''} ${p.storage || ''} (${money(p.total_cost)} - مدفوع)`.trim(),
      isPurchase: true
    }));
    const ledger = statementLedger(transactions, openingBalance, c.created_at || new Date().toISOString());
    return {
      rows: mergeInfoRows(ledger, purchaseRows),
      summary: {
        totalSales: totals.totalSales,
        totalPaidNow: 0, // المدفوع مقدم جوه totalPayments (زي ملخص الشاشة)
        totalPayments: totals.totalPayments,
        totalReturns: totals.totalReturns,
        totalAdjustments: totals.totalAdjustments,
        totalPayouts: totals.totalPayouts,
        totalPurchases: purchases.reduce((sum, p) => sum + (p.total_cost || 0), 0),
        currentBalance: totals.currentBalance
      }
    };
  }

  const api = { buildStatementTransactions, statementTotals, statementLedger, mergeInfoRows, printableStatement, repairTicketCost, itemAmount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ElosClientStatementBuilder = api;
})(typeof window !== 'undefined' ? window : globalThis);

