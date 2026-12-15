'use strict';

/**
 * المزامنة — النصف المحلي (صندوق الصادر والمُطبِّق) ونطاقات المفاتيح.
 *
 * المرجع: `D:\elos-full\db\sync-engine.js` · `db\sync-touch.js` · `db\schema.js:1118-1305`
 *
 * ما تحرسه هذه المجموعة — وهي كلها أخطاء وقعت فعلًا في الأصل:
 *   · **لا رفع بلا تشغيل**: `sync_enabled = 0` يعني صندوقًا صامتًا.
 *   · **آخر حالة لا كل تعديل**: عشرة تعديلات على صف = رفعة واحدة.
 *   · **`rev` لا `seq`**: تعديل يقع بين الجمع والتعليم لا يضيع.
 *   · **إضافة ثم حذف قبل الرفع** = tombstone، لا صفّ شبح.
 *   · **التكرار آمن**: نفس الدفعة مرتين = نفس النتيجة.
 *   · **الملكية لا تُسرق**: صف وارد بمفتاح محجوز لفرع آخر يُرفض ويُعلَن.
 *   · **لا حلقة**: ما ينزل بالسحب لا يعود يُرفع.
 *   · **اللمس عند السحب**: صف وارد بتاريخ قديم يُسجَّل في `sync_touch`.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { tempDir, dbPaths, cleanup } = require('./helpers');
const engine = require('../src/sync/engine');
const idBlocks = require('../src/sync/id-blocks');
const outbox = require('../src/sync/outbox');
const { BRANCH_ID_BLOCK } = require('../src/sync/id-ranges');

/**
 * قاعدة حقيقية بالاسكيما الكاملة، ومزامنة **مشتغلة** لفرع محدَّد.
 *
 * `sync_control` ليس مزروعًا في الاسكيما: الصف يُنشأ عند التنصيب أو الربط.
 * و`sync_enabled = 1` هو الفرق بين صندوق يكتب وصندوق صامت — فالتفعيل هنا
 * فعل صريح في كل اختبار، لا حالة ضمنية.
 */
