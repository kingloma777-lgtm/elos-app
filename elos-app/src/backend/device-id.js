'use strict';

/**
 * هوية الجهاز — شيئان لا شيء واحد.
 *
 *   · `installId`  رقم عشوائي ١٢٨ بت يُولَّد أول تشغيل، ويُحفظ في مجلد بيانات
 *                  التطبيق (`device.json`). يعرّف **هذا التنصيب**.
 *   · `fingerprint` بصمة إشارات العتاد مجزّأة. تعرّف **هذا الجهاز**، وتبقى
 *                  بعد حذف مجلد البيانات أو إعادة التثبيت.
 *
 * لماذا الاثنان: أحدهما يقول «نفس النسخة»، والآخر يقول «نفس الآلة». الاعتماد
 * على الأول وحده يجعل نسخ مجلد البيانات ترحّل الترخيص إلى جهاز آخر. والاعتماد
 * على الثاني وحده يجعل ترقية رام واحدة تبدو كجهاز جديد. فمعًا: التنصيب يعرّف
 * نفسه، والعتاد يشهد له.
 *
 * أين يعيش الملف، ولماذا يصمد أمام التحديث:
 *   · نسخة محزومة: `app.getPath('userData')` — أي `%APPDATA%\elos-app` على
 *     ويندوز. تحديث التطبيق يستبدل محتوى مجلد التثبيت (Program Files)، ولا
 *     يمسّ مجلد بيانات المستخدم. فيبقى الرقم.
 *   · نسخة مطوّرة: `<جذر المشروع>/data` — نفس مجلد القاعدة، حتى يُفحص بسهولة.
 *   · والاثنان يُتجاوزان بـ ELOS_DATA_DIR.
 *
 * ولا نُنادي أي عملية خارجية ولا نقرأ السجلّ: الإشارات من `node:os` وحدها.
 * قراءة MachineGuid من الريجستري كانت ستكون أدقّ، لكنها تعني spawn، والواجهة
 * الخلفية في هذا التطبيق لا تُشغّل عمليات.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FILE_NAME = 'device.json';
const INSTALL_ID_BYTES = 16; // 128 بت
const INSTALL_ID_RE = /^[0-9a-f]{32}$/;

// الإشارات التي تُعدّ **دليلًا** على أنها نفس الآلة. `platform` ليست منها:
// كل ويندوز x64 يجيب نفس الجواب، فلو عدّت دليلًا لصار كل جهازين متطابقين.
const EVIDENCE = ['hostname', 'cpu', 'memory'];

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/** الإشارات الخام. تُقرأ من النظام، لا تُخزَّن ولا تُرسَل. */
function rawSignals() {
  const cpus = os.cpus() || [];
  const cpu = cpus[0] && cpus[0].model ? cpus[0].model : 'unknown';
  return {
    hostname: os.hostname() || 'unknown',
    cpu: String(cpu).trim() || 'unknown',
    memory: String(Math.round(os.totalmem() / 1024 ** 3)),
    platform: os.platform() + '/' + os.arch(),
  };
}

/**
 * بصمة العتاد. كل إشارة تُجزّأ وحدها، حتى يستطيع الخادم أن يعدّ المتطابق
 * بدل أن يقارن كل شيء أو لا شيء.
 *
 * التجزئة هنا ليست سرًّا: اسم الجهاز ليس سرًّا، ومن يعرف الاسم يعيد حساب
 * التجزئة. فائدتها أن قاعدة الخادم لا تحمل أسماء أجهزة التجّار، ولا شيء غير
 * ذلك. من يقرأ هذا الملف يجب ألا يفهم من «مجزّأة» أكثر من هذا.
 */
function hardware(signalMap = rawSignals()) {
  const parts = {};
  for (const key of Object.keys(signalMap).sort()) {
    parts[key] = sha256('temo-device:' + key + ':' + signalMap[key]);
  }
  const evidence = EVIDENCE.map((key) => parts[key]);
  return {
    id: sha256('temo-fingerprint:' + evidence.join(':')),
    evidence,
    parts,
  };
}

function installIdPath(dataDir) {
  return path.join(dataDir, FILE_NAME);
}

/**
 * يقرأ رقم التنصيب، أو يُولّده أول مرة.
 *
 * ولا يُولّد بديلًا صامتًا حين يكون الملف موجودًا لكنه تالف: ملف تالف يعني
 * أننا لا نعرف من نحن، وإصدار رقم جديد يمحو الأثر بدل أن يُظهره. يُرمى خطأ،
 * ومن يريد جهازًا «جديدًا» يحذف الملف بيده.
 */
function readOrCreateInstallId(dataDir) {
  const file = installIdPath(dataDir);

  // الوجود يُفحص أولًا، لا بعد نجاح التحليل. لو فُحص بعده لكان الملف التالف
  // «غير موجود» في نظر الكود، فيُولَّد له بديل صامت — وهذا يمحو الأثر بدل
  // أن يُظهره، ويعطي التاجر هوية جديدة كلما تلف الملف.
  if (fs.existsSync(file)) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_err) {
      throw new Error('ملف هوية الجهاز تالف: ' + file + ' — احذفه ليُولَّد رقم جديد');
    }
    if (!doc || typeof doc.install_id !== 'string' || !INSTALL_ID_RE.test(doc.install_id)) {
      throw new Error('ملف هوية الجهاز تالف: ' + file + ' — احذفه ليُولَّد رقم جديد');
    }
    return { installId: doc.install_id, created: false, file };
  }

  const installId = crypto.randomBytes(INSTALL_ID_BYTES).toString('hex');
  const doc = {
    v: 1,
    install_id: installId,
    created_at: new Date().toISOString(),
    note: 'رقم هذا التنصيب. حذفه يعطي رقمًا جديدًا، ولا يعيد التجربة: التجربة مربوطة ببصمة العتاد.',
  };

  fs.mkdirSync(dataDir, { recursive: true });
  // كتابة ذرّية: انقطاع الكهرباء في منتصف الكتابة لا يجوز أن يترك ملفًا
  // نصفه رقم ونصفه لا شيء.
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);

  return { installId, created: true, file };
}

/**
 * ما يُرسَل إلى الخادم عند التفعيل.
 *
 * `fingerprint` هو نفس الحقل الذي كان يُرسَل قبل المرحلة ١٧، وبنفس المعنى:
 * بصمة العتاد. لم يتغيّر اسمه حتى لا تنكسر النسخ المنشورة. و`install_id`
 * جديد، و`hardware` هو الدليل الذي يعدّه الخادم.
 */
function deviceIdentity({ dataDir } = {}) {
  if (!dataDir) throw new Error('deviceIdentity يحتاج dataDir');
  const { installId, created, file } = readOrCreateInstallId(dataDir);
  const hw = hardware();
  return {
    installId,
    installIdCreated: created,
    installIdFile: file,
    fingerprint: hw.id,
    hardware: hw.evidence,
  };
}

module.exports = {
  FILE_NAME,
  EVIDENCE,
  installIdPath,
  readOrCreateInstallId,
  rawSignals,
  hardware,
  deviceIdentity,
};
