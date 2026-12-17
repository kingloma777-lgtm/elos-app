'use strict';
/**
 * جلب HTTP مباشر لحركة الشبكة المحلية — بلا بروكسي وبلا تجميع مقابس.
 *
 * `fetch` العالمي يحترم بروكسي البيئة في بيئات كثيرة (NODE_USE_ENV_PROXY
 * أو إعداد نظام): طلب لمضيف المحل قد يخرج لبروكسي خارجي أو يعلّق مئات
 * المقابس عند مسح الاكتشاف. حركة LAN محلية بحكم التعريف، فتذهب
 * بـ`http.request` مباشرة إلى العنوان الخاص، ومقبسها يُغلق مع الرد.
 */
const http = require('node:http');
const https = require('node:https');

function lanFetch(url, opts = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(url); } catch (err) { reject(err); return; }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: opts.method || 'GET',
      headers: opts.headers || {},
      agent: false,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          headers: {
            get: (name) => {
              const v = res.headers[String(name).toLowerCase()];
              return Array.isArray(v) ? v.join(', ') : (v || null);
            },
          },
          text: async () => text,
          json: async () => JSON.parse(text),
        });
      });
    });
    req.on('error', reject);
    if (opts.signal) {
      if (opts.signal.aborted) { req.destroy(new Error('aborted')); return; }
      opts.signal.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
    }
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

module.exports = { lanFetch };
