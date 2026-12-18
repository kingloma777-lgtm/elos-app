'use strict';
// Configuration is read once at boot. Prices live in config/prices.json only —
// no template, route or test hardcodes an amount.
const crypto = require('node:crypto');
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
const isProd = env.NODE_ENV === 'production';

// Fail closed: development fallbacks must never silently become production
// credentials. Names only in the error — never values.
if (isProd) {
  const missing = [];
  if (!env.APP_SECRET || env.APP_SECRET.length < 32 || env.APP_SECRET.startsWith('dev-only')) missing.push('APP_SECRET (>=32 chars)');
  if (!env.CRON_SECRET || env.CRON_SECRET.length < 32 || env.CRON_SECRET.startsWith('dev-only')) missing.push('CRON_SECRET (>=32 chars)');
  if (!env.DB_PASSWORD) missing.push('DB_PASSWORD');
  if (!env.DB_USER || env.DB_USER === 'root') missing.push('DB_USER (non-root)');
  if (!env.DB_NAME) missing.push('DB_NAME');
  if (!env.PUBLIC_URL || !env.PUBLIC_URL.startsWith('https://')) missing.push('PUBLIC_URL (https)');
  if (missing.length) throw new Error('refusing to boot in production, missing/weak: ' + missing.join(', '));
}
// TRUST_PROXY: 'loopback' (default), a hop count, a subnet/IP list, or
// 'false'. A literal 'true' would trust X-Forwarded-For from anyone and
// defeat every IP rate limit, so it is refused and falls back to loopback.
function parseTrustProxy(value) {
  const v = String(value || '').trim();
  if (!v || v === 'true') return 'loopback';
  if (v === 'false') return false;
  // Hop count capped: 999999 would trust the whole X-Forwarded-For
  // chain and defeat IP rate limits exactly like literal 'true'.
  if (/^\d+$/.test(v)) return Math.min(Number(v), 3);
  return v;
}
function intIn(value, fallback, min, max) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}
// Normalise the support number once, to bare international digits, so every
// wa.me link built from it is valid regardless of +/spaces in the env value.
const PLACEHOLDER_WA = new Set(['201000000000', '201111111111', '201234567890']);
function waDigits(value) {
  let d = String(value || '').replace(/\D/g, '');
  if (d.startsWith('0020')) d = d.slice(2);
  if (d.startsWith('0')) d = '20' + d.slice(1);
  // A placeholder support number is "not configured" everywhere, not only on
  // the landing page: merchant/operator support buttons must not open a chat
  // with a made-up number either.
  return /^20\d{10}$/.test(d) && !PLACEHOLDER_WA.has(d) ? d : '';
}

// Fail closed outside an explicit development/test environment. A known
// fallback secret makes CSRF tokens, the 2FA pending cookie and lead tokens
// forgeable by anyone who has read this repository, and a known cron secret
// lets anyone trigger jobs. Production must supply real secrets via the
// environment / .env; booting without them is worse than not booting.
const DEV_ENVIRONMENTS = new Set(['development', 'test']);
const COMPROMISED_SECRET_HASHES = new Set([
  '3b96678a436a8583dd376a102dcc240e080d69cbea7124ec57d3c55cdffba7b5',
  '2a759df0752da4b47d9e9064ffcab45621dbb7b48c85f6df9ef20ebfb594c15b',
]);
function requiredSecret(name, minLength) {
  const value = env[name] || '';
  const compromised =
    value && COMPROMISED_SECRET_HASHES.has(crypto.createHash('sha256').update(value).digest('hex'));
  if (value.length >= minLength && !compromised) return value;
  if (DEV_ENVIRONMENTS.has(env.NODE_ENV || '')) {
    // Ephemeral per-process secret: no known fallback exists in the repo.
    return compromised ? crypto.randomBytes(32).toString('hex') : value || crypto.randomBytes(32).toString('hex');
  }
  throw new Error(
    name + ' must be set to a unique value of at least ' + minLength +
    ' characters outside development/test (NODE_ENV=' + (env.NODE_ENV || 'unset') + ')'
  );
}

