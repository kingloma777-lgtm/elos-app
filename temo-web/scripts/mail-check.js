#!/usr/bin/env node
'use strict';
// Mail status + optional no-send SMTP connection check.
//   node scripts/mail-check.js            status only (no network)
//   node scripts/mail-check.js --verify   connect/EHLO/STARTTLS/AUTH/QUIT
// Never sends a message and never prints a secret, username or banner.
// Exit 0 only when mail is configured (and, with --verify, reachable).
require('../src/config');
const mailer = require('../src/mailer');

async function main() {
  const status = mailer.status();
  console.log(JSON.stringify({ mail: status }, null, 2));
  if (!status.configured) {
    console.log('mail is NOT configured; reset/verification codes cannot be sent.');
    process.exit(1);
  }
  if (process.argv.includes('--verify')) {
    const result = await mailer.verifyConnection();
    console.log(JSON.stringify({ verify_connection: result }, null, 2));
  }
}

main().catch((err) => {
  console.error('mail check failed:', (err && err.code) || 'EMAIL_SEND_FAILED');
  process.exit(1);
});
