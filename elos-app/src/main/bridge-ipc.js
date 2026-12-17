'use strict';

/**
 * قنوات جسر authBridge — تنفيذ حقيقي لكل دالة تناديها الشاشات.
 *
 * كانت ثماني دوال بدائل صامتة وسبع دوال شبكة غير معرّضة أصلًا،
 * فأزرار الإعدادات/الترخيص/النسخ/الدرج تموت أو تكذب. هنا كل قناة
 * تصل لتنفيذها: خدمة LAN، حوار نظام، فحص تحديث، مسح كاش الجلسة،
 * استعادة معلّقة. الاعتماديات محقونة فتُختبَر بلا Electron.
 */

const path = require('node:path');
const { checkAppUpdate } = require('../net/update');
const { stageRestore } = require('./restore-pending');
const backupArchive = require('./backup-archive');

const BRIDGE_CHANNELS = Object.freeze({
  deviceCheckin: 'auth:device-checkin',
  checkAppUpdate: 'app:check-update',
  saveClientConfig: 'network:save-client-config',
  getNetworkState: 'network:get-state',
  setNetworkRole: 'network:set-role',
  clearClientConfig: 'network:clear-client-config',
  getClientConfig: 'network:get-client-config',
  getFirewallStatus: 'network:get-firewall-status',
  openFirewallPort: 'network:open-firewall-port',
  clearAppCache: 'app:clear-cache',
  showBackupSaveDialog: 'backup:save-dialog',
  showRestoreBackupDialog: 'backup:restore-dialog',
  panelOpen: 'held:panel-open',
});

/**
 * @param {object} deps
 * @param {{handle: Function}} deps.ipcMain
 * @param {object} deps.lan          خدمة LAN (src/net/service.js)
 * @param {object} [deps.dialog]     Electron dialog
 * @param {Function} [deps.getWindow] (event) => BrowserWindow|null
 * @param {object} [deps.session]    Electron session (لكاش)
 * @param {Function} [deps.getVersion]
 * @param {string} deps.dataDir
 * @param {Function} [deps.relaunch] إعادة تشغيل بعد تجهيز الاستعادة
 * @param {Function} [deps.heldWarm] تسخين قائمة المعلّقة عند فتح اللوحة
 * @param {Function} [deps.fetchImpl] لفحص التحديث في الاختبار
 * @param {boolean} [deps.backupDialogs] false حين يسجّل main قناتي
 *   النسخ بنفسه بحارس جلسة/مدير/فرع رئيسي — لا تسجيل مزدوج لقناة.
 */