const config = {
  root: ROOT,
  env: env.NODE_ENV || 'development',
  // Diagnostics (version/node/uptime) only in an explicitly named dev/test
  // environment: NODE_ENV unset must not read as 'development' on a host
  // that forgot to set it.
  exposeDiagnostics: DEV_ENVIRONMENTS.has(env.NODE_ENV || ''),
  // Passenger/Apache proxy on the same host by default; never trust every hop.
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  port: intIn(env.PORT, 3000, 1, 65535),
  publicUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  secret: requiredSecret('APP_SECRET', 32),
  cronSecret: requiredSecret('CRON_SECRET', 32),
  db: {
    host: env.DB_HOST || '127.0.0.1',
    port: intIn(env.DB_PORT, 3306, 1, 65535),
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'temo',
    // Default 5 suits shared hosting; a dedicated hub host may raise it
    // (DB_POOL=20..50) — the cap only guards against a typo exhausting
    // MariaDB's max_connections.
    connectionLimit: intIn(env.DB_POOL, 5, 1, 50),
  },
  licencePrivateKeyPath: path.resolve(
    ROOT,
    env.LICENCE_PRIVATE_KEY_PATH || 'secrets/licence-private.pem'
  ),
  licencePublicKeyPath: path.resolve(
    ROOT,
    env.LICENCE_PUBLIC_KEY_PATH || 'config/licence-public.pem'
  ),
  // The human answering WhatsApp. Used for the merchant support button and the
  // "no sales data" promise on the landing page.
  supportWhatsapp: waDigits(env.SUPPORT_WHATSAPP),
  // Where the money actually goes. These are destinations, not prices, so they
  // live in the environment rather than in config/prices.json.
  paymentTargets: {
    instapay: env.INSTAPAY_HANDLE || '',
    vodafone_cash: env.VODAFONE_CASH_NUMBER || '',
    bank: env.BANK_DETAILS || '',
  },
  prices,
  // Outgoing mail (src/mailer.js) — only the password-reset code uses it.
  // Unset is a supported state, not a boot failure: the reset endpoint then
  // answers 503 EMAIL_NOT_CONFIGURED honestly and the request waits in the
  // operator panel instead of pretending a code was sent. `configured` is
  // derived in src/mailer.js so the rule lives next to the protocol code.
  smtp: {
    // MAIL_MODE: off (honest 503, nothing sent) | sink (captured in-process,
    // never leaves the server; development/test ONLY — refused in staging,
    // production and whenever NODE_ENV is unset or unrecognised, so a
    // production host that forgot NODE_ENV can never fake a "sent") |
    // live (real SMTP; staging proves itself with live + the allowlist
    // below, never with the sink). Unset keeps the legacy meaning: live
    // when a host is configured, off otherwise. An unrecognised value is a
    // misconfiguration and the mailer reports not-configured rather than
    // guessing.
    mode: String(env.MAIL_MODE || '').trim().toLowerCase()
      || (env.SMTP_HOST ? 'live' : 'off'),
    // Live sends may only go to these recipients (exact addresses, or
    // @domain entries) unless NODE_ENV is exactly 'production'. Empty
    // outside production = no live recipient is allowed, so a staging box
    // can never mail a real owner by accident.
    recipientAllowlist: String(env.MAIL_RECIPIENT_ALLOWLIST || '')
      .split(',').map((v) => v.trim().toLowerCase()).filter(Boolean),
    production: isProd,
    // Raw NODE_ENV for the mailer's fail-closed rules: only an explicit
    // development/test may use the sink, only explicit staging is treated
    // as non-production for TLS/auth strictness, and anything else
    // (unset, typo, 'prod') gets production-grade mail rules.
    environment: String(env.NODE_ENV || '').trim().toLowerCase(),
    host: env.SMTP_HOST || '',
    // Raw port text is kept so the mailer can reject a non-numeric /
    // out-of-range port as misconfiguration instead of silently using 587.
    port: env.SMTP_PORT === undefined || env.SMTP_PORT === ''
      ? 587 : Number(env.SMTP_PORT),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    // "Temo <no-reply@example.com>" or a bare address; defaults to the user.
    from: env.SMTP_FROM || env.SMTP_USER || '',
    fromName: env.SMTP_FROM_NAME || 'Temo',
    replyTo: env.SMTP_REPLY_TO || '',
    // Implicit TLS (port 465 style). Default: on for 465, STARTTLS otherwise.
    secure:
      env.SMTP_SECURE === '1' || env.SMTP_SECURE === 'true'
        ? true
        : env.SMTP_SECURE === '0' || env.SMTP_SECURE === 'false'
          ? false
          : intIn(env.SMTP_PORT, 587, 1, 65535) === 465,
    // Certificate identity when the SMTP host is reached by an IP / alias
    // whose name differs from the certificate. Verification itself is
    // mandatory and has no off switch anywhere in this codebase.
    tlsServername: env.SMTP_TLS_SERVERNAME || '',
    // Escape hatch for a loopback/plain relay the owner controls. Without it
    // the mailer refuses to send credentials or a reset code unencrypted to
    // a non-loopback host. Never set this for a public SMTP provider; in
    // production a non-loopback host with this set is rejected outright.
    allowInsecure: env.SMTP_ALLOW_INSECURE === '1' || env.SMTP_ALLOW_INSECURE === 'true',
    timeoutMs: intIn(env.SMTP_TIMEOUT_MS, 10000, 1000, 60000),
  },
  refundWindowDays: prices.refund_window_days,
  graceDays: prices.grace_days,
  // Sync hub + encrypted backups (src/hub.js). The server stores opaque
  // client-encrypted blobs only; these are ceilings, not entitlements, and
  // every default is safe to run with no env set. HUB_DATA_DIR must stay
  // outside any statically served directory (it defaults to <root>/data/hub,
  // which Express never serves).
  hub: {
    dataDir: env.HUB_DATA_DIR
      ? path.resolve(ROOT, env.HUB_DATA_DIR)
      : path.join(ROOT, 'data', 'hub'),
    // Per-account ceiling across backups + sync envelopes combined, so one
    // kind of blob cannot be used to bypass the other's quota.
    quotaBytes: intIn(env.HUB_QUOTA_BYTES, 2 * 1024 * 1024 * 1024, 1024 * 1024, 100 * 1024 * 1024 * 1024),
    // Trials may use the hub (a trial that cannot back up proves nothing)
    // but with a smaller ceiling; see src/hub.js quotaForPlan.
    trialQuotaBytes: intIn(env.HUB_TRIAL_QUOTA_BYTES, 200 * 1024 * 1024, 1024 * 1024, 100 * 1024 * 1024 * 1024),
    maxBlobBytes: intIn(env.HUB_MAX_BLOB_BYTES, 200 * 1024 * 1024, 1024, 1024 * 1024 * 1024),
    retentionPerBranch: intIn(env.HUB_RETENTION_PER_BRANCH, 14, 1, 365),
    maxEnvelopeBytes: intIn(env.HUB_MAX_ENVELOPE_BYTES, 5 * 1024 * 1024, 1024, 64 * 1024 * 1024),
    maxEnvelopesPerPush: intIn(env.HUB_MAX_ENVELOPES_PER_PUSH, 100, 1, 1000),
    // Sync envelope lifecycle (src/hub.js ack/cleanup): an envelope is
    // deleted only after every other branch of the account has acked it
    // AND it is at least this old. The grace window is what lets a branch
    // that joins (or reconnects) shortly after the push still replay
    // history instead of needing a snapshot restore. 0 = delete as soon
    // as every required branch has acked.
    syncRetentionDays: intIn(env.HUB_SYNC_RETENTION_DAYS, 7, 0, 3650),
    // After cleanup, a tiny tombstone (seq + idempotency key + hash, no
    // ciphertext) is kept this long so an origin branch retrying a push
    // whose response was lost still gets an exact duplicate answer
    // instead of a seq conflict that would jam its offline queue.
    syncTombstoneDays: intIn(env.HUB_SYNC_TOMBSTONE_DAYS, 90, 1, 3650),
    // Cleanup deletes at most this many envelopes per pass (ack, push
    // quota relief, or cron tick) so housekeeping stays a small indexed
    // job even with thousands of consumed envelopes waiting.
    syncCleanupBatch: intIn(env.HUB_SYNC_CLEANUP_BATCH, 500, 1, 5000),
    // JSON bodies on hub paths only (sync batches, small JSON backups).
    // Large backups use the raw octet-stream body, capped by maxBlobBytes.
    jsonBodyLimitBytes: intIn(env.HUB_JSON_BODY_LIMIT_BYTES, 16 * 1024 * 1024, 64 * 1024, 256 * 1024 * 1024),
  },
};

// Version is read from package.json so /health and the audit trail agree.
config.version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

module.exports = config;
