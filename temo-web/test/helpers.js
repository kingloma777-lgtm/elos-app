'use strict';
// Test harness. The environment must be set before anything requires config, so
// this file is the first require in every test.
process.env.NODE_ENV = 'test';
process.env.DB_NAME = process.env.TEST_DB_NAME || 'temo_test';
if (!/_test$/.test(process.env.DB_NAME)) throw new Error('TEST_DB_NAME must end in _test');
process.env.DB_HOST = '127.0.0.1'; // never inherit a production host
process.env.DB_USER = process.env.TEST_DB_USER || 'root';
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || '';
process.env.APP_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
process.env.CRON_SECRET = 'test-cron-secret';
process.env.PUBLIC_URL = 'http://127.0.0.1:3000';
process.env.SUPPORT_WHATSAPP = '201012345678';
// صور الرفع في الاختبارات تروح لمجلد مؤقت، مش لمجلد أصول الموقع.
process.env.UPLOADS_DIR = require('node:path').join(__dirname, '.tmp', 'uploads');
// Synthetic licence keypair per test run: a fresh clone has no
// secrets/licence-private.pem (gitignored, correctly), so signing tests
// must not depend on the production keypair. Generated into test/.tmp
// (gitignored) and pointed at via env before config loads.
{
  const crypto = require('node:crypto');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(__dirname, '.tmp', 'licence');
  fs.mkdirSync(dir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const priv = path.join(dir, 'licence-private.pem');
  const pub = path.join(dir, 'licence-public.pem');
  fs.writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(pub, publicKey.export({ type: 'spki', format: 'pem' }));
  process.env.LICENCE_PRIVATE_KEY_PATH = priv;
  process.env.LICENCE_PUBLIC_KEY_PATH = pub;
}

const db = require('../src/db');
const migrate = require('../src/migrate');
const domain = require('../src/domain');
const auth = require('../src/auth');
const app = require('../src/app');

async function freshDb() {
  await migrate.reset();
}

async function withServer(fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// A deterministic, collision-free phone number: tests must not fail because two
// random numbers happened to match.
let phoneSeq = 1000000;
function nextWhatsapp() {
  phoneSeq += 1;
  return '01' + String(phoneSeq).padStart(9, '0').slice(-9);
}

// Creates an account with branches. Each branch gets a licence whose expiry is
// `expiresInDays` from now (negative = already lapsed, null = lifetime).
async function seedAccount({
  shopName = 'محل تجريبي',
  ownerName = 'صاحب المحل',
  whatsapp = nextWhatsapp(),
  plan = 'annual',
  branches = [{ name: 'الفرع الرئيسي', plan, expiresInDays: 200 }],
  status = 'active',
} = {}) {
  const accountId = await db.tx(async (conn) => {
    const [acc] = await conn.query(
      'INSERT INTO accounts (shop_name, owner_name, whatsapp, governorate, plan, status, created_at) VALUES (?,?,?,?,?,?,?)',
      [shopName, ownerName, whatsapp, 'القاهرة', plan, status, new Date()]
    );
    for (const [i, b] of branches.entries()) {
      const [br] = await conn.query(
        'INSERT INTO branches (account_id, name, pairing_code, is_hq, created_at) VALUES (?,?,?,?,?)',
        [acc.insertId, b.name, domain.newPairingCode(), i === 0 ? 1 : 0, new Date()]
      );
      const planKey = b.plan || plan;
      const started = new Date();
      const expires =
        b.expiresInDays === null || planKey === 'lifetime'
          ? null
          : domain.addDays(started, b.expiresInDays);
      const [lic] = await conn.query(
        `INSERT INTO licences (branch_id, plan, started_at, expires_at, update_entitlement_until, status, licence_key)
         VALUES (?,?,?,?,?,?,?)`,
        [
          br.insertId,
          planKey,
          started,
          expires,
          domain.entitlementFor(planKey, started, expires),
          b.status || 'active',
          domain.newLicenceKey(),
        ]
      );
      await conn.query('UPDATE branches SET licence_id = ? WHERE id = ?', [lic.insertId, br.insertId]);
    }
    return acc.insertId;
  });
  return accountId;
}

async function createOperator(username = 'owner', password = 'OperatorPass!1') {
  const hash = await auth.hashPassword(password);
  const res = await db.q(
    'INSERT INTO operators (username, pass_hash, role, created_at) VALUES (?,?,?,?)',
    [username, hash, 'owner', new Date()]
  );
  return { id: res.insertId, username, password };
}

// A cookie-carrying HTTP client, because the panels are cookie sessions and the
// isolation rule has to be tested through the real routes.
function client(base) {
  const jar = new Map();
  return {
    jar,
    async req(path, { method = 'GET', form, raw, contentType } = {}) {
      const headers = {};
      if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      let body;
      if (raw !== undefined) {
        // Raw body: used for multipart uploads, where the test builds the exact
        // bytes a browser would send.
        headers['content-type'] = contentType || 'application/octet-stream';
        body = raw;
      } else if (form) {
        headers['content-type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(form).toString();
      }
      const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
      const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const c of cookies) {
        const [pair] = c.split(';');
        const i = pair.indexOf('=');
        jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
      const text = await res.text();
      return { status: res.status, text, location: res.headers.get('location'), headers: res.headers };
    },
    csrf(html) {
      const m = /name="_csrf" value="([^"]+)"/.exec(html || '');
      return m ? m[1] : null;
    },
  };
}

async function close() {
  await db.pool.end();
}

module.exports = {
  db,
  domain,
  auth,
  app,
  freshDb,
  withServer,
  seedAccount,
  createOperator,
  client,
  close,
};
