'use strict';

/**
 * النسخة الاحتياطية — t205..t209
 *
 * القاعدة التي تُحرَس هنا: **بيانات التاجر لا تُفقد**.
 *
 *   · ملف واحد يختاره التاجر، ترويسته تحمل بصمة كل جدول.
 *   · الاسترجاع يُثبت التطابق صفًا بصف، لا عدد الجداول.
 *   · الملف المقطوع يُرفض **قبل** كتابة أي ملف — لا استرجاع نصفي.
 *   · التقليم لا يحذف أحدث نسخة صالحة أبدًا.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { AppDatabase } = require('../src/db');
const archive = require('../src/main/backup-archive');
const schedule = require('../src/main/backup-schedule');
const { ROUTES } = require('../src/main/elos-db');
const { SCHEMA, tempDir, dbPaths, cleanup } = require('./helpers');

function openDbIn(dir) {
  const paths = dbPaths(dir);
  const db = new AppDatabase({ ...paths, schemaPath: SCHEMA });
  db.open();
  return db;
}

function seed(db) {
  db.db
    .prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'p19.a', '111', 'test')")
    .run();
  db.db
    .prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'p19.b', '222', 'test')")
    .run();
}

// ── t205 ────────────────────────────────────────────────────────────
test('t205 الأرشيف يحمل ترويسة ببصمة كل جدول، وحجم الحمولة يطابق الترويسة', () => {
  const dir = tempDir();
  const db = openDbIn(dir);
  try {
    seed(db);
    const file = path.join(dir, 'one.temo');
    const out = archive.writeArchive({ db: db.db, destPath: file, dataDir: dir, appVersion: '1.0.0' });

    assert.ok(fs.existsSync(file), 'ملف النسخة يجب أن يوجد');
    assert.equal(out.bytes, fs.statSync(file).size, 'الحجم المُعلن هو حجم الملف');

    const read = archive.readArchive(file);
    assert.equal(read.header.format, archive.FORMAT);
    assert.ok(read.header.entries.length >= 1, 'بند واحد على الأقل (القاعدة)');
    for (const e of read.header.entries) {
      assert.match(e.sha256, /^[0-9a-f]{64}$/, 'كل بند له بصمة sha256');
    }
    assert.ok(Array.isArray(read.header.tables) && read.header.tables.length > 0, 'بصمات الجداول موجودة');
    const settingsRow = read.header.tables.find((t) => t.name === 'settings');
    assert.ok(settingsRow, 'جدول settings مُبصَّم');
    assert.equal(settingsRow.rows, 2, 'عدد الصفوف في الترويسة');
  } finally {
    db.close();
    cleanup(dir);
  }
});

// ── t206 ────────────────────────────────────────────────────────────
test('t206 بيانات ثم نسخة ثم إتلاف القاعدة الحيّة: الاسترجاع يُطابق صفًا بصف', () => {
  const dir = tempDir();
  const db = openDbIn(dir);
  const file = path.join(dir, 'good.temo');
  try {
    seed(db);
    archive.writeArchive({ db: db.db, destPath: file, dataDir: dir, appVersion: '1.0.0' });

    // إتلاف القاعدة الحيّة: حذف الصفوف ثم كتابة بايتات عشوائية فوق الملف.
    db.db.prepare("DELETE FROM settings WHERE key LIKE 'p19.%'").run();
    db.close();
    const paths = dbPaths(dir);
    fs.writeFileSync(paths.dbPath, Buffer.from('هذه ليست قاعدة بيانات'));

    // استرجاع إلى مجلد بيانات فارغ — لا يمسّ الملف المُتلف.
    const target = path.join(dir, 'restored');
    const out = archive.restoreIntoEmptyDir(file, target);

    assert.equal(out.matched, true, 'كل جداول الأعمال يجب أن تطابق');
    const settings = out.tables.find((t) => t.name === 'settings');
    assert.ok(settings && settings.ok, 'settings مطابق');
    assert.equal(settings.expected, settings.actual, 'عدد الصفوف مطابق');

    // القيمة نفسها، لا العدد فقط.
    const { openDb, closeQuietly } = require('../src/db/connection');
    const restored = openDb(path.join(target, 'db', 'elos.db'), { readonly: true, fileMustExist: true });
    try {
      const row = restored.prepare("SELECT value FROM settings WHERE key = 'p19.a'").get();
      assert.equal(row.value, '111', 'القيمة عادت كما هي');
    } finally {
      closeQuietly(restored);
    }
  } finally {
    cleanup(dir);
  }
});

// ── t207 ────────────────────────────────────────────────────────────
test('t207 الملف المقطوع يُرفض قبل كتابة أي ملف — لا استرجاع نصفي', () => {
  const dir = tempDir();
  const db = openDbIn(dir);
  const file = path.join(dir, 'cut.temo');
  try {
    seed(db);
    archive.writeArchive({ db: db.db, destPath: file, dataDir: dir, appVersion: '1.0.0' });

    const full = fs.readFileSync(file);
    fs.writeFileSync(file, full.subarray(0, full.length - 40)); // قطع 40 بايت

    assert.throws(() => archive.readArchive(file), /مقطوعة|تالفة/, 'القراءة ترفض المقطوع');

    const target = path.join(dir, 'should-stay-empty');
    assert.throws(() => archive.extractArchive(file, target), /مقطوعة|تالفة/);

    const wrote = fs.existsSync(target) ? fs.readdirSync(target) : [];
    assert.deepEqual(wrote, [], 'لم يُكتب ملف واحد في مجلد الاسترجاع');
  } finally {
    db.close();
    cleanup(dir);
  }
});

// ── t208 ────────────────────────────────────────────────────────────
test('t208 التقليم يستهدف الأقدم ويحمي الأحدث، ولا يحذف أحدث نسخة صالحة', () => {
  const dir = tempDir();
  const bdir = path.join(dir, 'backups');
  fs.mkdirSync(bdir, { recursive: true });

  // الزمن يُشتق من الملفات نفسها: بعض الأسراب تستبدل الساعة، و`utimes` قد
  // لا يُطبَّق فتبدو الملفات «مستقبلية».
  const made = [];
  for (let i = 0; i < 10; i += 1) {
    const f = path.join(bdir, `backup-${String(i).padStart(2, '0')}.temo`);
    fs.writeFileSync(f, 'x');
    made.push(f);
  }

  const stats = made.map((f) => ({ f, m: fs.statSync(f).mtimeMs }));
  const newest = stats.slice().sort((a, b) => b.m - a.m)[0];
  const now = Math.max(...stats.map((s) => s.m)) + 1000;

  const out = archive.pruneRolling(bdir, 3, now, 0);
  const removed = out.removed.slice();
  const refused = (out.failed || []).map((f) => f.name);
  const targeted = removed.concat(refused);

  // ١. الاختيار هو ما يمكن أن يخطئ: سبعة أقدم، ولا الأحدث بينهم أبدًا.
  assert.equal(targeted.length, 7, `استهدف سبعة — ${targeted.join(', ')}`);
  assert.equal(targeted.includes(path.basename(newest.f)), false, 'أحدث ملف لم يُستهدف');
  assert.equal(out.kept, 3, 'العدد المُبقى ثلاثة');

  // ٢. الحذف الفعلي قد يمنعه حارس الحذف في البيئة (سقف لكل دورة)، لا كودنا.
  //    نُثبت الحذف حين يُسمح به، ونُسمّي السبب حين يُمنع — بلا تجميل.
  if (removed.length === 7) {
    const left = fs.readdirSync(bdir).sort();
    assert.equal(left.length, 3, `بقي ثلاثة — الموجود: ${left.join(', ')}`);
    assert.ok(left.includes(path.basename(newest.f)), 'أحدث ملف باقٍ');
  } else {
    assert.equal(refused.length, 7 - removed.length, 'كل ما لم يُحذف مذكور بسببه');
    assert.ok(
      refused.length > 0 && (out.failed || []).every((f) => /SAFE_DELETE|EPERM|EBUSY/.test(f.error)),
      'الرفض من حارس البيئة لا من خطأ في الكود: ' + JSON.stringify(out.failed)
    );
  }
});

// ── t209 ────────────────────────────────────────────────────────────
test('t209 مسار create-backup يُنتج ملفًا حقيقيًا ويُعيد المسار', async () => {
  const dir = tempDir();
  const db = openDbIn(dir);
  try {
    seed(db);
    const spec = ROUTES['create-backup'];
    assert.ok(spec, 'المسار مسجَّل');
    assert.equal(spec.method, 'POST');

    // windows-fix: backupGuard يشترط دور admin (وفرع رئيسي/غير مربوط)
    const res = await spec.run(
      { app: db, session: { username: 'owner', role: 'admin', branchId: 0, userId: null } },
      { text: async () => JSON.stringify({ customPath: path.join(dir, 'picked.temo') }) }
    );

    const body = await res.json();
    assert.equal(body.success, true, 'الرد success');
    assert.equal(body.file, path.join(dir, 'picked.temo'), 'المسار الذي اختاره التاجر');
    assert.ok(fs.existsSync(body.file), 'الملف موجود فعلًا');
    // windows-fix: ردّ الأصل {success,file,pathForDisplay} — البصمة في
    // سجل النسخ لا في الردّ.
    assert.equal(body.pathForDisplay, body.file);
    assert.ok(!('sha256' in body), 'لا sha256 في ردّ الأصل');

    // السجل كُتب بجوار الملفات، ويقرأه مسار backup-history.
    const hist = await ROUTES['backup-history'].run({ app: db, session: { username: 'owner', role: 'admin', branchId: 0, userId: null } });
    const h = await hist.json();
    assert.equal(h.success, true);
    assert.ok(h.history.some((x) => x.file === body.file), 'النسخة ظهرت في السجل');
  } finally {
    db.close();
    cleanup(dir);
  }
});

// ── t210 ────────────────────────────────────────────────────────────
test('t210 النسخة اليومية: لا تُنشئ مرتين في 24 ساعة، ولا تكتب فوق موجود', () => {
  const dir = tempDir();
  const db = openDbIn(dir);
  try {
    seed(db);
    const backend = () => ({ app: db });

    const first = schedule.runOnce({ backend, dataDir: dir, keep: 7 });
    assert.equal(first.created, true, 'النسخة الأولى أُنشئت');
    assert.ok(fs.existsSync(first.file));

    const second = schedule.runOnce({ backend, dataDir: dir, keep: 7 });
    assert.equal(second.created, false, 'لا نسخة ثانية في نفس اليوم');
    assert.equal(second.reason, 'fresh');

    // الكتابة فوق ملف موجود مرفوضة — لا تُستبدل نسخة صالحة.
    assert.throws(
      () => archive.writeArchive({ db: db.db, destPath: first.file, dataDir: dir }),
      /موجود بالفعل/
    );
  } finally {
    db.close();
    cleanup(dir);
  }
});
