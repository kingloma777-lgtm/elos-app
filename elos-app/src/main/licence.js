'use strict';

/**
 * تركيب عميل الترخيص مرة واحدة، وربطه بما يحتاجه.
 *
 * ثلاثة أشياء تُقرَّر هنا، ولا تُقرَّر في مكان آخر:
 *
 *   ١. من أين يُسأل: `config/licence.json`، ويُتجاوز بـ ELOS_LICENCE_URL.
 *      العنوان إعداد لا كود، حتى يشير نفس البناء إلى نسخة محلية أثناء
 *      التطوير وإلى المضيف المنشور في الميدان.
 *
 *   ٢. بمن يثق: `loadKeySet()` بلا وسائط — أي الإنتاج وحده. لا شيء هنا
 *      يقرأ المفتاح من البيئة ولا من الشبكة.
 *
 *   ٣. أي ساعة: بصمة الساعة، لا ساعة النظام، حتى لا يمدّ التراجع الزمني
 *      ترخيصًا.
 */

const fs = require('node:fs');
const path = require('node:path');

const { createLicenceClient } = require('../backend/licence-client');
const { createClockMark } = require('../backend/clock');
const { loadKeySet } = require('../backend/trust');
const { deviceIdentity } = require('../backend/device-id');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config', 'licence.json');

function readConfig() {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (_err) {
    file = {};
  }
  return {
    baseUrl: process.env.ELOS_LICENCE_URL || file.baseUrl || 'https://inseka.net',
    timeoutMs: Number(file.timeoutMs) > 0 ? Number(file.timeoutMs) : 8000,
  };
}

/**
 * @param {{app: object, dataDir: string, transport?: Function}} deps
 */
function createLicence({ app, dataDir, transport }) {
  const cfg = readConfig();
  const clock = createClockMark({ app });

  // مجموعة الثقة تُحمَّل مرة واحدة عند الإقلاع. لو كان الملف مفقودًا فهذا
  // عيب بناء، ويُرمى — لكنه لا يوقف البيع: العميل بلا مفاتيح لا يتحقق من
  // شيء، فيرجع إلى `no-payload`، والدرج يفتح.
  const trust = loadKeySet();

  const client = createLicenceClient({
    app,
    baseUrl: cfg.baseUrl,
    trust,
    clock,
    transport,
    timeoutMs: cfg.timeoutMs,
  });

  /** الهوية الحالية: رقم التنصيب، والبصمة، والدليل. */
  function identity() {
    return deviceIdentity({ dataDir });
  }

  return { client, clock, trust, identity, baseUrl: cfg.baseUrl };
}

module.exports = { createLicence, CONFIG_PATH };
