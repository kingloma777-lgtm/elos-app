// ═══════════════════════════════════════════════════════════════════════════
// main/cloud-backup.js — رفع النسخة الاحتياطية للسحابة (المرحلة 2)
// ───────────────────────────────────────────────────────────────────────────
// المشكلة: `createBackup` بيكتب النسخة اليومية في `<DATA>/backups` — **على
// نفس القرص** اللي ممكن يبوظ. القرص يروح = المحل يروح، والنسخ معاه.
//
// الموديول ده بياخد النسخة اللي لسه اتعملت، يضغطها، ويبعتها للـproxy اللي
// بيشفّرها ويرفعها. أربع قواعد بتحكم كل حاجة هنا:
//
//   1. 🔴 **الفشل مايوقفش شغل**. النت بيقع، والـproxy بيترستارت، والعميل
//      بيقفل اللاب توب في نص الرفعة. كل استدعاء هنا بيبلع أخطاءه ويسجّلها
//      في الإعدادات — عمره ما يرمي على المنادي.
//   2. **مابنرفعش نفس النسخة مرتين**. البصمة (SHA-256 للملف) بتتقارن باللي
//      اترفع آخر مرة. محل قافل يومين = صفر رفعات = صفر مساحة مستهلكة.
//      والحصة مش رفاهية: الـSpend Cap مفعّل، فتعدّيها = وقف خدمة.
//   3. **السقف بيتقرا من السيرفر مش من الكود**. لو السقف اتغيّر من لوحة
//      Supabase مافيش نسخة بتتبني.
//   4. **الفرع جزء من الهوية**. كل جهاز فرع عنده قاعدة مستقلة، والـproxy
//      بيخزّن تحت `<shop>/b<branch>/` — من غير كده آخر فرع يرفع بيدوس على
//      نسخة الإدارة.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { promisify } = require('util');

const gzip = promisify(zlib.gzip);
const _ctx = require('../db/context');

const K_HASH = 'cloud_backup_last_hash';
const K_AT = 'cloud_backup_last_at';
const K_STATUS = 'cloud_backup_last_status';

function note(db, status) {
  try { _ctx.writeSetting(K_STATUS, String(status).slice(0, 300), 'cloud_backup', null, db); } catch (_) {}
}

// جداول الشغل: صف واحد في أي واحد فيهم = قاعدة فيها حاجة تستاهل نسخة.
// (الإعدادات والمحافظ والمخازن الافتراضية بتتزرع مع التنصيب — مابتتحسبش.)
const BUSINESS_TABLES = [
  'sales', 'devices', 'accessories', 'accessory_movements', 'repair_parts', 'repair_tickets',
  'clients', 'suppliers', 'purchases', 'purchase_invoices', 'money_transfers',
  'safe_transactions', 'cash_ledger', 'employees', 'installment_plans',
];

/**
 * القاعدة فيها شغل؟
 * 🔴 تنصيب جديد اتربط بمحل قديم (استعادة بالإيميل) كان بيرفع قاعدته **الفاضية**
 *    مع كل إقلاع قبل ما العميل ينزّل نسخته — والـproxy بيحتفظ بآخر 3، فالفاضي
 *    بيمسح السليم (MY PHONE، 2026-11-16). قاعدة فاضية مافيهاش حاجة تتحمي أصلاً.
 * خطأ في القراءة = «فيها شغل»: الحارس ده مايمنعش رفعة حقيقية أبداً.
 */
function hasBusinessData(db) {
  for (const t of BUSINESS_TABLES) {
    try {
      if (db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get()) return true;
    } catch (e) {
      if (!/no such table/i.test(String(e && e.message))) return true;
    }
  }
  return false;
}

