// db/loyalty.js — نظام نقاط الولاء للعملاء
// ═══════════════════════════════════════════════════════════════════
// مصدر الحقيقة = دفتر قيود append-only (loyalty_transactions).
// clients.loyalty_points رصيد مخزّن بيتعاد حسابه من مجموع الدفتر مع كل
// كتابة جوه نفس المعاملة — عشان القوايم تبقى سريعة من غير احتمال drift.
//
// قواعد أساسية:
//  • النقاط أعداد صحيحة، والكسب بـ floor تراكمي لكل فاتورة:
//      delta = floor(المدفوع_بعد/المعدل) − floor(المدفوع_قبل/المعدل)
//    كده تقسيم الدفعات عمره ما يضيّع أو يزوّد نقطة مقارنة بالدفع مرة واحدة.
//  • الكسب على المدفوع فعلاً بس — الآجل بياخد نقطه وقت التحصيل.
//  • الاستبدال بيتسجل كخصم على الفاتورة (مش كدفعة) عشان حارس «البيع الشبح»
//    في db.js يفضل شغال زي ما هو.
//
// كل الدوال synchronous (better-sqlite3) عشان تتنادى من جوه المعاملات
// الموجودة — لازم تفضل كده.
// ═══════════════════════════════════════════════════════════════════

const CATEGORY_SETTING_KEYS = {
  device: 'loyaltyEgpPerPointDevices',
  accessory: 'loyaltyEgpPerPointAccessories',
  repair_part: 'loyaltyEgpPerPointRepairs'
};

// أنواع المراجع اللي بتتربط بفئة كسب
const REF_TYPE_CATEGORY = {
  sale: 'device',
  accessory_sale: 'accessory',
  repair_part_sale: 'repair_part'
};

function readSetting(db, key) {
  try {
    return db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key)?.value;
  } catch (e) {
    return undefined;
  }
}

function numSetting(db, key, fallback) {
  const raw = readSetting(db, key);
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * إعدادات النظام. بتتقري من جدول settings في كل نداء — الاستعلام رخيص
 * (مفتاح unique) والتغيير من الإعدادات بيسري فوراً من غير كاش يبوّظ.
 */
function getLoyaltyConfig(db) {
  return {
    enabled: readSetting(db, 'loyaltyEnabled') === 'true',
    rates: {
      device: numSetting(db, CATEGORY_SETTING_KEYS.device, 100),
      accessory: numSetting(db, CATEGORY_SETTING_KEYS.accessory, 20),
      repair_part: numSetting(db, CATEGORY_SETTING_KEYS.repair_part, 50)
    },
    pointValue: numSetting(db, 'loyaltyPointValueEgp', 0.5),
    maxRedeemPct: Math.min(100, numSetting(db, 'loyaltyMaxRedeemPercent', 50)),
    minRedeemPoints: Math.max(1, Math.floor(numSetting(db, 'loyaltyMinRedeemPoints', 1)))
  };
}

/** رصيد العميل الحقيقي من الدفتر (مش من العمود المخزّن) */
function getBalance(db, clientId) {
  if (!clientId) return 0;
  const row = db.prepare(
    `SELECT COALESCE(SUM(points), 0) AS pts FROM loyalty_transactions WHERE client_id = ?`
  ).get(clientId);
  return Number(row?.pts || 0);
}

/** إعادة حساب العمود المخزّن من الدفتر — بيتنادى بعد كل كتابة */
function syncCachedBalance(db, clientId) {
  db.prepare(`
    UPDATE clients
    SET loyalty_points = (
      SELECT COALESCE(SUM(points), 0) FROM loyalty_transactions WHERE client_id = ?
    )
    WHERE id = ?
  `).run(clientId, clientId);
}

/**
 * كتابة قيد في الدفتر + تحديث الرصيد المخزّن.
 * بيرجع id القيد، أو null لو النقاط صفر أو حصل تعارض مع ux_loyalty_once
 * (يعني القيد اتسجل قبل كده — الطلب اتبعت تاني).
 */
function insertLoyaltyTx(db, { clientId, kind, points, refType, refId, amountEgp, rateUsed, note, userId, username }) {
  const pts = Math.trunc(Number(points) || 0);
  if (!clientId || !pts) return null;

  try {
    const info = db.prepare(`
      INSERT INTO loyalty_transactions
        (client_id, kind, points, ref_type, ref_id, amount_egp, rate_used, note, user_id, username)
      VALUES (@clientId, @kind, @points, @refType, @refId, @amountEgp, @rateUsed, @note, @userId, @username)
    `).run({
      clientId,
      kind,
      points: pts,
      refType: refType || null,
      refId: refId != null ? String(refId) : null,
      amountEgp: amountEgp != null ? Number(amountEgp) : null,
      rateUsed: rateUsed != null ? Number(rateUsed) : null,
      note: note || null,
      userId: userId || null,
      username: username || null
    });
    syncCachedBalance(db, clientId);
    // هوك اختياري بيوصّله db.js — بيعلّم loyalty_transactions وclients كمتغيّرين
    // عشان الـ sync وأي تحديث واجهة معتمد على العلامات دي ميتأخرش
    if (typeof module.exports.onWrite === 'function') {
      try { module.exports.onWrite(); } catch (_) {}
    }
    return info.lastInsertRowid;
  } catch (e) {
    // تعارض الفهرس الفريد = القيد اتسجل قبل كده (retry) — مش خطأ
    if (String(e.message || '').includes('UNIQUE constraint failed')) return null;
    throw e;
  }
}

/** مجموع النقاط المكتسبة على مرجع معيّن (كل الدفعات) */
function earnedForRef(db, refType, refId) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(points), 0) AS pts FROM loyalty_transactions
    WHERE kind = 'earn' AND ref_type = ? AND ref_id = ?
  `).get(refType, String(refId));
  return Number(row?.pts || 0);
}

/** المدفوع اللي اتحسبت عليه نقاط قبل كده لنفس المرجع (للـ floor التراكمي) */
function accruedAmountForRef(db, refType, refId) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(amount_egp), 0) AS amt FROM loyalty_transactions
    WHERE kind = 'earn' AND ref_type = ? AND ref_id = ?
  `).get(refType, String(refId));
  return Number(row?.amt || 0);
}

