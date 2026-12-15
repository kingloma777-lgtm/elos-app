// main/whatsapp-service.js — خدمة واتساب (Baileys) لإرسال الفواتير من رقم صاحب المحل
//
// التصميم: singleton في الـ main process. الربط بـ QR (نفس UX ربط الموبايل)،
// بيانات الجلسة في userData/wa-auth. الإرسال كله بيمر على طابور SQLite
// (whatsapp_send_queue) وworker تسلسلي واحد — مفيش إرسال مباشر من أي مكان تاني.
//
// طبقات تقليل خطر الحظر (كلها مدمجة هنا — مش معتمدين على wrapper خارجي؛
// baileys-antiban بنستخدم منه classifyDisconnect فقط لأن الـ wrapper بتاعه
// بيتعارض مع Baileys 7):
//   1) inbound-first: العميل يبعت كلمة "فاتورة" والسيستم يرد — الرد على وارد
//      أأمن بكتير من الإرسال البارد (whatsapp_inbound_pending).
//   2) warm-up ramp: سقف يومي متدرج أول 7 أيام (whatsappWarmupStartDate).
//   3) نافذة ساعات عمل + سقف يومي + تأخير عشوائي (jitter) بين الرسائل.
//   4) circuit breaker: فشل متتالي → إيقاف تلقائي + إشعار الواجهة.
//   5) reply-rate guard (اختياري، مقفول افتراضياً): إيقاف من لا يرد بعد N رسائل.
// Baileys 7 حزمة ESM-only — عشان كده الاستيراد dynamic import جوه start().

const path = require('path');
const fs = require('fs');

let deps = null;            // { app, BrowserWindow, getDb, safeLog, safeError }
let sock = null;            // wrapped Baileys socket
let saveCredsFn = null;
let baileysMod = null;      // cached ESM module
let antibanMod = null;
let status = 'disconnected'; // disconnected | waiting_qr | connecting | connected | logged_out
let qrDataUrl = null;
let connectedNumber = null;
let paused = false;          // kill switch (in-memory, فوري)
let stopping = false;
let reconnectAttempts = 0;
let consecutiveFailures = 0;
let workerTimer = null;
let starting = false;

const CIRCUIT_BREAKER_LIMIT = 3;     // فشل إرسال متتالي → إيقاف
const MAX_SEND_ATTEMPTS = 5;
const WARMUP_DAYS = 7;
const WARMUP_DAY1 = 10;

function log(...a)  { try { (deps?.safeLog  || console.log)('[WA]', ...a); } catch (_) {} }
function logErr(...a) { try { (deps?.safeError || console.error)('[WA]', ...a); } catch (_) {} }

// ───────────────────────────── Settings helpers ─────────────────────────────
// الإعدادات بقى ليها نطاق (شركة/فرع) من Migration 139 — بنستخدم الأدوات
// المشتركة في db/context عشان يبقى فيه نسخة واحدة من المنطق.
// (`whatsappConnectedNumber` تحديداً **إعداد فرع**: جلسة الواتساب عايشة على
//  جهاز واحد، فكل فرع ممكن يبقى له رقمه.)
const _ctx = require('../db/context');
const ElosCountry = require('../renderer/js/country.js');
// 💸 تذكير المديونية: المبلغ وكشف الحساب بيتبنوا لحظة الإرسال (renderAtSend) — مش وقت الإضافة
const debtReminder = require('../db/debt-reminder');
function getSetting(key, fallback = null) {
  const v = _ctx.readSetting(key, deps.getDb());
  return v != null ? v : fallback;
}
function setSetting(key, value) {
  _ctx.writeSetting(key, String(value), 'whatsapp', null, deps.getDb());
}
const settingNum = (k, d) => { const v = parseFloat(getSetting(k)); return Number.isFinite(v) ? v : d; };
const isEnabled = () => getSetting('whatsappEnabled', '0') === '1' && getSetting('whatsappRiskAccepted', '0') === '1';

// ─────────────────────────── Phone normalization ───────────────────────────
// حسب دولة المحل (renderer/js/country.js) — نفس دالة الواجهة و db.js.
// الدولة من الإعداد `country`، ولو مش متسجّل من العملة (سلوك مصر/السعودية القديم).
function currentCountry() {
  try { return ElosCountry.get({ country: getSetting('country', ''), currency: getSetting('currency', '') }); }
  catch (_) { return ElosCountry.get('EG'); }
}

function normalizePhone(raw) {
  const r = ElosCountry.normalizePhone(raw, currentCountry());
  return { ok: r.ok, e164: r.e164 };
}
// alias للتوافق
const normalizeEgyptPhone = normalizePhone;

// ───────────────────────────── Status broadcast ─────────────────────────────
function broadcast() {
  if (!deps) return;
  const payload = getStatus();
  try {
    for (const w of deps.BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('wa:status-update', payload);
    }
  } catch (_) {}
}

function getStatus() {
  let pendingCount = 0, sentToday = 0;
  try {
    const db = deps.getDb();
    pendingCount = db.prepare("SELECT COUNT(*) c FROM whatsapp_send_queue WHERE status='pending'").get().c;
    sentToday = db.prepare(
      "SELECT COUNT(*) c FROM whatsapp_send_log WHERE status='sent' AND date(created_at)=date('now','localtime')"
    ).get().c;
  } catch (_) {}
  return {
    status, qr: qrDataUrl, number: connectedNumber, paused,
    enabled: getSetting('whatsappEnabled', '0') === '1',
    riskAccepted: getSetting('whatsappRiskAccepted', '0') === '1',
    mode: getSetting('whatsappMode', 'inbound_first'),
    autoSend: getSetting('whatsappAutoSend', '0') === '1',
    keyword: getSetting('whatsappKeyword', 'فاتورة'),
    footerText: getSetting('whatsappFooterText', ''),
    invoiceFormat: getSetting('whatsappInvoiceFormat', 'pdf') === 'image' ? 'image' : 'pdf',
    pendingCount, sentToday,
    dailyCap: warmupState().cap,
    configuredCap: warmupState().configured,
    warmup: warmupState(),
    workerSkip: (pendingCount > 0 ? workerSkipReason : null)
  };
}

// ⚠️ الإحماء كان **خفي**: المستخدم يحط السقف 50، والسيستم يوقف عند 10
// ويقول «تم بلوغ السقف اليومي» — من غير ما حد يقوله إن فيه تدرّج أصلاً.
// شكوى متكررة: «رفعته لـ50 وبرضه بيقف عند 10».
//
// التدرّج نفسه حماية حقيقية (رقم جديد بيبعت 50 رسالة في أول يوم = بلاغ
// حظر)، فما اتشالش — بس بقى:
//   • ظاهر: الحالة بتقول «إحماء — اليوم ٢ من ٧» والسقف الكامل جنبه.
//   • اختياري: `whatsappWarmupEnabled` يقدر يقفله صاحب الرقم وهو عارف.
//
// بيرجّع تفاصيل كاملة عشان الواجهة تشرح، و`effectiveDailyCap()` فضلت
// بترجّع رقم للكود اللي بيقارن بيه.
function warmupState() {
  const configured = settingNum('whatsappDailyCap', 50);
  const enabled = getSetting('whatsappWarmupEnabled', '1') === '1';
  const startStr = getSetting('whatsappWarmupStartDate', null);
  if (!enabled || !startStr) {
    return { enabled, active: false, day: 0, days: WARMUP_DAYS, configured, cap: configured };
  }
  // ⚠️ تاريخ بداية باظ كان بيخلي day = NaN، و`sentToday >= NaN` دايماً
  //    false — يعني **السقف اليومي بيختفي خالص** والإرسال مايقفش. أي
  //    حاجة مش رقم هنا معناها «مفيش إحماء»، مش «مفيش سقف».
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
  // التدرّج مش «فعّال» إلا لو هو اللي بيقيّد فعلاً — سقف 8 مع تدرّج 10
  // مايتقالش عليه إحماء، الرقم بتاع المستخدم هو اللي واقف.
  return { enabled, active: cap < configured, day, days: WARMUP_DAYS, configured, cap };
}

