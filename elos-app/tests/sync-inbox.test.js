'use strict';

/**
 * طبقة الوارد — §7 · §8 · §9 من مواصفة مزامنة الفروع.
 *
 * ما تحرسه هذه المجموعة، وكلها أعطال تكلّف بيانات لا رسائل خطأ:
 *   · **حدث مرتين = أثر واحد**: الـupsert يحمي الصف، ولا يحمي عملية غير
 *     idempotent. الحارس هنا صفّ `sync_inbox`.
 *   · **فاشل لا يضيع**: صفّ حجر دائم بالحمولة، وإعادة محاولة صريحة.
 *   · **المؤشر لا يسبق التطبيق**: التطبيق + الوارد + المؤشر في معاملة واحدة.
 *   · **لا بعث بعد الموت**: شاهد حذف يمنع تحديثًا متأخرًا من إنشاء الصف.
 *   · **الملكية لا تُسرق**: صفّ فرع آخر لا يُكتب فوق صفّ محلي.
 *
 * ⚠️ هذا الملف **غير مسجَّل في `tests/run.js`** عمدًا: جلسة أخرى تملك ذلك
 * الملف الآن، وتسجيله يغيّر العدّاد المعلَن في `shell.test.js` الذي تملكه
 * أيضًا. يُشغَّل مباشرةً:
 *   node --test tests/sync-inbox.test.js
 * وتسجيله سطر واحد: `require('./sync-inbox.test');` بعد `sync-registry.test`.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { tempDir, dbPaths, cleanup } = require('./helpers');
const engine = require('../src/sync/engine');
const inbox = require('../src/sync/inbox');
const idBlocks = require('../src/sync/id-blocks');
const outbox = require('../src/sync/outbox');
const { BRANCH_ID_BLOCK } = require('../src/sync/id-ranges');

/**
 * قاعدة حقيقية كاملة + فرع + مؤشر + نطاقات مبذورة.
 * `sync_enabled = 1` فعل صريح: الصندوق الصامت لا يصلح لاختبار الوارد.
 */
