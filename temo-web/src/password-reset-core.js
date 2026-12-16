'use strict';
// Shared primitives for reset codes and owner-email verification codes.
const crypto = require('node:crypto');

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)) return null;
  return email;
}

// For audit rows: enough to correlate, never a stored copy of an address
// that does not need to be in the audit trail in plain text.
function emailHash(email) {
  return crypto.createHash('sha256').update('temo-pwreset-email:' + email).digest('hex');
}

function generateCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

module.exports = { normalizeEmail, emailHash, generateCode };
