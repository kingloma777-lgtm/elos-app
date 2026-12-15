// ═══════════════════════════════════════════════════════════════════
// db/purchase-edit.js — تعديل فواتير المشتريات (أجهزة + فواتير التوريد)
// ───────────────────────────────────────────────────────────────────
// طلب الموظفين (2026-11-01): غلطة في فاتورة توريد أجهزة أو قطع غيار بعد
// الحفظ مالهاش تصليح غير الحذف وإعادة الإدخال — والحذف بيمسح الجهاز
// (باركود جديد) وبيترفض أصلاً لو جهاز واحد في الفاتورة اتباع.
//
// القواعد اللي الملف ده بيملكها (الحساب بس — مفيش كتابة غير في apply*):
//
//  1) **التعديل تصحيح مع المورد، مش «تغيير سعر» مخزون** (قرار أسامة):
//     مفيش قيد إعادة تقييم. اللي اتغيّر بيتسجّل **قيد فرق** في دفتر المورد
//     بنفس مرجع التوريد — القيود القديمة مابتتلمسش (زي supplierSaleEditAdjust).
//       • الإجمالي زاد  → قيد purchase بالفرق      (المشتق +)
//       • الإجمالي قلّ  → قيد adjustment بالسالب    (المشتق −)
//       • المدفوع زاد   → قيد payment بالفرق        (المشتق −)
//       • المدفوع قلّ   → قيد adjustment بالموجب    (المشتق +)
//     وكل قيد بيحرّك suppliers.balance **بنفس أثره على المشتق بالظبط**
//     (ledgerEffect = نسخة حرفية من stats.supplierBalanceSQL)، فالمشتق =
//     المخزّن بالبناء. تغيير المورد = عكس الإجمالي والمدفوع على القديم
//     وتسجيلهم كاملين على الجديد — الدين بيتنقل مش بيتبخر.
//
//  2) **الخزنة**: الفرق في المدفوع حركة جديدة على نفس المرجع — زيادة =
//     purchase (حارس السالب بيفحصها)، نقص = deposit «تصحيح». تغيير المحفظة
//     = رجوع المدفوع للمحفظة القديمة وصرفه من الجديدة.
//
//  3) **المخزون**: الجهاز المباع تكلفته بس اللي تتصحّح، المحجوز/المرتجع/
//     التالف/المؤرشف مايتلمسش، وقطع الغيار مايقلّش رصيدها تحت اللي اتصرف.
// ═══════════════════════════════════════════════════════════════════
'use strict';

const { roundMoney } = require('./money');
const { deleteWithTombstones } = require('./cloud-tombstones');

const EPS = 0.005;
const r2 = (v) => roundMoney(Number(v) || 0);
const nz = (v) => Math.abs(Number(v) || 0) >= EPS;

/**
 * أثر قيد واحد على رصيد المورد المشتق — **نسخة حرفية** من
 * stats.supplierBalanceSQL. لو الصيغة هناك اتغيّرت لازم تتغيّر هنا،
 * وإلا قيود الفرق هتحرّك المخزّن بقيمة غير اللي المشتق شايفها.
 */
function ledgerEffect(type, amount) {
  const a = Number(amount) || 0;
  switch (type) {
    case 'purchase': case 'opening': case 'receipt': return a;
    case 'payment': case 'return': return -Math.abs(a);
    case 'adjustment': return a;
    case 'sale': return -a;
    case 'sale_return': return a;
    default: return 0;
  }
}

/**
 * خطة قيود المورد لتعديل توريد واحد.
 * old/next: { supplierId, total, paid } — paid = المدفوع فعلاً (شامل التسوية).
 * بيرجّع [{ supplierId, type, amount, kind, note }] بالترتيب اللي يتكتب بيه.
 */
