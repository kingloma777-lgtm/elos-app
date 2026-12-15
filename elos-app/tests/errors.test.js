'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { AppDatabase } = require('../src/db');
const { openDb, closeQuietly } = require('../src/db/connection');
const { buildFromDump } = require('../src/db/schema-build');
const { backupTo } = require('../src/db/backup');
const { DbError, CODES } = require('../src/db/errors');
const { SCHEMA, tempDir, dbPaths, cleanup } = require('./helpers');

test('قاعدة تالفة: خطأ واضح لا انهيار', () => {
  const dir = tempDir();
  const file = path.join(dir, 'corrupt.db');
  try {
    fs.writeFileSync(file, 'this is definitely not a sqlite database');

    assert.throws(
      () => {
        const db = new AppDatabase({ dbPath: file, metaPath: path.join(dir, 'm.db'), schemaPath: SCHEMA });
        try { db.open(); } finally { db.close(); }
      },
      (err) => {
        assert.ok(err instanceof DbError, 'يجب أن يكون DbError');
        assert.equal(err.code, CODES.CORRUPT);
        assert.match(err.message, /تالفة|صالحة/);
        return true;
      }
    );
  } finally {
    cleanup(dir);
  }
});

test('قاعدة مقفولة: خطأ واضح لا انهيار', () => {
  const dir = tempDir();
  const paths = dbPaths(dir);
  try {
    // قاعدة فارغة موجودة مسبقًا
    const seed = openDb(paths.dbPath);
    seed.close();

    // اتصال آخر يحتفظ بقفل الكتابة
    const holder = openDb(paths.dbPath);
    holder.exec('BEGIN IMMEDIATE');

    try {
      // البناء يحتاج قفل كتابة — يجب أن يفشل بخطأ واضح لا انهيار.
      // (في WAL القراءة لا تُحجب، لذلك نختبر عملية كتابة لا قراءة.)
      assert.throws(
        () => {
          const victim = new AppDatabase({ ...paths, schemaPath: SCHEMA, busyTimeout: 50 });
          try { victim.open(); } finally { victim.close(); }
        },
        (err) => {
          assert.ok(err instanceof DbError, 'يجب أن يكون DbError');
          assert.equal(err.code, CODES.BUSY);
          return true;
        }
      );
    } finally {
      try { holder.exec('ROLLBACK'); } catch (_) { /* تجاهل */ }
      closeQuietly(holder);
    }
  } finally {
    cleanup(dir);
  }
});

test('ملف مخطط مفقود: خطأ واضح', () => {
  const dir = tempDir();
  try {
    const db = new AppDatabase({
      ...dbPaths(dir),
      schemaPath: path.join(dir, 'does-not-exist.sql'),
    });
    assert.throws(
      () => db.open(),
      (err) => {
        assert.ok(err instanceof DbError);
        assert.equal(err.code, CODES.NOT_FOUND);
        return true;
      }
    );
    db.close();
  } finally {
    cleanup(dir);
  }
});

test('بيان فاشل أثناء البناء: يفشل بسرعة ويسمّي البيان', () => {
  const dir = tempDir();
  const file = path.join(dir, 'fail.db');
  try {
    const db = openDb(file);
    try {
      const bad = 'CREATE TABLE a(id INTEGER);\nCREATE TABLE b(id INTEGER REFERENCES missing(id));\nTHIS IS NOT SQL;';
      assert.throws(
        () => buildFromDump(db, bad),
        (err) => {
          assert.ok(err instanceof DbError);
          assert.equal(err.code, CODES.BUILD);
          assert.equal(err.details.index, 2, 'رقم البيان الفاشل');
          return true;
        }
      );
      // التراجع الكامل: لا جداول بقيت من المعاملة
      const tables = db.prepare("SELECT count(*) c FROM sqlite_master WHERE type='table'").get().c;
      assert.equal(tables, 0, 'يجب أن يكون ROLLBACK قد أزال كل شيء');
      assert.equal(db.pragma('user_version', { simple: true }), 0, 'لا إصدار بعد فشل البناء');
    } finally {
      closeQuietly(db);
    }
  } finally {
    cleanup(dir);
  }
});
