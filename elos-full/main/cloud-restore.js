// ═══════════════════════════════════════════════════════════════════════════
// main/cloud-restore.js — الاستعادة على جهاز جديد (المرحلة 3)
// ───────────────────────────────────────────────────────────────────────────
// السيناريو: جهاز المحل باظ أو اتسرق. العميل مامعهوش فولدر بيانات ولا ترخيص
// ولا حاجة — معاه **بريد محله وكلمة مروره** وبس. الموديول ده بياخده من
// النقطة دي لحد ما البرنامج يفتح على داتاه.
//
// تلات قواعد بتحكم كل حاجة هنا:
//
//  1. 🔴 **الجهاز القديم بيتوقف — مش خيار.** الاستعادة بتعدّي من نفس بوابة
//     نقل المقعد (3/شهر). من غير كده تبقى قاعدتين بنفس الهوية بيكتبوا في
//     نفس نطاق المفاتيح، وده أسوأ من ضياع الداتا: تضارب هادي لشهور.
//  2. 🔴 **مابنستبدلش قاعدة قبل ما نتأكد منها.** النسخة بتتفك وتتفحص
//     (`SQLite format 3` + `PRAGMA integrity_check`) **قبل** ما تلمس أي
//     حاجة. نسخة مقطوعة في النص = رسالة واضحة، مش قاعدة نصها فاضي.
//  3. 🔴 **الاستبدال نفسه مش هنا.** بنكتب `elos.db.restored` وبس، والاستبدال
//     بيحصل في `main.js` عند الإقلاع الجاي — المسار ده موجود ومجرّب ومعاه
//     نسخة رجوع (`elos.db.pre-restore`). بناء مسار موازي كان هيبقى تكرار
//     لأخطر عملية في البرنامج.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');

const gunzip = promisify(zlib.gunzip);

const CLAIM_TIMEOUT_MS = 60000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;   // نسخة على نت بيتي

// رسائل الـproxy بالعربي — الشخص اللي بيقرا دي جهازه لسه باظ
const CLAIM_ERRORS = {
  bad_credentials: 'البريد أو كلمة المرور غلط. لو ناسي كلمة المرور كلّم الدعم.',
  no_device: 'مالقيناش أي جهاز مسجّل على البريد ده.',
  same_machine: 'ده نفس الجهاز المسجّل — مش محتاج استعادة.',
  limit_reached: 'خلص رصيد نقل الأجهزة لهذا الشهر (3 نقلات). كلّم الدعم عشان يرفعه لك.',
  rate_limited: 'محاولات كتير. استنى شوية وحاول تاني.',
  signing_unavailable: 'خدمة التراخيص مش متاحة دلوقتي. حاول بعد شوية.',
  bad_machine_id: 'معرّف الجهاز مش مظبوط — كلّم الدعم.',
};

function proxyBase() {
  const u = process.env.ELOS_SYNC_PROXY_URL;
  return u ? u.replace(/\/+$/, '') : null;
}

async function post(pathname, body, { token, timeoutMs, raw } = {}) {
  const base = proxyBase();
  if (!base) throw new Error('خدمة المزامنة غير مهيأة على الجهاز ده (ELOS_SYNC_PROXY_URL).');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || CLAIM_TIMEOUT_MS);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const r = await fetch(base + pathname, {
      method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal,
    });
    if (raw) {
      if (!r.ok) {
        let j = null; try { j = await r.json(); } catch (_) {}
        const e = new Error((j && j.error) || ('HTTP ' + r.status)); e.status = r.status; throw e;
      }
      return Buffer.from(await r.arrayBuffer());
    }
    let j = null; try { j = await r.json(); } catch (_) {}
    if (!r.ok || !j || j.ok === false) {
      const code = (j && j.error) || ('HTTP ' + r.status);
      const e = new Error(CLAIM_ERRORS[code] || code);
      e.code = code; e.status = r.status; e.body = j;
      throw e;
    }
    return j;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * (1) المطالبة: بريد + كلمة مرور ← ترخيص للجهاز ده + توكن + قايمة النسخ.
 * ⚠️ الاستدعاء ده **بيستهلك نقلة** من الـ3 وبيوقف الجهاز القديم فوراً.
 *    فالواجهة لازم تاخد تأكيد صريح قبله، مش تناديه عشان «تشوف».
 */
