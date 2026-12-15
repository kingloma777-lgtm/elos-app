'use strict';

const { asBusyError } = require('./errors');

/**
 * معاملة واحدة: لا كتابة خارجها.
 * BEGIN IMMEDIATE ياخد قفل الكتابة من البداية، فمعاملتان متزامنتان تتراصّان
 * بدل ما تقرأ كلٌّ منهما رصيدًا قديمًا.
 *
 * حدّان لخطأ «القاعدة مشغولة»، لا حدّ واحد:
 *   1) BEGIN نفسه. القفل يُؤخذ هنا، فإن كان محتجزًا ينتظر الاتصال حتى
 *      busy_timeout ثم يرمي SQLITE_BUSY — قبل أن يدخل try. لولا الحدّ الأول
 *      لخرج ERR_SQLITE_ERROR خامًا من أكثر مسار يقع فيه فعلًا.
 *   2) أي أمر داخل المعاملة، بما فيه COMMIT.
 *
 * الترجمة دالة واحدة (asBusyError) فلا يتفرّق الكود في مكانين. لا إعادة
 * محاولة هنا: القرار للمستدعي، والرمز E_DB_BUSY هو ما يبني عليه.
 */
let savepointSeq = 0;
function withTransaction(conn, fn) {
  // Nested call (e.g. purchase-dedupe inside purchase-add's transaction):
  // better-sqlite3 in the original opens a SAVEPOINT here; BEGIN would throw
  // 'cannot start a transaction within a transaction' (batch18 sweep).
  if (conn.inTransaction) {
    const name = `wt_sp_${++savepointSeq}`;
    conn.exec(`SAVEPOINT ${name}`);
    try {
      const out = fn();
      conn.exec(`RELEASE ${name}`);
      return out;
    } catch (err) {
      try { conn.exec(`ROLLBACK TO ${name}`); conn.exec(`RELEASE ${name}`); } catch (_) {}
      throw asBusyError(err);
    }
  }
  try {
    conn.exec('BEGIN IMMEDIATE');
  } catch (err) {
    throw asBusyError(err);
  }

  try {
    const out = fn();
    conn.exec('COMMIT');
    return out;
  } catch (err) {
    try { conn.exec('ROLLBACK'); } catch (_) { /* التراجع نفسه قد يفشل */ }
    throw asBusyError(err);
  }
}

module.exports = { withTransaction };
