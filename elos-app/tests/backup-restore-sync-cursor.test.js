'use strict';
/**
 * ELOS-RELEASE-CERTIFICATION-01 / Worker A: adoptSnapshotCursor wiring.
 *
 * يُحرَس هنا:
 *   · الأرشيف يضمّن مؤشر المزامنة الملتقَط قبل اللقطة (الاتجاه الآمن).
 *   · التجهيز/التنزيل لا يتبنّى أبدًا؛ التبنّي بعد تطبيق متحقق فقط.
 *   · التبنّي exact-set لا max: نسخة أقدم تُعيد سحب الفرق لا تخطّيه.
 *   · ackedCursor ينزل لحد المؤشر، والطابور/nextSeq محفوظان.
 *   · فشل/عبث/رجوع = المؤشر والقاعدة كما هما؛ حالة هب تالفة = رفض
 *     قبل استبدال الحيّة؛ مؤشر غير معروف = لا اختراع + تحذير صريح.
 *   · استرجاع الهب معزول بالحساب: معرّف غريب يُرفض ولا يُجهَّز شيء.
 *
 * كل البيانات اصطناعية معزولة في مجلدات مؤقتة.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const archive = require('../src/main/backup-archive');
const restore = require('../src/main/backup-restore');
const restorePending = require('../src/main/restore-pending');
const { HubClient, HubError } = require('../src/main/hub-client');
const { createHub } = require('../src/main/hub');
const { openDb, closeQuietly } = require('../src/db/connection');
const { tempDir, cleanup } = require('./helpers');

function makeDb(file, saleIds) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDb(file);
  db.exec('CREATE TABLE sales (id INTEGER PRIMARY KEY, branch_id INTEGER NOT NULL, total INTEGER NOT NULL)');
  const ins = db.prepare('INSERT INTO sales (id, branch_id, total) VALUES (?, 1, 300)');
  for (const id of saleIds) ins.run(id);
  return db;
}

function writeHubState(dataDir, state) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'hub-state.json'), JSON.stringify(state), { mode: 0o600 });
}

function readHubState(dataDir) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, 'hub-state.json'), 'utf8'));
}

function saleIds(dataDir) {
  const db = openDb(path.join(dataDir, 'db', 'elos.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare('SELECT id FROM sales ORDER BY id').all().map((r) => r.id);
  } finally { closeQuietly(db); }
}

/** أرشيف مصدر بمبيعات [1,2] ومؤشر حالة 100 ما لم يُمرَّر غيره. */
function makeArchive(dir, { stateCursor = 100, syncCursor = undefined } = {}) {
  const srcDir = path.join(dir, 'src');
  if (stateCursor !== null) {
    writeHubState(srcDir, { cursor: stateCursor, ackedCursor: stateCursor, queue: [], nextSeq: 1 });
  }
  const db = makeDb(path.join(srcDir, 'db', 'elos.db'), [1, 2]);
  try {
    const file = path.join(dir, 'snap.temo');
    archive.writeArchive({ db, destPath: file, dataDir: srcDir, appVersion: 'test', syncCursor });
    return file;
  } finally { closeQuietly(db); }
}

/** مجلد بيانات حيّ بمبيعات [9] وحالة هب متقدمة عن النسخة. */
function makeLive(dir, state = { cursor: 150, ackedCursor: 150, queue: [{ seq: 7 }], nextSeq: 8 }) {
  const dataDir = path.join(dir, 'live');
  const db = makeDb(path.join(dataDir, 'db', 'elos.db'), [9]);
  closeQuietly(db);
  if (state !== null) writeHubState(dataDir, state);
  return dataDir;
}

