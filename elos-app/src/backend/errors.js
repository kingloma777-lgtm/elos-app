'use strict';

/**
 * أخطاء الـBackend — كود لكل حالة، ورسالة مفهومة، ومسار دائمًا.
 * لا دالة ترجّع نجاحًا وهميًا: كل حالة غير منفَّذة ترمي، وكل إدخال خاطئ يرمي.
 */

const CODES = Object.freeze({
  NOT_SUPPORTED: 'E_NOT_SUPPORTED',
  UNKNOWN_ROUTE: 'E_UNKNOWN_ROUTE',
  INVALID_INPUT: 'E_INVALID_INPUT',
  NOT_FOUND: 'E_NOT_FOUND',
  CONFLICT: 'E_CONFLICT',
  INSUFFICIENT_STOCK: 'E_INSUFFICIENT_STOCK',
  FORBIDDEN: 'E_FORBIDDEN',
  UNAUTHORIZED: 'E_UNAUTHORIZED',
  NO_DATABASE: 'E_NO_DATABASE',
  DB_BUSY: 'E_DB_BUSY',
  INTERNAL: 'E_INTERNAL',
});

class BackendError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'BackendError';
    this.code = code;
    this.details = details;
  }
}

/**
 * العملية غير موجودة محليًا — القرار (ب).
 * تحمل المسار دائمًا حتى يعرف المستدعي أي عملية رُفضت.
 */
class NotSupportedError extends BackendError {
  constructor(route, feature, reason) {
    super(
      CODES.NOT_SUPPORTED,
      `العملية «${route}» غير مدعومة في هذا المنتج. ${reason || ''}`.trim(),
      { route, feature, reason: reason || null }
    );
    this.name = 'NotSupportedError';
  }
}

class UnknownRouteError extends BackendError {
  constructor(route) {
    super(CODES.UNKNOWN_ROUTE, `مسار غير معروف في العقد: «${route}»`, { route });
    this.name = 'UnknownRouteError';
  }
}

class ValidationError extends BackendError {
  constructor(route, field, message) {
    super(CODES.INVALID_INPUT, message || `حقل غير صالح: ${field}`, { route, field });
    this.name = 'ValidationError';
  }
}

class NotFoundError extends BackendError {
  constructor(route, what, message) {
    super(CODES.NOT_FOUND, message || `غير موجود: ${what}`, { route, what });
    this.name = 'NotFoundError';
  }
}

class ConflictError extends BackendError {
  constructor(route, message, details = {}) {
    super(CODES.CONFLICT, message, { route, ...details });
    this.name = 'ConflictError';
  }
}

class ForbiddenError extends BackendError {
  constructor(route, message) {
    super(CODES.FORBIDDEN, message || 'غير مصرح', { route });
    this.name = 'ForbiddenError';
  }
}

/**
 * هل هذا خطأ «القاعدة مشغولة» من SQLite؟
 *
 * يتعرّف على الشكلين الممكنين: خطأ SQLite الخام (errcode 5 / «database is
 * locked»)، وDbError المترجم في طبقة القاعدة (code 'BUSY'). الاعتماد على
 * النص وحده هشّ، لذلك يُقرأ errcode أولًا.
 */
function isBusyError(err) {
  if (!err) return false;
  if (err.code === 'BUSY') return true;                       // DbError من mapError
  if (Number(err.errcode) === 5) return true;                 // SQLITE_BUSY
  if (err.code === 'SQLITE_BUSY') return true;
  return /database is locked|database table is locked|SQLITE_BUSY/i.test(String(err.message || ''));
}

/**
 * ترجمة واحدة، تُستدعى عند الحدّين: داخل withTransaction (حيث يُؤخذ القفل)
 * وعند مغادرة العملية الرئيسية (failure). لا إعادة محاولة — الرسالة تقول
 * للمستخدم أن يعيد المحاولة بنفسه، والكود E_DB_BUSY جاهز لإعادة محاولة
 * تُضاف لاحقًا في مكان واحد.
 */
function asBusyError(err) {
  if (!isBusyError(err)) return err;
  return new BackendError(
    CODES.DB_BUSY,
    'القاعدة مشغولة بعملية أخرى — لم يُنفَّذ شيء. أعد المحاولة بعد لحظة.',
    { retryable: true, cause: String((err && err.message) || err) }
  );
}

module.exports = {
  CODES,
  BackendError,
  NotSupportedError,
  UnknownRouteError,
  ValidationError,
  NotFoundError,
  ConflictError,
  ForbiddenError,
  isBusyError,
  asBusyError,
};
