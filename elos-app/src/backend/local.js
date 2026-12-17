'use strict';

/**
 * LocalBackend — ينفّذ العمليات التي قرارها (A) فقط، بدقة، من القاعدة والحالة المحلية.
 * كل ما عداها يرمي NotSupportedError بالكود والمسار. لا نجاح وهمي، ولا بيانات مصطنعة.
 */

const os = require('os');
const path = require('path');
const fs = require('fs');

const {
  CODES,
  NotSupportedError,
  UnknownRouteError,
  ValidationError,
  ForbiddenError,
} = require('./errors');
const { BY_ROUTE, OPERATIONS } = require('./contract');

// ══════════════════════════════════════════════════════════════════
// أقفال السجلات — نفس دلالة db/locking.js حرفيًا:
//   Map في الذاكرة · مهلة 5 دقائق · تجديد لنفس الجلسة · تجاوز للمسؤول
// ══════════════════════════════════════════════════════════════════
const LOCK_TIMEOUT = 5 * 60 * 1000;
const LOCK_CLEANUP_INTERVAL = 60 * 1000;

class LockRegistry {
  constructor({ timeout = LOCK_TIMEOUT, cleanupInterval = LOCK_CLEANUP_INTERVAL } = {}) {
    this.timeout = timeout;
    this.active = new Map();
    this._timer = null;
    if (cleanupInterval > 0) {
      this._timer = setInterval(() => this.cleanup(), cleanupInterval);
      // لا يُبقي العملية حيّة بسبب مؤقّت تنظيف
      if (typeof this._timer.unref === 'function') this._timer.unref();
    }
  }

  _key(resourceType, resourceId) {
    return `${resourceType}:${resourceId}`;
  }

  acquire(resourceType, resourceId, session) {
    const key = this._key(resourceType, resourceId);
    const existing = this.active.get(key);

    if (existing) {
      if (existing.sessionId === session.sessionId) {
        existing.expiresAt = Date.now() + this.timeout;
        return { acquired: true, message: 'تم تجديد القفل', lockId: key };
      }
      if (Date.now() > existing.expiresAt) {
        this.active.delete(key);
      } else {
        // رفض صريح — ليس خطأً، بل نتيجة. الواجهة تحتاج اسم الحاجز.
        return {
          acquired: false,
          message: `هذا السجل مقفل حالياً بواسطة ${existing.username}`,
          lockedBy: existing.username,
          lockedAt: existing.acquiredAt,
        };
      }
    }

    this.active.set(key, {
      sessionId: session.sessionId || 'unknown',
      userId: session.userId,
      username: session.username,
      acquiredAt: Date.now(),
      expiresAt: Date.now() + this.timeout,
    });

    return { acquired: true, message: 'تم الحصول على القفل', lockId: key };
  }

  release(resourceType, resourceId, session) {
    const key = this._key(resourceType, resourceId);
    const existing = this.active.get(key);

    if (!existing) {
      // تحرير بلا قفل: النتيجة المطلوبة متحققة أصلًا (idempotent)
      return { released: true, message: 'لا يوجد قفل' };
    }

    if (existing.userId !== session.userId && session.role !== 'admin') {
      return { released: false, message: 'لا يمكنك تحرير قفل مستخدم آخر' };
    }

    this.active.delete(key);
    return { released: true, message: 'تم تحرير القفل' };
  }

  check(resourceType, resourceId) {
    const key = this._key(resourceType, resourceId);
    const existing = this.active.get(key);

    if (!existing) return { locked: false };

    if (Date.now() > existing.expiresAt) {
      this.active.delete(key);
      return { locked: false };
    }

    return {
      locked: true,
      lockedBy: existing.username,
      lockedAt: existing.acquiredAt,
      expiresAt: existing.expiresAt,
    };
  }

  list() {
    const out = [];
    const now = Date.now();
    for (const [key, lock] of this.active.entries()) {
      if (now <= lock.expiresAt) {
        const [resourceType, resourceId] = key.split(':');
        out.push({
          resourceType,
          resourceId,
          username: lock.username,
          acquiredAt: lock.acquiredAt,
          expiresAt: lock.expiresAt,
          remainingTime: lock.expiresAt - now,
        });
      }
    }
    return out;
  }

