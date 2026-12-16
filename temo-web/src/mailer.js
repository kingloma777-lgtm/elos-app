'use strict';
// Outgoing mail over raw SMTP (node:net / node:tls) — no new dependency.
//
// Why hand-rolled: the host forbids native addons, the dependency list is
// deliberately three packages, and the mail this app sends is a short reset /
// verification code. A full mail library would be a large supply-chain
// surface for a 30-line protocol exchange. What is implemented is the strict
// subset that exchange needs: EHLO, STARTTLS upgrade, AUTH LOGIN, one
// recipient, one multipart/alternative (plain + HTML) UTF-8 body. Anything
// outside that subset fails closed instead of improvising.
//
// Modes (MAIL_MODE, see config.js):
//  - off:  sendMail throws EMAIL_NOT_CONFIGURED; nothing is sent or faked.
//  - sink: the message is captured in-process and never leaves the server
//          (tests / staging proof). Refused in production, where a sink
//          would fake a "sent" the owner never receives.
//  - live: real SMTP. Outside production a live send may only go to
//          MAIL_RECIPIENT_ALLOWLIST recipients, so staging can never mail a
//          real shop owner by accident.
//
// TLS certificate verification is mandatory: rejectUnauthorized is always
// true and there is deliberately no env switch for it. SMTP_TLS_SERVERNAME
// only names the identity to verify when the host is reached by IP/alias.
// SMTP_ALLOW_INSECURE (plaintext to a relay the owner controls) is rejected
// in production for any non-loopback host.
//
// Secrets: the SMTP password and message bodies are never logged, and error
// messages carry only the SMTP reply code / a config-issue code, never server
// banner text that could echo credentials back into a log.
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const config = require('./config');

function mailError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// "Temo <no-reply@example.com>" -> "no-reply@example.com"; bare address as-is.
// Returns null for anything that is not exactly one mailbox, so a malformed
// SMTP_FROM is "not configured", never a header-injection vector.
function parseAddress(value) {
  const raw = String(value || '').trim();
  const angled = /<([^<>]+)>$/.exec(raw);
  const addr = (angled ? angled[1] : raw).trim().toLowerCase();
  if (!/^[^\s@<>]{1,64}@[^\s@<>]{1,255}\.[^\s@<>]{2,}$/.test(addr) || addr.length > 254) {
    return null;
  }
  return addr;
}

function displayNameOf(value) {
  const raw = String(value || '').trim();
  if (!/<[^<>]+>$/.test(raw)) return '';
  return raw.replace(/<[^<>]*>$/, '').trim().replace(/^"|"$/g, '');
}

