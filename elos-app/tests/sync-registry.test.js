'use strict';

/**
 * سجل جداول المزامنة — §4 من المواصفة.
 *
 * ما تحرسه هذه المجموعة، وكلها أعطال وقعت أو كانت ستقع:
 *   · **جدول جديد يُنسى**: يُضاف إلى الاسكيما بلا تصنيف ⇒ يبقى بلا مزامنة
 *     إلى الأبد بلا خطأ. الحارس: `missing` يجب أن يكون فارغًا.
 *   · **تصنيف يخالف الواقع**: جدول يُقال عنه «يُزامَن» ولا trigger له ⇒
 *     الكتابة عليه لا تصل. الحارس يثبّت الاستثناءات الأربعة بالاسم، فأي
 *     trigger جديد يُضاف يكسر الاختبار حتى يُحدَّث السجل.
 *   · **ترتيب اعتماديات مكسور**: الأب بعد الابن مع مفاتيح أجنبية مفعّلة.
 *   · **سرّ يعبر**: `password_hash` و`settings` الحسّاسة تُنقّى في الاتجاهين.
 *   · **وثيقة تتقادم**: `docs/SYNC-TABLE-REGISTRY.md` تُولَّد من الاسكيما،
 *     فاختلافها يعني أن أحدًا عدّل الاسكيما ولم يُحدّث السجل.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { AppDatabase } = require('../src/db');
const { tempDir, dbPaths, cleanup } = require('./helpers');
const registry = require('../src/sync/registry');

const ROOT = path.join(__dirname, '..');

/**
 * قاعدة حقيقية كاملة — لا :memory:، لأن ما يُفحص هو ما يبنيه المنتج فعلًا
 * (نفس `buildFromDump`، نفس الـtriggers).
 */
