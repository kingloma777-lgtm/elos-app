'use strict';
// S2 live proof — the real desktop licence client against https://inseka.net.
// Three questions, each answered by the client itself:
//   1. does a trial start, and does the envelope verify under the production kid?
//   2. with the server gone, does the till keep selling on the cached answer?
//   3. does the gate close only when the cached expiry actually passes?
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = 'D:/temo/elos-app';
const { AppDatabase } = require(ROOT + '/src/db');
const { loadKeySet } = require(ROOT + '/src/backend/trust');
const { createLicenceClient } = require(ROOT + '/src/backend/licence-client');
const { deviceIdentity } = require(ROOT + '/src/backend/device-id');

const BASE = process.env.LIVE_BASE || 'https://inseka.net';

function row(k, v) {
  console.log(String(k).padEnd(22) + ': ' + v);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-s2-live-'));
  const db = new AppDatabase({
    dbPath: path.join(dir, 'elos.db'),
    metaPath: path.join(dir, 'elos.meta.db'),
  });
  db.open();

  const trust = loadKeySet();
  const client = createLicenceClient({ app: db, baseUrl: BASE, trust, timeoutMs: 25000 });
  const id = deviceIdentity({ dataDir: dir });

  console.log('=== 1. trial against the live host ===');
  const started = await client.startTrial({
    fingerprint: id.fingerprint,
    installId: id.installId,
    hardware: id.hardware,
    appVersion: '1.0.0',
  });
  row('base', BASE);
  row('trusted kids', trust.kids.join(', '));
  row('startTrial.sell', started.sell);
  row('startTrial.reason', started.reason);
  row('startTrial.transport', started.transport);
  row('trial reused', started.reused);

  const state = client.readState();
  const verified = state && state.envelope ? client.verifyEnvelope(state.envelope, trust) : null;
  row('stored envelope kid', state && state.envelope ? state.envelope.kid : 'none');
  row('re-verified', verified ? 'OK' : 'FAILED');
  row('payload.plan', verified ? verified.plan : '-');
  row('payload.trial_ends_at', verified ? verified.trial_ends_at : '-');
  row('gate.allow', client.gate().allow);
  row('gate.reason', client.gate().reason);

  console.log('');
  console.log('=== 2. the licence server disappears ===');
  const offline = createLicenceClient({
    app: db,
    baseUrl: BASE,
    trust,
    timeoutMs: 200,
    transport: async () => {
      throw new Error('offline');
    },
  });
  const hb = await offline.heartbeat({
    fingerprint: id.fingerprint,
    licenceKey: state ? state.licenceKey : null,
    installId: id.installId,
    hardware: id.hardware,
  });
  row('heartbeat.transport', hb.transport);
  row('heartbeat.sell', hb.sell);
  row('heartbeat.reason', hb.reason);
  row('offline gate.allow', offline.gate().allow);

  console.log('');
  console.log('=== 3. the clock passes the cached expiry ===');
  const endsAt = Date.parse(verified.trial_ends_at);
  const before = createLicenceClient({
    app: db,
    baseUrl: BASE,
    trust,
    transport: async () => { throw new Error('offline'); },
    clock: { observe: () => ({ effectiveNow: endsAt - 60000 }) },
  });
  const after = createLicenceClient({
    app: db,
    baseUrl: BASE,
    trust,
    transport: async () => { throw new Error('offline'); },
    clock: { observe: () => ({ effectiveNow: endsAt + 60000 }) },
  });
  row('1 min before expiry', JSON.stringify({ sell: before.status().sell, reason: before.status().reason, gate: before.gate().allow }));
  row('1 min after expiry', JSON.stringify({ sell: after.status().sell, reason: after.status().reason, gate: after.gate().allow }));

  db.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) {}
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
