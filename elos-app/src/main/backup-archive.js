'use strict';

/**
 * أرشيف النسخة الاحتياطية — ملف واحد يختاره التاجر.
 *
 * الشكل:
 *   [8 بايت سحر][4 بايت طول الترويسة BE][ترويسة JSON][الحمولة]
 *
 * الحمولة = محتويات البنود متتابعة بترتيب الترويسة. كل بند له `size`
 * و`sha256` في الترويسة، ومجموع الأحجام لا بد أن يساوي طول الملف ناقص
 * الرأس. لذلك أي قطع (truncation) أو زيادة يُرفض **قبل** كتابة أي ملف —
 * لا استرجاع نصفي.
 *
 * والترويسة تحمل بصمة لكل جدول أعمال: عدد صفوفه وبصمة محتواه. بها نُثبت
 * «الصفوف مطابقة صفًا بصف» بعد الاسترجاع، لا عدد الجداول فقط.
 *
 * التدفق (صيغة 2): لا يُحمَّل الأرشيف ولا القاعدة ولا أي جدول كاملًا في
 * الذاكرة — الكتابة والقراءة والاستخراج والتجزئة بقطع 1MiB، وبصمة
 * الجدول تُحسب صفًا صفًا. الصيغة 1 (بصمة الأسطر المرتبة) ما زالت
 * تُقرأ وتُسترجع كما هي؛ نسخ الصيغة 2 لا يفتحها إصدار أقدم (يرفضها
 * برسالة «صيغة غير مدعومة») فلا استرجاع صامت ببصمة خاطئة.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { backupTo } = require('../db/backup');
const { openDb, closeQuietly } = require('../db/connection');

const MAGIC = Buffer.from('TEMOBK01', 'ascii');
const FORMAT = 2; // ما نكتبه الآن
const SUPPORTED_FORMATS = new Set([1, 2]); // ما نقرأه (1 = نسخ قبل التدفق)
const HEADER_MAX = 1024 * 1024; // 1 ميغابايت — ترويسة أكبر من هذا تالفة
const CHUNK_BYTES = 1024 * 1024; // قطعة التدفق الوحيدة في الذاكرة
const ALLOWED_ENTRIES = new Set(['db/elos.db', 'device.json', 'db/elos.meta.db']);
const MAX_ARCHIVE_BYTES = 2200 * 1024 * 1024;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** يكتب القطعة كاملة — writeSync قد يكتب جزئيًا على بعض الأنظمة. */
function writeAll(fd, buf, length = buf.length) {
  let written = 0;
  while (written < length) {
    written += fs.writeSync(fd, buf, written, length - written);
  }
}

/**
 * يمرّ على مدى [start, start+size) من ملف مفتوح بقطع CHUNK_BYTES.
 * `onChunk(buf, length)` يستلم قطعة معاد استخدامها — لا يحتفظ بها.
 * يرمي لو قصر الملف عن المدى المعلن (قطع أثناء القراءة).
 */
function streamRange(fd, start, size, onChunk) {
  const buf = Buffer.alloc(CHUNK_BYTES);
  let done = 0;
  while (done < size) {
    const want = Math.min(CHUNK_BYTES, size - done);
    const got = fs.readSync(fd, buf, 0, want, start + done);
    if (got <= 0) throw new Error('الملف أقصر من الحجم المعلن — نسخة مقطوعة');
    onChunk(buf, got);
    done += got;
  }
  return done;
}

/** بصمة مدى من ملف بلا تحميله — أساس فحص البنود والملفات الكبيرة. */
function sha256Range(fd, start, size) {
  const hash = crypto.createHash('sha256');
  streamRange(fd, start, size, (buf, n) => hash.update(buf.subarray(0, n)));
  return hash.digest('hex');
}

/** بصمة ملف كامل بقطع — بديل sha256(fs.readFileSync(file)). */
function sha256File(file) {
  const fd = fs.openSync(file, 'r');
  try {
    return sha256Range(fd, 0, fs.fstatSync(fd).size);
  } finally {
    fs.closeSync(fd);
  }
}

