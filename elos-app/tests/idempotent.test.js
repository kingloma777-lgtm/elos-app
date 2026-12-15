'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const { AppDatabase } = require('../src/db');
const { SCHEMA, BASELINE, tempDir, dbPaths, cleanup } = require('./helpers');

test('بناء مرتين متتاليتين: الثانية لا تبني ولا ترمي', () => {
  const dir = tempDir();
  const paths = dbPaths(dir);
  try {
    const first = new AppDatabase({ ...paths, schemaPath: SCHEMA });
    first.open();
    const afterFirst = first.status(BASELINE);
    assert.equal(first.buildResult.built, true);
    first.close();

    const sizeAfterFirst = fs.statSync(paths.dbPath).size;

    const second = new AppDatabase({ ...paths, schemaPath: SCHEMA });
    second.open();
    assert.equal(second.buildResult.built, false, 'التشغيل الثاني يجب ألا يبني');
    assert.equal(second.buildResult.reason, 'already-built');

    const afterSecond = second.status(BASELINE);
    assert.deepEqual(
      {
        tables: afterSecond.tables, fks: afterSecond.fks, indexes: afterSecond.indexes,
        triggers: afterSecond.triggers, views: afterSecond.views, integrity: afterSecond.integrity,
      },
      {
        tables: afterFirst.tables, fks: afterFirst.fks, indexes: afterFirst.indexes,
        triggers: afterFirst.triggers, views: afterFirst.views, integrity: afterFirst.integrity,
      },
      'الأرقام يجب ألا تتغيّر بين التشغيلين'
    );

    // لا تضخّم في الحجم نتيجة إعادة البناء
    const sizeAfterSecond = fs.statSync(paths.dbPath).size;
    assert.equal(sizeAfterSecond, sizeAfterFirst, 'حجم الملف يجب ألا يتغيّر');

    second.close();
  } finally {
    cleanup(dir);
  }
});