function fresh(fn, { branchId = 1, syncEnabled = 1 } = {}) {
  const dir = tempDir('elos-inbox-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'TNT','طنطا',0,1)").run();
  d.prepare('INSERT INTO sync_control (id, branch_id, sync_enabled, applying) VALUES (1, ?, ?, 0)')
    .run(branchId, syncEnabled);

  idBlocks.seedIdBlocks(d);
  outbox.ensureOutbox(d);
  inbox.prepare(d);

  return Promise.resolve(fn({ app, d })).finally(() => {
    engine.forgetSchemaCaches();
    app.close();
    cleanup(dir);
  });
}

/** حدث وارد من فرع ٢ — الشكل الذي يفترضه الـhub */
function ev(over = {}) {
  return {
    event_id: 'evt-1',
    server_seq: 1,
    transaction_id: 'tx-1',
    tbl: 'devices',
    row_id: 2 * BRANCH_ID_BLOCK + 7,
    op: 'U',
    data: { id: 2 * BRANCH_ID_BLOCK + 7, type: 'Samsung', model: 'A54', condition: 'used', status: 'in_stock', branch_id: 2 },
    ...over,
    // Audit-D78: row_id override must carry matching pk (mismatch now rejected)
    ...(over.row_id != null && !over.data
      ? { data: { id: over.row_id, type: 'Samsung', model: 'A54', condition: 'used', status: 'in_stock', branch_id: 2 } }
      : {}),
  };
}

// ══════════════════════════════════════════════════════════════════

test('t-IN-1 أول استلام: يُطبَّق ويُسجَّل ويُقدَّم المؤشر', () => fresh(({ d }) => {
  // FIXTURE  حدث واحد سليم، مؤشر عند ٠
  // ADDS     (أ) الصف موجود بعد الدفعة
  //          (ب) صفّ وارد واحد بحالة applied
  //          (ج) المؤشر = server_seq، لا صفر ولا أكثر
  assert.strictEqual(inbox.getCursor(d), 0);

  const r = inbox.applyBatch(d, { events: [ev()] });
  assert.strictEqual(r.applied, 1);
  assert.strictEqual(r.duplicates, 0);
  assert.strictEqual(r.quarantined, 0);
  assert.strictEqual(r.cursor, 1);

  const row = d.prepare('SELECT model, branch_id FROM devices WHERE id = ?').get(2 * BRANCH_ID_BLOCK + 7);
  assert.strictEqual(row.model, 'A54');
  assert.strictEqual(row.branch_id, 2);

  const st = inbox.stats(d);
  assert.strictEqual(st.applied, 1);
  assert.strictEqual(st.open, 0);
  assert.strictEqual(st.cursor, 1);
}));

test('t-IN-2 تكرار التسليم: نفس الحدث مرتين = أثر واحد', () => fresh(({ d }) => {
  // FIXTURE  نفس الحدث يُسلَّم مرتين (انقطاع بعد التطبيق وقبل ACK)
  // ADDS     (أ) التطبيق الثاني لا يُكتب شيئًا
  //          (ب) يُعدّ «مكرَّرًا» لا «مطبَّقًا»
  //          (ج) صفّ الوارد واحد — لا صفّان
  //          (د) عملية غير idempotent لا تتكرر: نتحقق بعدّاد فعلي
  const e = ev();
  const first = inbox.applyBatch(d, { events: [e] });
  assert.strictEqual(first.applied, 1);

  const second = inbox.applyBatch(d, { events: [e] });
  assert.strictEqual(second.applied, 0, 'الحدث طُبِّق مرتين');
  assert.strictEqual(second.duplicates, 1);

  const n = d.prepare('SELECT COUNT(*) n FROM sync_inbox WHERE event_id = ?').get(e.event_id).n;
  assert.strictEqual(n, 1, 'صفّ وارد مكرّر');
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(e.row_id).n, 1);
}));

test('t-IN-3 فشل جزئي: حدث فاسد يُحجَر وإخوته يمرّون', () => fresh(({ d }) => {
  // FIXTURE  ثلاثة أحداث، الأوسط جدول غير مزامَن (`audit_log`)
  // ADDS     (أ) الاثنان السليمان يُطبَّقان
  //          (ب) الفاسد في الحجر بسبب واضح، لا في السجل المؤقت
  //          (ج) المؤشر يتقدّم فوقه لأن أثره محفوظ — لا يُجمّد الفرع
  const bad = ev({ event_id: 'evt-bad', server_seq: 2, tbl: 'audit_log', row_id: 5, data: { id: 5 } });
  const third = ev({ event_id: 'evt-3', server_seq: 3, row_id: 2 * BRANCH_ID_BLOCK + 8, data: { id: 2 * BRANCH_ID_BLOCK + 8, type: 'Apple', model: 'X', condition: 'used', status: 'in_stock', branch_id: 2 } });

  const r = inbox.applyBatch(d, { events: [ev(), bad, third] });
  assert.strictEqual(r.applied, 2, 'الحدث السليم بعد الفاسد لم يُطبَّق');
  assert.strictEqual(r.quarantined, 1);
  assert.match(r.errors[0].why, /غير مزامَن/);
  assert.strictEqual(r.cursor, 3, 'المؤشر لم يتقدّم فوق المحجور');

  const open = inbox.openErrors(d);
  assert.strictEqual(open.length, 1);
  assert.strictEqual(open[0].event_id, 'evt-bad');
  assert.ok(open[0].error, 'لا سبب مكتوب');
}));