/** الجداول التي تحمل بيانات التاجر: كل ما ليس داخليًا ولا جدول إدارة SQLite. */
function businessTables(db) {
  const rows = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all();
  return rows.map((r) => r.name);
}

function quotedTable(table) {
  return `"${String(table).replace(/"/g, '""')}"`;
}

/**
 * بصمة محتوى جدول (v2، متدفقة): مجموع بصمات الصفوف modulo 2^256 —
 * بصمة مجموعة متعددة (multiset) مستقلة عن ترتيب الصفوف وعن `rowid`،
 * وتُحسب صفًا صفًا بـiterate فلا يُحمَّل الجدول في الذاكرة مهما كبر.
 * الحماية الأساسية من العبث هي sha256 كل بند في الترويسة؛ هذه البصمة
 * لإثبات تطابق الصفوف بعد الاسترجاع.
 */
function tableDigest(db, table) {
  const stmt = db.prepare(`SELECT * FROM ${quotedTable(table)}`);
  const rows = typeof stmt.iterate === 'function' ? stmt.iterate() : stmt.all();
  const MOD = 1n << 256n;
  let sum = 0n;
  let count = 0;
  for (const row of rows) {
    const rowHash = crypto.createHash('sha256').update(JSON.stringify(row), 'utf8').digest('hex');
    sum = (sum + BigInt(`0x${rowHash}`)) % MOD;
    count += 1;
  }
  const digest = sha256(Buffer.from(`v2:${count}:${sum.toString(16).padStart(64, '0')}`, 'utf8'));
  return { rows: count, digest, digest_v: 2 };
}

/**
 * بصمة الصيغة 1 القديمة (أسطر JSON مرتبة) — للتحقق من نسخ كُتبت قبل
 * التدفق فقط. تُجزَّأ تدريجيًا بعد الترتيب بلا سلسلة عملاقة واحدة.
 */
function tableDigestLegacy(db, table) {
  const rows = db.prepare(`SELECT * FROM ${quotedTable(table)}`).all();
  const lines = rows.map((r) => JSON.stringify(r)).sort();
  const hash = crypto.createHash('sha256');
  lines.forEach((line, idx) => {
    if (idx > 0) hash.update('\n', 'utf8');
    hash.update(line, 'utf8');
  });
  return { rows: rows.length, digest: hash.digest('hex') };
}

/** هل يطابق الجدول بصمة ترويسة الأرشيف (v2 أو قديمة)؟ */
function digestMatches(db, name, want) {
  if (!want) return false;
  const got = want.digest_v === 2 ? tableDigest(db, name) : tableDigestLegacy(db, name);
  return want.rows === got.rows && want.digest === got.digest;
}

/**
 * مؤشر مزامنة الهب الحالي من `hub-state.json` — أو `null` إن غاب/تلف.
 * يُقرأ **قبل** لقطة القاعدة: أي مظروف طُبّق بعد القراءة ودخل اللقطة
 * سيُعاد سحبه بعد الاسترجاع (التطبيق idempotent)، ولا مظروف بعد
 * اللقطة يمكن تخطّيه. تلف حالة الهب لا يُفشل النسخة أبدًا.
 */
function snapshotCursorFromState(dataDir) {
  if (!dataDir) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'hub-state.json'), 'utf8'));
    return Number.isInteger(parsed.cursor) && parsed.cursor >= 0 ? parsed.cursor : null;
  } catch (_err) {
    return null;
  }
}

function manifestFor(db, extra = {}) {
  const tables = businessTables(db).map((name) => ({ name, ...tableDigest(db, name) }));
  return { format: FORMAT, created_at: new Date().toISOString(), tables, ...extra };
}

