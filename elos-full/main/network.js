// main/network.js — Network mode configuration and client mode support
const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');
const { signWithMachineKey, verifyWithMachineKey } = require('../security');

// ═══════════════════════════════════════════════════════════════════
// Network Mode Configuration
// ═══════════════════════════════════════════════════════════════════
const NETWORK_MODE = process.env.ELOS_SERVER_MODE === 'network';
// ⚠️ مايتستخدمش مباشرة للربط — استخدم `resolveBindHost()`. سايبينه للتوافق.
const SERVER_HOST = '0.0.0.0';
const SERVER_PORT = parseInt(process.env.ELOS_SERVER_PORT) || 48572;

function getLocalIPAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push({ name, address: iface.address });
      }
    }
  }
  return addresses;
}

// ═══════════════════════════════════════════════════════════════════
// CLIENT MODE SUPPORT
// ═══════════════════════════════════════════════════════════════════
let clientModeConfig = null;
const CLIENT_CONFIG_SIGNATURE_PURPOSE = 'client-config-v1';

function normalizeClientModeConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  if (config.mode !== 'client') return null;
  if (typeof config.serverIP !== 'string' || !config.serverIP.trim()) return null;
  if (!Number.isInteger(config.serverPort) || config.serverPort < 1 || config.serverPort > 65535) return null;
  if (typeof config.serverName !== 'string') return null;
  if (typeof config.connectedAt !== 'string' || !config.connectedAt.trim()) return null;
  if (!Number.isFinite(Date.parse(config.connectedAt))) return null;

  return {
    configVersion: 1,
    mode: 'client',
    serverIP: config.serverIP.trim(),
    serverPort: config.serverPort,
    serverName: config.serverName,
    connectedAt: config.connectedAt,
  };
}

function signedClientModeConfig(config) {
  return {
    ...config,
    sig: signWithMachineKey(config, CLIENT_CONFIG_SIGNATURE_PURPOSE),
  };
}

/**
 * Load client mode config from local file
 */
function loadClientModeConfig(userDataPath) {
  try {
    const configPath = path.join(userDataPath, 'client-config.json');
    if (fs.existsSync(configPath)) {
      const data = fs.readFileSync(configPath, 'utf8');
      const storedConfig = JSON.parse(data);
      const config = normalizeClientModeConfig(storedConfig);
      if (!config) {
        clientModeConfig = null;
        console.warn('[CLIENT] Invalid client mode config rejected');
        return null;
      }

      if (storedConfig.sig === undefined) {
        if (storedConfig.configVersion !== undefined) {
          clientModeConfig = null;
          console.warn('[CLIENT] Unsigned versioned client mode config rejected');
          return null;
        }

        // ترحيل ناعم للملفات التي كتبتها الإصدارات القديمة: الشكل الشرعي القديم
        // كامل (port/name/connectedAt). الملف المختصر المستخدم في الاستغلال لا
        // يطابق normalizeClientModeConfig وبالتالي لا يصل لمسار الترحيل.
        const migratedConfig = signedClientModeConfig(config);
        fs.writeFileSync(configPath, JSON.stringify(migratedConfig, null, 2));
        clientModeConfig = migratedConfig;
        console.log('[CLIENT] Legacy client mode config migrated and signed');
      } else if (storedConfig.configVersion === 1
        && verifyWithMachineKey(config, storedConfig.sig, CLIENT_CONFIG_SIGNATURE_PURPOSE)) {
        clientModeConfig = { ...config, sig: storedConfig.sig };
      } else {
        clientModeConfig = null;
        console.warn('[CLIENT] Client mode config signature rejected');
        return null;
      }

      console.log('[CLIENT] Client mode config loaded:', clientModeConfig.serverIP);
      return clientModeConfig;
    }
  } catch (e) {
    clientModeConfig = null;
    console.warn('[CLIENT] Could not load client config:', e.message);
  }
  return null;
}

/**
 * Save client mode config
 */
function saveClientModeConfig(userDataPath, config) {
  try {
    const configPath = path.join(userDataPath, 'client-config.json');
    const normalizedConfig = normalizeClientModeConfig(config);
    if (!normalizedConfig) {
      console.warn('[CLIENT] Invalid client mode config not saved');
      return false;
    }
    const savedConfig = signedClientModeConfig(normalizedConfig);
    fs.writeFileSync(configPath, JSON.stringify(savedConfig, null, 2));
    clientModeConfig = savedConfig;
    console.log('[CLIENT] Client mode config saved');
    return true;
  } catch (e) {
    console.error('[CLIENT] Failed to save client config:', e.message);
    return false;
  }
}