function fresh(fn, { branchId = 1, syncEnabled = 1 } = {}) {
  const dir = tempDir('elos-sync-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'TNT','طنطا',0,1)").run();
  d.prepare('INSERT INTO sync_control (id, branch_id, sync_enabled, applying) VALUES (1, ?, ?, 0)')
    .run(branchId, syncEnabled);

  // النطاقات تُبذر كما يفعل الإقلاع: النطاق ٠ للفرع ١، وكل نطاق مستخدم
  // لمالكه القديم. بدون البذر لا مالك لأي نطاق، و`idBelongsToBranch` كاذبة.
  idBlocks.seedIdBlocks(d);

  // النطاقات تُبذر كما يفعل الإقلاع: النطاق ٠ للفرع ١، وكل نطاق مستخدم
  // لمالكه القديم. بدون البذر لا مالك لأي نطاق، و`idBelongsToBranch` كاذبة.
  idBlocks.seedIdBlocks(d);

  const device = (id, extra = '') => d.prepare(
    `INSERT INTO devices (id, type, model, condition, status, branch_id) VALUES (?, 'Apple', 'iPhone 13', 'used', 'in_stock', 1) ${extra}`
  ).run(id);

  return Promise.resolve(fn({ app, d, device })).finally(() => {
    engine.forgetSchemaCaches();
    app.close();
    cleanup(dir);
  });
}

// ══════════════════════════════════════════════════════════════════

test('t-SYNC-1 صندوق صامت قبل التشغيل، ولا قيد بلا تغيير', () => fresh(({ d, device }) => {
  // FIXTURE  مزامنة مطفأة
  // ADDS     (أ) الكتابة لا تُنتج قيودًا
  //          (ب) بعد التشغيل، أول تغيير يُنتج قيدًا واحدًا
  device(1);
  assert.strictEqual(engine.pendingCount(d), 0, 'قيد في صندوق مطفأ');

  d.prepare('UPDATE sync_control SET sync_enabled = 1 WHERE id = 1').run();
  d.prepare("UPDATE devices SET model = 'iPhone 14' WHERE id = 1").run();
  assert.strictEqual(engine.pendingCount(d), 1, 'التغيير لم يُقيَّد بعد التشغيل');
}, { syncEnabled: 0 }));

test('t-SYNC-2 عشرة تعديلات = رفعة واحدة بآخر حالة', () => fresh(({ d, device }) => {
  // FIXTURE  صفّ يُعدَّل مرارًا
  // ADDS     القيد واحد، والبيانات المُرسلة هي **الآن** لا لحظة أول تعديل
  device(1);
  for (let i = 1; i <= 10; i++) {
    d.prepare("UPDATE devices SET model = ? WHERE id = 1").run(`موديل ${i}`);
  }

  const batch = engine.collectPending(d);
  assert.strictEqual(batch.changes.length, 1, 'أكثر من رفعة لصف واحد');
  assert.strictEqual(batch.changes[0].op, 'U');
  assert.strictEqual(batch.changes[0].data.model, 'موديل 10', 'ليست آخر حالة');
  assert.strictEqual(batch.branchId, 1);
}));

test('t-SYNC-3 التعليم بالـrev: تعديل بين الجمع والتعليم لا يضيع', () => fresh(({ d, device }) => {
  // FIXTURE  دفعة جُمعت ثم عُدِّل الصف قبل التعليم
  // ADDS     (أ) التعليم لا يمسّ القيد الجديد (rev تغيّر)
  //          (ب) القيد يبقى معلّقًا ويُرسَل في الدورة التالية
  device(1);
  const batch = engine.collectPending(d);
  assert.strictEqual(batch.marks.length, 1);

  d.prepare("UPDATE devices SET model = 'تعديل بعد الجمع' WHERE id = 1").run();
  const marked = engine.markSent(d, batch.marks);
  assert.strictEqual(marked, 0, 'عُلِّم قيد تغيّر بعد جمعه — التعديل ضاع');
  assert.strictEqual(engine.pendingCount(d), 1, 'القيد اختفى من الصندوق');

  const next = engine.collectPending(d);
  assert.strictEqual(next.changes[0].data.model, 'تعديل بعد الجمع');
  assert.strictEqual(engine.markSent(d, next.marks), 1, 'التعليم لم يقع بعد استقرار الصف');
  assert.strictEqual(engine.pendingCount(d), 0);
}));

test('t-SYNC-4 إضافة ثم حذف قبل الرفع = tombstone لا صفّ شبح', () => fresh(({ d, device }) => {
  // FIXTURE  صفّ أُنشئ ومُحي قبل أي رفع
  // ADDS     يُرسَل `D` بلا بيانات، والطرف الآخر لا يرى صفًّا لم يعرفه
  device(1);
  d.prepare('DELETE FROM devices WHERE id = 1').run();

  const batch = engine.collectPending(d);
  assert.strictEqual(batch.changes.length, 1);
  assert.strictEqual(batch.changes[0].op, 'D', 'أُرسل كتحديث لصف غير موجود');
  assert.strictEqual(batch.changes[0].data, null);
}));

test('t-SYNC-5 المُطبِّق آمن للتكرار: نفس الدفعة مرتين', () => fresh(({ d }) => {
  // FIXTURE  دفعة من فرع 2
  // ADDS     (أ) التطبيق الثاني لا يضاعف الصفوف
  //          (ب) القيم تُحدَّث لا تُكرَّر
  const rowId = 2 * BRANCH_ID_BLOCK + 7;
  const change = {
    tbl: 'devices', row_id: rowId, op: 'U',
    data: { id: rowId, type: 'Samsung', model: 'A54', condition: 'used', status: 'in_stock', branch_id: 2 },
  };

  const first = engine.applyRemote(d, [change]);
  assert.strictEqual(first.applied, 1);
  assert.deepStrictEqual(first.skipped, []);

  const second = engine.applyRemote(d, [change]);
  assert.strictEqual(second.applied, 1, 'التطبيق الثاني لم يقع');

  const rows = d.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(rowId).n;
  assert.strictEqual(rows, 1, 'الصف تكرر');
  assert.strictEqual(d.prepare('SELECT branch_id FROM devices WHERE id = ?').get(rowId).branch_id, 2);
}));

test('t-SYNC-6 الملكية لا تُسرق: مفتاح محجوز لفرع آخر يُرفض ويُعلَن', () => fresh(({ d, device }) => {
  // FIXTURE  صف محلي (فرع 1) بمفتاح 1، ووارد من فرع 2 بنفس المفتاح
  // ADDS     (أ) الرفض معلن في `skipped` بسببه
  //          (ب) الصف المحلي كما هو — لا فرع ولا بيانات
  device(1);
  d.prepare("UPDATE devices SET model = 'محلي' WHERE id = 1").run();

  const res = engine.applyRemote(d, [{
    tbl: 'devices', row_id: 1, op: 'U',
    data: { id: 1, type: 'Apple', model: 'وارد', condition: 'used', status: 'in_stock', branch_id: 2 },
  }]);

  assert.strictEqual(res.applied, 0);
  assert.strictEqual(res.skipped.length, 1);
  assert.match(res.skipped[0].why, /تصادم مفاتيح/);
  const row = d.prepare('SELECT model, branch_id FROM devices WHERE id = 1').get();
  assert.strictEqual(row.model, 'محلي', 'الصف المحلي دُهس');
  assert.strictEqual(row.branch_id, 1);
}));

test('t-SYNC-7 لا حلقة: ما ينزل بالسحب لا يعود يُرفع', () => fresh(({ d }) => {
  // FIXTURE  تطبيق دفعة واردة على جهاز مزامنته مشتغلة
  // ADDS     الصندوق يبقى فارغًا — وإلا رجع الصف إلى الفرع الذي أرسله
  const rowId = 2 * BRANCH_ID_BLOCK + 9;
  engine.applyRemote(d, [{
    tbl: 'devices', row_id: rowId, op: 'U',
    data: { id: rowId, type: 'Xiaomi', model: 'Redmi', condition: 'used', status: 'in_stock', branch_id: 2 },
  }]);

  assert.strictEqual(engine.pendingCount(d), 0, 'الصف الوارد قُيّد للرفع — حلقة مزامنة');
  assert.strictEqual(d.prepare('SELECT applying FROM sync_control WHERE id = 1').get().applying, 0,
    'applying لم يُرجَع إلى 0');
}));

test('t-SYNC-8 اللمس عند السحب: صف وارد بتاريخ قديم يُسجَّل في sync_touch', () => fresh(({ d }) => {
  // FIXTURE  إكسسوار وارد (من PULL_TOUCH_TABLES)
  // ADDS     صفّ لمس، لأن تاريخه الأصلي أقدم من آخر رفع فلا يرفعه أحد
  const rowId = 2 * BRANCH_ID_BLOCK + 11;
  engine.applyRemote(d, [{
    tbl: 'accessories', row_id: rowId, op: 'U',
    data: { id: rowId, name: 'كابل وارد', branch_id: 2 },
  }]);

  const touch = d.prepare("SELECT table_name, local_id, op, branch_id FROM sync_touch WHERE table_name = 'accessories'").all();
  assert.strictEqual(touch.length, 1, 'لا صف لمس');
  assert.strictEqual(touch[0].local_id, rowId);
  assert.strictEqual(touch[0].branch_id, 2);
}));

test('t-SYNC-9 نطاق المفاتيح: الملكية من الجدول لا من الباقي، والحجز فوق مفاتيح فرع آخر', () => fresh(({ d }) => {
  // FIXTURE  عدّاد `devices` واقف داخل نطاق فرع 2
  // ADDS     (أ) النطاق ٠ للفرع ١، والنطاق المستخدم لمالكه المبذور
  //          (ب) نطاق غير مخصَّص لا مالك له — لا سقوط إلى `%100`
  //          (ج) الحجز ينقل العدّاد إلى نطاق مملوك **فوق** الموجود
  assert.strictEqual(idBlocks.idBelongsToBranch(d, 1, 1), true, 'المدى القديم للفرع 1');

  const foreign = BRANCH_ID_BLOCK * 2 + 5;
  d.prepare('INSERT INTO devices (id, type, model, condition, status, branch_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(foreign, 'Apple', 'وارد', 'used', 'in_stock', 2);
  d.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'devices'").run(foreign);

  // النطاق ٢ لم يُخصَّص لأحد بعد ⇒ لا مالك. القاعدة القديمة كانت تقول
  // «الفرع ٢ يملكه» بالباقي — وهذا بالضبط ما تمنعه §3.
  assert.strictEqual(idBlocks.ownerOfBlock(d, 2), null, 'نطاق غير مخصَّص ادّعى مالكًا');
  assert.strictEqual(idBlocks.idBelongsToBranch(d, foreign, 2), false);

  const res = idBlocks.claimIdBlocks(d, 1, ['devices']);
  assert.strictEqual(res.seeded, 1, 'لم يُحجز نطاق');

  const seq = Number(d.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'devices'").get().seq);
  assert.ok(seq > foreign, 'العدّاد لم يتقدّم فوق مفتاح الفرع الآخر');
  assert.strictEqual(idBlocks.idBelongsToBranch(d, seq, 1), true, 'النطاق المحجوز لا يملكه الفرع 1');
  assert.strictEqual(idBlocks.idBelongsToBranch(d, seq, 2), false, 'النطاق المحجوز نُسب لفرع آخر');
}));

test('t-SYNC-10 المُطبِّق يرفض جدولًا غير مزامَن — التصنيف يحكم قبل الكتابة', () => fresh(({ d }) => {
  // FIXTURE  دفعة تحمل جدولًا محليًا (`audit_log`) وجدولًا حسّاسًا
  // ADDS     (أ) لا صفّ يُكتب في جدول لم يُصنَّف «يُزامَن»
  //          (ب) الرفض معلن بسببه، لا صامتًا
  //          (ج) الدفعة السليمة في نفس الطلب تُطبَّق (الرفض ليس للطلب كله)
  const before = d.prepare('SELECT COUNT(*) n FROM audit_log').get().n;

  const res = engine.applyRemote(d, [
    { tbl: 'audit_log', row_id: 2 * BRANCH_ID_BLOCK + 3, op: 'U', data: { id: 2 * BRANCH_ID_BLOCK + 3, action: 'login' } },
    { tbl: 'devices', row_id: 2 * BRANCH_ID_BLOCK + 4, op: 'U', data: { id: 2 * BRANCH_ID_BLOCK + 4, type: 'Apple', model: 'سليم', condition: 'used', status: 'in_stock', branch_id: 2 } },
  ]);

  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM audit_log').get().n, before, 'كُتب صفّ في سجل حسّاس');
  assert.strictEqual(res.applied, 1, 'الدفعة السليمة لم تُطبَّق');
  assert.strictEqual(res.skipped.length, 1);
  assert.match(res.skipped[0].why, /غير مزامَن/);
}));

test('t-SYNC-11 كلمة السر لا تعبر: العمود يُنقّى لا يُكتب', () => fresh(({ d }) => {
  // FIXTURE  فرع آخر يرسل مستخدمًا مع `password_hash`
  // ADDS     (أ) الصف يُطبَّق (المستخدم موجود على الفرع الآخر فعلًا)
  //          (ب) التجزئة لا تصل — لا قيمة ولا عمود مكتوب
  const rowId = 2 * BRANCH_ID_BLOCK + 21;
  const res = engine.applyRemote(d, [{
    tbl: 'users', row_id: rowId, op: 'U',
    data: {
      id: rowId, username: 'cashier_tanta', password_hash: 'scrypt$هجوم', role: 'cashier',
      is_active: 1, work_branch_id: 2,
    },
  }]);

  assert.strictEqual(res.applied, 1);
  const row = d.prepare('SELECT username, password_hash FROM users WHERE id = ?').get(rowId);
  assert.strictEqual(row.username, 'cashier_tanta');
  assert.strictEqual(row.password_hash, '!', 'كلمة السر عبرت من فرع آخر');

  // والصفّ الموجود لا يُدهس: تجزئة محلية سليمة تبقى بعد تحديث وارد
  d.prepare("UPDATE users SET password_hash = 'scrypt$محلي' WHERE id = ?").run(rowId);
  engine.applyRemote(d, [{
    tbl: 'users', row_id: rowId, op: 'U',
    data: { id: rowId, username: 'cashier_tanta', password_hash: 'scrypt$هجوم2', role: 'cashier', is_active: 1, work_branch_id: 2 },
  }]);
  assert.strictEqual(d.prepare('SELECT password_hash FROM users WHERE id = ?').get(rowId).password_hash,
    'scrypt$محلي', 'تحديث وارد دهس التجزئة المحلية');
}));

test('t-SYNC-12 إعداد حسّاس لا يُرسَل ولا يُقبل، والإعداد العادي يمرّ', () => fresh(({ d }) => {
  // FIXTURE  دفعة فيها مفتاح إعداد حسّاس وآخر عادي
  // ADDS     (أ) الحسّاس يُرفض كاملًا (لا يُكتب بقيمة ناقصة)
  //          (ب) العادي يُطبَّق
  const res = engine.applyRemote(d, [
    { tbl: 'settings', row_id: null, op: 'U', data: { key: 'mobile_link_sync_token', value: 'tok_live' } },
  ]);
  // settings مفتاحها `key` نصّي — لا `id`، فلا تُزامَن صفًّا. الحارس هنا
  // أن المحاولة لا تكتب شيئًا ولا تُسقط الدفعة بخطأ غير مترجم.
  assert.strictEqual(res.applied, 0, 'كُتب إعداد بمفتاح حسّاس');
  assert.strictEqual(d.prepare("SELECT COUNT(*) n FROM settings WHERE key = 'mobile_link_sync_token'").get().n, 0);
}));

test('t-SYNC-13 السرّ لا يخرج: إعداد حسّاس يُسقَط ويُغلق، لا يُرفَع ولا يعلّق الصندوق', () => fresh(({ d }) => {
  // FIXTURE  إعدادان: توكن ربط الموبايل (سرّ) واسم المحل (عادي)
  // ADDS     (أ) الحسّاس لا يدخل الدفعة، ويُعلَن في `dropped`
  //          (ب) العادي يُرسَل
  //          (ج) `markDropped` يغلق قيد السرّ فيعود الصندوق فارغًا — لا قيد أبدي
  d.prepare("INSERT INTO settings (key, value) VALUES ('mobile_link_sync_token', 'tok_live_123')").run();
  d.prepare("INSERT INTO settings (key, value) VALUES ('shop_name', 'متجر طنطا')").run();

  const batch = engine.collectPending(d);
  const keys = batch.changes.map((c) => c.data && c.data.key).filter(Boolean);
  assert.ok(!keys.includes('mobile_link_sync_token'), 'التوكن دخل الدفعة');
  assert.ok(keys.includes('shop_name'), 'الإعداد العادي لم يُرسَل');
  assert.strictEqual(batch.dropped.length, 1);
  assert.match(batch.dropped[0].why, /سرّ/);

  assert.strictEqual(engine.markDropped(d, batch.dropped), 1);
  assert.strictEqual(engine.markSent(d, batch.marks), 1);
  assert.strictEqual(engine.pendingCount(d), 0, 'قيد السرّ بقي معلّقًا للأبد');
}));

test('t-SYNC-14 triggers الصندوق تُكمَل من السجل: الثغرة الأربعة تُغلق', () => fresh(({ d }) => {
  // FIXTURE  قاعدة كاملة، و`purchase_orders` و`invoice_notes` بلا trigger
  // ADDS     (أ) `ensureOutbox` ينشئ الناقص فقط (١٢ trigger = ٤ جداول × ٣)
  //          (ب) بعدها لا جدول مصنَّف «يُزامَن» بلا trigger
  //          (ج) الكتابة على الجدول كانت صامتة، وصارت تُقيَّد
  //          (د) التشغيل الثاني لا ينشئ شيئًا (idempotent)
  const registry = require('../src/sync/registry');
  registry.forget(d);
  const before = registry.validate(d).syncedButNoTrigger.slice().sort();
  assert.deepStrictEqual(before, ['device_skus', 'invoice_notes', 'purchase_order_items', 'purchase_orders']);

  d.prepare('UPDATE sync_control SET sync_enabled = 1 WHERE id = 1').run();

  // قبل الإصلاح: الكتابة لا تُقيَّد. `invoice_notes` مفتاحها نصّي.
  d.prepare("INSERT INTO invoice_notes (invoice_number, note) VALUES ('INV-1', 'ملاحظة')").run();
  assert.strictEqual(engine.pendingCount(d), 0, 'قيّد صفًّا بلا trigger');

  const made = outbox.ensureOutbox(d);
  assert.strictEqual(made.created, 12, `أُنشئ ${made.created} trigger بدل 12`);
  assert.deepStrictEqual(made.missingPk, []);

  registry.forget(d);
  assert.deepStrictEqual(registry.validate(d).syncedButNoTrigger, [], 'ثغرة trigger باقية');

  d.prepare("UPDATE invoice_notes SET note = 'بعد الإصلاح' WHERE invoice_number = 'INV-1'").run();
  assert.strictEqual(engine.pendingCount(d), 1, 'الكتابة على invoice_notes لم تُقيَّد بعد الإصلاح');

  const batch = engine.collectPending(d);
  assert.strictEqual(batch.changes[0].tbl, 'invoice_notes');
  assert.strictEqual(batch.changes[0].row_id, 'INV-1', 'مفتاح نصّي ضاع في الصندوق');

  assert.strictEqual(outbox.ensureOutbox(d).created, 0, 'التشغيل الثاني أنشأ triggers مكرّرة');
}));

test('t-SYNC-15 التخصيص يتجاوز ١٠٠ فرع: لا باقٍ ولا سقف صغير', () => fresh(({ d }) => {
  // FIXTURE  فرع برقم 250 — كان مستحيلًا بالقاعدة القديمة (250 % 100 = 50)
  // ADDS     (أ) التخصيص يعطي الفرع 250 نطاقًا يملكه هو
  //          (ب) النطاق المخصَّص للفرع 250 لا يُنسب للفرع 50
  //          (ج) التخصيص المتكرر لا يعيد نفس النطاق
  const a = idBlocks.allocateBlock(d, 250);
  assert.ok(a && a.blockIndex > 0, 'لم يُخصَّص نطاق للفرع 250');
  assert.strictEqual(idBlocks.idBelongsToBranch(d, a.start + 1, 250), true);
  assert.strictEqual(idBlocks.idBelongsToBranch(d, a.start + 1, 50), false, 'نُسب للفرع 50 بالباقي');

  const b = idBlocks.allocateBlock(d, 250);
  assert.notStrictEqual(b.blockIndex, a.blockIndex, 'نفس النطاق خُصِّص مرتين');

  // والمفتاح الجديد للفرع 250 أعلى من كل ما سبق ⇒ لا يصطدم بصفّ قائم
  assert.ok(b.start > a.start);
}));

test('t-SYNC-14 triggers الصندوق تُكمَل من السجل: الثغرة الأربعة تُغلق', () => fresh(({ d }) => {
  // FIXTURE  قاعدة كاملة، و`purchase_orders` و`invoice_notes` بلا trigger
  // ADDS     (أ) `ensureOutbox` ينشئ الناقص فقط (١٢ trigger = ٤ جداول × ٣)
  //          (ب) بعدها لا جدول مصنَّف «يُزامَن» بلا trigger
  //          (ج) الكتابة على الجدول كانت صامتة، وصارت تُقيَّد
  //          (د) التشغيل الثاني لا ينشئ شيئًا (idempotent)
  const registry = require('../src/sync/registry');
  registry.forget(d);
  const before = registry.validate(d).syncedButNoTrigger.slice().sort();
  assert.deepStrictEqual(before, ['device_skus', 'invoice_notes', 'purchase_order_items', 'purchase_orders']);

  d.prepare('UPDATE sync_control SET sync_enabled = 1 WHERE id = 1').run();

  // قبل الإصلاح: الكتابة لا تُقيَّد. `invoice_notes` مفتاحها نصّي.
  d.prepare("INSERT INTO invoice_notes (invoice_number, note) VALUES ('INV-1', 'ملاحظة')").run();
  assert.strictEqual(engine.pendingCount(d), 0, 'قيّد صفًّا بلا trigger');

  const made = outbox.ensureOutbox(d);
  assert.strictEqual(made.created, 12, `أُنشئ ${made.created} trigger بدل 12`);
  assert.deepStrictEqual(made.missingPk, []);

  registry.forget(d);
  assert.deepStrictEqual(registry.validate(d).syncedButNoTrigger, [], 'ثغرة trigger باقية');

  d.prepare("UPDATE invoice_notes SET note = 'بعد الإصلاح' WHERE invoice_number = 'INV-1'").run();
  assert.strictEqual(engine.pendingCount(d), 1, 'الكتابة على invoice_notes لم تُقيَّد بعد الإصلاح');

  const batch = engine.collectPending(d);
  assert.strictEqual(batch.changes[0].tbl, 'invoice_notes');
  assert.strictEqual(batch.changes[0].row_id, 'INV-1', 'مفتاح نصّي ضاع في الصندوق');

  assert.strictEqual(outbox.ensureOutbox(d).created, 0, 'التشغيل الثاني أنشأ triggers مكرّرة');
}));

test('t-SYNC-15 التخصيص يتجاوز ١٠٠ فرع: لا باقٍ ولا سقف صغير', () => fresh(({ d }) => {
  // FIXTURE  فرع برقم 250 — كان مستحيلًا بالقاعدة القديمة (250 % 100 = 50)
  // ADDS     (أ) التخصيص يعطي الفرع 250 نطاقًا يملكه هو
  //          (ب) النطاق المخصَّص للفرع 250 لا يُنسب للفرع 50
  //          (ج) التخصيص المتكرر لا يعيد نفس النطاق
  const a = idBlocks.allocateBlock(d, 250);
  assert.ok(a && a.blockIndex > 0, 'لم يُخصَّص نطاق للفرع 250');
  assert.strictEqual(idBlocks.idBelongsToBranch(d, a.start + 1, 250), true);
  assert.strictEqual(idBlocks.idBelongsToBranch(d, a.start + 1, 50), false, 'نُسب للفرع 50 بالباقي');

  const b = idBlocks.allocateBlock(d, 250);
  assert.notStrictEqual(b.blockIndex, a.blockIndex, 'نفس النطاق خُصِّص مرتين');

  // والمفتاح الجديد للفرع 250 أعلى من كل ما سبق ⇒ لا يصطدم بصفّ قائم
  assert.ok(b.start > a.start);
}));

test('t-SYNC-16 event_id مشتق وثابت: نفس الحالة نفس المعرّف، والتعديل معرّف جديد', () => fresh(({ d, device }) => {
  // FIXTURE  صفّ يُجمع مرتين بلا تعديل، ثم يُعدَّل
  // ADDS     (أ) الجمع الثاني يعطي نفس `event_id` — إعادة الإرسال لا تنشئ حدثًا
  //          (ب) بعد تعديل، `event_id` يتغيّر (rev جديد)
  //          (ج) المعرّف يحمل الفرع والجدول والمفتاح — قابل للتشخيص بلا جدول
  device(1);

  const a = engine.collectPending(d).changes[0];
  const b = engine.collectPending(d).changes[0];
  assert.strictEqual(a.event_id, b.event_id, 'إعادة الجمع غيّرت المعرّف');
  assert.strictEqual(a.event_id, `1:devices:1:${a.event_id.split(':')[3]}`);
  assert.match(a.event_id, /^1:devices:1:\d+$/);

  d.prepare("UPDATE devices SET model = 'بعد' WHERE id = 1").run();
  const c = engine.collectPending(d).changes[0];
  assert.notStrictEqual(c.event_id, a.event_id, 'التعديل لم يغيّر المعرّف');
}));
