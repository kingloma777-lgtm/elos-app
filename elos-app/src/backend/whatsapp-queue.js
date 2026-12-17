'use strict';

/**
 * 💬 طابور إرسال واتساب — جانب التطبيق (كود مملوك).
 *
 * لا مزوّد حقيقي هنا ولا ادّعاء اتصال: `wa-status` يظل disconnected
 * حتى يصل عميل فعلي. الناقص كان محرك الطابور نفسه قابلًا للاختبار
 * بمزوّد مُتحكَّم فيه: إدخال مُتحقق منه، منع تكرار، سقف يومي/إحماء،
 * عامل إرسال بدورة حياة صريحة (disconnected/qr/connected/paused)،
 * إعادة محاولة بتراجع، تصنيف فشل دائم/عابر، وسجل تسليم — بلا أسرار
 * في السجلات (الرقم مقنّع، ورسائل المزوّد تُنقّى).
 *
 * عقد المزوّد (يُحقن؛ المحاكاة في الاختبارات تمارس هذا الكود نفسه):
 *   provider.authState() -> {status:'disconnected'|'qr'|'connected'|'paused', qr?, number?}
 *   provider.send({phone_e164, message, idempotency_key})
 *     -> {ok:true, provider_id?} | {ok:false, code, message}
 *   أكواد دائمة: bad_phone | no_whatsapp | blocked
 *   غيرها عابر: يُعاد حتى MAX_ATTEMPTS ثم failed.
 */

const crypto = require('crypto');
const { readSetting } = require('./settings');
const { withTransaction } = require('./tx');
const country = require('./country');
const { waStatus } = require('./wa-status');

const MAX_ATTEMPTS = 5;
const MAX_PENDING = 1000;
const MAX_MESSAGE = 4000;
const DEDUPE_WINDOW_MS = 24 * 3600000;
const PERMANENT = { bad_phone: 'bad_phone', no_whatsapp: 'no_whatsapp', blocked: 'failed', invalid: 'bad_phone' };

class WhatsAppQueueError extends Error {
  constructor(code, message, status = 400) {
    super(message); this.name = 'WhatsAppQueueError'; this.code = code; this.status = status;
  }
}

let _nowMs = () => Date.now();
function _setClock(fn) { _nowMs = typeof fn === 'function' ? fn : () => Date.now(); }
const stampOf = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

function maskPhone(e164) {
  const s = String(e164 || '');
  return s.length <= 4 ? '****' : s.slice(0, 3) + '****' + s.slice(-2);
}

/** تنقية خطأ مزوّد: لا توكنات/أرقام كاملة في السجل أو الرد. */
function sanitizeProviderError(v) {
  return String(v == null ? 'provider_error' : v)
    .replace(/(token|secret|password|authorization|bearer)\s*[:=]?\s*\S+/gi, '$1=[redacted]')
    .replace(/\+?\d{10,15}/g, (m) => maskPhone(m))
    .slice(0, 200);
}

function backoffMs(attempts) {
  return Math.min(3600000, 30000 * Math.pow(2, Math.max(0, attempts - 1)));
}

class WhatsAppQueue {
  constructor({ db, provider = null, log = null } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لطابور واتساب');
    this.app = db;
    this.provider = provider;
    this.log = log || (() => {});
    this._processing = null;
  }
  get conn() { return this.app.db; }

  settings() {
    const get = (k, d) => { const v = readSetting(k, this.conn); return v == null ? d : v; };
    return {
      enabled: get('whatsappEnabled', '0') === '1',
      riskAccepted: get('whatsappRiskAccepted', '0') === '1',
      autoSend: get('whatsappAutoSend', '0') === '1',
    };
  }

  /** حالة صادقة: بلا مزوّد = disconnected دائمًا. */
  authState() {
    if (!this.provider || typeof this.provider.authState !== 'function') {
      return { status: 'disconnected', qr: null, number: null, provider: 'none' };
    }
    try {
      const s = this.provider.authState() || {};
      const status = ['disconnected', 'qr', 'connected', 'paused'].includes(s.status) ? s.status : 'disconnected';
      return { status, qr: status === 'qr' ? (s.qr || null) : null,
        number: status === 'connected' ? (s.number || null) : null, provider: 'injected' };
    } catch (e) {
      this.log(`[WA] authState failed: ${sanitizeProviderError(e && e.message)}`);
      return { status: 'disconnected', qr: null, number: null, provider: 'injected' };
    }
  }