/**
 * ينشئ الأرشيف.
 *
 * `syncCursor`: مؤشر snapshot يُضمَّن في الترويسة. غير مُمرَّر = يُقرأ
 * من حالة الهب قبل اللقطة؛ `null` صريح = غير معروف؛ رقم = قيمة صريحة.
 *
 * @param {{db: any, destPath: string, dataDir?: string, appVersion?: string, overwrite?: boolean, syncCursor?: number|null}} args
 */
function writeArchive({ db, destPath, dataDir, appVersion, overwrite = false, syncCursor = undefined }) {
  if (!destPath) throw new Error('destPath مطلوب');
  if (fs.existsSync(destPath) && !overwrite) {
    throw new Error(`ملف النسخة موجود بالفعل: ${destPath}`);
  }
  if (syncCursor !== undefined && syncCursor !== null
    && (!Number.isInteger(syncCursor) || syncCursor < 0)) {
    throw new Error('sync_cursor غير صالح — عدد صحيح غير سالب أو null');
  }
  // قبل اللقطة حصرًا (انظر snapshotCursorFromState): الاتجاه الآمن.
  const snapshotCursor = syncCursor === undefined
    ? snapshotCursorFromState(dataDir) : syncCursor;

  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const stamp = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const snapshot = path.join(dir, `.snapshot-${stamp}.db`);
  const metaSnap = path.join(dir, `.meta-snapshot-${stamp}.db`);

  // البنود ملفات على القرص تُبصم وتُنسخ متدفقة — لا بايتات في الذاكرة.
  const entries = [];
  try {
    // لقطة متسقة والقاعدة شغالة — VACUUM INTO لا نسخ ملف. معاملات WAL
    // الملتزمة (حتى من اتصال آخر) داخل اللقطة، والكتابة الجارية أثناء
    // النسخ لا تمزقها: اللقطة نقطة زمنية واحدة.
    const info = backupTo(db, snapshot);
    entries.push({ name: 'db/elos.db', file: snapshot });

    // الجهاز: رقم التنصيب يعيش خارج القاعدة، وبدونه تفقد الرخصة ارتباطها.
    if (dataDir) {
      const deviceFile = path.join(dataDir, 'device.json');
      if (fs.existsSync(deviceFile)) {
        entries.push({ name: 'device.json', file: deviceFile });
      }
      const metaFile = path.join(dataDir, 'db', 'elos.meta.db');
      if (fs.existsSync(metaFile)) {
        // لقطة متسقة بـVACUUM INTO لا قراءة ملف حيّ: معاملات meta
        // الملتزمة قد تكون في elos.meta.db-wal وحده، وقراءة الملف
        // الخام تنتج نسخة ممزقة/متأخرة.
        let metaDb = null;
        try {
          metaDb = openDb(metaFile, { readonly: true, fileMustExist: true });
          metaDb.exec(`VACUUM INTO '${metaSnap.replace(/'/g, "''")}'`);
        } finally {
          if (metaDb) closeQuietly(metaDb);
        }
        entries.push({ name: 'db/elos.meta.db', file: metaSnap });
      }
    }

    // Audit-D78: البصمة من اللقطة نفسها لا من قاعدة حية تتغير بعدها.
    let manifestDb = null;
    try { manifestDb = openDb(snapshot, { readonly: true, fileMustExist: true }); } catch (_e) { manifestDb = null; }
    const manifest = manifestFor(manifestDb || db, {
      app_version: appVersion || null,
      sync_cursor: snapshotCursor,
      db: { schema_version: info.version || null, tables: info.tables, integrity: info.integrity },
    });

    for (const e of entries) {
      e.size = fs.statSync(e.file).size;
      e.sha256 = sha256File(e.file);
    }
    const header = {
      ...manifest,
      entries: entries.map((e) => ({ name: e.name, size: e.size, sha256: e.sha256 })),
    };
    if (manifestDb) closeQuietly(manifestDb);
    const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(headerBuf.length, 0);

    // Audit-D78: كتابة ذرية tmp+fsync+rename؛ لا تدمير نسخة صالحة عند crash.
    // الحمولة تُنسخ متدفقة وبصمة الأرشيف كله تُحسب أثناء الكتابة —
    // لا قراءة ثانية للملف ولا احتفاظ ببايتاته.
    const tmpPath = `${destPath}.tmp-${stamp}`;
    const archiveHash = crypto.createHash('sha256');
    let writtenBytes = 0;
    try {
      const fd = fs.openSync(tmpPath, 'wx', 0o600);
      try {
        const emit = (buf, length = buf.length) => {
          writeAll(fd, buf, length);
          archiveHash.update(buf.subarray(0, length));
          writtenBytes += length;
        };
        emit(MAGIC);
        emit(lenBuf);
        emit(headerBuf);
        for (const e of entries) {
          // بصمة البند تُعاد أثناء النسخ: ملف تغيّر بين البصم والنسخ
          // (device.json حيّ مثلًا) يُلغي النسخة بدل أرشيف لا يُقرأ.
          const entryHash = crypto.createHash('sha256');
          const srcFd = fs.openSync(e.file, 'r');
          try {
            streamRange(srcFd, 0, e.size, (buf, n) => {
              entryHash.update(buf.subarray(0, n));
              emit(buf, n);
            });
          } finally {
            fs.closeSync(srcFd);
          }
          if (entryHash.digest('hex') !== e.sha256) {
            throw new Error(`بند "${e.name}" تغيّر أثناء النسخ — أُلغيت النسخة`);
          }
        }
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (fs.statSync(tmpPath).size !== writtenBytes) {
        throw new Error('حجم الأرشيف المكتوب لا يطابق المُعلن — أُلغيت النسخة');
      }
      if (overwrite) {
        fs.renameSync(tmpPath, destPath);
      } else {
        // بلا كتابة فوق موجود — حتى لو ظهر الملف بعد فحص الوجود أعلاه
        // (نسختان متزامنتان لنفس الاسم): `link` يفشل بـEEXIST بدل أن
        // يستبدل صامتًا كما يفعل `rename`. نفس المجلد، فلا EXDEV.
        try {
          fs.linkSync(tmpPath, destPath);
          fs.unlinkSync(tmpPath);
        } catch (linkErr) {
          if (linkErr && linkErr.code === 'EEXIST') {
            throw new Error(`ملف النسخة موجود بالفعل: ${destPath}`);
          }
          // نظام ملفات بلا روابط صلبة: فحص أخير ثم rename.
          if (fs.existsSync(destPath)) throw new Error(`ملف النسخة موجود بالفعل: ${destPath}`);
          fs.renameSync(tmpPath, destPath);
        }
      }
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_e) {}
      throw err;
    }

    const bytes = fs.statSync(destPath).size;
    return {
      path: destPath,
      bytes,
      sha256: archiveHash.digest('hex'),
      manifest: header,
    };
  } finally {
    for (const tmp of [snapshot, metaSnap]) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* تجاهل */ }
    }
  }
}

