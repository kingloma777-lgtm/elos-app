'use strict';

/**
 * خادم الشبكة المحلية — HTTP داخل العملية الرئيسية، بلا مكتبة وبلا إطار.
 *
 * ══════════════════════════════════════════════════════════════════
 * لماذا خادم أصلًا، ولماذا يعيد استخدام `handle()`
 * ══════════════════════════════════════════════════════════════════
 *
 * الجهاز الفرعي يحتاج نفس منطق الأعمال: نفس البيع، ونفس المرتجع، ونفس
 * أرقام الفواتير. وأسهل طريقة لضمان «نفس» هي ألّا يُكتب المنطق مرتين:
 * الخادم يبني طلبًا بالشكل الذي يقرأه `createElosDb()` ويُمرّره إلى نفس
 * الدالة التي يخدم بها بروتوكول `elos-db://` المحلي.
 *
 * فلا تُوجد «نسخة شبكية» من البيع. توجد دالة واحدة، ومدخلان: بروتوكول
 * داخلي، ومنفذ على الشبكة المحلية. أي إصلاح في البيع يصل إلى الاثنين
 * لأنهما الاثنان نفس السطر.
 *
 * ══════════════════════════════════════════════════════════════════
 * لماذا لا يُستمع على 0.0.0.0
 * ══════════════════════════════════════════════════════════════════
 *
 * `0.0.0.0` يعني كل واجهة: الشبكة المحلية، وشبكة الواي فاي العامة، ونفق
 * VPN، وأي واجهة افتراضية. برنامج كاشير لا يخدم إلا المحل. لذلك نستمع على
 * عناوين IPv4 الخاصة **المحددة** التي نجدها، واحدًا واحدًا. وإن لم نجد
 * عنوانًا خاصًا لا نستمع إطلاقًا ونقول السبب — لا نتراجع إلى `0.0.0.0`
 * لأن التراجع الصامت هو كيف يصير خادم محلٍّ خادمَ إنترنت.
 *
 * ══════════════════════════════════════════════════════════════════
 * الحدود
 * ══════════════════════════════════════════════════════════════════
 *
 *   · الجسم: 256KB. أكبر من أي طلب شرعي، وأصغر من أن يستهلك ذاكرة الجهاز.
 *   · التزامن: 8 طلبات. الزائد يُرفض بـ503 صريح لا يُصفّ في طابور لا نهاية له.
 *   · المهل: رؤوس 10s، طلب 15s. جلسة تفتح ولا ترسل لا تُحتجز للأبد.
 *   · الأفعال: GET/POST/PUT/PATCH/DELETE — مسارات الأعمال الديناميكية
 *     (`users/:id` PUT، `stocktakes/:id` DELETE...) تحتاجها، وحصرها
 *     بـGET/POST كان يكسر العميل في أول تعديل.
 */

const http = require('node:http');
const os = require('node:os');

/** نسخة البروتوكول. يتغيّر الشكل ⇒ يتغيّر الرقم، والعميل القديم يُرفض صراحةً. */
const PROTOCOL = 1;

/** سقف الجسم. */
const MAX_BODY = 256 * 1024;

/** سقف التزامن. */
const MAX_CONCURRENT = 8;

/** عدد المنافذ التي نجرّبها قبل أن نستسلم — 48572..48581. */
const PORT_RANGE = 10;

/** بادئة مسارات الشبكة المحلية: كل ما يخدمه هذا الخادم يقع تحت `/lan/`. */
const PREFIX = 'lan';

const VERSION = (() => {
  try { return require('../../package.json').version || ''; } catch (_err) { return ''; }
})();

/**
 * عناوين IPv4 الخاصة بهذا الجهاز — بلا loopback وبلا link-local.
 * `169.254.x.x` ليست شبكة محل: هي «لم أجد عنوانًا»، فلا تُخدم.
 */
function privateAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      const [o1, o2] = a.address.split('.').map(Number);
      const isPrivate = o1 === 10
        || (o1 === 172 && o2 >= 16 && o2 <= 31)
        || (o1 === 192 && o2 === 168);
      if (!isPrivate) continue;
      out.push({ name, address: a.address, netmask: a.netmask });
    }
  }
  // ترتيب ثابت: الشاشة والتشخيص يجب أن يقرآ نفس القائمة في كل مرة.
  return out.sort((a, b) => a.address.localeCompare(b.address));
}

