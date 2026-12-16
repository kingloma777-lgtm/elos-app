'use strict';
// Outgoing mail over raw SMTP (node:net / node:tls) — no new dependency.
//
// Why hand-rolled: the host forbids native addons, the dependency list is
// deliberately three packages, and the one mail this app sends is a short
// plain-text reset code. A full mail library would be a large supply-chain
// surface for a 30-line protocol exchange. What is implemented is the strict
// subset that exchange needs: EHLO, STARTTLS upgrade, AUTH LOGIN, one
// recipient, one text/plain UTF-8 body. Anything outside that subset fails
// closed with EMAIL_SEND_FAILED instead of improvising.
//
// Honesty rule: if SMTP is not configured, sendMail throws
// EMAIL_NOT_CONFIGURED and nothing is sent, queued or faked. Callers surface
// that as-is; the password-reset flow parks the request for the operator.
//
// Secrets: the SMTP password and the message body are never logged, and
// error messages carry only the SMTP reply code, never server banner text
// that could echo credentials back into a log.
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

// Configured means: a host, a usable From, and credentials that are either
// both present or both absent (an unauthenticated local relay). Half a
// credential pair is a misconfiguration and reports as not configured.
function isConfigured(smtp = config.smtp) {
  if (!smtp || !smtp.host || !parseAddress(smtp.from)) return false;
  if (Boolean(smtp.user) !== Boolean(smtp.pass)) return false;
  return true;
}

function isLoopback(host) {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

// RFC 2047 encoded-word for a non-ASCII subject (Arabic), plain otherwise.
// CR/LF are stripped first: a subject is never a second header.
function encodeSubject(subject) {
  const clean = String(subject || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return '=?UTF-8?B?' + Buffer.from(clean, 'utf8').toString('base64') + '?=';
}

function buildMessage({ from, to, subject, text }) {
  const fromAddr = parseAddress(from);
  const toAddr = parseAddress(to);
  if (!fromAddr || !toAddr) throw mailError('EMAIL_NOT_CONFIGURED', 'mail address is not usable');
  const domain = fromAddr.split('@')[1];
  const body = Buffer.from(String(text || '').replace(/\r?\n/g, '\r\n'), 'utf8')
    .toString('base64')
    .replace(/.{76}/g, '$&\r\n');
  const headers = [
    // Display name only when the configured From carried one, re-encoded so
    // it cannot break out of the header.
    'From: ' + (/</.test(String(from)) ? encodeSubject(String(from).replace(/<[^<>]*>$/, '').trim()) + ' <' + fromAddr + '>' : fromAddr),
    'To: ' + toAddr,
    'Subject: ' + encodeSubject(subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomBytes(16).toString('hex') + '@' + domain + '>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ];
  return { fromAddr, toAddr, raw: headers.join('\r\n') + '\r\n\r\n' + body + '\r\n' };
}

// One SMTP session. Replies are read line-wise; a reply ends at "NNN "
// (space), continuation lines are "NNN-". Extensions from EHLO are collected
// so STARTTLS / AUTH are only attempted when the server offered them.
function session(socket, timeoutMs) {
  let buffer = '';
  let waiter = null;
  let failure = null;
  const lines = [];

  function pump() {
    if (!waiter) return;
    // A complete reply is one or more "NNN-" lines ending in "NNN " (or a
    // bare "NNN" line, which some minimal servers send).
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
  socket.setTimeout(timeoutMs, () => {
    onError(mailError('EMAIL_SEND_FAILED', 'smtp timeout'));
    socket.destroy();
  });

  return {
    // Hand the socket to TLS for STARTTLS: stop reading plaintext first.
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

async function sendMail({ to, subject, text }, smtp = config.smtp) {
  if (!isConfigured(smtp)) {
    throw mailError('EMAIL_NOT_CONFIGURED', 'SMTP is not configured');
  }
  const message = buildMessage({ from: smtp.from, to, subject, text });
  const timeoutMs = smtp.timeoutMs || 10000;
  const ehloName = (() => {
    try {
      return new URL(config.publicUrl).hostname || 'temo.local';
    } catch {
      return 'temo.local';
    }
  })();

  let socket = smtp.secure
    ? tls.connect({ host: smtp.host, port: smtp.port, servername: smtp.host })
    : net.connect({ host: smtp.host, port: smtp.port });
  let encrypted = Boolean(smtp.secure);
  let io = session(socket, timeoutMs);
  try {
    await new Promise((resolve, reject) => {
      const event = smtp.secure ? 'secureConnect' : 'connect';
      socket.once(event, resolve);
      socket.once('error', reject);
    });
    const greeting = await io.read();
    if (greeting.code !== 220) {
      throw mailError('EMAIL_SEND_FAILED', 'smtp greeting ' + greeting.code);
    }
    let ext = extensionsOf(await io.command('EHLO ' + ehloName, [250]));

    if (!encrypted && ext.has('STARTTLS')) {
      await io.command('STARTTLS', [220]);
      io.detach();
      socket = tls.connect({ socket, servername: smtp.host });
      encrypted = true;
      io = session(socket, timeoutMs);
      await new Promise((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      });
      ext = extensionsOf(await io.command('EHLO ' + ehloName, [250]));
    }

    // Fail closed rather than put credentials or a reset code on a plaintext
    // wire to a public host. A loopback relay, or an owner who explicitly
    // set SMTP_ALLOW_INSECURE for a relay they control, is the only way past.
    if (!encrypted && !isLoopback(smtp.host) && !smtp.allowInsecure) {
      throw mailError('EMAIL_SEND_FAILED', 'smtp server offers no TLS');
    }

    if (smtp.user) {
      if (!ext.has('AUTH')) {
        throw mailError('EMAIL_SEND_FAILED', 'smtp server offers no AUTH');
      }
      await io.command('AUTH LOGIN', [334]);
      await io.command(Buffer.from(smtp.user, 'utf8').toString('base64'), [334]);
      await io.command(Buffer.from(smtp.pass, 'utf8').toString('base64'), [235]);
    }

    await io.command('MAIL FROM:<' + message.fromAddr + '>', [250]);
    await io.command('RCPT TO:<' + message.toAddr + '>', [250, 251]);
    await io.command('DATA', [354]);
    // Dot-stuffing: a body line that is a single dot must not end DATA early.
    socket.write(message.raw.replace(/^\./gm, '..') + '.\r\n');
    const accepted = await io.read();
    if (accepted.code !== 250) {
      throw mailError('EMAIL_SEND_FAILED', 'smtp data reply ' + accepted.code);
    }
    try {
      await io.command('QUIT', [221]);
    } catch {
      /* the mail was accepted; a rude goodbye does not unsend it */
    }
    return { sent: true };
  } catch (err) {
    if (err && (err.code === 'EMAIL_NOT_CONFIGURED' || err.code === 'EMAIL_SEND_FAILED')) throw err;
    // Network/TLS errors: report the class, never the raw message (it can
    // carry the host, and logs are not the place to debug SMTP from).
    throw mailError('EMAIL_SEND_FAILED', 'smtp connection failed (' + ((err && err.code) || 'unknown') + ')');
  } finally {
    try {
      socket.destroy();
    } catch {
      /* already gone */
    }
  }
}

module.exports = { sendMail, isConfigured, parseAddress, buildMessage, encodeSubject };
