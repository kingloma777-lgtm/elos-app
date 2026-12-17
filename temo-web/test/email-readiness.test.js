'use strict';
/* Email production-readiness tests. Isolated: in-memory fake DB, MAIL_MODE
 * sink capture, one loopback fake SMTP server. No real email, no external
 * network, no secret values. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

process.env.NODE_ENV = 'test';
process.env.APP_SECRET = 'test-secret-test-secret-test-secret-0123456789';
process.env.CRON_SECRET = 'test-cron-test-cron-test-cron-test-cron-012345';
process.env.PUBLIC_URL = 'http://127.0.0.1:3000';
delete process.env.SMTP_HOST;
delete process.env.MAIL_MODE;
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-email-'));
const { privateKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(
  path.join(keyDir, 'licence-private.pem'),
  privateKey.export({ type: 'pkcs8', format: 'pem' })
);
process.env.LICENCE_PRIVATE_KEY_PATH = path.join(keyDir, 'licence-private.pem');

// --- in-memory fake DB -------------------------------------------------------
const store = { accounts: [], branches: [], licences: [], requests: [], verifications: [], nextId: 1 };
const auditRows = [];

function tableRows(name) {
  return name === 'password_reset_requests' ? store.requests : store.verifications;
}

function runUpdate(s, params) {
  const m = /^UPDATE (password_reset_requests|owner_email_verifications|accounts)\b/.exec(s);
  if (!m) throw new Error('fake db: unhandled UPDATE: ' + s);
  if (m[1] === 'accounts') {
    if (s.includes('owner_email = NULL')) {
      const a = store.accounts.find((x) => x.id === params[0]);
      if (a) { a.owner_email = null; a.owner_email_verified_at = null; return { affectedRows: 1 }; }
      return { affectedRows: 0 };
    }
    const a = store.accounts.find((x) => x.id === params[2]);
    if (a) { a.owner_email = params[0]; a.owner_email_verified_at = params[1]; return { affectedRows: 1 }; }
    return { affectedRows: 0 };
  }
  const rows = tableRows(m[1]);
  const byId = (id) => rows.find((r) => r.id === id);
  let affected = 0;
  if (s.includes("status = 'sending', attempts = 0")) {
    const r = byId(params[4]);
    const claimable = r && (['pending', 'send_failed', 'sent'].includes(r.status)
      || (r.status === 'sending' && r.sending_started_at < params[5]));
    if (claimable) {
      r.code_hash = params[0]; r.status = 'sending'; r.attempts = 0;
      r.expires_at = params[1]; r.sent_at = null; r.verified_at = null;
      r.claim_token = params[2]; r.sending_started_at = params[3]; affected = 1;
    }
  } else if (s.includes("status = 'sent', sent_at = ?")) {
    const r = byId(params[1]);
    if (r && r.status === 'sending' && r.claim_token === params[2]) {
      r.status = 'sent'; r.sent_at = params[0]; r.claim_token = null; affected = 1;
    }
  } else if (s.includes('code_hash = NULL, status = ?')) {
    const r = byId(params[1]);
    if (r && r.status === 'sending' && r.claim_token === params[2]) {
      r.code_hash = null; r.status = params[0]; r.expires_at = null; r.claim_token = null; affected = 1;
    }
  } else if (s.includes("status = 'send_failed', code_hash = NULL")) {
    for (const r of rows) {
      if (r.status === 'sending' && r.sending_started_at < params[0]) {
        r.status = 'send_failed'; r.code_hash = null; r.claim_token = null; r.expires_at = null; affected += 1;
      }
    }
  } else if (s.includes('attempts = ?, status = ?, code_hash = ?')) {
    const r = byId(params[3]);
    if (r) { r.attempts = params[0]; r.status = params[1]; r.code_hash = params[2]; affected = 1; }
  } else if (s.includes("status = 'verified'")) {
    const r = byId(params[1]);
    if (r) { r.status = 'verified'; r.code_hash = null; r.verified_at = params[0]; r.claim_token = null; affected = 1; }
  } else if (s.includes("status = 'handled'")) {
    const r = byId(params[2]);
    if (r) { r.status = 'handled'; r.code_hash = null; r.claim_token = null; r.handled_by = params[0]; r.handled_at = params[1]; affected = 1; }
  } else if (s.includes('pending_email = ?') && s.includes("status = 'superseded'")) {
    for (const r of rows) {
      if (r.pending_email !== params[0] || r.id === params[1]) continue;
      if (['pending', 'sending', 'sent', 'send_failed'].includes(r.status)) {
        r.status = 'superseded'; r.code_hash = null; r.claim_token = null; affected += 1;
      }
    }
  } else if (s.includes('account_id = ?') && (s.includes("status = 'superseded'") || s.includes("status = 'cancelled'"))) {
    const target = s.includes('cancelled') ? 'cancelled' : 'superseded';
    for (const r of rows) {
      if (r.account_id !== params[0]) continue;
      if (s.includes('id <> ?') && r.id === params[1]) continue;
      if (['pending', 'sending', 'sent', 'send_failed'].includes(r.status)) {
        r.status = target; r.code_hash = null; r.claim_token = null; affected += 1;
      }
    }
  } else if (s.includes("status = 'superseded'") || s.includes("status = 'exhausted'")) {
    const r = byId(params[0]);
    if (r) { r.status = s.includes('exhausted') ? 'exhausted' : 'superseded'; r.code_hash = null; affected = 1; }
  } else {
    throw new Error('fake db: unhandled UPDATE: ' + s);
  }
  return { affectedRows: affected };
}

function runQuery(sql, params = []) {
  const s = sql.replace(/\s+/g, ' ').trim();
  if (s.startsWith('UPDATE ')) return runUpdate(s, params);
  if (s.includes('FROM accounts WHERE owner_email = ?')) {
    return store.accounts
      .filter((a) => a.owner_email === params[0] && (!s.includes('id <>') || a.id !== params[1]))
      .map((a) => ({ ...a }));
  }
  if (s.includes('FROM accounts WHERE id = ?')) {
    const a = store.accounts.find((x) => x.id === params[0]);
    return a ? [{ ...a }] : [];
  }
  if (s.includes('FROM licences l JOIN branches')) {
    return store.licences
      .filter((l) => {
        const b = store.branches.find((x) => x.id === l.branch_id);
        return b && b.account_id === params[0];
      })
      .map((l) => ({ id: l.id, licence_key: l.licence_key, device_fingerprint: l.device_fingerprint }));
  }
  if (s.startsWith('INSERT INTO password_reset_requests')) {
    const row = {
      id: store.nextId++, account_id: params[0], email: params[1], licence_id: params[2],
      status: 'pending', attempts: 0, ip: params[3], code_hash: null, claim_token: null,
      sending_started_at: null, created_at: params[4], sent_at: null, expires_at: null,
      verified_at: null, handled_by: null, handled_at: null,
    };
    store.requests.push(row);
    return { insertId: row.id, affectedRows: 1 };
  }
  if (s.startsWith('INSERT INTO owner_email_verifications')) {
    const row = {
      id: store.nextId++, account_id: params[0], pending_email: params[1],
      status: 'pending', attempts: 0, requested_by: params[2], ip: params[3],
      code_hash: null, claim_token: null, sending_started_at: null,
      created_at: params[4], sent_at: null, expires_at: null, verified_at: null,
    };
    store.verifications.push(row);
    return { insertId: row.id, affectedRows: 1 };
  }
  if (s.includes('FROM owner_email_verifications') && s.includes('pending_email = ? AND account_id <> ?')) {
    return store.verifications
      .filter((r) => r.pending_email === params[0] && r.account_id !== params[1]
        && ['pending', 'sending', 'sent', 'send_failed'].includes(r.status))
      .map((r) => ({ id: r.id }));
  }
  if (s.includes('FROM owner_email_verifications') && s.includes('created_at > ?')) {
    return store.verifications
      .filter((r) => r.account_id === params[0] && r.created_at > params[1])
      .sort((a, b) => b.id - a.id)
      .map((r) => ({ id: r.id, status: r.status, sending_started_at: r.sending_started_at, created_at: r.created_at }));
  }
  if (s.includes('FROM owner_email_verifications') && s.includes("status = 'sent'")) {
    return store.verifications
      .filter((r) => r.pending_email === params[0] && r.status === 'sent' && r.code_hash)
      .sort((a, b) => b.id - a.id).slice(0, 1)
      .map((r) => ({ id: r.id, account_id: r.account_id, code_hash: r.code_hash, attempts: r.attempts, expires_at: r.expires_at }));
  }
  if (s.includes('FROM owner_email_verifications') && s.includes('pending_email, status')) {
    return store.verifications
      .filter((r) => r.account_id === params[0]
        && ['pending', 'sending', 'sent', 'send_failed'].includes(r.status))
      .sort((a, b) => b.id - a.id).slice(0, 1)
      .map((r) => ({ ...r }));
  }
  if (s.includes('FROM password_reset_requests') && s.includes("status IN ('pending','sending','sent','send_failed')") && s.includes('FOR UPDATE')) {
    return store.requests
      .filter((r) => r.account_id === params[0]
        && ['pending', 'sending', 'sent', 'send_failed'].includes(r.status))
      .map((r) => ({ id: r.id, status: r.status, sending_started_at: r.sending_started_at, sent_at: r.sent_at || null }));
  }
  if (s.includes('FROM password_reset_requests') && s.includes("status = 'sent'")) {
    return store.requests
      .filter((r) => r.account_id === params[0] && r.status === 'sent' && r.code_hash)
      .sort((a, b) => b.id - a.id).slice(0, 1)
      .map((r) => ({ id: r.id, licence_id: r.licence_id, code_hash: r.code_hash, attempts: r.attempts, expires_at: r.expires_at }));
  }
  if (s.includes('SELECT r.id, r.account_id, r.email, r.licence_id')) {
    return store.requests.slice().sort((a, b) => b.id - a.id).slice(0, params[0])
      .map((r) => {
        const a = store.accounts.find((x) => x.id === r.account_id);
        return { ...r, shop_name: a.shop_name, whatsapp: a.whatsapp };
      });
  }
  if (s.includes('COUNT(*) AS n FROM password_reset_requests')) {
    return [{ n: store.requests.filter((r) => ['pending', 'sending', 'send_failed'].includes(r.status)).length }];
  }
  if (s.includes('SELECT r.id, r.account_id, r.email, r.status')) {
    const r = store.requests.find((x) => x.id === params[0]);
    if (!r) return [];
    const a = store.accounts.find((x) => x.id === r.account_id);
    return [{
      id: r.id, account_id: r.account_id, email: r.email, status: r.status,
      sending_started_at: r.sending_started_at, shop_name: a.shop_name,
      account_status: a.status, owner_email: a.owner_email,
      owner_email_verified_at: a.owner_email_verified_at,
    }];
  }
  if (s.includes('SELECT id, account_id, status FROM password_reset_requests')) {
    const r = store.requests.find((x) => x.id === params[0]);
    return r ? [{ id: r.id, account_id: r.account_id, status: r.status }] : [];
  }
  throw new Error('fake db: unhandled SQL: ' + s);
}

let txQueue = Promise.resolve();
const stubDb = {
  pool: { query: async (sql, params) => [runQuery(sql, params), []], end: async () => {} },
  q: async (sql, params) => runQuery(sql, params),
  one: async (sql, params) => {
    const rows = runQuery(sql, params);
    return Array.isArray(rows) ? rows[0] || null : rows;
  },
  all: async (sql, params) => runQuery(sql, params),
  // Serialised like the account-row FOR UPDATE lock the real code takes:
  // concurrent transactions observe each other's committed rows.
  tx: (fn) => {
    const run = txQueue.then(() => fn({ query: async (sql, params) => [runQuery(sql, params), []] }));
    txQueue = run.catch(() => {});
    return run;
  },
  ping: async () => true,
};
const stubAudit = {
  record: async (_conn, entry) => { auditRows.push(entry); },
  log: async (entry) => { auditRows.push(entry); },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === './db' || request === '../db') return stubDb;
  if (request === './audit' || request === '../audit') return stubAudit;
  return origLoad.call(this, request, ...rest);
};

const config = require('../src/config');
const mailer = require('../src/mailer');
const templates = require('../src/mail-templates');
const passwordReset = require('../src/password-reset');
const ownerEmail = require('../src/owner-email');

function sinkMode() {
  Object.assign(config.smtp, {
    mode: 'sink', production: false, host: '', port: 587, user: '', pass: '',
    from: 'no-reply@temo.example', fromName: 'Temo', replyTo: 'support@temo.example',
    secure: false, allowInsecure: false, tlsServername: '', recipientAllowlist: [],
    timeoutMs: 5000,
  });
}
function seed() {
  store.accounts = [
    { id: 1, shop_name: 'محل النور', owner_name: 'أحمد', whatsapp: '01012345678', owner_email: 'owner@example.com', owner_email_verified_at: new Date(), status: 'active' },
    { id: 2, shop_name: 'محل تاني', owner_name: 'سارة', whatsapp: '01098765432', owner_email: 'other@example.com', owner_email_verified_at: new Date(), status: 'active' },
    { id: 3, shop_name: 'محل قديم', owner_name: 'خالد', whatsapp: '01055555555', owner_email: 'legacy@example.com', owner_email_verified_at: null, status: 'active' },
    { id: 4, shop_name: 'محل جديد', owner_name: 'منى', whatsapp: '01044444444', owner_email: null, owner_email_verified_at: null, status: 'active' },
  ];
  store.branches = [{ id: 11, account_id: 1 }, { id: 21, account_id: 2 }];
  store.licences = [
    { id: 101, branch_id: 11, licence_key: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', device_fingerprint: 'fp-owner-device-1' },
    { id: 201, branch_id: 21, licence_key: 'TMO-FFFF-GGGG-HHHH-JJJJ-KKKK', device_fingerprint: 'fp-other-device-1' },
  ];
  store.requests = [];
  store.verifications = [];
  store.nextId = 1;
  auditRows.length = 0;
  mailer.clearSink();
  sinkMode();
}
function codeFromSink(index = -1) {
  const msgs = mailer.sinkMessages();
  const msg = msgs[index < 0 ? msgs.length + index : index];
  const m = /\b(\d{6})\b/.exec(msg.text);
  return m ? m[1] : null;
}
const wrongOf = (code) => (code === '000000' ? '111111' : '000000');

test.after(() => fs.rmSync(keyDir, { recursive: true, force: true }));

// --- mailer config / template -------------------------------------------------
test('mailer config: strict mode/port-secure/from-domain/allowlist/insecure rules', () => {
  const base = {
    mode: 'live', production: true, host: 'smtp.provider.example', port: 587,
    user: 'u', pass: 'p', from: 'no-reply@inseka.net', fromName: 'Temo',
    replyTo: 'support@inseka.net', secure: false, allowInsecure: false,
    tlsServername: '', recipientAllowlist: [],
  };
  // provider.example is a hostname, not a reserved From domain: valid shape.
  assert.equal(mailer.validateConfig(base).configured, true);
  assert.ok(mailer.validateConfig({ ...base, mode: 'bogus' }).issues.includes('mail_mode_invalid'));
  assert.ok(mailer.validateConfig({ ...base, mode: 'sink' }).issues.includes('sink_in_production'));
  assert.ok(mailer.validateConfig({ ...base, port: 465 }).issues.includes('port_secure_mismatch'));
  assert.ok(mailer.validateConfig({ ...base, secure: true }).issues.includes('port_secure_mismatch'));
  assert.ok(mailer.validateConfig({ ...base, port: 'abc' }).issues.includes('port_invalid'));
  assert.ok(mailer.validateConfig({ ...base, host: 'https://smtp.x' }).issues.includes('host_invalid'));
  assert.ok(mailer.validateConfig({ ...base, from: 'no-reply@example.com' }).issues.includes('from_domain_reserved'));
  assert.ok(mailer.validateConfig({ ...base, allowInsecure: true }).issues.includes('allow_insecure_production'));
  assert.ok(mailer.validateConfig({ ...base, user: '', pass: '' }).issues.includes('auth_required'));
  assert.ok(mailer.validateConfig({ ...base, replyTo: 'bad' }).issues.includes('reply_to_invalid'));
  assert.ok(mailer.validateConfig({ ...base, tlsServername: 'bad host' }).issues.includes('tls_servername_invalid'));
  assert.ok(mailer.validateConfig({ ...base, production: false }).issues.includes('recipient_allowlist_empty'));
  assert.equal(mailer.validateConfig({ ...base, mode: 'off' }).configured, false);
  const status = mailer.status(base);
  assert.equal(status.from_domain, 'inseka.net');
  assert.ok(!JSON.stringify(status).includes('"p"'), 'status carries no secret');
});

test('mailer: sink captures multipart Temo mail; live non-prod allowlist enforced', async () => {
  seed();
  const message = templates.passwordResetMail({ code: '123456', shopName: 'محل <النور>' });
  const out = await mailer.sendMail({ to: 'owner@example.com', ...message });
  assert.equal(out.sink, true);
  const [msg] = mailer.sinkMessages();
  assert.match(msg.raw, /From: Temo <no-reply@temo\.example>/);
  assert.match(msg.raw, /Reply-To: support@temo\.example/);
  assert.match(msg.raw, /multipart\/alternative/);
  assert.match(msg.raw, /text\/plain/);
  assert.match(msg.raw, /text\/html/);
  assert.match(msg.text, /123456/);
  assert.match(msg.text, /١٠ دقائق/);
  assert.match(msg.text, /متشاركش الكود/);
  assert.match(msg.text, /دعم تيمو عمره ما هيطلب/);
  assert.match(msg.text, /تجاهل الرسالة/);
  assert.ok(!msg.html.includes('<النور>'), 'shop name escaped in HTML');
  assert.ok(!/licence|password_hash|01012345678/i.test(msg.text), 'no sensitive data');

  Object.assign(config.smtp, {
    mode: 'live', host: '127.0.0.1', port: 1, user: '', pass: '',
    recipientAllowlist: ['allowed@example.com'],
  });
  await assert.rejects(
    () => mailer.sendMail({ to: 'owner@example.com', subject: 'x', text: 'y' }),
    (err) => err.code === 'EMAIL_RECIPIENT_NOT_ALLOWED'
  );
});

// --- owner-email verification ---------------------------------------------------
test('owner email: pending is not active, old stays, success flips + cancels + notifies', async () => {
  seed();
  // A live reset code for the old address exists before the change.
  await passwordReset.requestReset({ email: 'owner@example.com' });
  const resetCode = codeFromSink();
  assert.equal(store.requests[0].status, 'sent');

  const req = await ownerEmail.requestVerification({
    accountId: 1, email: 'New-Owner@Example.com', operatorId: 9,
  });
  assert.equal(req.outcome, 'sent');
  assert.equal(store.accounts[0].owner_email, 'owner@example.com', 'old stays until verified');
  const verifyCode = codeFromSink();
  assert.match(store.verifications[0].code_hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(store.verifications).includes(verifyCode), 'hash only at rest');

  // Pending address receives no reset; old address still does.
  const pendingReset = await passwordReset.requestReset({ email: 'new-owner@example.com' });
  assert.equal(pendingReset.outcome, 'no_matching_account');

  const bad = await ownerEmail.verifyVerification({ email: 'new-owner@example.com', code: wrongOf(verifyCode) });
  assert.equal(bad.outcome, 'invalid');
  assert.equal(store.accounts[0].owner_email, 'owner@example.com');

  const ok = await ownerEmail.verifyVerification({
    email: 'new-owner@example.com', code: verifyCode, operatorId: 9,
  });
  assert.equal(ok.outcome, 'verified');
  assert.deepEqual(ok.notified, { old: true, new: true });
  assert.equal(store.accounts[0].owner_email, 'new-owner@example.com');
  assert.ok(store.accounts[0].owner_email_verified_at);
  assert.equal(store.requests[0].status, 'superseded', 'old reset codes cancelled');
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code: resetCode })).outcome, 'invalid');
  const notices = mailer.sinkMessages().slice(-2);
  assert.deepEqual(notices.map((n) => n.to), ['owner@example.com', 'new-owner@example.com']);
  // Audit carries hashes, never the plain addresses in detail.
  const verifiedAudit = auditRows.find((a) => a.action === 'account.owner_email_verified');
  assert.ok(verifiedAudit.detail.old_email_hash && verifiedAudit.detail.new_email_hash);
  assert.ok(!JSON.stringify(verifiedAudit.detail).includes('@example.com'));
  assert.equal(verifiedAudit.actor_id, 9);
  // Reuse of the verification code fails.
  assert.equal((await ownerEmail.verifyVerification({ email: 'new-owner@example.com', code: verifyCode })).outcome, 'invalid');
});

test('owner email: unregistered setup, invalid/taken/forbidden, legacy must re-verify', async () => {
  seed();
  assert.equal((await ownerEmail.requestVerification({ accountId: 4, email: 'mona@example.com' })).outcome, 'forbidden');
  assert.equal((await ownerEmail.requestVerification({ accountId: 4, email: 'nope', operatorId: 9 })).outcome, 'invalid_email');
  assert.equal((await ownerEmail.requestVerification({ accountId: 4, email: 'owner@example.com', operatorId: 9 })).outcome, 'email_taken');
  const setup = await ownerEmail.requestVerification({ accountId: 4, email: 'mona@example.com', operatorId: 9 });
  assert.equal(setup.outcome, 'sent');
  assert.equal(store.accounts[3].owner_email, null, 'not active before verification');
  assert.equal((await ownerEmail.verifyVerification({ email: 'mona@example.com', code: codeFromSink() })).outcome, 'verified');
  assert.equal(store.accounts[3].owner_email, 'mona@example.com');

  // Legacy unverified address: reset is a no-op until re-verified.
  const legacy = await passwordReset.requestReset({ email: 'legacy@example.com' });
  assert.equal(legacy.outcome, 'no_matching_account');
  assert.equal(store.requests.length, 0);
  const reverify = await ownerEmail.requestVerification({ accountId: 3, email: 'legacy@example.com', operatorId: 9 });
  assert.equal(reverify.outcome, 'sent');
  assert.equal((await ownerEmail.verifyVerification({ email: 'legacy@example.com', code: codeFromSink() })).outcome, 'verified');
  assert.equal((await passwordReset.requestReset({ email: 'legacy@example.com' })).outcome, 'sent');
});

test('owner email: expiry, attempts exhaust, rate limit, pending cancel/clear', async () => {
  seed();
  const t0 = new Date();
  await ownerEmail.requestVerification({ accountId: 4, email: 'mona@example.com', operatorId: 9 }, { now: t0 });
  // Cooldown, then hourly cap.
  assert.equal((await ownerEmail.requestVerification(
    { accountId: 4, email: 'mona@example.com', operatorId: 9 }, { now: new Date(t0.getTime() + 1000) }
  )).outcome, 'rate_limited');
  await ownerEmail.requestVerification(
    { accountId: 4, email: 'mona@example.com', operatorId: 9 }, { now: new Date(t0.getTime() + 61000) });
  await ownerEmail.requestVerification(
    { accountId: 4, email: 'mona@example.com', operatorId: 9 }, { now: new Date(t0.getTime() + 122000) });
  assert.equal((await ownerEmail.requestVerification(
    { accountId: 4, email: 'mona@example.com', operatorId: 9 }, { now: new Date(t0.getTime() + 183000) }
  )).outcome, 'rate_limited');

  const live = store.verifications[store.verifications.length - 1];
  const code = codeFromSink();
  for (let i = 0; i < ownerEmail.MAX_ATTEMPTS; i += 1) {
    assert.equal((await ownerEmail.verifyVerification(
      { email: 'mona@example.com', code: wrongOf(code) }, { now: new Date(t0.getTime() + 200000) }
    )).outcome, 'invalid');
  }
  assert.equal(live.status, 'exhausted');
  assert.equal((await ownerEmail.verifyVerification({ email: 'mona@example.com', code })).outcome, 'invalid');

  // Expiry: fresh account, code verified after TTL.
  seed();
  await ownerEmail.requestVerification({ accountId: 4, email: 'mona@example.com', operatorId: 9 }, { now: t0 });
  const expCode = codeFromSink();
  const late = new Date(t0.getTime() + (ownerEmail.CODE_TTL_SECONDS + 1) * 1000);
  assert.equal((await ownerEmail.verifyVerification({ email: 'mona@example.com', code: expCode }, { now: late })).outcome, 'invalid');
  assert.equal(store.accounts[3].owner_email, null);

  // Cancel pending, then clear a verified binding (notifies old, cancels codes).
  seed();
  await ownerEmail.requestVerification({ accountId: 1, email: 'new@example.com', operatorId: 9 });
  assert.equal((await ownerEmail.cancelPending({ accountId: 1 })).outcome, 'forbidden');
  assert.equal((await ownerEmail.cancelPending({ accountId: 1, operatorId: 9 })).outcome, 'cancelled');
  assert.equal((await ownerEmail.verifyVerification({ email: 'new@example.com', code: codeFromSink() })).outcome, 'invalid');
  await passwordReset.requestReset({ email: 'owner@example.com' });
  const cleared = await ownerEmail.clearOwnerEmail({ accountId: 1, operatorId: 9 });
  assert.equal(cleared.outcome, 'cleared');
  assert.equal(cleared.notified, true);
  assert.equal(store.accounts[0].owner_email, null);
  assert.equal(store.requests[0].status, 'superseded');
});

// --- reset cycle ----------------------------------------------------------------
test('reset: licence/device mismatch neither requests nor burns; correct binding verifies', async () => {
  seed();
  const mismatch = await passwordReset.requestReset({
    email: 'owner@example.com', licenceKey: 'TMO-FFFF-GGGG-HHHH-JJJJ-KKKK',
    deviceFingerprint: 'fp-other-device-1',
  });
  assert.equal(mismatch.outcome, 'no_matching_account');
  assert.equal(store.requests.length, 0);
  assert.equal(mailer.sinkMessages().length, 0);

  await passwordReset.requestReset({
    email: 'owner@example.com', licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE',
    deviceFingerprint: 'fp-owner-device-1',
  });
  const code = codeFromSink();
  const otherVerify = await passwordReset.verifyReset({
    email: 'owner@example.com', code,
    licenceKey: 'TMO-FFFF-GGGG-HHHH-JJJJ-KKKK', deviceFingerprint: 'fp-other-device-1',
  });
  assert.equal(otherVerify.outcome, 'invalid');
  assert.equal(store.requests[0].attempts, 0, 'mismatch consumes no attempt');
  assert.equal(store.requests[0].status, 'sent', 'mismatch does not burn the code');
  const ok = await passwordReset.verifyReset({
    email: 'owner@example.com', code,
    licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', deviceFingerprint: 'fp-owner-device-1',
  });
  assert.equal(ok.outcome, 'verified');
});

test('reset: concurrent request/resend send once; stale sending recovers as send_failed', async () => {
  seed();
  let release;
  const blocking = {
    isConfigured: () => true,
    sendMail: () => new Promise((resolve) => { release = () => resolve({ sent: true }); }),
  };
  const first = passwordReset.requestReset({ email: 'owner@example.com' }, { mailer: blocking });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.requests[0].status, 'sending');
  const second = await passwordReset.requestReset({ email: 'owner@example.com' }, { mailer: blocking });
  assert.equal(second.outcome, 'already_sending');
  assert.equal(store.requests.length, 1, 'no second row/mail');
  const resend = await passwordReset.resendRequest(store.requests[0].id, 9, { mailer: blocking });
  assert.equal(resend.outcome, 'already_sending');
  release();
  assert.equal((await first).outcome, 'sent');

  // Crash after accept: row stuck in sending, code unusable, recovery parks it.
  seed();
  await passwordReset.requestReset({ email: 'owner@example.com' });
  const code = codeFromSink();
  const row = store.requests[0];
  row.status = 'sending';
  row.sending_started_at = new Date(Date.now() - 10 * 60 * 1000);
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code })).outcome, 'invalid');
  assert.equal(await passwordReset.recoverStaleSending(), 1);
  assert.equal(row.status, 'send_failed');
  assert.equal(row.code_hash, null);
  assert.equal(await passwordReset.pendingCount(), 1, 'send_failed is operator-visible');
  const list = await passwordReset.listRequests();
  assert.equal(list[0].status, 'send_failed');
  // Resend after recovery issues a fresh usable code.
  assert.equal((await passwordReset.resendRequest(row.id, 9)).outcome, 'sent');
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code: codeFromSink() })).outcome, 'verified');
});

test('reset: SMTP outage parks send_failed, old code dead, restart recovery idempotent', async () => {
  seed();
  const failing = {
    isConfigured: () => true,
    sendMail: async () => { const e = new Error('down'); e.code = 'EMAIL_SEND_FAILED'; throw e; },
  };
  const res = await passwordReset.requestReset({ email: 'owner@example.com' }, { mailer: failing });
  assert.equal(res.outcome, 'send_failed');
  assert.equal(store.requests[0].code_hash, null);
  assert.ok(auditRows.some((a) => a.action === 'password_reset.send_failed'));
  assert.equal(await passwordReset.recoverStaleSending(), 0);
  assert.equal(await ownerEmail.recoverStaleSending(), 0);
  // No code material or secret in audit rows.
  assert.ok(!JSON.stringify(auditRows).includes('smtp-test-pass'));
});

// --- verifyConnection over loopback fake SMTP -----------------------------------
function fakeSmtp({ hang = false } = {}) {
  const commands = [];
  const server = net.createServer((socket) => {
    if (hang) return; // accept and never greet: deadline must fire
    let buffer = '';
    let authStep = 0;
    socket.write('220 fake.local ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        commands.push(line.split(' ')[0].toUpperCase());
        if (line.startsWith('EHLO')) socket.write('250-fake.local\r\n250 AUTH LOGIN\r\n');
        else if (line.startsWith('AUTH')) { authStep = 1; socket.write('334 VXNlcm5hbWU6\r\n'); }
        else if (authStep === 1) { authStep = 2; socket.write('334 UGFzc3dvcmQ6\r\n'); }
        else if (authStep === 2) { authStep = 0; socket.write('235 ok\r\n'); }
        else if (line.startsWith('QUIT')) { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, commands, port: server.address().port }));
  });
}

test('verifyConnection: connect/EHLO/AUTH/QUIT, sends nothing; deadline bounds a hang', async () => {
  const { server, commands, port } = await fakeSmtp();
  try {
    const smtp = {
      mode: 'live', production: false, host: '127.0.0.1', port,
      user: 'reset@temo.example', pass: 'smtp-test-pass',
      from: 'no-reply@temo.example', fromName: 'Temo', replyTo: '',
      secure: false, allowInsecure: false, tlsServername: '',
      recipientAllowlist: ['@example.com'], timeoutMs: 5000,
    };
    const result = await mailer.verifyConnection(smtp);
    assert.deepEqual(result, { ok: true, mode: 'live', sent: false, tls: false, authenticated: true });
    assert.ok(!commands.includes('MAIL') && !commands.includes('DATA'), 'no mail sent');
    assert.ok(commands.includes('QUIT'));
  } finally {
    await new Promise((r) => server.close(r));
  }

  const hang = await fakeSmtp({ hang: true });
  try {
    const started = Date.now();
    await assert.rejects(
      () => mailer.verifyConnection({
        mode: 'live', production: false, host: '127.0.0.1', port: hang.port,
        user: '', pass: '', from: 'no-reply@temo.example', fromName: 'Temo',
        secure: false, allowInsecure: false, recipientAllowlist: ['@example.com'],
        timeoutMs: 300,
      }),
      (err) => err.code === 'EMAIL_SEND_FAILED'
    );
    assert.ok(Date.now() - started < 3000, 'overall deadline, not a hang');
  } finally {
    hang.server.close();
  }
  await assert.rejects(
    () => mailer.verifyConnection({ mode: 'off' }),
    (err) => err.code === 'EMAIL_NOT_CONFIGURED'
  );
  const sinkResult = await mailer.verifyConnection({
    mode: 'sink', production: false, from: 'no-reply@temo.example', fromName: 'Temo',
  });
  assert.equal(sinkResult.mode, 'sink');
  assert.equal(sinkResult.sent, false);
});

// --- route guards (branch manager / normal user cannot change binding) ---------
test('routes: owner-email + mail check are operator-owner only; merchant has none', () => {
  const operator = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'operator.js'), 'utf8');
  for (const route of ['/accounts/:id(\\\\d+)/owner-email', '/accounts/:id(\\\\d+)/owner-email/verify',
    '/accounts/:id(\\\\d+)/owner-email/cancel', '/mail/verify-connection']) {
    const at = operator.indexOf("'" + route + "'");
    assert.ok(at > 0, route + ' exists');
    assert.match(operator.slice(at, at + 160), /requireOwner/, route + ' is owner-only');
    assert.match(operator.slice(at, at + 200), /requireCsrf/, route + ' is CSRF-guarded');
  }
  const merchant = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'merchant.js'), 'utf8');
  assert.ok(!merchant.includes('owner-email') && !merchant.includes('owner_email'),
    'merchant surface cannot change the owner binding');
});

test('review regressions: concurrent owner/reset requests mail once; licence adopted on verify', async () => {
  seed();
  // Two concurrent operator submits for one account: one code, one mail,
  // the second hits the cooldown re-checked under the account lock.
  const [a, b] = await Promise.all([
    ownerEmail.requestVerification({ accountId: 4, email: 'mona@example.com', operatorId: 9 }),
    ownerEmail.requestVerification({ accountId: 4, email: 'mona2@example.com', operatorId: 9 }),
  ]);
  // Either honest block depending on whether the first send had
  // finished when the second acquired the lock — never a second mail.
  assert.ok(['already_sending', 'rate_limited'].includes([a.outcome, b.outcome].find((o) => o !== 'sent')));
  assert.equal([a.outcome, b.outcome].filter((o) => o === 'sent').length, 1);
  assert.equal(store.verifications.filter((r) => r.status === 'sent').length, 1);
  assert.equal(mailer.sinkMessages().length, 1);

  // Two concurrent first reset requests: exactly one mail/code is live.
  seed();
  const [r1, r2] = await Promise.all([
    passwordReset.requestReset({ email: 'owner@example.com' }),
    passwordReset.requestReset({ email: 'owner@example.com' }),
  ]);
  assert.equal([r1, r2].filter((r) => r.outcome === 'sent').length, 1);
  assert.equal(mailer.sinkMessages().length, 1, 'one mail for concurrent requests');

  // Code requested without a licence, redeemed with a verified binding:
  // token carries that licence instead of burning for a NULL-licence token.
  seed();
  await passwordReset.requestReset({ email: 'owner@example.com' });
  const ok = await passwordReset.verifyReset({
    email: 'owner@example.com', code: codeFromSink(),
    licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', deviceFingerprint: 'fp-owner-device-1',
  });
  assert.equal(ok.outcome, 'verified');
  const payload = JSON.parse(Buffer.from(ok.envelope.payload, 'base64url').toString('utf8'));
  assert.equal(payload.licence_id, 101);
  assert.equal(payload.account_id, 1);
});

// --- environment fail-closed (sink / allowlist / insecure) --------------------
test('mailer environment: sink only in development/test, whatever NODE_ENV says', async () => {
  const sink = {
    mode: 'sink', host: '', port: 587, user: '', pass: '',
    from: 'no-reply@temo.example', fromName: 'Temo', replyTo: '',
    secure: false, allowInsecure: false, tlsServername: '', recipientAllowlist: [],
  };
  for (const environment of ['production', 'staging', '', 'prod', 'live']) {
    const v = mailer.validateConfig({ ...sink, environment });
    assert.equal(v.configured, false, 'sink refused for NODE_ENV=' + JSON.stringify(environment));
    assert.ok(v.issues.includes('sink_in_production'));
    await assert.rejects(
      () => mailer.sendMail(
        { to: 'owner@example.com', subject: 'x', text: 'y' },
        { ...sink, environment }
      ),
      (err) => err.code === 'EMAIL_NOT_CONFIGURED',
      'sendMail refuses the sink for NODE_ENV=' + JSON.stringify(environment)
    );
  }
  for (const environment of ['development', 'test']) {
    assert.equal(mailer.validateConfig({ ...sink, environment }).configured, true);
  }
  // Legacy hand-built objects without environment keep the boolean reading.
  assert.equal(mailer.validateConfig({ ...sink, production: false }).configured, true);
  assert.equal(mailer.validateConfig({ ...sink, production: true }).configured, false);
});

test('mailer environment: unset NODE_ENV gets production-grade live rules + allowlist', async () => {
  const live = {
    mode: 'live', host: 'smtp.provider.example', port: 587,
    user: 'u', pass: 'p', from: 'no-reply@inseka.net', fromName: 'Temo',
    replyTo: '', secure: false, allowInsecure: false, tlsServername: '',
    recipientAllowlist: ['allowed@example.com'],
  };
  // Unset: allowInsecure and reserved From are production-rejected, and
  // recipients stay allowlist-bound (only explicit production mails free).
  assert.ok(mailer.validateConfig({ ...live, environment: '', allowInsecure: true })
    .issues.includes('allow_insecure_production'));
  assert.ok(mailer.validateConfig({ ...live, environment: '', from: 'no-reply@example.com' })
    .issues.includes('from_domain_reserved'));
  assert.ok(mailer.validateConfig({ ...live, environment: '', user: '', pass: '' })
    .issues.includes('auth_required'));
  assert.ok(mailer.validateConfig({ ...live, environment: '', recipientAllowlist: [] })
    .issues.includes('recipient_allowlist_empty'));
  await assert.rejects(
    () => mailer.sendMail(
      { to: 'owner@example.com', subject: 'x', text: 'y' },
      { ...live, environment: '' }
    ),
    (err) => err.code === 'EMAIL_RECIPIENT_NOT_ALLOWED'
  );
  // Staging: same allowlist binding; malformed entries are named.
  await assert.rejects(
    () => mailer.sendMail(
      { to: 'owner@example.com', subject: 'x', text: 'y' },
      { ...live, environment: 'staging' }
    ),
    (err) => err.code === 'EMAIL_RECIPIENT_NOT_ALLOWED'
  );
  assert.ok(mailer.validateConfig({
    ...live, environment: 'staging', recipientAllowlist: ['not-an-address'],
  }).issues.includes('recipient_allowlist_invalid'));
  assert.equal(mailer.validateConfig({
    ...live, environment: 'staging', recipientAllowlist: ['@example.com', 'a@b.co'],
  }).configured, true);
  assert.ok(mailer.validateConfig({ ...live, environment: 'staging', timeoutMs: 5 })
    .issues.includes('timeout_invalid'));
});

// --- AUTH PLAIN-only server -----------------------------------------------------
test('verifyConnection: AUTH PLAIN when LOGIN is not offered', async () => {
  const commands = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.write('220 fake.local ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        commands.push(line.split(' ')[0].toUpperCase());
        if (line.startsWith('EHLO')) socket.write('250-fake.local\r\n250 AUTH PLAIN\r\n');
        else if (line.startsWith('AUTH PLAIN ')) {
          const decoded = Buffer.from(line.slice('AUTH PLAIN '.length), 'base64').toString('utf8');
          socket.write(decoded === '\0reset@temo.example\0smtp-test-pass' ? '235 ok\r\n' : '535 no\r\n');
        } else if (line.startsWith('QUIT')) { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const result = await mailer.verifyConnection({
      mode: 'live', production: false, environment: 'test', host: '127.0.0.1',
      port: server.address().port, user: 'reset@temo.example', pass: 'smtp-test-pass',
      from: 'no-reply@temo.example', fromName: 'Temo', replyTo: '',
      secure: false, allowInsecure: false, tlsServername: '',
      recipientAllowlist: ['@example.com'], timeoutMs: 5000,
    });
    assert.equal(result.authenticated, true);
    assert.ok(commands.includes('AUTH'));
    assert.ok(!commands.includes('MAIL') && !commands.includes('DATA'), 'no mail sent');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('reset: deferred send answers before SMTP completes (anti-enumeration timing)', async () => {
  seed();
  let release;
  const blocking = {
    isConfigured: () => true,
    sendMail: () => new Promise((resolve) => { release = () => resolve({ sent: true }); }),
  };
  const started = Date.now();
  const queued = await passwordReset.requestReset(
    { email: 'owner@example.com' },
    { mailer: blocking, deferSend: true }
  );
  assert.equal(queued.outcome, 'queued');
  assert.ok(Date.now() - started < 1000, 'known email does not wait on SMTP');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.requests[0].status, 'sending', 'send continues in-process');
  release();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.requests[0].status, 'sent');
});