/** جسم JSON صغير موحّد لهذا الخادم. */
function reply(res, status, value, extraHeaders) {
  const body = JSON.stringify(value === undefined ? null : value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-elos-lan': String(PROTOCOL),
    ...(extraHeaders || {}),
  });
  res.end(body);
}

/**
 * يحوّل مسار HTTP إلى مسار `elos-db`.
 *
 * الشكل: `/<prefix>/<route>` حيث `<route>` هو نفسه ما بعد `elos-db://`.
 * الرفض هنا لا في المعالج: مسار فيه `..` أو محرف غريب لا يُمرَّر إلى طبقة
 * أعلى، ولو كانت طبقة أعلى سترفضه.
 */
function routeOf(pathname) {
  const prefix = `/${PREFIX}/`;
  if (!pathname.startsWith(prefix)) return null;
  const route = pathname.slice(prefix.length).replace(/\/+$/, '');
  if (!route) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(route)) return null;
  return route;
}

/**
 * @param {object} deps
 * @param {(req: object) => Promise<Response>} deps.handle  معالج `elos-db` نفسه
 * @param {object} [deps.guard]    مُصادِق الطلبات (P3) — إلزامي إلا للاختبار
 * @param {(body: string, ip: string) => object} [deps.pair]  معالج الاقتران
 * @param {string} [deps.mode]     الوضع الحالي — يُعلَن في `/lan/health`
 * @param {number} [deps.port]     أول منفذ نجرّبه
 * @param {string[]} [deps.bind]   عناوين محدّدة؛ الافتراضي: كل عنوان خاص
 * @param {(line: string) => void} [deps.log]
 */