/** يقرأ مدى صغيرًا معروف الحجم (الرأس/الترويسة فقط — لا الحمولة). */
function readExact(fd, start, size) {
  const buf = Buffer.alloc(size);
  let done = 0;
  while (done < size) {
    const got = fs.readSync(fd, buf, done, size - done, start + done);
    if (got <= 0) throw new Error('الملف أقصر من رأس الأرشيف — نسخة مقطوعة');
    done += got;
  }
  return buf;
}

/**
 * ترويسة الأرشيف فقط — بلا فحص حمولة. لقراءة بيانات وصفية رخيصة
 * (sync_cursor عند الرفع للهب)؛ التحقق الكامل يبقى readArchive.
 * يرمي إن لم يكن الملف أرشيف Temo أو كانت الترويسة تالفة الشكل.
 */
function readHeader(file) {
  if (!fs.existsSync(file)) throw new Error(`ملف النسخة غير موجود: ${file}`);
  const size = fs.statSync(file).size;
  if (size < MAGIC.length + 4) throw new Error('الملف أقصر من رأس الأرشيف — نسخة مقطوعة');
  const fd = fs.openSync(file, 'r');
  try {
    const head = readExact(fd, 0, MAGIC.length + 4);
    if (!head.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error('الملف ليس نسخة Temo — السحر لا يطابق');
    }
    const headerLen = head.readUInt32BE(MAGIC.length);
    if (headerLen <= 0 || headerLen > HEADER_MAX || MAGIC.length + 4 + headerLen > size) {
      throw new Error(`طول الترويسة غير معقول (${headerLen}) — نسخة تالفة`);
    }
    let header;
    try {
      header = JSON.parse(readExact(fd, MAGIC.length + 4, headerLen).toString('utf8'));
    } catch (_err) {
      throw new Error('ترويسة الأرشيف غير قابلة للقراءة — نسخة تالفة');
    }
    if (!header || !SUPPORTED_FORMATS.has(header.format)) {
      throw new Error(`صيغة أرشيف غير مدعومة: ${header && header.format}`);
    }
    if (header.sync_cursor !== undefined && header.sync_cursor !== null
      && (!Number.isInteger(header.sync_cursor) || header.sync_cursor < 0)) {
      throw new Error('sync_cursor في الترويسة غير صالح — نسخة تالفة');
    }
    return header;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * يتحقق من الأرشيف كاملًا ويُعيد ترويسته ومواضع البنود — متدفقًا:
 * الرأس والترويسة فقط في الذاكرة (≤1MiB)، وبصمة كل بند تُحسب بقطع.
 * يرمي خطأً واضحًا عند أي شك — ولا يكتب شيئًا.
 */
function readArchive(file) {
  if (!fs.existsSync(file)) throw new Error(`ملف النسخة غير موجود: ${file}`);
  const size = fs.statSync(file).size;
  if (size > MAX_ARCHIVE_BYTES) throw new Error('ملف النسخة أكبر من الحد المسموح');
  if (size < MAGIC.length + 4) throw new Error('الملف أقصر من رأس الأرشيف — نسخة مقطوعة');

  const fd = fs.openSync(file, 'r');
  try {
    const head = readExact(fd, 0, MAGIC.length + 4);
    if (!head.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error('الملف ليس نسخة Temo — السحر لا يطابق');
    }

    const headerLen = head.readUInt32BE(MAGIC.length);
    if (headerLen <= 0 || headerLen > HEADER_MAX) {
      throw new Error(`طول الترويسة غير معقول (${headerLen}) — نسخة تالفة`);
    }
    const payloadStart = MAGIC.length + 4 + headerLen;
    if (payloadStart > size) throw new Error('الترويسة تتجاوز حجم الملف — نسخة مقطوعة');

    let header;
    try {
      header = JSON.parse(readExact(fd, MAGIC.length + 4, headerLen).toString('utf8'));
    } catch (_err) {
      throw new Error('ترويسة الأرشيف غير قابلة للقراءة — نسخة تالفة');
    }

    if (!header || !SUPPORTED_FORMATS.has(header.format)) {
      throw new Error(`صيغة أرشيف غير مدعومة: ${header && header.format}`);
    }
    if (header.sync_cursor !== undefined && header.sync_cursor !== null
      && (!Number.isInteger(header.sync_cursor) || header.sync_cursor < 0)) {
      throw new Error('sync_cursor في الترويسة غير صالح — نسخة تالفة');
    }
    if (!Array.isArray(header.entries) || header.entries.length === 0 || header.entries.length > 16) {
      throw new Error('الأرشيف بلا بنود أو بنود زائدة — نسخة تالفة');
    }
    const seenNames = new Set();
    for (const e of header.entries) {
      if (!e || !ALLOWED_ENTRIES.has(e.name) || seenNames.has(e.name)
          || !Number.isInteger(e.size) || e.size < 0
          || typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(e.sha256)) {
        throw new Error('بند أرشيف غير مسموح أو مكرر أو حجمه غير صالح — نسخة تالفة');
      }
      seenNames.add(e.name);
    }

    const expected = header.entries.reduce((sum, e) => sum + Number(e.size || 0), 0);
    const actual = size - payloadStart;
    if (expected !== actual) {
      throw new Error(
        `حجم الحمولة لا يطابق الترويسة (متوقع ${expected}، موجود ${actual}) — نسخة مقطوعة أو زائدة`
      );
    }

    // فحص بصمة كل بند متدفقًا قبل أي كتابة.
    const offsets = [];
    let cursor = payloadStart;
    for (const e of header.entries) {
      if (sha256Range(fd, cursor, Number(e.size)) !== e.sha256) {
        throw new Error(`بند "${e.name}" بصمته لا تطابق — نسخة تالفة`);
      }
      offsets.push({ name: e.name, start: cursor, size: Number(e.size), sha256: e.sha256 });
      cursor += Number(e.size);
    }

    return { header, offsets, bytes: size };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * يستخرج الأرشيف إلى مجلد هدف **فارغ** أو غير موجود.
 * التحقق يسبق الكتابة بالكامل: إن فشل أي فحص لم يُكتب ملف واحد.
 */
function extractArchive(file, targetDir) {
  const { header, offsets } = readArchive(file);

  if (fs.existsSync(targetDir)) {
    const existing = fs.readdirSync(targetDir).filter((n) => n !== '.');
    if (existing.length > 0) {
      throw new Error(`مجلد الاسترجاع ليس فارغًا: ${targetDir}`);
    }
  } else {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const written = [];
  const root = path.resolve(targetDir);
  const srcFd = fs.openSync(file, 'r');
  try {
    for (const o of offsets) {
      const dest = path.resolve(root, o.name);
      if (dest !== root && !dest.startsWith(root + path.sep)) throw new Error('مسار بند خارج مجلد الاسترجاع');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      // نسخ متدفق بقطع + fsync: قاعدة بعشرات الميغابايت لا تدخل الذاكرة،
      // وانقطاع كهرباء بعد الاستخراج لا يترك ملفًا نصف مكتوب صامتًا.
      // والبصمة تُعاد أثناء النسخ: أرشيف تغيّر بعد فحص readArchive يُرفض.
      const entryHash = crypto.createHash('sha256');
      const destFd = fs.openSync(dest, 'wx', 0o600);
      written.push(dest);
      try {
        streamRange(srcFd, o.start, o.size, (buf, n) => {
          entryHash.update(buf.subarray(0, n));
          writeAll(destFd, buf, n);
        });
        fs.fsyncSync(destFd);
      } finally {
        fs.closeSync(destFd);
      }
      if (entryHash.digest('hex') !== o.sha256) {
        throw new Error(`بند "${o.name}" بصمته لا تطابق أثناء الاستخراج — نسخة تالفة`);
      }
    }
  } catch (err) {
    // لا استخراج نصفي يبقى خلفنا عند أي فشل.
    for (const dest of written) {
      try { fs.unlinkSync(dest); } catch (_e) { /* تجاهل */ }
    }
    throw err;
  } finally {
    fs.closeSync(srcFd);
  }
  return { header, files: written };
}

/**
 * استرجاع إلى مجلد بيانات فارغ، ثم إثبات أن جداول الأعمال مطابقة صفًا بصف.
 *
 * @returns {{matched: boolean, tables: Array<{name:string,expected:number,actual:number,ok:boolean}>, dbPath: string}}
 */
function restoreIntoEmptyDir(file, targetDir) {
  const { header } = extractArchive(file, targetDir);

  const dbPath = path.join(targetDir, 'db', 'elos.db');
  if (!fs.existsSync(dbPath)) throw new Error('الأرشيف لا يحوي قاعدة بيانات');

  const db = openDb(dbPath, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`فحص السلامة بعد الاسترجاع فشل: ${integrity}`);
    // العلاقات جزء من «مطابق»: بند يتيم أو رصيد منقطع عن صاحبه يعني
    // نسخة لا تصلح للتشغيل ولو تطابقت بصمات الجداول حرفيًا.
    const fkViolations = db.prepare('PRAGMA foreign_key_check').all().length;

    const expected = new Map((header.tables || []).map((t) => [t.name, t]));
    const names = businessTables(db);
    const tables = [];
    let matched = names.length === expected.size && fkViolations === 0;

    for (const name of names) {
      const want = expected.get(name);
      const ok = digestMatches(db, name, want);
      if (!ok) matched = false;
      const actual = want && ok
        ? want.rows
        : db.prepare(`SELECT count(*) AS c FROM ${quotedTable(name)}`).get().c;
      tables.push({ name, expected: want ? want.rows : 0, actual, ok });
    }
    for (const [name] of expected) {
      if (!names.includes(name)) {
        matched = false;
        tables.push({ name, expected: expected.get(name).rows, actual: 0, ok: false });
      }
    }

    return { matched, tables, dbPath, integrity, fk_violations: fkViolations, tables_count: names.length };
  } finally {
    closeQuietly(db);
  }
}

/** اسم ملف النسخة اليومية: يوم واحد = نسخة واحدة، والاسم لا يُعاد استخدامه. */
function dailyName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `backup-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}` +
    `-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.temo`
  );
}

/**
 * يقلّم المجموعة المتدحرجة: يُبقي الأحدث `keep`، ولا يحذف أحدث ملف أبدًا،
 * ولا يمسّ ملفًا أحدث من `minAgeMs`.
 */
function pruneRolling(dir, keep = 7, now = Date.now(), minAgeMs = 60 * 1000) {
  keep = Number(keep);
  if (!Number.isInteger(keep) || keep < 1) keep = 1;
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.temo'));
  } catch (_err) {
    return { removed: [], kept: 0 };
  }
  const files = names
    .map((n) => {
      const full = path.join(dir, n);
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile()) return null;
        return { name: n, full, mtime: st.mtimeMs };
      } catch (_e) { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);

  const removed = [];
  const failed = [];
  for (let i = keep; i < files.length; i += 1) {
    const f = files[i];
    if (i === 0) continue; // أحدث ملف لا يُحذف أبدًا
    if (now - f.mtime < minAgeMs) continue;
    try {
      // `rmSync` يعيد المحاولة عند EPERM/EBUSY — على Windows يبقى مقبض
      // الملف مشغولًا لحظات بعد الكتابة، و`unlinkSync` يفشل صامتًا فتتراكم
      // النسخ حتى يمتلئ القرص. الفشل هنا يُسجَّل ولا يُطمس.
      fs.rmSync(f.full, { force: true, maxRetries: 5, retryDelay: 50 });
      removed.push(f.name);
    } catch (err) {
      failed.push({ name: f.name, error: err.message });
    }
  }
  return { removed, kept: Math.min(files.length, keep), failed };
}

/** سجل النسخ: ملف JSON بجوار الملفات — لا جدول جديد في القاعدة. */
function indexPath(dir) {
  return path.join(dir, 'index.json');
}

function readIndex(dir) {
  const file = indexPath(dir);
  if (!fs.existsSync(file)) return [];
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(doc) ? doc : [];
  } catch (_err) {
    return [];
  }
}

function appendIndex(dir, entry) {
  const list = readIndex(dir);
  list.push(entry);
  const keep = list.slice(-200);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${indexPath(dir)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(keep, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, indexPath(dir));
  return keep;
}

module.exports = {
  MAGIC,
  FORMAT,
  writeArchive,
  readHeader,
  snapshotCursorFromState,
  readArchive,
  extractArchive,
  restoreIntoEmptyDir,
  businessTables,
  tableDigest,
  tableDigestLegacy,
  digestMatches,
  dailyName,
  pruneRolling,
  sha256,
  sha256File,
  indexPath,
  readIndex,
  appendIndex,
};
