'use strict';

/**
 * استرجاع النسخة المحلية (.temo) — مرحلتان، لا استبدال فوق قاعدة مفتوحة.
 *
 * العيب الذي يصلحه هذا الملف: زر «استعادة» في شاشة الإعدادات كان ينادي
 * `authBridge.showRestoreBackupDialog` وهو بديل (stub) يرجع
 * `{canceled:true}` دائمًا، ولا معالج IPC في main أصلًا — فالاسترجاع من
 * الواجهة مستحيل، وزر إنشاء النسخة كذلك (dialog الحفظ بديل ملغي).
 *
 * التصميم:
 *   1) `stageRestore` — أثناء التشغيل: يتحقق من الأرشيف كاملًا
 *      (سحر/ترويسة/بصمة كل بند/سلامة SQLite/بصمة كل جدول صفًا بصف)
 *      ويستخرجه إلى مجلد تجهيز داخل مجلد البيانات، ثم يكتب علامة
 *      `restore-pending.json`. لا يمسّ القاعدة الحيّة بحرف.
 *   2) إعادة تشغيل (main يعيد الإقلاع بعد نجاح التجهيز).
 *   3) `applyPendingRestore` — عند الإقلاع **قبل** فتح القاعدة:
 *      يعيد التحقق من المجهَّز (عبث بين التجهيز والإقلاع يُرفض)،
 *      ينسخ الحالي نسخة وقائية إلى `backups/pre-restore-<وقت>/`،
 *      يستبدل، يتحقق من السلامة، وعند أي فشل يرجع بالوقائية.
 *      الفشل لا يترك حلقة إقلاع: العلامة تُحذف والخطأ يُعاد للمستدعي
 *      ليُسجَّل، والقاعدة السابقة تبقى هي العاملة.
 *
 * بنود غائبة من الأرشيف (device.json / meta) لا تُحذف من الحالي:
 * هوية الجهاز والترخيص يبقيان كما هما إن لم تحملهما النسخة.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const archive = require('./backup-archive');
const { openDb, closeQuietly } = require('../db/connection');
const { readVersion } = require('../db/schema-build');
const { LATEST_VERSION } = require('../db/migrations');
const { resolveSnapshotCursor, readHubStateFile, adoptSnapshotCursorFile } = require('./hub-client');

const MARKER = 'restore-pending.json';
const STAGING_RE = /^\.restore-staging-[A-Za-z0-9-]+$/;
const LIVE_FILES = ['db/elos.db', 'db/elos.meta.db', 'device.json'];
// النسخة الوقائية تشمل ملفات WAL/SHM: معاملات ملتزمة قد تعيش في
// elos.db-wal وحده بعد انقطاع كهرباء، ونسخ القاعدة بدونه ثم حذف
// الـWAL عند الاستبدال كان يفقد أحدث المبيعات بصمت عند الرجوع.
// الاستبدال نفسه يثبّت LIVE_FILES فقط من المجهَّز (لقطة مفحوصة)؛
// الـsidecars للرجوع الوقائي حصرًا.
const PROTECTIVE_FILES = [
  'db/elos.db', 'db/elos.db-wal', 'db/elos.db-shm', 'db/elos.db-journal',
  'db/elos.meta.db', 'db/elos.meta.db-wal', 'db/elos.meta.db-shm', 'db/elos.meta.db-journal',
  'device.json',
  'hub-state.json',
];

function markerPath(dataDir) {
  return path.join(dataDir, MARKER);
}

function stampOf(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** تحقق كامل من قاعدة مجهَّزة مقابل ترويسة الأرشيف: سلامة + بصمة كل جدول. */
function verifyStagedDb(dbPath, header) {
  if (!fs.existsSync(dbPath)) throw new Error('الأرشيف لا يحوي قاعدة بيانات');
  const db = openDb(dbPath, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`فحص السلامة فشل: ${integrity}`);
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw new Error(`فحص المفاتيح الخارجية فشل: ${fk.length} مخالفة`);
    const version = readVersion(db);
    if (version > LATEST_VERSION) {
      throw new Error(`النسخة من إصدار مخطط أحدث (${version}) — حدّث البرنامج أولًا`);
    }
    const expected = new Map((header.tables || []).map((t) => [t.name, t]));
    const names = archive.businessTables(db);
    if (names.length !== expected.size) {
      throw new Error(`عدد الجداول لا يطابق الترويسة (${names.length} مقابل ${expected.size})`);
    }
    for (const name of names) {
      if (!archive.digestMatches(db, name, expected.get(name))) {
        throw new Error(`جدول "${name}" لا يطابق بصمة الترويسة — نسخة تالفة`);
      }
    }
    return { integrity, version, tables: names.length };
  } finally {
    closeQuietly(db);
  }
}

function removeTree(target) {
  try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (_e) { /* يبقى للكنس اليدوي */ }
}