  status() {
    const base = waStatus(this.conn);
    const auth = this.authState();
    return { ...base, status: auth.status, connected: auth.status === 'connected',
      qr: auth.qr, number: auth.number, provider: auth.provider,
      workerSkip: base.pendingCount > 0
        ? (!base.enabled ? 'الخدمة غير مفعّلة'
          : auth.status !== 'connected' ? `غير متصل (${auth.status})` : null)
        : null };
  }

  /**
   * إدخال رسالة. {phone, message, customer_name?, origin?, idempotency_key?}
   * يرفض بصراحة لو الخدمة مقفولة/المخاطرة غير مقبولة — صف «معلّق للأبد»
   * بلا تنبيه وعد كاذب؛ والرد يقول queued_not_sent حين لا اتصال.
   */
  enqueue(p = {}) {
    const s = this.settings();
    if (!s.enabled) throw new WhatsAppQueueError('wa_disabled', 'خدمة واتساب غير مفعّلة من الإعدادات', 409);
    if (!s.riskAccepted) throw new WhatsAppQueueError('wa_risk_not_accepted', 'لازم قبول مخاطرة الإرسال من الإعدادات أولًا', 409);
    const message = String(p.message == null ? '' : p.message).trim();
    if (!message) throw new WhatsAppQueueError('validation', 'نص الرسالة فارغ');
    if (message.length > MAX_MESSAGE) throw new WhatsAppQueueError('validation', `الرسالة أطول من ${MAX_MESSAGE} حرف`);
    const profile = country.get ? country.get({}) : country.DEFAULT;
    const norm = country.normalizePhone(p.phone, profile);
    if (!norm.ok) throw new WhatsAppQueueError('bad_phone', 'رقم الموبايل غير صحيح');
    const idem = p.idempotency_key
      ? String(p.idempotency_key).trim()
      : crypto.createHash('sha256').update(norm.e164 + '|' + message).digest('hex');
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(idem)) {
      throw new WhatsAppQueueError('validation', 'مفتاح عدم التكرار غير صحيح');
    }
    const origin = /^[a-z_]{1,40}$/.test(String(p.origin || '')) ? String(p.origin) : 'outbound';
    const db = this.conn;
    let result;
    withTransaction(db, () => {
      // تكرار: نفس الرقم+النص معلّق، أو أُرسل داخل نافذة منع التكرار.
      const since = stampOf(_nowMs() - DEDUPE_WINDOW_MS);
      const dup = db.prepare(`SELECT id, status FROM whatsapp_send_queue
        WHERE phone_e164 = ? AND message_text = ?
          AND (status IN ('pending','sending') OR (status = 'sent' AND sent_at >= ?))
        ORDER BY id DESC LIMIT 1`).get(norm.e164, message, since);
      if (dup) { result = { duplicate: true, queue_id: dup.id, status: dup.status }; return; }
      const pending = db.prepare("SELECT COUNT(*) n FROM whatsapp_send_queue WHERE status IN ('pending','sending')").get().n;
      if (pending >= MAX_PENDING) {
        throw new WhatsAppQueueError('queue_full', 'طابور واتساب ممتلئ — استنى الإرسال', 429);
      }
      const info = db.prepare(`INSERT INTO whatsapp_send_queue
        (phone_raw, phone_e164, customer_name, message_text, origin, status)
        VALUES (?, ?, ?, ?, ?, 'pending')`)
        .run(String(p.phone), norm.e164,
          p.customer_name ? String(p.customer_name).slice(0, 80) : null, message, origin);
      result = { duplicate: false, queue_id: Number(info.lastInsertRowid), status: 'pending' };
    });
    const auth = this.authState();
    return { ok: true, ...result, phone_masked: maskPhone(norm.e164),
      delivery: auth.status === 'connected' ? 'queued' : 'queued_not_sent',
      reason: auth.status === 'connected' ? null : `غير متصل (${auth.status}) — الرسالة في الطابور ولم تُرسل` };
  }

  logDelivery(row, status, detail) {
    try {
      this.conn.prepare(`INSERT INTO whatsapp_send_log (queue_id, phone_e164, status, detail)
        VALUES (?, ?, ?, ?)`).run(row.id, row.phone_e164, status, sanitizeProviderError(detail));
    } catch (_e) { /* السجل لا يُسقط الإرسال */ }
  }

  /**
   * دورة عامل واحدة: يحترم التفعيل/الاتصال/السقف اليومي، يطالب بالصف
   * (pending→sending بشرط) قبل الإرسال فلا يُرسل مرتين، ويصنّف الفشل.
   * opts: {limit, force} — force يتجاوز موعد إعادة المحاولة فقط.
   */
  async processOnce(opts = {}) {
    if (this._processing) return this._processing;
    this._processing = this._process(opts).finally(() => { this._processing = null; });
    return this._processing;
  }

  async _process(opts) {
    const s = this.settings();
    const auth = this.authState();
    const summary = { sent: 0, failed: 0, retried: 0, skipped: 0, reason: null };
    if (!s.enabled || !s.riskAccepted) { summary.reason = 'disabled'; return summary; }
    if (auth.status !== 'connected' || !this.provider) { summary.reason = auth.status; return summary; }
    const st = waStatus(this.conn);
    let budget = Math.max(0, (st.dailyCap || 0) - (st.sentToday || 0));
    const limit = Math.min(50, Math.max(1, parseInt(opts.limit, 10) || 10));
    budget = Math.min(budget, limit);
    if (budget <= 0) { summary.reason = 'daily_cap'; return summary; }

    // صفوف عالقة في sending من عملية ماتت: ترجع pending بعد 10 دقائق.
    try {
      this.conn.prepare(`UPDATE whatsapp_send_queue SET status='pending'
        WHERE status='sending' AND created_at < datetime('now','localtime','-10 minutes')`).run();
    } catch (_e) {}

    const rows = this.conn.prepare(`SELECT * FROM whatsapp_send_queue
      WHERE status = 'pending' ORDER BY id LIMIT ?`).all(budget);
    for (const row of rows) {
      if (!opts.force && row.attempts > 0 && row.last_error) {
        const m = /retry_at=(\d+)/.exec(row.last_error);
        if (m && Number(m[1]) > _nowMs()) { summary.skipped++; continue; }
      }
      const claimed = this.conn.prepare(
        "UPDATE whatsapp_send_queue SET status='sending' WHERE id=? AND status='pending'").run(row.id).changes;
      if (claimed !== 1) { summary.skipped++; continue; }
      let res;
      try {
        res = await this.provider.send({
          phone_e164: row.phone_e164, message: row.message_text,
          idempotency_key: 'waq-' + row.id,
        });
      } catch (e) {
        res = { ok: false, code: 'provider_error', message: e && e.message };
      }
      if (res && res.ok) {
        const now = stampOf(_nowMs());
        this.conn.prepare(`UPDATE whatsapp_send_queue SET status='sent', sent_at=?,
          attempts=attempts+1, last_error=NULL, receipt_html=NULL WHERE id=?`).run(now, row.id);
        this.logDelivery(row, 'sent', res.provider_id ? 'provider:' + String(res.provider_id).slice(0, 64) : 'sent');
        summary.sent++;
        continue;
      }
      const code = String((res && res.code) || 'provider_error');
      const cleanMsg = sanitizeProviderError(res && res.message);
      const attempts = (Number(row.attempts) || 0) + 1;
      const permanent = PERMANENT[code];
      if (permanent || attempts >= MAX_ATTEMPTS) {
        const finalStatus = permanent || 'failed';
        this.conn.prepare(`UPDATE whatsapp_send_queue SET status=?, attempts=?, last_error=? WHERE id=?`)
          .run(finalStatus, attempts, `${code}: ${cleanMsg}`, row.id);
        this.logDelivery(row, finalStatus, `${code}: ${cleanMsg}`);
        summary.failed++;
      } else {
        const retryAt = _nowMs() + backoffMs(attempts);
        this.conn.prepare(`UPDATE whatsapp_send_queue SET status='pending', attempts=?, last_error=? WHERE id=?`)
          .run(attempts, `${code}: ${cleanMsg} retry_at=${retryAt}`, row.id);
        this.logDelivery(row, 'retry', `${code}: ${cleanMsg}`);
        summary.retried++;
      }
      this.log(`[WA] queue ${row.id} -> ${maskPhone(row.phone_e164)} ${code}`);
    }
    return summary;
  }

  cancel(queueId) {
    const ch = this.conn.prepare(`UPDATE whatsapp_send_queue SET status='cancelled'
      WHERE id=? AND status='pending'`).run(Number(queueId)).changes;
    return { ok: ch === 1, cancelled: ch === 1 };
  }
}

module.exports = {
  WhatsAppQueue, WhatsAppQueueError, maskPhone, sanitizeProviderError,
  backoffMs, MAX_ATTEMPTS, _setClock,
};
