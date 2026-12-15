'use strict';

// ═══════════════════════════════════════════════════════════════════════════
// main/platform.js — كل الفروق بين ويندوز والماك في مكان واحد
// ───────────────────────────────────────────────────────────────────────────
// القاعدة (docs/CROSS_PLATFORM.md): ممنوع `process.platform` في أي ملف تاني.
// محتاج فرق جديد بين النظامين؟ ضيف function هنا واستدعيها.
//
// الوحدة دي خالية من `electron` عشان تتجرب في Jest. أي function بتاخد
// `platform` اختياري (الافتراضي process.platform) عشان التستات تقدر تمثّل
// النظام التاني.
// ═══════════════════════════════════════════════════════════════════════════

const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execSync, execFileSync, execFile } = require('child_process');

const current = () => process.platform;

/** اسم النظام زي ما Node بيرجّعه (win32 / darwin / linux) — للعرض والسجلات بس */
function name() { return current(); }

/** وصف النظام للعرض في الـ CRM والـ check-in: «win32 10.0.19045» */
function osDescription() { return `${current()} ${os.release()}`; }

function isWindows(platform = current()) { return platform === 'win32'; }
function isMac(platform = current()) { return platform === 'darwin'; }

// ── مجلد البيانات ────────────────────────────────────────────────────────
// ويندوز بس اللي فيه حروف أقراص (C: D: …) — منطق الأقراص كله في data-path.js
function usesDriveLetters(platform = current()) { return isWindows(platform); }

/** مسار مكتوب بحرف قرص ويندوز (C:\ أو C:/) — ملوش معنى على الماك/لينكس */
function isWindowsDrivePath(p) {
  return /^[A-Za-z]:[\\/]/.test(String(p || ''));
}

/**
 * مجلد البيانات الافتراضي على الأنظمة اللي من غير حروف أقراص
 * الماك: ~/Library/Application Support/ELOS/<folder> — لينكس: ~/<folder>
 */
function defaultDataDir(folder, { platform = current(), homeDir = os.homedir(), pathLib = path } = {}) {
  if (isMac(platform)) return pathLib.join(homeDir, 'Library', 'Application Support', 'ELOS', folder);
  return pathLib.join(homeDir, folder);
}

// ── النوافذ ──────────────────────────────────────────────────────────────
/** الماك: البرنامج يفضل شغال في الـ Dock بعد قفل آخر نافذة (عُرف macOS) */
function quitsWhenAllWindowsClosed(platform = current()) { return !isMac(platform); }

/**
 * إطار النوافذ اللي ليها شريط عنوان مرسوم في الصفحة (الإعداد، الدخول، الترخيص، الرئيسية)
 * ويندوز: نفس الإعدادات اللي النافذة كانت بتتعمل بيها بالظبط (frameless والأزرار في الـ HTML).
 * الماك: أزرار النظام الملونة فوق على الشمال، في نص شريط العنوان، والصفحة بتخفي
 * أزرارها هي (class `platform-darwin` من الـ preload).
 * @param {object} winOptions إعدادات ويندوز للنافذة دي
 * @param {{ barHeight?: number }} opts ارتفاع شريط العنوان في الصفحة (0 = مفيش شريط)
 */
function titleBarOptions(winOptions, { barHeight = 44 } = {}, platform = current()) {
  if (!isMac(platform)) return winOptions;
  // الأزرار الملونة ارتفاعها حوالي 16px
  const y = Math.max(8, Math.round((barHeight - 16) / 2));
  return { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y } };
}

/**
 * القايمة العلوية
 * ويندوز: القايمة زي ما هي (مخفية أصلاً بـ autoHideMenuBar، الاختصارات بس اللي شغالة).
 * الماك: شريط القوايم ظاهر دايماً، فلازم:
 *   • قايمة البرنامج (About / Hide / Quit ⌘Q)
 *   • قايمة Edit — من غيرها ⌘C و⌘V و⌘X و⌘A مابيشتغلوش في الخانات
 *   • Reload وDevTools في نسخة التطوير بس، مش في وش العميل
 *   • قايمة Window (⌘M للتصغير)
 */
