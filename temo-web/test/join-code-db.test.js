'use strict';
/* Branch join codes against the real routes + MariaDB/MySQL (helpers
 * harness, like audit-c-web.test.js). Pure/fake-DB coverage that runs
 * anywhere is in test/join-code.test.js; this file pins the HTTP contract:
 * HQ-only issue with licence+device auth, unauthenticated preview/redeem,
 * uniform errors, invalidation, expiry, audit rows, and the tight
 * unauthenticated rate limit. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-join-code-'));
const { privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(path.join(keyDir, 'k.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
process.env.LICENCE_PRIVATE_KEY_PATH = path.join(keyDir, 'k.pem');
process.env.HUB_DATA_DIR = path.join(keyDir, 'hub');

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { db } = H;
const joinCode = require('../src/join-code');

test.before(async () => { await H.freshDb(); });
test.after(async () => { await H.close(); });

async function json(base, p, body, headers = {}) {
  const r = await fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch { /* html */ }
  return { status: r.status, j, t };
}

async function licencesOf(accountId) {
  return db.all(
    `SELECT l.*, b.is_hq FROM licences l JOIN branches b ON b.id = l.branch_id
      WHERE b.account_id = ? ORDER BY b.id ASC`,
    [accountId]
  );
}

test('join-code db: HQ issues, preview is free, redeem is one-time, errors uniform', async () => {
  await H.freshDb();
  const acc = await H.seedAccount({
    shopName: 'محل الربط',
    branches: [
      { name: 'الفرع الرئيسي', plan: 'annual', expiresInDays: 200 },
      { name: 'فرع طنطا', plan: 'annual', expiresInDays: 200 },
    ],
  });
  const [hqLic, branchLic] = await licencesOf(acc);
  assert.equal(Number(hqLic.is_hq), 1);
  assert.equal(Number(branchLic.is_hq), 0);

  await H.withServer(async (base) => {
    await json(base, '/api/licence/activate', {
      key: hqLic.licence_key, device_fingerprint: 'fp-join-hq-device-1', install_id: 'hq1', hardware: [],
    });
    await json(base, '/api/licence/activate', {
      key: branchLic.licence_key, device_fingerprint: 'fp-join-br-device-1', install_id: 'br1', hardware: [],
    });
    const hqAuth = { key: hqLic.licence_key, device_fingerprint: 'fp-join-hq-device-1' };
    const payload = {
      code: 'ABCD-EFGH', local_branch_id: 2, branch_name: 'فرع طنطا',
      shop_name: 'محل الربط', payload_ciphertext: 'ciphertext-blob-xyz',
    };

    // Unauthenticated issue and non-HQ issue are both refused.
    const unauth = await json(base, '/api/hub/join-code', payload);
    assert.ok([400, 404, 409].includes(unauth.status), unauth.t);
    const nonHq = await json(base, '/api/hub/join-code', {
      ...payload, key: branchLic.licence_key, device_fingerprint: 'fp-join-br-device-1',
    });
    assert.equal(nonHq.status, 403, nonHq.t);
    assert.equal(nonHq.j.code, 'HQ_ONLY');

    const created = await json(base, '/api/hub/join-code', { ...payload, ...hqAuth });
    assert.equal(created.status, 201, created.t);
    assert.equal(created.j.kind, 'hub.join_code');
    assert.equal(created.j.branchId, 2);
    assert.equal(created.j.branchName, 'فرع طنطا');
    assert.equal(created.j.shopName, 'محل الربط');
    assert.equal(created.j.expires_in_s, 86400);
    assert.ok(created.j.expiresAt);

    // Only the HMAC is stored; the code appears nowhere in the row/audit.
    const row = await db.one('SELECT * FROM branch_join_codes WHERE account_id = ?', [acc]);
    assert.equal(row.code_hash, joinCode.codeHash('ABCDEFGH'));
    assert.ok(!JSON.stringify(row).includes('ABCDEFGH'));
    assert.equal(row.payload_ciphertext, 'ciphertext-blob-xyz');

    // Preview: unauthenticated, normalised code, does not consume.
    const preview = await json(base, '/api/hub/join-code/preview', { code: 'abcd efgh' });
    assert.equal(preview.status, 200, preview.t);
    assert.equal(preview.j.branchId, 2);
    assert.equal(preview.j.branchName, 'فرع طنطا');
    assert.equal(preview.j.shopName, 'محل الربط');
    assert.equal(preview.j.expiresAt, created.j.expiresAt);
    assert.equal(preview.j.payload_ciphertext, undefined);

    const unknown = await json(base, '/api/hub/join-code/preview', { code: 'ZZZZ9999' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.j.code, 'JOIN_CODE_INVALID');

    const redeemed = await json(base, '/api/hub/join-code/redeem', { code: 'ABCDEFGH' });
    assert.equal(redeemed.status, 200, redeemed.t);
    assert.equal(redeemed.j.payload_ciphertext, 'ciphertext-blob-xyz');
    assert.equal(redeemed.j.branchId, 2);

    // Used code: preview and redeem fail identically to unknown.
    for (const p of ['/api/hub/join-code/preview', '/api/hub/join-code/redeem']) {
      const again = await json(base, p, { code: 'ABCD-EFGH' });
      assert.equal(again.status, unknown.status);
      assert.equal(again.j.code, unknown.j.code);
      assert.equal(again.j.message_ar, unknown.j.message_ar);
    }
    const after = await db.one('SELECT * FROM branch_join_codes WHERE id = ?', [row.id]);
    assert.ok(after.used_at);
    assert.equal(after.payload_ciphertext, null);

    // Re-issue invalidates the prior unused code for the same branch.
    await json(base, '/api/hub/join-code', { ...payload, ...hqAuth, code: 'AAAA1111' });
    const reissued = await json(base, '/api/hub/join-code', { ...payload, ...hqAuth, code: 'BBBB2222' });
    assert.equal(reissued.status, 201, reissued.t);
    assert.equal(reissued.j.invalidated_count, 1);
    const dead = await json(base, '/api/hub/join-code/preview', { code: 'AAAA1111' });
    assert.equal(dead.status, 404);
    assert.equal(dead.j.code, 'JOIN_CODE_INVALID');

    // Expiry: a live code past expires_at is the same uniform error.
    await db.q(
      'UPDATE branch_join_codes SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 HOUR WHERE code_hash = ?',
      [joinCode.codeHash('BBBB2222')]
    );
    const expired = await json(base, '/api/hub/join-code/redeem', { code: 'BBBB2222' });
    assert.equal(expired.status, 404);
    assert.equal(expired.j.code, 'JOIN_CODE_INVALID');
    assert.equal(expired.j.message_ar, unknown.j.message_ar);

    // Audit trail: created/previewed/redeemed + failures, no code/payload.
    const auditRows = await db.all(
      "SELECT action, detail FROM audit WHERE account_id = ? AND action LIKE 'hub.join_code.%' ORDER BY id ASC",
      [acc]
    );
    const actions = auditRows.map((r) => r.action);
    assert.ok(actions.includes('hub.join_code.created'));
    assert.ok(actions.includes('hub.join_code.previewed'));
    assert.ok(actions.includes('hub.join_code.redeemed'));
    assert.ok(actions.includes('hub.join_code.preview_failed'));
    assert.ok(actions.includes('hub.join_code.redeem_failed'));
    const auditText = JSON.stringify(auditRows);
    assert.ok(!auditText.includes('ABCDEFGH'));
    assert.ok(!auditText.includes('ciphertext-blob-xyz'));
  });
});

test('join-code db: preview/redeem rate limit is tight per IP', async () => {
  await H.freshDb();
  await H.withServer(async (base) => {
    let last = null;
    for (let i = 0; i < 11; i += 1) {
      last = await json(base, '/api/hub/join-code/preview', { code: 'ZZZZ999' + (i % 10) });
      if (i < 10) assert.equal(last.status, 404, 'attempt ' + (i + 1));
    }
    assert.equal(last.status, 429, last.t);
    assert.equal(last.j.code, 'RATE_LIMITED');
    assert.ok(last.j.retry_after_s > 0);
  });
});