/**
 * كسب نقاط على بيعة.
 * netTotal = صافي الفاتورة (بعد الخصم + الرسوم) — سقف للمدفوع المحتسب.
 * paidNow  = المدفوع فعلاً دلوقتي.
 * بيستخدم floor تراكمي: لو الفاتورة دي اتحسبلها نقاط قبل كده (دفعة سابقة)
 * بنكمّل من عند ما وقفنا بدل ما نحسب من الأول.
 */
function accrueOnSale(db, { clientId, category, netTotal, paidNow, refType, refId, isWholesale, userId, username, note }) {
  try {
    if (!clientId) return 0;
    if (isWholesale) return 0; // الجملة برّه برنامج الولاء (قطاعي بس)

    const cfg = getLoyaltyConfig(db);
    if (!cfg.enabled) return 0;

    const rate = cfg.rates[category];
    if (!(rate > 0)) return 0;

    const cap = Math.max(0, Number(netTotal) || 0);
    const paid = Math.max(0, Math.min(Number(paidNow) || 0, cap));
    if (paid <= 0) return 0;

    const already = accruedAmountForRef(db, refType, refId);
    const cumBefore = Math.max(0, Math.min(already, cap));
    const cumAfter = Math.max(cumBefore, Math.min(already + paid, cap));

    const delta = Math.floor(cumAfter / rate) - Math.floor(cumBefore / rate);
    if (delta <= 0) return 0;

    insertLoyaltyTx(db, {
      clientId,
      kind: 'earn',
      points: delta,
      refType,
      refId,
      amountEgp: cumAfter - cumBefore,
      rateUsed: rate,
      note: note || null,
      userId,
      username
    });
    return delta;
  } catch (e) {
    console.warn('[LOYALTY] accrueOnSale failed:', e.message);
    return 0;
  }
}

/**
 * فواتير العميل المفتوحة مرتّبة بالأقدم — أساس توزيع تحصيل الدين (FIFO).
 * كل عنصر: { refType, refId, category, net, prepaid, createdAt }
 * العناصر اللي مالهاش فئة كسب (الافتتاحي/التحويلات/الصيانة) بتترجع بـ
 * category=null عشان تمتص نصيبها من التحصيل من غير ما تدي نقاط.
 */
