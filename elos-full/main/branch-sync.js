// ═══════════════════════════════════════════════════════════════════════════
// main/branch-sync.js — دورة مزامنة الفروع (رفع + سحب)
// ───────────────────────────────────────────────────────────────────────────
// بتوصل محرّك المزامنة المحلي (`db/sync-engine.js`) بالـhub على الـVPS.
// المحرّك نفسه **مايعرفش حاجة عن الشبكة** — الملف ده هو الوحيد اللي بيتكلم
// HTTP، عشان المنطق يفضل قابل للاختبار من غير سيرفر (راجع
// scripts/verify-sync-engine.js اللي بيختبره بـhub في الذاكرة).
//
// الأمان: نفس `sync_token` بتاع المحل (Bearer) — الفروع بتاعة نفس المحل
// بتشترك في نفس التوكن، والتمييز بينهم بـ`branch_id`.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const eng = require('../db/sync-engine');

const PUSH_LIMIT = 400;      // أقل من سقف الـproxy (1000) بهامش أمان
const PULL_LIMIT = 500;

function proxyUrl() {
  const u = process.env.ELOS_SYNC_PROXY_URL;
  return u ? u.replace(/\/+$/, '') : null;
}

/** المزامنة مفعّلة؟ (فرع واحد = مقفولة، راجع Migration 142) */
function isEnabled(db) {
  try {
    const r = db.prepare('SELECT sync_enabled, branch_id FROM sync_control WHERE id = 1').get();
    return !!(r && r.sync_enabled);
  } catch (_) { return false; }
}

async function call(method, path, { token, body, query, noAuth } = {}) {
  const base = proxyUrl();
  if (!base) throw new Error('ELOS_SYNC_PROXY_URL غير معيّن');
  if (!token && !noAuth) throw new Error('sync_token غير متوفر');

  let url = base + path;
  if (query) {
    const qs = new URLSearchParams(query).toString();
    if (qs) url += '?' + qs;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const resp = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    let json = null;
    try { json = await resp.json(); } catch (_) {}
    if (!resp.ok) {
      const e = new Error((json && json.error) || `HTTP ${resp.status}`);
      e.status = resp.status;
      throw e;
    }
    return json || {};
  } finally { clearTimeout(timer); }
}

/**
 * رفع التغييرات المحلية.
 * ⚠️ `markSent` **بعد** ما الـhub يأكّد الاستلام بس — لو الشبكة قطعت في
 *    النص، القيود بتفضل معلّقة وتترفع في الدورة الجاية. الرفع المكرر آمن
 *    (المستقبِل بيعمل upsert بالمفتاح).
 */
async function pushOnce(db, token) {
  const batch = eng.collectPending(db, PUSH_LIMIT);
  if (!batch.changes.length) return { pushed: 0 };

  await call('POST', '/api/branch-push', {
    token,
    body: { branchId: batch.branchId, changes: batch.changes },
  });

  eng.markSent(db, batch.marks);
  return { pushed: batch.changes.length };
}

/**
 * سحب تغييرات الفروع التانية وتطبيقها.
 * `last_pulled_seq` بيتحدّث **بعد** التطبيق الناجح بس — لو التطبيق وقع،
 * الدورة الجاية بتسحب من نفس النقطة تاني (التطبيق آمن للتكرار).
 */
async function pullOnce(db, token) {
  const cur = db.prepare('SELECT branch_id, last_pulled_seq FROM sync_control WHERE id = 1').get();
  const r = await call('GET', '/api/branch-pull', {
    token,
    query: { branchId: cur.branch_id, since: cur.last_pulled_seq || 0, limit: PULL_LIMIT },
  });

  const changes = Array.isArray(r.changes) ? r.changes : [];
  if (!changes.length) return { applied: 0, more: false };

  const out = eng.applyRemote(db, changes);
  db.prepare("UPDATE sync_control SET last_pulled_seq = ?, updated_at = datetime('now','localtime') WHERE id = 1")
    .run(r.lastSeq);

  if (out.skipped.length) {
    console.warn('[BRANCH-SYNC] اتخطى', out.skipped.length, 'تغيير:',
      JSON.stringify(out.skipped.slice(0, 3)));
  }
  return { applied: out.applied + out.deleted, skipped: out.skipped.length, more: !!r.more };
}

/** دورة كاملة: رفع ثم سحب. بترجّع ملخص للعرض في شاشة الحالة. */
async function syncOnce(db, token) {
  if (!isEnabled(db)) return { skipped: 'المزامنة مقفولة (فرع واحد)' };
  if (!proxyUrl()) return { skipped: 'ELOS_SYNC_PROXY_URL غير معيّن' };
  if (!token) return { skipped: 'sync_token غير متوفر' };

  const push = await pushOnce(db, token);
  let pull = await pullOnce(db, token);
  // لو فيه أكتر من دفعة مستنية، نكمّل لحد ما نلحق (بحد أقصى معقول)
  let guard = 0;
  while (pull.more && guard++ < 20) pull = await pullOnce(db, token);

  return { pushed: push.pushed, applied: pull.applied, pending: eng.pendingCount(db) };
}

// ═══════════════════════════════════════════════════════════════════════════
// 🔑 أكواد ربط الفروع — الوسيلة الوحيدة لنقل هوية الفرع لجهازه
// ───────────────────────────────────────────────────────────────────────────
// الملف ده بيتكلم HTTP بس؛ منطق الربط نفسه في راوتس `branches/join-*` في
// `db.js` عشان يفضل قابل للاختبار من غير شبكة.
// ═══════════════════════════════════════════════════════════════════════════