test('t-IN-4 تراجع المعاملة: فشل غير محتوى يُلغي الدفعة كلها والمؤشر', () => fresh(({ d }) => {
  // FIXTURE  trigger على جدول الحجر نفسه يرفض الكتابة (فشل خارج قدرة
  //          الـsavepoint على الاحتواء)
  // ADDS     (أ) لا صفّ مطبَّق من الدفعة
  //          (ب) لا صفّ وارد
  //          (ج) المؤشر كما كان — لم يتقدّم على بيانات لم تُطبَّق
  d.exec(`
    CREATE TRIGGER trg_block_quarantine BEFORE INSERT ON sync_inbox_errors
    BEGIN SELECT RAISE(ABORT, 'حجر معطّل للاختبار'); END;
  `);

  const r = (() => {
    try { return inbox.applyBatch(d, { events: [ev(), ev({ event_id: 'evt-2', server_seq: 2, tbl: 'audit_log', row_id: 9, data: {} })] }); }
    catch (e) { return { threw: e.message }; }
  })();

  assert.ok(r.threw || r.applied === 0, 'الدفعة نُفِّذت رغم فشل الحجر');
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM sync_inbox').get().n, 0, 'صفّ وارد بقي');
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(2 * BRANCH_ID_BLOCK + 7).n, 0,
    'صفّ بقي مطبَّقًا بعد تراجع الدفعة');
  assert.strictEqual(inbox.getCursor(d), 0, 'المؤشر تقدّم على بيانات لم تُطبَّق');
}));

test('t-IN-5 المؤشر: لا يتراجع ولا يتقدّم على دفعة فارغة', () => fresh(({ d }) => {
  // FIXTURE  دفعة تُقدّم المؤشر إلى ٥، ثم دفعة بمؤشر أقدم
  // ADDS     (أ) الدفعة الفارغة لا تحرّك المؤشر
  //          (ب) مؤشر أقدم لا يُرجع الحالة إلى الوراء
  inbox.applyBatch(d, { events: [ev({ server_seq: 5 })] });
  assert.strictEqual(inbox.getCursor(d), 5);

  const empty = inbox.applyBatch(d, { events: [] });
  assert.strictEqual(empty.cursor, 5);

  assert.strictEqual(inbox.advanceCursor(d, 3), 0, 'المؤشر تراجع');
  assert.strictEqual(inbox.getCursor(d), 5);
}));

test('t-IN-6 شاهد الحذف: الحذف الوارد يُطبَّق ويُترك شاهدًا', () => fresh(({ d }) => {
  // FIXTURE  صفّ موجود ثم حدث حذف من فرعه
  // ADDS     (أ) الصف اختفى
  //          (ب) شاهد دائم في `sync_tombstones` بفرعه الأصلي
  //          (ج) الشاهد لا يُحذف مع الصف — الدليل يبقى
  const id = 2 * BRANCH_ID_BLOCK + 7;
  inbox.applyBatch(d, { events: [ev({ server_seq: 1 })] });
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(id).n, 1);

  const r = inbox.applyBatch(d, { events: [ev({ event_id: 'evt-del', server_seq: 2, op: 'D', data: null })] });
  assert.strictEqual(r.applied, 1);
  assert.strictEqual(r.deleted, 1);

  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(id).n, 0);
  const t = d.prepare('SELECT branch_id, purged_at FROM sync_tombstones WHERE tbl = ? AND row_id = ?')
    .get('devices', String(id));
  assert.ok(t, 'لا شاهد حذف');
  assert.strictEqual(t.branch_id, 2, 'فرع الشاهد خطأ');
  assert.strictEqual(t.purged_at, null);
}));

