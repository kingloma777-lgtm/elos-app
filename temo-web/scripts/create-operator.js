#!/usr/bin/env node
'use strict';
// Creates or updates an operator. Passwords are hashed with scrypt here, so the
// plaintext never reaches the database or the shell history of a SQL prompt.
//
//   node scripts/create-operator.js --user owner --pass 'a long passphrase'
//   OPERATOR_USER=owner OPERATOR_PASS=... node scripts/create-operator.js
const db = require('../src/db');
const auth = require('../src/auth');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

(async () => {
  const username = (arg('user') || process.env.OPERATOR_USER || '').trim();
  const password = arg('pass') || process.env.OPERATOR_PASS || '';
  const role = arg('role') || 'owner';

  if (!username || !password) {
    console.error('usage: create-operator.js --user <name> --pass <password> [--role owner|support]');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('password must be at least 8 characters');
    process.exit(1);
  }

  const hash = await auth.hashPassword(password);
  const existing = await db.one('SELECT id FROM operators WHERE username = ?', [username]);
  if (existing) {
    await db.q('UPDATE operators SET pass_hash = ?, role = ?, disabled = 0 WHERE id = ?', [
      hash,
      role,
      existing.id,
    ]);
    console.log(`updated operator ${username} (#${existing.id})`);
  } else {
    const res = await db.q(
      'INSERT INTO operators (username, pass_hash, role, created_at) VALUES (?,?,?,?)',
      [username, hash, role, new Date()]
    );
    console.log(`created operator ${username} (#${res.insertId})`);
  }
  console.log('hash prefix:', hash.slice(0, 20) + '…');
  await db.pool.end();
})().catch(async (err) => {
  console.error('failed:', err.message);
  try {
    await db.pool.end();
  } catch {}
  process.exit(1);
});
