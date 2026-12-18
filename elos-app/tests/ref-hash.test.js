'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const path = require('path');

const { AppDatabase } = require('../src/db');
const { createAuth } = require('../src/main/auth');
const { BASELINE, tempDir, dbPaths, cleanup } = require('./helpers');
const { OWNED_OVERLAY_OBJECTS } = require('../src/db/status');
const { DatabaseSync } = require('node:sqlite');

function hashOf(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    // Reference schema only: owned overlay (auth + migration ledger/indexes)
    // excluded, exactly as status() does — computed independently here.
    const rows = db.prepare(
      `SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
       AND name NOT IN (${OWNED_OVERLAY_OBJECTS.map(() => '?').join(', ')}) ORDER BY type, name`
    ).all(...OWNED_OVERLAY_OBJECTS);
    const txt = rows.map((r) => `${r.type}|${r.name}|${r.sql}`).join('\n');
    return { hash: crypto.createHash('sha256').update(txt, 'utf8').digest('hex'), objects: rows.length };
  } finally { db.close(); }
}

test('بصمة المحتوى: القاعدة المبنية تطابق ref.sqlHash و ref.sqlObjects', () => {
  const dir = tempDir('elos-hash-');
  const { dbPath, metaPath } = dbPaths(dir);
  try {
    const app = new AppDatabase({ dbPath, metaPath });
    app.open();
    const status = app.status(BASELINE);

    assert.strictEqual(status.sqlObjects, BASELINE.sqlObjects, 'عدد كائنات المخطط');
    assert.strictEqual(status.sqlHash, BASELINE.sqlHash, 'بصمة المحتوى');

    // البصمة نفسها محسوبة بطريقة مستقلة عن الكود — تطابق
    const indep = hashOf(dbPath);
    assert.strictEqual(indep.hash, BASELINE.sqlHash);
    assert.strictEqual(indep.objects, BASELINE.sqlObjects);

    // وكل صف في النافذة مطابق — بما فيها البصمة
    for (const r of status.rows) {
      assert.strictEqual(r.ok, true, `الصف «${r.label}» غير مطابق`);
    }
    app.close();
  } finally { cleanup(dir); }
});

test('بصمة المحتوى: تغيير نص كائن واحد يكسر البصمة والأعداد كما هي', () => {
  const dir = tempDir('elos-hash-drift-');
  const { dbPath, metaPath } = dbPaths(dir);
  try {
    const app = new AppDatabase({ dbPath, metaPath });
    app.open();
    const before = app.status(BASELINE);
    app.close();

    // إضافة عمود: عدد الجداول/الفهارس/التريجرات/العروض لا يتغير، نص الجدول يتغير
    const raw = new DatabaseSync(dbPath);
    raw.exec('ALTER TABLE settings ADD COLUMN _drift_probe INTEGER');
    raw.close();

    const after = hashOf(dbPath);
    assert.strictEqual(after.objects, before.sqlObjects, 'عدد الكائنات يجب ألا يتغير');
    assert.notStrictEqual(after.hash, before.sqlHash, 'البصمة يجب أن تتغير');

    // الأعداد كلها كما هي — البصمة وحدها هي التي كشفت الانحراف
    const app2 = new AppDatabase({ dbPath, metaPath });
    app2.open();
    const s2 = app2.status(BASELINE);
    assert.strictEqual(s2.tables, BASELINE.tables);
    assert.strictEqual(s2.indexes, BASELINE.indexes);
    assert.strictEqual(s2.triggers, BASELINE.triggers);
    assert.strictEqual(s2.views, BASELINE.views);
    assert.strictEqual(s2.sqlObjects, BASELINE.sqlObjects, 'عدد الكائنات لم يتغير');
    assert.notStrictEqual(s2.sqlHash, BASELINE.sqlHash, 'البصمة تغيّرت');

    const hashRow = s2.rows.find((r) => r.key === 'sqlHash');
    assert.strictEqual(hashRow.ok, false, 'صف البصمة يجب أن يكون مخالفًا');
    app2.close();
  } finally { cleanup(dir); }
});

test('بصمة المحتوى: الطبقة المملوكة (auth + ترحيلات) لا تكسر عقد المرجع (959)', () => {
  // الإقلاع الكامل يُهيّئ auth_* في backend() قبل --smoke، فالخام
  // 964 كائنًا. العقد للمرجع وحده: الحالة يجب أن تطابقه كلها،
  // مع إعلان الطبقة المستبعدة لا إخفائها.
  const dir = tempDir('elos-hash-auth-');
  const { dbPath, metaPath } = dbPaths(dir);
  try {
    const app = new AppDatabase({ dbPath, metaPath });
    app.open();
    createAuth({ app }).provision();
    const status = app.status(BASELINE);
    assert.strictEqual(status.rawSqlObjects, BASELINE.sqlObjects + 10, 'الخام بعد auth + ترحيلات');
    assert.strictEqual(status.ownedOverlay.sqlObjects, 10);
    assert.deepStrictEqual(status.ownedOverlay.objects, [
      'auth_roles', 'auth_sessions', 'auth_users',
      'idx_auth_sessions_exp', 'idx_auth_sessions_user',
      'schema_migrations',
      'ux_accessories_branch_barcode_active',
      'ux_held_invoice_items_line',
      'ux_installment_payments_plan_number',
      'ux_purchase_order_items_line',
    ]);
    assert.strictEqual(status.tables, BASELINE.tables);
    assert.strictEqual(status.fks, BASELINE.fks);
    assert.strictEqual(status.indexes, BASELINE.indexes);
    assert.strictEqual(status.sqlObjects, BASELINE.sqlObjects);
    assert.strictEqual(status.sqlHash, BASELINE.sqlHash);
    for (const r of status.rows) {
      assert.strictEqual(r.ok, true, `الصف «${r.label}» غير مطابق`);
    }
    app.close();
  } finally { cleanup(dir); }
});