function planSupplierEntries(old, next, label) {
  const o = { supplierId: old && old.supplierId ? Number(old.supplierId) : null, total: r2(old && old.total), paid: r2(old && old.paid) };
  const n = { supplierId: next && next.supplierId ? Number(next.supplierId) : null, total: r2(next && next.total), paid: r2(next && next.paid) };
  const tag = label ? ` ${label}` : '';
  const out = [];

  const totalEntry = (sid, delta, note) => {
    if (!nz(delta)) return;
    out.push(delta > 0
      ? { supplierId: sid, type: 'purchase', amount: r2(delta), kind: 'total', note }
      : { supplierId: sid, type: 'adjustment', amount: r2(delta), kind: 'total', note });
  };
  const paidEntry = (sid, delta, note) => {
    if (!nz(delta)) return;
    out.push(delta > 0
      ? { supplierId: sid, type: 'payment', amount: r2(delta), kind: 'paid', note }
      : { supplierId: sid, type: 'adjustment', amount: r2(-delta), kind: 'paid', note });
  };

  if (o.supplierId && o.supplierId === n.supplierId) {
    totalEntry(o.supplierId, n.total - o.total, `تعديل${tag}: الإجمالي ${o.total} ← ${n.total}`);
    paidEntry(o.supplierId, n.paid - o.paid, `تعديل${tag}: المدفوع ${o.paid} ← ${n.paid}`);
    return out;
  }
  // المورد اتغيّر (أو اتضاف/اتشال): عكس كامل على القديم وتسجيل كامل على الجديد
  if (o.supplierId) {
    totalEntry(o.supplierId, -o.total, `تعديل${tag}: الفاتورة اتنقلت لمورد تاني (إلغاء الإجمالي ${o.total})`);
    paidEntry(o.supplierId, -o.paid, `تعديل${tag}: الفاتورة اتنقلت لمورد تاني (إلغاء المدفوع ${o.paid})`);
  }
  if (n.supplierId) {
    totalEntry(n.supplierId, n.total, `تعديل${tag}: الفاتورة اتنقلت للمورد ده (الإجمالي ${n.total})`);
    paidEntry(n.supplierId, n.paid, `تعديل${tag}: الفاتورة اتنقلت للمورد ده (المدفوع ${n.paid})`);
  }
  return out;
}

/** صافي أثر خطة على رصيد كل مورد { [supplierId]: delta } */
function supplierDeltas(entries) {
  const m = {};
  for (const e of entries || []) {
    m[e.supplierId] = r2((m[e.supplierId] || 0) + ledgerEffect(e.type, e.amount));
  }
  return m;
}

const walletKey = (t, id) => `${t || 'cash'}#${id ? Number(id) : ''}`;

/**
 * خطة حركات الخزنة.
 * oldWallets: [{ wallet_type, wallet_id, net }] — صافي المصروف فعلاً على
 *   المرجع لكل محفظة (purchase − deposit) من الحركات الحيّة.
 * next: { wallet_type, wallet_id, paid } — paid صفر للآجل.
 * الرجوع (deposit) قبل الصرف (purchase) عشان حارس السالب يشوف الرصيد بعد الرجوع.
 */
function planSafeEntries(oldWallets, next) {
  const nextPaid = r2(next && next.paid);
  const nk = walletKey(next && next.wallet_type, next && next.wallet_id);
  const deposits = [];
  const purchases = [];
  let sameWalletOld = 0;
  for (const w of oldWallets || []) {
    const net = r2(w.net);
    if (walletKey(w.wallet_type, w.wallet_id) === nk) { sameWalletOld = r2(sameWalletOld + net); continue; }
    if (net > EPS) deposits.push({ type: 'deposit', amount: net, wallet_type: w.wallet_type || 'cash', wallet_id: w.wallet_id || null });
    else if (net < -EPS) purchases.push({ type: 'purchase', amount: r2(-net), wallet_type: w.wallet_type || 'cash', wallet_id: w.wallet_id || null });
  }
  const delta = r2(nextPaid - sameWalletOld);
  const wt = (next && next.wallet_type) || 'cash';
  const wid = (next && next.wallet_id) ? Number(next.wallet_id) : null;
  if (delta > EPS) purchases.push({ type: 'purchase', amount: delta, wallet_type: wt, wallet_id: wid });
  else if (delta < -EPS) deposits.push({ type: 'deposit', amount: r2(-delta), wallet_type: wt, wallet_id: wid });
  return deposits.concat(purchases);
}