function getOpenCreditItems(db, clientId) {
  const items = [];

  const opening = db.prepare(`SELECT COALESCE(opening_balance, 0) AS ob, created_at FROM clients WHERE id = ?`).get(clientId);
  if (opening && Number(opening.ob) > 0) {
    items.push({
      refType: 'opening', refId: `client_${clientId}`, category: null,
      net: Number(opening.ob), prepaid: 0, createdAt: opening.created_at || '0000'
    });
  }

  // ⚠️ صيغة الصافي هنا لازم تطابق صيغة الدين في السيستم (clientBalanceSQL في
  //    db.js) بالظبط — من غير الرسوم الإضافية. لو اختلفت، التوزيع FIFO هيحسب
  //    فواتير مقفولة كإنها مفتوحة وياكل نصيب الفواتير اللي بعدها.
  db.prepare(`
    SELECT id, (sell_price - discount) AS net, paid_now, created_at,
           COALESCE(is_wholesale, 0) AS is_wholesale
    FROM sales WHERE client_id = ? AND status = 'completed'
  `).all(clientId).forEach(r => items.push({
    refType: 'sale', refId: r.id,
    category: r.is_wholesale ? null : 'device',
    net: Number(r.net || 0), prepaid: Number(r.paid_now || 0), createdAt: r.created_at
  }));

  // ⚠️ الجملة برّه برنامج الولاء — نفس استثناء accrueOnSale. من غير الفلتر ده
  //    بيعة الجملة الآجلة كانت بتكسب بمعدل القطاعي كامل وقت تحصيل دينها.
  db.prepare(`
    SELECT id, total_price AS net, paid_amount, created_at,
           COALESCE(is_wholesale, 0) AS is_wholesale
    FROM accessory_movements
    WHERE client_id = ? AND type = 'sale' AND (status IS NULL OR status != 'returned')
  `).all(clientId).forEach(r => items.push({
    refType: 'accessory_sale', refId: r.id,
    category: r.is_wholesale ? null : 'accessory',
    net: Number(r.net || 0), prepaid: Number(r.paid_amount || 0), createdAt: r.created_at
  }));

  db.prepare(`
    SELECT id, total_price AS net, paid_amount, created_at,
           COALESCE(is_wholesale, 0) AS is_wholesale
    FROM repair_parts_pos_sales
    WHERE client_id = ? AND (status IS NULL OR status != 'returned')
  `).all(clientId).forEach(r => items.push({
    refType: 'repair_part_sale', refId: r.id,
    category: r.is_wholesale ? null : 'repair_part',
    net: Number(r.net || 0), prepaid: Number(r.paid_amount || 0), createdAt: r.created_at
  }));

  // ديون من غير فئة كسب — بتمتص نصيبها من التحصيل عشان الترتيب يفضل صح
  try {
    db.prepare(`
      SELECT id, (transfer_amount + COALESCE(commission, 0)) AS net, created_at
      FROM money_transfers WHERE client_id = ?
    `).all(clientId).forEach(r => items.push({
      refType: 'money_transfer', refId: r.id, category: null,
      net: Number(r.net || 0), prepaid: 0, createdAt: r.created_at
    }));
  } catch (e) { /* الجدول ممكن ميكونش موجود في نسخ قديمة */ }

  // تذاكر الصيانة — بتكسب بمعدل الصيانة لما دينها يتحصّل من «تحصيل من عميل».
  // ⚠️ نفس صيغة دين الصيانة في clientBalanceSQL وراوت clients-payment بالظبط
  //    (الفلاتر + الخصم + COALESCE(total_cost, package_price)) — أي اختلاف
  //    هيخلي التوزيع يحسب فواتير مقفولة كإنها مفتوحة.
  // المدفوعات المباشرة على التذكرة (repair_payments) بتتحسب prepaid هنا، وبتكسب
  //    نقاطها وقت الدفع من راوت repairs/:id/payments بنفس المرجع repair_ticket —
  //    فالتحصيل من الحساب بيكمّل من accruedAmountForRef ومفيش كسب مرتين.
  try {
    db.prepare(`
      SELECT rt.id,
        (CASE
          WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0
            THEN COALESCE(rt.total_cost, rt.package_price, 0) * (1 - MIN(rt.discount_value, 100) / 100.0)
          WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0
            THEN MAX(0, COALESCE(rt.total_cost, rt.package_price, 0) - rt.discount_value)
          ELSE COALESCE(rt.total_cost, rt.package_price, 0)
        END) AS net,
        COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                  FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0) AS prepaid,
        rt.created_at
      FROM repair_tickets rt
      WHERE rt.client_id = ?
        AND rt.status NOT IN ('cancelled','refunded')
        AND COALESCE(rt.cancel_pending, 0) = 0
        AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')
    `).all(clientId).forEach(r => items.push({
      refType: 'repair_ticket', refId: r.id, category: 'repair_part',
      net: Number(r.net || 0), prepaid: Math.max(0, Number(r.prepaid || 0)), createdAt: r.created_at
    }));
  } catch (e) { /* الجدول ممكن ميكونش موجود في نسخ قديمة */ }

  return items
    .filter(it => it.net > 0)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

/**
 * كسب نقاط على تحصيل دين — توزيع FIFO على الفواتير المفتوحة (الأقدم أولاً).
 * priorPayments = مجموع التحصيلات السابقة للعميل (من غير التحصيل الحالي)،
 * بيتستخدم عشان نعرف الفواتير اللي اتقفلت قبل كده ونبدأ من عند حدّها.
 * القيد بيتسجل بمرجع الفاتورة الأصلية (مش السند) عشان عكس المرتجع يبقى دقيق.
 */
function accrueOnClientPayment(db, { clientId, amount, priorPayments, paymentRef, userId, username }) {
  try {
    if (!clientId) return 0;
    const cfg = getLoyaltyConfig(db);
    if (!cfg.enabled) return 0;

    let newMoney = Math.max(0, Number(amount) || 0);
    if (newMoney <= 0) return 0;

    let consumed = Math.max(0, Number(priorPayments) || 0);
    const items = getOpenCreditItems(db, clientId);
    let totalPoints = 0;

    for (const item of items) {
      if (newMoney <= 0) break;

      // المتبقي على الفاتورة دي بعد المقدم
      const remaining = Math.max(0, item.net - item.prepaid);
      if (remaining <= 0) continue;

      // التحصيلات السابقة بتاكل من الفواتير الأقدم الأول
      const fromPrior = Math.min(consumed, remaining);
      consumed -= fromPrior;

      const stillOpen = remaining - fromPrior;
      if (stillOpen <= 0) continue;

      const slice = Math.min(newMoney, stillOpen);
      newMoney -= slice;

      if (!item.category) continue; // دين من غير فئة كسب — بيمتص بس
      const rate = cfg.rates[item.category];
      if (!(rate > 0)) continue;

      // floor تراكمي على إجمالي المحصّل للفاتورة دي.
      // الأساس = الأكبر من (المقدم + التحصيلات السابقة) ودفتر القيود نفسه
      // (accruedAmountForRef) — من غير الدفتر، تعديل الفاتورة بتصفير العربون
      // أو حذف سند قبض كانوا بيفتحوا الباب لإعادة كسب نفس الجنيهات (مضاعفة).
      const ledgerBase = accruedAmountForRef(db, item.refType, item.refId);
      const paidBefore = Math.min(item.net, Math.max(item.prepaid + fromPrior, ledgerBase));
      const paidAfter = Math.min(item.net, paidBefore + slice);

      const delta = Math.floor(paidAfter / rate) - Math.floor(paidBefore / rate);
      if (delta <= 0) continue;

      insertLoyaltyTx(db, {
        clientId,
        kind: 'earn',
        points: delta,
        refType: item.refType,
        refId: item.refId,
        amountEgp: paidAfter - paidBefore,
        rateUsed: rate,
        note: paymentRef ? `تحصيل دين — سند #${paymentRef}` : 'تحصيل دين',
        userId,
        username
      });
      totalPoints += delta;
    }

    return totalPoints;
  } catch (e) {
    console.warn('[LOYALTY] accrueOnClientPayment failed:', e.message);
    return 0;
  }
}

/**
 * عكس نقاط الكسب المرتبطة بمرجع بيعة (مرتجع/إلغاء).
 * fraction = 1 للمرتجع الكامل، أو المرتجع/الإجمالي للجزئي.
 * فيه clamp على المتبقي غير المعكوس عشان المرتجعات المتتالية متتجاوزش الأصل.
 * ملاحظة: النقاط اللي العميل استبدلها متترجعش هنا — الرفند محسوب أصلاً على
 * السعر بعد الخصم. لو فيه حالة استثنائية، فيه تسوية يدوية للمدير.
 */
function reverseForSaleRef(db, { refType, refId, fraction = 1, note, userId, username }) {
  try {
    if (!(fraction > 0)) return 0;
    const f = Math.min(1, Number(fraction) || 0);

    const rows = db.prepare(`
      SELECT client_id, COALESCE(SUM(points), 0) AS pts FROM loyalty_transactions
      WHERE kind = 'earn' AND ref_type = ? AND ref_id = ?
      GROUP BY client_id
    `).all(refType, String(refId));

    let total = 0;
    for (const row of rows) {
      const earned = Number(row.pts || 0);
      if (earned <= 0) continue;

      const revRow = db.prepare(`
        SELECT COALESCE(SUM(-points), 0) AS pts FROM loyalty_transactions
        WHERE kind = 'reverse' AND ref_type = ? AND ref_id = ? AND client_id = ?
      `).get(refType, String(refId), row.client_id);
      const alreadyReversed = Number(revRow?.pts || 0);

      const remaining = earned - alreadyReversed;
      if (remaining <= 0) continue;

      const toReverse = f >= 1 ? remaining : Math.min(remaining, Math.floor(earned * f));
      if (toReverse <= 0) continue;

      insertLoyaltyTx(db, {
        clientId: row.client_id,
        kind: 'reverse',
        points: -toReverse,
        refType,
        refId,
        note: note || 'عكس نقاط - مرتجع',
        userId,
        username
      });
      total += toReverse;
    }
    return total;
  } catch (e) {
    console.warn('[LOYALTY] reverseForSaleRef failed:', e.message);
    return 0;
  }
}

/**
 * إرجاع النقاط اللي اتستبدلت (redeem) على مرجع — لما الفاتورة/التذكرة تتلغى فالخصم بقى
 * بلا مقابل. بيتسجّل كـ`adjust` موجب بنفس المرجع، وبيرجّع بس اللي ما اترجعش قبل كده.
 */
function restoreRedeemedForRef(db, { refType, refId, note, userId, username }) {
  try {
    const rows = db.prepare(`
      SELECT client_id,
        COALESCE(SUM(CASE WHEN kind = 'redeem' THEN -points ELSE 0 END), 0) AS redeemed,
        COALESCE(SUM(CASE WHEN kind = 'adjust' AND points > 0 THEN points ELSE 0 END), 0) AS restored
      FROM loyalty_transactions WHERE ref_type = ? AND ref_id = ? GROUP BY client_id
    `).all(refType, String(refId));
    let total = 0;
    for (const row of rows) {
      const remaining = Number(row.redeemed || 0) - Number(row.restored || 0);
      if (remaining <= 0) continue;
      insertLoyaltyTx(db, { clientId: row.client_id, kind: 'adjust', points: remaining, refType, refId, note: note || 'إرجاع نقاط مستبدلة - إلغاء', userId, username });
      total += remaining;
    }
    return total;
  } catch (e) {
    console.warn('[LOYALTY] restoreRedeemedForRef failed:', e.message);
    return 0;
  }
}
/**
 * التراجع عن عكس (تذكرة اتلغت ثم رجعت شغل): بيرجّع النقاط اللي اتعكست على المرجع
 * كـ`adjust` موجب. بيسيب `accruedAmountForRef` زي ما هو فالدفعات الجاية ما بتكسبش مرتين.
 */
function undoReversalForRef(db, { refType, refId, note, userId, username }) {
  try {
    const rows = db.prepare(`
      SELECT client_id,
        COALESCE(SUM(CASE WHEN kind = 'reverse' THEN -points ELSE 0 END), 0) AS reversed,
        COALESCE(SUM(CASE WHEN kind = 'adjust' AND points > 0 AND note LIKE 'إرجاع نقاط معكوسة%' THEN points ELSE 0 END), 0) AS undone
      FROM loyalty_transactions WHERE ref_type = ? AND ref_id = ? GROUP BY client_id
    `).all(refType, String(refId));
    let total = 0;
    for (const row of rows) {
      const remaining = Number(row.reversed || 0) - Number(row.undone || 0);
      if (remaining <= 0) continue;
      insertLoyaltyTx(db, { clientId: row.client_id, kind: 'adjust', points: remaining, refType, refId, note: note || 'إرجاع نقاط معكوسة - تراجع عن الإلغاء', userId, username });
      total += remaining;
    }
    return total;
  } catch (e) {
    console.warn('[LOYALTY] undoReversalForRef failed:', e.message);
    return 0;
  }
}
module.exports = {
  CATEGORY_SETTING_KEYS,
  restoreRedeemedForRef,
  undoReversalForRef,
  REF_TYPE_CATEGORY,
  getLoyaltyConfig,
  getBalance,
  syncCachedBalance,
  insertLoyaltyTx,
  earnedForRef,
  accruedAmountForRef,
  accrueOnSale,
  accrueOnClientPayment,
  getOpenCreditItems,
  reverseForSaleRef
};