test('sync-cursor: الأرشيف يضمّن مؤشر الحالة قبل اللقطة، والصريح يغلبه، والتلف = null', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const auto = makeArchive(dir);
    assert.strictEqual(archive.readHeader(auto).sync_cursor, 100);
    assert.strictEqual(archive.readArchive(auto).header.sync_cursor, 100);

    const explicit = path.join(dir, 'explicit.temo');
    const srcDir = path.join(dir, 'src');
    const db = openDb(path.join(srcDir, 'db', 'elos.db'));
    try {
      archive.writeArchive({ db, destPath: explicit, dataDir: srcDir, syncCursor: 42 });
    } finally { closeQuietly(db); }
    assert.strictEqual(archive.readHeader(explicit).sync_cursor, 42);

    // حالة هب تالفة لا تُفشل النسخة: المؤشر غير معروف بصدق.
    fs.writeFileSync(path.join(srcDir, 'hub-state.json'), '{corrupt');
    const unknown = path.join(dir, 'unknown.temo');
    const db2 = openDb(path.join(srcDir, 'db', 'elos.db'));
    try {
      archive.writeArchive({ db: db2, destPath: unknown, dataDir: srcDir });
    } finally { closeQuietly(db2); }
    assert.strictEqual(archive.readHeader(unknown).sync_cursor, null);

    const db3 = openDb(path.join(srcDir, 'db', 'elos.db'));
    try {
      assert.throws(
        () => archive.writeArchive({ db: db3, destPath: path.join(dir, 'bad.temo'), dataDir: srcDir, syncCursor: -1 }),
        /sync_cursor/
      );
    } finally { closeQuietly(db3); }
  } finally { cleanup(dir); }
});

test('sync-cursor: التجهيز لا يتبنّى، والتطبيق يضبط المؤشر بالضبط (أقدم يعيد السحب)', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const file = makeArchive(dir); // مؤشر 100، مبيعات [1,2]
    const dataDir = makeLive(dir); // مؤشر 150، مبيعات [9]، طابور فيه عنصر
    const staged = restore.stageRestore({ archiveFile: file, dataDir, actor: { username: 'owner' } });
    assert.strictEqual(staged.syncCursor, 100);
    assert.strictEqual(readHubState(dataDir).cursor, 150, 'التجهيز لا يمسّ المؤشر');
    assert.deepStrictEqual(saleIds(dataDir), [9], 'التجهيز لا يمسّ القاعدة');

    const applied = restore.applyPendingRestore({ dataDir });
    assert.strictEqual(applied.applied, true);
    assert.strictEqual(applied.sync_cursor, 100);
    assert.strictEqual(applied.sync_cursor_adopted, true);
    assert.deepStrictEqual(saleIds(dataDir), [1, 2]);
    const state = readHubState(dataDir);
    assert.strictEqual(state.cursor, 100, 'exact-set لا max: 101..150 ستُعاد سحبها');
    assert.strictEqual(state.ackedCursor, 100, 'acked ينزل لحد المؤشر لإعادة الإقرار');
    assert.deepStrictEqual(state.queue, [{ seq: 7 }], 'الطابور محفوظ');
    assert.strictEqual(state.nextSeq, 8, 'nextSeq محفوظ');
  } finally { cleanup(dir); }
});

test('sync-cursor: جهاز جديد بلا حالة هب — تُنشأ بالمؤشر وacked=0', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const file = makeArchive(dir);
    const dataDir = makeLive(dir, null);
    restore.stageRestore({ archiveFile: file, dataDir });
    const applied = restore.applyPendingRestore({ dataDir });
    assert.strictEqual(applied.applied, true);
    assert.strictEqual(applied.sync_cursor_adopted, true);
    assert.deepStrictEqual(readHubState(dataDir), {
      cursor: 100, ackedCursor: 0, queue: [], nextSeq: 1,
    }, 'acked=0 حتى يصل إقرار snapshot للهب فيبدأ التنظيف');
  } finally { cleanup(dir); }
});

test('sync-cursor: عبث بالمجهَّز = فشل تطبيق والمؤشر والقاعدة كما هما', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const file = makeArchive(dir);
    const dataDir = makeLive(dir);
    const staged = restore.stageRestore({ archiveFile: file, dataDir });
    const stagedDb = openDb(path.join(staged.staging, 'db', 'elos.db'));
    try {
      stagedDb.prepare('UPDATE sales SET total = 999 WHERE id = 1').run();
    } finally { closeQuietly(stagedDb); }
    const applied = restore.applyPendingRestore({ dataDir });
    assert.strictEqual(applied.applied, false);
    assert.deepStrictEqual(saleIds(dataDir), [9]);
    assert.strictEqual(readHubState(dataDir).cursor, 150, 'لا تبنّي بلا تطبيق');
  } finally { cleanup(dir); }
});

