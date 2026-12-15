'use strict';

/**
 * 🛡️ حارس المحافظ — `ensureWalletId` منقول من `db/wallet-guard.js:45-80`.
 *
 * كل بحث هنا مقصور على **فرع الجهاز** (`currentBranchId(db)`) ومن **نفس
 * النوع**: المعرّف المُمرَّر يُقبل لو موجود ونشط ومن نوع المحفظة وعلى فرعنا،
 * وإلا المحفظة الافتراضية من النوع، وإلا أي محفظة نشطة من النوع، وإلا
 * تُنشأ الافتراضية باسمها القياسي. نوع غير معروف = كاش.
 */

const { currentBranchId } = require('./settings');

const DEFAULT_WALLET_NAMES = {
  cash: 'كاش سائل - افتراضي',
  mobile_wallet: 'محفظة إلكترونية - افتراضي',
  bank: 'حساب بنكي - افتراضي',
};

function ensureWalletId(db, walletType, providedWalletId) {
  const MINE = (alias) => `${alias ? alias + '.' : ''}branch_id = ${Number(currentBranchId(db))}`;
  // نوع مش معروف (مش من الأنواع التلاتة) = كاش، زي السلوك القديم
  const type = DEFAULT_WALLET_NAMES[walletType] ? walletType : 'cash';

  // لو wallet_id موجود — نتحقق إنه صالح وإنه بتاع فرعنا و(لو النوع متحدد) من نفس النوع
  if (providedWalletId) {
    const id = parseInt(providedWalletId, 10);
    if (!isNaN(id) && id > 0) {
      const exists = walletType
        ? db.prepare(`SELECT id FROM payment_wallets WHERE id = ? AND type = ? AND is_active = 1 AND ${MINE()}`).get(id, type)
        : db.prepare(`SELECT id FROM payment_wallets WHERE id = ? AND is_active = 1 AND ${MINE()}`).get(id);
      if (exists) return id;
    }
  }

  // Fallback: جلب المحفظة الافتراضية من النوع المطلوب
  const defaultWallet = db.prepare(
    `SELECT id FROM payment_wallets WHERE type = ? AND is_default = 1 AND is_active = 1 AND ${MINE()} LIMIT 1`
  ).get(type);
  if (defaultWallet) return defaultWallet.id;

  // آخر محاولة: أي محفظة نشطة من هذا النوع
  const anyWallet = db.prepare(
    `SELECT id FROM payment_wallets WHERE type = ? AND is_active = 1 AND ${MINE()} LIMIT 1`
  ).get(type);
  if (anyWallet) return anyWallet.id;

  // مفيش ولا محفظة من النوع ده في الفرع → الافتراضية بتاعته (مش محفظة من نوع تاني)
  const created = db.prepare(
    'INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, ?, 1, 1, ?)'
  ).run(DEFAULT_WALLET_NAMES[type], type, Number(currentBranchId(db)));
  return Number(created.lastInsertRowid);
}

module.exports = { ensureWalletId, DEFAULT_WALLET_NAMES };
