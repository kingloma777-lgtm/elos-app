// ═══════════════════════════════════════════════════════════════════════════
// main/mobile-inbox.js — صندوق طلبات الموبايل الآمن (P0 — docs/v5/P0-safe-queue-design.md 4)
// ───────────────────────────────────────────────────────────────────────────
// الدورة (tick):
//   flushAcks()  ← إغلاقات اتنفّذت محلياً والشبكة وقعت قبل ما توصل
//   claim        ← حجز ذرّي بـ lease 90 ث (أو pull القديم لو البروكسي رجّع 404)
//   لكل صف:  لوج محلي (applying) → [فحص «اتنفّذ قبل كده؟» لو مشبوه] → تنفيذ →
//            لوج (نهائي) + audit_log → complete (3 محاولات، والباقي من اللوج)
//
// ليه لوج محلي بدل transaction واحدة (4.1): handleProtocolRequest async ومشترك مع
// الكاشير/الشبكة، فلفّه في BEGIN بيبلع شغل غيره. نافذة الخطر الوحيدة = سقوط العملية
// بين التنفيذ وتحديث اللوج (مللي ثواني، من غير شبكة) → recoverOrphans() + المسابر.
//
// القاعدة الذهبية: **إعادة إرسال الإغلاق عمرها ما بتعيد التنفيذ**. الطلب اللي
// موجود في اللوج بحالة نهائية بيتقفل من اللوج بس.
//
// المؤقّت adaptive (قيد 2.5): «سخن» 5 ث لمدة 10 دقايق بعد أي طلب فعلي،
// «بارد» 45 ث (أو nextPollMs من البروكسي لو أكبر)، backoff 5→60 ث على الخطأ.
// MEDIUM-3 (مراجعة 4.1.0): الإقلاع وفتح اللوحة بيسخّنوا **بس** لو المحل بيستخدم طلبات
// الموبايل فعلاً (isMobileActive: حجز طلب في آخر 7 أيام أو بائع نشط في cloud_members)،
// أو (للوحة) فيه فاتورة موبايل مفتوحة. غير كده بارد — محل مابيستخدمش الموبايل مايخبطش
// البروكسي كل 5 ث 10 دقايق مع كل تشغيل.
// ═══════════════════════════════════════════════════════════════════════════

'use strict';

const handlersLib = require('./mobile-request-handlers');
const { ensureMobileRequestAppliedTable } = require('../db/mobile-request-applied');

const LIMIT = 20;
const LEASE_SECONDS = 90;
const RENEW_EVERY_MS = 30000;
const LEASE_SAFETY_MS = 5000;        // مانبدأش صف فاضل على lease-ه أقل من كده من غير تجديد مؤكّد
const HOT_MS = 5000;
const COLD_MS = 45000;
const HOT_WINDOW_MS = 10 * 60 * 1000;
const ACTIVE_LOOKBACK_DAYS = 7;
const MORE_DELAY_MS = 500;
const BACKOFF_MS = [5000, 10000, 20000, 40000, 60000];
const LEGACY_RETRY_MS = 10 * 60 * 1000; // بروكسي قديم (404) → نجرّب /claim تاني بعد 10 دقايق
const ACK_DELAYS_MS = [0, 2000, 5000];
const SINCE_MARGIN_MS = 5 * 60 * 1000;  // نافذة المسابر: أول حجز ناقص 5 دقايق (فرق ساعة الجهاز عن السيرفر)
const FIRST_DELAY_MS = 15000;
const LOCAL_RETENTION_DAYS = 90;
const TERMINAL = new Set(['applied', 'applied_with_warnings', 'rejected']);

function pad(n) { return String(n).padStart(2, '0'); }
// نفس شكل datetime('now','localtime') في SQLite
function localStamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function parseLocalStamp(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}
function parseJson(s) { if (s == null) return null; try { return JSON.parse(s); } catch (_) { return null; } }
const toJson = (v) => (v == null ? null : JSON.stringify(v));

