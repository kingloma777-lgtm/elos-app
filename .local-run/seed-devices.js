'use strict';
// Demo-only seeder, lives OUTSIDE both repositories so neither tree is dirtied.
// Binds three device identities to three real licences and writes the licence
// events the operator panel reads, using the app's own modules for formats.
const crypto = require('node:crypto');
const path = require('node:path');

const ROOT = 'D:/temo/temo-web';
const db = require(path.join(ROOT, 'src/db'));
const device = require(path.join(ROOT, 'src/device'));
const audit = require(path.join(ROOT, 'src/audit'));

const H = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 32);
const days = (n) => new Date(Date.now() + n * 86400000);

(async () => {
  const licences = await db.all(
    `SELECT l.id, l.plan, l.started_at, l.expires_at, l.licence_key,
            b.name AS branch, a.shop_name, a.id AS account_id
       FROM licences l
       JOIN branches b ON b.id = l.branch_id
       JOIN accounts a ON a.id = b.account_id
      ORDER BY l.id`
  );
  if (licences.length < 3) throw new Error('expected at least 3 licences, found ' + licences.length);

  // Pick the three that matter by meaning, not by position: one paid annual,
  // one paid lifetime, one trial.
  const pick = (fn) => licences.find(fn);
  const targets = [
    pick((l) => l.plan === 'annual' && l.expires_at && new Date(l.expires_at) > new Date()),
    pick((l) => l.plan === 'lifetime'),
    pick((l) => l.plan === 'trial'),
  ].filter(Boolean);
  if (targets.length < 3) throw new Error('could not find annual+lifetime+trial, found ' + targets.length);

  const machines = [
    { tag: 'cafe-hq', host: 'CAFE-HQ-01', cpu: 'intel-i5-12400', mem: '16gb' },
    { tag: 'market-hq', host: 'MARKET-POS-02', cpu: 'amd-ryzen5-5600', mem: '8gb' },
    { tag: 'bakery-hq', host: 'BAKERY-TILL-01', cpu: 'intel-i3-10100', mem: '8gb' },
  ];

  const bound = [];
  for (let i = 0; i < 3; i += 1) {
    const lic = targets[i];
    const m = machines[i];
    const installId = device.newInstallId();
    const parts = device.serialise([H(m.host), H(m.cpu), H(m.mem)]);
    const fingerprint = H(m.tag + '|' + m.host).slice(0, 40);

    await db.q(
      `UPDATE licences
          SET device_fingerprint = ?, device_install_id = ?, device_parts = ?,
              activated_at = ?, store_id = ?
        WHERE id = ?`,
      [fingerprint, installId, parts, days(-14 + i), 'store-' + m.tag, lic.id]
    );

    await audit.log({
      actor_type: 'system',
      action: 'licence.issued',
      account_id: lic.account_id,
      detail: { licence_id: lic.id, plan: lic.plan, key_suffix: String(lic.licence_key).slice(-4) },
    });
    await audit.log({
      actor_type: 'system',
      action: 'bind',
      account_id: lic.account_id,
      detail: {
        licence_id: lic.id,
        install_id: installId,
        matched: 3,
        needed: device.MIN_EVIDENCE,
        machine: m.host,
      },
    });

    bound.push({ licence: lic.id, shop: lic.shop_name, plan: lic.plan, installId, fingerprint, parts });
  }

  // The trial licence gets a real claim row, so trial-status and the trial
  // screen read from the same table the live flow writes.
  const trial = targets.find((l) => l.plan === 'trial');
  if (trial) {
    const row = bound.find((b) => b.licence === trial.id);
    await db.q('DELETE FROM trial_claims WHERE licence_id = ?', [trial.id]);
    await db.q(
      `INSERT INTO trial_claims (account_id, licence_id, fingerprint, started_at, trial_ends_at, converted_at)
       VALUES (?,?,?,?,?,NULL)`,
      [trial.account_id, trial.id, row.fingerprint, days(-2), days(5)]
    );
    await audit.log({
      actor_type: 'system',
      action: 'trial.started',
      account_id: trial.account_id,
      detail: { licence_id: trial.id, install_id: row.installId, trial_ends_at: days(5).toISOString() },
    });
  }

  // One rebind and one extension, so the event list is not all the same shape.
  const first = bound[0];
  const second = bound[1];
  await audit.log({
    actor_type: 'system',
    action: 'rebind',
    account_id: targets[1].account_id,
    detail: {
      licence_id: second.licence,
      old_install_id: device.newInstallId(),
      new_install_id: second.installId,
      matched: 2,
      needed: device.MIN_EVIDENCE,
      reason: 'hardware',
    },
  });
  await audit.log({
    actor_type: 'operator',
    actor_id: 1,
    action: 'licence.extended',
    account_id: targets[0].account_id,
    detail: { licence_id: first.licence, days: 30 },
    reason: 'تمديد تجاري',
  });

  const counts = await db.q(
    `SELECT (SELECT COUNT(*) FROM accounts) AS accounts,
            (SELECT COUNT(*) FROM licences) AS licences,
            (SELECT COUNT(*) FROM licences WHERE device_install_id IS NOT NULL) AS devices,
            (SELECT COUNT(*) FROM trial_claims) AS trials,
            (SELECT COUNT(*) FROM audit WHERE action LIKE 'licence.%' OR action IN ('bind','rebind','trial.started')) AS events`
  );
  console.log('seeded devices + events:', JSON.stringify(counts[0]));
  for (const b of bound) console.log('  device -> licence', b.licence, '|', b.plan, '|', b.shop);
  await db.pool.end();
})().catch(async (err) => {
  console.error('device seed failed:', err.message);
  try { await db.pool.end(); } catch {}
  process.exit(1);
});
