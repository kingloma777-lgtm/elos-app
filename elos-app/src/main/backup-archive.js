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
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { backupTo } = require('../db/backup');
const { openDb, closeQuietly } = require('../db/connection');

const MAGIC = Buffer.from('TEMOBK01', 'ascii');
const FORMAT = 1;
const HEADER_MAX = 1024 * 1024; // 1 ميغابايت — ترويسة أكبر من هذا تالفة
const ROUND = 8;
const ALLOWED_ENTRIES = new Set(['db/elos.db', 'device.json', 'db/elos.meta.db']);
const MAX_ARCHIVE_BYTES = 2200 * 1024 * 1024;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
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

/**
 * بصمة محتوى جدول: كل صف يُسلسَل ثم تُرتَّب الصفوف نصيًا قبل التجزئة.
 * الترتيب النصي يجعل البصمة مستقلة عن ترتيب الإدراج، ومستقلة عن وجود
 * `rowid` (بعض الجداول `WITHOUT ROWID`).
 */
function tableDigest(db, table) {
  const rows = db.prepare(`SELECT * FROM "${String(table).replace(/"/g, '""')}"`).all();
  const lines = rows.map((r) => JSON.stringify(r)).sort();
  return { rows: rows.length, digest: sha256(Buffer.from(lines.join('\n'), 'utf8')) };
}

function manifestFor(db, extra = {}) {
  const tables = businessTables(db).map((name) => ({ name, ...tableDigest(db, name) }));
  return { format: FORMAT, created_at: new Date().toISOString(), tables, ...extra };
}

/** يقرأ ملفًا كاملًا إلى الذاكرة — الأرشيف صغير بطبيعته (قاعدة محل). */
function readAll(file) {
  return fs.readFileSync(file);
}

/**
 * ينشئ الأرشيف.
 *
 * @param {{db: any, destPath: string, dataDir?: string, appVersion?: string, overwrite?: boolean}} args
 */
