'use strict';

/**
 * النسخة اليومية التلقائية — مجموعة متدحرجة.
 *
 * ثلاث قواعد:
 *   ١. **نسخة واحدة كل 24 ساعة على الأكثر.** الفحص عند الإقلاع ثم كل ساعة.
 *   ٢. **لا يُكتب فوق ملف موجود.** الاسم يحمل الثانية، والكتابة ترفض
 *      الموجود — فالنسخة الأخيرة الصالحة لا تُستبدل أبدًا.
 *   ٣. **التقليم يُبقي الأحدث `keep`** ولا يحذف أحدث ملف مهما كان العدد،
 *      ولا يمسّ ملفًا أحدث من دقيقة (قد يكون قيد الكتابة الآن).
 *
 * الفشل لا يُسقِط التطبيق: التاجر يبيع، والنسخة تُعاد المحاولة في الفحص
 * القادم.
 */

const fs = require('node:fs');
const path = require('node:path');

const archive = require('./backup-archive');

const DAY_MS = 24 * 60 * 60 * 1000;

function backupsDir(dataDir) {
  return path.join(dataDir, 'backups');
}

/** أحدث ملف نسخة في المجلد، أو `null`. */
function newest(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.temo'));
  } catch (_err) {
    return null;
  }
  if (names.length === 0) return null;
  let best = null;
  for (const n of names) {
    const full = path.join(dir, n);
    try {
      const m = fs.statSync(full).mtimeMs;
      if (!best || m > best.mtime) best = { name: n, full, mtime: m };
    } catch (_err) { /* تجاهل */ }
  }
  return best;
}

/**
 * نسخة واحدة إن لزم.
 *
 * @param {{backend: Function, dataDir: string, keep?: number, now?: number, appVersion?: string}} args
 * @returns {{created: boolean, reason?: string, file?: string, bytes?: number, pruned?: string[]}}
 */
function runOnce({ backend, dataDir, keep = 7, now = Date.now(), appVersion = null }) {
  const dir = backupsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });

  const last = newest(dir);
  // Audit-D78: mtime مستقبلي أو ملف تالف لا يمنع نسخة اليوم للأبد.
  if (last && last.mtime <= now + 5 * 60 * 1000 && now - last.mtime < DAY_MS) {
    try {
      archive.readArchive(last.full);
      return { created: false, reason: 'fresh', file: last.full };
    } catch (_e) { /* أحدث ملف تالف: اعمل نسخة جديدة */ }
  }

  const ctx = backend();
  const dest = path.join(dir, archive.dailyName(new Date(now)));

  let out;
  try {
    out = archive.writeArchive({ db: ctx.app.db, destPath: dest, dataDir, appVersion });
  } catch (err) {
    return { created: false, reason: `failed: ${err.message}` };
  }

  try {
    archive.appendIndex(dir, {
      file: out.path,
      date: new Date(now).toISOString(),
      bytes: out.bytes,
      sha256: out.sha256,
      user: null,
      automatic: true,
    });
  } catch (_err) { /* السجل ليس شرطًا */ }

  const pruned = archive.pruneRolling(dir, keep, now);
  return { created: true, file: out.path, bytes: out.bytes, pruned: pruned.removed };
}

/**
 * يُشغّل الفحص دوريًا. المؤقّت `unref` كي لا يمنع الخروج.
 *
 * @returns {{stop: Function, check: Function}}
 */
function startDaily({ backend, dataDir, keep = 7, intervalMs = 60 * 60 * 1000, appVersion = null, onCreated = null }) {
  let lastResult = null;

  const check = () => {
    try {
      lastResult = runOnce({ backend, dataDir, keep, appVersion });
      if (lastResult.created && onCreated) {
        try { onCreated(lastResult.file); } catch (_err) { /* الرفع لا يُسقط الجدولة */ }
      }
    } catch (err) {
      lastResult = { created: false, reason: `failed: ${err.message}` };
    }
    return lastResult;
  };

  // أول فحص بعد الإقلاع بقليل: التطبيق يفتح النافذة أولًا.
  const first = setTimeout(check, 30 * 1000);
  if (typeof first.unref === 'function') first.unref();

  const timer = setInterval(check, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    stop() {
      clearTimeout(first);
      clearInterval(timer);
    },
    check,
    last: () => lastResult,
  };
}

module.exports = { runOnce, startDaily, newest, backupsDir, DAY_MS };