/**
 * تجهيز الاسترجاع: تحقق + استخراج + علامة. لا يمسّ الحيّ.
 * مؤشر المزامنة (من ترويسة الأرشيف و/أو قائمة نسخ الهب — الأدنى عند
 * معرفة الاثنين) يُحفظ في العلامة فقط؛ التبنّي بعد التطبيق المتحقق
 * عند الإقلاع حصرًا، لا عند التجهيز/التنزيل.
 * @returns {{staging:string, tables:number, version:number, archiveSha256:string, syncCursor:number|null}}
 */
function stageRestore({ archiveFile, dataDir, actor = null, syncCursor = null }) {
  if (!archiveFile || typeof archiveFile !== 'string') throw new Error('ملف النسخة مطلوب');
  if (!dataDir) throw new Error('مجلد البيانات مطلوب');
  // التحقق الكامل قبل أي كتابة (readArchive يفحص بصمة كل بند).
  const { header } = archive.readArchive(archiveFile);
  // شكل تالف = رفض التجهيز قبل أي كتابة؛ غائب = غير معروف (null).
  const resolvedSyncCursor = resolveSnapshotCursor(header.sync_cursor, syncCursor);
  if (!header.entries.some((e) => e.name === 'db/elos.db')) {
    throw new Error('الأرشيف لا يحوي قاعدة بيانات');
  }
  const archiveSha256 = archive.sha256File(archiveFile); // متدفقة — لا تحميل الأرشيف

  fs.mkdirSync(dataDir, { recursive: true });
  // تجهيز سابق لم يُطبَّق: يُستبدل، لا يتراكم.
  cancelPendingRestore({ dataDir });

  const stagingName = `.restore-staging-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const staging = path.join(dataDir, stagingName);
  try {
    archive.extractArchive(archiveFile, staging);
    const verified = verifyStagedDb(path.join(staging, 'db', 'elos.db'), header);
    // الترويسة تُحفظ مع المجهَّز لإعادة التحقق عند الإقلاع.
    fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(header), { mode: 0o600 });
    const marker = {
      staging: stagingName,
      archive_file: path.basename(archiveFile),
      archive_sha256: archiveSha256,
      created_at: new Date().toISOString(),
      actor: actor && actor.username ? String(actor.username) : null,
      tables: verified.tables,
      sync_cursor: resolvedSyncCursor,
    };
    const tmp = `${markerPath(dataDir)}.tmp-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify(marker, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, markerPath(dataDir));
    return { staging, ...verified, archiveSha256, syncCursor: resolvedSyncCursor };
  } catch (err) {
    removeTree(staging);
    try { if (fs.existsSync(markerPath(dataDir))) fs.unlinkSync(markerPath(dataDir)); } catch (_e) { /* تجاهل */ }
    throw err;
  }
}

/** إلغاء تجهيز معلّق (قبل التطبيق فقط): يحذف العلامة والمجهَّز. */
function cancelPendingRestore({ dataDir }) {
  let removed = false;
  try {
    const marker = JSON.parse(fs.readFileSync(markerPath(dataDir), 'utf8'));
    if (marker && STAGING_RE.test(String(marker.staging || ''))) {
      removeTree(path.join(dataDir, marker.staging));
      removed = true;
    }
  } catch (_e) { /* لا علامة أو تالفة */ }
  try { if (fs.existsSync(markerPath(dataDir))) { fs.unlinkSync(markerPath(dataDir)); removed = true; } } catch (_e) { /* تجاهل */ }
  return { removed };
}

function copyLiveTo(dataDir, destRoot) {
  const copied = [];
  for (const rel of PROTECTIVE_FILES) {
    const src = path.join(dataDir, rel);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(destRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    copied.push(rel);
  }
  return copied;
}

function removeLiveSidecars(dataDir) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const f = path.join(dataDir, 'db', `elos.db${suffix}`);
    try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_e) { /* تجاهل */ }
    const m = path.join(dataDir, 'db', `elos.meta.db${suffix}`);
    try { if (fs.existsSync(m)) fs.unlinkSync(m); } catch (_e) { /* تجاهل */ }
  }
}

/**
 * تطبيق التجهيز المعلّق عند الإقلاع — قبل فتح أي قاعدة.
 * @returns {{applied:boolean, reason?:string, error?:string, protective?:string, tables?:number, sync_cursor?:number|null, sync_cursor_adopted?:boolean, sync_cursor_unknown?:boolean, sync_cursor_error?:string}}
 */
