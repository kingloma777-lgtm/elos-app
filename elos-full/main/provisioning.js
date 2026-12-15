/*
 * provisioning.js — تسجيل حساب المحل على الخدمة **عند الحاجة** مش عند الإقلاع.
 *
 * 🔴 الخلفية (docs/orphan-shop-accounts-plan.md):
 *    التسجيل كان بيحصل في `main.js` أثناء تهيئة قاعدة البيانات — يعني
 *    **قبل** ما شاشة التفعيل تفتح أصلاً. فالعميل اللي بيعمل «رجّع محلك»
 *    كان الجهاز عنده حجز حساب جديد بالفعل، وبعدين `restore.claim()`
 *    بيكتب حساب المحل القديم فوقه، والأول بيفضل على Supabase ومحدش
 *    بيستخدمه. ونفس الحكاية لأي تركيب تجريبي اتساب.
 *
 *    القرار: التسجيل يتأجّل لأول فعل **بيحتاجه فعلاً**:
 *      • ربط بريد المحل   (/mobile-link/set-login · /mobile-link/generate)
 *      • رفع النسخة السحابية
 *      • مزامنة الفروع
 *    وولا واحد منهم بيحصل قبل ما العميل يعدّي شاشة التفعيل — يعني
 *    الاستعادة بتاخد الحساب القديم من غير ما يتعمل حساب جديد أصلاً.
 *
 * ⚠️ ملحوظة مهمة: معالج الإعداد بيربط البريد **قبل** اكتمال الإعداد،
 *    فالتسجيل مربوط بالمسار نفسه مش بـ`setupCompleted`.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// طلب واحد في المرة: لو حاجتين طلبوا التسجيل مع بعض، الأولانية بس اللي
// بتنفّذ والتانية بتستنى نفس النتيجة — من غير كده بيتعمل حسابين.
let _inFlight = null;

/** بيكتب SUPABASE_SHOP_ID في .env عشان التشغيلات الجاية */
function persistEnvShopId(shopId) {
  try {
    const envPath = path.join(__dirname, '..', '.env');
    let envContent = fs.readFileSync(envPath, 'utf8');
    if (envContent.includes('SUPABASE_SHOP_ID=')) {
      envContent = envContent.replace(/SUPABASE_SHOP_ID=.*/, 'SUPABASE_SHOP_ID=' + shopId);
    } else {
      envContent += '\nSUPABASE_SHOP_ID=' + shopId;
    }
    fs.writeFileSync(envPath, envContent);
  } catch (_) { /* .env مش قابل للكتابة (نسخة مثبّتة) — مش مشكلة */ }
}

/** الـshop id المتخزّن، أو null */
function readShopId(db) {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'mobile_link_shop_id'").get();
    return (row && row.value) ? row.value : null;
  } catch (_) { return null; }
}

/** توكن المزامنة — إعداد شركة (نطاق 0) بقصد، راجع db/context.js */
function readSyncToken(db) {
  try {
    const row = db.prepare(
      "SELECT value FROM settings WHERE branch_id = 0 AND key = 'mobile_link_sync_token'"
    ).get();
    return (row && row.value) ? row.value : null;
  } catch (_) { return null; }
}

/**
 * بيحمّل الهوية المتخزّنة في الذاكرة (env + توكن المزامنة) من غير أي
 * نداء شبكة. بيتنادى عند الإقلاع — ده كل اللي الإقلاع محتاجه.
 */
function loadExisting(db) {
  const shopId = readShopId(db);
  if (!shopId) return null;

  if (process.env.SUPABASE_SHOP_ID !== shopId) {
    process.env.SUPABASE_SHOP_ID = shopId;
    persistEnvShopId(shopId);
  }

  try {
    const row = db.prepare("SELECT value FROM settings WHERE branch_id = 0 AND key = 'mobile_link_sync_token'").get();
    if (row && row.value) require('./sync-transport').setSyncToken(row.value);
  } catch (_) {}

  return shopId;
}

/**
 * بيتأكد إن فيه حساب محل على الخدمة، وبيعمله لو مش موجود.
 *
 * @returns {Promise<string>} shopId
 * @throws  لو مفيش بروكسي متضبط أو التسجيل فشل (النت مثلاً) — والنداء
 *          هو اللي بيقرر يعرض الرسالة إزاي، مش الإقلاع.
 */
async function ensureProvisioned(db, ctx, opts) {
  const existing = loadExisting(db);
  // 🔧 «مسجّل» = هوية محل **وتوكن** مع بعض. حادثة الربيع فون (أغسطس 2026):
  //    جهاز عنده `mobile_link_shop_id` بس توكن المزامنة مفقود — `loadExisting`
  //    كانت بتعتبره مسجّل وترجع بدري، فمفيش أي مسار يجيب له توكن تاني،
  //    وكل اللي محتاجه («توليد كود ربط» مثلاً) بيقف على رسالة طريق مسدود.
  //    التسجيل مع `machineId` المحفوظ بيرجع **لنفس الحساب** (الـproxy بيدوّر
  //    بالـmachine_id في الـmetadata) → نفس الـshopId بتوكن جديد.
  if (existing && readSyncToken(db)) return existing;

  if (!process.env.ELOS_SYNC_PROXY_URL) {
    throw new Error('خدمة المزامنة مش متضبطة على الجهاز ده (ELOS_SYNC_PROXY_URL).');
  }

  if (_inFlight) return _inFlight;

  _inFlight = (async () => {
    const transport = require('./sync-transport');
    // إعادة استخدام هوية الجهاز المحفوظة = الرجوع لنفس الحساب بدل حساب يتيم جديد
    let machineId = null;
    try { machineId = ctx.readSetting ? ctx.readSetting('mobile_machine_id', db) : null; } catch (_) {}
    if (!machineId) machineId = crypto.randomBytes(8).toString('hex');

    let shopName = 'ELOS Shop';
    try {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'companyName'").get();
      if (row && row.value) shopName = row.value;
    } catch (_) {}

    console.log('[PROVISION] تسجيل حساب المحل على الخدمة (عند الحاجة)...');
    const r = await transport.provision(machineId, (opts && opts.shopName) || shopName);

    const put = (k, v) => ctx.writeSetting(k, v, 'mobile_link', null, db);
    // 🔴 الـmachineId لازم يتحفظ: راوت set-login بيقراه من الإعدادات
    //    عشان يبعته مع الربط. كان بيتولّد وبيضيع.
    put('mobile_machine_id', machineId);
    if (r.email) put('mobile_link_email', r.email);
    if (r.password) put('mobile_link_password', r.password);
    if (r.shopId) put('mobile_link_shop_id', r.shopId);
    if (r.syncToken) put('mobile_link_sync_token', r.syncToken);

    if (r.syncToken) transport.setSyncToken(r.syncToken);
    if (r.shopId) {
      process.env.SUPABASE_SHOP_ID = r.shopId;
      persistEnvShopId(r.shopId);
    }

    console.log(`[PROVISION] ✅ اتسجّل: ${String(r.shopId).substring(0, 8)}...`);
    return r.shopId;
  })();

  try {
    return await _inFlight;
  } finally {
    _inFlight = null;
  }
}

module.exports = { ensureProvisioned, loadExisting, readShopId };

