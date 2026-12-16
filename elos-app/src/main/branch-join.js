'use strict';
/** كود ربط فرع: يُولَّد على جهاز الإدارة، حمولته (سر المزامنة) مشفرة
 * بمفتاح مشتق من الكود نفسه — الخادم يخزن بصمة HMAC ونصًا مشفرًا فقط. */
const crypto = require('node:crypto');
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function generateCode() {
  const b = crypto.randomBytes(8);
  return [...b].map((x) => ALPHABET[x % ALPHABET.length]).join('');
}
const normalizeCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function keyFor(code, salt) {
  return crypto.scryptSync(normalizeCode(code), salt, 32, { N: 16384, r: 8, p: 1 });
}
function encryptPayload(code, payload) {
  const salt = crypto.randomBytes(16); const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(code, salt), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.from(JSON.stringify({
    v: 1, salt: salt.toString('base64url'), iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'), ct: ct.toString('base64url'),
  })).toString('base64url');
}
function decryptPayload(code, blob) {
  const o = JSON.parse(Buffer.from(String(blob), 'base64url').toString('utf8'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyFor(code, Buffer.from(o.salt, 'base64url')), Buffer.from(o.iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(o.tag, 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(o.ct, 'base64url')), decipher.final()]).toString('utf8'));
}
module.exports = { generateCode, normalizeCode, encryptPayload, decryptPayload };
