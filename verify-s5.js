'use strict';
// S5 proof — the desktop's own licence client, against the live site.
//
// Lives outside both repositories on purpose: it imports from each, and edits
// neither. This is the scripted session the phase asks for, minus the window.
//
//   node verify-s5.js            trial start, then status, then expiry
//   node verify-s5.js --activate <key>
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ELOS = path.join(__dirname, 'elos-app');
const { AppDatabase } = require(path.join(ELOS, 'src', 'db'));
const { createClockMark } = require(path.join(ELOS, 'src', 'backend', 'clock'));
const { createLicenceClient } = require(path.join(ELOS, 'src', 'backend', 'licence-client'));
const { loadKeySet } = require(path.join(ELOS, 'src', 'backend', 'trust'));
const { deviceIdentity } = require(path.join(ELOS, 'src', 'backend', 'device-id'));

const BASE = process.env.TEMO_BASE || 'http://127.0.0.1:3000';

function step(n, text) {
  process.stdout.write(`\n${n}. ${text}\n`);
}
function show(label, value) {
  process.stdout.write(`   ${label.padEnd(22)} ${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's5-proof-'));
  const app = new AppDatabase({
    dbPath: path.join(dir, 'elos.db'),
    metaPath: path.join(dir, 'elos.meta.db'),
  });
  app.open();

  const clock = createClockMark({ app });
  const trust = loadKeySet();
  const id = deviceIdentity({ dataDir: dir });

  process.stdout.write('=== S5: the desktop client against the live site ===\n');
  show('site', BASE);
  show('trusted kids', trust.kids);
  show('includeTest', String(trust.includeTest));
  show('install id', id.installId);
  show('fingerprint', id.fingerprint);
  show('hardware parts', id.hardware.length);

  const client = createLicenceClient({ app, baseUrl: BASE, trust, clock });

  // ── 1. before anything: no licence, no trial
  step(1, 'Gate before anything — the shell must not open');
  const g0 = client.gate();
  show('allow', String(g0.allow));
  show('reason', g0.reason);

  // ── 2. trial status from the server
  step(2, 'Trial status — what the screen would draw');
  const st = await client.trialStatus({ fingerprint: id.fingerprint });
  show('used', String(st.used));
  show('active', String(st.active));

  // ── 3. start the trial
  step(3, 'Start trial — POST /api/licence/start-trial');
  const trial = await client.startTrial({
    fingerprint: id.fingerprint,
    installId: id.installId,
    hardware: id.hardware,
    appVersion: '0.1.0',
  });
  show('transport', trial.transport);
  show('sell', String(trial.sell));
  show('reason', trial.reason);
  show('reused', String(trial.reused));
  show('trial_ends_at', trial.trialEndsAt || '—');
  show('payload verified', trial.payload ? 'yes' : 'no');

  if (!trial.payload) {
    process.stdout.write('\nFAILED: the trial answer did not verify. Nothing further is meaningful.\n');
    process.exitCode = 1;
    return;
  }

  // ── 4. gate after the trial
  step(4, 'Gate after the trial — the shell may open');
  const g1 = client.gate();
  show('allow', String(g1.allow));
  show('reason', g1.reason);

  // ── 5. same fingerprint again: idempotent
  step(5, 'Start trial again — must reuse, not extend');
  const again = await client.startTrial({
    fingerprint: id.fingerprint,
    installId: id.installId,
    hardware: id.hardware,
  });
  show('reused', String(again.reused));
  show('same trial_ends_at', String(again.trialEndsAt === trial.trialEndsAt));

  // ── 6. offline: the gate must still open from the cached payload
  step(6, 'Offline heartbeat — the cached payload keeps selling');
  const offline = createLicenceClient({
    app,
    baseUrl: BASE,
    trust,
    clock,
    transport: async () => {
      throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' });
    },
  });
  const hb = await offline.heartbeat({ installId: id.installId, hardware: id.hardware });
  show('transport', hb.transport);
  show('sell', String(hb.sell));
  show('reason', hb.reason);
  show('gate allow', String(offline.gate().allow));

  // ── 7. expiry through the clock mark, and the data untouched
  step(7, 'Expiry through the clock mark — the app stops, the data does not');
  const before = fs.readFileSync(path.join(dir, 'elos.db'));
  const crypto = require('node:crypto');
  const hashBefore = crypto.createHash('sha256').update(before).digest('hex');

  const lateClock = createClockMark({
    app,
    now: () => Date.parse(trial.trialEndsAt) + 60_000,
  });
  lateClock.observe();
  const late = createLicenceClient({
    app,
    baseUrl: BASE,
    trust,
    clock: lateClock,
    transport: async () => {
      throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' });
    },
  });
  const g2 = late.gate();
  show('allow', String(g2.allow));
  show('reason', g2.reason);

  const hashAfter = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(dir, 'elos.db')))
    .digest('hex');
  show('db hash before', hashBefore.slice(0, 16) + '…');
  show('db hash after', hashAfter.slice(0, 16) + '…');
  show('unchanged', String(hashBefore === hashAfter));

  app.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.stdout.write('\n=== done ===\n');
})().catch((err) => {
  process.stderr.write('\nFAILED: ' + err.message + '\n');
  process.exitCode = 1;
});
