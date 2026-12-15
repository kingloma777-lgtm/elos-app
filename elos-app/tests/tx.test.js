'use strict';

/**
 * اختبارات طبقة المعاملة — t40.
 *
 * ملف صغير مقصود: هذه الطبقة (tx.js) تُختبَر من دون IPC ومن دون شاشة، لأن
 * السؤال «هل يترجم withTransaction خطأ القفل بنفسه؟» لا يُجاب عبر معالج
 * IPC — هناك طبقة ثانية تترجم، فتمرّ الحالتان وتظنّ أن الأولى تعمل.
 */

const test = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { withTransaction } = require('../src/backend/tx');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function raw(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).get(...params); } finally { db.close(); }
}

const SEED = { name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 };

test('t40 — withTransaction مباشرة: E_DB_BUSY والقفل محتجز، ولا كتابة، وينجح بعد التحرير', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     اتصال ثانٍ يحتجز قفل الكتابة (BEGIN IMMEDIATE)
  //          then withTransaction(app.db, …) مباشرة — بلا IPC وبلا معالج
  //          ⇒ E_DB_BUSY، والمخزون كما هو
  //          ثم يُحرَّر القفل ويعمل نفس النداء ويكتب
  //
  //          busy_timeout 300ms لهذه القاعدة وحدها، حتى لا ينتظر التشغيل
  //          خمس ثوانٍ: نفس المسار ونفس الخطأ.
  const dir = tempDir('elos-tx-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath, busyTimeout: 300 });
  app.open();

  try {
    const slice = new SliceBackend({ db: app });
    slice.provision();
    const it = slice.createItem(SEED);

    const stock = () => Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    assert.strictEqual(stock(), 10);

    const holder = new DatabaseSync(dbPath);
    holder.exec('BEGIN IMMEDIATE');

    let caught = null;
    try {
      withTransaction(app.db, () => {
        app.db.prepare(
          "UPDATE accessories SET quantity = quantity + 1, updated_at = datetime('now','localtime') WHERE id = ?"
        ).run(it.itemId);
      });
    } catch (err) {
      caught = err;
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }

    // ── النداء المباشر هو من ترجم، لا معالج IPC ──
    assert.ok(caught, 'النداء تحت القفل يجب أن يفشل');
    assert.strictEqual(caught.code, 'E_DB_BUSY', `الكود: ${caught.code} — ${caught.message}`);
    assert.ok(
      !/ERR_SQLITE_ERROR|database is locked|SQLITE_BUSY/i.test(caught.message),
      `الرسالة عربية لا تقنية: ${caught.message}`
    );
    assert.strictEqual(caught.details.retryable, true);

    // ── ولا كتابة: الدالة لم تُستدعَ أصلًا ──
    assert.strictEqual(stock(), 10, 'المخزون لم يتغير');

    // ── وبعد التحرير: نفس النداء ينجح ويكتب ──
    const out = withTransaction(app.db, () => {
      app.db.prepare(
        "UPDATE accessories SET quantity = quantity + 1, updated_at = datetime('now','localtime') WHERE id = ?"
      ).run(it.itemId);
      return 'committed';
    });
    assert.strictEqual(out, 'committed');
    assert.strictEqual(stock(), 11, 'الكتابة وقعت بعد التحرير');
  } finally {
    app.close();
    cleanup(dir);
  }
});
