'use strict';

/**
 * عامل اختبار التزامن t13 — ليس جزءًا من المنتج.
 *
 * يُشغَّل كعملية منفصلة، فيفتح اتصاله المستقل بملف القاعدة، ثم ينتظر كلمة «go»
 * حتى يبدأ البيع في نفس لحظة العملية الأخرى. بهذا يُمارَس حارس المخزون فعليًا:
 * معاملتان متداخلتان على اتصالين، لا نداءان متتاليان على اتصال واحد.
 *
 * الإدخال (argv[2]): { dbPath, itemId, quantity }
 * المخرجات عبر IPC: { ready: true } ثم { ok, invoiceNumber } أو { ok:false, code, message }
 */

const { openDb } = require('../../src/db/connection');
const { SliceBackend } = require('../../src/backend/slice');

const cfg = JSON.parse(process.argv[2]);

let db = null;
try {
  // اتصال مباشر: لا نعيد بناء المخطط، القاعدة جاهزة بالفعل من العملية الأم.
  db = openDb(cfg.dbPath);
} catch (err) {
  process.send({ ok: false, code: 'E_WORKER_OPEN', message: String(err && err.message) });
  process.exit(0);
}

const slice = new SliceBackend({ db: { db } });

process.send({ ready: true });

process.on('message', (msg) => {
  if (msg !== 'go') return;
  try {
    const r = slice.createSale({ itemId: cfg.itemId, quantity: cfg.quantity });
    process.send({ ok: true, invoiceNumber: r.invoiceNumber, total: r.total, walletId: r.walletId });
  } catch (err) {
    // available = ما رآه الحارس فعلًا عند الرفض — دليل أن الرفض من الحارس لا من شيء آخر
    process.send({
      ok: false,
      code: err && err.code ? err.code : 'E_WORKER_UNKNOWN',
      message: String(err && err.message),
      available: err && err.details && typeof err.details.available === 'number' ? err.details.available : null,
      requested: err && err.details && typeof err.details.requested === 'number' ? err.details.requested : null,
    });
  } finally {
    try { db.close(); } catch (_) { /* تجاهل */ }
    process.exit(0);
  }
});