test('sync-cursor: أرشيف قديم بلا مؤشر = لا اختراع، حالة الهب كما هي، تحذير صريح', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const file = makeArchive(dir, { syncCursor: null });
    const dataDir = makeLive(dir);
    const staged = restore.stageRestore({ archiveFile: file, dataDir });
    assert.strictEqual(staged.syncCursor, null);
    const applied = restore.applyPendingRestore({ dataDir });
    assert.strictEqual(applied.applied, true);
    assert.strictEqual(applied.sync_cursor, null);
    assert.strictEqual(applied.sync_cursor_adopted, false);
    assert.strictEqual(applied.sync_cursor_unknown, true);
    assert.strictEqual(readHubState(dataDir).cursor, 150, 'غير المعروف لا يُخترع');
  } finally { cleanup(dir); }
});

test('sync-cursor: مؤشر الترويسة وقائمة الهب معًا = الأدنى (الأعلى قد يخطّي)', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const file = makeArchive(dir); // ترويسة 100
    const dataDir = makeLive(dir);
    const staged = restore.stageRestore({ archiveFile: file, dataDir, syncCursor: 130 });
    assert.strictEqual(staged.syncCursor, 100, 'قائمة أحدث من اللقطة لا تتقدم بالمؤشر');
    const applied = restore.applyPendingRestore({ dataDir });
    assert.strictEqual(applied.sync_cursor_adopted, true);
    assert.strictEqual(readHubState(dataDir).cursor, 100);
    // شكل تالف من القائمة يُرفض قبل أي تجهيز.
    assert.throws(
      () => restore.stageRestore({ archiveFile: file, dataDir, syncCursor: -5 }),
      HubError
    );
    assert.strictEqual(
      fs.existsSync(path.join(dataDir, 'restore-pending.json')), false,
      'رفض الشكل لا يترك علامة'
    );
  } finally { cleanup(dir); }
});

test('sync-cursor: حالة هب تالفة + مؤشر معروف = رفض قبل استبدال الحيّة', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const file = makeArchive(dir);
    const dataDir = makeLive(dir);
    restore.stageRestore({ archiveFile: file, dataDir });
    fs.writeFileSync(path.join(dataDir, 'hub-state.json'), '{corrupt');
    const applied = restore.applyPendingRestore({ dataDir });
    assert.strictEqual(applied.applied, false);
    assert.match(applied.error, /حالة مزامنة الهب تالفة/);
    assert.deepStrictEqual(saleIds(dataDir), [9], 'القاعدة الحيّة لم تُستبدل');
  } finally { cleanup(dir); }
});

test('sync-cursor: HubClient.adoptSnapshotCursor exact-set وacked=min وشكل صارم', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const statePath = path.join(dir, 'hub-state.json');
    writeHubState(dir, { cursor: 150, ackedCursor: 150, queue: [{ seq: 3 }], nextSeq: 4 });
    const client = new HubClient({
      baseUrl: 'http://127.0.0.1:9', licenceKey: 'KEY-1', deviceFingerprint: 'fp-1',
      statePath, maxRetries: 0,
    });
    assert.deepStrictEqual(client.adoptSnapshotCursor(100), { cursor: 100, ackedCursor: 100 });
    assert.strictEqual(client.cursor, 100);
    assert.deepStrictEqual(client.adoptSnapshotCursor(200), { cursor: 200, ackedCursor: 100 });
    assert.throws(() => client.adoptSnapshotCursor(-1), HubError);
    assert.throws(() => client.adoptSnapshotCursor(1.5), HubError);
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.deepStrictEqual(state.queue, [{ seq: 3 }]);
    assert.strictEqual(state.nextSeq, 4);
  } finally { cleanup(dir); }
});