/** صافي الصرف من كل محفظة في خطة/أكتر { key: {wallet_type, wallet_id, out} } — للحارس قبل الكتابة */
function safeOutflowByWallet(entries) {
  const m = {};
  for (const e of entries || []) {
    const k = walletKey(e.wallet_type, e.wallet_id);
    if (!m[k]) m[k] = { wallet_type: e.wallet_type || 'cash', wallet_id: e.wallet_id || null, out: 0 };
    m[k].out = r2(m[k].out + (e.type === 'purchase' ? e.amount : -e.amount));
  }
  return m;
}

/**
 * توزيع المدفوع على صفوف الفاتورة بالترتيب — نفس منطق الإنشاء في
 * handleBulkDeviceSubmit (كل صف ياخد min(الباقي، تكلفته)).
 */
function distributePaid(totalPaid, costs) {
  let left = r2(totalPaid);
  return (costs || []).map((c) => {
    const take = r2(Math.max(0, Math.min(left, r2(c))));
    left = r2(left - take);
    return take;
  });
}

const DEVICE_STATUS_AR = {
  sold: 'اتباع', reserved: 'محجوز (أو في تحويل لفرع)', returned: 'اترجع', scrapped: 'تالف', archived: 'مؤرشف'
};

/**
 * قواعد جهاز في فاتورة بيتعدّل. بيرجّع رسالة المنع أو null.
 *   status: حالة الجهاز · returned: عليه مرتجع مشتريات · removed: اتشال من الفاتورة
 *   identityChanged: بياناته (موديل/IMEI/…) · costChanged: تكلفته
 * القرار: in_stock كله مسموح؛ sold التكلفة بس (ربح البيعة بيتصحّح معاها)؛
 * غير كده مفيش أي تغيير — الجهاز بقى ملك عملية تانية (مرتجع/تحويل/إتلاف).
 */
function deviceEditBlock({ name, status, returned, removed, identityChanged, costChanged }) {
  const who = `الجهاز «${name || 'بدون اسم'}»`;
  const st = status || 'in_stock';
  if (returned || st === 'returned') {
    if (removed || identityChanged || costChanged) return `${who} عليه مرتجع مشتريات — مينفعش يتعدّل أو يتشال من الفاتورة. لو فيه غلط عدّله من المرتجع.`;
    return null;
  }
  if (removed && st !== 'in_stock') return `${who} ${DEVICE_STATUS_AR[st] || st} — مينفعش يتشال من الفاتورة.`;
  if (identityChanged && st !== 'in_stock') return `${who} ${DEVICE_STATUS_AR[st] || st} — بياناته (الموديل/IMEI/…) مينفعش تتغيّر، تقدر تصحّح التكلفة بس.`;
  if (costChanged && st !== 'in_stock' && st !== 'sold') return `${who} ${DEVICE_STATUS_AR[st] || st} — تكلفته مينفعش تتغيّر دلوقتي.`;
  return null;
}

/**
 * حارس كمية الأصناف في فاتورة توريد بتتعدّل: الرصيد بعد التعديل
 * = الحالي − كمية الفاتورة القديمة + الجديدة، ومايقلّش عن صفر — يعني
 * اللي اتصرف (اتباع/اتركّب في صيانة) من الفاتورة مايتشالش من تحت رجله.
 * lines: [{ key, name, current, oldQty, newQty }] → رسائل المنع
 */
function stockGuard(lines) {
  const msgs = [];
  for (const l of lines || []) {
    // الزيادة أو نفس الكمية مسموحة دايماً — حتى لو الرصيد سالب من قبل (داتا قديمة)
    if ((Number(l.newQty) || 0) >= (Number(l.oldQty) || 0)) continue;
    const after = (Number(l.current) || 0) - (Number(l.oldQty) || 0) + (Number(l.newQty) || 0);
    if (after < -1e-9) {
      const used = (Number(l.oldQty) || 0) - (Number(l.current) || 0);
      const minQty = Math.max(0, used);
      msgs.push(`«${l.name || l.key}»: اتصرف منه ${used} من الفاتورة — أقل كمية ينفع تتسجل ${minQty}${Number(l.newQty) ? ` (مكتوب ${l.newQty})` : ' (اتشال من الفاتورة)'}.`);
    }
  }
  return msgs;
}