async function claim(email, password, machineId) {
  return post('/api/restore-claim', {
    email: String(email || '').trim().toLowerCase(),
    password: String(password || ''),
    newMachineId: String(machineId || '').toUpperCase(),
  });
}

/**
 * قايمة النسخ السحابية للجهاز ده — **من غير مطالبة**.
 * الجهاز مرخّص أصلاً وعنده توكن، فمفيش داعي لبريد وكلمة مرور: ده مش
 * «استرجاع محل» ده «رجوع لنسخة أقدم من داتا نفس المحل».
 */
async function listBackups(syncToken, branchId) {
  const base = proxyBase();
  if (!base) throw new Error('خدمة المزامنة غير مهيأة على الجهاز ده.');
  const url = base + '/api/backup-list?branchId=' + (parseInt(branchId, 10) || 1);
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + syncToken } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.success === false) {
    const e = new Error(d.error || ('backup-list: HTTP ' + r.status));
    e.code = d.error || null;
    throw e;
  }
  return d.backups || [];
}

/** (2) تنزيل نسخة وفكها على الـproxy — بيرجّع البايتات المضغوطة (gzip) */
async function download(syncToken, branchId, name) {
  return post('/api/restore-download', { branchId, name },
    { token: syncToken, timeoutMs: DOWNLOAD_TIMEOUT_MS, raw: true });
}

/**
 * فحص إن الملف قاعدة SQLite سليمة فعلاً.
 * الترويسة لوحدها مابتكفيش: ملف مقطوع في النص أوله سليم وآخره ناقص،
 * و`integrity_check` هو اللي بيمسك ده.
 */
function inspectDb(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    fs.readSync(fd, header, 0, 16, 0);
    if (!header.toString('utf8').startsWith('SQLite format 3')) {
      return { ok: false, reason: 'not_sqlite' };
    }
  } finally { fs.closeSync(fd); }

  let db = null;
  try {
    const Database = require('better-sqlite3');
    db = new Database(filePath, { readonly: true, fileMustExist: true });
    const r = db.pragma('integrity_check', { simple: true });
    if (r !== 'ok') return { ok: false, reason: 'integrity', detail: String(r).slice(0, 200) };
    // ومحتوى منطقي كمان: قاعدة سليمة بس مش بتاعتنا مش استعادة
    const t = db.prepare(
      "SELECT COUNT(*) c FROM sqlite_master WHERE type='table' AND name IN ('settings','users','sales')"
    ).get();
    if (!t || t.c < 3) return { ok: false, reason: 'not_elos' };
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'open_failed', detail: e.message };
  } finally {
    try { if (db) db.close(); } catch (_) {}
  }
}

/**
 * (3) تجهيز النسخة للاستبدال — **مابتستبدلش**، بتكتب `elos.db.restored` بس.
 * الاستبدال الفعلي بيحصل في `main.js` عند الإقلاع الجاي، ومعاه نسخة رجوع.
 */
