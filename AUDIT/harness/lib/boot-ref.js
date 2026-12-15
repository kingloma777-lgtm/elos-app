'use strict';
/**
 * Adapter: the REFERENCE system (installed ELOS v4.2.0, source tree D:/elos-full).
 *
 * The packaged app is Electron + `app.asar`; its entire backend is `db.js`,
 * which only needs a data directory and a sqlite driver. We boot *that same
 * file* on a throwaway copy of the database, so every answer below comes from
 * the reference's own code — not from a re-reading of it.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const REF = 'D:/elos-full';

function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-ref-'));
  const dbPath = path.join(dir, 'elos.db');

  const ref = require(path.join(REF, 'db.js'));
  const refCtx = require(path.join(REF, 'db/context.js'));
  const ctx = ref.initDb(dir, null);

  let sessionId = null;
  const api = {
    name: 'reference',
    dir,
    dbPath,
    ctx,
    async call(route, { method = 'GET', body, session = sessionId } = {}) {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      if (session) init.headers['x-session-id'] = session;
      const res = await ctx.handleProtocolRequest(new Request(`elos-db://${route}`, init));
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (_e) { json = { __raw: text }; }
      return { status: res.status, json, text };
    },
    /** give the built-in admin a known password, then log in through the real route */
    async loginAsAdmin(password = 'AuditPass123!') {
      ctx.db.prepare('UPDATE users SET password_hash = ?, is_active = 1, work_branch_id = 0 WHERE id = 1')
        .run(refCtx.hashPassword(password));
      const out = await api.call('login', { method: 'POST', body: { username: 'admin', password } });
      if (out.status === 200 && out.json && out.json.sessionId) sessionId = out.json.sessionId;
      return out;
    },
    raw(sql, params = []) { return ctx.db.prepare(sql).all(...params); },
    close() { try { ctx.db.close(); } catch (_e) {} },
  };
  return api;
}

module.exports = { boot };
