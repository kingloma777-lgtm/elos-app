// db/transfer-deferred-repay.js — سداد التحويلات الآجلة من صفحة التحويلات
//
// المشكلة: التحويل الآجل بيسجّل دين على العميل (المبلغ + العمولة) وبيطلّع الفلوس من
// محفظة تحويلات (الخدمة في الإيداع، الكاش في السحب). لما العميل يسدد، الطريق الوحيد
// كان «تحصيل» من صفحة العملاء → الفلوس بتدخل الخزنة الرئيسية، ومحفظة التحويلات
// ما بترجعش أبدًا → فرق في جرد يومية التحويلات كل مرة.
//
// السداد هنا = قيدين جوه transaction واحدة:
//   (١) قيد على ذمة العميل في client_adjustments بالسالب (نفس جدول «القيد اليدوي»):
//       clientBalanceSQL وكشف الحساب والتذكير والسحابة (sync_client_adjustments +
//       computed_balance) كلهم بيجمعوه أصلًا → الدين بيقل في كل المشتقات من غير
//       ما أي صيغة تتغير.
//   (٢) حركة in على محفظة التحويلات المختارة بـ ref = deferred_repay_<رقم القيد>
//       → يومية التحويلات بتصنّفها «سداد آجل» (categoryOf في transfer-closings.js).
// الخزنة الرئيسية ودرج نقطة البيع ما بيتلمسوش خالص، والربح ما بيتحركش (العمولة
// اتحسبت ربح يوم التسجيل).
//
// ليه مش «تحصيل عميل + شحن محفظة من الخزنة» (قيدين خزنة صافيهم صفر)؟
//   · تحصيل العميل بيتوزع أوتوماتيك على تذاكر الصيانة المفتوحة (repair-allocations)
//     وبيكسب نقاط ولاء FIFO — والفلوس دي سداد تحويل مش صيانة ولا فاتورة.
//   · كان هيبان في الخزنة حركتين وهميتين، ومسح أي واحدة منهم من صفحة الخزنة بيعكس
//     ناحية واحدة بس.
//
// الربط: القيد ↔ الحركة بالـref (deferred_repay_<id>). القيد ده ما يتمسحش من صفحة
// العملاء (account-adjustment-delete بيرفضه) — العكس من هنا بس، وبيرجّع الاتنين.
// منع التكرار: return_request_keys (جدول مفاتيح محلي، مش بيترفع) بمفتاح مسبوق
// بـ deferred_repay: — من غير أي جدول أو عمود جديد.
'use strict';

const { roundMoney } = require('./money');
const { TcError, lockingMovementClosing } = require('./transfer-closings');

const REF = 'deferred_repay_';
const VOID_REF = 'void_deferred_repay_';
const IDEM_PREFIX = 'deferred_repay:';
const IDEM_INVOICE = 'DEFERRED-REPAY';
const EPS = 0.005;

const r2 = (v) => roundMoney(Number(v) || 0);

// القيود اللي هي سداد آجل (مش قيود يدوية) — الربط بالحركة
//   (الوصف بيبدأ بـ«سداد تحويل آجل» شرط رخيص قبل البحث في الحركات؛ والبحث نفسه
//    على idx_tw_movements_ref — Migration 201. من غيره كل قيد = مسح كامل للحركات)
const DESC_PREFIX = 'سداد تحويل آجل';
const IS_REPAY = (alias) => `${alias}.description LIKE '${DESC_PREFIX}%' AND EXISTS (SELECT 1 FROM transfer_wallet_movements trm WHERE trm.ref = '${REF}' || ${alias}.id)`;
// حركة السداد بتاعة القيد (بالـref) — بنربطها بالـPK عشان الاستعلام يمشي من القيود مش من الحركات
const MOVE_JOIN = (alias) => `JOIN transfer_wallet_movements m ON m.id = (SELECT x.id FROM transfer_wallet_movements x WHERE x.ref = '${REF}' || ${alias}.id LIMIT 1)`;

/**
 * أرقام عميل واحد أو كل عملاء الفرع اللي عليهم تحويلات آجلة.
 *   deferred_total     = مجموع (المبلغ + العمولة) للتحويلات الآجلة غير الملغية
 *                        (الإلغاء بيفك client_id، فنفس شرط clientBalanceSQL)
 *   repaid_total       = مجموع السدادات من هنا (غير المعكوسة)
 *   deferred_remaining = الفرق
 *   max_repayable      = الأقل من الباقي ورصيد العميل الكلي (ما نخلقش رصيد دائن)
 */
