'use strict';

// ═══════════════════════════════════════════════════════════════════
// 📁 اختيار مجلد بيانات المحل — القرار ده أخطر قرار في الإقلاع كله
// ═══════════════════════════════════════════════════════════════════
// المنطق القديم كان: «أول بارتيشن غير بارتيشن النظام بالترتيب الأبجدي».
// وده كان بيكسر المحل بالكامل في حالة عادية جداً:
//
//   بيانات المحل على F:\ELOS_Data … المستخدم دخّل فلاشة خدت الحرف D:
//   → البرنامج يلاقي D: الأول، يعمل D:\ELOS_Data فاضي، ويفتح **قاعدة
//     جديدة خالص**. المحل يفتح البرنامج يلاقي كل حاجة «اتمسحت»، ولو اشتغل
//     يومه كده تبقى بياناته اتفرّقت على قاعدتين، ولما يشيل الفلاشة يرجع
//     للقاعدة القديمة وشغل اليوم يختفي.
//
// القواعد دلوقتي بالترتيب:
//   1. `ELOS_DATA_PATH` لو متحدد — قرار صريح، بيكسب دايماً.
//   2. المسار المحفوظ من آخر مرة (ملف مؤشّر). لو موجود بنستخدمه، ولو
//      **مش متوصل** بنقف ونسأل — ممنوع نعمل قاعدة جديدة في صمت.
//   3. أول تشغيل: بندوّر على قاعدة **موجودة فعلاً** الأول، وبعدين على أول
//      قرص **ثابت** (مش قابل للفصل) — الفلاشة مش مكان لبيانات محل.
//   4. آخر حل: بارتيشن النظام.
//
// الوحدة دي متعمدة تكون خالية من `electron` عشان تتجرب في Jest.
// الفروق بين ويندوز والماك نفسها في platform.js (docs/CROSS_PLATFORM.md).

const platformLib = require('./platform');

const DEFAULT_FOLDER = 'ELOS_Data';
const DB_FILE = 'elos.db';

function driveLetters(systemDrive) {
  const sys = String(systemDrive || 'C').charAt(0).toUpperCase();
  return 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').filter(letter => letter !== sys);
}

/**
 * @param {object} io
 *  - fs: { existsSync, mkdirSync, writeFileSync, unlinkSync, readFileSync }
 *  - path: node:path
 *  - env: process.env
 *  - systemDrive: 'C'
 *  - pointerFile: مسار ملف المؤشّر (جوه userData — بيفضل موجود مهما اتغيّرت الأقراص)
 *  - driveKind: (letter) => 'fixed' | 'removable' | 'unknown'
 *  - platform: اختياري — للتستات بس (الافتراضي النظام الحالي، عن طريق platform.js)
 *  - homeDir: اختياري — للتستات بس (الافتراضي os.homedir())
 *  - log: (msg) => void
 * @returns {{status:'ok', path:string, source:string} | {status:'missing', rememberedPath:string, candidates:string[]}}
 */
function resolveDataPath(io) {
  const { fs, path, env = {}, systemDrive = 'C', pointerFile, driveKind, platform, log = () => {} } = io;

  const usable = dir => {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, '.write_test');
      fs.writeFileSync(probe, 'test', 'utf8');
      fs.unlinkSync(probe);
      return true;
    } catch (_) { return false; }
  };
  const hasDatabase = dir => {
    try { return fs.existsSync(path.join(dir, DB_FILE)); } catch (_) { return false; }
  };

  // ── 1. قرار صريح من المشغّل ─────────────────────────────────────────
  const override = String(env.ELOS_DATA_PATH || '').trim();
  if (override) {
    if (usable(override)) {
      log(`[DATA] ELOS_DATA_PATH: ${override}`);
      return { status: 'ok', path: override, source: 'env' };
    }
    log(`[DATA] ⚠️ ELOS_DATA_PATH مش صالح للكتابة: ${override}`);
  }

  // 🍎 الماك/لينكس: مفيش حروف أقراص — منطق الأقراص كله تحت ويندوز بس
  if (!platformLib.usesDriveLetters(platform)) return resolvePosixDataPath(io, usable, hasDatabase);

  // ── 2. المسار المحفوظ من آخر تشغيل ──────────────────────────────────
  const remembered = readPointer(fs, pointerFile);
  if (remembered) {
    if (hasDatabase(remembered) && usable(remembered)) {
      log(`[DATA] المسار المحفوظ: ${remembered}`);
      return { status: 'ok', path: remembered, source: 'pointer' };
    }
    if (usable(remembered)) {
      // المجلد موجود لكن من غير قاعدة — تنصيب اتعمل ولسه ما اشتغلش، عادي
      log(`[DATA] المسار المحفوظ (بلا قاعدة بعد): ${remembered}`);
      return { status: 'ok', path: remembered, source: 'pointer-empty' };
    }
    // 🛑 القرص مش متوصل. ممنوع نبدأ قاعدة جديدة في صمت.
    log(`[DATA] ⛔ المسار المحفوظ مش متاح: ${remembered}`);
    return { status: 'missing', rememberedPath: remembered, candidates: findExisting(io, hasDatabase, usable) };
  }

  // ── 3. أول تشغيل: قاعدة موجودة أولاً، وبعدين قرص ثابت ───────────────
  const existing = findExisting(io, hasDatabase, usable);
  if (existing.length) {
    log(`[DATA] قاعدة موجودة اتلقت في: ${existing[0]}`);
    return { status: 'ok', path: existing[0], source: 'existing-db' };
  }

  const kindOf = letter => {
    try { return driveKind ? driveKind(letter) : 'unknown'; } catch (_) { return 'unknown'; }
  };
  for (const wanted of ['fixed', 'unknown']) {
    for (const letter of driveLetters(systemDrive)) {
      if (!fs.existsSync(`${letter}:\\`)) continue;
      if (kindOf(letter) !== wanted) continue;
      const candidate = `${letter}:\\${DEFAULT_FOLDER}`;
      if (usable(candidate)) {
        log(`[DATA] مسار جديد على قرص ${wanted === 'fixed' ? 'ثابت' : 'غير معروف النوع'}: ${candidate}`);
        return { status: 'ok', path: candidate, source: `fresh-${wanted}` };
      }
    }
  }

  // ── 4. بارتيشن النظام ───────────────────────────────────────────────
  const fallback = `${String(systemDrive).charAt(0).toUpperCase()}:\\${DEFAULT_FOLDER}`;
  log(`[DATA] مفيش بارتيشن تاني صالح — بنستخدم: ${fallback}`);
  return { status: 'ok', path: fallback, source: 'system-drive' };
}

