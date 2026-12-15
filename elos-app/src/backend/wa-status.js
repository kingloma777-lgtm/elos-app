'use strict';

/**
 * حالة واتساب المحلية — `GET wa-status` (db.js:28975).
 *
 * عميل واتساب نفسه (Baileys/QR/إرسال) خدمة خارجية غير موجودة هنا، ولا
 * يُدّعى اتصال أبدًا: الحالة دائمًا `disconnected` بلا رقم ولا QR. لكن
 * الشكل الذي تقرأه الشاشات (`shared.js:621` · `pos.js:9504`) فيه جزء
 * محلي حقيقي: إعدادات الخدمة وعدّادات الطابور وسقف الإحماء — كلها من
 * قاعدة الجهاز، كما يحسبها `main/whatsapp-service.js:getStatus` عندهم
 * قبل أي اتصال. حجب المسار كله بـ503 كان يخفي حالة الطابور عن الشاشة.
 */

const { readSetting } = require('./settings');

const WARMUP_DAYS = 7;
const WARMUP_DAY1 = 10;

function waStatus(db) {
  const getSetting = (key, fallback = null) => {
    const v = readSetting(key, db);
    return v != null ? v : fallback;
  };
  const settingNum = (k, d) => {
    const v = parseFloat(getSetting(k));
    return Number.isFinite(v) ? v : d;
  };

  // إحماء الإرسال (whatsapp-service.js:126) — نفس الحساب، بلا عامل إرسال.
  function warmupState() {
    const configured = settingNum('whatsappDailyCap', 50);
    const enabled = getSetting('whatsappWarmupEnabled', '1') === '1';
    const startStr = getSetting('whatsappWarmupStartDate', null);
    if (!enabled || !startStr) {
      return { enabled, active: false, day: 0, days: WARMUP_DAYS, configured, cap: configured };
    }
    const startMs = new Date(startStr).getTime();
    if (!Number.isFinite(startMs)) {
      return { enabled, active: false, day: 0, days: WARMUP_DAYS, configured, cap: configured };
    }
    const day = Math.floor((Date.now() - startMs) / 86400000);
    if (!Number.isFinite(day) || day >= WARMUP_DAYS) {
      return { enabled, active: false, day, days: WARMUP_DAYS, configured, cap: configured };
    }
    const ramp = Math.round(WARMUP_DAY1 * Math.pow(1.6, Math.max(0, day)));
    const cap = Math.min(configured, ramp);
    return { enabled, active: cap < configured, day, days: WARMUP_DAYS, configured, cap };
  }

  let pendingCount = 0;
  let sentToday = 0;
  try {
    pendingCount = db.prepare("SELECT COUNT(*) c FROM whatsapp_send_queue WHERE status='pending'").get().c;
    sentToday = db.prepare(
      "SELECT COUNT(*) c FROM whatsapp_send_log WHERE status='sent' AND date(created_at)=date('now','localtime')"
    ).get().c;
  } catch (_e) { /* جداول الطابور غائبة = صفر، كما عندهم */ }

  const enabled = getSetting('whatsappEnabled', '0') === '1';
  const warmup = warmupState();
  return {
    status: 'disconnected',
    qr: null,
    number: null,
    paused: false,
    enabled,
    riskAccepted: getSetting('whatsappRiskAccepted', '0') === '1',
    mode: getSetting('whatsappMode', 'inbound_first'),
    autoSend: getSetting('whatsappAutoSend', '0') === '1',
    keyword: getSetting('whatsappKeyword', 'فاتورة'),
    // الافتراضي المزروع عندهم في قاعدة طازة (db/schema.js waDefaults)؛
    // قيمة فارغة صريحة من المستخدم تبقى فارغة.
    footerText: getSetting('whatsappFooterText', 'شكراً لتعاملكم معنا — لأي استفسار رد علينا هنا 🙏'),
    invoiceFormat: getSetting('whatsappInvoiceFormat', 'pdf') === 'image' ? 'image' : 'pdf',
    pendingCount,
    sentToday,
    dailyCap: warmup.cap,
    configuredCap: warmup.configured,
    warmup,
    // عامل الإرسال عندهم يكتب السبب كل دورة؛ بلا عامل، السبب يُحسب هنا
    // بنفس ترتيب فحوصهم (غير مفعّلة ← غير متصل) ولا يُترك null كاذبًا.
    workerSkip: pendingCount > 0
      ? (enabled ? 'غير متصل (disconnected)' : 'الخدمة غير مفعّلة')
      : null,
    ok: true,
    connected: false,
  };
}

module.exports = { waStatus };