function effectiveDailyCap() {
  return warmupState().cap;
}

function withinSendWindow() {
  const h = new Date().getHours();
  const start = settingNum('whatsappSendWindowStart', 0);
  const end = settingNum('whatsappSendWindowEnd', 24);
  if (start === end) return true;          // نفس القيمة = طول اليوم (24/7)
  if (end >= 24) return h >= start;         // "24" = من start لآخر اليوم
  return start <= end ? (h >= start && h < end) : (h >= start || h < end);
}

// ───────────────────────────── Connection lifecycle ─────────────────────────────
function authDir() { return path.join(deps.app.getPath('userData'), 'wa-auth'); }

// ───────────────────── WhatsApp protocol version resolver ─────────────────────
// ⚠️ درس 17 أغسطس 2026: كل العملاء فجأة مابقاش الـ QR يظهر — الاتصال بيتقفل بـ
// 405 "Connection Failure" قبل ما واتساب يبعت الـ QR أصلاً. السبب: واتساب رفع
// نسخة البروتوكول بتاعته وبقى يرفض النسخ القديمة.
//
// و`fetchLatestBaileysVersion()` بتاعة Baileys مش بتحل المشكلة لأنها بتجيب الرقم
// بـ scraping لـ raw.githubusercontent.com — **الدومين ده محجوب من مصر ومن الـ VPS**
// (اتأكدنا: timeout من الاتنين)، فبترجّع النسخة المدفونة في المكتبة (قديمة) من غير
// ما ترمي استثناء. يعني التطبيق كان بيستخدم نسخة ميتة وهو فاكر نفسه بيجيب الأحدث.
//
// الحل: نجيب الرقم من `web.whatsapp.com/sw.js` (نفس منطق fetchLatestWaWebVersion)
// — دومين واتساب نفسه، شغال من كل مكان — ونكاش آخر رقم نجح في الإعدادات عشان
// العميل اللي نتّه ضعيف/مقفول ميقفش.
const WA_VERSION_TTL_MS = 6 * 60 * 60 * 1000; // 6 ساعات

async function fetchWaWebRevision() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000); // من غير مهلة الطلب ممكن يعلّق للأبد
  try {
    const res = await fetch('https://web.whatsapp.com/sw.js', {
      method: 'GET',
      signal: ctrl.signal,
      headers: {
        'sec-fetch-site': 'none',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      }
    });
    if (!res.ok) throw new Error('sw.js HTTP ' + res.status);
    const m = (await res.text()).match(/\\?"client_revision\\?":\s*(\d+)/);
    if (!m) throw new Error('client_revision غير موجود في sw.js');
    return [2, 3000, parseInt(m[1], 10)];
  } finally { clearTimeout(t); }
}

// الترتيب: كاش صالح → sw.js → GitHub (لو مش محجوب) → كاش قديم → مدفون في المكتبة
async function resolveWaVersion() {
  const cachedRaw = getSetting('whatsappWaVersion', null);
  const cachedAt = Date.parse(getSetting('whatsappWaVersionAt', '') || '');
  const cached = (() => {
    const p = String(cachedRaw || '').split('.').map(Number);
    return (p.length === 3 && p.every(Number.isFinite)) ? p : null;
  })();

  if (cached && Number.isFinite(cachedAt) && (Date.now() - cachedAt) < WA_VERSION_TTL_MS) {
    log('WA version من الكاش', JSON.stringify(cached));
    return cached;
  }

  try {
    const v = await fetchWaWebRevision();
    setSetting('whatsappWaVersion', v.join('.'));
    setSetting('whatsappWaVersionAt', new Date().toISOString());
    log('WA version من sw.js', JSON.stringify(v));
    return v;
  } catch (e) { logErr('sw.js version fetch فشل:', e.message); }

  try {
    const v = await baileysMod.fetchLatestBaileysVersion();
    if (v && v.isLatest && Array.isArray(v.version)) {
      setSetting('whatsappWaVersion', v.version.join('.'));
      setSetting('whatsappWaVersionAt', new Date().toISOString());
      log('WA version من GitHub', JSON.stringify(v.version));
      return v.version;
    }
  } catch (e) { logErr('fetchLatestBaileysVersion فشل:', e.message); }

  if (cached) { log('WA version: كاش قديم (مفيش نت)', JSON.stringify(cached)); return cached; }
  logErr('مفيش أي مصدر لنسخة واتساب — هنستخدم المدفونة في المكتبة (احتمال 405)');
  return undefined;
}