function debtorRows(db, branchId, clientBalanceSQL, clientId) {
  const rows = db.prepare(`
    SELECT c.id AS client_id, c.name AS client_name, c.phone AS client_phone,
      ${clientBalanceSQL('c')} AS balance,
      (SELECT COUNT(*) FROM money_transfers mt WHERE mt.client_id = c.id) AS deferred_count,
      COALESCE((SELECT SUM(mt.transfer_amount + mt.commission) FROM money_transfers mt WHERE mt.client_id = c.id), 0) AS deferred_total,
      COALESCE((SELECT SUM(-ca.amount) FROM client_adjustments ca
        WHERE ca.client_id = c.id AND ca.deleted_at IS NULL AND ${IS_REPAY('ca')}), 0) AS repaid_total,
      (SELECT MAX(mt.created_at) FROM money_transfers mt WHERE mt.client_id = c.id) AS last_deferred_at
    FROM clients c
    WHERE c.branch_id = @b AND c.is_active = 1
      AND ${clientId ? 'c.id = @cid' : 'EXISTS (SELECT 1 FROM money_transfers mt WHERE mt.client_id = c.id)'}
    ORDER BY last_deferred_at DESC, c.id DESC`).all(clientId ? { b: branchId, cid: clientId } : { b: branchId });
  return rows.map(r => {
    const balance = r2(r.balance);
    const deferred_total = r2(r.deferred_total);
    const repaid_total = r2(r.repaid_total);
    const deferred_remaining = r2(Math.max(0, deferred_total - repaid_total));
    const max_repayable = r2(Math.max(0, Math.min(deferred_remaining, balance)));
    return {
      client_id: r.client_id, client_name: r.client_name, client_phone: r.client_phone,
      balance, deferred_count: r.deferred_count, deferred_total, repaid_total,
      deferred_remaining, max_repayable, last_deferred_at: r.last_deferred_at,
    };
  });
}

/** سدادات عميل (الأحدث الأول) — للعرض والعكس */
function repaymentsOf(db, branchId, clientId) {
  return db.prepare(`
    SELECT ca.id AS repay_id, -ca.amount AS amount, ca.description, ca.created_at, ca.created_by,
      ca.deleted_at AS voided_at,
      m.id AS movement_id, m.wallet_id, w.name AS wallet_name, w.type AS wallet_type
    FROM client_adjustments ca
    ${MOVE_JOIN('ca')}
    LEFT JOIN transfer_wallets w ON w.id = m.wallet_id
    WHERE ca.client_id = ? AND ca.branch_id = ? AND ca.description LIKE '${DESC_PREFIX}%'
    ORDER BY ca.id DESC`).all(clientId, branchId).map(r => Object.assign(r, { amount: r2(r.amount) }));
}

function listDebtors(db, branchId, clientBalanceSQL, opts) {
  opts = opts || {};
  if (opts.client_id) {
    const rows = debtorRows(db, branchId, clientBalanceSQL, opts.client_id);
    if (!rows.length) throw new TcError('العميل غير موجود', 404);
    return { ok: true, client: rows[0], repayments: repaymentsOf(db, branchId, opts.client_id) };
  }
  const all = debtorRows(db, branchId, clientBalanceSQL, null);
  const clients = opts.all ? all : all.filter(r => r.max_repayable > EPS);
  return {
    ok: true, clients,
    totals: {
      count: clients.length,
      deferred_remaining: r2(clients.reduce((s, r) => s + r.deferred_remaining, 0)),
      max_repayable: r2(clients.reduce((s, r) => s + r.max_repayable, 0)),
    },
  };
}

function findByIdem(db, key) {
  const k = db.prepare(`SELECT return_invoice_number FROM return_request_keys WHERE idempotency_key = ?`).get(IDEM_PREFIX + key);
  return k ? Number(k.return_invoice_number) : null;
}

function repayResult(db, branchId, clientBalanceSQL, repayId, extra) {
  const r = db.prepare(`
    SELECT ca.id, ca.client_id, -ca.amount AS amount, ca.deleted_at, m.id AS movement_id, m.wallet_id, w.name AS wallet_name, w.balance AS wallet_balance
    FROM client_adjustments ca
    ${MOVE_JOIN('ca')}
    LEFT JOIN transfer_wallets w ON w.id = m.wallet_id
    WHERE ca.id = ?`).get(repayId);
  const info = debtorRows(db, branchId, clientBalanceSQL, r.client_id)[0] || {};
  return Object.assign({
    ok: true, repay_id: r.id, client_id: r.client_id, amount: r2(r.amount),
    wallet_id: r.wallet_id, wallet_name: r.wallet_name, wallet_balance: r2(r.wallet_balance), movement_id: r.movement_id,
    client_balance: info.balance, deferred_remaining: info.deferred_remaining, max_repayable: info.max_repayable,
  }, extra || {});
}

