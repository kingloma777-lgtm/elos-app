'use strict';

/**
 * عامل اختبار التزامن t29 — ليس جزءًا من المنتج.
 *
 * يُشغَّل كعملية منفصلة، فيفتح اتصاله المستقل بملف القاعدة، ثم ينتظر كلمة «go»
 * حتى يبدأ المرتجع في نفس لحظة العملية الأخرى. بهذا يُمارَس حارس الدرج فعليًا:
 * معاملتان متداخلتان على اتصالين، لا نداءان متتاليان على اتصال واحد.
 *
 * المرتجعان على **بيعتين مختلفتين** وفي **نفس المحفظة**: لو كانا على بيعة واحدة
 * لسبقهما حارس الرؤية القديمة (t35) إلى الرفض، وما اختُبر حارس الدرج أصلًا.
 *
 * الإدخال (argv[2]): { dbPath, saleId, quantity }
 * المخرجات عبر IPC: { ready: true } ثم { ok, returnInvoiceNumber, refund } أو
 *                   { ok:false, code, message, details }
 */

const { openDb } = require('../../src/db/connection');
const { ReturnBackend } = require('../../src/backend/returns');

const cfg = JSON.parse(process.argv[2]);

let db = null;
try {
  // اتصال مباشر: القاعدة جاهزة من العملية الأم، لا نعيد بناء المخطط.
  db = openDb(cfg.dbPath);
} catch (err) {
  process.send({ ok: false, code: 'E_WORKER_OPEN', message: String(err && err.message) });
  process.exit(0);
}

const returns = new ReturnBackend({ db: { db } });

process.send({ ready: true });

process.on('message', (msg) => {
  if (msg !== 'go') return;
  try {
    // ما رآه هذا العامل لحظة القرار — على بيعة لم يمسّها أحد بعد
    const seen = returns.availableToReturn(cfg.saleId);
    const r = returns.createReturn({ saleId: cfg.saleId, quantity: cfg.quantity, openQtySeen: seen });
    process.send({
      ok: true,
      returnInvoiceNumber: r.returnInvoiceNumber,
      refund: r.refundAmount,
      drawerBefore: r.drawerBalanceBefore,
      drawerAfter: r.drawerBalanceAfter,
    });
  } catch (err) {
    process.send({
      ok: false,
      code: err && err.code ? err.code : 'E_WORKER_UNKNOWN',
      message: String(err && err.message),
      details: err && err.details ? err.details : null,
    });
  } finally {
    try { db.close(); } catch (_) { /* تجاهل */ }
    process.exit(0);
  }
});