function registerBridgeIpc(deps) {
  const {
    ipcMain, lan, dialog, getWindow, session, getVersion, dataDir,
    relaunch, heldWarm, fetchImpl, backupDialogs = true,
  } = deps || {};
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    throw new TypeError('registerBridgeIpc: ipcMain.handle مطلوب');
  }
  if (!lan) throw new TypeError('registerBridgeIpc: خدمة LAN مطلوبة');
  const winOf = (event) => (typeof getWindow === 'function' ? getWindow(event) : null) || undefined;
  const guard = (fn) => async (event, payload) => {
    try {
      return await fn(event, payload || {});
    } catch (err) {
      return { success: false, ok: false, error: err && err.message ? err.message : String(err) };
    }
  };

  ipcMain.handle(BRIDGE_CHANNELS.deviceCheckin, guard(() => lan.checkin()));
  ipcMain.handle(BRIDGE_CHANNELS.checkAppUpdate, guard(() => checkAppUpdate({
    current: typeof getVersion === 'function' ? getVersion() : null,
    fetchImpl,
  })));
  ipcMain.handle(BRIDGE_CHANNELS.saveClientConfig, guard((_e, cfg) => lan.saveClientConfig(cfg)));
  ipcMain.handle(BRIDGE_CHANNELS.getNetworkState, guard(() => lan.networkState()));
  ipcMain.handle(BRIDGE_CHANNELS.setNetworkRole, guard((_e, payload) => (
    typeof payload === 'string'
      ? lan.setNetworkRole(payload)
      : lan.setNetworkRole(payload.role || payload.mode, payload)
  )));
  ipcMain.handle(BRIDGE_CHANNELS.clearClientConfig, guard(() => lan.clearClientConfig()));
  ipcMain.handle(BRIDGE_CHANNELS.getClientConfig, guard(() => lan.getClientConfig()));
  ipcMain.handle(BRIDGE_CHANNELS.getFirewallStatus, guard(() => lan.firewallStatus()));
  ipcMain.handle(BRIDGE_CHANNELS.openFirewallPort, guard(() => lan.openFirewallPort()));

  ipcMain.handle(BRIDGE_CHANNELS.clearAppCache, guard(async () => {
    if (!session || typeof session.clearCache !== 'function') {
      return { ok: false, error: 'مسح الكاش غير متاح في هذه البيئة' };
    }
    let before = 0;
    try { before = await session.getCacheSize(); } catch (_e) { /* قياس اختياري */ }
    await session.clearCache();
    if (typeof session.clearCodeCaches === 'function') {
      try { await session.clearCodeCaches({}); } catch (_e) { /* كاش كود اختياري */ }
    }
    let after = 0;
    try { after = await session.getCacheSize(); } catch (_e) { /* قياس اختياري */ }
    return { ok: true, freed: Math.max(0, Number(before || 0) - Number(after || 0)) };
  }));

  if (backupDialogs) ipcMain.handle(BRIDGE_CHANNELS.showBackupSaveDialog, guard(async (event) => {
    if (!dialog || typeof dialog.showSaveDialog !== 'function') {
      return { canceled: false, success: false, error: 'حوار الحفظ غير متاح في هذه البيئة' };
    }
    const picked = await dialog.showSaveDialog(winOf(event), {
      defaultPath: path.join(dataDir || '', 'backups', backupArchive.dailyName()),
      filters: [{ name: 'Temo backup', extensions: ['temo'] }],
    });
    if (!picked || picked.canceled || !picked.filePath) return { canceled: true };
    return { canceled: false, filePath: picked.filePath };
  }));

  if (backupDialogs) ipcMain.handle(BRIDGE_CHANNELS.showRestoreBackupDialog, guard(async (event) => {
    if (!dialog || typeof dialog.showOpenDialog !== 'function') {
      return { canceled: false, success: false, error: 'حوار الاستعادة غير متاح في هذه البيئة' };
    }
    const picked = await dialog.showOpenDialog(winOf(event), {
      properties: ['openFile'],
      filters: [{ name: 'Temo backup', extensions: ['temo'] }],
    });
    const file = picked && Array.isArray(picked.filePaths) ? picked.filePaths[0] : null;
    if (!picked || picked.canceled || !file) return { canceled: true };
    const staged = stageRestore({ file, dataDir });
    if (!staged.success) return { canceled: false, success: false, error: staged.error };
    // الشاشة تعلن «جاري إعادة التشغيل» — نعيدها فعلًا بعد مهلة قصيرة
    // تصل فيها الرسالة، والتطبيق عند الإقلاع قبل فتح القاعدة.
    if (typeof relaunch === 'function') {
      const timer = setTimeout(() => relaunch(), 800);
      if (timer.unref) timer.unref();
    }
    return { canceled: false, success: true, staged: true, sourceName: staged.sourceName };
  }));

  ipcMain.handle(BRIDGE_CHANNELS.panelOpen, guard(async () => {
    let warmed = null;
    if (typeof heldWarm === 'function') {
      try { warmed = await heldWarm(); } catch (_e) { warmed = null; }
    }
    return { ok: true, panelOpenedAt: new Date().toISOString(), warmed };
  }));

  return BRIDGE_CHANNELS;
}

module.exports = { registerBridgeIpc, BRIDGE_CHANNELS };
