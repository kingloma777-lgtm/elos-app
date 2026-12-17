'use strict';

/**
 * تركيب المحدّث مرة واحدة: إعداد من `config/update.json`، ثقة من
 * مجموعة مفاتيح الإنتاج المحمولة نفسها، وحالة تحت مجلد البيانات.
 * الفحص دوري وغير حاجب؛ التنزيل والتثبيت فعلان صريحان من مدير
 * (مسارات elos-db) — لا تثبيت صامتًا أبدًا.
 */

const fs = require('node:fs');
const path = require('node:path');

const { createUpdater } = require('../backend/updater');
const { loadKeySet } = require('../backend/trust');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config', 'update.json');
const DEFAULT_CHECK_MS = 6 * 60 * 60 * 1000;

function readConfig() {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch (_e) { file = {}; }
  return {
    baseUrl: process.env.ELOS_UPDATE_URL || file.baseUrl || 'https://inseka.net',
    channel: process.env.ELOS_UPDATE_CHANNEL || file.channel || 'stable',
    manifestPath: file.manifestPath || '/api/update/manifest',
    checkMs: Number(file.checkMs) > 0 ? Number(file.checkMs) : DEFAULT_CHECK_MS,
  };
}

function createAppUpdater({ dataDir, currentVersion, trust, transport, config }) {
  const cfg = { ...readConfig(), ...(config || {}) };
  const updater = createUpdater({
    dataDir,
    currentVersion,
    trust: trust || loadKeySet(),
    baseUrl: cfg.baseUrl,
    channel: cfg.channel,
    manifestPath: cfg.manifestPath,
    transport,
  });

  /** فحص إقلاع + دوري، غير حاجب ولا يرمي. */
  function startChecks({ onResult = null, onError = null } = {}) {
    let inFlight = null;
    const tick = () => {
      if (inFlight) return inFlight;
      inFlight = updater.check()
        .then((out) => { if (onResult) onResult(out); return out; })
        .catch((err) => { if (onError) onError(err); return null; })
        .finally(() => { inFlight = null; });
      return inFlight;
    };
    tick();
    const timer = setInterval(tick, cfg.checkMs);
    if (timer.unref) timer.unref();
    return { tick, stop: () => clearInterval(timer) };
  }

  return { ...updater, startChecks, channel: cfg.channel, baseUrl: cfg.baseUrl };
}

module.exports = { createAppUpdater, readConfig, CONFIG_PATH, DEFAULT_CHECK_MS };
