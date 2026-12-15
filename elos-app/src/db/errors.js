'use strict';

/**
 * أخطاء موحّدة لطبقة القاعدة.
 * كل خطأ يحمل رمزًا ثابتًا (code) ورسالة عربية واضحة، ولا يُبتلع أبدًا.
 */

const CODES = {
  CORRUPT: 'CORRUPT',           // الملف ليس قاعدة بيانات أو الصورة تالفة
  BUSY: 'BUSY',                 // مقفولة بقفل آخر
  NOT_FOUND: 'NOT_FOUND',       // ملف غير موجود
  PERMISSION: 'PERMISSION',     // صلاحيات قراءة/كتابة
  SCHEMA: 'SCHEMA',             // حالة مخطط غير متوقعة
  BUILD: 'BUILD',               // فشل بيان أثناء البناء
  BACKUP_INVALID: 'BACKUP_INVALID',
  RESTORE_FAILED: 'RESTORE_FAILED',
  UNKNOWN: 'UNKNOWN',
};

class DbError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'DbError';
    this.code = code;
    this.details = details;
  }
}

/** يحوّل خطأ SQLite/النظام إلى DbError برمز مفهوم */
function mapError(err, context = {}) {
  if (err instanceof DbError) return err;
  const msg = String(err && err.message ? err.message : err);
  const low = msg.toLowerCase();

  let code = CODES.UNKNOWN;
  if (low.includes('file is not a database') || low.includes('malformed') || low.includes('not a database')) {
    code = CODES.CORRUPT;
  } else if (low.includes('database is locked') || low.includes('busy')) {
    code = CODES.BUSY;
  } else if (low.includes('unable to open database file') || low.includes('no such file')) {
    code = CODES.NOT_FOUND;
  } else if (low.includes('permission') || low.includes('eacces') || low.includes('eperm')) {
    code = CODES.PERMISSION;
  }

  const human = {
    [CODES.CORRUPT]: 'الملف ليس قاعدة بيانات صالحة أو أن صورته تالفة.',
    [CODES.BUSY]: 'القاعدة مقفولة بعملية أخرى. أغلق العملية الأخرى أو أعد المحاولة.',
    [CODES.NOT_FOUND]: 'ملف القاعدة غير موجود أو لا يمكن فتحه.',
    [CODES.PERMISSION]: 'لا توجد صلاحية قراءة/كتابة على ملف القاعدة.',
  }[code];

  return new DbError(code, human ? `${human} (${msg})` : msg, { ...context, cause: msg });
}

module.exports = { DbError, CODES, mapError };
