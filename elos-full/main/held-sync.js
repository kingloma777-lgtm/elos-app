// ═══════════════════════════════════════════════════════════════════════════
// main/held-sync.js — رفع حالة الفواتير المعلّقة لـ sync_held_invoices (P4 — T3)
// ───────────────────────────────────────────────────────────────────────────
// التصميم §13.4: ملف مستقل (مش supabase-sync.js) بمؤقّته الخاص.
//   • dirty-only: held_invoices.sync_dirty = 1 لفرعي بس (own-branch)، 50 صف/رفعة.
//   • التقنين (الخطة §6 / قيد 2.5): debounce 3 ث بعد آخر تغيير، وأقصى انتظار 15 ث من أول
//     تغيير، و**رفعة واحدة كل 15 ث بالكتير** — مفيش رفع لو مفيش dirty. فشل → backoff لحد 5 د.
//   • بعد النجاح: sync_dirty = 0 بس لو الصف ماتغيّرش من ساعة ما قريناه (updated_at + نفس المحتوى).
//   • الخصوصية: مفيش تكلفة، ولا تليفون العميل، ولا IMEI كامل (آخر 4 أرقام)، ولا purchase_meta خام.
// الإشعار المحلي: notifyChanged() → (1) جدولة الرفع، (2) مستمعين (ipc-handlers → 'held:changed').
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const { EventEmitter } = require('events');

const TABLE = 'sync_held_invoices';
const ON_CONFLICT = 'shop_id,branch_id,local_id';
const DEBOUNCE_MS = 3000;
const MAX_WAIT_MS = 15000;
const MIN_INTERVAL_MS = 15000;
const POLL_MS = 15000;            // فحص محلي رخيص لصفوف dirty اتعلّمت من راوتات الديسكتوب
const BATCH = 50;
const BACKOFF_MS = [15000, 30000, 60000, 120000, 300000];
const SKIP_ROW_MS = 10 * 60 * 1000; // صف البروكسي عزله (skipped) مايتبعتش تاني قبل 10 د
const EDIT_EVENTS = ['line_price_changed', 'line_discount_changed', 'line_dropped', 'line_added', 'repriced', 'customer_changed'];
const EDIT_DETAIL_KEYS = ['line_no', 'from', 'to', 'reason', 'label', 'kind', 'qty', 'unit_price', 'lines'];

// ─────────────────────────── الإشعار المحلي ───────────────────────────
const bus = new EventEmitter();
bus.setMaxListeners(50);
function notifyChanged(info) {
  try { bus.emit('changed', info || {}); } catch (_) { /* مستمع وقع — مايوقفش المنادي */ }
}
function onChanged(fn) {
  bus.on('changed', fn);
  return () => bus.removeListener('changed', fn);
}

// ─────────────────────────── بناء الصفوف ───────────────────────────
const parseJson = (s) => { if (s == null) return null; try { return JSON.parse(s); } catch (_) { return null; } };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const last4 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 4 ? d.slice(-4) : null; };

function pickDetails(d) {
  if (!d || typeof d !== 'object') return null;
  const out = {};
  for (const k of EDIT_DETAIL_KEYS) {
    if (d[k] === undefined) continue;
    if (k === 'lines' && Array.isArray(d.lines)) out.lines = d.lines.slice(0, 20).map(x => ({ line_no: x.line_no, from: x.from, to: x.to }));
    else if (k !== 'lines') out[k] = d[k];
  }
  return out;
}

function itemsOf(db, h) {
  if (h.kind === 'purchase') {
    // طلب شراء: سطر واحد من purchase_meta — مفيش IMEI كامل ولا تليفون البائع الأصلي
    const m = parseJson(h.purchase_meta) || {};
    const label = [m.type, m.model, m.storage, m.color].filter(Boolean).join(' ') || 'جهاز';
    return [{ line_no: 1, kind: 'device', label, qty: 1, price_mode: 'retail', unit_price: r2(h.total), discount: 0, dropped: false,
      imei_last4: last4(m.imei1), condition: m.condition || null }];
  }
  return db.prepare(`SELECT line_no, kind, label, imei1, qty, price_mode, unit_price, discount, dropped_at
    FROM held_invoice_items WHERE held_invoice_id = ? ORDER BY line_no`).all(h.id).map(l => ({
    line_no: l.line_no, kind: l.kind, label: l.label, qty: l.qty, price_mode: l.price_mode,
    unit_price: r2(l.unit_price), discount: r2(l.discount), dropped: !!l.dropped_at,
    imei_last4: l.kind === 'device' ? last4(l.imei1) : null,
  }));
}

function editsOf(db, heldId) {
  const ph = EDIT_EVENTS.map(() => '?').join(',');
  return db.prepare(`SELECT event, actor_name, created_at, details FROM held_invoice_events
    WHERE held_invoice_id = ? AND event IN (${ph}) ORDER BY id DESC LIMIT 10`).all(heldId, ...EDIT_EVENTS)
    .map(e => ({ event: e.event, actor_name: e.actor_name || null, at: e.created_at, details: pickDetails(parseJson(e.details)) }));
}

