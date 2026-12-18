'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { AppDatabase } = require('../src/db');
const { SCHEMA, BASELINE, tempDir, dbPaths, cleanup } = require('./helpers');

test('بناء من صفر: النتيجة تطابق baseline.ref', () => {
  const dir = tempDir();
  const db = new AppDatabase({ ...dbPaths(dir), schemaPath: SCHEMA });
  try {
    db.open();
    assert.equal(db.buildResult.built, true, 'يجب أن يكون بناءً فعليًا لا قاعدة موجودة');
    assert.equal(db.buildResult.version, 1, 'إصدار المخطط يبدأ من 1');

    const s = db.status(BASELINE);
    assert.equal(s.tables, BASELINE.tables, 'عدد الجداول');
    assert.equal(s.fks, BASELINE.fks, 'عدد المفاتيح الأجنبية');
    assert.equal(s.indexes, BASELINE.indexes, 'عدد الفهارس');
    assert.equal(s.indexesExplicit, BASELINE.indexesExplicit, 'الفهارس الصريحة');
    assert.equal(s.indexesAuto, BASELINE.indexesAuto, 'الفهارس التلقائية');
    assert.equal(s.triggers, BASELINE.triggers, 'عدد التريجرات');
    assert.equal(s.views, BASELINE.views, 'عدد العروض');
    assert.equal(s.integrity, BASELINE.integrity, 'سلامة القاعدة');
    assert.equal(s.version, 2, 'الإصدار بعد الترحيلات المرقّمة');

    // كل صف يجب أن يكون مطابقًا للعقد
    for (const row of s.rows) {
      assert.equal(row.ok, true, `العنصر ${row.key} غير مطابق: ${row.value} ≠ ${row.expected}`);
    }
  } finally {
    db.close();
    cleanup(dir);
  }
});