test('t-IN-7 لا بعث بعد الموت: تحديث متأخر لا يُنشئ صفًّا محذوفًا', () => fresh(({ d }) => {
  // FIXTURE  حذف ثم تحديث لنفس الصف (شبكة أعادت الترتيب)
  // ADDS     (أ) الصف لا يعود
  //          (ب) الحدث يُسجَّل «متجاوَز» بسببه، لا مطبَّقًا ولا صامتًا
  //          (ج) المؤشر يتقدّم — الحدث عُولج
  const id = 2 * BRANCH_ID_BLOCK + 7;
  inbox.applyBatch(d, { events: [ev({ server_seq: 1 })] });
  inbox.applyBatch(d, { events: [ev({ event_id: 'evt-del', server_seq: 2, op: 'D', data: null })] });

  const r = inbox.applyBatch(d, { events: [ev({ event_id: 'evt-late', server_seq: 3, op: 'U' })] });
  assert.strictEqual(r.applied, 0, 'الصف بُعث بعد الموت');
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(id).n, 0);

  const row = d.prepare('SELECT status, note FROM sync_inbox WHERE event_id = ?').get('evt-late');
  assert.strictEqual(row.status, 'skipped');
  assert.match(row.note, /شاهد حذف/);
  assert.strictEqual(r.cursor, 3);
}));

test('t-IN-8 حجر الحدث غير الصالح: مفقود المعرّف · عملية مجهولة · صفّ حسّاس', () => fresh(({ d }) => {
  // FIXTURE  ثلاثة أحداث لا تصلح للتطبيق
  // ADDS     (أ) كل واحد في الحجر بسببه
  //          (ب) لا شيء كُتب في جداول البيانات
  //          (ج) الحمولة محفوظة — يمكن فحصها وإعادة المحاولة
  const r = inbox.applyBatch(d, {
    events: [
      { event_id: '', server_seq: 1, tbl: 'devices', row_id: 1, op: 'U', data: {} },
      ev({ event_id: 'evt-op', server_seq: 2, op: 'X' }),
      ev({ event_id: 'evt-secret', server_seq: 3, tbl: 'settings', row_id: 4, op: 'U', data: { id: 4, key: 'mobile_link_sync_token', value: 'tok' } }),
    ],
  });

  assert.strictEqual(r.quarantined, 3, 'حدث غير صالح مرّ');
  assert.strictEqual(r.applied, 0);
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM devices').get().n, 0);
  assert.strictEqual(d.prepare("SELECT COUNT(*) n FROM settings WHERE key = 'mobile_link_sync_token'").get().n, 0,
    'سرّ كُتب من فرع آخر');

  const open = inbox.openErrors(d);
  assert.strictEqual(open.length, 3);
  assert.ok(open.every((o) => o.error && o.error.length > 3), 'سبب ناقص');
  const payload = d.prepare("SELECT payload FROM sync_inbox_errors WHERE event_id = 'evt-op'").get();
  assert.ok(payload.payload && payload.payload.includes('evt-op'), 'الحمولة لم تُحفظ');
}));

test('t-IN-9 إعادة المحاولة بعد الحجر: تُنجح بعد إزالة السبب', () => fresh(({ d }) => {
  // FIXTURE  حدث بمفتاح محجوز محليًا لفرع آخر (تصادم ملكية) ثم يُزال السبب
  // ADDS     (أ) أول محاولة: حجر، لا كتابة
  //          (ب) إعادة المحاولة قبل إزالة السبب: تفشل وتزيد المحاولات
  //          (ج) بعد إزالة الصف المتصادم: تنجح ويُعلَّم الصف resolved
  const id = 1;
  d.prepare("INSERT INTO devices (id, type, model, condition, status, branch_id) VALUES (?, 'Apple', 'محلي', 'used', 'in_stock', 1)").run(id);

  const e = ev({ event_id: 'evt-clash', server_seq: 4, row_id: id, data: { id, type: 'Samsung', model: 'وارد', condition: 'used', status: 'in_stock', branch_id: 2 } });
  const first = inbox.applyBatch(d, { events: [e] });
  assert.strictEqual(first.quarantined, 1);
  assert.match(first.errors[0].why, /تصادم مفاتيح/);
  assert.strictEqual(d.prepare('SELECT model FROM devices WHERE id = ?').get(id).model, 'محلي', 'الصف المحلي دُهس');

  const retryFail = inbox.retryQuarantined(d, 'evt-clash');
  assert.strictEqual(retryFail.ok, false, 'نجحت المحاولة قبل إزالة السبب');
  assert.strictEqual(d.prepare("SELECT attempts FROM sync_inbox_errors WHERE event_id = 'evt-clash'").get().attempts, 2);

  d.prepare('DELETE FROM devices WHERE id = ?').run(id);
  const retryOk = inbox.retryQuarantined(d, 'evt-clash');
  assert.strictEqual(retryOk.ok, true, 'إعادة المحاولة لم تنجح بعد إزالة السبب');
  assert.strictEqual(d.prepare('SELECT model FROM devices WHERE id = ?').get(id).model, 'وارد');

  const q = d.prepare("SELECT resolved_at FROM sync_inbox_errors WHERE event_id = 'evt-clash'").get();
  assert.ok(q.resolved_at, 'الحجر لم يُعلَّم كمُعالَج');
  assert.strictEqual(inbox.stats(d).open, 0);
}));