// الماك/لينكس: المحفوظ أولاً (بنفس قاعدة «ممنوع قاعدة جديدة في صمت»)،
// وبعدين المجلد الافتراضي. مؤشّر بحرف قرص ويندوز بيتجاهل — لو اتساب،
// mkdir بيعمل فولدر اسمه حرفياً «C:\ELOS_Data» جوه مجلد التشغيل.
function resolvePosixDataPath(io, usable, hasDatabase) {
  const { fs, path, pointerFile, platform, homeDir, log = () => {} } = io;
  const fallback = platformLib.defaultDataDir(DEFAULT_FOLDER, { platform, homeDir, pathLib: path });

  const remembered = readPointer(fs, pointerFile);
  if (remembered && platformLib.isWindowsDrivePath(remembered)) {
    log(`[DATA] ⚠️ مؤشّر بمسار ويندوز اتجاهل: ${remembered}`);
  } else if (remembered) {
    if (hasDatabase(remembered) && usable(remembered)) {
      log(`[DATA] المسار المحفوظ: ${remembered}`);
      return { status: 'ok', path: remembered, source: 'pointer' };
    }
    if (usable(remembered)) {
      log(`[DATA] المسار المحفوظ (بلا قاعدة بعد): ${remembered}`);
      return { status: 'ok', path: remembered, source: 'pointer-empty' };
    }
    // 🛑 قرص خارجي مش متوصل مثلاً — نفس قاعدة ويندوز: نقف ونسأل
    log(`[DATA] ⛔ المسار المحفوظ مش متاح: ${remembered}`);
    const candidates = remembered !== fallback && hasDatabase(fallback) && usable(fallback) ? [fallback] : [];
    return { status: 'missing', rememberedPath: remembered, candidates };
  }

  usable(fallback);   // بيعمل المجلد لو مش موجود
  log(`[DATA] المجلد الافتراضي: ${fallback}`);
  return { status: 'ok', path: fallback, source: 'default' };
}

/** كل المسارات اللي فيها قاعدة فعلاً — الثابت قبل القابل للفصل */
function findExisting(io, hasDatabase, usable) {
  const { fs, systemDrive = 'C', driveKind } = io;
  const found = [];
  for (const letter of [String(systemDrive).charAt(0).toUpperCase(), ...driveLetters(systemDrive)]) {
    const candidate = `${letter}:\\${DEFAULT_FOLDER}`;
    try {
      if (!fs.existsSync(`${letter}:\\`)) continue;
      if (hasDatabase(candidate) && usable(candidate)) {
        const kind = driveKind ? driveKind(letter) : 'unknown';
        found.push({ candidate, removable: kind === 'removable' });
      }
    } catch (_) { /* قرص مش جاهز */ }
  }
  return found
    .sort((a, b) => Number(a.removable) - Number(b.removable))
    .map(entry => entry.candidate);
}

function readPointer(fs, pointerFile) {
  if (!pointerFile) return null;
  try {
    if (!fs.existsSync(pointerFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(pointerFile, 'utf8'));
    const value = parsed && typeof parsed.dataPath === 'string' ? parsed.dataPath.trim() : '';
    return value || null;
  } catch (_) { return null; }
}

// القرار الصريح (ELOS_DATA_PATH) عمره ما يتفتكر في المؤشّر: هو بيكسب كل
// تشغيلة بنفسه، وكتابته بتخلّي تشغيل مؤقت (e2e على Temp) يسمّم مؤشّر
// التشغيل العادي — فيفتح المحل على قاعدة في Temp ممكن تتمسح.
function rememberChoice(fs, path, pointerFile, result) {
  if (!result || result.status !== 'ok' || !result.path) return false;
  if (result.source === 'env') return false;
  return writePointer(fs, path, pointerFile, result.path);
}

function writePointer(fs, path, pointerFile, dataPath) {
  if (!pointerFile) return false;
  try {
    fs.mkdirSync(path.dirname(pointerFile), { recursive: true });
    fs.writeFileSync(pointerFile, JSON.stringify({
      dataPath, savedAt: new Date().toISOString()
    }, null, 2), 'utf8');
    return true;
  } catch (_) { return false; }
}

module.exports = { resolveDataPath, readPointer, writePointer, rememberChoice, driveLetters, DEFAULT_FOLDER, DB_FILE };