/** بصمة الملف — SHA-256. بتتقري على دفعات عشان قاعدة 100 ميجا ماتقعدش في الرام. */
function fingerprintFile(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    s.on('error', reject);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

// ── نسخة سحابية من غير صور شراء الأجهزة (قرار أسامة) ─────────────────────
// صور بطاقات البائعين (M203) بتكبّر القاعدة بسرعة، والسقف 50 ميجا ثابت
// (Spend Cap). لما النسخة تعدّي السقف حتى بعد التكبيس: نعمل **نسخة تالتة**
// فيها الجدولين فاضيين ونرفعها لو بقت تحت السقف. الاسترجاع منها مابيرجّعش
// صور الشراء، والنسخة المحلية فاضلة كاملة زي ما هي.
// 🔴 النطاق صور شراء الأجهزة بس — صور التذاكر والأقساط قرار تاني.
const PHOTO_TABLES = ['device_purchase_attachment_links', 'device_purchase_attachments'];

function rmTemp(p) {
  for (const s of ['', '-journal', '-wal', '-shm']) { try { fs.unlinkSync(p + s); } catch (_) {} }
}

/**
 * نسخة من `filePath` من غير صور الشراء، مضغوطة.
 * ⚠️ بتشتغل على **ملف النسخة** (ساكن) — القاعدة الشغالة عمرها ما بتتلمس.
 * ⚠️ الملف المؤقت في فولدر الـtemp مش جنب النسخ: ملف `elos_daily_*.db` زيادة
 *    في فولدر النسخ كان هيظهر في قايمة الاسترجاع لو الجهاز فصل في النص.
 * @returns {Promise<null | {gz:Buffer, rawBytes:number, photos:number, groups:number}>}
 *          null = مفيش صور أصلاً (مفيش فايدة من النسخة).
 */
async function buildWithoutPurchasePhotos(filePath) {
  const Database = require('better-sqlite3');
  const tmpPath = path.join(os.tmpdir(), `elos-cloud-nophotos-${process.pid}-${Date.now()}.db`);
  rmTemp(tmpPath);
  try {
    const src = new Database(filePath, { readonly: true });
    let groups = 0, photos = 0;
    try {
      const has = src.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN (${PHOTO_TABLES.map(() => '?').join(',')})`)
        .get(...PHOTO_TABLES).n === PHOTO_TABLES.length;
      if (!has) return null;
      const c = src.prepare(`SELECT COUNT(*) AS g, COALESCE(SUM(photo_count),0) AS p FROM device_purchase_attachments`).get();
      groups = c.g; photos = c.p;
      if (!groups && !src.prepare(`SELECT 1 FROM device_purchase_attachment_links LIMIT 1`).get()) return null;
      src.exec(`VACUUM INTO '${tmpPath.replace(/'/g, "''")}'`);
    } finally { src.close(); }

    const dst = new Database(tmpPath);
    try {
      // الروابط الأول: مفيش رابط يتيم حتى لحظياً. الجدولين والـtrigger فاضلين
      // زي ما هما (DELETE مش DROP) — الاسترجاع بيلاقي نفس الشكل.
      dst.transaction(() => {
        dst.exec('DELETE FROM device_purchase_attachment_links');
        dst.exec('DELETE FROM device_purchase_attachments');
      })();
      dst.exec('VACUUM'); // من غيره الصفحات اللي فضيت بتفضل في الملف
    } finally { dst.close(); }

    const raw = await fs.promises.readFile(tmpPath);
    const gz = await gzip(raw, { level: 9 });
    return { gz, rawBytes: raw.length, photos, groups };
  } finally {
    rmTemp(tmpPath);
  }
}

/**
 * رفع نسخة لو فيها تغيير.
 * @returns {Promise<{uploaded:boolean, reason?:string, path?:string, bytes?:number,
 *          photosStripped?:boolean, strippedPhotos?:number}>}
 *          عمرها ما بترمي — الفشل بيرجع `{uploaded:false, reason}`.
 *          `photosStripped: true` = اللي اترفع نسخة من غير صور شراء الأجهزة.
 * `opts.transport` للتست بس (بديل sync-transport من غير شبكة).
 */