test('t-IN-10 ترتيب المفاتيح الأجنبية: الابن قبل الأب لا يُسقط الصفّين', () => fresh(({ d }) => {
  // FIXTURE  بند مخزن (ابن) قبل مخزنه (أب) في نفس الدفعة
  // ADDS     (أ) الاثنان يُطبَّقان رغم الترتيب المعكوس (fk معطّل طول التطبيق)
  //          (ب) ترتيب السجل (`applyOrder`) يضع الأب قبل الابن — فالترتيب
  //              الصحيح موجود حين نحتاجه، والاعتماد لا يُترك للحظّ
  const whId = 2 * BRANCH_ID_BLOCK + 30;
  const itemId = 2 * BRANCH_ID_BLOCK + 31;

  const child = ev({
    event_id: 'evt-item', server_seq: 1, tbl: 'warehouse_items', row_id: itemId,
    data: { id: itemId, warehouse_id: whId, name: 'بند وارد', branch_id: 2 },
  });
  const parent = ev({
    event_id: 'evt-wh', server_seq: 2, tbl: 'warehouses', row_id: whId,
    data: { id: whId, name: 'مخزن طنطا', type: 'devices', branch_id: 2 },
  });

  const r = inbox.applyBatch(d, { events: [child, parent] });
  assert.deepStrictEqual(r.skipped, [], `رفض: ${JSON.stringify(r.skipped)}`);
  assert.strictEqual(r.applied, 2, 'الترتيب المعكوس أسقط صفًّا');
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM warehouse_items WHERE id = ?').get(itemId).n, 1);
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM warehouses WHERE id = ?').get(whId).n, 1);

  const registry = require('../src/sync/registry');
  registry.forget(d);
  const { order } = registry.applyOrder(d);
  assert.ok(order.indexOf('warehouses') < order.indexOf('warehouse_items'), 'ترتيب السجل يخالف الاعتماديات');
}));

test('t-IN-11 ملكية محلية: صفّ فرع آخر لا يدهس صفًّا محليًّا', () => fresh(({ d }) => {
  // FIXTURE  صفّ محلي (فرع ١) بمفتاح 1، ووارد من فرع ٢ بنفس المفتاح
  // ADDS     (أ) الحجر بسبب الملكية، لا الكتابة
  //          (ب) الصف المحلي كما هو: موديله وفرعه
  //          (ج) لا شاهد حذف ولا صفّ وارد «مطبَّق» لهذا الحدث
  d.prepare("INSERT INTO devices (id, type, model, condition, status, branch_id) VALUES (1, 'Apple', 'محلي', 'used', 'in_stock', 1)").run();

  const r = inbox.applyBatch(d, {
    events: [ev({ event_id: 'evt-own', server_seq: 1, row_id: 1, data: { id: 1, type: 'Samsung', model: 'وارد', condition: 'used', status: 'in_stock', branch_id: 2 } })],
  });

  assert.strictEqual(r.applied, 0);
  assert.strictEqual(r.quarantined, 1);
  assert.match(r.errors[0].why, /تصادم مفاتيح/);
  const row = d.prepare('SELECT model, branch_id FROM devices WHERE id = 1').get();
  assert.strictEqual(row.model, 'محلي');
  assert.strictEqual(row.branch_id, 1);
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM sync_tombstones').get().n, 0);
}));