// 🌿 توجيه الفرع — اتنقل من processMobileRequests بالحرف (WP3).
//    التوجيه بيتفعل **بس** لما الجهاز بيسحب من حساب المحل (نطاق الشركة branch_id=0).
//    حساب فرع M145 = طابور مستقل خاص بالفرع، بنسيبه من غير فلتر.
//    أي غموض → null = السلوك القديم حرفيًا.
function resolveInboxScope(db, readSetting) {
  let mobileShopId = null;
  try { mobileShopId = (readSetting && readSetting('mobile_link_shop_id', db)) || null; } catch (_) { /* ignore */ }
  let targetBranchId = null;
  let includeUntargeted = false;
  try {
    const companyAcc = db.prepare(
      "SELECT value FROM settings WHERE key = 'mobile_link_shop_id' AND branch_id = 0"
    ).get();
    const isCompanyQueue = !mobileShopId || (companyAcc && companyAcc.value === mobileShopId);
    if (isCompanyQueue) {
      const ctl = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
      const myBranch = ctl && ctl.branch_id != null ? Number(ctl.branch_id) : 1;
      let isHq = true;
      try {
        const me = db.prepare('SELECT is_hq FROM branches WHERE id = ?').get(myBranch);
        isHq = !me || me.is_hq === 1;
      } catch (_) { /* مفيش جدول فروع → جهاز وحيد يتعامل كإدارة */ }
      targetBranchId = myBranch;
      // الموبايلات القديمة مش بتختم فرع (target NULL) — جهاز الإدارة هو اللي بيلتقطها
      includeUntargeted = isHq;
    }
  } catch (_) { targetBranchId = null; includeUntargeted = false; }
  return { mobileShopId, targetBranchId, includeUntargeted };
}

/**
 * deps:
 *   db, transport, getBridge, log, recordError
 *   getClaimedBy()            → "<machine>:<branch>:v<ver>"
 *   isSyncRunning()           → دورة الرفع شغالة؟ (المؤقّت السريع بيستنى)
 *   isReady()                 → transport + bridge جاهزين
 *   readSetting(key, db)
 *   notifyManualCheck(req, outcome)  → إشعار «محتاج مراجعة يدوية»
 *   notifyWalletSms(payload)
 *   scheduleSyncSoon()        → رفع سريع بعد طلب ناجح (debounce عند المنادي)
 *   handlers                  → (اختياري، للاختبار) بديل createHandlers
 *   now(), timers {setTimeout, clearTimeout, setInterval, clearInterval}, sleep(ms)
 */
