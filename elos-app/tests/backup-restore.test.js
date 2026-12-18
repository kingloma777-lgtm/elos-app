'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { AppDatabase } = require('../src/db');
const { SCHEMA, BASELINE, tempDir, dbPaths, cleanup } = require('./helpers');

test('نسخة ثم استرجاع: البيانات كما هي', () => {
  const dir = tempDir();
  const paths = dbPaths(dir);
  const backupPath = path.join(dir, 'backup.db');
  const db = new AppDatabase({ ...paths, schemaPath: SCHEMA });

  try {
    db.open();

    // بيانات اختبار داخل جدول قائم (لا منطق محاسبي — مجرد صف)
    db.db.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'test.marker', '42', 'test')").run();
    const before = db.db.prepare("SELECT value FROM settings WHERE key = 'test.marker'").get();
    assert.equal(before.value, '42');

    // نسخة والقاعدة شغالة
    const b = db.backup(backupPath);
    assert.equal(b.integrity, 'ok', 'النسخة يجب أن تجتاز فحص السلامة');
    assert.ok(b.bytes > 0);
    assert.equal(b.tables, BASELINE.tables, 'عدد جداول النسخة');

    // نغيّر الحالة بعد النسخة
    db.db.prepare("DELETE FROM settings WHERE key = 'test.marker'").run();
    assert.equal(db.db.prepare("SELECT value FROM settings WHERE key = 'test.marker'").get(), undefined);

    // استرجاع
    const r = db.restore(backupPath);
    assert.equal(r.integrity, 'ok', 'سلامة القاعدة بعد الاسترجاع');
    assert.ok(fs.existsSync(r.protective), 'يجب إنشاء نسخة وقائية قبل الاستبدال');

    const after = db.db.prepare("SELECT value FROM settings WHERE key = 'test.marker'").get();
    assert.ok(after, 'الصف يجب أن يعود بعد الاسترجاع');
    assert.equal(after.value, '42', 'القيمة يجب أن تكون كما هي');

    // المخطط نفسه لم يتغيّر
    const s = db.status(BASELINE);
    assert.equal(s.tables, BASELINE.tables);
    assert.equal(s.triggers, BASELINE.triggers);
    assert.equal(s.version, 2); // numbered migrations applied on open
  } finally {
    db.close();
    cleanup(dir);
  }
});
