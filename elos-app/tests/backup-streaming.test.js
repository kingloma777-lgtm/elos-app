'use strict';

/**
 * النسخ الاحتياطي المتدفق — قاعدة كبيرة/نامية بلا تحميلها في الذاكرة.
 *
 * ما يُحرَس هنا (ELOS-PRODUCTION-GATES-02 / Workstream A):
 *   · كتابة/قراءة/استخراج الأرشيف بقطع صغيرة — لا Buffer بحجم القاعدة.
 *   · لقطة WAL متسقة أثناء كتابة ملتزمة من اتصال آخر: لا بيع ملتزم
 *     يضيع، ولا بيع ممزق (مجموع البيع = مجموع بنوده دائمًا).
 *   · الاسترجاع يتحقق من السلامة والمفاتيح الخارجية وبصمة كل جدول.
 *   · أرشيف الصيغة 1 (قبل التدفق) ما زال يُسترجع — لا كسر للنسخ القديمة.
 *   · قاعدة تنمو بين نسختين: كل نسخة تُسترجع بعدّها هي.
 *
 * كل البيانات اصطناعية معزولة في مجلد مؤقت.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');

const archive = require('../src/main/backup-archive');
const restore = require('../src/main/backup-restore');
const { openDb, closeQuietly } = require('../src/db/connection');
const { tempDir, cleanup } = require('./helpers');

function makeShopDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDb(file);
  db.exec(`
    CREATE TABLE sales (id INTEGER PRIMARY KEY, branch_id INTEGER NOT NULL, total INTEGER NOT NULL, note TEXT);
    CREATE TABLE sale_items (id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id), amount INTEGER NOT NULL);
    CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
    CREATE TABLE safe (id INTEGER PRIMARY KEY, branch_id INTEGER NOT NULL, balance INTEGER NOT NULL);
  `);
  return db;
}

function insertSales(db, from, count, noteLen = 0) {
  const note = noteLen ? 'x'.repeat(noteLen) : null;
  db.exec('BEGIN');
  try {
    const s = db.prepare('INSERT INTO sales (id, branch_id, total, note) VALUES (?, 1, ?, ?)');
    const i = db.prepare('INSERT INTO sale_items (sale_id, amount) VALUES (?, ?)');
    for (let n = 0; n < count; n += 1) {
      const id = from + n;
      s.run(id, 300, note);
      i.run(id, 100);
      i.run(id, 200);
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_e) { /* تجاهل */ }
    throw err;
  }
}

function salesStats(db) {
  return db.prepare(
    'SELECT count(*) AS c, coalesce(sum(total),0) AS total, coalesce(max(id),0) AS max_id FROM sales'
  ).get();
}

/** كل بيع مجموع بنوده يساوي مجموعه — لا بيع ممزق ولا رصيد مختل. */
function assertBalances(db) {
  const bad = db.prepare(`
    SELECT count(*) AS c FROM sales s
    WHERE s.total <> coalesce((SELECT sum(amount) FROM sale_items WHERE sale_id = s.id), 0)
  `).get().c;
  assert.equal(bad, 0, 'مبيعات مجموع بنودها لا يساوي مجموعها');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0, 'مخالفات مفاتيح خارجية');
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
}