async function uploadIfChanged(db, filePath, opts) {
  const o = opts || {};
  const transport = o.transport || require('./sync-transport');
  try {
    if (!filePath || !fs.existsSync(filePath)) return { uploaded: false, reason: 'no_file' };

    // التوكن **إعداد شركة** (نطاق 0) — بوابة المزامنة اللي الفروع بتتشاركها
    const token = _ctx.readSetting('mobile_link_sync_token', db);
    if (!transport.hasProxy() || !token) return { uploaded: false, reason: 'not_configured' };
    transport.setSyncToken(token);

    // (0) قاعدة فاضية مابتترفعش — حتى بزرار «ارفع دلوقتي»: نسخة فاضية مابتحميش
    //     حاجة، وبتزق نسخة سليمة برّه الاحتفاظ.
    if (!hasBusinessData(db)) {
      note(db, 'ℹ️ مفيش بيانات لسه — النسخة السحابية هتبدأ مع أول حركة');
      return { uploaded: false, reason: 'empty_db' };
    }

    // (1) البصمة الأول — قبل أي ضغط. الضغط على قاعدة 100 ميجا بياكل ثواني
    //     معالج، ومفيش سبب ندفعها لمحل ما اتغيّرش فيه حاجة من امبارح.
    const fp = await fingerprintFile(filePath);
    if (!o.force && fp === _ctx.readSetting(K_HASH, db)) {
      return { uploaded: false, reason: 'unchanged' };
    }

    // (2) السقف من السيرفر — مش رقم مكتوب هنا
    let maxBytes = null;
    try {
      const lim = await transport.backupLimits();
      maxBytes = lim && lim.maxBytes;
    } catch (_) { /* السقف اختياري — الـproxy هيرد 413 لو عدّينا */ }

    const raw = await fs.promises.readFile(filePath);
    let gz = await gzip(raw, { level: 6 });
    let compacted = false;

    // ── فوق السقف؟ جرّب تكبيس الصفحات الفاضية قبل ما تستسلم ──────────
    // 🔴 السقف 50 ميجا **مفروض من الـSpend Cap** مش من إعداد نقدر نغيّره
    //    (لوحة Supabase بتقول حرفياً: عطّل الـspend cap عشان توصل 500 جيجا)،
    //    والـSpend Cap مفعّل بقرار عشان يمنع أي فاتورة مفاجئة. فالحل لازم
    //    يبقى من ناحيتنا.
    //
    //    وأكبر سبب لتضخّم قاعدة عندنا كان صفحات فاضية: حدث عرض واحد ضخّم
    //    `audit_log` لـ177 ميجا، وبعد التنضيف (M125) الملف بيفضل كبير لأن
    //    SQLite مابيرجّعش المساحة للنظام. `VACUUM INTO` بيعمل نسخة مكبوسة
    //    من غير الفاضي — وده بالظبط اللي بيفرّق بين نسخة بتترفع ونسخة لأ.
    if (maxBytes && gz.length > maxBytes) {
      const compactPath = filePath.replace(/\.db$/i, '') + '.cloud-compact.db';
      try {
        // ⚠️ التكبيس بيشتغل على **ملف النسخة** مش على القاعدة الشغالة:
        //    قفل قراءة على قاعدة حية وسط بيع = تجميد. الملف ده نسخة ساكنة
        //    خلاص، فمحدش بيستناها.
        // ⚠️ وده مسار استثنائي بس (نسخة عدّت السقف) — المحل العادي عمره
        //    ما بيدفع تكلفته.
        try { fs.unlinkSync(compactPath); } catch (_) {}
        const Database = require('better-sqlite3');
        const src = new Database(filePath, { readonly: true });
        try {
          src.exec(`VACUUM INTO '${compactPath.replace(/'/g, "''")}'`);
        } finally { src.close(); }

        const compactRaw = await fs.promises.readFile(compactPath);
        const compactGz = await gzip(compactRaw, { level: 9 });
        console.log(`[CLOUD-BACKUP] تكبيس: ${(raw.length / 1048576).toFixed(1)}MB → ${(compactRaw.length / 1048576).toFixed(1)}MB → ${(compactGz.length / 1048576).toFixed(2)}MB`);
        if (compactGz.length < gz.length) { gz = compactGz; compacted = true; }
      } catch (e) {
        console.warn('[CLOUD-BACKUP] التكبيس فشل:', e && e.message);
      } finally {
        try { fs.unlinkSync(compactPath); } catch (_) {}
      }
    }

    // ── لسه فوق السقف؟ نسخة من غير صور شراء الأجهزة (قرار أسامة) ─────
    let stripped = null;
    if (maxBytes && gz.length > maxBytes) {
      try {
        const s = await buildWithoutPurchasePhotos(filePath);
        if (s) {
          console.warn(`[CLOUD-BACKUP] ⚠️ من غير صور الشراء (${s.photos} صورة في ${s.groups} عملية): ` +
            `${(s.rawBytes / 1048576).toFixed(1)}MB → ${(s.gz.length / 1048576).toFixed(2)}MB (السقف ${(maxBytes / 1048576).toFixed(0)})`);
          if (s.gz.length <= maxBytes) { gz = s.gz; stripped = s; }
        }
      } catch (e) {
        console.warn('[CLOUD-BACKUP] النسخة من غير صور فشلت:', e && e.message);
      }
    }

    if (maxBytes && gz.length > maxBytes) {
      // 🔴 رسالة صريحة مش فشل صامت: المحل لازم يعرف إن نسخته مش بتترفع وليه.
      const msg = `النسخة أكبر من الحد (${(gz.length / 1048576).toFixed(1)} من ${(maxBytes / 1048576).toFixed(0)} ميجا)` +
        (compacted ? ' حتى بعد التكبيس' : '');
      note(db, '❌ ' + msg);
      console.warn('[CLOUD-BACKUP] ' + msg);
      return { uploaded: false, reason: 'too_large', bytes: gz.length, maxBytes, compacted };
    }

    const branchId = _ctx.currentBranchId(db);
    const r = await transport.backupUpload(gz, { fingerprint: fp, branchId });

    _ctx.writeSetting(K_HASH, fp, 'cloud_backup', null, db);
    _ctx.writeSetting(K_AT, new Date().toISOString(), 'cloud_backup', null, db);
    if (stripped) {
      // 🔴 لازم يبان في الشاشة: الاسترجاع من النسخة دي مش هيرجّع صور الشراء
      note(db, `⚠️ اترفعت من غير صور شراء الأجهزة (${(gz.length / 1048576).toFixed(2)} ميجا) — ` +
        `النسخة كاملة أكبر من الحد. الاسترجاع من السحابة مش هيرجّع ${stripped.photos} صورة شراء؛ النسخة المحلية كاملة`);
      console.warn(`[CLOUD-BACKUP] ⚠️ اترفعت من غير صور شراء الأجهزة (${stripped.photos} صورة) → ${r.path}`);
      return { uploaded: true, path: r.path, bytes: gz.length, compacted, photosStripped: true, strippedPhotos: stripped.photos };
    }
    note(db, `✅ اترفعت (${(gz.length / 1048576).toFixed(2)} ميجا${compacted ? ' بعد تكبيس' : ''})`);
    console.log(`[CLOUD-BACKUP] ✅ ${(raw.length / 1048576).toFixed(1)}MB → ${(gz.length / 1048576).toFixed(2)}MB → ${r.path}`);
    return { uploaded: true, path: r.path, bytes: gz.length, compacted, photosStripped: false };
  } catch (e) {
    // 🔴 كل حاجة بتتبلع هنا. النت بيقع كل يوم — ومحل بيبيع مايقفش عشان
    //    رفعة فشلت. الحالة بتتسجّل عشان تبان في الإعدادات.
    note(db, '❌ ' + (e && e.message ? e.message : String(e)));
    console.warn('[CLOUD-BACKUP] فشل الرفع:', e && e.message);
    return { uploaded: false, reason: 'error', error: e && e.message };
  }
}

/** حالة آخر رفعة — لعرضها في صفحة النسخ الاحتياطي */
function status(db) {
  return {
    lastHash: _ctx.readSetting(K_HASH, db),
    lastAt: _ctx.readSetting(K_AT, db),
    lastStatus: _ctx.readSetting(K_STATUS, db),
  };
}

module.exports = { uploadIfChanged, status, fingerprintFile, hasBusinessData, buildWithoutPurchasePhotos, BUSINESS_TABLES, K_HASH, K_AT, K_STATUS };