async function start() {
  if (starting || stopping) return;
  if (sock && (status === 'connected' || status === 'connecting' || status === 'waiting_qr')) return;
  starting = true;
  try {
    status = 'connecting'; qrDataUrl = null; broadcast();

    if (!baileysMod) baileysMod = await import('@whiskeysockets/baileys');
    if (!antibanMod) antibanMod = await import('baileys-antiban');
    const pino = require('pino');
    const makeWASocket = baileysMod.default || baileysMod.makeWASocket;
    const { useMultiFileAuthState, DisconnectReason, Browsers } = baileysMod;

    const { state, saveCreds } = await useMultiFileAuthState(authDir());
    saveCredsFn = saveCreds;

    // مهم للربط: لازم نجيب أحدث نسخة بروتوكول واتساب — بدونها الـ pairing بيفشل
    // بـ 405 قبل ما الـ QR يظهر أصلاً (شوف resolveWaVersion فوق).
    // وهوية متصفح ثابتة عشان الجلسة تفضل مربوطة.
    let waVersion;
    try {
      waVersion = await resolveWaVersion();
    } catch (e) {
      logErr('resolveWaVersion failed:', e.message);
    }

    const raw = makeWASocket({
      auth: state,
      version: waVersion, // undefined → Baileys يستخدم الافتراضي (أقل موثوقية)
      browser: Browsers.appropriate('ELOS Accounting'),
      logger: pino({ level: 'silent' }),
      syncFullHistory: false,
      markOnlineOnConnect: false,
      qrTimeout: 60000,
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 15000,
    });

    // ملاحظة: مكتبة baileys-antiban كانت بتلفّ sendMessage لكن الـ wrapper بتاعها
    // بيتعارض مع Baileys 7 (rc) وبيرمي "circuitBreaker undefined". فبنستخدم الـ socket
    // الخام مباشرة — وكل إجراءات الحماية معمولة عندنا في الـ worker (warm-up ramp،
    // jitter، سقف يومي، ساعات العمل، circuit breaker، reply-rate guard، inbound-first).
    // بنكتفي من المكتبة بـ classifyDisconnect (دالة نقية آمنة).
    sock = raw;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        try {
          const qrcode = require('qrcode');
          qrDataUrl = await qrcode.toDataURL(qr, { margin: 1, width: 280 });
        } catch (e) { qrDataUrl = null; logErr('QR encode failed:', e.message); }
        status = 'waiting_qr'; broadcast();
      }
      if (connection === 'open') {
        status = 'connected'; qrDataUrl = null; reconnectAttempts = 0;
        try { connectedNumber = (sock.user?.id || '').split(':')[0].split('@')[0] || null; } catch (_) {}
        // أول اتصال ناجح = بداية الـ warm-up (لو مش مسجّلة)
        if (!getSetting('whatsappWarmupStartDate', null)) {
          setSetting('whatsappWarmupStartDate', new Date().toISOString());
        }
        // نحفظ الرقم المتصل في الإعدادات — الأجهزة الفرعية بتقراه من السيرفر (wa-status)
        try { setSetting('whatsappConnectedNumber', connectedNumber || ''); } catch (_) {}
        log('connected as', connectedNumber);
        logSystem('open', 'تم الربط: ' + (connectedNumber || ''));
        broadcast();
      }
      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        const reason = lastDisconnect?.error?.message || '';
        const loggedOut = code === DisconnectReason.loggedOut; // 401 فقط
        const replaced = code === DisconnectReason.connectionReplaced; // 440: جلسة تانية فتحت
        sock = null;
        logSystem('close', `code=${code} reason=${reason}`);
        if (stopping) { status = 'disconnected'; broadcast(); return; }

        if (loggedOut) {
          log('logged out (401) — clearing auth, re-pair needed');
          status = 'logged_out'; connectedNumber = null;
          try { setSetting('whatsappConnectedNumber', ''); } catch (_) {}
          try { fs.rmSync(authDir(), { recursive: true, force: true }); } catch (_) {}
          broadcast();
          return;
        }
        if (replaced) {
          // جلسة تانية اتفتحت على نفس الرقم — منوقفش عشان ميحصلش تخبيط
          log('connection replaced (440) — another session took over; stopping');
          status = 'disconnected'; broadcast();
          return;
        }

        // 405 = واتساب رفض نسخة البروتوكول (الغالب إنه رفعها من ناحيته). بنبطّل
        // الكاش فوراً عشان المحاولة الجاية تجيب الرقم الجديد من sw.js بدل ما نفضل
        // ندور على نفس النسخة الميتة — ده اللي بيخلي التطبيق يشفي نفسه من غير تحديث.
        if (code === 405) {
          try { setSetting('whatsappWaVersionAt', ''); } catch (_) {}
          log('405 — تم تفريغ كاش نسخة واتساب، هنجيب الأحدث في المحاولة الجاية');
        }

        // 515 (restartRequired) بعد مسح الـ QR = خطوة طبيعية لازمة لإكمال الربط —
        // نعيد الاتصال فوراً (بدون backoff) وإلا التليفون هيقول "Couldn't log in".
        const isRestart = code === DisconnectReason.restartRequired; // 515
        status = 'connecting'; broadcast();
        let backoff = isRestart ? 300 : Math.min(60000, 3000 * Math.pow(2, reconnectAttempts++));
        if (!isRestart) {
          try {
            const cls = antibanMod.classifyDisconnect && antibanMod.classifyDisconnect(code);
            if (cls && cls.backoffMs) backoff = cls.backoffMs;
            if (cls && cls.shouldReconnect === false) { status = 'disconnected'; broadcast(); return; }
          } catch (_) {}
        }
        log('connection closed (code', code + '), reconnecting in', backoff, 'ms');
        setTimeout(() => { if (!stopping) start().catch(e => logErr('reconnect failed:', e.message)); }, backoff);
      }
    });

    // الرسائل الواردة: reply-rate stats + وضع inbound-first (كلمة "فاتورة")
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const m of messages || []) {
        try { handleIncoming(m); } catch (e) { logErr('incoming handler error:', e.message); }
      }
    });
  } catch (e) {
    logErr('start failed:', e.message);
    status = 'disconnected'; broadcast();
  } finally {
    starting = false;
  }
}

async function logout() {
  stopping = true;
  try { if (sock) await sock.logout().catch(() => {}); } catch (_) {}
  sock = null; connectedNumber = null; qrDataUrl = null;
  try { setSetting('whatsappConnectedNumber', ''); } catch (_) {}
  try { fs.rmSync(authDir(), { recursive: true, force: true }); } catch (_) {}
  status = 'disconnected';
  stopping = false;
  broadcast();
}

function stop() {
  stopping = true;
  if (workerTimer) { clearTimeout(workerTimer); workerTimer = null; }
  try { if (sock) sock.end?.(new Error('app quit')); } catch (_) {}
  sock = null;
}

function setPaused(v) { paused = !!v; broadcast(); return paused; }

// ───────────────────────────── Incoming messages ─────────────────────────────
function extractText(m) {
  const msg = m.message || {};
  return msg.conversation
    || msg.extendedTextMessage?.text
    || msg.ephemeralMessage?.message?.conversation
    || msg.ephemeralMessage?.message?.extendedTextMessage?.text
    || '';
}

function jidToPhone(jid) { return String(jid || '').split('@')[0].split(':')[0].replace(/\D+/g, ''); }