/**
 * Clear client mode config — يرجّع الجهاز لوضع مستقل/سيرفر (يحذف client-config.json)
 */
function clearClientModeConfig(userDataPath) {
  try {
    const configPath = path.join(userDataPath, 'client-config.json');
    if (fs.existsSync(configPath)) {
      fs.unlinkSync(configPath);
    }
    clientModeConfig = null;
    console.log('[CLIENT] Client mode config cleared (now standalone/server)');
    return true;
  } catch (e) {
    console.error('[CLIENT] Failed to clear client config:', e.message);
    return false;
  }
}

/**
 * Check if app is in client mode
 */
function isClientMode(userDataPath) {
  if (!clientModeConfig) {
    loadClientModeConfig(userDataPath);
  }
  return clientModeConfig && clientModeConfig.mode === 'client' && clientModeConfig.serverIP;
}

// ═══════════════════════════════════════════════════════════════════
// NETWORK ROLE CONFIG (standalone vs server) — يُحفظ في userData (قابل للكتابة
// في النسخة المعبّأة، عكس .env اللي جوه asar). الربط/المنفذ للعرض والإقلاع.
// ملاحظة: السيرفر يسمع على 0.0.0.0 دايماً، فالدور (مستقل/سيرفر) للتوضيح + المنفذ.
// ═══════════════════════════════════════════════════════════════════
function loadNetworkConfig(userDataPath) {
  try {
    const p = path.join(userDataPath, 'network-config.json');
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch (e) {
    console.warn('[NETWORK] Could not load network-config.json:', e.message);
  }
  return null;
}

function saveNetworkConfig(userDataPath, cfg) {
  try {
    const p = path.join(userDataPath, 'network-config.json');
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
    console.log('[NETWORK] network-config.json saved:', cfg.role || '');
    return true;
  } catch (e) {
    console.error('[NETWORK] Failed to save network-config.json:', e.message);
    return false;
  }
}

/**
 * حالة الشبكة الموحّدة — مصدر حقيقة واحد للعرض والمنطق.
 */
function getNetworkState(userDataPath) {
  const client = loadClientModeConfig(userDataPath); // يحدّث الكاش كمان
  if (client && client.mode === 'client' && client.serverIP) {
    return {
      mode: 'client',
      serverIP: client.serverIP,
      serverPort: client.serverPort || SERVER_PORT,
      serverName: client.serverName || null,
      connectedAt: client.connectedAt || null,
      port: SERVER_PORT
    };
  }
  const net = loadNetworkConfig(userDataPath) || {};
  return {
    mode: net.role === 'server' ? 'server' : 'standalone',
    port: SERVER_PORT
  };
}

// ═══════════════════════════════════════════════════════════════════
// 🔒 عنوان الربط — أهم إصلاح أمني بالرافعة
// ═══════════════════════════════════════════════════════════════════
// السيرفر كان بيسمع على `0.0.0.0` **في كل الأوضاع**، حتى للعميل الشغال
// بجهاز واحد. يعني أي جهاز على نفس الواي-فاي (كافيه، مول، شبكة مشتركة)
// يقدر يكلّم البورت 48572 عند **كل** العملاء المستقلين. ده المُضخّم اللي
// بيخلّي أي ثغرة تانية قابلة للاستغلال من برّه الجهاز.
//
// الإصلاح: `127.0.0.1` افتراضياً، و`0.0.0.0` **بس** لما يكون الجهاز فعلاً
// بيخدم أجهزة فرعية. ⚠️ الخطورة إن التحديد ده لو غلط بيقطع الأجهزة الفرعية
// عند عميل شغال — ووثيقة S-1 حذّرت إن مصادر تحديد الدور **متشتتة**. عشان
// كده بنسأل تلات إشارات مستقلة، وأي واحدة تكفي:
//   1. متغيّر البيئة `ELOS_SERVER_MODE=network` (الطريقة القديمة)
//   2. `network-config.json` فيه `role: 'server'` (اللي الواجهة بتكتبه)
//   3. **دليل واقعي**: فيه أجهزة فرعية اتسجّلت فعلاً في `connected_clients`
//
// الإشارة التالتة هي شبكة الأمان: جهاز بيخدم فروع من غير ما يكون متظبط صح
// في 1 أو 2 (نسخة قديمة، إعداد يدوي) بيفضل شغّال زي ما هو.
// النتيجة: العملاء المستقلين (الأغلبية الساحقة) بيتقفلوا، ومحدش بيتكسر.
function hasRegisteredClients(db) {
  try {
    // قاعدة البيانات مش جاهزة = **مفيش دليل**، مش دليل نفي. بنميل ناحية
    // التشغيل زي كل حالات الفشل التانية هنا: قفل جهاز بيخدم فروع أوجع
    // بكتير من إبقاء جهاز مستقل مفتوح لدورة تشغيل واحدة.
    if (!db) return true;
    const row = db.prepare(
      "SELECT value FROM settings WHERE key = 'connected_clients' LIMIT 1"
    ).get();
    if (!row || !row.value) return false;
    const list = JSON.parse(row.value);
    return Array.isArray(list) && list.length > 0;
  } catch (_) {
    // أي خطأ (جدول مش موجود، JSON بايظ) → منقفلش، بنفضل على الآمن للتشغيل
    return true;
  }
}

/**
 * بيحدد على أنهي عنوان السيرفر يسمع.
 * @returns {{host: string, reason: string, exposed: boolean}}
 */
function resolveBindHost(userDataPath, db) {
  if (NETWORK_MODE) {
    return { host: '0.0.0.0', reason: 'ELOS_SERVER_MODE=network', exposed: true };
  }
  const net = loadNetworkConfig(userDataPath) || {};
  if (net.role === 'server') {
    return { host: '0.0.0.0', reason: "network-config.json role=server", exposed: true };
  }
  if (hasRegisteredClients(db)) {
    return { host: '0.0.0.0', reason: 'فيه أجهزة فرعية مسجّلة (connected_clients)', exposed: true };
  }
  return { host: '127.0.0.1', reason: 'مستقل — مفيش أجهزة فرعية', exposed: false };
}

/**
 * Remote login via remote server
 */
async function remoteLogin(username, password) {
  if (!clientModeConfig || !clientModeConfig.serverIP) {
    throw new Error('Client mode not configured');
  }

  const serverIP = clientModeConfig.serverIP;
  const serverPort = clientModeConfig.serverPort || 48572;
  const url = `http://${serverIP}:${serverPort}/auth/login`;

  console.log(`[CLIENT] Attempting remote login to ${serverIP}:${serverPort}`);

  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({ username, password });

    const req = http.request({
      hostname: serverIP,
      port: serverPort,
      path: '/auth/login',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      },
      timeout: 10000
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const response = JSON.parse(data);
          if (response.success && response.sessionId) {
            console.log('[CLIENT] Remote login successful');
            resolve(response);
          } else {
            console.log('[CLIENT] Remote login failed:', response.error);
            reject(new Error(response.error || '\u0641\u0634\u0644 \u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062f\u062e\u0648\u0644'));
          }
        } catch (e) {
          reject(new Error('\u0627\u0633\u062a\u062c\u0627\u0628\u0629 \u063a\u064a\u0631 \u0635\u0627\u0644\u062d\u0629 \u0645\u0646 \u0627\u0644\u0633\u064a\u0631\u0641\u0631'));
        }
      });
    });

    req.on('error', (e) => {
      console.error('[CLIENT] Remote login error:', e.message);
      reject(new Error('\u0641\u0634\u0644 \u0627\u0644\u0627\u062a\u0635\u0627\u0644 \u0628\u0627\u0644\u0633\u064a\u0631\u0641\u0631: ' + e.message));
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('\u0627\u0646\u062a\u0647\u062a \u0645\u0647\u0644\u0629 \u0627\u0644\u0627\u062a\u0635\u0627\u0644 \u0628\u0627\u0644\u0633\u064a\u0631\u0641\u0631'));
    });

    req.write(postData);
    req.end();
  });
}

module.exports = {
  NETWORK_MODE,
  SERVER_HOST,
  SERVER_PORT,
  getLocalIPAddresses,
  loadClientModeConfig,
  saveClientModeConfig,
  clearClientModeConfig,
  isClientMode,
  loadNetworkConfig,
  saveNetworkConfig,
  getNetworkState,
  remoteLogin,
  resolveBindHost,
  hasRegisteredClients
};

