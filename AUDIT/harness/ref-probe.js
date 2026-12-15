'use strict';
/**
 * Probe: can the reference backend (D:/elos-full/db.js) be loaded and called
 * outside Electron, on an isolated copy of the database?
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SNAP = 'D:/temo/AUDIT/evidence/db/original.snapshot.db';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'elos-ref-'));
fs.copyFileSync(SNAP, path.join(tmp, 'elos.db'));
console.log('dataPath =', tmp);

const ref = require('D:/elos-full/db.js');
const ctx = ref.initDb(tmp, null);
console.log('init ok; sessions =', ctx.activeSessions.size, 'migrationsOk =', ctx.migrationsOk);

async function call(route, init) {
  const req = new Request(`elos-db://${route}`, init);
  const res = await ctx.handleProtocolRequest(req);
  const text = await res.text();
  return { status: res.status, body: text };
}

(async () => {
  for (const r of ['health', 'settings', 'clients', 'inventory', 'sales']) {
    try {
      const out = await call(r, { method: 'GET' });
      console.log(r, '->', out.status, out.body.slice(0, 220).replace(/\s+/g, ' '));
    } catch (e) {
      console.log(r, 'THREW', e.message.split('\n')[0]);
    }
  }
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