function handleIncoming(m) {
  if (!m.key || m.key.fromMe) return;
  let jid = m.key.remoteJid || '';
  // ✅ FIX (الحلقة الناقصة في inbound-first): واتساب بقى يبعت رسائل بعض الأرقام
  // بمعرّف خصوصية مخفي @lid بدل الرقم — والرقم الحقيقي بييجي في remoteJidAlt/senderPn.
  // من غير التحويل ده، كلمة "فاتورة" من العميل كانت بتتطنش تماماً (مفيش رد).
  if (jid.endsWith('@lid')) {
    const alt = String(m.key.remoteJidAlt || m.key.senderPn || m.key.participantAlt || '');
    if (alt.endsWith('@s.whatsapp.net')) {
      jid = alt;
    } else if (/^\d{10,15}(:\d+)?$/.test(alt.split('@')[0]) && alt) {
      jid = alt.split('@')[0] + '@s.whatsapp.net';
    } else {
      log('inbound from @lid without alt phone — ignored:', jid);
      return;
    }
  }
  if (!jid.endsWith('@s.whatsapp.net')) return; // نتجاهل الجروبات والحالات
  const phone = jidToPhone(jid);
  if (!phone) return;
  const db = deps.getDb();

  // reply-rate guard: أي رسالة واردة بتتحسب رد لجهة الاتصال دي.
  // بنسجّل في السجل المرئي فقط لو الجهة دي كنا بعتنالها قبل كده — ده رقم صاحب
  // المحل الشخصي، ومن غير الشرط ده كل محادثاته الشخصية هتغرق السجل.
  const prevStats = db.prepare('SELECT sends FROM whatsapp_contact_stats WHERE phone_e164 = ?').get(phone);
  db.prepare(`
    INSERT INTO whatsapp_contact_stats(phone_e164, sends, replies, last_reply_at)
    VALUES (?, 0, 1, datetime('now','localtime'))
    ON CONFLICT(phone_e164) DO UPDATE SET replies = replies + 1, last_reply_at = datetime('now','localtime')
  `).run(phone);
  if (prevStats && prevStats.sends > 0) logSystem('reply', 'رد من ' + phone);

  // وضع inbound-first: كلمة مفتاحية → رد بالفاتورة المعلّقة
  if (getSetting('whatsappMode', 'inbound_first') !== 'inbound_first') return;
  const text = String(extractText(m) || '').trim();
  if (!text) return;
  const keyword = getSetting('whatsappKeyword', 'فاتورة');
  // مطابقة مرنة: "فاتورة"، "فاتوره"، "الفاتورة"...
  const normalized = text.replace(/[ة]/g, 'ه'); // ة → ه
  const kw = keyword.replace(/[ة]/g, 'ه');
  if (!normalized.includes(kw) && !normalized.toLowerCase().includes('invoice')) return;

  // أحدث فاتورة معلّقة للرقم ده (غير منتهية)
  const row = db.prepare(`
    SELECT * FROM whatsapp_inbound_pending
    WHERE phone_e164 = ? AND status = 'pending' AND datetime(expires_at) > datetime('now','localtime')
    ORDER BY id DESC LIMIT 1
  `).get(phone);
  if (!row) {
    // 🔎 تشخيص: الكلمة وصلت لكن مفيش فاتورة معلّقة للرقم ده — نسجّلها في السجل
    // المرئي عشان صاحب المحل يعرف إن المشكلة في المطابقة/التسجيل مش في الاستقبال
    logSystem('inbound_no_match', 'كلمة "' + keyword + '" وصلت من ' + phone + ' لكن مفيش فاتورة معلّقة للرقم ده');
    log('inbound keyword from', phone, '— no pending invoice found');
    return;
  }

  db.prepare("UPDATE whatsapp_inbound_pending SET status='queued' WHERE id = ?").run(row.id);
  db.prepare(`
    INSERT INTO whatsapp_send_queue(sale_id, invoice_number, phone_raw, phone_e164, customer_name, message_text, receipt_html, origin)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'inbound_reply')
  `).run(row.sale_id, row.invoice_number, phone, phone, row.customer_name, row.message_text, row.receipt_html);
  log('inbound keyword matched — invoice queued for', phone);
  broadcast();
  scheduleWorker(1500); // الرد على وارد — تأخير بسيط طبيعي
}

// ───────────────────────────── Enqueue API ─────────────────────────────
// mode: 'outbound' → طابور إرسال مباشر | 'inbound' → انتظار كلمة العميل
function enqueueInvoice({ saleId, invoiceNumber, phone, customerName, messageText, receiptHtml, mode }) {
  const db = deps.getDb();
  const norm = normalizeEgyptPhone(phone);
  const useMode = mode || (getSetting('whatsappMode', 'inbound_first') === 'inbound_first' ? 'inbound' : 'outbound');

  if (useMode === 'inbound') {
    // مفيش رقم؟ برضه بنسجّل — العميل ممكن يبعت من أي رقم لكن ساعتها مش هنلاقيه؛
    // فالرقم مطلوب هنا برضه للمطابقة.
    if (!norm.ok) return { success: false, error: 'رقم الهاتف غير صالح', code: 'bad_phone' };
    db.prepare(`
      INSERT INTO whatsapp_inbound_pending(sale_id, invoice_number, phone_e164, customer_name, message_text, receipt_html, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now','localtime','+72 hours'))
    `).run(saleId || null, invoiceNumber || null, norm.e164, customerName || null, messageText || '', receiptHtml || null);
    return { success: true, mode: 'inbound', phone: norm.e164 };
  }

  if (!norm.ok) {
    db.prepare(`
      INSERT INTO whatsapp_send_queue(sale_id, invoice_number, phone_raw, phone_e164, customer_name, message_text, receipt_html, status, last_error, origin)
      VALUES (?, ?, ?, NULL, ?, ?, ?, 'bad_phone', 'رقم غير صالح', 'outbound')
    `).run(saleId || null, invoiceNumber || null, String(phone || ''), customerName || null, messageText || '', receiptHtml || null);
    return { success: false, error: 'رقم الهاتف غير صالح', code: 'bad_phone' };
  }

  db.prepare(`
    INSERT INTO whatsapp_send_queue(sale_id, invoice_number, phone_raw, phone_e164, customer_name, message_text, receipt_html, origin)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'outbound')
  `).run(saleId || null, invoiceNumber || null, String(phone || ''), norm.e164, customerName || null, messageText || '', receiptHtml || null);
  broadcast();
  scheduleWorker(500);
  return { success: true, mode: 'outbound', phone: norm.e164 };
}

// ───────────────────────────── PDF rendering ─────────────────────────────
// نفس نمط pdf:export-html: ملف مؤقت → نافذة مخفية → printToPDF.
// الحراري: 80mm عرض (3.15in) بارتفاع A4 — شريط إيصال طبيعي على الموبايل.
// فاتورة A4 (data-elos-paper="a4" — نفس علامة window.isA4InvoiceHTML في
// receipt-builder.js): صفحة A4 حقيقية. قبل كده كانت بتتطبع على شريط الـ80mm
// فتطلع متصغّرة لتلت عرضها.
function isA4InvoiceHtml(html) {
  return typeof html === 'string' && /data-elos-paper=["']a4["']/.test(html);
}
// الإيصال الحراري فيه margin-top:-15px (تظبيط لإزاحة الطابعة) بيقص أول سطر (اسم
// المحل) في الـPDF/الصورة — بنلغيه في الرسم بس (الطباعة مالهاش دعوة بالمسار ده)
const THERMAL_TOP_FIX_CSS = 'body{margin-top:0!important}';
async function renderHtmlToPdfBuffer(html) {
  const { BrowserWindow, app } = deps;
  const a4 = isA4InvoiceHtml(html);
  let tmpFile = null, win = null;
  try {
    tmpFile = path.join(app.getPath('temp'), `elos-wa-${Date.now()}-${Math.floor(Math.random() * 1e6)}.html`);
    fs.writeFileSync(tmpFile, html, 'utf-8');
    win = new BrowserWindow({
      show: false, width: a4 ? 900 : 480, height: 900,
      webPreferences: { nodeIntegration: false, contextIsolation: true }
    });
    await win.loadFile(tmpFile);
    if (!a4) await win.webContents.insertCSS(THERMAL_TOP_FIX_CSS);
    await new Promise(r => setTimeout(r, 500)); // مهلة رسم اللوجو/الباركود/الخطوط
    const pdf = await win.webContents.printToPDF(a4 ? {
      // .a4 نفسها عرضها 210mm وجواها هوامش 11–12mm (A4Invoice.css) فالصفحة من غير هوامش زيادة
      pageSize: 'A4',
      printBackground: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 }
    } : {
      pageSize: { width: 3.15, height: 11.69 }, // 80mm × ارتفاع A4 (بوصة)
      printBackground: true,
      margins: { top: 0.1, bottom: 0.1, left: 0.05, right: 0.05 }
    });
    return pdf;
  } finally {
    if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch (_) {} }
    if (win && !win.isDestroyed()) win.close();
  }
}