function isLoopback(host) {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function validHostname(host) {
  const h = String(host || '').trim();
  if (!h || h.length > 253 || /[\s/:@<>]/.test(h)) return false;
  if (net.isIP(h.replace(/^\[|\]$/g, ''))) return true;
  return h.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

const RESERVED_FROM = /(^|\.)(example\.(com|net|org)|invalid|test|local|localhost)$/i;

// Strict configuration check. Returns issue *codes* only — safe to show an
// operator / print in preflight, because no value (least of all a secret)
// is ever included. `configured` means a send may be attempted at all;
// recipient-level rules are checked again in sendMail.
function validateConfig(smtp = config.smtp) {
  const issues = [];
  if (!smtp || typeof smtp !== 'object') return { configured: false, mode: 'off', issues: ['missing'] };
  const mode = String(smtp.mode || (smtp.host ? 'live' : 'off')).trim().toLowerCase();
  if (!['off', 'sink', 'live'].includes(mode)) issues.push('mail_mode_invalid');
  if (mode === 'off') return { configured: false, mode, issues };
  if (mode === 'sink' && smtp.production) issues.push('sink_in_production');

  const fromAddr = parseAddress(smtp.from);
  if (!fromAddr) issues.push('from_invalid');
  else if (smtp.production && RESERVED_FROM.test(fromAddr.split('@')[1])) issues.push('from_domain_reserved');
  const fromName = String(smtp.fromName || displayNameOf(smtp.from) || 'Temo');
  if (!fromName.trim() || fromName.length > 64 || /[\r\n<>"]/.test(fromName)) issues.push('from_name_invalid');
  if (smtp.replyTo && !parseAddress(smtp.replyTo)) issues.push('reply_to_invalid');
  if (smtp.tlsServername && !validHostname(smtp.tlsServername)) issues.push('tls_servername_invalid');

  if (mode === 'live') {
    if (!validHostname(smtp.host)) issues.push('host_invalid');
    else if (smtp.production && !isLoopback(smtp.host) && !String(smtp.host).includes('.')
      && !net.isIP(String(smtp.host).replace(/^\[|\]$/g, ''))) issues.push('host_not_fqdn');
    const port = Number(smtp.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) issues.push('port_invalid');
    else {
      // Port and TLS style must agree: 465 is implicit TLS, 587 is STARTTLS,
      // and plaintext submission on 25 is never a production configuration.
      if (port === 465 && !smtp.secure) issues.push('port_secure_mismatch');
      if (port === 587 && smtp.secure) issues.push('port_secure_mismatch');
      if (port === 25 && smtp.production && !isLoopback(smtp.host)) issues.push('port_25_production');
    }
    if (Boolean(smtp.user) !== Boolean(smtp.pass)) issues.push('credentials_half_set');
    if (smtp.production && !isLoopback(smtp.host)) {
      if (!smtp.user) issues.push('auth_required');
      if (smtp.allowInsecure) issues.push('allow_insecure_production');
    }
    if (!smtp.production && !(Array.isArray(smtp.recipientAllowlist) && smtp.recipientAllowlist.length)) {
      issues.push('recipient_allowlist_empty');
    }
  }
  return { configured: issues.length === 0, mode, issues };
}

function isConfigured(smtp = config.smtp) {
  return validateConfig(smtp).configured;
}

// Operator/preflight status: shape and issue codes, never a secret, never
// the username. The From *domain* is shown because SPF/DKIM alignment is
// checked against it; the full mailbox is not needed for that.
function status(smtp = config.smtp) {
  const v = validateConfig(smtp);
  const fromAddr = parseAddress(smtp && smtp.from);
  return {
    mode: v.mode,
    configured: v.configured,
    issues: v.issues,
    from_domain: fromAddr ? fromAddr.split('@')[1] : null,
    from_name: String((smtp && smtp.fromName) || 'Temo'),
    reply_to_set: Boolean(smtp && smtp.replyTo),
    auth_configured: Boolean(smtp && smtp.user && smtp.pass),
    tls: smtp && smtp.secure ? 'implicit' : 'starttls',
    allowlist_entries: Array.isArray(smtp && smtp.recipientAllowlist)
      ? smtp.recipientAllowlist.length : 0,
  };
}

function recipientAllowed(toAddr, smtp) {
  if (smtp.production) return true;
  const list = Array.isArray(smtp.recipientAllowlist) ? smtp.recipientAllowlist : [];
  const domain = toAddr.split('@')[1];
  return list.some((entry) => {
    const e = String(entry).trim().toLowerCase();
    return e === toAddr || e === '@' + domain || e === '*@' + domain;
  });
}

// RFC 2047 encoded-word for a non-ASCII header value (Arabic), plain
// otherwise. CR/LF are stripped first: a value is never a second header.
function encodeHeader(value) {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return '=?UTF-8?B?' + Buffer.from(clean, 'utf8').toString('base64') + '?=';
}
const encodeSubject = encodeHeader;

function base64Block(value) {
  return Buffer.from(String(value || '').replace(/\r?\n/g, '\r\n'), 'utf8')
    .toString('base64')
    .replace(/.{76}/g, '$&\r\n');
}

function buildMessage({ from, fromName, replyTo, to, subject, text, html }) {
  const fromAddr = parseAddress(from);
  const toAddr = parseAddress(to);
  if (!fromAddr || !toAddr) throw mailError('EMAIL_NOT_CONFIGURED', 'mail address is not usable');
  const name = String(fromName || displayNameOf(from) || 'Temo').trim();
  if (!name || /[\r\n<>"]/.test(name)) throw mailError('EMAIL_NOT_CONFIGURED', 'from name is not usable');
  const replyAddr = replyTo ? parseAddress(replyTo) : null;
  if (replyTo && !replyAddr) throw mailError('EMAIL_NOT_CONFIGURED', 'reply-to is not usable');
  const domain = fromAddr.split('@')[1];
  const headers = [
    'From: ' + encodeHeader(name) + ' <' + fromAddr + '>',
    'To: ' + toAddr,
    ...(replyAddr ? ['Reply-To: ' + replyAddr] : []),
    'Subject: ' + encodeHeader(subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomBytes(16).toString('hex') + '@' + domain + '>',
    'MIME-Version: 1.0',
    // A code mail is transactional and must never be auto-answered or
    // treated as a list post by the receiving side.
    'Auto-Submitted: auto-generated',
  ];
  let body;
  if (html) {
    const boundary = 'temo-' + crypto.randomBytes(12).toString('hex');
    headers.push('Content-Type: multipart/alternative; boundary="' + boundary + '"');
    body = [
      '--' + boundary,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Block(text),
      '--' + boundary,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Block(html),
      '--' + boundary + '--',
      '',
    ].join('\r\n');
  } else {
    headers.push('Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64');
    body = base64Block(text) + '\r\n';
  }
  return { fromAddr, toAddr, raw: headers.join('\r\n') + '\r\n\r\n' + body };
}

// --- sink -------------------------------------------------------------------
// In-process capture for MAIL_MODE=sink. Bounded so a long staging run
// cannot grow memory without limit; newest messages are kept.
const sink = [];
function sinkMessages() { return sink.slice(); }
function clearSink() { sink.length = 0; }

// One SMTP session. Replies are read line-wise; a reply ends at "NNN "
// (space), continuation lines are "NNN-". Extensions from EHLO are collected
// so STARTTLS / AUTH are only attempted when the server offered them.
function session(socket, deadlineAt) {
  let buffer = '';
  let waiter = null;
  let failure = null;
  const lines = [];

  function pump() {
    if (!waiter) return;
    for (let i = 0; i < lines.length; i += 1) {
      const m = /^(\d{3})([ -]|$)/.exec(lines[i]);
      if (!m) continue;
      if (m[2] === '-') continue;
      const reply = lines.splice(0, i + 1);
      const w = waiter;
      waiter = null;
      w.resolve({ code: Number(m[1]), lines: reply });
      return;
    }
  }
  function onData(chunk) {
    buffer += chunk.toString('utf8');
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      lines.push(buffer.slice(0, idx).replace(/\r$/, ''));
      buffer = buffer.slice(idx + 1);
    }
    pump();
  }
  function onError(err) {
    failure = err;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w.reject(err);
    }
  }
  socket.on('data', onData);
  socket.on('error', onError);
  // Inactivity timeout, capped by the overall deadline: a server that
  // trickles one byte at a time cannot hold the session past the deadline.
  socket.setTimeout(Math.max(1, deadlineAt - Date.now()), () => {
    onError(mailError('EMAIL_SEND_FAILED', 'smtp timeout'));
    socket.destroy();
  });

  return {
    detach() {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.setTimeout(0);
    },
    read() {
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => {
        waiter = { resolve, reject };
        pump();
      });
    },
    async command(line, expect) {
      socket.write(line + '\r\n');
      const reply = await this.read();
      if (!expect.includes(reply.code)) {
        throw mailError('EMAIL_SEND_FAILED', 'smtp reply ' + reply.code);
      }
      return reply;
    },
  };
}

function extensionsOf(reply) {
  const ext = new Set();
  for (const line of reply.lines) {
    const m = /^\d{3}[ -]([A-Za-z0-9-]+)/.exec(line);
    if (m) ext.add(m[1].toUpperCase());
  }
  return ext;
}

// Connect + greeting + EHLO + STARTTLS (when offered / required) + AUTH,
// under one overall deadline covering DNS/connect/TLS/every reply — the old
// per-read timeout let a connect that never completed hang the request.
// Returns the live session; the caller either sends DATA or QUITs.
async function connectSmtp(smtp) {
  const timeoutMs = smtp.timeoutMs || 10000;
  const deadlineAt = Date.now() + timeoutMs;
  const ehloName = (() => {
    try {
      return new URL(config.publicUrl).hostname || 'temo.local';
    } catch {
      return 'temo.local';
    }
  })();
  const servername = smtp.tlsServername || String(smtp.host).replace(/^\[|\]$/g, '');
  const tlsOptions = {
    servername,
    rejectUnauthorized: true, // mandatory; no env switch exists for this
    minVersion: 'TLSv1.2',
  };

  let socket = smtp.secure
    ? tls.connect({ host: smtp.host, port: Number(smtp.port), ...tlsOptions })
    : net.connect({ host: smtp.host, port: Number(smtp.port) });
  let encrypted = Boolean(smtp.secure);
  let io = session(socket, deadlineAt);
  let deadlineTimer = null;
  const deadline = new Promise((_, reject) => {
    deadlineTimer = setTimeout(() => {
      reject(mailError('EMAIL_SEND_FAILED', 'smtp deadline exceeded'));
      try { socket.destroy(); } catch { /* already gone */ }
    }, timeoutMs);
  });
  const within = (promise) => Promise.race([promise, deadline]);

  try {
    await within(new Promise((resolve, reject) => {
      const event = smtp.secure ? 'secureConnect' : 'connect';
      socket.once(event, resolve);
      socket.once('error', reject);
    }));
    const greeting = await within(io.read());
    if (greeting.code !== 220) {
      throw mailError('EMAIL_SEND_FAILED', 'smtp greeting ' + greeting.code);
    }
    let ext = extensionsOf(await within(io.command('EHLO ' + ehloName, [250])));

    if (!encrypted && ext.has('STARTTLS')) {
      await within(io.command('STARTTLS', [220]));
      io.detach();
      socket = tls.connect({ socket, ...tlsOptions });
      encrypted = true;
      io = session(socket, deadlineAt);
      await within(new Promise((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      }));
      ext = extensionsOf(await within(io.command('EHLO ' + ehloName, [250])));
    }

    // Fail closed rather than put credentials or a reset code on a plaintext
    // wire to a public host. A loopback relay, or an owner who explicitly
    // set SMTP_ALLOW_INSECURE for a relay they control (never production
    // non-loopback — validateConfig rejects that), is the only way past.
    if (!encrypted && !isLoopback(smtp.host) && !smtp.allowInsecure) {
      throw mailError('EMAIL_SEND_FAILED', 'smtp server offers no TLS');
    }

    let authenticated = false;
    if (smtp.user) {
      if (!ext.has('AUTH')) {
        throw mailError('EMAIL_SEND_FAILED', 'smtp server offers no AUTH');
      }
      await within(io.command('AUTH LOGIN', [334]));
      await within(io.command(Buffer.from(smtp.user, 'utf8').toString('base64'), [334]));
      await within(io.command(Buffer.from(smtp.pass, 'utf8').toString('base64'), [235]));
      authenticated = true;
    }
    return {
      socket: () => socket,
      io: () => io,
      within,
      encrypted,
      authenticated,
      clearDeadline: () => clearTimeout(deadlineTimer),
    };
  } catch (err) {
    clearTimeout(deadlineTimer);
    try { socket.destroy(); } catch { /* already gone */ }
    if (err && (err.code === 'EMAIL_NOT_CONFIGURED' || err.code === 'EMAIL_SEND_FAILED')) throw err;
    throw mailError('EMAIL_SEND_FAILED', 'smtp connection failed (' + ((err && err.code) || 'unknown') + ')');
  }
}

// No-send connection check for the operator panel / preflight: connect,
// EHLO, STARTTLS, AUTH, QUIT. Nothing is mailed, so it is safe to run
// against production credentials. Result carries stage booleans only.
async function verifyConnection(smtp = config.smtp) {
  const v = validateConfig(smtp);
  if (!v.configured) {
    throw mailError('EMAIL_NOT_CONFIGURED', 'SMTP is not configured (' + (v.issues.join(',') || v.mode) + ')');
  }
  if (v.mode === 'sink') {
    return { ok: true, mode: 'sink', sent: false, tls: false, authenticated: false };
  }
  const conn = await connectSmtp(smtp);
  try {
    try {
      await conn.within(conn.io().command('QUIT', [221]));
    } catch {
      /* the check already proved connect/TLS/AUTH; a rude goodbye is fine */
    }
    return { ok: true, mode: 'live', sent: false, tls: conn.encrypted, authenticated: conn.authenticated };
  } finally {
    conn.clearDeadline();
    try { conn.socket().destroy(); } catch { /* already gone */ }
  }
}

async function sendMail({ to, subject, text, html }, smtp = config.smtp) {
  const v = validateConfig(smtp);
  if (!v.configured) {
    throw mailError('EMAIL_NOT_CONFIGURED', 'SMTP is not configured');
  }
  const message = buildMessage({
    from: smtp.from, fromName: smtp.fromName, replyTo: smtp.replyTo, to, subject, text, html,
  });
  if (v.mode === 'sink') {
    sink.push({
      to: message.toAddr, from: message.fromAddr, subject, text, html: html || null,
      raw: message.raw, at: new Date(),
    });
    if (sink.length > 200) sink.splice(0, sink.length - 200);
    return { sent: true, sink: true };
  }
  if (!recipientAllowed(message.toAddr, smtp)) {
    throw mailError('EMAIL_RECIPIENT_NOT_ALLOWED', 'recipient is not on the non-production allowlist');
  }

  const conn = await connectSmtp(smtp);
  try {
    const io = conn.io();
    await conn.within(io.command('MAIL FROM:<' + message.fromAddr + '>', [250]));
    await conn.within(io.command('RCPT TO:<' + message.toAddr + '>', [250, 251]));
    await conn.within(io.command('DATA', [354]));
    // Dot-stuffing: a body line that is a single dot must not end DATA early.
    conn.socket().write(message.raw.replace(/^\./gm, '..') + '.\r\n');
    const accepted = await conn.within(io.read());
    if (accepted.code !== 250) {
      throw mailError('EMAIL_SEND_FAILED', 'smtp data reply ' + accepted.code);
    }
    try {
      await conn.within(io.command('QUIT', [221]));
    } catch {
      /* the mail was accepted; a rude goodbye does not unsend it */
    }
    return { sent: true };
  } catch (err) {
    if (err && (err.code === 'EMAIL_NOT_CONFIGURED' || err.code === 'EMAIL_SEND_FAILED')) throw err;
    throw mailError('EMAIL_SEND_FAILED', 'smtp connection failed (' + ((err && err.code) || 'unknown') + ')');
  } finally {
    conn.clearDeadline();
    try { conn.socket().destroy(); } catch { /* already gone */ }
  }
}

module.exports = {
  sendMail,
  verifyConnection,
  isConfigured,
  validateConfig,
  status,
  parseAddress,
  buildMessage,
  encodeSubject,
  sinkMessages,
  clearSink,
};
