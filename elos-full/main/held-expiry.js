// ═══════════════════════════════════════════════════════════════════════════
// main/held-expiry.js — مؤقّت الفواتير المعلّقة (P4 — التصميم §10، قرار 2)
// ───────────────────────────────────────────────────────────────────────────
// كل 60 ث (في الـ main process):
//   1. claim lease انتهى → open (+ مهلة 15 د لو expires_at عدّى)     ← held.releaseStaleClaims
//   2. تحذير «هتنتهي بعد 15 د» للبائع (موبايل بس، مرة واحدة)         ← held.warnDue بيعلّم
//      expiry_warned_at **قبل** ما نبعت (مفيش إعادة إرسال لو الشبكة وقعت)
//   3. open + expires_at < now → expired + فك الحجز (transaction)      ← held.expireDue
//      وبعد الـ commit: push للبائع «انتهت — الأجهزة رجعت متاحة»
//   4. أي تغيير → held-sync.notifyChanged() (رفع + 'held:changed' للواجهة)
// الحالة المحلية (الحجز) بتتصحّح حتى من غير ربط موبايل؛ F4 (source=desktop) مالهاش TTL
// (expires_at NULL — HIGH-1) فمابتتحذّرش ومابتنتهيش؛ الإشعارات بس
// هي اللي محتاجة البروكسي. عند البدء: recoverHeldReservations مرة (اليتامى — §6.1).
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const TICK_MS = 60000;
const FIRST_DELAY_MS = 20000;

/**
 * deps: { getDb(), held? (db/held-invoices), notifier? ({notifyMember}), notifyChanged?, log?, recordError?, timers? }
 */
function createHeldExpiry(deps) {
  const getDb = deps.getDb || (() => deps.db);
  const held = deps.held || require('../db/held-invoices');
  const notifier = deps.notifier || require('./held-notify');
  const notifyChanged = deps.notifyChanged || ((i) => require('./held-sync').notifyChanged(i));
  const log = deps.log || (() => {});
  const recordError = deps.recordError || (() => {});
  const timers = deps.timers || { setTimeout, clearTimeout, setInterval, clearInterval };
  const state = { started: false, busy: false, timer: null, first: null, recovered: false };

  const send = (p) => { try { return Promise.resolve(p).catch((e) => recordError('heldExpiry.notify', e)); } catch (e) { recordError('heldExpiry.notify', e); return Promise.resolve(); } };

  async function tick() {
    if (state.busy) return { skipped: 'busy' };
    const db = getDb();
    if (!db) return { skipped: 'no_db' };
    state.busy = true;
    const out = { recovered: 0, released: 0, warned: 0, expired: 0, sent: 0 };
    try {
      if (!state.recovered) {
        state.recovered = true;
        try { out.recovered = held.recoverHeldReservations(db) || 0; } catch (e) { recordError('heldExpiry.recover', e); }
      }
      let released = [], warned = [], expired = [];
      try { released = held.releaseStaleClaims(db) || []; } catch (e) { if (!/no such table/i.test(String(e && e.message))) recordError('heldExpiry.claims', e); }
      try { warned = held.warnDue(db) || []; } catch (e) { if (!/no such table/i.test(String(e && e.message))) recordError('heldExpiry.warn', e); }
      try { expired = held.expireDue(db) || []; } catch (e) { if (!/no such table/i.test(String(e && e.message))) recordError('heldExpiry.expire', e); }
      out.released = released.length; out.warned = warned.length; out.expired = expired.length;

      let warnMin = 15;
      try { warnMin = held.getHeldSettings(db).warn_minutes; } catch (_) { /* default */ }
      const sends = [];
      // الفلاج expiry_warned_at اتكتب جوّه warnDue قبل ما نوصل هنا
      for (const w of warned) {
        if (!w.seller_user_id) continue;
        sends.push(send(notifier.notifyMember(w.seller_user_id,
          `فاتورة ${w.number} هتنتهي بعد ${warnMin} دقيقة`,
          'لو الزبون لسه جاي، مدّ ساعة من التطبيق',
          { kind: 'held_expiring', held_id: w.id, number: w.number, branch_id: w.branch_id, expires_at: w.expires_at, action: 'extend' })));
      }
      for (const e of expired) {
        if (!e || e.source !== 'mobile' || !e.seller_user_id) continue;
        sends.push(send(notifier.notifyMember(e.seller_user_id,
          `فاتورة ${e.number} انتهت`,
          'الأصناف رجعت متاحة — تقدر تبعتها تاني لو الزبون رجع',
          { kind: 'held_expired', held_id: e.id, number: e.number, branch_id: e.branch_id, action: 'resend' })));
      }
      out.sent = sends.length;
      if (out.released || out.expired || out.recovered) {
        try { notifyChanged({ reason: 'expiry', released: out.released, expired: out.expired }); } catch (_) { /* ignore */ }
      }
      if (out.expired || out.released) log(`[HELD] انتهاء: ${out.expired} انتهت، ${out.released} claim رجعت open، ${out.warned} تحذير`);
      await Promise.all(sends);
      return out;
    } finally {
      state.busy = false;
    }
  }

  function start() {
    if (state.started) return;
    state.started = true;
    const run = () => tick().catch((e) => recordError('heldExpiry.tick', e));
    state.first = timers.setTimeout(run, FIRST_DELAY_MS);
    state.timer = timers.setInterval(run, TICK_MS);
    if (state.first && state.first.unref) state.first.unref();
    if (state.timer && state.timer.unref) state.timer.unref();
  }
  function stop() {
    state.started = false;
    if (state.first) timers.clearTimeout(state.first);
    if (state.timer) timers.clearInterval(state.timer);
    state.first = null; state.timer = null;
  }

  return { tick, start, stop };
}

let _instance = null;
/** main.js: require('./main/held-expiry').start({ getDb, log, recordError }) */
function start(deps) {
  if (_instance) return _instance;
  _instance = createHeldExpiry(deps || {});
  _instance.start();
  return _instance;
}
function stop() { if (_instance) _instance.stop(); _instance = null; }

module.exports = { createHeldExpiry, start, stop, CONSTANTS: Object.freeze({ TICK_MS, FIRST_DELAY_MS }) };