function appMenuTemplate(baseTemplate, { isPackaged = true } = {}, platform = current()) {
  if (!isMac(platform)) return baseTemplate;
  const devRoles = ['reload', 'toggleDevTools'];
  const menus = [{ role: 'appMenu' }, { role: 'editMenu' }];
  for (const menu of baseTemplate) {
    const items = (menu.submenu || []).filter(item =>
      item.role !== 'quit' && (!isPackaged || !devRoles.includes(item.role)));
    // نشيل الفواصل اللي في الأول أو الآخر أو ورا بعض بعد الفلترة
    const clean = items.filter((item, i) => item.type !== 'separator' ||
      (i > 0 && i < items.length - 1 && items[i - 1].type !== 'separator'));
    if (clean.length) menus.push({ ...menu, submenu: clean });
  }
  menus.push({ role: 'windowMenu' });
  return menus;
}

// ── الأقراص ──────────────────────────────────────────────────────────────
/**
 * نوع كل قرص ويندوز (حرف → 'fixed' / 'removable' / 'unknown') — Map فاضي على أي نظام تاني.
 * من غير كاش: main.js بيكاشّيه مرة واحدة عند الإقلاع.
 */
function driveKinds({ platform = current(), exec = execFileSync, log = () => {} } = {}) {
  const kinds = new Map();
  if (!isWindows(platform)) return kinds;
  try {
    const out = exec('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType | ConvertTo-Json -Compress'
    ], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const parsed = JSON.parse(out);
    for (const disk of (Array.isArray(parsed) ? parsed : [parsed])) {
      if (!disk || !disk.DeviceID) continue;
      const letter = String(disk.DeviceID).charAt(0).toUpperCase();
      // 2 = Removable, 3 = Local, 4 = Network
      kinds.set(letter, disk.DriveType === 2 ? 'removable' : disk.DriveType === 3 ? 'fixed' : 'unknown');
    }
  } catch (e) {
    log('[DATA] تعذّر معرفة أنواع الأقراص: ' + e.message);
  }
  return kinds;
}

// ── الملفات ──────────────────────────────────────────────────────────────
/** إخفاء مجلد (Hidden + System) — ويندوز بس. بيرجّع false على غيره، وبيرمي لو الأمر فشل */
function hideFolder(p, { platform = current(), exec = execSync } = {}) {
  if (!isWindows(platform)) return false;
  exec(`attrib +h +s "${p}"`, { stdio: 'ignore' });
  return true;
}

/** ملف للقراءة فقط بـ attrib — ويندوز بس. بيرجّع false على غيره، وبيرمي لو الأمر فشل */
function makeReadOnly(p, { platform = current(), exec = execSync } = {}) {
  if (!isWindows(platform)) return false;
  exec(`attrib +r "${p}"`, { stdio: 'ignore' });
  return true;
}

/**
 * أماكن النسخة الاحتياطية التانية (برّه قرص البيانات). أول مكان `probe` بتاعه موجود هو اللي بيتاخد.
 *  - root: فولدر الباك أب — probe: لازم يكون موجود (القرص أو الفولدر الأب)
 *  - hidden: يتعمل مخفي + ملف تحذير لما يتعمل أول مرة
 * ويندوز: البارتيشن D: ثم E:. غيره: /media و/mnt (مش موجودين على الماك عادةً).
 */
function secondaryBackupLocations(platform = current()) {
  if (isWindows(platform)) {
    return ['D', 'E'].map(l => ({ root: `${l}:\\ELOS_Backups`, probe: `${l}:\\`, hidden: true }));
  }
  return ['/media/backup/ELOS', '/mnt/backup/ELOS'].map(root => ({ root, probe: path.posix.dirname(root), hidden: false }));
}

// ── درج الكاش ────────────────────────────────────────────────────────────
const CASH_DRAWER_UNSUPPORTED = 'فتح الدرج متاح على ويندوز فقط';

