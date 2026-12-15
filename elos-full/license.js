// license.js — نظام الترخيص للبرنامج
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const platform = require('./main/platform');

// مفتاح ثابت لتشفير الملف المحلي license.enc
// هذا المفتاح لا يعتمد على .env عشان تغيير الـ env ما يأثرش على التفعيل
const LOCAL_STORAGE_KEY = 'ELOS-LOCAL-LICENSE-STORAGE-2024-FIXED-KEY';

// 🕐 حماية ضد تغيير ساعة الجهاز (رجوع التاريخ لتمديد التجربة) — مستوى "متوسط":
// نتسامح مع الفروق الصغيرة (تصحيح NTP / فرق توقيت) ونمنع بس الرجوع الكبير لورا (> يومين).
const ROLLBACK_TOLERANCE_MS = 2 * 24 * 60 * 60 * 1000;
// كل قد إيه نعيد التحقق الحي من الترخيص (cache بسيط يمنع فك التشفير في كل request)
const LIVE_RECHECK_INTERVAL_MS = 30 * 1000;

// 🆓 مدة التجربة المجانية (حالة داخلية محلية، مش مفتاح ترخيص)
const TRIAL_DAYS = 7;

// 🔐 المفتاح العام (Ed25519) للتحقق من التراخيص المدفوعة الجديدة (صيغة v2).
// المفتاح الخاص للتوقيع يعيش على الـ VPS فقط ولا يوجد إطلاقاً في البرنامج → مستحيل تزوير مفتاح.
const ELOS_PUBLIC_KEY_PEM =
`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAdz+c4f/P1aWZ3X+6iwLQrgJyR3j6Z9qQMyoiKacc3L4=
-----END PUBLIC KEY-----`;

// أنواع التراخيص وحدود المستخدمين
const LICENSE_TYPES = {
  'BASIC': { maxUsers: 2, name: 'Basic', features: ['pos', 'inventory', 'sales'] },
  'PRO': { maxUsers: 5, name: 'Pro', features: ['pos', 'inventory', 'sales', 'reports', 'suppliers', 'purchases'] },
  'ENTERPRISE': { maxUsers: 999, name: 'Enterprise', features: ['all'] },
  // التجربة المجانية: كل المميزات لكن لمدة محدودة
  'TRIAL': { maxUsers: 999, name: 'تجربة مجانية', features: ['all'] }
};

class LicenseManager {
  constructor(dataPath) {
    this.dataPath = dataPath;
    this.licensePath = path.join(dataPath, 'license.enc');
    this.machineIdCachePath = path.join(dataPath, 'machine.id');
    // ملف "آخر وقت تشغيل" المشفّر — لكشف رجوع ساعة الجهاز لورا
    this.lastSeenPath = path.join(dataPath, 'elos.dat');
    this.licenseData = null;
    this._cachedMachineId = null;
    // cache للتحقق الحي المتكرر
    this._cachedLicenseKey = null;
    this._cachedActivatedAt = null;
    this._lastCheckMs = 0;
    // 🛑 إيقاف عن بُعد (kill-switch) — يتحدّد من السيرفر (Supabase) عبر فحص دوري
    this._revoked = false;
  }

  // 🛑 ضبط حالة الإيقاف عن بُعد (يُستدعى من فحص السيرفر)
  setRevoked(v) {
    this._revoked = !!v;
    this._lastCheckMs = 0; // إجبار إعادة تقييم في أول استدعاء قادم
  }
  isRevoked() { return this._revoked; }

  // ───────────────────────────────────────────────────────────────────
  // 🗄️ الحالة المحلية المشفّرة (elos.dat): آخر وقت تشغيل + حالة التجربة
  //    { t: lastSeenMs, m: machineId, trial: { started, expires, expiresMs, used } }
  // ───────────────────────────────────────────────────────────────────
  _stateKey() {
    return crypto.createHash('sha256').update(this.dataPath + LOCAL_STORAGE_KEY + '-TS').digest();
  }

  _readState() {
    try {
      if (!fs.existsSync(this.lastSeenPath)) return {};
      const raw = fs.readFileSync(this.lastSeenPath, 'utf8');
      const [ivHex, encHex] = raw.split(':');
      if (!ivHex || !encHex) return {};
      const decipher = crypto.createDecipheriv('aes-256-cbc', this._stateKey(), Buffer.from(ivHex, 'hex'));
      let dec = decipher.update(encHex, 'hex', 'utf8');
      dec += decipher.final('utf8');
      const obj = JSON.parse(dec);
      return (obj && typeof obj === 'object') ? obj : {};
    } catch (e) {
      return {};
    }
  }

  _writeState(state) {
    try {
      if (!fs.existsSync(this.dataPath)) fs.mkdirSync(this.dataPath, { recursive: true });
      const iv = crypto.randomBytes(16);
      const cipher = crypto.createCipheriv('aes-256-cbc', this._stateKey(), iv);
      let enc = cipher.update(JSON.stringify(state), 'utf8', 'hex');
      enc += cipher.final('hex');
      fs.writeFileSync(this.lastSeenPath, iv.toString('hex') + ':' + enc, 'utf8');
    } catch (e) {
      // تجاهل أخطاء الكتابة
    }
  }

