// main/http-server.js — HTTP/HTTPS server creation, routing, and request handling
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const appConfig = require('../config');
// أدوات نطاق الإعدادات المشتركة (شركة/فرع) — Migration 139
const _ctx = require('../db/context');

// ═══════════════════════════════════════════════════════════════════
// Self-signed certificate generation for HTTPS in network mode
// ═══════════════════════════════════════════════════════════════════
function getOrCreateCert(dataPath) {
  const certDir = path.join(dataPath, 'certs');
  const keyPath = path.join(certDir, 'server.key');
  const certPath = path.join(certDir, 'server.crt');

  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  }

  try {
    if (!fs.existsSync(certDir)) fs.mkdirSync(certDir, { recursive: true });

    // Generate self-signed certificate using Node.js crypto
    const { generateKeyPairSync, createSign, X509Certificate } = crypto;

    // Generate RSA key pair
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });

    // For self-signed cert, use openssl via child_process (most reliable)
    const { execSync } = require('child_process');
    fs.writeFileSync(keyPath, privateKey);

    // Generate self-signed cert with openssl
    execSync(`openssl req -new -x509 -key "${keyPath}" -out "${certPath}" -days 3650 -subj "/CN=ELOS-Server/O=ELOS"`, {
      stdio: 'ignore',
      timeout: 10000
    });

    console.log('[HTTPS] ✅ Self-signed certificate generated');
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  } catch (e) {
    console.warn('[HTTPS] ⚠️ Could not generate certificate:', e.message);
    console.warn('[HTTPS] Falling back to HTTP');
    return null;
  }
}

/**
 * Create and start the HTTP server
 * @param {Object} deps - Dependencies
 * @param {Object} deps.dbInstance - Database instance with handleProtocolRequest
 * @param {Function} deps.getDb - Getter for raw db
 * @param {Function} deps.syncNow - Instant sync after writes
 * @param {Function} deps.triggerFullSync - Full sync trigger
 * @param {Function} deps.getSyncStatus - Get sync status
 * @param {string} deps.SERVER_HOST
 * @param {number} deps.SERVER_PORT
 * @param {boolean} deps.NETWORK_MODE
 * @param {Function} deps.getLocalIPAddresses
 * @param {boolean} deps.isSecondInstance
 * @param {Function} deps.showElosAlreadyRunningDialog
 * @param {Function} deps.safeLog
 * @param {Function} deps.safeError
 * @param {Electron.App} deps.app
 * @param {string} deps.dirname - __dirname of the main module
 * @returns {http.Server}
 */
