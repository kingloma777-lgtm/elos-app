'use strict';

/**
 * الشبكة المحلية — الواجهة الوحيدة التي تراها بقية العملية الرئيسية.
 *
 * `main.js` لا يعرف خادمًا ولا منفذًا ولا عنوانًا: يسأل هذه الوحدة «ابدأ»
 * فتجيب بنتيجة صريحة. و`device-mode` هي من تقرّر إن كان هذا الجهاز مضيفًا؛
 * الوحدة لا تُقلع على أي وضع آخر، ولا تُقلع صامتةً على وضع غير معروف.
 *
 * السبب في الفصل: الخادم ملف يُختبَر وحده (بلا Electron)، والقرار ملف آخر
 * يُختبَر وحده. لو دُمجا لاحتاج كل اختبار منفذًا حقيقيًا.
 */

const { createLanServer, privateAddresses, PROTOCOL, MAX_BODY } = require('./server');

/**
 * @param {object} deps
 * @param {(req: object) => Promise<Response>} deps.handle
 * @param {{current: () => {mode: string}}} deps.deviceMode
 * @param {object} [deps.guard]   مُصادِق الطلبات (P3) — إلزامي في المنتج
 * @param {Function} [deps.pair]  معالج الاقتران
 * @param {(line: string) => void} [deps.log]
 * @param {number} [deps.port]
 * @param {string[]} [deps.bind]  عناوين محدّدة — للاختبار وللإعداد اليدوي
 */
function createLan({ handle, deviceMode, guard, pair, requestLog, log, port, bind, allowUnauthenticated = false }) {
  const say = typeof log === 'function' ? log : () => {};
  const server = createLanServer({
    handle, mode: 'host', port, bind, guard, pair, requestLog, allowUnauthenticated, log: say,
  });

  /**
   * الإقلاع حسب الوضع. لا يُقلع إلا على `host`.
   *
   * `standalone` لا يخدم الشبكة: جهاز واحد، وقاعدته له. و`client` لا يخدمها
   * بالتعريف — هو يسأل ولا يُسأل. وإقلاع الخادم على هذين الوضعين كان سيجعل
   * كل جهاز في المحل قادرًا على أن يُجاب من غيره، وهو عكس التصميم.
   */
  async function start() {
    const state = deviceMode.current();
    if (state.mode !== 'host') {
      return { ok: false, code: 'NOT_HOST', mode: state.mode, message: 'الخادم يعمل في وضع المضيف وحده' };
    }
    return server.start();
  }

  return {
    start,
    stop: server.stop,
    status: server.status,
    /** للاختبار والتشخيص: نفس الدالة التي يخدم بها المنفذ. */
    handler: server.onRequest,
    addresses: privateAddresses,
    protocol: PROTOCOL,
    maxBody: MAX_BODY,
  };
}

module.exports = { createLan, privateAddresses, PROTOCOL, MAX_BODY };