  cleanup() {
    const now = Date.now();
    let n = 0;
    for (const [key, lock] of this.active.entries()) {
      if (now > lock.expiresAt) { this.active.delete(key); n++; }
    }
    return n;
  }

  dispose() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this.active.clear();
  }
}

// ══════════════════════════════════════════════════════════════════
// أدوات تحقق
// ══════════════════════════════════════════════════════════════════
function requireString(route, input, field) {
  const v = input ? input[field] : undefined;
  if (v === undefined || v === null || String(v).trim() === '') {
    throw new ValidationError(route, field, `الحقل «${field}» مطلوب`);
  }
  return v;
}

function requireSession(route, input) {
  const s = input ? input.session : undefined;
  if (!s || typeof s !== 'object') {
    throw new ValidationError(route, 'session', 'الجلسة مطلوبة');
  }
  if (!s.userId && s.userId !== 0) {
    throw new ValidationError(route, 'session.userId', 'معرّف المستخدم مطلوب في الجلسة');
  }
  return s;
}

function appVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')).version;
  } catch (_) {
    return null;
  }
}

// ══════════════════════════════════════════════════════════════════
// LocalBackend
// ══════════════════════════════════════════════════════════════════
class LocalBackend {
  /**
   * @param {object} opts
   * @param {import('../db').AppDatabase} opts.db قاعدة مفتوحة — مطلوبة، لا تُخترع
   */
  constructor({ db, lan } = {}) {
    this.db = db || null;
    this.lan = lan || null;
    this._locks = new LockRegistry();
    this.version = appVersion();

    // مساحات الأسماء — الواجهة الوحيدة المسموح للطبقات الأعلى استخدامها
    const self = this;
    this.network = {
      localIps: () => self.networkLocalIps(),
      currentConfig: () => self.networkCurrentConfig(),
      ping: () => self.networkPing(),
      clientInfo: () => self.networkOp('clientInfoLocal'),
      connectedClients: () => self.networkOp('connectedClients'),
      pairingPin: () => self.networkOp('pairingPin'),
      discover: () => self.networkOp('discover'),
      testConnection: (input) => self.networkOp('testConnection', input),
    };
    this.whatsapp = {
      status: () => self.whatsappStatus(),
    };
    this.locks = {
      acquire: (input) => self.locksAcquire(input),
      release: (input) => self.locksRelease(input),
      check: (input) => self.locksCheck(input),
      list: (input) => self.locksList(input),
    };
  }

