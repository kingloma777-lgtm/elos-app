// main/session.js — Session encryption, storage, and rate limiting
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let sessionPath = null;
let ENCRYPTION_KEY = null;
let loginAttempts = new Map(); // username -> [timestamps]
let MAX_ATTEMPTS = 5;
let LOCKOUT_TIME = 900000; // 15 minutes default

/**
 * Initialize session module with user data path and config
 */
function initSession(userDataPath, config) {
  sessionPath = path.join(userDataPath, 'session.enc');

  ENCRYPTION_KEY = crypto.scryptSync(
    config.secrets.session,
    userDataPath, // use user path as salt
    32 // 256-bit key
  );

  MAX_ATTEMPTS = config.security.maxLoginAttempts;
  LOCKOUT_TIME = config.security.lockoutDuration;
}

function encrypt(text) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', ENCRYPTION_KEY, iv);
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return iv.toString('hex') + ':' + encrypted;
}

function decrypt(text) {
  const [ivHex, encryptedHex] = text.split(':');
  const iv = Buffer.from(ivHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-cbc', ENCRYPTION_KEY, iv);
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

function getSession() {
  try {
    if (fs.existsSync(sessionPath)) {
      const encryptedData = fs.readFileSync(sessionPath, 'utf8');
      const decryptedData = decrypt(encryptedData);
      return JSON.parse(decryptedData);
    }
  } catch (e) {
    console.log('[Session] Error reading session:', e.message);
    clearSession();
  }
  return null;
}

function saveSession(userData) {
  try {
    const encryptedData = encrypt(JSON.stringify(userData));
    fs.writeFileSync(sessionPath, encryptedData, 'utf8');
    console.log('[Session] Session saved (encrypted)');
  } catch (e) {
    console.log('[Session] Error saving session:', e.message);
  }
}

function clearSession() {
  try {
    if (fs.existsSync(sessionPath)) {
      fs.unlinkSync(sessionPath);
      console.log('[Session] Session cleared');
    }
  } catch (e) {
    console.log('[Session] Error clearing session:', e.message);
  }
}

// Rate Limiting - prevent brute force
// ⚠️ المفتاح لازم يتوحّد (lowercase + trim) — البحث عن المستخدم في القاعدة
// COLLATE NOCASE، فمن غير التوحيد "admin" و"Admin" و"admin " كل واحد ياخد
// 5 محاولات لوحده على نفس الحساب والـ rate limit يتضرب في عدد التنويعات.
function rateLimitKey(username) {
  return String(username || '').trim().toLowerCase();
}

function checkRateLimit(username) {
  username = rateLimitKey(username);
  const now = Date.now();
  const attempts = loginAttempts.get(username) || [];

  // Clear old attempts (older than lockout time)
  const recent = attempts.filter(t => now - t < LOCKOUT_TIME);

  if (recent.length >= MAX_ATTEMPTS) {
    const waitTime = LOCKOUT_TIME - (now - recent[0]);
    if (waitTime > 0) {
      return {
        allowed: false,
        waitTime: waitTime,
        message: `\u0645\u062d\u0627\u0648\u0644\u0627\u062a \u062f\u062e\u0648\u0644 \u0643\u062b\u064a\u0631\u0629. \u064a\u0631\u062c\u0649 \u0627\u0644\u0627\u0646\u062a\u0638\u0627\u0631 ${Math.ceil(waitTime / 60000)} \u062f\u0642\u064a\u0642\u0629`
      };
    }
  }

  recent.push(now);
  loginAttempts.set(username, recent);
  return { allowed: true };
}

function clearRateLimit(username) {
  loginAttempts.delete(rateLimitKey(username));
}

module.exports = {
  initSession,
  encrypt,
  decrypt,
  getSession,
  saveSession,
  clearSession,
  checkRateLimit,
  clearRateLimit
};

