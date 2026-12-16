'use strict';
/* Password-reset tests. Isolated: no real DB, no external network.
 * The DB layer is an in-memory fake matched on the SQL the feature issues,
 * SMTP is a loopback server speaking just enough protocol, and the signing
 * key is a throwaway Ed25519 pair in a temp dir. The API routes under test
 * are the real Express router. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// Environment must be set before config is required by any src module.
process.env.NODE_ENV = 'test';
process.env.APP_SECRET = 'test-app-secret-at-least-32-chars-long!!';
process.env.CRON_SECRET = 'test-cron-secret-at-least-32-chars-long!';
process.env.PUBLIC_URL = 'http://127.0.0.1:3000';
delete process.env.SMTP_HOST;
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;
delete process.env.SMTP_FROM;
delete process.env.MAIL_MODE;
delete process.env.MAIL_RECIPIENT_ALLOWLIST;
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-pwreset-'));
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(
  path.join(keyDir, 'licence-private.pem'),
  privateKey.export({ type: 'pkcs8', format: 'pem' })
);
process.env.LICENCE_PRIVATE_KEY_PATH = path.join(keyDir, 'licence-private.pem');
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });

// --- in-memory fake DB -------------------------------------------------------
const store = {
  accounts: [],
  branches: [],
  licences: [],
  requests: [],
  nextRequestId: 1,
};
const auditRows = [];

function runQuery(sql, params = []) {
  const s = sql.replace(/\s+/g, ' ').trim();
  if (s.includes('FROM accounts WHERE owner_email = ?') && !s.includes('id <>')) {
    const row = store.accounts.find((a) => a.owner_email === params[0]);
    return row ? [{ ...row }] : [];
  }
  if (s.includes('FROM accounts WHERE id = ?')) {
    const row = store.accounts.find((a) => a.id === params[0]);
    return row ? [{ ...row }] : [];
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
      id: store.nextRequestId++,
      account_id: params[0],
      email: params[1],
      licence_id: params[2],
      status: 'pending',
      attempts: 0,
      ip: params[3],
      code_hash: null,
      created_at: params[4],
      sent_at: null,
      expires_at: null,
      verified_at: null,
      handled_by: null,
      handled_at: null,
    };
    store.requests.push(row);
    return { insertId: row.id, affectedRows: 1 };
  }
  if (s.startsWith('UPDATE password_reset_requests')) {
    let affected = 0;
    const byId = (id) => store.requests.find((r) => r.id === id);
    if (s.includes("status = 'superseded'") && s.includes('account_id = ?')) {
      for (const r of store.requests) {
        if (r.account_id === params[0] && ['pending', 'sending', 'sent', 'send_failed'].includes(r.status)) {
          r.status = 'superseded'; r.code_hash = null; r.claim_token = null; affected += 1;
        }
      }
    } else if (s.includes("status = 'sending', attempts = 0")) {
      // claim CAS: params code_hash, expires, claim, started, id, staleBefore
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
      for (const r of store.requests) {
        if (r.status === 'sending' && r.sending_started_at < params[0]) {
          r.status = 'send_failed'; r.code_hash = null; r.claim_token = null; r.expires_at = null; affected += 1;
        }
      }
    } else if (s.includes('attempts = ?, status = ?, code_hash = ?')) {
      const r = byId(params[3]);
      if (r) { r.attempts = params[0]; r.status = params[1]; r.code_hash = params[2]; affected = 1; }
    } else if (s.includes("status = 'verified'")) {
      const r = byId(params[1]);
      if (r) { r.status = 'verified'; r.code_hash = null; r.verified_at = params[0]; affected = 1; }
    } else if (s.includes("status = 'handled'")) {
      const r = byId(params[2]);
      if (r) { r.status = 'handled'; r.code_hash = null; r.claim_token = null; r.handled_by = params[0]; r.handled_at = params[1]; affected = 1; }
    } else if (s.includes("status = 'superseded'") || s.includes("status = 'exhausted'")) {
      const r = byId(params[0]);
      if (r) { r.status = s.includes('exhausted') ? 'exhausted' : 'superseded'; r.code_hash = null; affected = 1; }
    } else {
      throw new Error('fake db: unhandled UPDATE: ' + s);
    }
    return { affectedRows: affected };
  }
  if (s.includes('FROM password_reset_requests') && s.includes("status IN ('pending','sending','sent','send_failed')")) {
    return store.requests
      .filter((r) => r.account_id === params[0]
        && ['pending', 'sending', 'sent', 'send_failed'].includes(r.status))
      .map((r) => ({ id: r.id, status: r.status, sending_started_at: r.sending_started_at || null }));
  }
  if (s.includes('FROM password_reset_requests') && s.includes("status = 'sent'")) {
    const rows = store.requests
      .filter((r) => r.account_id === params[0] && r.status === 'sent' && r.code_hash)
      .sort((a, b) => b.id - a.id)
      .slice(0, 1)
      .map((r) => ({ id: r.id, licence_id: r.licence_id, code_hash: r.code_hash, attempts: r.attempts, expires_at: r.expires_at }));
    return rows;
  }
  if (s.includes('SELECT r.id, r.account_id, r.email, r.licence_id')) {
    return store.requests
      .slice()
      .sort((a, b) => b.id - a.id)
      .slice(0, params[0])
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
    return [{ id: r.id, account_id: r.account_id, email: r.email, status: r.status, sending_started_at: r.sending_started_at || null, shop_name: a.shop_name, account_status: a.status, owner_email: a.owner_email, owner_email_verified_at: a.owner_email_verified_at }];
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
const buckets = new Map();
const stubRatelimit = {
  hit: async (bucket, limit, windowSeconds) => {
    const hits = (buckets.get(bucket) || 0) + 1;
    buckets.set(bucket, hits);
    return { allowed: hits <= limit, hits, limit, resetIn: windowSeconds };
  },
  check: async () => ({ allowed: true, blockedBy: null, retryAfter: 0, results: {} }),
  prune: async () => 0,
};

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === './db' || request === '../db') return stubDb;
  if (request === './audit' || request === '../audit') return stubAudit;
  if (request === './ratelimit' || request === '../ratelimit') return stubRatelimit;
  return origLoad.call(this, request, ...rest);
};

const config = require('../src/config');
const mailer = require('../src/mailer');
const passwordReset = require('../src/password-reset');
const sign = require('../src/sign');
const express = require('express');
const apiRouter = require('../src/routes/api');

// --- fake SMTP server --------------------------------------------------------
const receivedMail = [];
let smtpServer = null;
let smtpPort = 0;
function startSmtp({ rejectAuth = false } = {}) {
  return new Promise((resolve) => {
    smtpServer = net.createServer((socket) => {
      let buffer = '';
      let inData = false;
      let data = '';
      socket.write('220 fake.local ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx;
        while ((idx = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (inData) {
            if (line === '.') {
              inData = false;
              receivedMail.push(data);
              data = '';
              socket.write('250 queued\r\n');
            } else {
              data += line.replace(/^\.\./, '.') + '\r\n';
            }
            continue;
          }
          const cmd = line.split(' ')[0].toUpperCase();
          if (cmd === 'EHLO') socket.write('250-fake.local\r\n250 AUTH LOGIN\r\n');
          else if (cmd === 'AUTH') { socket._authStep = 1; socket.write('334 VXNlcm5hbWU6\r\n'); }
          else if (socket._authStep === 1) { socket._authStep = 2; socket.write('334 UGFzc3dvcmQ6\r\n'); }
          else if (socket._authStep === 2) {
            socket._authStep = 0;
            socket.write(rejectAuth ? '535 bad credentials\r\n' : '235 ok\r\n');
          } else if (cmd === 'MAIL' || cmd === 'RCPT') socket.write('250 ok\r\n');
          else if (cmd === 'DATA') { inData = true; socket.write('354 go\r\n'); }
          else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
          else socket.write('250 ok\r\n');
        }
      });
    });
    smtpServer.listen(0, '127.0.0.1', () => {
      smtpPort = smtpServer.address().port;
      resolve();
    });
  });
}
function configureSmtp() {
  Object.assign(config.smtp, {
    mode: 'live',
    recipientAllowlist: ['@example.com'],
    production: false,
    fromName: 'Temo',
    replyTo: 'support@temo.example',
    tlsServername: '',
    host: '127.0.0.1',
    port: smtpPort,
    user: 'reset@temo.example',
    pass: 'smtp-test-pass',
    from: 'Temo <reset@temo.example>',
    secure: false,
    allowInsecure: false,
    timeoutMs: 5000,
  });
}
function unconfigureSmtp() {
  Object.assign(config.smtp, { mode: 'off', host: '', user: '', pass: '', from: '' });
}

function seed() {
  store.accounts = [
    { id: 1, shop_name: 'محل النور', owner_name: 'أحمد', whatsapp: '01012345678', owner_email: 'owner@example.com', owner_email_verified_at: new Date(), status: 'active' },
    { id: 2, shop_name: 'محل تاني', owner_name: 'سارة', whatsapp: '01098765432', owner_email: 'other@example.com', owner_email_verified_at: new Date(), status: 'active' },
    { id: 3, shop_name: 'محل موقوف', owner_name: 'خالد', whatsapp: '01055555555', owner_email: 'suspended@example.com', owner_email_verified_at: new Date(), status: 'suspended' },
  ];
  store.branches = [
    { id: 11, account_id: 1 },
    { id: 21, account_id: 2 },
  ];
  store.licences = [
    { id: 101, branch_id: 11, licence_key: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE', device_fingerprint: 'fp-owner-device-1' },
    { id: 201, branch_id: 21, licence_key: 'TMO-FFFF-GGGG-HHHH-JJJJ-KKKK', device_fingerprint: 'fp-other-device-1' },
  ];
  store.requests = [];
  store.nextRequestId = 1;
  auditRows.length = 0;
  receivedMail.length = 0;
  buckets.clear();
}

function codeFromMail(mail) {
  // Multipart: decode every base64 part and search the plain text.
  const parts = mail.split(/--temo-[0-9a-f]+/);
  for (const part of parts) {
    const body = part.split('\r\n\r\n').slice(1).join('\r\n\r\n');
    const b64 = body.replace(/[^A-Za-z0-9+/=]/g, '');
    if (!b64) continue;
    const text = Buffer.from(b64, 'base64').toString('utf8');
    const m = /\b(\d{6})\b/.exec(text);
    if (m) return m[1];
  }
  return null;
}

async function waitFor(cond, label) {
  for (let i = 0; i < 100; i += 1) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail('waitFor timed out: ' + label);
}
async function withApi(fn) {
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    return await fn(base);
  } finally {
    await new Promise((r) => server.close(r));
  }
}
async function post(base, pathName, body) {
  const res = await fetch(base + pathName, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test.before(async () => { await startSmtp(); });
test.after(async () => {
  if (smtpServer) await new Promise((r) => smtpServer.close(r));
  fs.rmSync(keyDir, { recursive: true, force: true });
});

// --- unit: email / code hashing ---------------------------------------------
test('normalizeEmail trims, lowercases, rejects malformed', () => {
  assert.equal(passwordReset.normalizeEmail('  Owner@Example.COM '), 'owner@example.com');
  assert.equal(passwordReset.normalizeEmail('not-an-email'), null);
  assert.equal(passwordReset.normalizeEmail('a@b'), null);
  assert.equal(passwordReset.normalizeEmail('a b@example.com'), null);
  assert.equal(passwordReset.normalizeEmail(''), null);
  assert.equal(passwordReset.normalizeEmail(null), null);
  assert.equal(passwordReset.normalizeEmail('x'.repeat(250) + '@example.com'), null);
});

test('code is 6 digits and hash is keyed + email-bound, never the code', () => {
  for (let i = 0; i < 50; i += 1) assert.match(passwordReset.generateCode(), /^\d{6}$/);
  const h = passwordReset.codeHash('owner@example.com', '123456');
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, passwordReset.codeHash('other@example.com', '123456'));
  assert.notEqual(h, crypto.createHash('sha256').update('123456').digest('hex'));
});

// --- mailer ------------------------------------------------------------------
test('mailer: unconfigured is honest, half credentials are unconfigured', async () => {
  seed();
  unconfigureSmtp();
  assert.equal(mailer.isConfigured(), false);
  await assert.rejects(
    () => mailer.sendMail({ to: 'owner@example.com', subject: 'x', text: 'y' }),
    (err) => err.code === 'EMAIL_NOT_CONFIGURED'
  );
  assert.equal(mailer.isConfigured({ host: 'h', from: 'a@example.com', user: 'u', pass: '' }), false);
  assert.equal(mailer.isConfigured({ host: 'h', from: 'bad', user: '', pass: '' }), false);
  assert.equal(mailer.isConfigured({ host: 'h', port: 587, from: 'Temo <a@example.com>', user: '', pass: '', recipientAllowlist: ['@example.com'] }), true);
});

test('mailer: sends through loopback SMTP with AUTH LOGIN', async () => {
  seed();
  configureSmtp();
  const out = await mailer.sendMail({
    to: 'owner@example.com',
    subject: 'كود استرجاع كلمة سر تيمو',
    text: 'الكود: 123456',
  });
  assert.equal(out.sent, true);
  assert.equal(receivedMail.length, 1);
  assert.match(receivedMail[0], /To: owner@example\.com/);
  assert.match(receivedMail[0], /Subject: =\?UTF-8\?B\?/);
  assert.equal(codeFromMail(receivedMail[0]), '123456');
});

// --- core flow ----------------------------------------------------------------
test('request without SMTP parks a pending row with no usable code', async () => {
  seed();
  unconfigureSmtp();
  const res = await passwordReset.requestReset({ email: 'Owner@Example.com', ip: '1.2.3.4' });
  assert.equal(res.outcome, 'email_not_configured');
  assert.equal(store.requests.length, 1);
  assert.equal(store.requests[0].status, 'pending');
  assert.equal(store.requests[0].code_hash, null);
  assert.equal(receivedMail.length, 0);
  // Nothing to verify against, whatever code is guessed.
  const verify = await passwordReset.verifyReset({ email: 'owner@example.com', code: '123456' });
  assert.equal(verify.outcome, 'invalid');
  assert.ok(auditRows.some((a) => a.action === 'password_reset.email_not_configured'));
});

test('unknown / mismatched / suspended emails create no row and no mail', async () => {
  seed();
  configureSmtp();
  for (const input of [
    { email: 'nobody@example.com' },
    { email: 'owner@example.com', licenceKey: 'TMO-FFFF-GGGG-HHHH-JJJJ-KKKK' },
    { email: 'owner@example.com', deviceFingerprint: 'fp-other-device-1' },
    { email: 'suspended@example.com' },
  ]) {
    const res = await passwordReset.requestReset({ ...input, ip: '1.2.3.4' });
    assert.equal(res.outcome, 'no_matching_account', JSON.stringify(input));
  }
  assert.equal(store.requests.length, 0);
  assert.equal(receivedMail.length, 0);
  // Audit keeps only a hash of the unknown address.
  assert.ok(auditRows.every((a) => !JSON.stringify(a).includes('nobody@example.com')));
});

test('full flow: request emails code, verify mints signed token, code burns', async () => {
  seed();
  configureSmtp();
  const res = await passwordReset.requestReset({
    email: 'owner@example.com',
    licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE',
    deviceFingerprint: 'fp-owner-device-1',
    ip: '1.2.3.4',
  });
  assert.equal(res.outcome, 'sent');
  assert.equal(store.requests[0].status, 'sent');
  assert.match(store.requests[0].code_hash, /^[0-9a-f]{64}$/);
  const code = codeFromMail(receivedMail[0]);
  assert.match(code, /^\d{6}$/);
  assert.ok(!JSON.stringify(store.requests).includes(code), 'code must not be stored');

  const wrong = code === '000000' ? '111111' : '000000';
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code: wrong })).outcome, 'invalid');
  assert.equal(store.requests[0].attempts, 1);

  const ok = await passwordReset.verifyReset({ email: 'owner@example.com', code, ip: '1.2.3.4' });
  assert.equal(ok.outcome, 'verified');
  assert.equal(store.requests[0].status, 'verified');
  assert.equal(store.requests[0].code_hash, null);

  // Token: signed envelope the desktop can verify offline, short-lived.
  const payload = sign.verifyEnvelope(ok.envelope, publicPem);
  assert.equal(payload.kind, 'password_reset');
  assert.equal(payload.account_id, 1);
  assert.equal(payload.licence_id, 101);
  assert.ok(payload.jti);
  const ttl = new Date(payload.expires_at) - new Date(payload.issued_at);
  assert.equal(ttl, passwordReset.TOKEN_TTL_SECONDS * 1000);
  assert.deepEqual(JSON.parse(Buffer.from(ok.resetToken, 'base64url').toString('utf8')), ok.envelope);
  assert.ok(!JSON.stringify(payload).includes(code));

  // Replay of the same code fails.
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code })).outcome, 'invalid');
  assert.ok(auditRows.some((a) => a.action === 'password_reset.verified'));
});

test('attempts exhaust the code; new request supersedes the old code', async () => {
  seed();
  configureSmtp();
  await passwordReset.requestReset({ email: 'owner@example.com' });
  const firstCode = codeFromMail(receivedMail[0]);
  const wrong = firstCode === '000000' ? '111111' : '000000';
  for (let i = 0; i < passwordReset.MAX_ATTEMPTS; i += 1) {
    assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code: wrong })).outcome, 'invalid');
  }
  assert.equal(store.requests[0].status, 'exhausted');
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code: firstCode })).outcome, 'invalid');

  await passwordReset.requestReset({ email: 'owner@example.com' });
  await passwordReset.requestReset({ email: 'owner@example.com' });
  assert.equal(store.requests[1].status, 'superseded');
  assert.equal(store.requests[2].status, 'sent');
  const staleCode = codeFromMail(receivedMail[1]);
  const freshCode = codeFromMail(receivedMail[2]);
  if (staleCode !== freshCode) {
    assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code: staleCode })).outcome, 'invalid');
  }
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code: freshCode })).outcome, 'verified');
});

test('expired code does not verify', async () => {
  seed();
  configureSmtp();
  await passwordReset.requestReset({ email: 'owner@example.com' });
  const code = codeFromMail(receivedMail[0]);
  store.requests[0].expires_at = new Date(Date.now() - 1000);
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code })).outcome, 'invalid');
});

test('send failure parks send_failed with hash cleared', async () => {
  seed();
  configureSmtp();
  const failing = {
    isConfigured: () => true,
    sendMail: async () => { const e = new Error('nope'); e.code = 'EMAIL_SEND_FAILED'; throw e; },
  };
  const res = await passwordReset.requestReset({ email: 'owner@example.com' }, { mailer: failing });
  assert.equal(res.outcome, 'send_failed');
  assert.equal(store.requests[0].status, 'send_failed');
  assert.equal(store.requests[0].code_hash, null);
});

// --- operator actions ----------------------------------------------------------
test('operator list/resend/handled: no code material, resend after SMTP fixed', async () => {
  seed();
  unconfigureSmtp();
  await passwordReset.requestReset({ email: 'owner@example.com', ip: '1.2.3.4' });
  assert.equal(await passwordReset.pendingCount(), 1);

  const list = await passwordReset.listRequests();
  assert.equal(list.length, 1);
  assert.equal(list[0].email, 'owner@example.com');
  assert.equal(list[0].shop_name, 'محل النور');
  assert.ok(!('code_hash' in list[0]) || list[0].code_hash === null);

  // Resend while SMTP is still off stays honest.
  assert.equal((await passwordReset.resendRequest(list[0].id, 9)).outcome, 'email_not_configured');
  assert.equal(store.requests[0].status, 'pending');

  configureSmtp();
  assert.equal((await passwordReset.resendRequest(list[0].id, 9)).outcome, 'sent');
  assert.equal(store.requests[0].status, 'sent');
  const code = codeFromMail(receivedMail[receivedMail.length - 1]);
  assert.equal((await passwordReset.verifyReset({ email: 'owner@example.com', code })).outcome, 'verified');
  // Closed rows cannot be resent or handled again.
  assert.equal((await passwordReset.resendRequest(list[0].id, 9)).outcome, 'closed');
  assert.equal((await passwordReset.markHandled(list[0].id, 9)).outcome, 'closed');

  await passwordReset.requestReset({ email: 'other@example.com' });
  const second = store.requests[store.requests.length - 1];
  assert.equal((await passwordReset.markHandled(second.id, 9)).outcome, 'handled');
  assert.equal(second.status, 'handled');
  assert.equal(second.code_hash, null);
  assert.ok(auditRows.some((a) => a.action === 'password_reset.handled' && a.actor_id === 9));
});

// --- HTTP contract ---------------------------------------------------------------
test('HTTP: identical 503 when SMTP off, for known and unknown email', async () => {
  seed();
  unconfigureSmtp();
  await withApi(async (base) => {
    const known = await post(base, '/api/password-reset/request', { email: 'owner@example.com' });
    const unknown = await post(base, '/api/password-reset/request', { email: 'nobody@example.com' });
    assert.equal(known.status, 503);
    assert.equal(unknown.status, 503);
    assert.equal(known.body.code, 'EMAIL_NOT_CONFIGURED');
    assert.deepEqual(
      { ...known.body, server_time: null },
      { ...unknown.body, server_time: null }
    );
  });
  // Known request parked for the operator; unknown created nothing.
  assert.equal(store.requests.length, 1);
  assert.equal(store.requests[0].status, 'pending');
});

test('HTTP: identical 202 when SMTP configured but send fails (no enumeration)', async () => {
  seed();
  configureSmtp();
  config.smtp.port = 1; // loopback, nothing listening: send fails for the known email only
  await withApi(async (base) => {
    const known = await post(base, '/api/password-reset/request', { email: 'owner@example.com' });
    const unknown = await post(base, '/api/password-reset/request', { email: 'nobody@example.com' });
    assert.equal(known.status, 202);
    assert.equal(unknown.status, 202);
    assert.deepEqual({ ...known.body, server_time: null }, { ...unknown.body, server_time: null });
  });
  await waitFor(() => store.requests.length === 1 && store.requests[0].status === 'send_failed',
    'deferred send parks send_failed');
  assert.equal(store.requests.length, 1);
  assert.equal(store.requests[0].code_hash, null);
});

test('HTTP: identical 202 when SMTP on; verify 401 identical, then 200 token', async () => {
  seed();
  configureSmtp();
  await withApi(async (base) => {
    const known = await post(base, '/api/password-reset/request', { email: 'owner@example.com' });
    const unknown = await post(base, '/api/password-reset/request', { email: 'nobody@example.com' });
    const mismatch = await post(base, '/api/password-reset/request', {
      email: 'owner@example.com',
      licence_key: 'TMO-FFFF-GGGG-HHHH-JJJJ-KKKK',
    });
    for (const r of [known, unknown, mismatch]) assert.equal(r.status, 202);
    assert.deepEqual({ ...known.body, server_time: null }, { ...unknown.body, server_time: null });
    assert.deepEqual({ ...known.body, server_time: null }, { ...mismatch.body, server_time: null });
    await waitFor(() => receivedMail.length === 1, 'deferred mail arrives');
    assert.equal(receivedMail.length, 1, 'only the registered email gets mail');

    const code = codeFromMail(receivedMail[0]);
    const wrongCode = code === '000000' ? '111111' : '000000';
    const badKnown = await post(base, '/api/password-reset/verify', { email: 'owner@example.com', code: wrongCode });
    const badUnknown = await post(base, '/api/password-reset/verify', { email: 'nobody@example.com', code: wrongCode });
    assert.equal(badKnown.status, 401);
    assert.equal(badUnknown.status, 401);
    assert.deepEqual({ ...badKnown.body, server_time: null }, { ...badUnknown.body, server_time: null });

    const ok = await post(base, '/api/password-reset/verify', { email: 'owner@example.com', code });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.kind, 'password_reset_verified');
    assert.ok(ok.body.reset_token);
    assert.equal(ok.body.expires_in, passwordReset.TOKEN_TTL_SECONDS);
    assert.equal(sign.verifyEnvelope(ok.body.envelope, publicPem).account_id, 1);
  });
});

test('HTTP: malformed email 400, rate limit 429 per email', async () => {
  seed();
  configureSmtp();
  await withApi(async (base) => {
    const bad = await post(base, '/api/password-reset/request', { email: 'nope' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'INVALID_EMAIL');
    let last = null;
    for (let i = 0; i < 7; i += 1) {
      last = await post(base, '/api/password-reset/request', { email: 'nobody@example.com' });
    }
    assert.equal(last.status, 429);
    assert.equal(last.body.code, 'RATE_LIMITED');
    assert.ok(last.body.retry_after > 0);
  });
});

// --- operator view ----------------------------------------------------------------
test('operator view renders pending state and SMTP warning, never a code', async () => {
  seed();
  const ejs = require('ejs');
  const domain = require('../src/domain');
  const nav = require('../src/nav');
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'src', 'views', 'op', 'password-resets.ejs'),
    {
      page: 'op',
      operator: { username: 'owner', role: 'owner' },
      csrf: 'csrf-token',
      currentPath: '/op/password-resets',
      navOp: nav.op,
      assetUrl: (f) => '/assets/' + f,
      config: { publicUrl: 'https://inseka.net' },
      helpers: {
        money: domain.money,
        dateOnly: domain.dateOnly,
        dateTime: domain.dateTime,
        stateLabelAr: domain.stateLabelAr,
        waLink: domain.waLink,
      },
      requests: [{
        id: 5, account_id: 1, email: 'owner@example.com', licence_id: null,
        status: 'pending', attempts: 0, created_at: new Date(), sent_at: null,
        expires_at: null, shop_name: 'محل النور', whatsapp: '01012345678',
      }],
      pendingCount: 1,
      emailConfigured: false,
      mailStatus: { mode: 'off', configured: false, issues: [], from_domain: null, tls: 'starttls' },
      flash: null,
    }
  );
  assert.match(html, /طلبات استرجاع كلمة السر/);
  assert.match(html, /البريد مش مفعّل/);
  assert.match(html, /owner@example\.com/);
  assert.match(html, /منتظر البريد/);
  assert.match(html, /\/op\/password-resets\/5\/resend/);
  assert.ok(nav.op.some((i) => i.href === '/op/password-resets'));
});

// --- schema / migrate wiring -------------------------------------------------------
test('schema and migrate carry owner_email + requests table', () => {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'src', 'schema.sql'), 'utf8');
  assert.match(schema, /owner_email\s+VARCHAR\(254\) NULL/);
  assert.match(schema, /UNIQUE KEY uq_accounts_owner_email \(owner_email\)/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS password_reset_requests/);
  assert.match(schema, /code_hash\s+CHAR\(64\)\s+NULL/);
  const migrate = fs.readFileSync(path.join(__dirname, '..', 'src', 'migrate.js'), 'utf8');
  assert.match(migrate, /\['accounts', 'owner_email'/);
  assert.match(migrate, /uq_accounts_owner_email/);
  assert.match(migrate, /'password_reset_requests',/);
});