async function stage(dataPath, gzipBuffer) {
  const tmp = path.join(dataPath, 'elos.db.restore-tmp');
  const marker = path.join(dataPath, 'elos.db.restored');
  try {
    const plain = await gunzip(gzipBuffer);
    fs.writeFileSync(tmp, plain);

    const check = inspectDb(tmp);
    if (!check.ok) {
      try { fs.unlinkSync(tmp); } catch (_) {}
      const MSG = {
        not_sqlite: 'الملف اللي نزل مش قاعدة بيانات — النسخة غالباً اتقطعت في النص.',
        integrity: 'النسخة تالفة (فحص السلامة فشل). جرّب نسخة أقدم.',
        not_elos: 'الملف قاعدة بيانات بس مش بتاعة ELOS.',
        open_failed: 'تعذّر فتح النسخة بعد التنزيل.',
      };
      const e = new Error(MSG[check.reason] || check.reason);
      e.code = check.reason; e.detail = check.detail;
      throw e;
    }

    // الترتيب مهم: الفحص خلص ونجح، دلوقتي بس نحط الماركر
    fs.renameSync(tmp, marker);
    return { staged: true, bytes: fs.statSync(marker).size };
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  } finally {
    // ⚠️ gzipBuffer ممكن يكون عشرات الميجات — بنسيبه للـGC صراحةً
    gzipBuffer = null;
  }
}

/** إلغاء استعادة مجهّزة قبل إعادة التشغيل */
function cancel(dataPath) {
  for (const f of ['elos.db.restored', 'elos.db.restore-tmp']) {
    try { fs.unlinkSync(path.join(dataPath, f)); } catch (_) {}
  }
  return { cancelled: true };
}

/** فيه استعادة مستنية إعادة تشغيل؟ */
function pending(dataPath) {
  const p = path.join(dataPath, 'elos.db.restored');
  try {
    return fs.existsSync(p) ? { pending: true, bytes: fs.statSync(p).size } : { pending: false };
  } catch (_) { return { pending: false }; }
}

// ═══════════════════════════════════════════════════════════════════════════
// 🔑 نسيت كلمة المرور (المرحلة 4)
// ───────────────────────────────────────────────────────────────────────────
// خطوتين: طلب كود ← تأكيد الكود بكلمة سر جديدة. الكود بيتكتب في البرنامج
// نفسه، مش رابط في صفحة ويب — الفرق ده هو اللي خلّانا مانستعملش بريد
// Supabase Auth أصلاً.
// ═══════════════════════════════════════════════════════════════════════════
const RESET_ERRORS = {
  bad_email: 'صيغة البريد مش مظبوطة.',
  weak_password: 'كلمة المرور: 8 أحرف على الأقل وفيها حرف ورقم.',
  bad_code: 'الكود غلط.',
  expired: 'الكود انتهت صلاحيته — اطلب واحد جديد.',
  not_found: 'الكود انتهى أو مش موجود — اطلب واحد جديد.',
  too_many: 'محاولات كتير غلط. اطلب كود جديد.',
  rate_limited: 'محاولات كتير. استنى شوية وحاول تاني.',
  update_failed: 'ما قدرناش نغيّر كلمة المرور. حاول تاني أو كلّم الدعم.',
};

function resetMessage(err) {
  return RESET_ERRORS[err] || err;
}

/**
 * طلب كود.
 * ⚠️ بيرجّع نجاح **دايماً** لو الطلب وصل — حتى لو البريد مش مسجّل. ده
 *    مقصود من ناحية الـproxy عشان محدش يستعمله يعرف مين مسجّل عندنا،
 *    والواجهة لازم تقول نفس الرسالة المحايدة.
 */
async function resetRequest(email) {
  try {
    return await post('/api/reset-request', { email: String(email || '').trim().toLowerCase() });
  } catch (e) {
    const msg = resetMessage(e.code || e.message);
    const err = new Error(msg); err.code = e.code; throw err;
  }
}

/** تأكيد الكود + كلمة سر جديدة */
async function resetConfirm(email, code, newPassword) {
  try {
    return await post('/api/reset-confirm', {
      email: String(email || '').trim().toLowerCase(),
      code: String(code || '').trim(),
      newPassword: String(newPassword || ''),
    });
  } catch (e) {
    const err = new Error(resetMessage(e.code || e.message));
    err.code = e.code; err.attemptsLeft = e.body && e.body.attemptsLeft;
    throw err;
  }
}

module.exports = {
  listBackups,
  claim, download, stage, cancel, pending, inspectDb, CLAIM_ERRORS,
  resetRequest, resetConfirm, resetMessage, RESET_ERRORS,
};