// أمر ESC/POS خام (kick pin 2 + pin 5) لطابعة الإيصالات. الطباعة العادية HTML عن طريق
// درايفر GDI فمش بتوصّل بايتات خام، عشان كده بنكتب مباشرة في الـspooler بنوع RAW عبر
// winspool (من غير أي dependency جديدة — PowerShell + P/Invoke). اسم الطابعة بيتمرر في env
// مش في نص السكربت فمفيش أي حقن أوامر مهما كان الاسم.
const CASH_DRAWER_PS = `
$ErrorActionPreference = 'Stop'
try {
$printer = $env:ELOS_KICK_PRINTER
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class ElosRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDatatype;
  }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool OpenPrinter(string src, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, int level, ref DOCINFO di);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.drv", SetLastError=true)]
  public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, int dwCount, out int dwWritten);
}
'@
# ESC p m t1 t2 — نبعت للبنّين (2 و5) عشان نغطي كل توصيلات الأدراج
$bytes = [byte[]](27,112,0,25,250,27,112,1,25,250)
$h = [IntPtr]::Zero
if (-not [ElosRawPrint]::OpenPrinter($printer, [ref]$h, [IntPtr]::Zero)) { throw "OpenPrinter failed: $printer" }
try {
  $di = New-Object ElosRawPrint+DOCINFO
  $di.pDocName = 'ELOS Drawer Kick'
  $di.pDatatype = 'RAW'
  if (-not [ElosRawPrint]::StartDocPrinter($h, 1, [ref]$di)) { throw 'StartDocPrinter failed' }
  [void][ElosRawPrint]::StartPagePrinter($h)
  $written = 0
  if (-not [ElosRawPrint]::WritePrinter($h, $bytes, $bytes.Length, [ref]$written)) { throw 'WritePrinter failed' }
  [void][ElosRawPrint]::EndPagePrinter($h)
  [void][ElosRawPrint]::EndDocPrinter($h)
} finally { [void][ElosRawPrint]::ClosePrinter($h) }
Write-Output 'KICK_OK'
} catch { Write-Output ('KICK_ERR: ' + $_.Exception.Message) }
`;

const CASH_DRAWER_DEFAULT_BYTES_LINE = '$bytes = [byte[]](27,112,0,25,250,27,112,1,25,250)';

/** بايتات أمر مخصص (من إعدادات درج الكاش) → سطر $bytes؛ أي قيمة غير صالحة = الافتراضي.
 *  أرقام 0-255 بس فمفيش أي نص من المستخدم بيدخل السكربت. */
function cashDrawerBytesLine(bytes) {
  if (!Array.isArray(bytes) || bytes.length < 1 || bytes.length > 64) return CASH_DRAWER_DEFAULT_BYTES_LINE;
  if (!bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255)) return CASH_DRAWER_DEFAULT_BYTES_LINE;
  return '$bytes = [byte[]](' + bytes.join(',') + ')';
}

/** فتح درج الكاش من طابعة الإيصالات → { success, error? }
 *  bytes اختياري (أمر غير الافتراضي لأدراج/طابعات مش بتفتح بالأمر القياسي). */
function kickCashDrawer(printerName, { platform = current(), execFileFn = execFile, env = process.env, bytes = null } = {}) {
  if (!isWindows(platform)) return Promise.resolve({ success: false, error: CASH_DRAWER_UNSUPPORTED });
  const script = CASH_DRAWER_PS.replace(CASH_DRAWER_DEFAULT_BYTES_LINE, cashDrawerBytesLine(bytes));
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFileFn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { env: { ...env, ELOS_KICK_PRINTER: printerName }, timeout: 15000, windowsHide: true },
      (err, stdout) => {
        const out = String(stdout || '');
        if (out.includes('KICK_OK')) resolve({ success: true });
        else if (out.includes('KICK_ERR:')) resolve({ success: false, error: out.split('KICK_ERR:')[1].trim().slice(0, 300) });
        else resolve({ success: false, error: (err?.message || 'فشل إرسال أمر فتح الدرج').slice(0, 300) });
      });
  });
}

// ── جدار الحماية ─────────────────────────────────────────────────────────
/** فحص قاعدة جدار حماية ويندوز (قراءة لا تحتاج صلاحية عادةً) */
function firewallRuleStatus(ruleName, port, { platform = current(), execFileFn = execFile } = {}) {
  if (!isWindows(platform)) return Promise.resolve({ supported: false });
  return new Promise((resolve) => {
    try {
      execFileFn('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${ruleName}`],
        { windowsHide: true, timeout: 8000 }, (err, stdout) => {
          const out = (stdout || '').toString();
          const exists = /ELOS Accounting/i.test(out) && /Enabled:\s*Yes/i.test(out);
          resolve({ supported: true, exists, port });
        });
    } catch (e) {
      resolve({ supported: true, exists: false, error: e.message, port });
    }
  });
}