test('backup-streaming: large DB archives/restores without holding it in memory', () => {
  const dir = tempDir('elos-bkstream-');
  const dbFile = path.join(dir, 'db', 'elos.db');
  const db = makeShopDb(dbFile);
  try {
    // ~25 ألف بيع × ~1KB ملاحظة ≈ قاعدة بعشرات الميغابايت.
    insertSales(db, 1, 25000, 1000);
    db.prepare('INSERT INTO safe (id, branch_id, balance) VALUES (1, 1, 7500000)').run();
    const dbBytes = fs.statSync(dbFile).size + (fs.existsSync(`${dbFile}-wal`) ? fs.statSync(`${dbFile}-wal`).size : 0);
    assert.ok(dbBytes > 20 * 1024 * 1024, `قاعدة الاختبار صغيرة أكثر من اللازم: ${dbBytes}`);

    const file = path.join(dir, 'big.temo');
    const memBefore = process.memoryUsage();
    const out = archive.writeArchive({ db, destPath: file, dataDir: dir, appVersion: 'test' });
    const read = archive.readArchive(file);
    const memAfter = process.memoryUsage();

    assert.equal(read.buf, undefined, 'readArchive يجب ألا يُعيد الأرشيف كاملًا في الذاكرة');
    assert.equal(out.bytes, fs.statSync(file).size);
    assert.equal(out.sha256, archive.sha256File(file), 'بصمة الأرشيف المعلنة تطابق الملف');
    // النسخ القديم كان يحتفظ ببايتات القاعدة + يقرأ الأرشيف كاملًا
    // (≥ ضعف حجم القاعدة في Buffers). المتدفق: قطع 1MiB فقط.
    const externalDelta = (memAfter.external + memAfter.arrayBuffers)
      - (memBefore.external + memBefore.arrayBuffers);
    assert.ok(
      externalDelta < dbBytes / 2,
      `ذاكرة خارجية نمت ${externalDelta} لقاعدة ${dbBytes} — ما زال هناك تحميل كامل`
    );

    const target = path.join(dir, 'restored');
    const verified = archive.restoreIntoEmptyDir(file, target);
    assert.equal(verified.matched, true, 'الاسترجاع يطابق بصمات الجداول');
    assert.equal(verified.fk_violations, 0);
    const rdb = openDb(path.join(target, 'db', 'elos.db'), { readonly: true, fileMustExist: true });
    try {
      assertBalances(rdb);
      assert.deepEqual(
        { ...salesStats(rdb) },
        { c: 25000, total: 7500000, max_id: 25000 }
      );
      assert.equal(rdb.prepare('SELECT balance FROM safe WHERE id=1').get().balance, 7500000);
    } finally { closeQuietly(rdb); }
  } finally {
    closeQuietly(db);
    cleanup(dir);
  }
});

test('backup-streaming: committed WAL sales (main + meta) survive backup', () => {
  const dir = tempDir('elos-bkwal-');
  const dbFile = path.join(dir, 'db', 'elos.db');
  const db = makeShopDb(dbFile);
  const metaFile = path.join(dir, 'db', 'elos.meta.db');
  const meta = openDb(metaFile);
  let writer = null;
  try {
    meta.exec('CREATE TABLE licence (id INTEGER PRIMARY KEY, state TEXT)');
    insertSales(db, 1, 10);
    // منع الـcheckpoint التلقائي: المبيعات الملتزمة تعيش في WAL وحده.
    db.pragma('wal_autocheckpoint = 0');
    meta.pragma('wal_autocheckpoint = 0');
    writer = openDb(dbFile);
    writer.pragma('wal_autocheckpoint = 0');
    insertSales(writer, 11, 5); // ملتزمة، في WAL، والاتصال ما زال مفتوحًا
    meta.prepare("INSERT INTO licence (id, state) VALUES (1, 'active')").run();
    assert.ok(fs.existsSync(`${dbFile}-wal`) && fs.statSync(`${dbFile}-wal`).size > 0, 'WAL موجود فعلًا');

    const file = path.join(dir, 'wal.temo');
    archive.writeArchive({ db, destPath: file, dataDir: dir });
    const target = path.join(dir, 'restored');
    const verified = archive.restoreIntoEmptyDir(file, target);
    assert.equal(verified.matched, true);

    const rdb = openDb(path.join(target, 'db', 'elos.db'), { readonly: true, fileMustExist: true });
    try {
      assertBalances(rdb);
      assert.equal(salesStats(rdb).c, 15, 'مبيعات WAL الملتزمة لا تضيع');
    } finally { closeQuietly(rdb); }
    const rmeta = openDb(path.join(target, 'db', 'elos.meta.db'), { readonly: true, fileMustExist: true });
    try {
      assert.equal(rmeta.prepare('SELECT state FROM licence WHERE id=1').get().state, 'active');
    } finally { closeQuietly(rmeta); }
  } finally {
    closeQuietly(writer);
    closeQuietly(meta);
    closeQuietly(db);
    cleanup(dir);
  }
});

