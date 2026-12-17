'use strict';

/**
 * جدار حماية ويندوز لمنفذ LAN — فحص وفتح عبر netsh.
 *
 * الشاشة تسأل `getFirewallStatus` فتُظهر تحذيرًا وزرًّا، والزر ينادي
 * `openFirewallPort`. على غير ويندوز: `supported:false` فتُخفى
 * الصفّ (لا ادّعاء). الفتح يحتاج صلاحية مدير؛ فشله يُقال كما هو مع
 * الأمر اليدوي، لا نجاح وهمي.
 */

const { execFile } = require('node:child_process');

const RULE_NAME = 'Temo LAN';

function runDefault(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        code: err && Number.isInteger(err.code) ? err.code : (err ? 1 : 0),
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? String(err.message || err) : null,
      });
    });
  });
}

function createFirewall({ platform = process.platform, run = runDefault, port = 48572 } = {}) {
  async function status() {
    if (platform !== 'win32') return { supported: false, exists: false, port };
    const out = await run('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${RULE_NAME}`]);
    const exists = out.code === 0 && /Enabled:\s*Yes/i.test(out.stdout);
    return { supported: true, exists, port };
  }

  async function open() {
    if (platform !== 'win32') {
      return { success: false, supported: false, error: 'فتح جدار الحماية تلقائيًّا متاح على ويندوز فقط' };
    }
    const before = await status();
    if (before.exists) return { success: true, exists: true, port };
    const out = await run('netsh', [
      'advfirewall', 'firewall', 'add', 'rule',
      `name=${RULE_NAME}`, 'dir=in', 'action=allow', 'protocol=TCP',
      `localport=${port}-${port + 9}`, 'profile=private',
    ]);
    if (out.code !== 0) {
      return {
        success: false,
        port,
        error: 'تعذّر فتح المنفذ — شغّل البرنامج كمدير أو أضف قاعدة واردة TCP '
          + `${port}-${port + 9} يدويًّا من جدار حماية ويندوز`,
      };
    }
    const after = await status();
    return after.exists
      ? { success: true, exists: true, port }
      : { success: false, port, error: 'أُضيفت القاعدة لكن الفحص لا يراها مفعّلة' };
  }

  return { status, open, RULE_NAME };
}

module.exports = { createFirewall, RULE_NAME };