function writeArchive({ db, destPath, dataDir, appVersion, overwrite = false }) {
  if (!destPath) throw new Error('destPath مطلوب');
  if (fs.existsSync(destPath) && !overwrite) {
    throw new Error(`ملف النسخة موجود بالفعل: ${destPath}`);
  }

  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const stamp = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const snapshot = path.join(dir, `.snapshot-${stamp}.db`);

  const entries = [];
  try {
    // لقطة متسقة والقاعدة شغالة — VACUUM INTO لا نسخ ملف.
    const info = backupTo(db, snapshot);
    const dbBytes = fs.readFileSync(snapshot);
    entries.push({ name: 'db/elos.db', bytes: dbBytes });

    // الجهاز: رقم التنصيب يعيش خارج القاعدة، وبدونه تفقد الرخصة ارتباطها.
    if (dataDir) {
      const deviceFile = path.join(dataDir, 'device.json');
      if (fs.existsSync(deviceFile)) {
        entries.push({ name: 'device.json', bytes: fs.readFileSync(deviceFile) });
      }
      const metaFile = path.join(dataDir, 'db', 'elos.meta.db');
      if (fs.existsSync(metaFile)) {
        // لقطة متسقة بـVACUUM INTO لا قراءة ملف حيّ: معاملات meta
        // الملتزمة قد تكون في elos.meta.db-wal وحده، وقراءة الملف
        // الخام تنتج نسخة ممزقة/متأخرة.
        const metaSnap = path.join(dir, `.meta-snapshot-${stamp}.db`);
        let metaDb = null;
        try {
          metaDb = openDb(metaFile, { readonly: true, fileMustExist: true });
          metaDb.exec(`VACUUM INTO '${metaSnap.replace(/'/g, "''")}'`);
          entries.push({ name: 'db/elos.meta.db', bytes: fs.readFileSync(metaSnap) });
        } finally {
          if (metaDb) closeQuietly(metaDb);
          try { if (fs.existsSync(metaSnap)) fs.unlinkSync(metaSnap); } catch (_e) { /* تجاهل */ }
        }
      }
    }

    // Audit-D78: البصمة من اللقطة نفسها لا من قاعدة حية تتغير بعدها.
    let manifestDb = null;
    try { manifestDb = openDb(snapshot, { readonly: true, fileMustExist: true }); } catch (_e) { manifestDb = null; }
    const manifest = manifestFor(manifestDb || db, {
      app_version: appVersion || null,
      db: { schema_version: info.version || null, tables: info.tables, integrity: info.integrity },
    });

    const header = {
      ...manifest,
      entries: entries.map((e) => ({ name: e.name, size: e.bytes.length, sha256: sha256(e.bytes) })),
    };
    if (manifestDb) closeQuietly(manifestDb);
    const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(headerBuf.length, 0);

    // Audit-D78: كتابة ذرية tmp+fsync+rename؛ لا تدمير نسخة صالحة عند crash.
    const tmpPath = `${destPath}.tmp-${stamp}`;
    try {
      const fd = fs.openSync(tmpPath, 'wx', 0o600);
      try {
        fs.writeSync(fd, MAGIC);
        fs.writeSync(fd, lenBuf);
        fs.writeSync(fd, headerBuf);
        for (const e of entries) fs.writeSync(fd, e.bytes);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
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
      sha256: sha256(fs.readFileSync(destPath)),
      manifest: header,
    };
  } finally {
    try { if (fs.existsSync(snapshot)) fs.unlinkSync(snapshot); } catch (_) { /* تجاهل */ }
  }
}

/**
 * يتحقق من الأرشيف كاملًا ويُعيد ترويسته ومواضع البنود.
 * يرمي خطأً واضحًا عند أي شك — ولا يكتب شيئًا.
 */
function readArchive(file) {
  if (!fs.existsSync(file)) throw new Error(`ملف النسخة غير موجود: ${file}`);
  const size = fs.statSync(file).size;
  if (size > MAX_ARCHIVE_BYTES) throw new Error('ملف النسخة أكبر من الحد المسموح');
  if (size < MAGIC.length + 4) throw new Error('الملف أقصر من رأس الأرشيف — نسخة مقطوعة');

  const buf = readAll(file);
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('الملف ليس نسخة Temo — السحر لا يطابق');
  }

  const headerLen = buf.readUInt32BE(MAGIC.length);
  if (headerLen <= 0 || headerLen > HEADER_MAX) {
    throw new Error(`طول الترويسة غير معقول (${headerLen}) — نسخة تالفة`);
  }
  const payloadStart = MAGIC.length + 4 + headerLen;
  if (payloadStart > size) throw new Error('الترويسة تتجاوز حجم الملف — نسخة مقطوعة');

  let header;
  try {
    header = JSON.parse(buf.subarray(MAGIC.length + 4, payloadStart).toString('utf8'));
  } catch (_err) {
    throw new Error('ترويسة الأرشيف غير قابلة للقراءة — نسخة تالفة');
  }

  if (!header || header.format !== FORMAT) {
    throw new Error(`صيغة أرشيف غير مدعومة: ${header && header.format}`);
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

  // فحص بصمة كل بند قبل أي كتابة.
  const offsets = [];
  let cursor = payloadStart;
  for (const e of header.entries) {
    const slice = buf.subarray(cursor, cursor + Number(e.size));
    const got = sha256(slice);
    if (got !== e.sha256) {
      throw new Error(`بند "${e.name}" بصمته لا تطابق — نسخة تالفة`);
    }
    offsets.push({ name: e.name, start: cursor, size: Number(e.size) });
    cursor += Number(e.size);
  }

  return { header, buf, offsets, bytes: size };
}

/**
 * يستخرج الأرشيف إلى مجلد هدف **فارغ** أو غير موجود.
 * التحقق يسبق الكتابة بالكامل: إن فشل أي فحص لم يُكتب ملف واحد.
 */
function extractArchive(file, targetDir) {
  const { header, buf, offsets } = readArchive(file);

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
  for (const o of offsets) {
    const dest = path.resolve(root, o.name);
    if (dest !== root && !dest.startsWith(root + path.sep)) throw new Error('مسار بند خارج مجلد الاسترجاع');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf.subarray(o.start, o.start + o.size));
    written.push(dest);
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

    const expected = new Map((header.tables || []).map((t) => [t.name, t]));
    const names = businessTables(db);
    const tables = [];
    let matched = names.length === expected.size;

    for (const name of names) {
      const got = tableDigest(db, name);
      const want = expected.get(name);
      const ok = Boolean(want) && want.rows === got.rows && want.digest === got.digest;
      if (!ok) matched = false;
      tables.push({ name, expected: want ? want.rows : 0, actual: got.rows, ok });
    }
    for (const [name] of expected) {
      if (!names.includes(name)) {
        matched = false;
        tables.push({ name, expected: expected.get(name).rows, actual: 0, ok: false });
      }
    }

    return { matched, tables, dbPath, integrity, tables_count: names.length };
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
  readArchive,
  extractArchive,
  restoreIntoEmptyDir,
  businessTables,
  tableDigest,
  dailyName,
  pruneRolling,
  sha256,
  indexPath,
  readIndex,
  appendIndex,
};