/**
 * POST السداد — p: { client_id, amount, wallet_id, notes?, idempotency_key? }
 * who: { username, userId }
 */
function repay(db, branchId, clientBalanceSQL, p, who) {
  p = p || {}; who = who || {};
  const clientId = Number(p.client_id);
  if (!Number.isInteger(clientId) || clientId <= 0) throw new TcError('معرف العميل غير صحيح');
  const walletId = Number(p.wallet_id);
  if (!Number.isInteger(walletId) || walletId <= 0) throw new TcError('اختار محفظة التحويلات اللي الفلوس دخلت فيها');
  const amount = r2(p.amount);
  if (!isFinite(Number(p.amount)) || !(amount > 0)) throw new TcError('المبلغ لازم يكون أكبر من صفر');
  const idem = (typeof p.idempotency_key === 'string' && p.idempotency_key.trim()) ? p.idempotency_key.trim().slice(0, 200) : null;
  if (idem) {
    const prevId = findByIdem(db, idem);
    if (prevId) return repayResult(db, branchId, clientBalanceSQL, prevId, { duplicate: true });
  }
  const notes = (typeof p.notes === 'string' && p.notes.trim()) ? p.notes.trim().slice(0, 300) : '';

  const tx = db.transaction(() => {
    const client = db.prepare(`SELECT id, name FROM clients WHERE id = ? AND branch_id = ? AND is_active = 1`).get(clientId, branchId);
    if (!client) throw new TcError('العميل غير موجود', 404);
    const wallet = db.prepare(`SELECT * FROM transfer_wallets WHERE id = ? AND branch_id = ? AND is_active = 1`).get(walletId, branchId);
    if (!wallet) throw new TcError('محفظة التحويلات غير موجودة أو معطلة', 404);

    const info = debtorRows(db, branchId, clientBalanceSQL, clientId)[0];
    if (!info || info.deferred_remaining <= EPS) throw new TcError('العميل ده مالوش دين تحويلات آجلة');
    if (info.balance <= EPS) throw new TcError('العميل ده مالوش رصيد مدين (غالبًا اتسدد من صفحة العملاء)');
    if (amount > info.max_repayable + EPS) {
      throw new TcError(`المبلغ (${amount}) أكبر من المسموح سداده (${info.max_repayable}) — باقي التحويلات الآجلة ${info.deferred_remaining} ورصيد العميل ${info.balance}`);
    }

    // (١) الدين بيقل — قيد سالب على ذمة العميل
    const desc = `${DESC_PREFIX} — دخل «${wallet.name}»` + (notes ? ` — ${notes}` : '');
    const repayId = Number(db.prepare(`INSERT INTO client_adjustments (client_id, amount, description, created_by) VALUES (?, ?, ?, ?)`)
      .run(clientId, -amount, desc, who.username || 'system').lastInsertRowid);

    // (٢) محفظة التحويلات بتزيد
    db.prepare(`UPDATE transfer_wallets SET balance = balance + ?, updated_at = datetime('now','localtime') WHERE id = ?`).run(amount, walletId);
    const after = db.prepare(`SELECT balance FROM transfer_wallets WHERE id = ?`).get(walletId).balance;
    db.prepare(`INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, balance_after, ref, note, user_id, username) VALUES (?, 'in', ?, ?, ?, ?, ?, ?)`)
      .run(walletId, amount, after, REF + repayId, `سداد تحويل آجل — ${client.name}` + (notes ? ` — ${notes}` : ''), who.userId || null, who.username || null);

    if (idem) {
      db.prepare(`INSERT INTO return_request_keys (idempotency_key, invoice_number, return_invoice_number) VALUES (?, ?, ?)`)
        .run(IDEM_PREFIX + idem, IDEM_INVOICE, String(repayId));
    }
    return repayId;
  });
  let repayId;
  try {
    repayId = tx.immediate();
  } catch (e) {
    // سباق نادر على نفس المفتاح: رجّع السداد الموجود بدل خطأ
    if (idem && /UNIQUE/i.test((e && e.message) || '')) {
      const prevId = findByIdem(db, idem);
      if (prevId) return repayResult(db, branchId, clientBalanceSQL, prevId, { duplicate: true });
    }
    throw e;
  }
  return repayResult(db, branchId, clientBalanceSQL, repayId);
}

/**
 * POST العكس — p: { id (repay_id), reason? } · who: { username, userId, role }
 * بيرجّع الدين (soft-delete للقيد) ويطلّع المبلغ من نفس المحفظة، مع بعض.
 */