function createMobileInbox(deps) {
  const db = deps.db;
  const transport = deps.transport;
  const log = deps.log || (() => {});
  const recordError = deps.recordError || (() => {});
  const now = deps.now || (() => Date.now());
  const timers = deps.timers || { setTimeout, clearTimeout, setInterval, clearInterval };
  const sleep = deps.sleep || ((ms) => new Promise(r => timers.setTimeout(r, ms)));
  const isSyncRunning = deps.isSyncRunning || (() => false);
  const getClaimedBy = deps.getClaimedBy || (() => 'unknown:0:v0');
  const notifyManualCheck = deps.notifyManualCheck || (() => {});
  const scheduleSyncSoon = deps.scheduleSyncSoon || (() => {});
  const readSetting = deps.readSetting || null;
  const resolveScope = deps.resolveScope || (() => resolveInboxScope(db, readSetting));
  const isReady = deps.isReady || (() => !!(transport.isConfigured && transport.isConfigured() && deps.getBridge && deps.getBridge()));
  const hasMobileLink = deps.hasMobileLink || (() => {
    try { return !!resolveScope().mobileShopId; } catch (_) { return false; }
  });
  const handlers = deps.handlers || handlersLib.createHandlers({
    db, getBridge: deps.getBridge, log, notifyWalletSms: deps.notifyWalletSms,
    requestFullSync: deps.requestFullSync, requestMembersPull: deps.requestMembersPull,
  });

  try { ensureMobileRequestAppliedTable(db); } catch (e) { recordError('mobileInbox.ensureTable', e); }

  const state = {
    busy: false,
    started: false,
    timer: null,
    hotUntil: 0,
    backoffIdx: 0,
    claimRetryAt: 0,     // > now = البروكسي قديم، استخدم pull/complete
    lastDelay: null,
    lastResult: null,
    noAdminLogged: false,
  };

  // ─────────────────────────── اللوج المحلي ───────────────────────────
  const q = {
    get: db.prepare('SELECT * FROM mobile_request_applied WHERE request_id = ?'),
    begin: db.prepare(`
      INSERT INTO mobile_request_applied
        (request_id, client_request_id, mobile_shop_id, type, attempt, state, payload_hash, payload,
         requested_by_user_id, requested_by_role, requested_by_name, seller_employee_local_id,
         claimed_by, mode, first_claimed_at, started_at)
      VALUES (@request_id, @client_request_id, @mobile_shop_id, @type, @attempt, 'applying', @payload_hash, @payload,
         @requested_by_user_id, @requested_by_role, @requested_by_name, @seller_employee_local_id,
         @claimed_by, @mode, @first_claimed_at, @started_at)
      ON CONFLICT(request_id) DO UPDATE SET
        state = 'applying', attempt = excluded.attempt, claimed_by = excluded.claimed_by, mode = excluded.mode,
        payload = excluded.payload, payload_hash = excluded.payload_hash,
        first_claimed_at = COALESCE(mobile_request_applied.first_claimed_at, excluded.first_claimed_at),
        -- اليتيم بيحتفظ بوقت بدايته الأصلي (مرساة نافذة المسابر)
        started_at = CASE WHEN mobile_request_applied.state = 'applying' THEN mobile_request_applied.started_at ELSE excluded.started_at END,
        finished_at = NULL, ack_at = NULL, ack_attempts = 0, next_ack_at_ms = 0, last_ack_error = NULL
    `),
    finish: db.prepare(`
      UPDATE mobile_request_applied
         SET state = @state, local_result = @local_result, warnings = @warnings, error = @error,
             error_code = @error_code, acting_user_id = @acting_user_id, finished_at = @finished_at,
             ack_at = NULL, ack_attempts = 0, next_ack_at_ms = 0, last_ack_error = NULL
       WHERE request_id = @request_id
    `),
    lost: db.prepare(`
      INSERT INTO mobile_request_applied (request_id, mobile_shop_id, type, attempt, state, claimed_by, mode, started_at)
      VALUES (?, ?, ?, ?, 'lost_lease', ?, ?, ?)
      ON CONFLICT(request_id) DO NOTHING
    `),
    // السيرفر رجّع صف اتقفل عندنا = إغلاقنا ماوصلش → نعيده بهوية الحجز الحالية
    rebind: db.prepare(`UPDATE mobile_request_applied
       SET mode = ?, claimed_by = COALESCE(?, claimed_by), ack_at = NULL, next_ack_at_ms = 0 WHERE request_id = ?`),
    acked: db.prepare('UPDATE mobile_request_applied SET ack_at = ?, last_ack_error = ? WHERE request_id = ?'),
    ackFail: db.prepare(`UPDATE mobile_request_applied
       SET ack_attempts = ack_attempts + 1, next_ack_at_ms = ?, last_ack_error = ? WHERE request_id = ?`),
    unacked: db.prepare(`SELECT * FROM mobile_request_applied
       WHERE ack_at IS NULL AND state IN ('applied','applied_with_warnings','rejected') AND next_ack_at_ms <= ?
       ORDER BY finished_at LIMIT 50`),
    orphans: db.prepare(`SELECT * FROM mobile_request_applied WHERE state = 'applying'`),
    cleanup: db.prepare(`DELETE FROM mobile_request_applied
       WHERE ack_at IS NOT NULL AND finished_at < datetime('now','localtime', ?)`),
    // lost_lease ماتنفّذش عندنا أصلاً؛ والـ ack اللي فشل 50 مرة = السيرفر مش هيقبله (Fable M5)
    cleanupStale: db.prepare(`DELETE FROM mobile_request_applied
       WHERE started_at < datetime('now','localtime','-30 days')
         AND (state = 'lost_lease' OR (ack_at IS NULL AND ack_attempts >= 50))`),
    // الـ payload (ممكن فيه نص رسالة محفظة) مالوش لازمة بعد الإغلاق بأسبوع
    clearPayload: db.prepare(`UPDATE mobile_request_applied SET payload = NULL
       WHERE payload IS NOT NULL AND ack_at IS NOT NULL AND finished_at < datetime('now','localtime','-7 days')`),
  };

  function audit(req, outcome, actingUserId) {
    try {
      const action = outcome.state === 'rejected' ? 'MOBILE_REQUEST_REJECTED' : 'MOBILE_REQUEST_APPLIED';
      db.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)').run(action, JSON.stringify({
        source: 'mobile',
        request_id: req.id,
        client_request_id: req.client_request_id || null,
        type: req.type,
        attempts: req.attempts == null ? null : req.attempts,
        state: outcome.state,
        requested_by_user_id: req.requested_by_user_id || null,
        requested_by_role: req.requested_by_role || null,
        requested_by_name: req.requested_by_name || null,
        seller_employee_local_id: req.seller_employee_local_id == null ? null : req.seller_employee_local_id,
        local_result: outcome.localResult || null,
        warnings: outcome.warnings || null,
        error: outcome.error || null,
        error_code: outcome.errorCode || null,
      }), actingUserId == null ? null : actingUserId);
    } catch (e) {
      recordError('mobileInbox.audit', e);
    }
  }

  function finish(req, outcome, actingUserId) {
    q.finish.run({
      request_id: req.id,
      state: outcome.state,
      local_result: toJson(outcome.localResult),
      warnings: toJson(outcome.warnings),
      error: outcome.error || null,
      error_code: outcome.errorCode || null,
      acting_user_id: actingUserId == null ? null : actingUserId,
      finished_at: localStamp(now()),
    });
    audit(req, outcome, actingUserId);
  }

  // ─────────────────────────── الإغلاق (ack) ───────────────────────────
  // mode='legacy' = اتسحب بـ /pull (الحاجز على السيرفر legacy:*) → /complete القديم دايماً.
  async function sendAck(row) {
    const localResult = parseJson(row.local_result);
    const warnings = parseJson(row.warnings);
    const useLegacy = row.mode === 'legacy' || now() < state.claimRetryAt;
    try {
      if (!useLegacy) {
        try {
          const r = await transport.completeMobileRequestV2({
            id: row.request_id, claimedBy: row.claimed_by, status: row.state,
            localResult, warnings, error: row.error, errorCode: row.error_code,
            attempt: row.attempt, mobileShopId: row.mobile_shop_id,
          });
          const outcome = r && r.outcome;
          if (outcome === 'conflict') {
            const cur = (r.current && r.current.status) || '?';
            log(`⚠️ Mobile request ${row.request_id}: السيرفر قافله بحالة تانية (${cur}) — مفيش إعادة محاولة`);
            q.acked.run(localStamp(now()), 'conflict:' + cur, row.request_id);
          } else if (outcome === 'not_found') {
            q.acked.run(localStamp(now()), 'not_found', row.request_id);
          } else {
            q.acked.run(localStamp(now()), null, row.request_id);
          }
          return true;
        } catch (e) {
          if (e && e.status === 404) {
            // البروكسي رجع لنسخة قديمة → /complete القديم
            state.claimRetryAt = now() + LEGACY_RETRY_MS;
          } else {
            throw e;
          }
        }
      }
      // /complete القديم بيقبل applied|rejected بس → التحذيرات جوّه local_result
      let status = row.state;
      let lr = localResult;
      if (status === 'applied_with_warnings') {
        status = 'applied';
        lr = Object.assign({}, lr || {}, { warnings: warnings || [] });
      }
      await transport.completeMobileRequest(row.request_id, status, lr, row.error, row.mobile_shop_id);
      q.acked.run(localStamp(now()), null, row.request_id);
      return true;
    } catch (e) {
      const n = (row.ack_attempts || 0) + 1;
      q.ackFail.run(now() + Math.min(Math.pow(2, n), 300) * 1000, String((e && e.message) || e).slice(0, 300), row.request_id);
      return false;
    }
  }

  async function ackWithRetry(requestId, ctx) {
    const delays = ctx && ctx.ackDown ? [0] : ACK_DELAYS_MS;
    for (const d of delays) {
      if (d) await sleep(d);
      const row = q.get.get(requestId);
      if (!row || row.ack_at) return true;
      if (await sendAck(row)) return true;
    }
    if (ctx) ctx.ackDown = true; // الشبكة واقعة — باقي الدفعة محاولة واحدة، والباقي من flushAcks
    return false;
  }

  async function flushAcks() {
    let sent = 0;
    for (const row of q.unacked.all(now())) {
      if (await sendAck(row)) sent++;
      else break; // الشبكة واقعة — مانفضلش نخبط
    }
    return sent;
  }

  // ─────────────────────────── المسابر ───────────────────────────
  function sinceFor(req, existing) {
    const anchors = [];
    if (req.first_claimed_at) { const t = Date.parse(req.first_claimed_at); if (Number.isFinite(t)) anchors.push(t); }
    if (existing && existing.started_at) { const t = parseLocalStamp(existing.started_at); if (t) anchors.push(t); }
    if (!anchors.length) anchors.push(now());
    return localStamp(Math.min(...anchors) - SINCE_MARGIN_MS);
  }

  // مشبوه (اتحجز قبل كده أو يتيم) → «اتنفّذ قبل كده؟» قبل أي تنفيذ
  function checkBeforeApply(req, since) {
    const pr = handlersLib.probeRequest(db, req.type, req.payload || {}, since);
    if (pr.found) {
      return {
        state: 'applied_with_warnings',
        // المسبار ممكن يرجّع النتيجة الأصلية (دفعة الجرد: نتيجة كل سطر) — غير كده {id, already_applied}
        localResult: pr.localResult || { id: pr.id == null ? null : pr.id, already_applied: true },
        warnings: [{ code: 'already_applied', existing_id: pr.id == null ? null : pr.id, message: 'الطلب ده لقيناه متنفّذ من محاولة سابقة — ماتعادش' }],
        error: null, errorCode: null,
      };
    }
    if (pr.unknown && handlersLib.needsManualCheckIfUnknown(req.type, req.payload)) {
      const money = handlersLib.isMoneyRequest(req.type, req.payload);
      return {
        state: 'rejected', localResult: null, warnings: null,
        error: 'مش قادرين نتأكد إن الطلب ده ماتنفّذش قبل كده' + (money ? ' (فيه فلوس)' : '') +
          ' — راجعه على الكمبيوتر وأعد إرساله لو ماتسجّلش',
        errorCode: 'needs_manual_check',
        manualCheck: true,
      };
    }
    return null; // ماتنفّذش قبل كده (أو نوع غير مالي) → تنفيذ عادي
  }

  // ─────────────────────────── تنفيذ صف ───────────────────────────
  async function processRow(req, ctx) {
    const existing = q.get.get(req.id);

    // في اللوج بحالة نهائية = اتنفّذ عندنا قبل كده → إغلاق من اللوج بس (double-claim)
    if (existing && TERMINAL.has(existing.state)) {
      log(`Mobile request ${req.id}: موجود في اللوج (${existing.state}) — إعادة إغلاق من غير تنفيذ`);
      q.rebind.run(ctx.mode, ctx.mode === 'claim' ? ctx.claimedBy : null, req.id);
      await ackWithRetry(req.id, ctx);
      return 'replayed';
    }

    // الـ lease ضاع (التجديد رجع من غير الصف، أو مفيش تجديد مؤكّد وهو قرّب يخلص)
    if (ctx.mode === 'claim' && (ctx.lost.has(req.id) || now() > ctx.confirmedUntil.get(req.id) - LEASE_SAFETY_MS)) {
      q.lost.run(req.id, ctx.scope.mobileShopId, req.type, req.attempts || 1, ctx.claimedBy, ctx.mode, localStamp(now()));
      log(`Mobile request ${req.id}: lost_lease — مش هيتنفّذ دلوقتي`);
      return 'lost_lease';
    }

    const attempts = req.attempts == null ? 1 : Number(req.attempts) || 1;
    const suspicious = attempts > 1 || (existing && existing.state === 'applying');
    const since = sinceFor(req, existing);

    q.begin.run({
      request_id: req.id,
      client_request_id: req.client_request_id || null,
      mobile_shop_id: ctx.scope.mobileShopId || null,
      type: req.type,
      attempt: attempts,
      payload_hash: handlersLib.payloadHash(req.payload),
      payload: toJson(req.payload || {}),
      requested_by_user_id: req.requested_by_user_id || null,
      requested_by_role: req.requested_by_role || null,
      requested_by_name: req.requested_by_name || null,
      seller_employee_local_id: req.seller_employee_local_id == null ? null : Number(req.seller_employee_local_id) || null,
      claimed_by: ctx.mode === 'claim' ? ctx.claimedBy : null,
      mode: ctx.mode,
      first_claimed_at: req.first_claimed_at || null,
      started_at: localStamp(now()),
    });

    let outcome = suspicious ? checkBeforeApply(req, since) : null;
    let actingUserId = ctx.adminId;

    if (!outcome) {
      const sess = ctx.ensureSession();
      actingUserId = sess ? sess.adminId : actingUserId;
      if (!sess) {
        outcome = { state: 'rejected', localResult: null, warnings: null, error: 'مفيش مستخدم admin نشط على الكمبيوتر', errorCode: 'no_admin' };
      } else {
        // 🎭 P3 D2: الهوية بتتحسب لكل طلب (انتحال يوزر العضو / admin / رفض member_unlinked|member_inactive)
        const ident = handlers.setSessionMeta(sess.sessionId, {
          id: req.id, type: req.type, client_request_id: req.client_request_id || null, created_at: req.created_at || null,
          requested_by_user_id: req.requested_by_user_id || null, requested_by_role: req.requested_by_role || null,
          requested_by_name: req.requested_by_name || null, seller_employee_local_id: req.seller_employee_local_id == null ? null : req.seller_employee_local_id,
        });
        if (ident && ident.ok === false) {
          outcome = ident.outcome;
        } else {
          if (ident && ident.userId != null) actingUserId = ident.userId;
          try {
            outcome = await handlers.apply(req, sess.sessionId);
          } catch (e) {
            recordError('applyMobileRequest', e);
            outcome = { state: 'rejected', localResult: null, warnings: null, error: (e && e.message) || 'خطأ غير متوقع أثناء التطبيق', errorCode: 'exception' };
          }
          const extra = (ident && ident.warnings) || [];
          if (extra.length && outcome.state !== 'rejected') {
            outcome = Object.assign({}, outcome, { state: 'applied_with_warnings', warnings: (outcome.warnings || []).concat(extra) });
          }
        }
        if (suspicious && handlersLib.looksAlreadyApplied(outcome)) {
          outcome = {
            state: 'applied_with_warnings', localResult: { already_applied: true }, errorCode: null, error: null,
            warnings: [{ code: 'already_applied', step: req.type, message: String(outcome.error || '').slice(0, 300) }],
          };
        }
        // التجديد رجع من غير الصف وإحنا في نص التنفيذ → جهاز تاني ممكن يكون حجزه (Fable M1b)
        if (ctx.mode === 'claim' && ctx.lost.has(req.id)) {
          outcome = Object.assign({}, outcome, {
            state: outcome.state === 'applied' ? 'applied_with_warnings' : outcome.state,
            warnings: (outcome.warnings || []).concat([{ code: 'lease_lost_during_apply', message: 'الحجز اتفقد أثناء التنفيذ — راجع إن مفيش تكرار' }]),
          });
        }
      }
    }

    finish(req, outcome, actingUserId);
    if (outcome.manualCheck) {
      try { notifyManualCheck(req, outcome); } catch (_) { /* كماليات */ }
    }
    if (outcome.state !== 'rejected') {
      try { scheduleSyncSoon(); } catch (_) { /* ignore */ }
    }
    await ackWithRetry(req.id, ctx);
    return outcome.state;
  }

  async function processBatch(rows, mode, scope, claimedBy, adminId) {
    const ctx = {
      mode, scope, claimedBy, adminId,
      lost: new Set(),
      confirmedUntil: new Map(),
      ackDown: false,
      session: null,
      ensureSession() {
        if (!this.session) this.session = handlers.createSystemSession();
        return this.session;
      },
    };
    const pending = new Set(rows.map(r => r.id));
    const t0 = now();
    for (const r of rows) ctx.confirmedUntil.set(r.id, mode === 'claim' ? t0 + LEASE_SECONDS * 1000 : Infinity);

    let renewTimer = null;
    let renewing = null;
    if (mode === 'claim' && rows.length) {
      renewTimer = timers.setInterval(() => {
        if (renewing || pending.size === 0) return renewing;
        const ids = [...pending];
        const sentAt = now();
        renewing = transport.renewMobileRequests(ids, claimedBy, LEASE_SECONDS, scope.mobileShopId)
          .then((renewed) => {
            const ok = new Set((renewed || []).map(String));
            for (const id of ids) {
              if (ok.has(id)) ctx.confirmedUntil.set(id, sentAt + LEASE_SECONDS * 1000);
              else ctx.lost.add(id);
            }
          })
          .catch((e) => { recordError('mobileInbox.renew', e); })
          .finally(() => { renewing = null; });
        return renewing;
      }, RENEW_EVERY_MS);
    }

    const results = [];
    try {
      for (const r of rows) {
        try {
          results.push(await processRow(r, ctx));
        } catch (e) {
          // خطأ في اللوج نفسه (SQLite) — الصف يفضل processing والـ lease يرجّعه
          recordError('mobileInbox.processRow', e);
          results.push('error');
        } finally {
          pending.delete(r.id);
        }
      }
    } finally {
      if (renewTimer) timers.clearInterval(renewTimer);
      if (ctx.session) handlers.dropSession(ctx.session.sessionId);
    }
    return results;
  }

  // ─────────────────────────── الدورة ───────────────────────────
  async function tick(opts) {
    const reason = (opts && opts.reason) || 'timer';
    if (state.busy) return { skipped: 'busy' };
    // دورة الرفع (60 ث) بتنادي tick بنفسها (reason='sync') — المؤقّت السريع بيستناها
    if (reason !== 'sync' && isSyncRunning()) return { skipped: 'sync_running' };
    if (!isReady()) return { skipped: 'not_ready' };
    if (reason === 'timer' && !hasMobileLink()) return { skipped: 'no_mobile_link' };

    state.busy = true;
    try {
      await flushAcks();

      const admin = handlers.findAdmin();
      if (!admin) {
        if (!state.noAdminLogged) log('Mobile requests: no active admin user found — skipping');
        state.noAdminLogged = true;
        return { skipped: 'no_admin' };
      }
      state.noAdminLogged = false;

      const scope = resolveScope();
      const claimedBy = getClaimedBy();
      let mode = now() >= state.claimRetryAt ? 'claim' : 'legacy';
      let rows = [];
      let nextPollMs = null;

      if (mode === 'claim') {
        try {
          const r = await transport.claimMobileRequests({
            limit: LIMIT, mobileShopId: scope.mobileShopId, targetBranchId: scope.targetBranchId,
            includeUntargeted: scope.includeUntargeted, claimedBy, leaseSeconds: LEASE_SECONDS,
            supportedTypes: handlersLib.SUPPORTED_TYPES,
          });
          rows = r.requests || [];
          nextPollMs = r.nextPollMs || null;
        } catch (e) {
          if (e && e.status === 404) {
            log('Mobile requests: البروكسي مافيهوش /claim — وضع legacy لمدة 10 دقايق');
            state.claimRetryAt = now() + LEGACY_RETRY_MS;
            mode = 'legacy';
          } else {
            throw e;
          }
        }
      }
      if (mode === 'legacy') {
        rows = await transport.pullMobileRequests(LIMIT, scope.mobileShopId, scope.targetBranchId, scope.includeUntargeted) || [];
      }

      // صف راجع بحالة نهائية (مثلاً اترفض max_attempts) = مفيش حاجة نعملها
      rows = rows.filter(r => r && r.id && (!r.status || r.status === 'pending' || r.status === 'processing'));
      if (rows.length) {
        state.hotUntil = now() + HOT_WINDOW_MS;
        log(`Processing ${rows.length} mobile request(s) [${mode}]...`);
        await processBatch(rows, mode, scope, claimedBy, admin.id);
      }
      state.backoffIdx = 0;
      return { claimed: rows.length, mode, nextPollMs, more: rows.length >= LIMIT };
    } catch (e) {
      state.backoffIdx = Math.min(state.backoffIdx + 1, BACKOFF_MS.length);
      recordError('mobileInbox.tick', e);
      return { error: (e && e.message) || String(e), status: e && e.status, nextPollMs: e && e.body && Number(e.body.nextPollMs) || null };
    } finally {
      state.busy = false;
    }
  }

  function computeDelay(res) {
    res = res || {};
    if (res.error) {
      const d = BACKOFF_MS[Math.max(0, state.backoffIdx - 1)];
      return Math.max(d, res.nextPollMs || 0);
    }
    if (res.skipped === 'busy' || res.skipped === 'sync_running') return HOT_MS;
    if (res.skipped) return COLD_MS;
    if (res.more) return MORE_DELAY_MS;
    const np = Number(res.nextPollMs) || 0;
    if (now() < state.hotUntil) return np > COLD_MS ? np : HOT_MS; // البروكسي بيخنق مركزياً → نحترمه
    return Math.max(COLD_MS, np);
  }

  function schedule(delay) {
    if (!state.started) return;
    if (state.timer) timers.clearTimeout(state.timer);
    state.lastDelay = delay;
    state.timer = timers.setTimeout(() => { state.timer = null; runTimerTick(); }, delay);
    if (state.timer && state.timer.unref) state.timer.unref();
  }

  async function runTimerTick() {
    let res;
    try { res = await tick({ reason: 'timer' }); } catch (e) { recordError('mobileInbox.timer', e); res = { error: e.message }; }
    state.lastResult = res;
    const delay = computeDelay(res);
    schedule(delay);
    return { res, delay };
  }

  // ─────────────────────────── اليتامى ───────────────────────────
  // صف applying من غير نهاية = البرنامج وقع بين التنفيذ وتحديث اللوج.
  //   أثره موجود → applied_with_warnings/already_applied (والإغلاق من اللوج)
  //   مش عارفين ونوعه فيه فلوس → rejected/needs_manual_check + إشعار
  //   غير كده → يفضل applying، ولما الـ lease يخلص ويرجع في claim (attempts>1)
  //            بيتفحص تاني ويتنفّذ تحت lease (مش هنا من غير حجز).
  function recoverOrphans() {
    const out = { found: 0, manual: 0, left: 0 };
    let adminId = null;
    try { const a = handlers.findAdmin(); adminId = a ? a.id : null; } catch (_) { /* ignore */ }
    for (const row of q.orphans.all()) {
      try {
        const payload = parseJson(row.payload) || {};
        const req = {
          id: row.request_id, type: row.type, payload, attempts: row.attempt,
          client_request_id: row.client_request_id, requested_by_user_id: row.requested_by_user_id,
          requested_by_role: row.requested_by_role, requested_by_name: row.requested_by_name,
          seller_employee_local_id: row.seller_employee_local_id,
        };
        const outcome = row.payload ? checkBeforeApply(req, sinceFor({}, row)) : null;
        if (outcome) {
          finish(req, outcome, adminId);
          if (outcome.manualCheck) { out.manual++; try { notifyManualCheck(req, outcome); } catch (_) { /* ignore */ } }
          else out.found++;
        } else {
          out.left++;
        }
      } catch (e) {
        recordError('mobileInbox.recoverOrphans', e);
      }
    }
    if (out.found || out.manual || out.left) log(`Mobile inbox: يتامى — ${out.found} متنفّذ، ${out.manual} مراجعة يدوية، ${out.left} مستني إعادة الحجز`);
    return out;
  }

  function cleanupLocal() {
    const out = { acked: 0, stale: 0, payloads: 0 };
    try { out.acked = q.cleanup.run(`-${LOCAL_RETENTION_DAYS} days`).changes; } catch (_) { /* ignore */ }
    try { out.stale = q.cleanupStale.run().changes; } catch (_) { /* ignore */ }
    try { out.payloads = q.clearPayload.run().changes; } catch (_) { /* ignore */ }
    return out;
  }

  function start() {
    if (state.started) return;
    state.started = true;
    try { recoverOrphans(); } catch (e) { recordError('mobileInbox.recoverOrphans', e); }
    cleanupLocal();
    // بدء التطبيق = سخن بس لمحل بيستخدم طلبات الموبايل (MEDIUM-3)
    if (isMobileActive()) state.hotUntil = now() + HOT_WINDOW_MS;
    schedule(FIRST_DELAY_MS);
  }

  function stop() {
    state.started = false;
    if (state.timer) timers.clearTimeout(state.timer);
    state.timer = null;
  }

  // MEDIUM-3: المحل بيستخدم طلبات الموبايل؟ (طلب اتحجز هنا في آخر 7 أيام، أو بائع نشط)
  // الحد من نفس ساعة now() اللي started_at بيتكتب بيها (localStamp(now())) — مش datetime('now') بتاعة
  // SQLite: في البرنامج الاتنين ساعة الجهاز (نفس النتيجة)، بس في التست الساعة مزيّفة فخلط الساعتين
  // كان بيخلّي التست يقع بعد 7 أيام من تاريخ الساعة المزيّفة.
  const isMobileActive = deps.isMobileActive || (() => {
    try {
      const since = localStamp(now() - ACTIVE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
      if (db.prepare(`SELECT 1 FROM mobile_request_applied WHERE started_at >= ? LIMIT 1`).get(since)) return true;
    } catch (_) { /* ignore */ }
    try {
      if (db.prepare(`SELECT 1 FROM cloud_members WHERE role = 'salesperson' AND status = 'active' LIMIT 1`).get()) return true;
    } catch (_) { /* قبل Migration 184 */ }
    return false;
  });
  const hasOpenMobileHold = deps.hasOpenMobileHold || (() => {
    try { return !!db.prepare(`SELECT 1 FROM held_invoices WHERE source = 'mobile' AND status IN ('open','claimed') LIMIT 1`).get(); }
    catch (_) { return false; } // قبل Migration 185
  });

  // (P4) لوحة «فواتير البائعين» مفتوحة → سخن بس لو فيه استخدام موبايل فعلي (MEDIUM-3)
  function markHot(ms) {
    if (!(isMobileActive() || hasOpenMobileHold())) return false;
    state.hotUntil = Math.max(state.hotUntil, now() + (ms || HOT_WINDOW_MS));
    return true;
  }

  const api = {
    tick, start, stop, markHot, flushAcks, recoverOrphans, cleanupLocal, computeDelay,
    getState: () => Object.assign({}, state),
    __test: { runTimerTick, processBatch, sinceFor },
  };
  _latest = api;
  return api;
}

// (P4 T3) لوحة الكاشير اتفتحت (IPC 'held:changed' {panel:'open'}) → الصندوق الحالي سخن
// من غير ما الـ IPC يعرف مين عمل الـ inbox (supabase-sync.js بيعمل واحد لكل db).
// السخونة = poll أسرع على البروكسي بس (5 ث لمدة 10 د) — مفيش رفع زيادة.
let _latest = null;
function markHotAll(ms) {
  if (!_latest) return false;
  try { return _latest.markHot(ms) !== false; } catch (_) { return false; }
}

module.exports = {
  createMobileInbox, resolveInboxScope, localStamp, parseLocalStamp, markHotAll,
  CONSTANTS: Object.freeze({ LIMIT, LEASE_SECONDS, RENEW_EVERY_MS, HOT_MS, COLD_MS, HOT_WINDOW_MS, ACTIVE_LOOKBACK_DAYS, MORE_DELAY_MS, BACKOFF_MS, LEGACY_RETRY_MS }),
};