  // 🕐 فحص رجوع الساعة + تحديث آخر وقت للأمام. يرجّع { tampered }.
  _checkRollbackAndTouch() {
    const st = this._readState();
    const nowMs = Date.now();
    if (st.t != null && nowMs < (st.t - ROLLBACK_TOLERANCE_MS)) {
      return { tampered: true };
    }
    if (st.t == null || nowMs > st.t + 5 * 60 * 1000) {
      st.t = Math.max(st.t || 0, nowMs);
      if (!st.m) st.m = this._cachedMachineId || null;
      this._writeState(st);
    }
    return { tampered: false };
  }

  // ───────────────────────────────────────────────────────────────────
  // 🆓 التجربة المجانية — حالة داخلية محلية (مش مفتاح ترخيص → صفر خطر keygen)
  // ───────────────────────────────────────────────────────────────────
  // ── علامات التجربة المقوّاة ضد المسح: ريجستري + ProgramData + ملف مخفي + elos.dat ──
  // الفكرة: حتى لو مسح فولدر البيانات و AppData، لازم يلاقي ويمسح كل دول كمان عشان يرجّع التجربة.
  // والسيرفر (trial-claim) هو المرجع النهائي للأجهزة الأونلاين (مسح محلي مايأثرش عليه).
  _trialKey() { return crypto.createHash('sha256').update(LOCAL_STORAGE_KEY + '-TRIALMARK-2024').digest(); }
  _encTrial(startMs) {
    try {
      const iv = crypto.randomBytes(16);
      const c = crypto.createCipheriv('aes-256-cbc', this._trialKey(), iv);
      let e = c.update(JSON.stringify({ s: startMs, m: this.getMachineId() }), 'utf8', 'hex') + c.final('hex');
      return iv.toString('hex') + ':' + e;
    } catch (_) { return null; }
  }
  _decTrial(blob) {
    try {
      const [ivHex, encHex] = String(blob || '').trim().split(':');
      if (!ivHex || !encHex) return null;
      const d = crypto.createDecipheriv('aes-256-cbc', this._trialKey(), Buffer.from(ivHex, 'hex'));
      const o = JSON.parse(d.update(encHex, 'hex', 'utf8') + d.final('utf8'));
      return (o && Number.isFinite(o.s)) ? o.s : null;
    } catch (_) { return null; }
  }
  _trialFilePaths() {
    const out = [];
    try { if (process.env.ProgramData) out.push(path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Caches', '.elos-tsd')); } catch (_) {}
    try { if (process.env.LOCALAPPDATA) out.push(path.join(process.env.LOCALAPPDATA, 'ELOS', '.tsd')); } catch (_) {}
    // أماكن خاصة بالنظام (الماك: Application Support — مفيش ريجستري ولا LOCALAPPDATA)
    try { out.push(...platform.extraTrialFilePaths()); } catch (_) {}
    try { out.push(path.join(this.dataPath, '.tsd')); } catch (_) {}
    return out;
  }
  _writeTrialToFiles(startMs) {
    const blob = this._encTrial(startMs); if (!blob) return;
    for (const p of this._trialFilePaths()) {
      try { const dir = path.dirname(p); if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(p, blob, 'utf8'); } catch (_) {}
    }
  }
  _readTrialFromFiles() {
    for (const p of this._trialFilePaths()) {
      try { if (fs.existsSync(p)) { const s = this._decTrial(fs.readFileSync(p, 'utf8')); if (s) return s; } } catch (_) {}
    }
    return null;
  }
  _writeTrialRegistry(startMs) {
    if (!platform.hasRegistry()) return;
    const blob = this._encTrial(startMs); if (!blob) return;
    try { platform.writeActivationRegistry('TS', `"${blob}"`); } catch (_) {}
  }
  _readTrialRegistry() {
    if (!platform.hasRegistry()) return null;
    try {
      const out = platform.queryActivationRegistry('TS');
      const m = out.match(/TS\s+REG_SZ\s+([0-9a-f]+:[0-9a-f]+)/i);
      return m ? this._decTrial(m[1]) : null;
    } catch (_) { return null; }
  }
  // أقدم بداية معروفة محلياً (elos.dat + ريجستري + ملفات). الأقدم = الحقيقي (تزوير مصدر لقدام مايفيدش).
  _resolveLocalTrialStart() {
    const c = [];
    const st = this._readState();
    if (st.trial && st.trial.used) {
      const s = st.trial.expiresMs ? (st.trial.expiresMs - TRIAL_DAYS * 86400000) : Date.parse(st.trial.started);
      if (Number.isFinite(s)) c.push(s);
    }
    const r = this._readTrialRegistry(); if (Number.isFinite(r)) c.push(r);
    const f = this._readTrialFromFiles(); if (Number.isFinite(f)) c.push(f);
    return c.length ? Math.min(...c) : null;
  }
  _writeTrialMarkers(startMs) {
    const expiresMs = startMs + TRIAL_DAYS * 86400000;
    const st = this._readState();
    st.trial = { started: new Date(startMs).toISOString(), expires: new Date(expiresMs).toISOString(), expiresMs, used: true, machineId: this.getMachineId() };
    if (st.t == null || Date.now() > st.t) st.t = Math.max(st.t || 0, Date.now());
    if (!st.m) st.m = this.getMachineId();
    this._writeState(st);
    this._writeTrialRegistry(startMs);
    this._writeTrialToFiles(startMs);
  }
  // المرجع النهائي للتجربة على السيرفر (يسجّل لو جديد، يرجّع الموجود لو اتسجّل قبل كده)
  async _claimTrialOnServer(proxyBase, machineId, info = {}) {
    try {
      if (!proxyBase) return { reachable: false };
      // بيانات عرض (غير حسّاسة) عشان جهاز التجربة يبان كامل في الـCRM فوراً —
      // الـ check-in المصادق مابيشتغلش قبل تبروجن المحل، فبنبعتها مع الـclaim نفسه.
      let deviceName = null, osStr = null;
      try { const _os = require('os'); deviceName = _os.hostname(); osStr = platform.osDescription(); } catch (_) {}
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      let data = null;
      try {
        const resp = await fetch(String(proxyBase).replace(/\/+$/, '') + '/api/trial-claim', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            machineId, deviceName, os: osStr,
            appVersion: info.appVersion || null,
            companyName: info.companyName || null,
            // 📱 رقم واتساب صاحب المحل من شاشة بدء التجربة (main/trial-contact.js) — للـCRM بس
            phone: info.phone || null,
          }), signal: controller.signal
        });
        data = await resp.json().catch(() => null);
      } finally { clearTimeout(timer); }
      if (data && data.ok) {
        const startedMs = data.startedAtMs || (data.startedAt ? Date.parse(data.startedAt) : null);
        return { reachable: true, startedMs: Number.isFinite(startedMs) ? startedMs : null };
      }
      return { reachable: false };
    } catch (_) { return { reachable: false }; }
  }

  async startTrial(opts = {}) {
    const proxyBase = opts.proxyBase || process.env.ELOS_SYNC_PROXY_URL || null;
    const machineId = this.getMachineId();
    const SEVEN = TRIAL_DAYS * 24 * 60 * 60 * 1000;

    // (1) السيرفر = المرجع النهائي (يسجّل التجربة لو جديدة) — يهزم مسح الملفات للأجهزة الأونلاين
    let serverStartMs = null;
    if (proxyBase) {
      const s = await this._claimTrialOnServer(proxyBase, machineId, { appVersion: opts.appVersion, companyName: opts.companyName, phone: opts.phone });
      if (s && s.reachable && Number.isFinite(s.startedMs)) serverStartMs = s.startedMs;
    }
    // (2) أقدم بداية محلية (elos.dat + ريجستري + ملفات مخفية)
    const localStartMs = this._resolveLocalTrialStart();
    // (3) البداية المعتمدة = السيرفر لو متاح، وإلا المحلي
    const startMs = (serverStartMs != null) ? serverStartMs : localStartMs;

    if (startMs != null) {
      // تجربة موجودة بالفعل لهذا الجهاز → نوحّد العلامات (نرجّع المسموح بدل ما نصفّر)
      this._writeTrialMarkers(startMs);
      this._lastCheckMs = 0;
      const expiresMs = startMs + SEVEN, now = Date.now();
      if (now <= expiresMs) {
        return { success: true, alreadyActive: true, daysRemaining: Math.max(1, Math.ceil((expiresMs - now) / 86400000)), expiryDate: new Date(expiresMs).toISOString().split('T')[0] };
      }
      return { success: false, error: 'تم استخدام التجربة المجانية على هذا الجهاز من قبل. للاستمرار، فعّل ترخيصاً مدفوعاً.' };
    }

    // (4) أول تجربة فعلاً على الجهاز → نبدأ جديدة (السيرفر سجّلها في الخطوة 1 لو كان متاح)
    const now = Date.now();
    this._writeTrialMarkers(now);
    this._lastCheckMs = 0;
    return { success: true, daysRemaining: TRIAL_DAYS, expiryDate: new Date(now + SEVEN).toISOString().split('T')[0] };
  }

  // 📡 تحديث تليمتري التجربة على السيرفر (الجهاز/النسخة/الانتهاء/آخر ظهور) عند كل تشغيل وهي نشطة.
  //   جهاز التجربة مابيعملش check-in مصادق (لسه مفيش محل)، فده بيخلّيه يفضل ظاهر ومحدّث في الـCRM.
  //   fire-and-forget + idempotent (مابيصفّرش تاريخ بدء التجربة).
  async refreshTrialTelemetry(opts = {}) {
    try {
      const proxyBase = opts.proxyBase || process.env.ELOS_SYNC_PROXY_URL || null;
      if (!proxyBase) return;
      await this._claimTrialOnServer(proxyBase, this.getMachineId(), {
        appVersion: opts.appVersion || null,
        companyName: opts.companyName || null,
        phone: opts.phone || null,
      });
    } catch (_) {}
  }

  getTrialStatus() {
    const startMs = this._resolveLocalTrialStart();
    if (startMs == null) return { exists: false, active: false, used: false };
    const expMs = startMs + TRIAL_DAYS * 86400000;
    const now = Date.now();
    const active = now <= expMs;
    return {
      exists: true,
      active,
      used: true,
      expiryDate: new Date(expMs).toISOString().split('T')[0],
      daysRemaining: active ? Math.ceil((expMs - now) / 86400000) : 0
    };
  }

  _trialAsLicense(status) {
    const t = LICENSE_TYPES.TRIAL;
    return {
      valid: true,
      isTrial: true,
      licenseType: 'TRIAL',
      typeName: t.name,
      maxUsers: t.maxUsers,
      features: t.features,
      expiryDate: status.expiryDate,
      customerName: 'تجربة مجانية',
      isLifetime: false,
      daysRemaining: status.daysRemaining
    };
  }

  // ترخيص التجربة لو نشط (مع نفس حماية رجوع الساعة)، وإلا null
  _activeTrialLicense() {
    const status = this.getTrialStatus();
    if (!status.exists || !status.active) return null;
    if (this._checkRollbackAndTouch().tampered) {
      return {
        valid: false,
        tampered: true,
        error: 'تم اكتشاف تغيير غير منطقي في تاريخ/وقت الجهاز. اضبط ساعة الويندوز على التاريخ الصحيح ثم أعد فتح البرنامج.'
      };
    }
    return this._trialAsLicense(status);
  }

  // ───────────────────────────────────────────────────────────────────
  // 🆔 Machine ID — يتولّد مرة واحدة ويُخزّن في أماكن ثابتة متعددة
  //    عشان يفضل ثابت للأبد ومايتغيّرش مع كل فتح/قفل للبرنامج.
  // ───────────────────────────────────────────────────────────────────

  // أماكن تخزين machine.id المعتمدة = محلية بالجهاز فقط (AppData) — مش مجلد البيانات.
  // ⚠️ مهم: مجلد البيانات (F:\ELOS_Data) بيتنقل مع نسخ العميل، فلو الهوية اتخزّنت جواه
  //    كانت بتسافر مع النسخة والترخيص يشتغل على أي جهاز. الهوية دلوقتي في الريجستري +
  //    AppData بس (الاتنين على C: ومايتنسخوش مع فولدر البيانات). الترحيل من الفولدر بيتعامل
  //    معاه getMachineId بشرط مطابقة بصمة الهاردوير (نفس الجهاز فقط).
  _machineIdLocations() {
    const locs = [];
    try {
      const base = process.env.APPDATA || process.env.LOCALAPPDATA || require('os').homedir();
      if (base) locs.push(path.join(base, 'ELOS', 'machine.id'));
    } catch (e) {}
    return locs;
  }

  // شيل machine.id من مجلد البيانات (كان بيتنقل مع نسخ الفولدر فيكسر ربط الجهاز).
  // الهوية بقت تعيش في الريجستري/AppData بس. best-effort.
  _purgeDataFolderMachineId() {
    try { if (fs.existsSync(this.machineIdCachePath)) fs.unlinkSync(this.machineIdCachePath); } catch (_) {}
  }

  _readMachineIdFile(p) {
    try {
      if (fs.existsSync(p)) {
        const v = fs.readFileSync(p, 'utf8').trim();
        if (v && v.length === 32) return v;
      }
    } catch (e) {}
    return null;
  }

  _readMachineIdRegistry() {
    if (!platform.hasRegistry()) return null;
    try {
      const out = platform.queryActivationRegistry('MachineId');
      const m = out.match(/MachineId\s+REG_SZ\s+([A-F0-9]{32})/i);
      if (m) return m[1].toUpperCase();
    } catch (e) {}
    return null;
  }

  // احفظ الـ ID في كل الأماكن (best-effort) — فقدان مكان مايضيّعش الـ ID
  _persistMachineId(id) {
    for (const p of this._machineIdLocations()) {
      try {
        const dir = path.dirname(p);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(p, id, 'utf8');
      } catch (e) {}
    }
    if (platform.hasRegistry()) {
      try {
        platform.writeActivationRegistry('MachineId', id);
      } catch (e) {}
    }
  }

  // حساب ID من الهاردوير. يرجّع { id, fromHardware }.
  //  fromHardware=false يعني مفيش أي إشارة هاردوير حقيقية (كله فشل) فالـ id بديل عشوائي —
  //  getMachineId بيستخدم العلامة دي عشان مايتبنّاش id عشوائي ويفضّل القيمة المحفوظة لو موجودة.
  //  ⚠️ صيغة البصمة ثابتة (CPU+BaseBoard+Disk) عمداً: تغييرها بيغيّر id كل العملاء فيوقعهم
  //     في "نقل" كاذب. الإبقاء عليها يخلّي الجهاز يعيد توليد نفس الـ id بالظبط بعد التحديث.
  //     البصمة نفسها (أوامر ويندوز / IOPlatformUUID على الماك) في platform.hardwareFingerprint.
  _computeHardwareId() {
    try {
      const { info: machineInfo, fromHardware } = platform.hardwareFingerprint();
      const hash = crypto.createHash('sha256').update(machineInfo + 'ELOS-MACHINE-ID-SALT-2024').digest('hex');
      return { id: hash.substring(0, 32).toUpperCase(), fromHardware };
    } catch (error) {
      console.error('[LICENSE] Error generating machine ID:', error.message);
      const fallback = crypto.createHash('sha256')
        .update((require('os').hostname() || 'ELOS') + '-' + crypto.randomBytes(8).toString('hex') + 'ELOS-MACHINE-ID-SALT-2024')
        .digest('hex');
      return { id: fallback.substring(0, 32).toUpperCase(), fromHardware: false };
    }
  }

  // الحصول على Machine ID — ثابت للأبد، ومربوط بالجهاز (مش بفولدر البيانات المنقول)
  getMachineId() {
    // 1. من الذاكرة (فوري)
    if (this._cachedMachineId) return this._cachedMachineId;

    // 2. كاش محلي بالجهاز (مايتنقلش مع الفولدر): AppData ثم الريجستري. موجود = نستخدمه.
    let found = null;
    for (const p of this._machineIdLocations()) {
      found = this._readMachineIdFile(p);
      if (found) break;
    }
    if (!found) found = this._readMachineIdRegistry();

    if (found) {
      this._cachedMachineId = found;
      this._persistMachineId(found);     // backfill باقي الأماكن المحلية
      this._purgeDataFolderMachineId();  // نظافة: شيل النسخة اللي بتسافر مع الفولدر
      return found;
    }

    // 3. مفيش كاش محلي → احسب من الهاردوير.
    const hw = this._computeHardwareId();
    let machineId = hw.id;

    // 4. ترحيل آمن من النسخ القديمة اللي كانت بتخزّن machine.id جوه فولدر البيانات:
    //    نتبنّى القيمة القديمة فقط لو طابقت بصمة الهاردوير الحالية (نفس الجهاز فعلاً) —
    //    أو لو فحص الهاردوير فشل تماماً (مانديش id عشوائي لجهاز شرعي معاه قيمة محفوظة).
    //    الكلون على هاردوير مختلف: القيمة القديمة مش هتطابق → ياخد id جديد → يحتاج "نقل".
    try {
      const legacy = this._readMachineIdFile(this.machineIdCachePath);
      if (legacy && (legacy === hw.id || !hw.fromHardware)) machineId = legacy;
    } catch (_) {}

    this._cachedMachineId = machineId;
    this._persistMachineId(machineId);
    this._purgeDataFolderMachineId();
    return machineId;
  }

  // التحقق من صحة الترخيص
  validateLicense(licenseKey) {
    try {
      // فك تشفير مفتاح الترخيص
      const decoded = this.decodeLicenseKey(licenseKey);
      if (!decoded) {
        return { valid: false, error: 'مفتاح الترخيص غير صالح' };
      }

      // التحقق من Machine ID
      const currentMachineId = this.getMachineId();
      if (decoded.machineId !== currentMachineId) {
        return {
          valid: false,
          error: 'هذا الترخيص مخصص لجهاز آخر',
          expectedMachine: decoded.machineId,
          currentMachine: currentMachineId
        };
      }

      // 🕐 الحماية ضد رجوع ساعة الجهاز (تمديد التجربة بتغيير التاريخ) — مستوى متوسط:
      // لو ساعة الجهاز رجعت لورا بفرق كبير (> يومين) عن آخر وقت تشغيل مرصود = تلاعب.
      if (this._checkRollbackAndTouch().tampered) {
        return {
          valid: false,
          tampered: true,
          error: 'تم اكتشاف تغيير غير منطقي في تاريخ/وقت الجهاز. اضبط ساعة الويندوز على التاريخ الصحيح ثم أعد فتح البرنامج.'
        };
      }

      // التحقق من تاريخ الانتهاء (LIFETIME = مدى الحياة)
      const isLifetime = decoded.expiryDate === 'LIFETIME';
      let daysRemaining = 0;

      if (!isLifetime) {
        const expiryDate = new Date(decoded.expiryDate);
        const now = new Date();
        if (now > expiryDate) {
          return {
            valid: false,
            error: 'انتهت صلاحية الترخيص',
            expiryDate: decoded.expiryDate
          };
        }
        daysRemaining = Math.ceil((expiryDate - now) / (1000 * 60 * 60 * 24));
      }

      // التحقق من نوع الترخيص
      if (!LICENSE_TYPES[decoded.licenseType]) {
        return { valid: false, error: 'نوع الترخيص غير معروف' };
      }

      // الترخيص صالح
      return {
        valid: true,
        licenseType: decoded.licenseType,
        typeName: LICENSE_TYPES[decoded.licenseType].name,
        maxUsers: LICENSE_TYPES[decoded.licenseType].maxUsers,
        features: LICENSE_TYPES[decoded.licenseType].features,
        expiryDate: decoded.expiryDate,
        customerName: decoded.customerName,
        // 🏷️ إضافات مدفوعة لعميل بعينه (زي white_label) — جوه الـpayload الموقّع فمحدش يزوّرها
        addons: Array.isArray(decoded.addons) ? decoded.addons.filter(a => typeof a === 'string') : [],
        isLifetime: isLifetime,
        daysRemaining: isLifetime ? Infinity : daysRemaining
      };
    } catch (error) {
      console.error('[LICENSE] Validation error:', error.message);
      return { valid: false, error: 'خطأ في التحقق من الترخيص' };
    }
  }

  // فك تشفير/التحقق من مفتاح الترخيص — صيغة واحدة فقط:
  //  • v2 (لامتماثل Ed25519): التوقيع بمفتاح خاص يعيش على الـ VPS فقط → مستحيل تزويره.
  // ⚠️ الصيغة القديمة المتماثلة (HMAC+AES) اتشالت بالكامل: كانت بتعتمد على سرّ
  //    مشحون داخل العميل، فأي حد يفك النسخة كان يقدر يولّد ترخيص صالح لنفسه.
  decodeLicenseKey(licenseKey) {
    try {
      const cleanKey = licenseKey.replace(/[-\s]/g, '');
      const raw = Buffer.from(cleanKey, 'base64').toString('utf8');
      const parts = raw.split(':');

      // ── صيغة v2 اللامتماثلة فقط: "v2:<payloadB64>:<sigB64>" ──
      if (parts[0] === 'v2') {
        return this._decodeAsymmetric(parts[1], parts[2]);
      }

      // أي صيغة تانية (الصيغة القديمة) لم تعد مقبولة
      return null;
    } catch (error) {
      console.error('[LICENSE] Decode error:', error.message);
      return null;
    }
  }

  // التحقق من توقيع Ed25519 (المفتاح العام فقط — لا قدرة على التوليد)
  _decodeAsymmetric(payloadB64, sigB64) {
    try {
      if (!payloadB64 || !sigB64) return null;
      const sig = Buffer.from(sigB64, 'base64');
      const ok = crypto.verify(null, Buffer.from(payloadB64, 'utf8'), ELOS_PUBLIC_KEY_PEM, sig);
      if (!ok) return null;
      const payloadStr = Buffer.from(payloadB64, 'base64').toString('utf8');
      return JSON.parse(payloadStr);
    } catch (e) {
      return null;
    }
  }

  // حفظ الترخيص
  saveLicense(licenseKey) {
    try {
      const validation = this.validateLicense(licenseKey);
      if (!validation.valid) {
        return validation;
      }

      // تشفير وحفظ الترخيص (مفتاح ثابت مش معتمد على env)
      const iv = crypto.randomBytes(16);
      const key = crypto.createHash('sha256').update(this.dataPath + LOCAL_STORAGE_KEY).digest();
      const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);

      const data = JSON.stringify({
        licenseKey: licenseKey,
        activatedAt: new Date().toISOString(),
        machineId: this.getMachineId()
      });

      let encrypted = cipher.update(data, 'utf8', 'hex');
      encrypted += cipher.final('hex');

      const fileContent = iv.toString('hex') + ':' + encrypted;
      fs.writeFileSync(this.licensePath, fileContent, 'utf8');

      this.licenseData = validation;
      // تحديث الـ cache عشان التحقق الحي القادم يستخدم المفتاح الجديد فوراً
      this._cachedLicenseKey = licenseKey;
      this._cachedActivatedAt = new Date().toISOString();
      this._lastCheckMs = 0; // إجبار إعادة تحقق في أول استدعاء قادم
      console.log('[LICENSE] License saved successfully');

      return { success: true, ...validation };
    } catch (error) {
      console.error('[LICENSE] Save error:', error.message);
      return { valid: false, error: 'خطأ في حفظ الترخيص' };
    }
  }

  // 🔄 قراءة الترخيص المحفوظ خام (من غير تحقق صلاحية) — للترحيل من v1
  _readSavedLicenseRaw() {
    try {
      if (!fs.existsSync(this.licensePath)) return null;
      const fileContent = fs.readFileSync(this.licensePath, 'utf8');
      const [ivHex, encryptedHex] = fileContent.split(':');
      if (!ivHex || !encryptedHex) return null;
      const iv = Buffer.from(ivHex, 'hex');
      const key = crypto.createHash('sha256').update(this.dataPath + LOCAL_STORAGE_KEY).digest();
      const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
      const dec = decipher.update(encryptedHex, 'hex', 'utf8') + decipher.final('utf8');
      return JSON.parse(dec); // { licenseKey, machineId, activatedAt }
    } catch (_) { return null; }
  }

  // 🔄 ترحيل تلقائي للترخيص القديم (v1) → v2 عبر الـVPS.
  // لو الترخيص المحفوظ بصيغة قديمة (الإصدار الجديد بيرفضها)، نطلب من الـproxy يحوّله v2
  // (بناءً على إثبات توقيع v1 على السيرفر) ونحفظه. مرة واحدة، بيحتاج إنترنت. آمن: المفتاح
  // الخاص والسرّ القديم على الـVPS فقط — العميل بس بيبعت machineId + المفتاح القديم المحفوظ.
  async migrateLegacyLicenseIfNeeded(proxyBase) {
    try {
      if (!proxyBase) return { migrated: false, reason: 'no_proxy' };
      const saved = this._readSavedLicenseRaw();
      if (!saved || !saved.licenseKey) return { migrated: false, reason: 'no_saved_license' };
      // لو المفتاح المحفوظ بيتفك v2 خلاص → مش محتاج ترحيل
      if (this.decodeLicenseKey(saved.licenseKey)) return { migrated: false, reason: 'already_v2' };

      const machineId = this.getMachineId();
      const url = String(proxyBase).replace(/\/+$/, '') + '/api/migrate-license';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      let data = null;
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ machineId, oldKey: saved.licenseKey }),
          signal: controller.signal
        });
        data = await resp.json().catch(() => null);
      } finally { clearTimeout(timer); }

      if (data && data.ok && data.licenseKey) {
        const r = this.saveLicense(data.licenseKey); // بيتحقق v2 + يحفظ
        if (r && r.valid) {
          this._lastCheckMs = 0; // إجبار إعادة تقييم
          console.log('[LICENSE] ✅ Legacy v1 license auto-migrated to v2');
          return { migrated: true, license: r };
        }
        return { migrated: false, reason: 'save_failed' };
      }
      return { migrated: false, reason: (data && data.error) || 'request_failed' };
    } catch (e) {
      console.error('[LICENSE] migrate error:', e.message);
      return { migrated: false, reason: 'error' };
    }
  }

  // ───────────────────────────────────────────────────────────────────
  // 🔄 نقل المقعد (single active seat) — لما الفولدر اتنقل لجهاز جديد
  // ───────────────────────────────────────────────────────────────────

  // هل فيه ترخيص v2 محفوظ بس مربوط بجهاز آخر (يعني الفولدر اتنقل)؟ للتوجيه لشاشة النقل.
  // يرجّع { savedMachineId, customerName, expiryDate } أو null.
  getSavedLicenseMismatch() {
    try {
      const saved = this._readSavedLicenseRaw();
      if (!saved || !saved.licenseKey || !saved.machineId) return null;
      if (String(saved.machineId).toUpperCase() === this.getMachineId()) return null;
      // اتأكد إنه ترخيص حقيقي موقّع (v2) مش ملف تالف — التحقق من التوقيع مستقل عن الجهاز
      const dec = this.decodeLicenseKey(saved.licenseKey);
      if (!dec) return null;
      return { savedMachineId: saved.machineId, customerName: dec.customerName || null, expiryDate: dec.expiryDate || null };
    } catch (_) { return null; }
  }

  // نقل الترخيص للجهاز الحالي: يقرأ الترخيص المحفوظ (مربوط بالجهاز القديم) ويطلب من الـVPS
  // يعيد توقيعه للجهاز الحالي ويوقف القديم. محتاج إنترنت. يرجّع { success, transfersRemaining?, error? }.
  async transferLicense(proxyBase) {
    try {
      if (!proxyBase) return { success: false, error: 'لا يوجد اتصال بالخادم. شغّل الإنترنت وحاول مرة أخرى.' };
      const saved = this._readSavedLicenseRaw();
      if (!saved || !saved.licenseKey || !saved.machineId) {
        return { success: false, error: 'لا يوجد ترخيص محفوظ لنقله.' };
      }
      const oldMachineId = String(saved.machineId).toUpperCase();
      const newMachineId = this.getMachineId();
      if (oldMachineId === newMachineId) {
        return { success: false, error: 'الترخيص مفعّل بالفعل على هذا الجهاز.' };
      }

      const url = String(proxyBase).replace(/\/+$/, '') + '/api/transfer-license';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      let data = null;
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ oldMachineId, newMachineId, oldKey: saved.licenseKey }),
          signal: controller.signal
        });
        data = await resp.json().catch(() => null);
      } finally { clearTimeout(timer); }

      if (data && data.ok && data.licenseKey) {
        const r = this.saveLicense(data.licenseKey); // يتحقق v2 + يربطه بالجهاز الجديد + يحفظ
        if (r && r.valid) {
          this._revoked = false;
          this._lastCheckMs = 0;
          console.log('[LICENSE] ✅ License transferred to this device');
          return { success: true, transfersRemaining: data.transfersRemaining, license: r };
        }
        return { success: false, error: 'فشل حفظ الترخيص المنقول.' };
      }

      const code = data && data.error;
      const msg =
        code === 'limit_reached' ? 'استنفدت الحد الأقصى (3 نقلات هذا الشهر). تواصل مع الدعم.' :
        code === 'revoked' ? 'هذا الترخيص موقوف. تواصل مع الدعم.' :
        code === 'invalid_license' ? 'الترخيص المحفوظ غير صالح.' :
        code === 'machine_mismatch' ? 'بيانات الترخيص غير متطابقة.' :
        code === 'rate_limited' ? 'محاولات كثيرة. انتظر دقيقة ثم حاول مرة أخرى.' :
        'تعذّر نقل التفعيل. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.';
      return { success: false, error: msg, code, transfersRemaining: data && data.transfersRemaining };
    } catch (e) {
      console.error('[LICENSE] transfer error:', e.message);
      return { success: false, error: 'تعذّر الاتصال بالخادم. تأكد من الإنترنت وحاول مرة أخرى.' };
    }
  }

  // تحميل الترخيص المحفوظ
  loadLicense() {
    try {
      if (!fs.existsSync(this.licensePath)) {
        return { valid: false, error: 'لا يوجد ترخيص مفعل', needsActivation: true };
      }

      const fileContent = fs.readFileSync(this.licensePath, 'utf8');
      const [ivHex, encryptedHex] = fileContent.split(':');
      const iv = Buffer.from(ivHex, 'hex');

      let savedData = null;

      // فك التشفير بالمفتاح الثابت المحلي (مش معتمد على أي سرّ مشحون)
      try {
        const key = crypto.createHash('sha256').update(this.dataPath + LOCAL_STORAGE_KEY).digest();
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
        let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
        decrypted += decipher.final('utf8');
        savedData = JSON.parse(decrypted);
      } catch (e) {
        console.error('[LICENSE] Load error (decrypt failed):', e.message);
        return { valid: false, error: 'خطأ في قراءة الترخيص', needsActivation: true };
      }

      // التحقق من أن الجهاز هو نفسه — لو مختلف فالفولدر اتنقل لجهاز جديد → نعلّم machineMismatch
      // عشان الـgate يوديه لشاشة النقل بدل شاشة التفعيل العادية.
      if (savedData.machineId !== this.getMachineId()) {
        let customerName = null;
        try { const dec = this.decodeLicenseKey(savedData.licenseKey); if (dec) customerName = dec.customerName || null; } catch (_) {}
        return {
          valid: false, error: 'الترخيص مخصص لجهاز آخر', needsActivation: true,
          machineMismatch: true, savedMachineId: savedData.machineId, customerName
        };
      }

      // حفظ مفتاح الترخيص في الـ cache للتحقق الحي المتكرر
      this._cachedLicenseKey = savedData.licenseKey;
      this._cachedActivatedAt = savedData.activatedAt || null;

      // التحقق من صلاحية الترخيص
      const validation = this.validateLicense(savedData.licenseKey);

      // إضافة تاريخ التفعيل من البيانات المحفوظة
      validation.activatedAt = savedData.activatedAt || null;

      this.licenseData = validation;
      this._lastCheckMs = Date.now();

      return validation;
    } catch (error) {
      console.error('[LICENSE] Load error:', error.message);
      return { valid: false, error: 'خطأ في قراءة الترخيص', needsActivation: true };
    }
  }

  // الحصول على بيانات الترخيص الحالي
  // ⚠️ بيعيد التحقق من تاريخ الانتهاء/رجوع الساعة بشكل حي (مش بيرجّع نسخة قديمة من الذاكرة)
  // مع cache قصير (30 ثانية) عشان ما نفكّش التشفير في كل request.
  getCurrentLicense() {
    // 🛑 إيقاف عن بُعد — لو الترخيص متوقف من السيرفر، يُعتبر غير صالح فوراً (يقفل البرنامج)
    if (this._revoked) {
      return { valid: false, revoked: true, error: 'تم إيقاف هذا الترخيص. برجاء التواصل مع الدعم.' };
    }

    const now = Date.now();
    if (this.licenseData && this._lastCheckMs && (now - this._lastCheckMs) < LIVE_RECHECK_INTERVAL_MS) {
      return this.licenseData;
    }

    let result;
    if (this._cachedLicenseKey) {
      // إعادة تحقق حي ضد الوقت الحالي (يكتشف انتهاء الترخيص والبرنامج شغّال)
      result = this.validateLicense(this._cachedLicenseKey);
      result.activatedAt = this._cachedActivatedAt || null;
    } else {
      result = this.loadLicense();
    }

    // 🆓 لو مفيش ترخيص مدفوع صالح، جرّب التجربة المجانية النشطة
    if (!result || !result.valid) {
      const trial = this._activeTrialLicense();
      if (trial) result = trial;
    }

    this.licenseData = result;
    this._lastCheckMs = now;
    return result;
  }

  // التحقق من عدد المستخدمين
  checkUserLimit(currentUserCount) {
    const license = this.getCurrentLicense();
    if (!license.valid) {
      return { allowed: false, error: license.error };
    }

    if (currentUserCount >= license.maxUsers) {
      return {
        allowed: false,
        error: `وصلت للحد الأقصى من المستخدمين (${license.maxUsers}) لنوع الترخيص ${license.typeName}`,
        maxUsers: license.maxUsers,
        currentUsers: currentUserCount
      };
    }

    return { allowed: true, remaining: license.maxUsers - currentUserCount };
  }

  // التحقق من صلاحية ميزة معينة
  hasFeature(featureName) {
    const license = this.getCurrentLicense();
    if (!license.valid) {
      return false;
    }

    if (license.features.includes('all')) {
      return true;
    }

    return license.features.includes(featureName);
  }

  // حذف الترخيص
  removeLicense() {
    try {
      if (fs.existsSync(this.licensePath)) {
        fs.unlinkSync(this.licensePath);
        this.licenseData = null;
        this._cachedLicenseKey = null;
        this._cachedActivatedAt = null;
        this._lastCheckMs = 0;
        console.log('[LICENSE] License removed');
        return true;
      }
      return false;
    } catch (error) {
      console.error('[LICENSE] Remove error:', error.message);
      return false;
    }
  }
}

module.exports = { LicenseManager, LICENSE_TYPES };