// 🖼️ الفاتورة كصورة (whatsappInvoiceFormat = image) — عملاء كتير مابيفتحوش PDF على
//    الموبايل. نفس الـHTML في نافذة مخفية بعرض الإيصال، بزوم ×2 عشان النص يبقى حاد،
//    والارتفاع بيتقاس من المحتوى، وبعدين capturePage → JPEG.
const IMG_CSS_WIDTH = 400;   // عرض الإيصال بالـCSS px (80mm ≈ 302px + هوامش)
const IMG_ZOOM = 2;
// فاتورة A4: .a4 عرضها 210mm ≈ 794px — على عرض الـ400 كانت بتتقص من الجنب.
// زوم 1.5 → صورة ≈1200px عرض (حادة ومش عملاقة على الموبايل)
const IMG_A4_CSS_WIDTH = 800;
const IMG_A4_ZOOM = 1.5;
const IMG_MAX_CSS_HEIGHT = 6000; // فاتورة طويلة جداً بتتقص هنا بدل صورة عملاقة
async function renderHtmlToImageBuffer(html) {
  const { BrowserWindow, app } = deps;
  const a4 = isA4InvoiceHtml(html);
  const cssW = a4 ? IMG_A4_CSS_WIDTH : IMG_CSS_WIDTH;
  const zoom = a4 ? IMG_A4_ZOOM : IMG_ZOOM;
  let tmpFile = null, win = null;
  try {
    tmpFile = path.join(app.getPath('temp'), `elos-wa-${Date.now()}-${Math.floor(Math.random() * 1e6)}.html`);
    fs.writeFileSync(tmpFile, html, 'utf-8');
    win = new BrowserWindow({
      show: false, width: Math.round(cssW * zoom), height: 900, useContentSize: true,
      enableLargerThanScreen: true, backgroundColor: '#ffffff',
      webPreferences: { nodeIntegration: false, contextIsolation: true, zoomFactor: zoom }
    });
    await win.loadFile(tmpFile);
    // الإيصال الحراري فيه margin-top:-15px (تظبيط للطابعة) بيقص اسم المحل في
    // الصورة — بنلغيه هنا بس + هامش أبيض صغير حوالين الفاتورة
    await win.webContents.insertCSS('html{background:#fff}body{margin-top:0!important;padding-top:10px!important;padding-bottom:10px!important}');
    await new Promise(r => setTimeout(r, 500)); // مهلة رسم اللوجو/الباركود/الخطوط
    // الارتفاع من **المحتوى** نفسه — scrollHeight بيرجّع ارتفاع النافذة لو المحتوى أقصر
    const h = await win.webContents.executeJavaScript(`(() => {
      const rg = document.createRange(); rg.selectNodeContents(document.body);
      return Math.ceil(rg.getBoundingClientRect().bottom + window.scrollY + 12);
    })()`);
    const cssH = Math.min(Math.max(200, Number(h) || 900), IMG_MAX_CSS_HEIGHT);
    win.setContentSize(Math.round(cssW * zoom), Math.round(cssH * zoom));
    await new Promise(r => setTimeout(r, 300));
    const img = await win.webContents.capturePage();
    if (!img || img.isEmpty()) throw new Error('الصورة طلعت فاضية');
    return img.toJPEG(90);
  } finally {
    if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch (_) {} }
    if (win && !win.isDestroyed()) win.close();
  }
}

// ───────────────────────── Marketing campaign pump ─────────────────────────
// بتحقن رسالة حملة واحدة في الطابور لما يكون فاضي، بمباعدة زمنية محسوبة
// (ساعات نافذة الإرسال ÷ الحد اليومي للحملة) — فالرسائل بتتوزع بانتظام على
// اليوم بدل ما تنضرب ورا بعض وتعرّض الرقم للحظر. الرسالة بعد كده بتمشي في
// مسار الإرسال العادي بكل ضماناته (jitter/سقف/circuit-breaker/سجلات).

// مزامنة حالات المستلمين من نتائج الطابور (منطق مطابق لنسخة db.js في route القائمة)
function syncCampaignStatuses(db) {
  db.prepare(`UPDATE whatsapp_campaign_recipients SET status='sent',
      sent_at=(SELECT q.sent_at FROM whatsapp_send_queue q WHERE q.id=queue_id)
    WHERE status='queued' AND queue_id IN (SELECT id FROM whatsapp_send_queue WHERE status='sent')`).run();
  db.prepare(`UPDATE whatsapp_campaign_recipients SET status='no_whatsapp', last_error='الرقم غير مسجل على واتساب'
    WHERE status='queued' AND queue_id IN (SELECT id FROM whatsapp_send_queue WHERE status='no_whatsapp')`).run();
  db.prepare(`UPDATE whatsapp_campaign_recipients SET status='failed',
      last_error=(SELECT q.last_error FROM whatsapp_send_queue q WHERE q.id=queue_id)
    WHERE status='queued' AND queue_id IN (SELECT id FROM whatsapp_send_queue WHERE status IN ('failed','bad_phone'))`).run();
  // last_error بيتنقل كمان: «اتلغت: العميل سدد» (تذكير المديونية) لازم تبان على المستلم
  db.prepare(`UPDATE whatsapp_campaign_recipients SET status='cancelled',
      last_error=COALESCE((SELECT q.last_error FROM whatsapp_send_queue q WHERE q.id=queue_id), last_error)
    WHERE status='queued' AND queue_id IN (SELECT id FROM whatsapp_send_queue WHERE status='cancelled')`).run();
  db.prepare(`UPDATE whatsapp_campaigns SET status='completed', completed_at=datetime('now','localtime')
    WHERE status='active' AND id NOT IN (
      SELECT DISTINCT campaign_id FROM whatsapp_campaign_recipients WHERE status IN ('pending','queued'))`).run();
}

// 💸 حملة تذكير مديونية: المستلم بيدخل الطابور بـorigin='debt_reminder' و render_json
//    (القالب + الإرفاق) من غير نص — الـworker بيبني النص والكشف لحظة الإرسال.
//    اللي سدد قبل ما ييجي دوره بيتلغي هنا على طول (مايضيّعش فترة مباعدة).
//    بترجّع true لو حطت رسالة في الطابور.
function pumpDebtRecipient(db, c) {
  let opts = {};
  try { opts = JSON.parse(c.options_json || '{}') || {}; } catch (_) { opts = {}; }
  const renderJson = JSON.stringify({ template: c.message_template, attach_statement: opts.attach_statement !== false });
  for (let guard = 0; guard < 25; guard++) {
    const r = db.prepare(`SELECT * FROM whatsapp_campaign_recipients
      WHERE campaign_id=? AND status='pending' ORDER BY id ASC LIMIT 1`).get(c.id);
    if (!r) return false;
    const pre = r.client_id ? debtReminder.precheck(db, r.client_id, { joinedAt: r.created_at }) : { ok: false, reason: 'اتلغت: الرسالة مش مربوطة بعميل' };
    if (!pre.ok) {
      db.prepare(`UPDATE whatsapp_campaign_recipients SET status='cancelled', last_error=? WHERE id=?`).run(pre.reason, r.id);
      continue;
    }
    const info = db.prepare(`INSERT INTO whatsapp_send_queue
      (phone_raw, phone_e164, customer_name, message_text, origin, campaign_id, campaign_recipient_id, client_id, render_json)
      VALUES (?, ?, ?, '', ?, ?, ?, ?, ?)`)
      .run(pre.phone, pre.phone, pre.name, debtReminder.ORIGIN, c.id, r.id, r.client_id, renderJson);
    db.prepare(`UPDATE whatsapp_campaign_recipients SET status='queued', queue_id=? WHERE id=?`).run(info.lastInsertRowid, r.id);
    db.prepare(`UPDATE whatsapp_campaigns SET last_enqueued_at=datetime('now','localtime') WHERE id=?`).run(c.id);
    log(`💸 تذكير مديونية: العميل ${r.client_id} دخل الطابور`);
    return true;
  }
  return false;
}