  // ── الشبكة المحلية ─────────────────────────────────────────────
  networkLocalIps() {
    const interfaces = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name] || []) {
        if (iface.family === 'IPv4' && !iface.internal) {
          ips.push({ name, address: iface.address });
        }
      }
    }
    return { ips };
  }

  networkCurrentConfig() {
    // الصدق الكامل: هذا المنتج محلي، وكل حقل شبكي null/false لأن لا شبكة.
    return {
      mode: 'local',
      isNetworkMode: false,
      port: null,
      serverIP: null,
      clientMode: false,
    };
  }

  networkPing() {
    return {
      success: true,
      serverName: os.hostname(),
      version: this.version,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * عملية شبكة عبر خدمة LAN المحقونة (src/net/service.js).
   * بلا حقن: ردّ صادق «غير مهيّأة» — لا نجاح ولا قائمة فارغة موهِمة.
   */
  networkOp(method, input) {
    if (!this.lan || typeof this.lan[method] !== 'function') {
      return { success: false, error: 'خدمة الشبكة المحلية غير مهيّأة على هذا الجهاز', code: 'LAN_NOT_CONFIGURED' };
    }
    return this.lan[method](input);
  }

  // ── الأقفال ────────────────────────────────────────────────────
  locksAcquire(input) {
    const route = 'api/lock/acquire';
    const resourceType = requireString(route, input, 'resourceType');
    const resourceId = requireString(route, input, 'resourceId');
    const session = requireSession(route, input);
    return this._locks.acquire(resourceType, resourceId, session);
  }

  locksRelease(input) {
    const route = 'api/lock/release';
    const resourceType = requireString(route, input, 'resourceType');
    const resourceId = requireString(route, input, 'resourceId');
    const session = requireSession(route, input);
    return this._locks.release(resourceType, resourceId, session);
  }

  locksCheck(input) {
    const route = 'api/lock/check';
    const resourceType = requireString(route, input, 'resourceType');
    const resourceId = requireString(route, input, 'resourceId');
    return this._locks.check(resourceType, resourceId);
  }

  locksList(input) {
    const route = 'api/lock/list';
    const session = requireSession(route, input);
    if (session.role !== 'admin') {
      throw new ForbiddenError(route, 'غير مصرح — للمسؤولين فقط');
    }
    const locks = this._locks.list();
    return { locks, count: locks.length };
  }

  // ── واتساب ─────────────────────────────────────────────────────
  whatsappStatus() {
    // الحقيقة: لا بوابة، فلا اتصال. ليست نجاحًا وهميًا — بل نفي صريح.
    return {
      ok: true,
      connected: false,
      status: 'disabled',
      reason: 'not_configured',
    };
  }

  // ── مزامنة الفروع ───────────────────────────────────────────────
  // التنفيذ الحقيقي في main/elos-db فوق خدمة الهب؛ هنا لا هب محقون،
  // فالحالة صادقة: غير مهيأة، بلا ادعاء اتصال أو مزامنة.
  branchSyncStatus() {
    return { configured: false, error: 'خدمة المزامنة غير مهيأة على هذا الجهاز', queued: null, cursor: null, pending: null };
  }
  branchSyncNow() {
    return { success: false, result: { error: 'خدمة المزامنة غير مهيأة على هذا الجهاز' }, status: { configured: false } };
  }

  // ── التوجيه ────────────────────────────────────────────────────
  /**
   * يستدعي عملية بمسارها.
   * @param {string} route مسار من العقد
   * @param {object} input مدخلات العملية
   * @returns {object} مخرجات العملية كما هي موثّقة في العقد
   * @throws {UnknownRouteError} المسار ليس في العقد
   * @throws {NotSupportedError} العملية قرارها (B) أو (C)
   */
  call(route, input = {}) {
    const op = BY_ROUTE.get(route);
    if (!op) throw new UnknownRouteError(route);

    if (op.decision !== 'A') {
      throw new NotSupportedError(route, op.feature, op.reason);
    }

    switch (op.impl) {
      case 'network.localIps': return this.networkLocalIps();
      case 'network.currentConfig': return this.networkCurrentConfig();
      case 'network.ping': return this.networkPing();
      case 'network.clientInfo': return this.networkOp('clientInfoLocal');
      case 'network.connectedClients': return this.networkOp('connectedClients');
      case 'network.registerClient': return this.networkOp('registerClient', input);
      case 'network.removeClient': return this.lan
        ? this.lan.clientAction('remove', input) : this.networkOp('connectedClients');
      case 'network.renameClient': return this.lan
        ? this.lan.clientAction('rename', input) : this.networkOp('connectedClients');
      case 'network.blockClient': return this.lan
        ? this.lan.clientAction('block', input) : this.networkOp('connectedClients');
      case 'network.clientHeartbeat': return { success: true, timestamp: new Date().toISOString() };
      case 'network.pairingPin': return this.networkOp('pairingPin');
      case 'network.pairingPinRegenerate': return this.lan
        ? this.lan.pairingPin({ regenerate: true }) : this.networkOp('pairingPin');
      case 'network.discover': return this.networkOp('discover');
      case 'network.testConnection': return this.networkOp('testConnection', input);
      case 'locks.acquire': return this.locksAcquire(input);
      case 'locks.release': return this.locksRelease(input);
      case 'locks.check': return this.locksCheck(input);
      case 'locks.list': return this.locksList(input);
      case 'whatsapp.status': return this.whatsappStatus();
      case 'hub.branchSyncStatus': return this.branchSyncStatus();
      case 'hub.branchSyncNow': return this.branchSyncNow();
      default:
        // عقد يقول A لكن لا تنفيذ — خطأ برمجي، لا يُخفى بنجاح
        throw new NotSupportedError(route, op.feature, 'العملية معلنة (A) لكن غير موصولة بتنفيذ');
    }
  }

  /** كل المسارات في العقد */
  routes() {
    return OPERATIONS.map((op) => op.route);
  }

  dispose() {
    this._locks.dispose();
  }
}

module.exports = { LocalBackend, LockRegistry, LOCK_TIMEOUT, CODES };