function applyPendingRestore({ dataDir }) {
  const markerFile = markerPath(dataDir);
  if (!fs.existsSync(markerFile)) return { applied: false, reason: 'none' };

  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
  } catch (_err) {
    try { fs.unlinkSync(markerFile); } catch (_e) { /* تجاهل */ }
    return { applied: false, reason: 'bad-marker', error: 'علامة الاسترجاع تالفة — أُلغيت وبقيت القاعدة الحالية' };
  }
  if (!marker || !STAGING_RE.test(String(marker.staging || ''))) {
    try { fs.unlinkSync(markerFile); } catch (_e) { /* تجاهل */ }
    return { applied: false, reason: 'bad-marker', error: 'علامة الاسترجاع غير صالحة — أُلغيت وبقيت القاعدة الحالية' };
  }

  const staging = path.join(dataDir, marker.staging);
  const fail = (error) => {
    // لا حلقة إقلاع: العلامة والمجهَّز يذهبان، والحالي يبقى عاملًا.
    removeTree(staging);
    try { if (fs.existsSync(markerFile)) fs.unlinkSync(markerFile); } catch (_e) { /* تجاهل */ }
    return { applied: false, reason: 'failed', error };
  };

  // إعادة التحقق عند الإقلاع: عبث بالمجهَّز بعد التجهيز يُرفض قبل المساس بالحيّ.
  let header;
  try {
    header = JSON.parse(fs.readFileSync(path.join(staging, 'manifest.json'), 'utf8'));
    verifyStagedDb(path.join(staging, 'db', 'elos.db'), header);
  } catch (err) {
    return fail(`النسخة المجهَّزة لم تجتز إعادة التحقق: ${err.message} — بقيت القاعدة الحالية`);
  }

  // مؤشر المزامنة: علامات قديمة بلا الحقل = غير معروف. شكل تالف أو
  // حالة هب تالفة مع مؤشر معروف = رفض قبل مساس الحيّ (fail-closed):
  // استبدال القاعدة ثم اكتشاف تعذّر التبنّي يترك مؤشرًا متقدمًا يخطّي
  // مظاريف بصمت.
  const syncCursor = marker.sync_cursor === undefined ? null : marker.sync_cursor;
  if (syncCursor !== null && (!Number.isInteger(syncCursor) || syncCursor < 0)) {
    return fail('sync_cursor في علامة الاسترجاع غير صالح — أُلغي وبقيت القاعدة الحالية');
  }
  if (syncCursor !== null) {
    try {
      readHubStateFile(path.join(dataDir, 'hub-state.json'));
    } catch (err) {
      return fail(`حالة مزامنة الهب تالفة فتعذّر تبنّي مؤشر النسخة، فأُلغي الاسترجاع: ${err.message} — بقيت القاعدة الحالية`);
    }
  }

  // نسخة وقائية من الحالي قبل الاستبدال — بلا شبكة أمان لا استبدال.
  const protective = path.join(dataDir, 'backups', `pre-restore-${stampOf()}`);
  try {
    fs.mkdirSync(protective, { recursive: true });
    copyLiveTo(dataDir, protective);
  } catch (err) {
    return fail(`تعذّرت النسخة الوقائية قبل الاسترجاع، فأُلغي: ${err.message}`);
  }

  try {
    removeLiveSidecars(dataDir);
    for (const rel of LIVE_FILES) {
      const src = path.join(staging, rel);
      if (!fs.existsSync(src)) continue; // غائب من النسخة: الحالي يبقى
      const dest = path.join(dataDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.restore-tmp-${crypto.randomBytes(4).toString('hex')}`;
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dest);
    }
    removeLiveSidecars(dataDir);
    const verified = verifyStagedDb(path.join(dataDir, 'db', 'elos.db'), header);
    // التبنّي بعد الاستبدال والتحقق من الحيّة فقط. فشل كتابته لا
    // يرجع بقاعدة متحقق منها ولا يترك علامة تعيد الاسترجاع فوق
    // مبيعات لاحقة: يُعلَن في النتيجة والسجل، وإعادة المحاولة يدوية
    // عبر hub.adoptSnapshotCursor.
    let syncCursorAdopted = false;
    let syncCursorError = null;
    if (syncCursor !== null) {
      try {
        adoptSnapshotCursorFile(path.join(dataDir, 'hub-state.json'), syncCursor);
        syncCursorAdopted = true;
      } catch (err) {
        syncCursorError = err && err.message ? err.message : String(err);
      }
    }
    removeTree(staging);
    try { if (fs.existsSync(markerFile)) fs.unlinkSync(markerFile); } catch (_e) { /* تجاهل */ }
    return {
      applied: true, protective, tables: verified.tables, version: verified.version,
      sync_cursor: syncCursor,
      sync_cursor_adopted: syncCursorAdopted,
      ...(syncCursor === null ? { sync_cursor_unknown: true } : {}),
      ...(syncCursorError ? { sync_cursor_error: syncCursorError } : {}),
    };
  } catch (err) {
    // رجوع كامل بالوقائية — لا قاعدة نصف مسترجعة.
    try {
      removeLiveSidecars(dataDir);
      // الرجوع يعيد الـsidecars الوقائية كما كانت — حذفها هنا كان
      // يفقد معاملات WAL الملتزمة التي حفظتها النسخة الوقائية.
      for (const rel of PROTECTIVE_FILES) {
        const saved = path.join(protective, rel);
        const dest = path.join(dataDir, rel);
        if (fs.existsSync(saved)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(saved, dest);
        }
      }
    } catch (_e) { /* الوقائية باقية على القرص للاسترجاع اليدوي */ }
    const out = fail(`فشل الاسترجاع وأُعيدت القاعدة السابقة: ${err.message}`);
    out.protective = protective;
    out.rolledBack = true;
    return out;
  }
}

module.exports = {
  MARKER,
  markerPath,
  stageRestore,
  applyPendingRestore,
  cancelPendingRestore,
  verifyStagedDb,
};