function createLanServer({
  handle,
  guard,
  pair,
  requestLog,
  mode = 'host',
  port,
  bind,
  maxBody = MAX_BODY,
  maxConcurrent = MAX_CONCURRENT,
  // لا خادم بلا مُصادِق. الترخيص الصريح هذا للاختبار وحده: خادم يخدم
  // بيانات محل بلا توكن هو أسوأ ما يمكن أن يُشحن صامتًا، والافتراض يجب
  // أن يكون الرفض لا الفتح. المرحلة P3 تُمرّر المُصادِق، ويبقى هذا العلم
  // في الاختبارات وحدها.
  allowUnauthenticated = false,
  log,
} = {}) {
  if (typeof handle !== 'function') {
    throw new TypeError('createLanServer يحتاج handle — نفس دالة elos-db');
  }

  const basePort = Number.isInteger(port) ? port : 48572;
  const say = typeof log === 'function' ? log : () => {};

  let servers = [];        // [{ server, address }]
  const sockets = new Set(); // مقابس مفتوحة — تُغلق قسرًا عند الإيقاف
  let active = 0;          // الطلبات الجارية الآن
  let listeningPort = null;
  let startedAt = null;
  let stopped = true;
  let lastError = null;

  /** يجيب الطلب الواحد بعد أن صار جسمه نصًّا. */
  async function serve(req, res, route, body, device) {
    const url = new URL(req.url, `http://${req.headers.host || 'lan'}`);
    const headers = new Map();
    for (const [k, v] of Object.entries(req.headers)) {
      headers.set(k.toLowerCase(), Array.isArray(v) ? v.join(', ') : v);
    }

    // ── الاقتران: الباب الوحيد المفتوح، ومحدود بالمعدّل ──
    // `api/network/register-client` اسم البائع لنفس الباب (PIN).
    if (guard && (route === 'pair' || route === 'api/network/register-client')) {
      const ip = req.socket.remoteAddress || '?';
      if (!guard.pairAllowed(ip, Date.now())) {
        reply(res, 429, { error: 'محاولات اقتران كثيرة', code: 'PAIR_RATE_LIMITED' }, { 'retry-after': '60' });
        return;
      }
      if (typeof pair !== 'function') {
        reply(res, 501, { error: 'الاقتران غير مهيّأ', code: 'PAIR_NOT_CONFIGURED' });
        return;
      }
      let out;
      try { out = pair(body, ip) || {}; } catch (err) {
        say(`[lan] pair ⇒ ${err && err.message ? err.message : err}`);
        reply(res, 500, { error: 'خطأ داخلي', code: 'INTERNAL' });
        return;
      }
      reply(res, out.status || 200, out.value === undefined ? null : out.value);
      return;
    }

    // ── منع التكرار: قصد قبل التنفيذ (P5) ──
    // مفتاح التكرار يصل من العميل. بلا سجل: لا حماية. ووجود السجل لا يغيّر
    // شيئًا للطلبات التي لا تحمل مفتاحًا (كل القراءات).
    const idemKey = headers.get('x-elos-idempotency-key');
    const mutating = req.method !== 'GET' && req.method !== 'HEAD';
    let scopedKey = null;
    if (requestLog && mutating && idemKey) {
      const verdict = requestLog.begin({
        key: idemKey, route, body, method: req.method,
        deviceId: device ? device.deviceId : null,
        sessionId: headers.get('x-session-id'),
      });
      scopedKey = verdict.scopedKey || idemKey;
      if (verdict.state === 'replay') {
        res.writeHead(verdict.status, {
          'content-type': 'application/json; charset=utf-8',
          'x-elos-idempotent': 'replay',
          'content-length': Buffer.byteLength(verdict.response),
        });
        res.end(verdict.response);
        return;
      }
      if (verdict.state === 'conflict') {
        reply(res, 409, {
          error: 'نفس مفتاح التكرار بجسم مختلف',
          code: 'IDEMPOTENCY_CONFLICT',
        }, { 'x-elos-idempotent': 'conflict' });
        return;
      }
      if (verdict.state === 'inflight') {
        // نتيجة غير معروفة: لا نُنفّذ. التنفيذ قد يبيع مرتين.
        reply(res, 409, {
          error: 'محاولة سابقة لم تكتمل نتيجتها — راجع الفاتورة قبل الإعادة',
          code: 'IDEMPOTENCY_INFLIGHT',
        }, { 'x-elos-idempotent': 'inflight' });
        return;
      }
    }

    let response;
    try {
      response = await handle({
        url: `elos-db://${route}${url.search}`,
        method: req.method,
        headers,
        text: async () => body,
      });
    } catch (err) {
      // استثناء المعالج: لا نتيجة معروفة ولا كتابة مؤكدة — تحرير
      // الحجز وإلا بقيت المحاولة inflight للأبد. (إن كتب المعالج ثم
      // رمى، فهذا هو الخطر المعروف الموثّق؛ الحجز العالق أسوأ.)
      if (requestLog && scopedKey) {
        try { requestLog.abandon(scopedKey); } catch (_e) { /* سجل */ }
      }
      throw err;
    }

    const out = {};
    if (response && response.headers) {
      for (const [k, v] of response.headers) {
        // `content-length` يُحسب هنا من الجسم الفعلي؛ تمريره قد يخالف.
        if (k.toLowerCase() === 'content-length') continue;
        out[k] = v;
      }
    }
    const text = await response.text();
    // نُكمل السجل **قبل** إرسال الردّ: لو انقطع الاتصال بعد الإرسال وقبل
    // التسجيل، صار الطلب «غير معروف» عند العميل ومُسجَّلًا عندنا — وهو
    // الترتيب الآمن. و5xx لا يُسجَّل: لا شيء وقع، فليُعَد.
    if (requestLog && scopedKey) {
      const status = response.status || 200;
      if (status < 500) requestLog.complete({ key: scopedKey, status, response: text });
      else requestLog.abandon(scopedKey);
    }
    res.writeHead(response.status || 200, {
      ...out,
      'content-length': Buffer.byteLength(text),
      'x-elos-lan': String(PROTOCOL),
    });
    res.end(text);
  }

  function onRequest(req, res) {
    if (stopped) {
      reply(res, 503, { error: 'الخدمة متوقفة', code: 'STOPPED' });
      return;
    }

    // ── الأفعال: GET وPOST وحدهما ──
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      reply(res, 405, { error: 'فعل غير مسموح', code: 'METHOD_NOT_ALLOWED' },
        { allow: 'GET, POST, PUT, PATCH, DELETE' });
      return;
    }

    let pathname;
    try {
      pathname = new URL(req.url, `http://${req.headers.host || 'lan'}`).pathname;
    } catch (_err) {
      reply(res, 400, { error: 'مسار غير صالح', code: 'BAD_PATH' });
      return;
    }

    // ── الفحص الصحي: قبل التزامن وقبل الجسم، ولا يحتاج جلسة ──
    if (pathname === `/${PREFIX}/health`) {
      // بلا مصادقة ⇒ أقصى حدّ: لا عناوين ولا منفذ ولا زمن تشغيل ولا
      // نشاط — طوبولوجيا المضيف لا تُهدى لأي متصل بالشبكة.
      reply(res, 200, {
        ok: true,
        service: 'elos-lan',
        protocol: PROTOCOL,
        mode,
        version: VERSION,
      });
      return;
    }

    // أسماء البائع على الجذر (`http://host:48572/api/network/ping`):
    // ping/client-info قراءة عامة مقتضبة، وregister-client باب PIN.
    // ما عداها تحت /lan/ وحده وبمصادقة الجهاز.
    const alias = /^\/api\/network\/(ping|client-info|register-client)$/.exec(pathname);
    const route = alias ? `api/network/${alias[1]}` : routeOf(pathname);
    if (!route) {
      reply(res, 404, { error: `مسار غير معروف: ${pathname}`, code: 'UNKNOWN_PATH' });
      return;
    }

    // ── المصادقة قبل أي عمل: جهاز ∩ مستخدم ──
    // `pair` وحده يمرّ بلا توكن لأنه هو من يُنشئه (ويُحدّ بالمعدّل أدناه).
    const publicAlias = (route === 'api/network/ping' || route === 'api/network/client-info')
      && req.method === 'GET';
    let device = null;
    if (guard && route !== 'pair' && route !== 'api/network/register-client' && !publicAlias) {
      const verdict = guard.verify(req.headers, { method: req.method, route },
        req.socket.remoteAddress || null);
      device = verdict.device || null;
      if (!verdict.ok) {
        reply(res, verdict.status || 401, {
          error: verdict.message || 'غير مصرَّح',
          code: verdict.code || 'UNAUTHORIZED',
        }, verdict['retry-after'] ? { 'retry-after': verdict['retry-after'] } : undefined);
        return;
      }
    }

    // ── سقف التزامن: رفض صريح لا طابور بلا نهاية ──
    if (active >= maxConcurrent) {
      reply(res, 503, { error: 'الخادم مشغول', code: 'BUSY', active, max: maxConcurrent }, { 'retry-after': '1' });
      return;
    }

    active += 1;
    let done = false;
    const release = () => { if (!done) { done = true; active -= 1; } };

    // ── سقف الجسم: نتوقف عند التجاوز لا بعده ──
    const chunks = [];
    let size = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > maxBody) {
        aborted = true;
        release();
        // نردّ ثم **نُصرّف** ما تبقّى بدل أن نقطع المقبس: القطع الفوري يُرسل
        // RST قبل أن يصل الردّ، فيرى العميل «فشل اتصال» لا «413». والتصريف
        // بلا تخزين، ومهل الطلب (15s) تقطع المسرف.
        reply(res, 413, { error: `الجسم أكبر من ${maxBody} بايت`, code: 'PAYLOAD_TOO_LARGE', maxBody },
          { connection: 'close' });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('aborted', () => { release(); });

    req.on('end', () => {
      if (aborted) return;
      const body = Buffer.concat(chunks).toString('utf8');
      serve(req, res, route, body, device)
        .catch((err) => {
          // استثناء غير متوقَّع من طبقة أدنى: 500 صريح، ولا كشف لتفاصيل داخلية.
          say(`[lan] ${route} ⇒ ${err && err.message ? err.message : err}`);
          if (!res.headersSent) {
            reply(res, 500, { error: 'خطأ داخلي', code: 'INTERNAL' });
          } else {
            res.end();
          }
        })
        .finally(release);
    });

    req.on('error', () => { release(); });
  }

  function makeServer(address) {
    const server = http.createServer(onRequest);
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    server.keepAliveTimeout = 5000;
    server.maxHeadersCount = 64;
    // المقابس المفتوحة تُتتبَّع: `server.close()` وحده ينتظر انتهاء كل
    // اتصال، واتصال keep-alive من عميل ساكن يجعل الإيقاف ينتظر إلى الأبد.
    // الإيقاف يجب أن يكون فوريًا — التطبيق يُغلق، لا يُفاوض.
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    return { server, address };
  }

  function listenOne(server, address, tryPort) {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      // `address` محدّد دائمًا — لا `0.0.0.0` ولا `::`.
      server.listen({ port: tryPort, address, exclusive: true });
    });
  }

  async function closeAll() {
    const list = servers;
    servers = [];
    // ترتيب مقصود: نطلب الإغلاق، ثم نقطع المقابس الساكنة، ثم ننتظر.
    // لو انتظرنا الإغلاق أولًا لانتظرنا keep-alive إلى الأبد.
    const closed = Promise.all(list.map(({ server }) => new Promise((resolve) => {
      try { server.close(() => resolve()); } catch (_err) { resolve(); }
    })));
    for (const socket of sockets) {
      try { socket.destroy(); } catch (_err) { /* مغلق */ }
    }
    sockets.clear();
    await closed;
  }

  /**
   * الإقلاع. يجرّب المنافذ بالتسلسل، ويستمع على **كل** عنوان خاص في وقت
   * واحد: إن فشل عنوان واحد فشل المنفذ كله وانتقلنا إلى التالي — فلا يعمل
   * الخادم نصف عمل.
   */
  async function start() {
    if (!stopped) return { ok: true, port: listeningPort, addresses: servers.map((s) => s.address) };

    // الرفض قبل فتح أي مقبس: لا منفذ يُفتح ثم يُغلق.
    if (!guard && !allowUnauthenticated) {
      lastError = {
        code: 'NO_GUARD',
        message: 'لا خادم بلا مُصادِق — مرّر guard، أو allowUnauthenticated للاختبار وحده',
      };
      say(`[lan] ${lastError.message}`);
      return { ok: false, ...lastError };
    }

    const targets = Array.isArray(bind) && bind.length ? bind : privateAddresses().map((a) => a.address);
    if (!targets.length) {
      lastError = { code: 'NO_LAN_ADDRESS', message: 'لا يوجد عنوان IPv4 خاص على هذا الجهاز — لا شبكة محل' };
      say(`[lan] ${lastError.message}`);
      return { ok: false, ...lastError };
    }

    for (let i = 0; i < PORT_RANGE; i += 1) {
      const tryPort = basePort + i;
      const built = targets.map((address) => makeServer(address));
      try {
        for (const { server, address } of built) {
          await listenOne(server, address, tryPort);
        }
        servers = built;
        listeningPort = tryPort;
        startedAt = Date.now();
        stopped = false;
        lastError = null;
        say(`[lan] يستمع على ${targets.join(', ')}:${tryPort}`);
        return { ok: true, port: tryPort, addresses: targets.slice() };
      } catch (err) {
        await Promise.all(built.map(({ server }) => new Promise((resolve) => {
          try { server.close(() => resolve()); } catch (_e) { resolve(); }
        })));
        // منفذ مشغول ⇒ جرّب التالي. عنوان غير موجود ⇒ لا فائدة من تكرار المحاولة.
        if (err && err.code === 'EADDRNOTAVAIL') {
          lastError = { code: 'ADDRESS_UNAVAILABLE', message: `العنوان غير متاح: ${err.address || '?'}` };
          say(`[lan] ${lastError.message}`);
          return { ok: false, ...lastError };
        }
        if (err && err.code !== 'EADDRINUSE') {
          lastError = { code: 'BIND_FAILED', message: err && err.message ? err.message : String(err) };
          say(`[lan] فشل الاستماع: ${lastError.message}`);
          return { ok: false, ...lastError };
        }
      }
    }

    lastError = {
      code: 'NO_PORT',
      message: `كل المنافذ ${basePort}..${basePort + PORT_RANGE - 1} مشغولة`,
    };
    say(`[lan] ${lastError.message}`);
    return { ok: false, ...lastError };
  }

  async function stop() {
    stopped = true;
    await closeAll();
    listeningPort = null;
    startedAt = null;
    return { ok: true };
  }

  function status() {
    return {
      running: !stopped && servers.length > 0,
      port: listeningPort,
      addresses: servers.map((s) => s.address),
      active,
      maxConcurrent,
      maxBody,
      protocol: PROTOCOL,
      startedAt: startedAt ? new Date(startedAt).toISOString() : null,
      lastError,
    };
  }

  return { start, stop, status, onRequest };
}

module.exports = {
  createLanServer,
  privateAddresses,
  routeOf,
  PROTOCOL,
  MAX_BODY,
  MAX_CONCURRENT,
  PORT_RANGE,
  PREFIX,
};