function campaignPump(db) {
  let campaigns;
  try {
    syncCampaignStatuses(db);
    campaigns = db.prepare(`SELECT * FROM whatsapp_campaigns WHERE status='active' ORDER BY id ASC`).all();
  } catch (_) {
    return; // الجداول لسه متعملتش (DB قديمة قبل Migration 119)
  }
  if (!campaigns.length) return;

  const winStart = settingNum('whatsappSendWindowStart', 0);
  const winEnd = settingNum('whatsappSendWindowEnd', 24);
  // نفس دلالات withinSendWindow: متساويين = 24 ساعة، نهاية 24 = لآخر اليوم
  const windowHours = (winStart === winEnd) ? 24 : (((winEnd - winStart) + 24) % 24 || 24);

  for (const c of campaigns) {
    // 💸 حملات المديونية: الحد اليومي (debtReminderDailyLimit) على **كل تذكيرات المديونية
    //    اللي اتبعتت النهارده** (كل الحملات + المباشر)، والمباعدة من آخر تذكير دخل الطابور
    //    من أي حملة مديونية — حملة جديدة في نفس اليوم مابتبدأش العدّ من الصفر.
    const isDebt = c.kind === debtReminder.KIND;
    const dailyLimit = isDebt ? debtReminder.dailyLimit(db) : Math.max(1, Number(c.daily_limit) || 20);

    // عدّاد اليوم من الطابور نفسه (مصدر الحقيقة) — مش من عدادات قابلة للتعفن
    const sentTodayForCampaign = isDebt ? debtReminder.sentToday(db) : db.prepare(`SELECT COUNT(*) c FROM whatsapp_send_queue
      WHERE campaign_id=? AND status='sent' AND date(sent_at)=date('now','localtime')`).get(c.id).c;
    if (sentTodayForCampaign >= dailyLimit) continue;

    // المباعدة: توزيع الحد اليومي على ساعات النافذة (بحد أدنى = minDelay)
    const spacingSec = Math.max((windowHours * 3600) / dailyLimit, settingNum('whatsappMinDelaySec', 10));
    const lastEnq = isDebt ? debtReminder.lastCampaignEnqueueAt(db) : c.last_enqueued_at;
    if (lastEnq) {
      const elapsedMs = Date.now() - new Date(String(lastEnq).replace(' ', 'T')).getTime();
      if (Number.isFinite(elapsedMs) && elapsedMs < spacingSec * 1000) continue;
    }

    if (c.kind === debtReminder.KIND) {
      if (pumpDebtRecipient(db, c)) return; // رسالة واحدة لكل tick زي التسويق
      continue;
    }

    const r = db.prepare(`SELECT * FROM whatsapp_campaign_recipients
      WHERE campaign_id=? AND status='pending' ORDER BY id ASC LIMIT 1`).get(c.id);
    if (!r) continue; // مفيش pending — الـ sync فوق بيقفل الحملة لما الـ queued يخلصوا

    // تخصيص الرسالة: {الاسم} → اسم العميل أو "عميلنا العزيز"
    const displayName = (r.display_name || '').trim() || 'عميلنا العزيز';
    const text = String(c.message_template).split('{الاسم}').join(displayName);

    const info = db.prepare(`INSERT INTO whatsapp_send_queue
      (phone_raw, phone_e164, customer_name, message_text, origin, campaign_id, campaign_recipient_id)
      VALUES (?, ?, ?, ?, 'campaign', ?, ?)`)
      .run(r.phone_e164, r.phone_e164, r.display_name || null, text, c.id, r.id);
    db.prepare(`UPDATE whatsapp_campaign_recipients SET status='queued', queue_id=? WHERE id=?`).run(info.lastInsertRowid, r.id);
    db.prepare(`UPDATE whatsapp_campaigns SET last_enqueued_at=datetime('now','localtime') WHERE id=?`).run(c.id);
    log(`📣 حملة "${c.name}": رسالة لـ ${r.phone_e164} دخلت الطابور`);
    return; // رسالة واحدة لكل tick — الدورة الجاية (4 ث) هتلاقيها pending وتبعتها
  }
}

// ───────────────────────────── Send worker ─────────────────────────────
// سبب آخر تخطٍّ للـ worker — بيظهر في سطر الحالة عشان التشخيص
let workerSkipReason = null;

function scheduleWorker(delayMs) {
  if (workerTimer) return; // فيه دورة مجدولة بالفعل
  workerTimer = setTimeout(() => {
    workerTimer = null;
    // مهم: الحلقة لازم تفضل حية حتى لو حصل خطأ غير متوقع — نعيد الجدولة في كل الأحوال
    workerTick().catch(e => { logErr('worker error (loop kept alive):', e.message); scheduleWorker(15000); });
  }, delayMs);
}

function nextDelayMs() {
  const min = settingNum('whatsappMinDelaySec', 10);
  const jitter = settingNum('whatsappJitterSec', 15);
  return Math.round((min + Math.random() * jitter) * 1000);
}