/** صف sync_held_invoices واحد (أعمدة docs/v5/P4-cloud-migration.sql §2 بالظبط — shop_id بيفرضه البروكسي) */
function buildRow(db, h) {
  const items = itemsOf(db, h);
  return {
    branch_id: Number(h.branch_id) || 1,
    local_id: h.id,
    kind: h.kind,
    number: h.number,
    status: h.status,
    source: h.source,
    seller_user_id: h.seller_user_id || null,
    seller_employee_local_id: h.seller_employee_id == null ? null : Number(h.seller_employee_id),
    seller_name: h.seller_employee_name || null,
    customer_name: h.customer_name || null,
    total: r2(h.total),
    discount_total: r2(h.discount_total),
    items_count: items.filter(x => !x.dropped).length,
    items,
    edits: editsOf(db, h.id),
    qr_token: h.qr_token || null,
    created_at: h.created_at || null,
    expires_at: h.expires_at || null,
    claimed_at: h.claimed_at || null,
    claimed_by_name: h.claimed_by_name || null,
    completed_at: h.completed_at || null,
    invoice_number: h.invoice_number || null,
    cancelled_at: h.cancelled_at || null,
    cancelled_by_name: h.cancelled_by_name || null,
    cancel_reason: h.cancel_reason || null,
    cancel_source: h.cancel_source || null,
    expired_at: h.expired_at || null,
    extend_count: Number(h.extend_count) || 0,
  };
}

function buildRows(db, heldRows) {
  return heldRows.map(h => buildRow(db, h));
}

// ─────────────────────────── المزامن ───────────────────────────
/**
 * deps: { db | getDb(), transport ({isConfigured, upsert}), log, recordError,
 *         branchId(db)?, isEnabled()?, now()?, timers?, notDeployed? (cloud-not-deployed gate) }
 */
