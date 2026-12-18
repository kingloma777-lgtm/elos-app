'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { AppDatabase } = require('../src/db');
const { SCHEMA, BASELINE, tempDir, dbPaths, cleanup } = require('./helpers');

test('فتح قاعدة مبنية من نسخة قديمة: تُعرَف ولا يُعاد بناؤها', () => {
  const srcDir = tempDir();
  const dstDir = tempDir();
  try {
    // 1) نبني قاعدة أصلية
    const original = new AppDatabase({ ...dbPaths(srcDir), schemaPath: SCHEMA });
    original.open();
    const expected = original.status(BASELINE);
    original.close();

    // 2) ننسخ ملف القاعدة فقط (كما لو كانت نسخة قديمة عند العميل)
    const copyPath = path.join(dstDir, 'elos.db');
    fs.copyFileSync(path.join(srcDir, 'elos.db'), copyPath);
    assert.ok(fs.statSync(copyPath).size > 0);

    // 3) نفتحها: يجب أن تُعرَف كقاعدة مبنية، بلا إعادة بناء وبلا خطأ
    const opened = new AppDatabase({
      dbPath: copyPath,
      metaPath: path.join(dstDir, 'elos.meta.db'),
      schemaPath: SCHEMA,
    });
    opened.open();

    assert.equal(opened.buildResult.built, false, 'لا يجب إعادة البناء على نسخة قديمة');
    assert.equal(opened.buildResult.version, 2, 'الإصدار يُقرأ من الملف نفسه (بعد الترحيلات)');

    const s = opened.status(BASELINE);
    assert.equal(s.version, 2); // v1 copy upgraded by numbered migrations on open
    assert.equal(s.tables, expected.tables);
    assert.equal(s.fks, expected.fks);
    assert.equal(s.indexes, expected.indexes);
    assert.equal(s.triggers, expected.triggers);
    assert.equal(s.views, expected.views);
    assert.equal(s.integrity, 'ok');

    opened.close();
  } finally {
    cleanup(srcDir);
    cleanup(dstDir);
  }
});