async function workerTick() {
  if (stopping) return;
  const db = deps.getDb();

  // تنظيف المعلّقات المنتهية (inbound-first)
  try {
    db.prepare("UPDATE whatsapp_inbound_pending SET status='expired' WHERE status='pending' AND datetime(expires_at) <= datetime('now','localtime')").run();
  } catch (_) {}

  if (!isEnabled()) { workerSkipReason = 'الخدمة غير مفعّلة'; return scheduleWorker(15000); }
  if (paused) { workerSkipReason = 'الإرسال متوقف مؤقتاً'; return scheduleWorker(15000); }
  if (status !== 'connected' || !sock) { workerSkipReason = 'غير متصل (' + status + ')'; return scheduleWorker(15000); }
  if (!withinSendWindow()) { workerSkipReason = 'خارج ساعات الإرسال'; return scheduleWorker(60000); }

  const sentToday = db.prepare(
    "SELECT COUNT(*) c FROM whatsapp_send_log WHERE status='sent' AND date(created_at)=date('now','localtime')"
  ).get().c;
  {
    const wu = warmupState();
    if (sentToday >= wu.cap) {
      // السبب لازم يفرّق: «سقفك» غير «سقف الإحماء» — الأولانية المستخدم
      // بيحلها بتغيير رقم، والتانية بالانتظار أو بإيقاف التدرّج.
      workerSkipReason = wu.active
        ? `سقف الإحماء النهارده ${wu.cap} رسالة (اليوم ${wu.day + 1} من ${wu.days}) — سقفك ${wu.configured}`
        : `تم بلوغ السقف اليومي (${wu.cap})`;
      return scheduleWorker(10 * 60000);
    }
  }

  let row = db.prepare("SELECT * FROM whatsapp_send_queue WHERE status='pending' ORDER BY id ASC LIMIT 1").get();
  // poll أسرع وهو فاضي — عشان يلقط بسرعة الفواتير اللي بتحطها الأجهزة عبر wa-enqueue
  if (!row) {
    workerSkipReason = null;
    // 📣 مضخة الحملات التسويقية: بتشتغل بس والطابور فاضي (الفواتير أولوية دايماً)،
    // وكل حواجز الأمان (تفعيل/اتصال/نافذة/سقف يومي) عدّت فوق قبل ما نوصل هنا.
    try { campaignPump(db); } catch (e) { logErr('campaign pump error:', e.message); }
    return scheduleWorker(4000);
  }
  workerSkipReason = 'جاري المعالجة…';

  // reply-rate guard: الرد على وارد مستثنى — المشكلة في الإرسال البارد المتكرر بس
  const noReplyLimit = settingNum('whatsappNoReplyLimit', 0);
  if (row.origin !== 'inbound_reply' && noReplyLimit > 0) {
    const stats = db.prepare('SELECT sends, replies FROM whatsapp_contact_stats WHERE phone_e164 = ?').get(row.phone_e164);
    if (stats && stats.replies === 0 && stats.sends >= noReplyLimit) {
      db.prepare("UPDATE whatsapp_send_queue SET status='cancelled', last_error='أوقف تلقائياً: العميل لم يرد على ' || ? || ' رسائل سابقة' WHERE id=?")
        .run(String(noReplyLimit), row.id);
      logSend(row, 'skipped_no_reply', `تخطي — ${stats.sends} رسائل بدون رد`);
      return scheduleWorker(2000);
    }
  }

  // 💸 تذكير المديونية: المبلغ والكشف بيتبنوا **دلوقتي** (كل محاولة) من الرصيد الحالي.
  //    العميل سدد/اتحذف/رقمه باظ → الصف يتلغي بسببه. الإلغاء مش فشل إرسال، فمابيلمسش
  //    consecutiveFailures (الـcircuit breaker للواتساب نفسه بس).
  if (row.origin === debtReminder.ORIGIN) {
    let r;
    try { r = debtReminder.renderAtSend(db, row); } catch (e) { r = { error: (e && e.message) || 'build failed' }; }
    if (r.cancel) {
      db.prepare("UPDATE whatsapp_send_queue SET status='cancelled', last_error=?, amount_snapshot=COALESCE(?, amount_snapshot) WHERE id=?")
        .run(r.cancel, r.amount === undefined ? null : r.amount, row.id);
      logSend(row, r.paid ? 'skipped_paid' : 'skipped', r.cancel);
      broadcast();
      return scheduleWorker(2000);
    }
    if (r.error) {
      const msg = `[تجهيز تذكير المديونية] ${r.error}`;
      db.prepare("UPDATE whatsapp_send_queue SET status='failed', last_error=? WHERE id=?").run(msg, row.id);
      logSend(row, 'send_error', msg);
      broadcast();
      return scheduleWorker(2000);
    }
    db.prepare('UPDATE whatsapp_send_queue SET message_text=?, amount_snapshot=?, phone_e164=?, customer_name=COALESCE(?, customer_name) WHERE id=?')
      .run(r.text, r.amount, r.phone, r.name, row.id);
    // الكشف في الذاكرة بس — مابيتخزنش في الطابور (ممكن يبقى مئات الكيلوبايت لكل عميل)
    row = Object.assign({}, row, { message_text: r.text, receipt_html: r.html || null, phone_e164: r.phone });
  }

  db.prepare("UPDATE whatsapp_send_queue SET status='sending', attempts = attempts + 1 WHERE id=?").run(row.id);
  broadcast();

  let step = 'lookup';
  try {
    // 1) تأكيد إن الرقم على واتساب
    const results = await sock.onWhatsApp(row.phone_e164);
    const entry = Array.isArray(results) ? results[0] : results;
    if (!entry || !entry.exists) {
      db.prepare("UPDATE whatsapp_send_queue SET status='no_whatsapp', last_error='الرقم غير مسجل على واتساب' WHERE id=?").run(row.id);
      logSend(row, 'no_whatsapp', 'الرقم غير مسجل على واتساب');
      consecutiveFailures = 0;
      return scheduleWorker(nextDelayMs());
    }
    const jid = entry.jid || `${row.phone_e164}@s.whatsapp.net`;

    // 2) المحتوى: الفاتورة (PDF أو صورة حسب الإعداد) بكابشن — رسالة واحدة —
    //    أو نص فقط لو مفيش HTML
    step = 'pdf';
    let content;
    // كشف الحساب دايماً PDF: الصورة بتتقص عند IMG_MAX_CSS_HEIGHT والكشف ممكن يطول
    const isDebt = row.origin === debtReminder.ORIGIN;
    const asImage = !isDebt && getSetting('whatsappInvoiceFormat', 'pdf') === 'image';
    if (row.receipt_html && asImage) {
      step = 'image';
      const jpg = await renderHtmlToImageBuffer(row.receipt_html);
      content = { image: jpg, mimetype: 'image/jpeg', caption: row.message_text || '' };
    } else if (row.receipt_html) {
      const pdf = await renderHtmlToPdfBuffer(row.receipt_html);
      content = {
        document: pdf,
        mimetype: 'application/pdf',
        fileName: isDebt
          ? `كشف-حساب-${String(row.customer_name || row.client_id || row.id).replace(/[\\/:*?"<>|]+/g, ' ').trim()}.pdf`
          : `فاتورة-${row.invoice_number || row.id}.pdf`,
        caption: row.message_text || ''
      };
    } else {
      content = { text: row.message_text || '' };
    }

    // 3) الإرسال
    step = 'send';
    await sock.sendMessage(jid, content); // wrapped: antiban بيضيف gating/jitter بتاعه

    db.prepare("UPDATE whatsapp_send_queue SET status='sent', jid=?, sent_at=datetime('now','localtime'), last_error=NULL WHERE id=?").run(jid, row.id);
    db.prepare(`
      INSERT INTO whatsapp_contact_stats(phone_e164, sends, replies, last_send_at)
      VALUES (?, 1, 0, datetime('now','localtime'))
      ON CONFLICT(phone_e164) DO UPDATE SET sends = sends + 1, last_send_at = datetime('now','localtime')
    `).run(row.phone_e164);
    logSend(row, 'sent', row.receipt_html ? (asImage ? 'نص + صورة' : 'نص + PDF') : 'نص فقط');
    consecutiveFailures = 0;
    log('sent invoice', row.invoice_number || row.id, 'to', row.phone_e164);
  } catch (e) {
    const stepAr = { lookup: 'فحص الرقم', pdf: 'توليد PDF', image: 'توليد صورة الفاتورة', send: 'الإرسال' }[step] || step;
    const msg = `[${stepAr}] ${(e && e.message) || 'send failed'}`;
    logErr('send failed for queue', row.id, 'at step', step, ':', (e && e.message), e && e.stack ? '\n' + e.stack : '');
    if (row.attempts >= MAX_SEND_ATTEMPTS) {
      db.prepare("UPDATE whatsapp_send_queue SET status='failed', last_error=? WHERE id=?").run(msg, row.id);
    } else {
      db.prepare("UPDATE whatsapp_send_queue SET status='pending', last_error=? WHERE id=?").run(msg, row.id);
    }
    // نسجّل الخطأ الفعلي في كل محاولة (مش بس الأخيرة) عشان نقدر نشخّص
    logSend(row, 'send_error', `محاولة ${row.attempts}: ${msg}`);
    consecutiveFailures++;
    if (consecutiveFailures >= CIRCUIT_BREAKER_LIMIT) {
      // circuit breaker: مش هنفضل نجرب على العمى — إيقاف وإشعار
      paused = true;
      logSend(row, 'circuit_breaker', `تم الإيقاف التلقائي بعد ${consecutiveFailures} أخطاء — آخر خطأ: ${msg}`);
      logErr('circuit breaker tripped — sending paused. last error:', msg);
    }
  }
  broadcast();
  return scheduleWorker(nextDelayMs());
}

