'use strict';
// Seeding for the scripted sessions. Everything the sessions do not create
// through HTTP is created here, through the same domain functions the app uses.
const db = require('../../src/db');
const auth = require('../../src/auth');
const domain = require('../../src/domain');

let seq = Math.floor(Date.now() / 1000) % 100000;

function uniquePhone() {
  seq += 1;
  return '01' + String(seq).padStart(9, '0').slice(-9);
}

async function ensureOperator(username = 'owner', password = 'TemoSession!2026') {
  const existing = await db.one('SELECT id, username FROM operators WHERE username = ?', [username]);
  const hash = await auth.hashPassword(password);
  if (existing) {
    await db.q('UPDATE operators SET pass_hash = ? WHERE id = ?', [hash, existing.id]);
    return { id: existing.id, username, password };
  }
  const res = await db.q(
    'INSERT INTO operators (username, pass_hash, role, created_at) VALUES (?,?,?,?)',
    [username, hash, 'owner', new Date()]
  );
  return { id: res.insertId, username, password };
}

async function seedAccount({
  shopName,
  ownerName = 'صاحب المحل',
  whatsapp = uniquePhone(),
  governorate = 'القاهرة',
  plan = 'annual',
  branches = [{ name: 'الفرع الرئيسي', plan, expiresInDays: 200 }],
  status = 'active',
} = {}) {
  const accountId = await db.tx(async (conn) => {
    const [acc] = await conn.query(
      'INSERT INTO accounts (shop_name, owner_name, whatsapp, governorate, plan, status, created_at) VALUES (?,?,?,?,?,?,?)',
      [shopName, ownerName, whatsapp, governorate, plan, status, new Date()]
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

module.exports = { ensureOperator, seedAccount, uniquePhone };