// ───────────────────────────────────────────────────────────────────
// الكتابة — بتتنده من جوّه معاملة db.js (immediate) بس
// ───────────────────────────────────────────────────────────────────

/** يكتب قيود المورد ويحرّك المخزّن بنفس أثرها على المشتق */
function applySupplierEntries(db, entries, { refType, refId, paymentMethod, user }) {
  const ins = db.prepare(`
    INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, payment_method, reference_type, reference_id, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const e of entries || []) {
    const sup = db.prepare('SELECT id, balance FROM suppliers WHERE id = ?').get(e.supplierId);
    if (!sup) throw Object.assign(new Error('المورد غير موجود'), { __code: 404 });
    const before = r2(sup.balance);
    const after = r2(before + ledgerEffect(e.type, e.amount));
    db.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(after, e.supplierId);
    ins.run(e.supplierId, e.type, e.amount, before, after, paymentMethod || 'cash', refType, refId, e.note || null, user || 'system');
  }
}

/** صافي المصروف من الخزنة على مرجع، لكل محفظة */
function safeNetByWallet(db, refType, refId) {
  return db.prepare(`
    SELECT wallet_type, wallet_id,
           SUM(CASE WHEN type = 'purchase' THEN amount WHEN type = 'deposit' THEN -amount ELSE 0 END) AS net
    FROM safe_transactions
    WHERE deleted_at IS NULL AND reference_type = ? AND reference_id = ?
    GROUP BY COALESCE(wallet_type, 'cash'), COALESCE(wallet_id, 0)
  `).all(refType, refId).map(r => ({ wallet_type: r.wallet_type || 'cash', wallet_id: r.wallet_id || null, net: r2(r.net) }));
}

const SAFE_METHOD = { cash: 'cash', mobile_wallet: 'transfer', bank: 'transfer' };

function applySafeEntries(db, entries, { refType, refId, category, description }) {
  const ins = db.prepare(`
    INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'system')
  `);
  for (const e of entries || []) {
    const desc = e.type === 'deposit'
      ? `تصحيح: رجوع مدفوع ${description}`
      : `تصحيح: زيادة مدفوع ${description}`;
    ins.run(e.type, e.amount, category, desc, SAFE_METHOD[e.wallet_type] || 'cash', e.wallet_type || 'cash', e.wallet_id || null, refType, refId);
  }
}

/**
 * عكس قيود مرجع من دفتر المورد (للحذف): المخزّن بيرجع بنفس أثر القيود
 * على المشتق — مش بـ«الإجمالي − المدفوع» من صف التوريد. الطريقة القديمة
 * كانت بتسيب التسوية (فائض المدفوع على رصيد سابق) مخصومة من المخزّن
 * بعد حذف قيدها، وبعد أي تعديل بقيود فرق كانت هتعكس رقم غلط.
 * بيرجّع عدد القيود (0 = مفيش قيود → المستدعي يقع على طريقته القديمة).
 */
function reverseRefLedger(db, refType, refId) {
  const rows = db.prepare(`SELECT supplier_id, type, amount FROM supplier_transactions WHERE reference_type = ? AND reference_id = ?`).all(refType, refId);
  if (!rows.length) return 0;
  const per = {};
  for (const r of rows) per[r.supplier_id] = r2((per[r.supplier_id] || 0) + ledgerEffect(r.type, r.amount));
  for (const [sid, eff] of Object.entries(per)) {
    if (nz(eff)) db.prepare('UPDATE suppliers SET balance = balance - ? WHERE id = ?').run(eff, Number(sid));
  }
  deleteWithTombstones(db, 'supplier_transactions', 'reference_type = ? AND reference_id = ?', [refType, refId]);
  return rows.length;
}

module.exports = {
  EPS, ledgerEffect, planSupplierEntries, supplierDeltas, planSafeEntries, safeOutflowByWallet,
  distributePaid, deviceEditBlock, stockGuard,
  applySupplierEntries, safeNetByWallet, applySafeEntries, reverseRefLedger
};