/** جهاز الإدارة بيطلب كود لفرع → { code, expiresAt } */
async function mintJoinCode(token, { branchId, branchName, shopName } = {}) {
  return call('POST', '/api/branch-join-code', { token, body: { branchId, branchName, shopName } });
}

/**
 * قراءة الكود **من غير استهلاك** — عشان الواجهة تعرض «الكود ده لفرع طنطا»
 * والمستخدم يتأكد قبل ما الجهاز يتختم. من غيرها التأكيد يبقى بعد فوات الأوان.
 */
async function peekJoinCode(code) {
  return call('POST', '/api/branch-join-redeem', { noAuth: true, body: { code, peek: true } });
}

/** استهلاك الكود → توكن جديد للجهاز ده. آمن للتكرار بنفس `machineId`. */
async function redeemJoinCode(code, machineId) {
  return call('POST', '/api/branch-join-redeem', { noAuth: true, body: { code, machineId } });
}

/**
 * تجربة توكن على الـhub **قبل** ما الجهاز يتختم فرع (سحب صف واحد، بلا أثر).
 * 🔴 من غير الخطوة دي توكن مرفوض معناه فرع شغّال وعمره ما يتزامن، والعرض
 *    الوحيد بادچ صغير في كارت الحالة — أوحش حالة فشل في المنظومة كلها.
 */
async function probeToken(token, branchId) {
  await call('GET', '/api/branch-pull', { token, query: { branchId, since: 0, limit: 1 } });
  return true;
}

// ═══════════════════════════════════════════════════════════════════════════
// المؤقّت + الحالة
// ═══════════════════════════════════════════════════════════════════════════
// نفس التوكن بتاع مزامنة الموبايل (`mobile_link_sync_token`) — الفروع بتاعة
// نفس المحل بتشترك فيه، والتمييز بينهم بـ`branch_id`.

const DEFAULT_INTERVAL = 60 * 1000;

let _timer = null;
let _running = false;          // يمنع تداخل دورتين لو الشبكة بطيئة
const status = {
  lastRunAt: null,
  lastOkAt: null,
  lastError: null,
  consecutiveErrors: 0,
  pushed: 0,
  applied: 0,
  pending: 0,
  enabled: false,
};

function readToken(db) {
  try {
    const r = db.prepare("SELECT value FROM settings WHERE branch_id = 0 AND key = 'mobile_link_sync_token'").get();
    return (r && r.value) || null;
  } catch (_) { return null; }
}

async function runCycle(db) {
  if (_running) return;        // الدورة السابقة لسه شغالة
  _running = true;
  status.lastRunAt = new Date().toISOString();
  try {
    const token = readToken(db);
    const r = await syncOnce(db, token);
    if (r.skipped) {
      status.enabled = false;
      status.lastError = null;
      status.pending = eng.pendingCount(db);
      return r;
    }
    status.enabled = true;
    status.lastOkAt = new Date().toISOString();
    status.lastError = null;
    status.consecutiveErrors = 0;
    status.pushed += r.pushed || 0;
    status.applied += r.applied || 0;
    status.pending = r.pending || 0;
    return r;
  } catch (e) {
    // الفشل عادي (نت قاطع) — التغييرات بتفضل معلّقة وبتترفع في الدورة الجاية
    status.lastError = e.message;
    status.consecutiveErrors++;
    status.pending = eng.pendingCount(db);
    if (status.consecutiveErrors === 1 || status.consecutiveErrors % 10 === 0) {
      console.warn(`[BRANCH-SYNC] فشل (${status.consecutiveErrors}):`, e.message);
    }
    return { error: e.message };
  } finally {
    _running = false;
  }
}

function startTimer(db, interval) {
  stopTimer();
  const ms = interval || DEFAULT_INTERVAL;
  // أول دورة بعد شوية عشان التطبيق يخلّص إقلاع
  setTimeout(() => { runCycle(db).catch(() => {}); }, 15000);
  _timer = setInterval(() => { runCycle(db).catch(() => {}); }, ms);
  if (_timer.unref) _timer.unref();
  console.log(`[BRANCH-SYNC] المؤقّت اشتغل — كل ${Math.round(ms / 1000)} ثانية`);
  return true;
}

function stopTimer() {
  if (_timer) { clearInterval(_timer); _timer = null; }
}

/** حالة للعرض في الواجهة */
function getStatus(db) {
  let branch = null, pending = status.pending;
  try {
    branch = db.prepare(`
      SELECT sc.branch_id, sc.sync_enabled, sc.last_pulled_seq, b.name, b.code
      FROM sync_control sc LEFT JOIN branches b ON b.id = sc.branch_id WHERE sc.id = 1
    `).get();
    pending = eng.pendingCount(db);
  } catch (_) {}
  return {
    ...status,
    pending,
    running: _running,
    timerOn: !!_timer,
    branch,
    configured: !!proxyUrl(),
  };
}

module.exports = {
  syncOnce, pushOnce, pullOnce, isEnabled, runCycle,
  startTimer, stopTimer, getStatus, readToken, proxyUrl,
  mintJoinCode, peekJoinCode, redeemJoinCode, probeToken,
  PUSH_LIMIT, PULL_LIMIT, DEFAULT_INTERVAL,
};

