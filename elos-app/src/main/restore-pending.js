'use strict';

/**
 * استعادة نسخة احتياطية على مرحلتين — لا استبدال قاعدة وهي مفتوحة.
 *
 * 1) `stageRestore`: التحقق من الأرشيف كاملًا (بصمات كل بند) ثم
 *    نسخه إلى `<dataDir>/pending-restore/` مع علامة تحمل بصمته.
 * 2) `applyPendingRestore`: عند الإقلاع **قبل** فتح القاعدة —
 *    استخراج لهدف فارغ والتحقق صفًّا بصفّ، ثم نقل الحالي إلى
 *    `pre-restore-<وقت>/` (لا حذف) ونقل المستخرج مكانه. أي فشل
 *    قبل النقل يترك الحالي كما هو ويعلّم المعلّق فاشلًا.
 */

const fs = require('node:fs');
const path = require('node:path');

const archive = require('./backup-archive');
const { resolveSnapshotCursor, readHubStateFile, adoptSnapshotCursorFile } = require('./hub-client');

const PENDING_DIR = 'pending-restore';
const ARCHIVE_NAME = 'archive.temo';
const MARKER_NAME = 'pending.json';

function sha256File(file) {
  return archive.sha256File(file); // متدفقة بقطع — لا تحميل الأرشيف في الذاكرة
}

function stageRestore({ file, dataDir }) {
  if (!file || !fs.existsSync(file)) {
    return { success: false, error: 'ملف النسخة غير موجود' };
  }
  let header;
  try {
    ({ header } = archive.readArchive(file));
  } catch (err) {
    return { success: false, error: `نسخة غير صالحة: ${err.message}` };
  }
  if (!(header.entries || []).some((e) => e.name === 'db/elos.db')) {
    return { success: false, error: 'الأرشيف لا يحوي قاعدة بيانات' };
  }
  // مؤشر المزامنة في العلامة فقط؛ التبنّي بعد التطبيق المتحقق.
  let syncCursor;
  try {
    syncCursor = resolveSnapshotCursor(header.sync_cursor, null);
  } catch (err) {
    return { success: false, error: `نسخة غير صالحة: ${err.message}` };
  }
  const dir = path.join(dataDir, PENDING_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, ARCHIVE_NAME);
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.copyFileSync(file, tmp);
  fs.renameSync(tmp, dest);
  const marker = {
    stagedAt: new Date().toISOString(),
    sourceName: path.basename(file),
    sha256: sha256File(dest),
    createdAt: header.created_at || null,
    appVersion: header.app_version || null,
    sync_cursor: syncCursor,
  };
  fs.writeFileSync(path.join(dir, MARKER_NAME), JSON.stringify(marker, null, 2), { mode: 0o600 });
  return { success: true, staged: true, ...marker };
}

function applyPendingRestore({ dataDir, log } = {}) {
  const say = typeof log === 'function' ? log : () => {};
  const dir = path.join(dataDir, PENDING_DIR);
  const markerPath = path.join(dir, MARKER_NAME);
  const archivePath = path.join(dir, ARCHIVE_NAME);
  if (!fs.existsSync(markerPath) || !fs.existsSync(archivePath)) {
    return { applied: false, reason: 'none' };
  }
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch (_e) {
    return { applied: false, reason: 'bad-marker' };
  }
  if (marker.sha256 && sha256File(archivePath) !== marker.sha256) {
    say('[restore] بصمة الأرشيف المعلّق لا تطابق العلامة — لم يُطبَّق');
    return { applied: false, reason: 'hash-mismatch' };
  }

  const extractDir = path.join(dir, 'extracted');
  try {
    fs.rmSync(extractDir, { recursive: true, force: true });
    const verified = archive.restoreIntoEmptyDir(archivePath, extractDir);
    if (!verified.matched) {
      say('[restore] التحقق صفًّا بصفّ فشل — لم يُطبَّق');
      return { applied: false, reason: 'verify-failed' };
    }
  } catch (err) {
    say(`[restore] استخراج/تحقق فشل: ${err.message} — لم يُطبَّق`);
    return { applied: false, reason: 'extract-failed', error: err.message };
  }

  // مؤشر معروف + حالة هب تالفة = رفض قبل النقل (fail-closed).
  const syncCursor = marker.sync_cursor === undefined ? null : marker.sync_cursor;
  if (syncCursor !== null && (!Number.isInteger(syncCursor) || syncCursor < 0)) {
    say('[restore] sync_cursor في العلامة غير صالح — لم يُطبَّق');
    return { applied: false, reason: 'bad-sync-cursor' };
  }
  if (syncCursor !== null) {
    try {
      readHubStateFile(path.join(dataDir, 'hub-state.json'));
    } catch (err) {
      say(`[restore] حالة مزامنة الهب تالفة فتعذّر تبنّي المؤشر — لم يُطبَّق: ${err.message}`);
      return { applied: false, reason: 'hub-state-corrupt', error: err.message };
    }
  }

  // نقل الحالي جانبًا (لا حذف) ثم المستخرج مكانه.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(dataDir, `pre-restore-${stamp}`);
  const moves = [
    [path.join(dataDir, 'db', 'elos.db'), path.join(extractDir, 'db', 'elos.db')],
    [path.join(dataDir, 'db', 'elos.meta.db'), path.join(extractDir, 'db', 'elos.meta.db')],
    [path.join(dataDir, 'device.json'), path.join(extractDir, 'device.json')],
  ];
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    for (const [current] of moves) {
      if (!fs.existsSync(current)) continue;
      const aside = path.join(backupDir, path.relative(dataDir, current));
      fs.mkdirSync(path.dirname(aside), { recursive: true });
      fs.renameSync(current, aside);
      // ملفات WAL/SHM للقاعدة الحالية تذهب معها لا تبقى فوق الجديدة.
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(current + suffix)) {
          try { fs.renameSync(current + suffix, aside + suffix); } catch (_e) { /* مقفل */ }
        }
      }
    }
    for (const [current, extracted] of moves) {
      if (!fs.existsSync(extracted)) continue;
      fs.mkdirSync(path.dirname(current), { recursive: true });
      fs.renameSync(extracted, current);
    }
  } catch (err) {
    say(`[restore] نقل فشل: ${err.message} — الحالي محفوظ في ${backupDir}`);
    return { applied: false, reason: 'move-failed', error: err.message, backupDir };
  }

  fs.rmSync(dir, { recursive: true, force: true });
  say(`[restore] طُبّقت النسخة المعلّقة؛ السابق في ${backupDir}`);
  // التبنّي بعد نجاح النقل فقط؛ فشله يُعلَن ولا يُخفى.
  let syncCursorAdopted = false;
  let syncCursorError = null;
  if (syncCursor !== null) {
    try {
      adoptSnapshotCursorFile(path.join(dataDir, 'hub-state.json'), syncCursor);
      syncCursorAdopted = true;
    } catch (err) {
      syncCursorError = err && err.message ? err.message : String(err);
      say(`[restore] تعذّر تبنّي مؤشر المزامنة ${syncCursor}: ${syncCursorError}`);
    }
  }
  return {
    applied: true, backupDir, sourceName: marker.sourceName || null,
    sync_cursor: syncCursor,
    sync_cursor_adopted: syncCursorAdopted,
    ...(syncCursor === null ? { sync_cursor_unknown: true } : {}),
    ...(syncCursorError ? { sync_cursor_error: syncCursorError } : {}),
  };
}

module.exports = { stageRestore, applyPendingRestore, PENDING_DIR };