test('sync-cursor: استرجاع الهب يجهّز فقط ثم يتبنّى عند التطبيق؛ معرّف غريب يُرفض', async () => {
  const dir = tempDir('elos-synccur-');
  try {
    const file = makeArchive(dir); // مؤشر ترويسة 100
    const dataDir = makeLive(dir); // مؤشر حيّ 150
    const backups = new Map();
    let uploadCursorHeader = null;
    const fetchImpl = async (url, init = {}) => {
      const json = (status, obj) => ({
        status,
        headers: { get: () => null },
        text: async () => JSON.stringify(obj),
      });
      if (init.method === 'POST' && url.endsWith('/api/hub/backup')) {
        uploadCursorHeader = init.headers['x-sync-cursor'] || null;
        const chunks = [];
        for await (const chunk of init.body) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        const sha = crypto.createHash('sha256').update(body).digest('hex');
        backups.set(5, { id: 5, sha, body, sync_cursor: Number(uploadCursorHeader) });
        return json(201, { backup: { id: 5, sha256: sha } });
      }
      if (init.method === 'GET' && url.endsWith('/api/hub/backups')) {
        return json(200, {
          backups: [...backups.values()].map((b) => ({ id: b.id, sha256: b.sha, sync_cursor: b.sync_cursor })),
        });
      }
      const dl = url.match(/\/api\/hub\/backup\/(\d+)\/download$/);
      if (init.method === 'GET' && dl) {
        const b = backups.get(Number(dl[1]));
        if (!b) return json(404, { code: 'BACKUP_NOT_FOUND' });
        return {
          status: 200,
          headers: { get: (h) => (h === 'x-content-sha256' ? b.sha : null) },
          body: [b.body],
          text: async () => '',
        };
      }
      return json(404, { code: 'NOT_FOUND' });
    };
    const hub = createHub({
      backend: () => ({
        licence: {
          baseUrl: 'http://127.0.0.1:9',
          status: () => ({ licenceKey: 'KEY-1' }),
          identity: () => ({ fingerprint: 'fp-1' }),
        },
        app: { db: null },
      }),
      dataDir,
      appVersion: 'test',
      fetchImpl,
    });

    const up = await hub.uploadBackupFile(file, { label: 'daily' });
    assert.strictEqual(up.id, 5);
    assert.strictEqual(uploadCursorHeader, '100', 'مؤشر الأرشيف لا المؤشر الحيّ 150');

    await assert.rejects(() => hub.restoreBackupFromHub(999), /not found for this account/);
    assert.strictEqual(fs.existsSync(path.join(dataDir, 'restore-pending.json')), false);

    const staged = await hub.restoreBackupFromHub(5, { actor: { username: 'owner' } });
    assert.strictEqual(staged.syncCursor, 100);
    assert.strictEqual(readHubState(dataDir).cursor, 150, 'التنزيل/التجهيز لا يتبنّى');
    assert.deepStrictEqual(saleIds(dataDir), [9]);

    const applied = restore.applyPendingRestore({ dataDir });
    assert.strictEqual(applied.applied, true);
    assert.strictEqual(applied.sync_cursor_adopted, true);
    assert.strictEqual(readHubState(dataDir).cursor, 100);
    assert.deepStrictEqual(saleIds(dataDir), [1, 2]);
  } finally { cleanup(dir); }
});

test('sync-cursor: مسار restore-pending القديم يتبنّى بعد التطبيق فقط', () => {
  const dir = tempDir('elos-synccur-');
  try {
    const file = makeArchive(dir);
    const dataDir = makeLive(dir);
    const staged = restorePending.stageRestore({ file, dataDir });
    assert.strictEqual(staged.success, true);
    assert.strictEqual(staged.sync_cursor, 100);
    assert.strictEqual(readHubState(dataDir).cursor, 150, 'التجهيز لا يتبنّى');
    const applied = restorePending.applyPendingRestore({ dataDir });
    assert.strictEqual(applied.applied, true);
    assert.strictEqual(applied.sync_cursor_adopted, true);
    assert.strictEqual(readHubState(dataDir).cursor, 100);
    assert.deepStrictEqual(saleIds(dataDir), [1, 2]);
  } finally { cleanup(dir); }
});