function voidRepay(db, branchId, clientBalanceSQL, p, who) {
  p = p || {}; who = who || {};
  const id = Number(p.id != null ? p.id : p.repay_id);
  if (!Number.isInteger(id) || id <= 0) throw new TcError('رقم السداد غير صحيح');
  const reason = (typeof p.reason === 'string' && p.reason.trim()) ? p.reason.trim().slice(0, 300) : null;

  const tx = db.transaction(() => {
    const row = db.prepare(`
      SELECT ca.*, m.id AS movement_id, m.wallet_id, m.amount AS moved
      FROM client_adjustments ca ${MOVE_JOIN('ca')}
      WHERE ca.id = ? AND ca.branch_id = ?`).get(id, branchId);
    if (!row) throw new TcError('السداد غير موجود', 404);
    if (row.deleted_at) throw new TcError('السداد ده اتعكس قبل كده');
    // 🔒 نفس قاعدة transfer-delete: سداد جوه يومية مقفولة → المدير بس
    const lockedBy = lockingMovementClosing(db, branchId, row.movement_id);
    if (lockedBy && who.role !== 'admin' && who.role !== 'super_admin') {
      throw new TcError(`السداد ده في يومية تحويلات مقفولة (تقفيلة #${lockedBy.id} — ${lockedBy.closed_at}). عكسه للمدير بس`, 403);
    }
    const amount = Number(row.moved) || 0;
    const w = db.prepare(`SELECT name FROM transfer_wallets WHERE id = ?`).get(row.wallet_id);
    const upd = db.prepare(`UPDATE transfer_wallets SET balance = balance - ?, updated_at = datetime('now','localtime') WHERE id = ? AND balance - ? >= -0.000001`)
      .run(amount, row.wallet_id, amount);
    if (upd.changes === 0) throw new TcError(`الرصيد غير كافٍ في «${(w && w.name) || ('محفظة #' + row.wallet_id)}» لعكس السداد`);
    const after = db.prepare(`SELECT balance FROM transfer_wallets WHERE id = ?`).get(row.wallet_id).balance;
    db.prepare(`INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, balance_after, ref, note, user_id, username) VALUES (?, 'out', ?, ?, ?, ?, ?, ?)`)
      .run(row.wallet_id, amount, after, VOID_REF + id, `عكس سداد تحويل آجل #${id}` + (reason ? ` — ${reason}` : ''), who.userId || null, who.username || null);
    db.prepare(`UPDATE client_adjustments SET deleted_at = datetime('now','localtime') WHERE id = ? AND deleted_at IS NULL`).run(id);
    return row.client_id;
  });
  const clientId = tx.immediate();
  const info = debtorRows(db, branchId, clientBalanceSQL, clientId)[0] || {};
  return { ok: true, voided: true, repay_id: id, client_id: clientId,
    client_balance: info.balance, deferred_remaining: info.deferred_remaining, max_repayable: info.max_repayable };
}

/** القيد ده سداد آجل؟ (account-adjustment-delete بيرفض مسحه من صفحة العملاء) */
function isRepayAdjustment(db, adjustmentId) {
  return !!db.prepare(`SELECT 1 FROM transfer_wallet_movements WHERE ref = ? LIMIT 1`).get(REF + Number(adjustmentId));
}

/**
 * إلغاء تحويل آجل والعميل سدّد منه؟ (حارس transfer-delete)
 * السداد على ذمة العميل مش على تحويل بعينه، فالقاعدة: لو السدادات غير المعكوسة أكبر
 * من باقي تحويلاته الآجلة **التانية**، الإلغاء كان هيسيب العميل دائن بالفرق، ويفك
 * client_id فالسداد يختفي من قايمة «سداد آجل» وما يتعكسش من الشاشة.
 * بيرجّع { repaid, others } لو لازم يتمنع، وإلا null.
 */
function repaidBlockingTransferVoid(db, transfer) {
  if (!transfer || !transfer.client_id) return null;
  const others = r2(db.prepare(`SELECT COALESCE(SUM(transfer_amount + commission), 0) t FROM money_transfers WHERE client_id = ? AND id != ?`)
    .get(transfer.client_id, transfer.id).t);
  const repaid = r2(db.prepare(`SELECT COALESCE(SUM(-ca.amount), 0) t FROM client_adjustments ca
    WHERE ca.client_id = ? AND ca.deleted_at IS NULL AND ${IS_REPAY('ca')}`).get(transfer.client_id).t);
  return repaid > others + EPS ? { repaid, others } : null;
}

module.exports = { listDebtors, repay, voidRepay, isRepayAdjustment, repaidBlockingTransferVoid, REF, VOID_REF };