function withDb(fn) {
  const dir = tempDir('elos-reg-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  try { return fn(app.db); } finally { app.close(); cleanup(dir); }
}

test('t-REG-1 كل جدول في الاسكيما مصنَّف مرة واحدة، ولا تصنيف لجدول غير موجود', () => withDb((d) => {
  // FIXTURE  الاسكيما الكاملة كما يبنيها المنتج
  // ADDS     (أ) لا جدول بلا تصنيف — الحارس ضد جدول جديد يُنسى
  //          (ب) لا تصنيف لجدول محذوف — السجل لا يتضخم بأسماء ميتة
  //          (ج) كل جدول مصنَّف له مفتاح أساسي واحد أو غير مزامَن
  const v = registry.validate(d);

  assert.deepStrictEqual(v.missing, [], `جداول بلا تصنيف: ${v.missing.join(', ')}`);
  assert.deepStrictEqual(v.unknown, [], `تصنيف لجدول غير موجود: ${v.unknown.join(', ')}`);
  assert.deepStrictEqual(v.noSinglePk, [], `جدول مزامَن بلا مفتاح واحد: ${v.noSinglePk.join(', ')}`);
  assert.deepStrictEqual(v.badExclude, [], 'عمود مستثنى غير موجود في جدوله');

  // ١١٦ جدولًا حقيقيًا (بلا sqlite_%) — الرقم مُثبَّت عمدًا: تغيّره يعني
  // جدولًا أُضيف أو حُذف، وهو حدث يستحق مراجعة السجل لا مروره صامتًا.
  // windows-fix ledger: كان 112 (4.2.0)؛ +4 جداول ستور 4.3.1 (M206/M207:
  // store_listings/photos/branch_info/requests) مصنَّفة local_only في السجل.
  assert.strictEqual(v.counts.total, 117, 'عدد الجداول تغيّر — راجع السجل'); // +schema_migrations (gates-02 C, local_only)
  assert.strictEqual(
    v.counts.branch_owned + v.counts.tenant_shared + v.counts.local_only + v.counts.excluded_sensitive,
    v.counts.total, 'مجموع الفئات لا يساوي عدد الجداول'
  );
}));

test('t-REG-2 «يُزامَن» يعني trigger موجود — والثغرة تُغلق عند التشغيل', () => withDb((d) => {
  // FIXTURE  السجل مقابل الـtriggers، قبل `ensureOutbox` وبعدها
  // ADDS     (أ) الاسكيما المشحونة فيها ٤ جداول مصنَّفة «تُزامَن» بلا trigger
  //              — تُثبَّت بالاسم لأنها كانت ثغرة صامتة (الكتابة لا تصل)
  //          (ب) بعد `ensureOutbox` لا ثغرة واحدة — الإصلاح مُثبت لا موعود
  //          (ج) لا جدول غير مزامَن له trigger
  const outbox = require('../src/sync/outbox');

  const before = registry.validate(d);
  assert.deepStrictEqual(
    before.syncedButNoTrigger.slice().sort(),
    ['device_skus', 'invoice_notes', 'purchase_order_items', 'purchase_orders'],
    'تغيّرت مجموعة الجداول المصنَّفة «تُزامَن» بلا trigger — راجع السجل والوثيقة'
  );
  assert.deepStrictEqual(before.triggeredButNotSynced, [],
    `جداول لها trigger وليست مزامَنة: ${before.triggeredButNotSynced.join(', ')}`);

  outbox.ensureOutbox(d);
  registry.forget(d);
  const after = registry.validate(d);
  assert.deepStrictEqual(after.syncedButNoTrigger, [],
    `ثغرة trigger باقية بعد ensureOutbox: ${after.syncedButNoTrigger.join(', ')}`);
  assert.deepStrictEqual(after.triggeredButNotSynced, []);
}));

test('t-REG-3 ترتيب التطبيق: الأب قبل الابن، ولا حلقة', () => withDb((d) => {
  // FIXTURE  كل الجداول المزامَنة ومفاتيحها الأجنبية
  // ADDS     كل جدول يظهر بعد كل جدول يشير إليه بـFK
  const map = registry.build(d);
  const { order, cycles } = registry.applyOrder(d, map);

  assert.deepStrictEqual(cycles, [], `حلقة اعتماديات: ${cycles.join(', ')}`);
  assert.strictEqual(order.length, [...map.values()].filter((r) => r.sync).length);

  const pos = new Map(order.map((t, i) => [t, i]));
  for (const [t, rec] of map) {
    if (!rec.sync) continue;
    for (const fk of rec.fks) {
      if (!pos.has(fk.table) || fk.table === t) continue;
      assert.ok(pos.get(fk.table) < pos.get(t),
        `${t} يُطبَّق قبل أبيه ${fk.table}`);
    }
  }
}));

test('t-REG-4 التنقية: كلمة السر لا تعبر، وإعداد حسّاس لا يُرسَل', () => {
  // FIXTURE  صف مستخدم وصفّ إعداد حسّاس
  // ADDS     (أ) `password_hash` يُحذف ويُعلَن
  //          (ب) صف إعداد بمفتاح حسّاس يُلغى كاملًا (null) لا يُنقّى جزئيًا
  //          (ج) صف عادي يمرّ كما هو بلا تغيير
  const u = registry.redactRow('users', {
    id: 1, username: 'admin', password_hash: 'scrypt$...', role: 'admin',
    failed_attempts: 3, locked_until: null, last_login: '2026-12-13',
  });
  assert.strictEqual(u.row.password_hash, undefined);
  assert.strictEqual(u.row.failed_attempts, undefined);
  assert.strictEqual(u.row.username, 'admin', 'حقل سليم مُسّ');
  assert.deepStrictEqual(u.redacted.sort(), ['failed_attempts', 'last_login', 'locked_until', 'password_hash']);

  const s = registry.redactRow('settings', { key: 'mobile_link_sync_token', value: 'abc' });
  assert.strictEqual(s.row, null, 'إعداد حسّاس عبر');

  const ok = registry.redactRow('settings', { key: 'shop_name', value: 'متجري' });
  assert.strictEqual(ok.row.key, 'shop_name');
  assert.strictEqual(ok.row.value, 'متجري');

  const plain = registry.redactRow('sales', { id: 5, total: 100 });
  assert.deepStrictEqual(plain.redacted, []);
  assert.strictEqual(plain.row.total, 100);
});

test('t-REG-5 الوثيقة المولَّدة تطابق الاسكيما', () => {
  // FIXTURE  docs/SYNC-TABLE-REGISTRY.md المخزّنة
  // ADDS     تعديل الاسكيما بلا إعادة توليد = فشل، لا وثيقة تكذب
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'gen-sync-registry.js'), '--check'], {
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0,
    `الوثيقة لا تطابق الاسكيما — شغّل: node tools/gen-sync-registry.js\n${r.stderr || ''}`);

  for (const f of ['SYNC-TABLE-REGISTRY.md', 'SYNC-TABLE-REGISTRY.csv', 'SYNC-REGISTRY-GAPS.md']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', f)), `ملف مفقود: docs/${f}`);
  }
});
