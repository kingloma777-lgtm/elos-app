#!/usr/bin/env node
'use strict';
// Generates the Ed25519 keypair used to sign licence payloads.
//   private key -> secrets/licence-private.pem  (never committed, stays on the host)
//   public key  -> config/licence-public.pem    (committed, embedded in the app)
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const privPath = path.join(root, 'secrets', 'licence-private.pem');
const pubPath = path.join(root, 'config', 'licence-public.pem');
const force = process.argv.includes('--force');

if (fs.existsSync(privPath) && !force) {
  console.error(`refusing to overwrite ${privPath} (pass --force to rotate)`);
  process.exit(1);
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');

fs.mkdirSync(path.dirname(privPath), { recursive: true });
fs.writeFileSync(privPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
fs.writeFileSync(pubPath, publicKey.export({ type: 'spki', format: 'pem' }));

const kid = crypto
  .createHash('sha256')
  .update(publicKey.export({ type: 'spki', format: 'der' }))
  .digest('hex')
  .slice(0, 16);

console.log('private key:', privPath);
console.log('public key :', pubPath);
console.log('kid        :', kid);
console.log('\nEmbed config/licence-public.pem in the desktop app. Rotating the key');
console.log('invalidates every cached payload, so ship the new public key first.');