test('t-IN-12 تنظيف الشواهد والوارد: الوسم قبل الحذف، والمفتوح لا يُمسّ', () => fresh(({ d }) => {
  // FIXTURE  شاهد حذف قديم + شاهد حديث + صفّ حجر مفتوح
  // ADDS     (أ) `retireTombstones` يوسم القديم فقط ويُبقيه في الجدول
  //          (ب) الشاهد الموسوم لا يمنع كتابة جديدة (خرج من مسار القرار)
  //          (ج) صفّ الحجر المفتوح يبقى بعد `pruneInbox`
  const id = 2 * BRANCH_ID_BLOCK + 40;
  inbox.applyBatch(d, { events: [ev({ server_seq: 1, row_id: id })] });
  inbox.applyBatch(d, { events: [ev({ event_id: 'evt-del2', server_seq: 2, row_id: id, op: 'D', data: null })] });

  d.prepare("UPDATE sync_tombstones SET deleted_at = datetime('now','localtime','-120 days') WHERE row_id = ?").run(String(id));
  const ret = inbox.retireTombstones(d, 90);
  assert.strictEqual(ret.purged, 1);
  assert.strictEqual(ret.remaining, 0);
  assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM sync_tombstones WHERE row_id = ?').get(String(id)).n, 1,
    'الشاهد حُذف بدل أن يُوسَم');

  // بعد الوسم: صفّ جديد بنفس المفتاح مسموح (خرج من مسار القرار)
  const again = inbox.applyBatch(d, { events: [ev({ event_id: 'evt-new', server_seq: 3, row_id: id })] });
  assert.strictEqual(again.applied, 1, 'الشاهد الموسوم ما زال يمنع الكتابة');

  inbox.applyBatch(d, { events: [{ event_id: 'evt-q', server_seq: 4, tbl: 'audit_log', row_id: 1, op: 'U', data: {} }] });
  d.prepare("UPDATE sync_inbox_errors SET first_seen_at = datetime('now','localtime','-90 days')").run();
  inbox.pruneInbox(d, 30);
  assert.strictEqual(inbox.stats(d).open, 1, 'صفّ حجر مفتوح حُذف بالتنظيف');
}));

test('t-IN-13 غياب صفّ التحكّم لا يصنع حلقة: التطبيق يُسكِت الصندوق', () => fresh(({ d }) => {
  // FIXTURE  قاعدة فيها مزامنة مشتغلة ثم صفّ تحكّم محذوف (أو قاعدة قديمة)
  // ADDS     (أ) `prepare` يعيد الصفّ بلا تفعيل (sync_enabled = 0)
  //          (ب) التطبيق الوارد لا يُنتج قيدًا في الصندوق — لا حلقة
  d.prepare('DELETE FROM sync_control').run();
  inbox.prepare(d);

  const ctl = d.prepare('SELECT branch_id, sync_enabled FROM sync_control WHERE id = 1').get();
  assert.ok(ctl, 'صفّ التحكّم لم يُعَد');
  assert.strictEqual(ctl.sync_enabled, 0, 'التحضير فعّل المزامنة');

  // نفعّلها صراحة، ثم نطبّق: `applying = 1` يجب أن يمنع القيد
  d.prepare('UPDATE sync_control SET sync_enabled = 1 WHERE id = 1').run();
  const before = engine.pendingCount(d);
  inbox.applyBatch(d, { events: [ev({ event_id: 'evt-loop', server_seq: 1 })] });
  assert.strictEqual(engine.pendingCount(d), before, 'الصفّ الوارد قُيّد للرفع — حلقة مزامنة');
  assert.strictEqual(d.prepare('SELECT applying FROM sync_control WHERE id = 1').get().applying, 0);
}));