test('backup-streaming: backup during concurrent committed writes is a consistent prefix', async () => {
  const dir = tempDir('elos-bkconc-');
  const dbFile = path.join(dir, 'db', 'elos.db');
  const db = makeShopDb(dbFile);
  let worker = null;
  try {
    insertSales(db, 1, 2000, 200);
    // كاتب متزامن في خيط آخر: بيع+بنوده في معاملة واحدة، بلا توقف.
    worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const w = new DatabaseSync(workerData.file);
      w.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON');
      const s = w.prepare('INSERT INTO sales (id, branch_id, total, note) VALUES (?, 1, 300, ?)');
      const i = w.prepare('INSERT INTO sale_items (sale_id, amount) VALUES (?, ?)');
      let id = workerData.from;
      parentPort.postMessage('ready');
      for (;;) {
        w.exec('BEGIN IMMEDIATE');
        s.run(id, 'y'.repeat(200)); i.run(id, 100); i.run(id, 200);
        w.exec('COMMIT');
        id += 1;
      }
    `, { eval: true, workerData: { file: dbFile, from: 2001 } });
    await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    });

    const file = path.join(dir, 'conc.temo');
    archive.writeArchive({ db, destPath: file, dataDir: dir });
    await worker.terminate();
    worker = null;

    const target = path.join(dir, 'restored');
    const verified = archive.restoreIntoEmptyDir(file, target);
    assert.equal(verified.matched, true);
    const rdb = openDb(path.join(target, 'db', 'elos.db'), { readonly: true, fileMustExist: true });
    try {
      assertBalances(rdb);
      const st = salesStats(rdb);
      assert.ok(st.c >= 2000, `لا بيع ملتزم قبل النسخ ضاع: ${st.c}`);
      assert.equal(st.max_id, st.c, 'اللقطة بادئة متسقة بلا فجوات أو بيع ممزق');
      assert.equal(st.total, st.c * 300);
    } finally { closeQuietly(rdb); }
  } finally {
    if (worker) await worker.terminate();
    closeQuietly(db);
    cleanup(dir);
  }
});

test('backup-streaming: growing DB — each backup restores its own count', () => {
  const dir = tempDir('elos-bkgrow-');
  const db = makeShopDb(path.join(dir, 'db', 'elos.db'));
  try {
    insertSales(db, 1, 100);
    const f1 = path.join(dir, 'g1.temo');
    archive.writeArchive({ db, destPath: f1, dataDir: dir });
    insertSales(db, 101, 900);
    const f2 = path.join(dir, 'g2.temo');
    archive.writeArchive({ db, destPath: f2, dataDir: dir });
    assert.ok(fs.statSync(f2).size > fs.statSync(f1).size, 'النسخة الثانية أكبر مع النمو');

    for (const [file, count] of [[f1, 100], [f2, 1000]]) {
      const target = path.join(dir, `r-${count}`);
      assert.equal(archive.restoreIntoEmptyDir(file, target).matched, true);
      const rdb = openDb(path.join(target, 'db', 'elos.db'), { readonly: true, fileMustExist: true });
      try {
        assertBalances(rdb);
        assert.equal(salesStats(rdb).c, count);
      } finally { closeQuietly(rdb); }
    }
  } finally {
    closeQuietly(db);
    cleanup(dir);
  }
});

test('backup-streaming: legacy format-1 archive still restores and stages', () => {
  const dir = tempDir('elos-bklegacy-');
  const dbFile = path.join(dir, 'db', 'elos.db');
  const db = makeShopDb(dbFile);
  try {
    insertSales(db, 1, 25);
    // بناء أرشيف صيغة 1 يدويًا كما كان الكود القديم: بصمة جدول =
    // sha256 لأسطر JSON مرتبة، والحمولة بايتات القاعدة.
    const snap = path.join(dir, 'snap.db');
    db.exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
    const legacyDigest = (table) => {
      const rows = db.prepare(`SELECT * FROM "${table}"`).all();
      const lines = rows.map((r) => JSON.stringify(r)).sort();
      return {
        name: table,
        rows: rows.length,
        digest: crypto.createHash('sha256').update(Buffer.from(lines.join('\n'), 'utf8')).digest('hex'),
      };
    };
    const payload = fs.readFileSync(snap);
    const header = {
      format: 1,
      created_at: new Date().toISOString(),
      tables: ['sales', 'sale_items', 'safe'].map(legacyDigest),
      entries: [{
        name: 'db/elos.db',
        size: payload.length,
        sha256: crypto.createHash('sha256').update(payload).digest('hex'),
      }],
    };
    const hb = Buffer.from(JSON.stringify(header), 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(hb.length, 0);
    const file = path.join(dir, 'legacy.temo');
    fs.writeFileSync(file, Buffer.concat([Buffer.from('TEMOBK01', 'ascii'), len, hb, payload]));

    const target = path.join(dir, 'restored');
    assert.equal(archive.restoreIntoEmptyDir(file, target).matched, true, 'صيغة 1 تُسترجع ببصمتها القديمة');

    const dataDir = path.join(dir, 'live');
    fs.mkdirSync(path.join(dataDir, 'db'), { recursive: true });
    const staged = restore.stageRestore({ archiveFile: file, dataDir });
    assert.equal(staged.tables, 3);
    const applied = restore.applyPendingRestore({ dataDir });
    assert.equal(applied.applied, true, JSON.stringify(applied));
    const rdb = openDb(path.join(dataDir, 'db', 'elos.db'), { readonly: true, fileMustExist: true });
    try { assert.equal(salesStats(rdb).c, 25); } finally { closeQuietly(rdb); }
  } finally {
    closeQuietly(db);
    cleanup(dir);
  }
});

test('backup-streaming: FK-violating or truncated archive never restores as matched', () => {
  const dir = tempDir('elos-bkbad-');
  const db = makeShopDb(path.join(dir, 'db', 'elos.db'));
  try {
    insertSales(db, 1, 10);
    // بند يتيم: علاقة مكسورة داخل القاعدة نفسها (FK معطلة لحظة الإدخال).
    db.pragma('foreign_keys = OFF');
    db.prepare('INSERT INTO sale_items (sale_id, amount) VALUES (999999, 50)').run();
    db.pragma('foreign_keys = ON');
    const file = path.join(dir, 'orphan.temo');
    archive.writeArchive({ db, destPath: file, dataDir: dir });

    const verified = archive.restoreIntoEmptyDir(file, path.join(dir, 'r1'));
    assert.equal(verified.matched, false, 'مخالفة FK تمنع matched رغم تطابق البصمات');
    assert.ok(verified.fk_violations > 0);
    assert.throws(
      () => restore.stageRestore({ archiveFile: file, dataDir: path.join(dir, 'live') }),
      /المفاتيح الخارجية/
    );

    // قطع ذيل الأرشيف: يُرفض قبل كتابة أي ملف.
    const bytes = fs.readFileSync(file);
    const trunc = path.join(dir, 'trunc.temo');
    fs.writeFileSync(trunc, bytes.subarray(0, bytes.length - 10));
    const target = path.join(dir, 'r2');
    assert.throws(() => archive.extractArchive(trunc, target), /مقطوعة|تالفة/);
    assert.equal(fs.existsSync(target), false, 'لا استخراج جزئي عند الرفض');

    // قلب بايت في الحمولة: بصمة البند ترفضه قبل الكتابة.
    const flipped = Buffer.from(bytes);
    flipped[flipped.length - 1] ^= 0xff;
    const flipFile = path.join(dir, 'flip.temo');
    fs.writeFileSync(flipFile, flipped);
    assert.throws(() => archive.readArchive(flipFile), /بصمته لا تطابق/);
  } finally {
    closeQuietly(db);
    cleanup(dir);
  }
});