function createHeldSync(deps) {
  const getDb = deps.getDb || (() => deps.db);
  const transport = deps.transport;
  const log = deps.log || (() => {});
  const recordError = deps.recordError || (() => {});
  const now = deps.now || (() => Date.now());
  const notDeployed = deps.notDeployed || require('./cloud-not-deployed').gate;
  const timers = deps.timers || { setTimeout, clearTimeout, setInterval, clearInterval };
  const branchId = deps.branchId || ((db) => require('../db/context').currentBranchId(db));
  const isEnabled = deps.isEnabled || (() => !!(transport && transport.isConfigured && transport.isConfigured()));

  const state = {
    started: false, busy: false, timer: null, timerAt: 0, poll: null, unsub: null,
    firstChangeAt: 0, lastChangeAt: 0, lastFlushAt: -Infinity, failures: 0, blockedUntil: 0,
    skipUntil: new Map(), uploads: 0, lastError: null,
  };

  function hasDirty(db) {
    try {
      return !!db.prepare(`SELECT 1 FROM held_invoices WHERE sync_dirty = 1 AND branch_id = ? LIMIT 1`).get(branchId(db));
    } catch (_) { return false; } // قاعدة قبل Migration 185
  }

  function dueAt() {
    const quiet = Math.min(state.lastChangeAt + DEBOUNCE_MS, state.firstChangeAt + MAX_WAIT_MS);
    return Math.max(quiet, state.lastFlushAt + MIN_INTERVAL_MS, state.blockedUntil);
  }

  function schedule() {
    if (!state.firstChangeAt) return;
    const at = dueAt();
    if (state.timer && state.timerAt === at) return;
    if (state.timer) timers.clearTimeout(state.timer);
    state.timerAt = at;
    state.timer = timers.setTimeout(() => {
      state.timer = null; state.timerAt = 0;
      return flush().catch((e) => recordError('heldSync.flush', e));
    }, Math.max(0, at - now()));
    if (state.timer && state.timer.unref) state.timer.unref();
  }

  /** تغيير محلي (من الـ handlers/الراوتات/المؤقّت/IPC) → رفعة بعد الـ debounce */
  function markDirty() {
    const t = now();
    if (!state.firstChangeAt) state.firstChangeAt = t;
    state.lastChangeAt = t;
    schedule();
  }

  async function flush() {
    if (state.busy) return { skipped: 'busy' };
    const db = getDb();
    if (!db) return { skipped: 'no_db' };
    if (!isEnabled()) { state.firstChangeAt = 0; return { skipped: 'disabled' }; }
    state.busy = true;
    const t0 = now();
    try {
      const b = branchId(db);
      let rows;
      try {
        rows = db.prepare(`SELECT * FROM held_invoices WHERE sync_dirty = 1 AND branch_id = ? ORDER BY updated_at, id LIMIT ?`).all(b, BATCH * 2);
      } catch (_) { state.firstChangeAt = 0; return { skipped: 'no_table' }; }
      rows = rows.filter(h => !(state.skipUntil.get(h.id) > t0)).slice(0, BATCH);
      state.firstChangeAt = 0;
      state.lastChangeAt = 0;
      if (!rows.length) return { uploaded: 0 };

      const payload = buildRows(db, rows);
      state.lastFlushAt = t0;
      let res;
      try {
        res = await transport.upsert(TABLE, payload, ON_CONFLICT);
      } catch (e) {
        state.failures++;
        state.lastError = (e && e.message) || String(e);
        // MEDIUM-1: جدول مش متضاف في البروكسي/السحابة لسه (4.1.0 قبل الـ SQL) → ساعة،
        // لوج مرة واحدة، ومن غير recordError (sync_errors_24h مايتنفخش)
        if (notDeployed.note(TABLE, e, now())) {
          state.blockedUntil = now() + notDeployed.BACKOFF_MS;
        } else {
          const idx = Math.min(state.failures - 1, BACKOFF_MS.length - 1);
          state.blockedUntil = now() + BACKOFF_MS[idx];
          recordError('heldSync.upsert', e);
        }
        markDirty();
        return { error: state.lastError };
      }
      state.failures = 0;
      state.blockedUntil = 0;
      notDeployed.clear(TABLE);
      state.lastError = null;
      state.uploads++;

      const skipped = new Set(((res && res.skipped) || []).map(s => Number(s && s.local_id)));
      for (const id of skipped) state.skipUntil.set(id, now() + SKIP_ROW_MS);
      let cleared = 0;
      const clear = db.prepare(`UPDATE held_invoices SET sync_dirty = 0 WHERE id = ? AND sync_dirty = 1 AND updated_at IS ?`);
      const reread = db.prepare('SELECT * FROM held_invoices WHERE id = ?');
      db.transaction(() => {
        payload.forEach((sent, i) => {
          const h = rows[i];
          if (skipped.has(Number(h.id))) return;
          const cur = reread.get(h.id);
          // اتعدّل في النص (حتى في نفس الثانية) → يفضل dirty للرفعة الجاية
          if (!cur || cur.updated_at !== h.updated_at) return;
          if (JSON.stringify(buildRow(db, cur)) !== JSON.stringify(sent)) return;
          cleared += clear.run(h.id, h.updated_at).changes;
        });
      })();
      if (skipped.size) log(`[HELD-SYNC] البروكسي عزل ${skipped.size} صف — هيتجرّبوا بعد 10 دقايق`);
      if (hasDirty(db)) markDirty(); // لسه فيه (دفعة > 50 أو اتعدّل في النص)
      return { uploaded: payload.length, cleared, skipped: skipped.size };
    } finally {
      state.busy = false;
    }
  }

  function start() {
    if (state.started) return;
    state.started = true;
    state.unsub = onChanged(() => markDirty());
    state.poll = timers.setInterval(() => {
      try {
        const db = getDb();
        if (db && isEnabled() && hasDirty(db)) { if (state.firstChangeAt && state.timer) return; markDirty(); }
      } catch (e) { recordError('heldSync.poll', e); }
    }, POLL_MS);
    if (state.poll && state.poll.unref) state.poll.unref();
    try { const db = getDb(); if (db && hasDirty(db)) markDirty(); } catch (_) { /* ignore */ }
  }

  function stop() {
    state.started = false;
    if (state.unsub) state.unsub();
    state.unsub = null;
    if (state.poll) timers.clearInterval(state.poll);
    if (state.timer) timers.clearTimeout(state.timer);
    state.poll = null; state.timer = null; state.timerAt = 0;
  }

  return {
    start, stop, flush, markDirty,
    getState: () => ({ started: state.started, busy: state.busy, pending: !!state.firstChangeAt, dueAt: state.firstChangeAt ? dueAt() : null,
      lastFlushAt: state.lastFlushAt, failures: state.failures, uploads: state.uploads, lastError: state.lastError }),
  };
}

// ─────────────────────────── نسخة واحدة للبرنامج ───────────────────────────
let _instance = null;
/** main.js: require('./main/held-sync').start({ getDb, transport, log, recordError }) */
function start(deps) {
  if (_instance) return _instance;
  _instance = createHeldSync(deps);
  _instance.start();
  return _instance;
}
function stop() { if (_instance) _instance.stop(); _instance = null; }
function flushNow() { return _instance ? _instance.flush() : Promise.resolve({ skipped: 'not_started' }); }

module.exports = {
  createHeldSync, buildRow, buildRows, notifyChanged, onChanged, start, stop, flushNow,
  CONSTANTS: Object.freeze({ TABLE, ON_CONFLICT, DEBOUNCE_MS, MAX_WAIT_MS, MIN_INTERVAL_MS, POLL_MS, BATCH, BACKOFF_MS }),
};