function logSend(row, st, detail) {
  try {
    deps.getDb().prepare(
      'INSERT INTO whatsapp_send_log(queue_id, sale_id, invoice_number, phone_e164, status, detail) VALUES (?,?,?,?,?,?)'
    ).run(row.id || null, row.sale_id || null, row.invoice_number || null, row.phone_e164 || null, st, detail || null);
  } catch (_) {}
}

// أحداث الاتصال (ربط/قطع) — بتظهر في سجل الإعدادات عشان نقدر نشخّص مشاكل الربط
function logSystem(event, detail) {
  try {
    deps.getDb().prepare(
      "INSERT INTO whatsapp_send_log(status, detail) VALUES (?, ?)"
    ).run('conn_' + event, detail || null);
  } catch (_) {}
}

// ───────────────────────────── Queue management (UI) ─────────────────────────────
function queueList(limit = 100) {
  return deps.getDb().prepare('SELECT id, sale_id, invoice_number, phone_raw, phone_e164, customer_name, status, attempts, last_error, origin, created_at, sent_at FROM whatsapp_send_queue ORDER BY id DESC LIMIT ?').all(limit);
}
function logList(limit = 100) {
  return deps.getDb().prepare('SELECT * FROM whatsapp_send_log ORDER BY id DESC LIMIT ?').all(limit);
}
function inboundPendingList(limit = 100) {
  return deps.getDb().prepare("SELECT id, sale_id, invoice_number, phone_e164, customer_name, status, created_at, expires_at FROM whatsapp_inbound_pending ORDER BY id DESC LIMIT ?").all(limit);
}
// تذكير المديونية مابيتعادش من شاشة الطابور: «إعادة» هنا كانت بتتخطى شرط صاحب المحل
// وفترة المنع والحد اليومي (وبتبعت لعميل هيتبعتله تاني من الحملة). بيتعاد من صفحة
// المديونيات (debtors/remind). باقي الأنواع (فواتير/تسويق) زي ما هي.
const DEBT_RETRY_ERROR = 'تذكير المديونية بيتعاد من صفحة المديونيات';
function queueRetry(id) {
  const cur = deps.getDb().prepare('SELECT origin FROM whatsapp_send_queue WHERE id = ?').get(id);
  if (cur && cur.origin === debtReminder.ORIGIN) return { success: false, code: 'debt_reminder', error: DEBT_RETRY_ERROR };
  const r = deps.getDb().prepare("UPDATE whatsapp_send_queue SET status='pending', attempts=0, last_error=NULL WHERE id=? AND status IN ('failed','cancelled','no_whatsapp')").run(id);
  consecutiveFailures = 0;
  scheduleWorker(500);
  return { success: r.changes > 0 };
}
function queueCancel(id) {
  const r = deps.getDb().prepare("UPDATE whatsapp_send_queue SET status='cancelled' WHERE id=? AND status IN ('pending','failed')").run(id);
  return { success: r.changes > 0 };
}

// ───────────────────────────── Init ─────────────────────────────
// 🔌 صفوف فضلت 'sending' من تشغيل سابق (البرنامج وقع/اتقفل وسط الإرسال). كانت بتفضل
//    كده للأبد: مابتتبعتش، ومنع التكرار في wa-enqueue وتذكير المديونية شايفها «في
//    الطابور» فبيقفل العميل/الفاتورة، والحملة مابتخلصش. بنعلّمها failed بسبب واضح
//    **من غير إعادة إرسال** (ممكن تكون وصلت قبل الوقوع) — صاحب المحل يراجع ويعيد من
//    شاشة الطابور. بتتنده من init بس، قبل أول دورة worker (scheduleWorker(5000) بعدها)،
//    فمستحيل تلمس صف بيتبعت فعلاً دلوقتي (worker واحد في البروسيس ده).
//    مستلم الحملة بيتحدّث معاها (failed + السبب) في syncCampaignStatuses.
const STALE_SENDING_ERROR = 'انقطع أثناء الإرسال — راجع وأعد الإرسال لو ما وصلتش';
// تذكير المديونية مابيتعادش من شاشة الطابور (queueRetry بيرفضه) — السبب بيوجّه لصفحته
const STALE_SENDING_DEBT_ERROR = 'انقطع أثناء الإرسال — راجع صفحة المديونيات وأعد التذكير من هناك لو ما وصلش';
function recoverStaleSending(db) {
  const r = db.prepare(`UPDATE whatsapp_send_queue SET status='failed',
      last_error = CASE WHEN origin = ? THEN ? ELSE ? END WHERE status='sending'`)
    .run(debtReminder.ORIGIN, STALE_SENDING_DEBT_ERROR, STALE_SENDING_ERROR);
  if (r.changes) {
    logSystem('stale_sending', `${r.changes} رسالة كانت بتتبعت وقت ما البرنامج اتقفل — اتعلّمت فشل للمراجعة`);
    try { syncCampaignStatuses(db); } catch (_) {}
  }
  return r.changes;
}

function init(d) {
  deps = d;
  try { recoverStaleSending(deps.getDb()); } catch (e) { logErr('stale sending recovery failed:', e.message); }
  // autostart: لو الخدمة مفعّلة ومقرّة المخاطرة — نتصل ونشغّل الـ worker
  if (isEnabled()) {
    log('enabled — auto-starting');
    start().catch(e => logErr('autostart failed:', e.message));
  }
  scheduleWorker(5000);
}

module.exports = {
  init, start, stop, logout, setPaused, getStatus,
  enqueueInvoice, queueList, logList, inboundPendingList, queueRetry, queueCancel,
  normalizeEgyptPhone, normalizePhone,
  // للاختبار (scripts/verify-wa-invoice-image.js) — نفس دوال الرسم اللي الـworker بيستخدمها
  _renderHtmlToImageBuffer: renderHtmlToImageBuffer, _renderHtmlToPdfBuffer: renderHtmlToPdfBuffer,
  // 🧪 للاختبار بس (scripts/verify-debt-reminders.js): socket وهمي + دورة worker/مضخة يدوية
  //    من غير Baileys ولا شبكة. مش بيتنده من أي كود إنتاج.
  _test: {
    initDeps(d) { deps = d; },
    recoverStaleSending: (db) => recoverStaleSending(db),
    setSocket(fake) { sock = fake; status = fake ? 'connected' : 'disconnected'; connectedNumber = fake ? '201000000000' : null; },
    tick: () => workerTick(),
    pump: (db) => campaignPump(db),
    state: () => ({ status, paused, consecutiveFailures }),
    // بيلغي المؤقت بس — عدّاد الأخطاء والإيقاف زي ما هما (الاختبار بيقيسهم)
    clearTimer() { stopping = false; if (workerTimer) { clearTimeout(workerTimer); workerTimer = null; } },
    resetBreaker() { paused = false; consecutiveFailures = 0; },
  },
};