/** فتح منفذ TCP وارد في جدار حماية ويندوز (يطلب رفع صلاحية عبر UAC) */
function openFirewallPort(ruleName, port, { platform = current(), execFileFn = execFile } = {}) {
  if (!isWindows(platform)) return Promise.resolve({ success: false, error: 'مدعوم على ويندوز فقط' });
  return new Promise((resolve) => {
    try {
      // نحذف أي قاعدة بنفس الاسم ثم نضيف الواردة — كله مرفوع بصلاحية مسؤول في عملية واحدة
      // ملاحظة: داخل cmd.exe الفاصل بين الأمرين هو & (مش ;). الحذف قد يفشل لو مفيش
      // قاعدة، و& بيكمّل للإضافة على أي حال (نتيجة: idempotent عند التكرار).
      const inner =
        `netsh advfirewall firewall delete rule name="${ruleName}" & ` +
        `netsh advfirewall firewall add rule name="${ruleName}" dir=in action=allow protocol=TCP localport=${port}`;
      const psScript =
        `$ErrorActionPreference='Stop'; ` +
        `Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ${inner}' -Verb RunAs -WindowStyle Hidden -Wait`;
      execFileFn('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { windowsHide: true, timeout: 60000 }, (err) => {
          if (err) {
            // المستخدم رفض UAC أو فشل الأمر
            resolve({ success: false, error: 'تعذّر فتح المنفذ (قد تكون رفضت طلب صلاحية المسؤول).' });
          } else {
            resolve({ success: true });
          }
        });
    } catch (e) {
      resolve({ success: false, error: e.message });
    }
  });
}

// ── الترخيص ──────────────────────────────────────────────────────────────
let _macUUID;

/**
 * IOPlatformUUID من ioreg (الماك بس) — null على أي نظام تاني أو لو فشل.
 * ثابت ومربوط بالهاردوير، مش زي hostname اللي macOS بيغيّره لوحده (Mac-mini-2).
 */
function macPlatformUUID() {
  if (!isMac()) return null;
  if (_macUUID !== undefined) return _macUUID;
  _macUUID = null;
  try {
    const out = execSync('ioreg -rd1 -c IOPlatformExpertDevice', { encoding: 'utf8', timeout: 5000 });
    const m = out.match(/"IOPlatformUUID"\s*=\s*"([0-9A-F-]{36})"/i);
    if (m) _macUUID = m[1].toUpperCase();
  } catch (_) {}
  return _macUUID;
}

/**
 * أماكن إضافية لعلامة التجربة برّه مجلد البيانات، خاصة بالنظام.
 * ويندوز: ولا حاجة (عنده ProgramData + LOCALAPPDATA + الريجستري في license.js).
 * الماك: مفيش ريجستري ولا ProgramData/LOCALAPPDATA → Application Support.
 */
function extraTrialFilePaths(platform = current()) {
  if (isMac(platform)) return [path.join(os.homedir(), 'Library', 'Application Support', 'ELOS', '.tsd')];
  return [];
}

// ── الريجستري (ويندوز) ──────────────────────────────────────────────────
// 🔴 الأوامر دي بتقرا وتكتب رقم الجهاز وعلامة التجربة عند عملاء حقيقيين — نفس النص
//    بالحرف اللي كان في license.js (tests/platform-win32-golden.test.js بيثبّته).
const ACTIVATION_REG_KEY = 'HKCU\\Software\\ELOS\\Activation';

function hasRegistry(platform = current()) { return isWindows(platform); }

/** مخرجات `reg query` لقيمة تحت مفتاح التفعيل زي ما هي — null خارج ويندوز، وبيرمي لو القيمة مش موجودة */
function queryActivationRegistry(valueName, { platform = current(), exec = execSync } = {}) {
  if (!hasRegistry(platform)) return null;
  return exec(`reg query "${ACTIVATION_REG_KEY}" /v ${valueName}`, { encoding: 'utf8', windowsHide: true, timeout: 5000 });
}

/**
 * كتابة قيمة REG_SZ تحت مفتاح التفعيل — false خارج ويندوز، وبيرمي لو الأمر فشل.
 * ⚠️ dataArg بيتحط بعد /d زي ما هو: الـ TS بيتبعت بين علامات تنصيص والـ MachineId من غيرها،
 *    ودي الأوامر اللي شغالة عند العملاء — ما توحّدهاش.
 */
