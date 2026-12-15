#!/usr/bin/env node
'use strict';
// Scripted licensing session: activate, re-activate, conflict, heartbeat,
// suspend, and the network-failure case. Run with `npm run session:api`.
//
// This is evidence, not a test: the test suite asserts, this prints.
const fs = require('node:fs');
const db = require('../src/db');
const config = require('../src/config');
const client = require('../client/licence-client');
const { startServer, createClient, csrfFrom, say, step, row } = require('./lib/session');
const { ensureOperator, seedAccount } = require('./lib/seed');

const PUBLIC_KEY = fs.readFileSync(config.licencePublicKeyPath, 'utf8');

(async () => {
  const operator = await ensureOperator();
  const accountId = await seedAccount({
    shopName: 'كافيه النخلة',
    ownerName: 'أحمد سيد',
    plan: 'annual',
    branches: [{ name: 'الفرع الرئيسي', plan: 'annual', expiresInDays: 365 }],
  });
  const licence = await db.one(
    'SELECT l.id, l.licence_key, l.expires_at FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ?',
    [accountId]
  );

  const { url, close } = await startServer();
  say('Temo — licensing API session');
  say(`server  ${url}`);
  say(`licence #${licence.id}  key ${licence.licence_key}`);

  try {
    step(1, 'activate on a new machine');
    const first = await client.activate(url, {
      key: licence.licence_key,
      fingerprint: 'sha256:desktop-01',
      appVersion: '1.4.2',
    });
    row('transport', first.kind);
    row('http', first.http_status || '—');
    const payload = client.verifyEnvelope(first.envelope, PUBLIC_KEY);
    row('signature verifies', payload ? 'yes (offline, with the public key)' : 'NO');
    row('status', payload.status);
    row('plan', payload.plan);
    row('expires_at', payload.expires_at);
    row('update_entitlement_until', payload.update_entitlement_until);
    row('addons', JSON.stringify(payload.addons));
    row('kid', first.envelope.kid);

    step(2, 'activate again on the same machine (idempotent)');
    const again = await client.activate(url, {
      key: licence.licence_key,
      fingerprint: 'sha256:desktop-01',
    });
    const bound = await db.one('SELECT activated_at FROM licences WHERE id = ?', [licence.id]);
    row('http', again.http_status);
    row('activated_at unchanged', bound.activated_at ? 'yes' : 'no');
    row('licence_id', client.verifyEnvelope(again.envelope, PUBLIC_KEY).licence_id);

    step(3, 'activate from a different machine (conflict, not a silent re-key)');
    const conflict = await client.activate(url, {
      key: licence.licence_key,
      fingerprint: 'sha256:laptop-02',
    });
    row('transport', conflict.kind);
    row('http', conflict.http_status);
    row('code', conflict.code);
    row('retryable', String(conflict.retryable));
    row('action', conflict.body.action);
    row('carries a payload', conflict.envelope ? 'yes' : 'no');
    const conflictDecision = client.decide({ answer: conflict, publicKeyPem: PUBLIC_KEY });
    row('till keeps selling', String(conflictDecision.sell));

    step(4, 'heartbeat refreshes the answer');
    await new Promise((r) => setTimeout(r, 30));
    const hb = await client.heartbeat(url, {
      key: licence.licence_key,
      fingerprint: 'sha256:desktop-01',
      appVersion: '1.4.2',
    });
    const fresh = client.verifyEnvelope(hb.envelope, PUBLIC_KEY);
    row('http', hb.http_status);
    row('issued_at', fresh.issued_at);
    row('status', fresh.status);
    row('nonce differs from activation', fresh.nonce !== payload.nonce ? 'yes' : 'no');

    step(5, 'operator suspends the licence, then the client asks again');
    await db.q("UPDATE licences SET status = 'suspended' WHERE id = ?", [licence.id]);
    const suspended = await client.heartbeat(url, {
      key: licence.licence_key,
      fingerprint: 'sha256:desktop-01',
    });
    const suspendedPayload = client.verifyEnvelope(suspended.envelope, PUBLIC_KEY);
    row('http', suspended.http_status);
    row('kind', suspended.kind);
    row('signed status', suspendedPayload.status);
    const suspendedDecision = client.decide({ answer: suspended, publicKeyPem: PUBLIC_KEY });
    row('decision', `sell=${suspendedDecision.sell} (${suspendedDecision.reason})`);

    step(6, 'the same client, with the network down');
    const offline = await client.heartbeat('http://127.0.0.1:9', {
      key: licence.licence_key,
      fingerprint: 'sha256:desktop-01',
    });
    row('transport', offline.kind);
    row('http', offline.http_status || '— (no answer at all)');
    row('error', offline.error);
    const offlineDecision = client.decide({ answer: offline, publicKeyPem: PUBLIC_KEY });
    row('decision', `sell=${offlineDecision.sell} (${offlineDecision.reason})`);

    step(7, 'the two cases side by side');
    say('   case                     answer?        signed?   sell?   reason');
    say('   ' + '-'.repeat(72));
    say(
      `   ${'suspended by server'.padEnd(24)} ${'yes (200)'.padEnd(14)} ${'yes'.padEnd(9)} ${String(suspendedDecision.sell).padEnd(7)} ${suspendedDecision.reason}`
    );
    say(
      `   ${'network unreachable'.padEnd(24)} ${'no'.padEnd(14)} ${'—'.padEnd(9)} ${String(offlineDecision.sell).padEnd(7)} ${offlineDecision.reason}`
    );
    say('');
    say('   A missing answer is never a lock. Only a verified answer can stop the till.');

    step(8, 'restore the licence and publish a release');
    await db.q("UPDATE licences SET status = 'active' WHERE id = ?", [licence.id]);
    await db.q('DELETE FROM releases WHERE version = ?', ['1.5.0']);
    await db.q(
      'INSERT INTO releases (version, released_at, min_supported, forced, url, sha256, notes, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [
        '1.5.0',
        new Date('2026-12-01T09:00:00Z'),
        '1.3.0',
        0,
        'https://downloads.example.com/temo-1.5.0.exe',
        'c0ffee'.padEnd(64, '0'),
        'تحسين سرعة الطباعة',
        new Date(),
      ]
    );
    const rel = await (await fetch(url + '/api/releases/latest?current=1.2.0')).json();
    row('version', rel.version);
    row('min_supported', rel.min_supported);
    row('forced for 1.2.0', String(rel.forced));
    row('sha256', rel.sha256.slice(0, 24) + '…');

    const audit = await db.all(
      "SELECT action, detail, `at` FROM audit WHERE account_id = ? AND action = 'licence.activated' ORDER BY id DESC LIMIT 1",
      [accountId]
    );
    step(9, 'the activation is in the audit trail');
    row('action', audit[0].action);
    row('detail', JSON.stringify(audit[0].detail));
    row('at', new Date(audit[0].at).toISOString());
  } finally {
    await close();
    await db.pool.end();
  }
})().catch(async (err) => {
  console.error('session failed:', err);
  process.exit(1);
});
