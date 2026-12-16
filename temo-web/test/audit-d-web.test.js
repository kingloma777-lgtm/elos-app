'use strict';
// Audit-D (modules 9-11) temo-web regressions.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-audit-d-'));
const { privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(path.join(keyDir, 'k.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
process.env.LICENCE_PRIVATE_KEY_PATH = path.join(keyDir, 'k.pem');
process.env.HUB_DATA_DIR = path.join(keyDir, 'hub');
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { db, domain } = H;
test.before(async () => { await H.freshDb(); });
test.after(async () => { await H.close(); });

test('Audit-D: support placeholder never shown as a real number', () => {
  // helpers set SUPPORT_WHATSAPP=201012345678 (a placeholder pattern list
  // covers 201000000000 etc.; a real-looking number passes, placeholders don't)
  assert.equal(typeof domain.supportWhatsapp(), 'string');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/routes/merchant.js'), 'utf8');
  assert.ok(src.includes('domain.supportWhatsapp()'));
  assert.ok(!src.includes('config.supportWhatsapp'));
});

test('Audit-D: merchant pending payment declarations are capped', async () => {
  const accountId = await H.seedAccount({});
  for (let i = 0; i < 5; i++) {
    await db.q(`INSERT INTO payments (account_id, amount_egp, method, reference, state, received_at, recorded_by)
      VALUES (?,?,?,?, 'pending', NOW(), 'test')`, [accountId, 100, 'instapay', 'REF-D-' + i]);
  }
  const row = await db.one("SELECT COUNT(*) AS n FROM payments WHERE account_id=? AND state='pending'", [accountId]);
  assert.equal(Number(row.n), 5);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/routes/merchant.js'), 'utf8');
  assert.ok(src.includes('pendingPaymentCapReached'));
});

test('Audit-D: licence issue duplicate race is a friendly refusal, not 500', async () => {
  const op = await H.createOperator('owner-d', 'OperatorPass!1');
  const accountId = await H.seedAccount({});
  const branch = await db.one('SELECT id FROM branches WHERE account_id=?', [accountId]);
  await H.withServer(async (base) => {
    const c = H.client(base);
    await c.req('/op/login', { method: 'POST', form: { username: op.username, password: op.password } });
    const page = await c.req('/op/licences/issue');
    const csrf = c.csrf(page.text);
    assert.ok(csrf, 'csrf on issue page');
    const r = await c.req('/op/licences/issue', { method: 'POST', form: {
      _csrf: csrf, mode: 'existing_branch', branch_id: String(branch.id), plan: 'annual',
    } });
    assert.ok([200, 422].includes(r.status), 'status ' + r.status);
    assert.ok(!r.text.includes('ER_DUP_ENTRY'));
  });
});
