'use strict';

/**
 * Owner-notification retry queue for mobile technician actions
 * (official 4.3.1 main/tech-notify-outbox.js).
 *
 * The notification is written to the local `tech_notify_outbox` table FIRST
 * and deleted only when the proxy confirms; unsent rows retry on every
 * mobile-queue cycle and on every new notification. The proxy drops
 * duplicates (same title+message within 5 min), so retries never double.
 * Local table only: never uploaded, unrelated to sync.
 *
 * LAZY CREATION (parity-critical): the table is created on first
 * enqueue/flush/pending — NOT at DB init. A DB only ever opened by the db
 * layer must not have it. The rebuild has no mobile-request handler yet;
 * whoever wires mobile technician actions must construct createOutbox with
 * injected send/target and call enqueue/flush — that first call creates
 * the table, matching the reference timing.
 */

const BATCH = 20;
const MAX_REJECTS = 10;            // row itself rejected (400/413) this many times -> dropped + logged
const KEEP_DAYS = 30;              // older than this is meaningless to send
const RETRY_GAP_MS = 30 * 1000;    // after a failure: don't retry before this

function ensureTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tech_notify_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      data TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    )
  `);
}

/**
 * deps: { db, send(body) -> {ok}|{skipped}|{error}, target() -> uuid|null, log?, now? }
 */
function createOutbox(deps) {
  const { db, send, target } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  let ready = false;
  let flushing = null;
  let retryAt = 0;

  function init() {
    if (ready) return true;
    try { ensureTable(db); ready = true; } catch (e) { log(`[TECH-NOTIFY] could not prepare queue: ${e.message}`); }
    return ready;
  }

  /** Writes the notification locally. Returns id, or null if the write failed. */
  function enqueue(title, message, data) {
    if (!init()) return null;
    try {
      return db.prepare('INSERT INTO tech_notify_outbox (title, message, data) VALUES (?, ?, ?)')
        .run(String(title), String(message || ''), data ? JSON.stringify(data) : null).lastInsertRowid;
    } catch (e) { log(`[TECH-NOTIFY] could not save notification: ${e.message}`); return null; }
  }

  function pending() {
    if (!init()) return 0;
    try { return db.prepare('SELECT COUNT(*) c FROM tech_notify_outbox').get().c; } catch (_) { return 0; }
  }

  async function runFlush(force) {
    if (!init()) return { sent: 0, left: 0 };
    if (!force && now() < retryAt) return { sent: 0, left: pending(), waiting: true };
    try {
      db.prepare("DELETE FROM tech_notify_outbox WHERE created_at < datetime('now','localtime', ?)")
        .run(`-${KEEP_DAYS} days`);
    } catch (_) { /* ignore */ }
    const rows = db.prepare('SELECT * FROM tech_notify_outbox ORDER BY id LIMIT ?').all(BATCH);
    let sent = 0;
    for (const row of rows) {
      let data = null;
      try { data = row.data ? JSON.parse(row.data) : null; } catch (_) { /* corrupt data -> send without it */ }
      let r;
      try {
        r = await send({
          title: row.title, message: row.message, type: 'info', targetUserId: target(),
          data: Object.assign({ audience: 'owners' }, data || {}),
        });
      } catch (e) { r = { error: (e && e.message) || String(e) }; }
      if (r && r.ok) {
        db.prepare('DELETE FROM tech_notify_outbox WHERE id = ?').run(row.id);
        sent++;
        continue;
      }
      const why = (r && (r.error || r.skipped)) || 'unknown';
      db.prepare('UPDATE tech_notify_outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?')
        .run(String(why), row.id);
      // The row itself is rejected (400 bad data / 413 too large): don't let
      // it block the queue; after MAX_REJECTS it is dropped.
      // 401/403/429 and anything else = auth/server problem, not the row:
      // stop and wait, NEVER drop.
      if (/HTTP (400|413)\b/.test(String(why))) {
        if (row.attempts + 1 >= MAX_REJECTS) {
          db.prepare('DELETE FROM tech_notify_outbox WHERE id = ?').run(row.id);
          log(`[TECH-NOTIFY] notification rejected ${MAX_REJECTS} times and dropped: ${row.title} — ${row.message} (${why})`);
        }
        continue;
      }
      retryAt = now() + RETRY_GAP_MS;
      break;
    }
    return { sent, left: pending() };
  }

  /** Never runs twice concurrently (new notification + queue cycle). */
  function flush(opts) {
    if (flushing) return flushing;
    flushing = runFlush(!!(opts && opts.force))
      .catch((e) => { log(`[TECH-NOTIFY] flush failed: ${e.message}`); return { sent: 0, left: -1 }; })
      .finally(() => { flushing = null; });
    return flushing;
  }

  return { enqueue, flush, pending };
}

module.exports = { createOutbox, ensureTable, MAX_REJECTS, RETRY_GAP_MS, BATCH };
