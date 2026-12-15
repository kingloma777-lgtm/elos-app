'use strict';
// Configuration is read once at boot. Prices live in config/prices.json only —
// no template, route or test hardcodes an amount.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// Minimal .env reader (no dependency). Real environment variables always win,
// because that is how cPanel's "Setup Node.js App" panel injects them.
function loadEnvFile() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile();

const prices = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prices.json'), 'utf8'));

const env = process.env;

const config = {
  root: ROOT,
  env: env.NODE_ENV || 'development',
  port: Number(env.PORT || 3000),
  publicUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  secret: env.APP_SECRET || 'dev-only-secret-change-me-0000000000000000',
  cronSecret: env.CRON_SECRET || 'dev-only-cron-secret',
  db: {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'temo',
    connectionLimit: Number(env.DB_POOL || 5),
  },
  licencePrivateKeyPath: path.resolve(
    ROOT,
    env.LICENCE_PRIVATE_KEY_PATH || 'secrets/licence-private.pem'
  ),
  licencePublicKeyPath: path.join(ROOT, 'config', 'licence-public.pem'),
  // The human answering WhatsApp. Used for the merchant support button and the
  // "no sales data" promise on the landing page.
  supportWhatsapp: env.SUPPORT_WHATSAPP || '',
  // Where the money actually goes. These are destinations, not prices, so they
  // live in the environment rather than in config/prices.json.
  paymentTargets: {
    instapay: env.INSTAPAY_HANDLE || '',
    vodafone_cash: env.VODAFONE_CASH_NUMBER || '',
    bank: env.BANK_DETAILS || '',
  },
  prices,
  refundWindowDays: prices.refund_window_days,
  graceDays: prices.grace_days,
};

// Version is read from package.json so /health and the audit trail agree.
config.version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

module.exports = config;