function writeActivationRegistry(valueName, dataArg, { platform = current(), exec = execSync } = {}) {
  if (!hasRegistry(platform)) return false;
  exec(`reg add "${ACTIVATION_REG_KEY}" /v ${valueName} /t REG_SZ /d ${dataArg} /f`, { windowsHide: true, timeout: 5000, stdio: 'ignore' });
  return true;
}

/** نتيجة أمر PowerShell من غير أي مسافات — '' لو فشل */
function powershellCompact(cmd, { timeout, exec = execSync } = {}) {
  try {
    return exec('powershell -NoProfile -Command "' + cmd + '"', { encoding: 'utf8', windowsHide: true, timeout: timeout || 8000 }).replace(/\s+/g, '');
  } catch (e) {
    return '';
  }
}

/**
 * بصمة الهاردوير اللي رقم الجهاز (license.js) بيتحسب منها → { info, fromHardware }.
 * ⚠️ صيغة ويندوز ثابتة (CPU+BaseBoard+Disk بالترتيب ده) عمداً: تغييرها بيغيّر id كل العملاء
 *    فيوقعهم في "نقل" كاذب.
 *  - ويندوز: لو مفيش أي إشارة هاردوير حقيقية (كله فشل) → UUID عشوائي (هيُحفظ ويفضل ثابت)
 *  - الماك: IOPlatformUUID ثابت ومربوط بالهاردوير — مش بيتغيّر لما macOS يغيّر اسم الجهاز
 *    لوحده (Mac-mini-2) زي hostname. البادئة بتفصله عن أي معادلة تانية.
 *  - غيره: hostname + موديل المعالج
 */
function hardwareFingerprint({ platform = current(), runPS = powershellCompact, macUUID = macPlatformUUID } = {}) {
  if (isWindows(platform)) {
    const cpu = runPS('(Get-CimInstance -ClassName Win32_Processor).ProcessorId');
    const mb = runPS('(Get-CimInstance -ClassName Win32_BaseBoard).SerialNumber');
    // ترتيب ثابت للقرص (Sort by Index) بدل "الأول" المتقلّب على الأجهزة متعددة الأقراص
    const disk = runPS('(Get-CimInstance -ClassName Win32_DiskDrive | Sort-Object Index | Select-Object -First 1).SerialNumber');
    const fromHardware = !!(cpu || mb || disk);
    const info = fromHardware ? cpu + mb + disk : 'ELOS-UUID-' + crypto.randomBytes(16).toString('hex');
    return { info, fromHardware };
  }
  const uuid = macUUID();
  if (uuid) return { info: 'MAC-' + uuid, fromHardware: true };
  return { info: os.hostname() + os.cpus()[0].model, fromHardware: true };
}

/**
 * معلومات الجهاز اللي مفتاح التشفير في security.js (generateMachineKey) بيتحسب منها.
 * 🔴 أي تغيير هنا بيبوّظ فك تشفير البيانات المحفوظة عند العملاء.
 */
function machineKeyInfo({ platform = current(), exec = execSync } = {}) {
  if (!isWindows(platform)) return os.hostname() + os.cpus()[0].model;
  let info = '';
  try {
    info += exec(
      'powershell -NoProfile -Command "(Get-CimInstance -ClassName Win32_Processor).ProcessorId"',
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }
    ).trim();
  } catch (e) {
    info += 'CPU' + os.cpus()[0].model;
  }
  try {
    info += exec(
      'powershell -NoProfile -Command "(Get-CimInstance -ClassName Win32_BIOS).SerialNumber"',
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }
    ).trim();
  } catch (e) {
    info += os.hostname();
  }
  return info;
}

module.exports = {
  name,
  osDescription,
  isWindows,
  isMac,
  usesDriveLetters,
  isWindowsDrivePath,
  defaultDataDir,
  quitsWhenAllWindowsClosed,
  titleBarOptions,
  appMenuTemplate,
  driveKinds,
  hideFolder,
  makeReadOnly,
  secondaryBackupLocations,
  CASH_DRAWER_UNSUPPORTED,
  kickCashDrawer,
  firewallRuleStatus,
  openFirewallPort,
  macPlatformUUID,
  extraTrialFilePaths,
  hasRegistry,
  queryActivationRegistry,
  writeActivationRegistry,
  powershellCompact,
  hardwareFingerprint,
  machineKeyInfo
};