function createServer(deps) {
  const {
    dbInstance, getDb, syncNow, triggerFullSync, getSyncStatus,
    SERVER_HOST, SERVER_PORT, NETWORK_MODE, getLocalIPAddresses,
    isSecondInstance, showElosAlreadyRunningDialog,
    safeLog, safeError, app, dirname
  } = deps;

  // ═══════════════════════════════════════════════════════════════════
  // HTTP Server Security Configuration
  // ═══════════════════════════════════════════════════════════════════
  const HTTP_CONFIG = {
    MAX_BODY_SIZE: 10 * 1024 * 1024,  // 10MB max body size
    REQUEST_TIMEOUT: 30000,            // 30 seconds timeout
    RATE_LIMIT_WINDOW: 60000,          // 1 minute window
    RATE_LIMIT_MAX: 200                // max 200 requests per minute per endpoint
  };

  // Rate limiting map: endpoint -> { count, timestamp }
  const rateLimitMap = new Map();

  function checkEndpointRateLimit(endpoint) {
    const now = Date.now();
    const key = endpoint.split('?')[0]; // Ignore query params
    const record = rateLimitMap.get(key) || { count: 0, timestamp: now };

    if (now - record.timestamp > HTTP_CONFIG.RATE_LIMIT_WINDOW) {
      // Reset window
      record.count = 1;
      record.timestamp = now;
    } else if (record.count >= HTTP_CONFIG.RATE_LIMIT_MAX) {
      return { allowed: false, retryAfter: HTTP_CONFIG.RATE_LIMIT_WINDOW - (now - record.timestamp) };
    } else {
      record.count++;
    }

    rateLimitMap.set(key, record);
    return { allowed: true };
  }

  // Use HTTPS for network mode if certificate is available
  let tlsOptions = null;
  if (NETWORK_MODE && deps.dataPath) {
    tlsOptions = getOrCreateCert(deps.dataPath);
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🔒 حارس الـ Origin
  // ═══════════════════════════════════════════════════════════════════
  // كل الردود بترجع `Access-Control-Allow-Origin: *`. معنى ده إن **أي صفحة
  // ويب** المستخدم يفتحها في متصفحه تقدر تعمل fetch على
  // `http://127.0.0.1:48572` **وتقرا الرد** — يعني موقع خبيث يقدر يستخرج
  // بيانات المحل من السيرفر المحلي وهو قاعد على جهاز العميل.
  //
  // الواجهة نفسها بتتحمّل من `file://`، والمتصفحات بتبعت `Origin: null` في
  // الحالة دي (أو مابتبعتش Origin أصلاً للطلبات اللي مش cross-origin). أي
  // صفحة على `http(s)://` بتبعت أصلها الحقيقي — فالتمييز نضيف:
  //   • مفيش Origin أو `null`  → الواجهة (أو أداة محلية) → مسموح
  //   • `http(s)://...`        → صفحة ويب → **مرفوض**
  //
  // ⚠️ مش بديل عن المصادقة — دي طبقة تانية. البوابة في db.js هي الأساس.
  function originAllowed(req) {
    const o = req.headers && req.headers.origin;
    if (!o || o === 'null') return true;          // file:// أو طلب مباشر
    return /^elos-db:\/\//i.test(o);              // البروتوكول الداخلي
  }

  function rejectOrigin(req, res, requestId) {
    const o = (req.headers && req.headers.origin) || '';
    console.warn(`[HTTP-SERVER] 🚫 طلب مرفوض من أصل خارجي: ${o} (${req.method} ${req.url})`);
    res.writeHead(403, { 'Content-Type': 'application/json' });  // ⚠️ من غير ACAO
    res.end(JSON.stringify({ error: 'forbidden: cross-origin request', requestId }));
  }

  const requestHandler = async (req, res) => {
    const requestId = crypto.randomBytes(8).toString('hex');
    const startTime = Date.now();

    if (!originAllowed(req)) {
      rejectOrigin(req, res, requestId);
      return;
    }

    // Request Timeout
    const timeoutId = setTimeout(() => {
      if (!res.writableEnded) {
        console.warn(`[HTTP-SERVER] Request timeout: ${req.method} ${req.url} (${requestId})`);
        res.writeHead(408, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: 'Request timeout', requestId }));
      }
    }, HTTP_CONFIG.REQUEST_TIMEOUT);

    res.on('finish', () => clearTimeout(timeoutId));
    res.on('close', () => clearTimeout(timeoutId));

    if (req.method === 'OPTIONS') {
      clearTimeout(timeoutId);
      res.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': '*'
      });
      res.end();
      return;
    }

    try {
      // Health check endpoint
      if (req.url === '/health') {
        clearTimeout(timeoutId);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ status: 'ok', timestamp: Date.now() }));
        return;
      }

      // Sync status endpoint
      if (req.url === '/sync-status') {
        clearTimeout(timeoutId);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify(getSyncStatus()));
        return;
      }

      // Sync trigger endpoint
      // 🔒 loopback فقط — كان مفتوح لأي جهاز على الشبكة من غير session
      if (req.url === '/sync-trigger') {
        clearTimeout(timeoutId);
        const raSync = (req.socket && req.socket.remoteAddress) || '';
        if (raSync !== '127.0.0.1' && raSync !== '::1' && raSync !== '::ffff:127.0.0.1') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'forbidden: local access only' }));
          return;
        }
        triggerFullSync(getDb()).then(() => {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify(getSyncStatus()));
        }).catch(err => {
          res.writeHead(500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify({ error: err.message }));
        });
        return;
      }

      // ═══════════════════════════════════════════════════════════════════
      // Mobile Link — QR Code Pairing
      // 🔒 هذه الـ endpoints مخصّصة للجهاز المحلي فقط (تُستدعى من صفحة الإعدادات
      //    عبر http://127.0.0.1). أحدها (generate) يرجّع كلمة المرور بنص صريح،
      //    فنمنع أي طلب قادم من الشبكة (غير loopback).
      // ═══════════════════════════════════════════════════════════════════
      if (req.url.startsWith('/mobile-link/')) {
        const ra = (req.socket && req.socket.remoteAddress) ? req.socket.remoteAddress : '';
        const isLoopback = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
        // 🔒 فحص loopback لوحده مش كفاية: المتصفح على نفس الجهاز بيتصل من
        // 127.0.0.1 برضه، وCORS المفتوح (ACAO: *) كان بيخلي أي موقع ويب خبيث
        // يقرا رد /mobile-link/generate — وفيه كلمة مرور حساب الموبايل بنص صريح.
        // فبنطلب كمان توكن عشوائي لكل تشغيلة، بيوصل للرندرر عبر preload بس —
        // مفيش صفحة ويب خارجية تقدر تعرفه.
        const localToken = req.headers['x-elos-local'] || '';
        if (!isLoopback || localToken !== appConfig.LOCAL_API_TOKEN) {
          clearTimeout(timeoutId);
          console.warn(`[HTTP-SERVER] 🚫 Blocked unauthorized mobile-link request from ${ra} (${req.url})`);
          res.writeHead(403, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify({ success: false, error: 'forbidden: local access only' }));
          return;
        }
      }

      if (req.url === '/mobile-link/status' && req.method === 'GET') {
        clearTimeout(timeoutId);
        const db = getDb();
        const linked = (_ctx.readSetting('mobile_link_email', db) ? { value: _ctx.readSetting('mobile_link_email', db) } : null);
        const shopId = (_ctx.readSetting('mobile_link_shop_id', db) ? { value: _ctx.readSetting('mobile_link_shop_id', db) } : null);
        const email = linked ? linked.value : null;
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({
          linked: !!linked,
          email,
          shopId: shopId ? shopId.value : null,
          // 🔴 البريد المولّد **مش** بريد: أول إقلاع البرنامج بيعمل حساب بـ
          //    `shop_<machineId>@elos-mobile.app` — نطاق مالوش صندوق وارد
          //    أصلاً. الشاشة كانت بتقول «✅ مربوط» وبتعرضه، فصاحب المحل
          //    عمره ما اتسأل يسجّل بريده الحقيقي. النتيجة: 20 محل من 520
          //    بس عندهم بريد يوصلهم، والباقي **مالهمش طريق استرجاع**.
          isGenerated: _ctx.isGeneratedShopEmail(email),
          recoveryReady: _ctx.hasRecoveryEmail(email),
        }));
        return;
      }

      // ═══════════════════════════════════════════════════════════════════
      // 👥 P3 D4: QR v2 + دعوة موظف للموبايل — للمدير بس (x-session-id → users.role)
      //   generate            → QR {"v":2,"t","u"} بتوكن 5 دقايق، **من غير باسورد** (قرار 4)
      //   legacy-credentials  → QR v1 القديم {u,e,p} ورا تأكيد في الشاشة (موبايل قديم بس)
      //   invite              → كود 6 أرقام + كود المحل + QR elos-invite + نص واتساب
      // ═══════════════════════════════════════════════════════════════════
      const _mobileAdminRoutes = ['/mobile-link/generate', '/mobile-link/legacy-credentials', '/mobile-link/invite'];
      if (req.method === 'POST' && _mobileAdminRoutes.includes(req.url)) {
        const gate = require('./mobile-invite').requireAdminSession(req, getDb(), _ctx.activeSessions);
        if (!gate.ok) {
          clearTimeout(timeoutId);
          res.writeHead(gate.status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: gate.error }));
          return;
        }
      }

      if (req.url === '/mobile-link/legacy-credentials' && req.method === 'POST') {
        clearTimeout(timeoutId);
        const out = require('./mobile-invite').legacyCredentials({ db: getDb(), ctx: _ctx, supabaseUrl: process.env.SUPABASE_URL });
        res.writeHead(out.status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify(out.json));
        return;
      }

      if (req.url === '/mobile-link/invite' && req.method === 'POST') {
        clearTimeout(timeoutId);
        try {
          let rawBody = '';
          for await (const chunk of req) {
            rawBody += chunk.toString();
            if (rawBody.length > 16 * 1024) throw new Error('body too large');
          }
          const bodyJson = rawBody ? JSON.parse(rawBody) : {};
          const out = await require('./mobile-invite').createInvite({
            db: getDb(), ctx: _ctx, transport: require('./sync-transport'), body: bodyJson,
          });
          res.writeHead(out.status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify(out.json));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: 'bad_request', message: 'طلب غير صالح' }));
        }
        return;
      }

      if (req.url === '/mobile-link/generate' && req.method === 'POST') {
        clearTimeout(timeoutId);
        try {
          const db = getDb();
          // نفس قاعدة set-login: الحساب بيتعمل عند أول طلب حقيقي
          try { await require('./provisioning').ensureProvisioned(db, _ctx); } catch (_) { /* المسار القديم لسه بيتصرّف */ }
          const { createMobileUser } = require('../supabase-sync');
          const companyName = db.prepare("SELECT value FROM settings WHERE key = 'companyName'").get();

          // Check if already linked
          const existing = (_ctx.readSetting('mobile_link_email', db) ? { value: _ctx.readSetting('mobile_link_email', db) } : null);
          if (existing) {
            const sid = (_ctx.readSetting('mobile_link_shop_id', db) ? { value: _ctx.readSetting('mobile_link_shop_id', db) } : null);
            // 🔒 قرار 4: الباسورد مابيرجعش هنا خالص — QR v2 بتوكن قصير العمر.
            //    (QR v1 للموبايل القديم من /mobile-link/legacy-credentials ورا تأكيد)
            const qr2 = await require('./mobile-invite').issueLinkQrV2({
              db, ctx: _ctx, transport: require('./sync-transport'), supabaseUrl: process.env.SUPABASE_URL,
            });
            res.writeHead(200, {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify(Object.assign({
              success: true,
              already_linked: true,
              email: existing.value,
              shopId: sid ? sid.value : '',
              supabaseUrl: process.env.SUPABASE_URL,
            }, qr2)));
            return;
          }

          // ✅ Get or create stable machineId (persisted — prevents trial reset on re-link)
          let machineIdRow = (_ctx.readSetting('mobile_machine_id', db) ? { value: _ctx.readSetting('mobile_machine_id', db) } : null);
          let machineId;
          if (machineIdRow) {
            machineId = machineIdRow.value;
          } else {
            machineId = require('crypto').randomBytes(8).toString('hex');
            _ctx.writeSetting('mobile_machine_id', machineId, 'mobile_link', null, db);
          }

          // 📱 فرع مش الرئيسي → **حساب موبايل تابع**، مش provision.
          //    provision بيصدر `sync_token` جديد، والتوكن ده هو بوابة
          //    مزامنة الفروع والفروع بتتشاركه — فلو الفرع كتب واحد جديد
          //    الفرعين يشتغلوا على حسابين و`branch_changes` تروح لمحلين
          //    = **مزامنة الفروع تنقسم**. (شوف createBranchMobileAccount.)
          const _branchId = _ctx.currentBranchId(db);
          const _shopName = companyName ? companyName.value : 'ELOS Shop';
          let result;
          if (_branchId && _branchId !== 1) {
            const { createBranchMobileAccount } = require('../supabase-sync');
            result = await createBranchMobileAccount(_shopName, db, machineId, _branchId);
          } else {
            result = await createMobileUser(_shopName, db, machineId);
          }

          // Save credentials to settings
          const upsert = { run: (k, v) => _ctx.writeSetting(k, v, 'mobile_link', null, db) };
          upsert.run('mobile_link_email', result.email);
          upsert.run('mobile_link_password', result.password);
          upsert.run('mobile_link_shop_id', result.userId);

          // Update .env with new SHOP_ID
          process.env.SUPABASE_SHOP_ID = result.userId;
          try {
            const envPath = path.join(dirname, '.env');
            if (fs.existsSync(envPath)) {
              let envContent = fs.readFileSync(envPath, 'utf8');
              envContent = envContent.replace(/SUPABASE_SHOP_ID=.*/, 'SUPABASE_SHOP_ID=' + result.userId);
              fs.writeFileSync(envPath, envContent);
            }
          } catch (envErr) {
            safeLog('[MOBILE-LINK] Could not update .env file (packaged mode): ' + envErr.message);
          }

          // Reinitialize sync with new shop ID
          try {
            const sync = require('../supabase-sync');
            sync.initSync(db);
            sync.triggerFullSync(db);
          } catch(_) {}

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          // 🔒 قرار 4: من غير باسورد — QR v2 (الحساب لسه متعمل، فالتوكن بيتصدر عليه)
          const qr2 = await require('./mobile-invite').issueLinkQrV2({
            db, ctx: _ctx, transport: require('./sync-transport'), supabaseUrl: result.supabaseUrl || process.env.SUPABASE_URL,
          });
          res.end(JSON.stringify(Object.assign({
            success: true,
            already_linked: false,
            email: result.email,
            shopId: result.userId,
            supabaseUrl: result.supabaseUrl,
          }, qr2)));
        } catch (e) {
          res.writeHead(500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
        return;
      }

      if (req.url === '/mobile-link/reset' && req.method === 'POST') {
        clearTimeout(timeoutId);
        const db = getDb();
        // ✅ Delete link settings BUT keep mobile_machine_id (prevents trial reset)
        db.prepare("DELETE FROM settings WHERE category = 'mobile_link' AND key != 'mobile_machine_id'").run();
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ success: true, message: 'Mobile link reset' }));
        return;
      }

      // Link by code: user enters the 6-char code from mobile app
      if (req.url === '/mobile-link/link-by-code' && req.method === 'POST') {
        clearTimeout(timeoutId);
        try {
          const db = getDb();
          // Read request body
          let rawBody = '';
          for await (const chunk of req) { rawBody += chunk.toString(); }
          const bodyJson = rawBody ? JSON.parse(rawBody) : {};

          const transport = require('./sync-transport');
          if (!transport.hasProxy()) {
            res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: '\u0633\u064a\u0631\u0641\u0631 \u0627\u0644\u0645\u0632\u0627\u0645\u0646\u0629 \u063a\u064a\u0631 \u0645\u0647\u064a\u0623 (ELOS_SYNC_PROXY_URL).' }));
            return;
          }

          const linkCode = bodyJson.code ? bodyJson.code.trim().toUpperCase() : '';

          if (!linkCode || linkCode.length < 6) {
            res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: '\u0643\u0648\u062f \u063a\u064a\u0631 \u0635\u0627\u0644\u062d. \u064a\u062c\u0628 \u0623\u0646 \u064a\u0643\u0648\u0646 6 \u0623\u062d\u0631\u0641.' }));
            return;
          }

          // \u0627\u0644\u0631\u0628\u0637 \u0639\u0628\u0631 \u0627\u0644\u0640 proxy (\u064a\u0631\u062c\u0651\u0639 shop_id + sync_token)
          let linkRes;
          try {
            linkRes = await transport.linkByCode(linkCode, null);
          } catch (linkErr) {
            const status = linkErr && linkErr.status === 404 ? 404 : 500;
            res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: status === 404
              ? '\u0627\u0644\u0643\u0648\u062f \u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f. \u062a\u0623\u0643\u062f \u0645\u0646 \u0625\u062f\u062e\u0627\u0644\u0647 \u0628\u0634\u0643\u0644 \u0635\u062d\u064a\u062d.'
              : linkErr.message }));
            return;
          }

          const mobileUserId = linkRes.shopId;
          const mobileEmail = linkRes.email;

          // Save link info to settings (\u0645\u0639 \u0627\u0644\u0640 sync_token)
          const upsert = { run: (k, v) => _ctx.writeSetting(k, v, 'mobile_link', null, db) };
          upsert.run('mobile_link_email', mobileEmail);
          upsert.run('mobile_link_shop_id', mobileUserId);
          if (linkRes.syncToken) upsert.run('mobile_link_sync_token', linkRes.syncToken);

          process.env.SUPABASE_SHOP_ID = mobileUserId;

          // Reinitialize sync with new shop ID and trigger full sync
          try {
            const sync = require('../supabase-sync');
            sync.initSync(db);
            sync.triggerFullSync(db);
          } catch(_) {}

          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({
            success: true,
            email: mobileEmail,
            shopId: mobileUserId,
            message: '\u062a\u0645 \u0627\u0644\u0631\u0628\u0637 \u0628\u0646\u062c\u0627\u062d! \u062c\u0627\u0631\u064d \u0645\u0632\u0627\u0645\u0646\u0629 \u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a...'
          }));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
        return;
      }

      // ربط بريد شخصي + كلمة مرور من اختيار المستخدم بحساب الموبايل
      // (نفس الـ shop_id — كل بيانات المزامنة محفوظة، والموبايل يدخل بالبريد الجديد بدون QR)
      if (req.url === '/mobile-link/set-login' && req.method === 'POST') {
        clearTimeout(timeoutId);
        try {
          const db = getDb();
          let rawBody = '';
          for await (const chunk of req) { rawBody += chunk.toString(); }
          const bodyJson = rawBody ? JSON.parse(rawBody) : {};
          const email = String(bodyJson.email || '').trim().toLowerCase();
          const password = String(bodyJson.password || '');

          const transport = require('./sync-transport');
          if (!transport.hasProxy()) {
            res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: 'سيرفر المزامنة غير مهيأ (ELOS_SYNC_PROXY_URL).' }));
            return;
          }

          // الـ sync_token هو إثبات ملكية المحل.
          // ⚠️ الرسالة القديمة كانت «فعّل ربط الموبايل الأول (زر توليد الربط)»
          //    وهي غلط بتبعت المستخدم في طريق مسدود: التوكن بيتولّد **لوحده**
          //    أول إقلاع لما `ELOS_SYNC_PROXY_URL` مضبوط (main.js). غيابه
          //    معناه إن تسجيل الجهاز على الخدمة نفسه ما نجحش — نفس التصحيح
          //    اللي اتعمل في راوتس الفروع.
          // 🔑 التسجيل على الخدمة بيحصل **هنا** — مش عند الإقلاع.
          //    ده أول فعل بيقول فيه العميل صراحة «ده محلي وده بريدي»،
          //    فالحساب بيتعمل في وقته بدل ما يتحجز لكل تركيب حتى اللي
          //    هيعمل استعادة. (docs/orphan-shop-accounts-plan.md)
          try {
            await require('./provisioning').ensureProvisioned(db, _ctx);
          } catch (provErr) {
            res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: 'مش قادرين نسجّل الجهاز على الخدمة دلوقتي: ' + provErr.message }));
            return;
          }

          const tokenRow = (_ctx.readSetting('mobile_link_sync_token', db) ? { value: _ctx.readSetting('mobile_link_sync_token', db) } : null);
          if (!tokenRow || !tokenRow.value) {
            res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: 'الجهاز ده لسه ما سجّلش على خدمة المزامنة. اتأكد إن النت شغّال وحاول تاني.' }));
            return;
          }
          transport.setSyncToken(tokenRow.value);

          const machineIdRow = (_ctx.readSetting('mobile_machine_id', db) ? { value: _ctx.readSetting('mobile_machine_id', db) } : null);
          // 🔴 الحساب اللي **الجهاز ده** يملكه — مش اللي التوكن بيوصّل له.
          //    التوكن مشترك بين كل الفروع (بوابة مزامنة الفروع)، فمن غير
          //    الهدف الصريح جهاز الفرع كان بيدوس على بريد وكلمة مرور حساب
          //    الإدارة: المالك يتقفل برّه حسابه وتليفون الفرع يدخل على داتا
          //    الإدارة. الـproxy بيتأكد إن الهدف تابع للتوكن قبل ما يعدّل.
          const targetShopId = _ctx.readSetting('mobile_link_shop_id', db) || null;

          let result;
          try {
            result = await transport.setLogin(
              email, password, machineIdRow ? machineIdRow.value : null, targetShopId);
          } catch (err) {
            // ترجمة أكواد الـ proxy لرسائل عربية واضحة
            const CODE_MSGS = {
              email_taken: 'هذا البريد مسجّل بالفعل لحساب آخر — استخدم بريداً مختلفاً',
              bad_email: 'صيغة البريد الإلكتروني غير صحيحة',
              weak_password: 'كلمة المرور: 8 أحرف على الأقل وتحتوي حرفاً ورقماً على الأقل',
              reserved_domain: 'هذا النطاق محجوز للحسابات المولّدة تلقائياً',
              rate_limited: 'محاولات كثيرة — استنى دقيقة وحاول تاني',
              not_your_account: 'الحساب ده مش تابع للمحل ده — كلّم الدعم',
            };
            const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;

            // 🔴 خط دفاع تاني للرسالة المبهمة اللي بتيجي من GoTrue:
            //    «updateUser: Error updating user». الـproxy المحدَّث بيرجّع
            //    السبب صريح، بس النسخة المنشورة ممكن تكون لسه قديمة —
            //    فالعميل مايشوفش نص إنجليزي مالوش معنى في كل الأحوال.
            let human = CODE_MSGS[err.message] || err.message;
            if (/updateUser|Error updating user/i.test(String(err.message || ''))) {
              // ⚠️ الرسالة **مش** بتوجّه لزرار مش موجود: العميل جوه معالج
              //    الإعداد وشاشة التفعيل عدّت خلاص، ومفيش استعادة سحابية
              //    من الإعدادات (اللي هناك استعادة ملف محلي). فبنقول
              //    الحقيقة: يا بريد مختلف، يا إن الجهاز ده أصلاً مالوش
              //    لازمة يتظبط كمحل جديد.
              human = 'البريد ده متسجّل على حساب محل تاني. لو الجهاز ده محل **جديد** استخدم بريد مختلف. ولو المفروض إنه **نفس محلك القديم**، مايتظبطش كمحل جديد — يترجّع من شاشة التفعيل («كنت شغّال وجهازي باظ») قبل الإعداد.';
            }

            res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: human }));
            return;
          }

          // تحديث بيانات الربط المخزنة — الـ QR والدخول اليدوي هيستخدموا البريد الجديد
          const upsert = { run: (k, v) => _ctx.writeSetting(k, v, 'mobile_link', null, db) };
          upsert.run('mobile_link_email', result.email);
          upsert.run('mobile_link_password', password);

          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({
            success: true,
            email: result.email,
            password: password,
            supabaseUrl: process.env.SUPABASE_URL || '',
          }));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
        return;
      }

      // Rate Limiting Check
      // 🖥️ طلبات الجهاز نفسه (شاشات البرنامج على الجهاز الرئيسي) مابتتعدّش: السقف
      //    موجود عشان أجهزة الشبكة، وهو لكل راوت للسيرفر كله — استيراد 1000 جهاز
      //    (طلب لكل جهاز على inventory-add) كان بيترفض من الصف 201 بـ«Too many requests».
      const _ra = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/i, '');
      const _isLocalReq = _ra === '127.0.0.1' || _ra === '::1';
      const rateLimitCheck = _isLocalReq ? { allowed: true } : checkEndpointRateLimit(req.url);
      if (!rateLimitCheck.allowed) {
        clearTimeout(timeoutId);
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Retry-After': Math.ceil(rateLimitCheck.retryAfter / 1000)
        });
        res.end(JSON.stringify({
          error: 'Too many requests',
          retryAfter: Math.ceil(rateLimitCheck.retryAfter / 1000),
          requestId
        }));
        return;
      }

      // Read body with size limit
      let bodyData = '';
      let totalSize = 0;

      for await (const chunk of req) {
        totalSize += chunk.length;

        // Max Body Size Check
        if (totalSize > HTTP_CONFIG.MAX_BODY_SIZE) {
          clearTimeout(timeoutId);
          console.warn(`[HTTP-SERVER] Payload too large: ${req.url} (${totalSize} bytes)`);
          res.writeHead(413, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify({
            error: 'Payload too large',
            maxSize: HTTP_CONFIG.MAX_BODY_SIZE,
            requestId
          }));
          return;
        }

        bodyData += chunk.toString();
      }

      const request = {
        url: 'elos-db:/' + req.url,
        method: req.method,
        headers: {
          get: (key) => req.headers[key.toLowerCase()]
        },
        text: async () => bodyData || '{}',
        json: async () => {
          try {
            return JSON.parse(bodyData || '{}');
          } catch (e) {
            return {};
          }
        }
      };

      const response = await dbInstance.handleProtocolRequest(request);

      let result;
      let statusCode = 200;

      if (response instanceof Response) {
        statusCode = response.status;
        result = await response.text();
        // 🛡️ تحذير الرصيد السالب (db/safe-negative-guard.js) — لازم يعدّي
        //    لأجهزة الشبكة كمان، والمتصفح مايشوفوش من غير Expose-Headers.
        const safeWarn = response.headers.get('x-elos-safe-warning');
        res.writeHead(statusCode, Object.assign({
          'Content-Type': response.headers.get('content-type') || 'application/json',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': '*',
          'X-Request-ID': requestId
        }, safeWarn ? {
          'X-Elos-Safe-Warning': safeWarn,
          'Access-Control-Expose-Headers': 'X-Elos-Safe-Warning, X-Request-ID'
        } : {}));
      } else {
        result = JSON.stringify(response);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': '*',
          'X-Request-ID': requestId
        });
      }

      clearTimeout(timeoutId);
      res.end(result);

      // Log slow requests and errors
      const duration = Date.now() - startTime;
      if (statusCode !== 200 || duration > 1000) {
        console.log(`[HTTP-SERVER] ${statusCode !== 200 ? 'WARN' : 'SLOW'} ${req.method} ${req.url} - ${statusCode} (${duration}ms)`);
      }

    } catch (error) {
      clearTimeout(timeoutId);
      console.error(`[HTTP-SERVER] Error (${requestId}):`, error.message);
      res.writeHead(500, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'X-Request-ID': requestId
      });
      res.end(JSON.stringify({ error: error.message, requestId }));
    }
  };

  // Create server (HTTPS for network mode, HTTP for local)
  const server = (NETWORK_MODE && tlsOptions)
    ? https.createServer(tlsOptions, requestHandler)
    : http.createServer(requestHandler);

  // Port in use error handler
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[HTTP-SERVER] Port ${SERVER_PORT} is already in use!`);
      if (isSecondInstance) { app.quit(); return; }
      showElosAlreadyRunningDialog({
        title: '\u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u0645\u0641\u062a\u0648\u062d \u0628\u0627\u0644\u0641\u0639\u0644',
        body: `\u26a0\ufe0f \u0644\u0627 \u064a\u0645\u0643\u0646 \u062a\u0634\u063a\u064a\u0644 \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c!\n\n\u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u064a\u0639\u0645\u0644 \u0628\u0627\u0644\u0641\u0639\u0644 \u0639\u0644\u0649 \u0647\u0630\u0627 \u0627\u0644\u062c\u0647\u0627\u0632 (Port ${SERVER_PORT}).\n\n\u0625\u0630\u0627 \u0644\u0645 \u062a\u062c\u062f \u0646\u0627\u0641\u0630\u0629 \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c:\n\u2022 \u062a\u062d\u0642\u0642 \u0645\u0646 \u0634\u0631\u064a\u0637 \u0627\u0644\u0645\u0647\u0627\u0645\n\u2022 \u0623\u0648 \u0623\u063a\u0644\u0642 \u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c \u0645\u0646 Task Manager\n\u2022 \u0623\u0648 \u0623\u0639\u062f \u062a\u0634\u063a\u064a\u0644 \u0627\u0644\u0643\u0645\u0628\u064a\u0648\u062a\u0631`,
        onClose: () => app.quit()
      });
    } else {
      console.error('[HTTP-SERVER] Server error:', err);
    }
  });

  const protocol = (NETWORK_MODE && tlsOptions) ? 'https' : 'http';

  // 🔒 العنوان بيتقرر وقت التشغيل: loopback للجهاز المستقل، وكل الشبكة **بس**
  //    لما الجهاز فعلاً بيخدم أجهزة فرعية. راجع `resolveBindHost` في network.js.
  let bind = { host: SERVER_HOST, reason: 'افتراضي', exposed: true };
  try {
    const net = require('./network');
    bind = net.resolveBindHost(deps.dataPath, getDb());
  } catch (e) {
    console.warn('[HTTP-SERVER] ⚠️ تعذّر تحديد عنوان الربط، هيفضل مفتوح:', e.message);
  }

  // ═══════════════════════════════════════════════════════════════════
  // إعادة الربط الحيّة — لما دور الجهاز يتغيّر من الإعدادات
  // ═══════════════════════════════════════════════════════════════════
  // من غير دي: المستخدم بيضبط الجهاز «سيرفر»، الملف بيتكتب، والسيرفر يفضل
  // على `127.0.0.1` لحد ما يقفل ويفتح — فالجهاز الفرعي مش هيوصل والمستخدم
  // هيفتكرها عطل. (ماكانتش مشكلة قبل إصلاح الربط لأن السيرفر كان مفتوح دايماً.)
  server.elosRebind = function () {
    try {
      const net = require('./network');
      const next = net.resolveBindHost(deps.dataPath, getDb());
      const cur = server.address();
      const curHost = cur && cur.address;
      // 0.0.0.0 و :: الاتنين معناهم «كل الشبكة»
      const alreadyOpen = curHost === '0.0.0.0' || curHost === '::';
      if ((next.host === '0.0.0.0') === alreadyOpen) {
        return { changed: false, host: curHost, reason: next.reason };
      }
      server.close();
      server.listen(SERVER_PORT, next.host, () => {
        console.log(`[HTTP-SERVER] 🔄 أُعيد الربط على ${next.host}:${SERVER_PORT} — ${next.reason}`);
      });
      return { changed: true, host: next.host, reason: next.reason };
    } catch (e) {
      console.error('[HTTP-SERVER] فشلت إعادة الربط:', e.message);
      return { changed: false, error: e.message, requiresRestart: true };
    }
  };

  server.listen(SERVER_PORT, bind.host, () => {
    console.log(`[HTTP-SERVER] Listening on ${protocol}://${bind.host}:${SERVER_PORT}`);
    console.log(`[HTTP-SERVER] ${bind.exposed ? '🌐 مفتوح على الشبكة' : '🔒 محلي فقط'} — ${bind.reason}`);

    if (NETWORK_MODE) {
      console.log(`[HTTP-SERVER] Network mode ENABLED (${tlsOptions ? 'HTTPS' : 'HTTP'}) - Accepting remote connections`);
      const localIPs = getLocalIPAddresses();
      localIPs.forEach(ip => {
        console.log(`[HTTP-SERVER]   -> ${protocol}://${ip.address}:${SERVER_PORT} (${ip.name})`);
      });
      console.log('[HTTP-SERVER] Make sure Windows Firewall allows port', SERVER_PORT);
    }
  });

  return server;
}

module.exports = { createServer };

