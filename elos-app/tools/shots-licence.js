'use strict';

/**
 * لقطات S5 — ثلاث صور، من نفس بوابة الإقلاع التي يراها التاجر.
 *
 * ليست جزءًا من `npm test`: الاختبارات تُثبت القرار، واللقطة تُثبت أن القرار
 * وصل إلى العين. ولا تُلتقط بصفحة مصنوعة للعرض: كل صورة هي ما فتحته
 * `createWindow` بعد أن سألت `gate()`.
 *
 *   no-licence.png     جهاز لم يُفعَّل ولم يبدأ تجربة
 *   shell.png          بعد مفتاح صالح: الشِل نفسه، خلف شاشة الدخول
 *   trial-expired.png  بعد انتهاء التجربة، والبيانات ما زالت في مكانها
 *
 * والحُمولة الموقّعة في الصورتين الثانية والثالثة ليست مزيّفة: تُطلب تجربة
 * حقيقية من السايت الحيّ، فيوقّعها بمفتاح الإنتاج، ثم تُزرع في قاعدة
 * البيانات المؤقتة. ولو زيّفنا التوقيع لما أثبتت الصورة شيئًا.
 *
 * التشغيل:  node tools/shots-licence.js [--base http://127.0.0.1:3000]
 * المخرجات: artifacts/phase17/*.png · shots.json
 */

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'artifacts', 'phase17');
const WIDTH = 1440;
const HEIGHT = 900;

const baseIdx = process.argv.indexOf('--base');
const BASE = baseIdx >= 0 ? process.argv[baseIdx + 1] : 'http://127.0.0.1:3000';

const DAY_MS = 86400000;

const { AppDatabase } = require(path.join(ROOT, 'src', 'db'));
const { createClockMark } = require(path.join(ROOT, 'src', 'backend', 'clock'));
const { createLicenceClient } = require(path.join(ROOT, 'src', 'backend', 'licence-client'));
const { loadKeySet } = require(path.join(ROOT, 'src', 'backend', 'trust'));
const { deviceIdentity } = require(path.join(ROOT, 'src', 'backend', 'device-id'));
const { createAuth } = require(path.join(ROOT, 'src', 'main', 'auth'));

const results = [];

function say(text) {
  process.stdout.write(text + '\n');
}

function electronPath() {
  const p = require('electron');
  if (typeof p !== 'string') throw new Error('Electron غير مثبّت — نفّذ npm install');
  return p;
}

/** يفتح قاعدة في مجلد بيانات ويعيدها، مع الشريحة التي تُنشئ جداولها. */
function openData(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'db'), { recursive: true });
  const app = new AppDatabase({
    dbPath: path.join(dataDir, 'db', 'elos.db'),
    metaPath: path.join(dataDir, 'db', 'elos.meta.db'),
  });
  app.open();
  return app;
}

/**
 * يطلب تجربة حقيقية من السايت الحيّ، ويترك ظرفها الموقّع في `licence_state`
 * داخل `dataDir`. ويعيد الحمولة كما فكّها العميل بعد التحقق.
 */
async function seedRealTrial(dataDir) {
  const app = openData(dataDir);
  try {
    const clock = createClockMark({ app });
    const trust = loadKeySet();
    const id = deviceIdentity({ dataDir });
    const client = createLicenceClient({ app, baseUrl: BASE, trust, clock });

    const out = await client.startTrial({
      fingerprint: id.fingerprint,
      installId: id.installId,
      hardware: id.hardware,
      appVersion: '0.1.0',
    });

    if (!out.payload) {
      throw new Error(
        `التجربة لم تُوقَّع من ${BASE} (${out.transport} / ${out.reason}). شغّل السايت أولًا.`
      );
    }
    return { payload: out.payload, fingerprint: id.fingerprint, app };
  } finally {
    app.close();
  }
}

/** يزرع مستخدمًا وجلسة، ويعيد معرّف الجلسة الذي تضع الشاشة في localStorage. */
function seedUser(dataDir) {
  const app = openData(dataDir);
  try {
    const auth = createAuth({ app });
    auth.provision();
    if (auth.userCount() === 0) {
      auth.createUser({ username: 'owner', password: 'OwnerPass!1', role: 'admin' });
    }
    const user = auth.findUser ? auth.findUser('owner') : null;
    const id = user ? user.id : 1;
    const session = auth.createSession(id);
    return session.id;
  } finally {
    app.close();
  }
}

/**
 * يقدّم الرقم الأعلى لساعة الترخيص ثمانية أيام، فتصير التجربة منتهية بلا
 * انتظار ولا عبث بساعة الجهاز. هذه هي نفس الآلية التي يستخدمها t203.
 */
function ageTheClock(dataDir, licenceEndsAt) {
  const app = openData(dataDir);
  try {
    const clock = createClockMark({ app });
    clock.observe();
    const highWater = Date.parse(licenceEndsAt) + DAY_MS;
    app.db
      .prepare('UPDATE licence_clock SET high_water = ?, updated_at = ? WHERE id = 1')
      .run(highWater, Date.now());
  } finally {
    app.close();
  }
}

/**
 * بصمة **بيانات المحل**، لا بصمة الملف.
 *
 * الفرق جوهري: إقلاع التطبيق يكتب في ملف القاعدة أشياء ليست بضاعة — نقطة
 * تفتيش WAL، وتهيئة جداول الترخيص، وتحديث `updated_at` في بصمة الساعة.
 * كلها دفتر ترخيص، ولا واحدة منها بيعة ولا صنفًا ولا عميلًا.
 *
 * فالمقيس هنا هو ما يملكه التاجر: جداول البيع والمخزون والعملاء. وهذا هو
 * معنى «التجربة تُنهي البرنامج ولا تمسّ البيانات».
 */
const BUSINESS_TABLES = ['accessories', 'clients', 'sales', 'safe_transactions', 'devices'];

function businessSnapshot(dataDir) {
  const app = openData(dataDir);
  try {
    const out = {};
    for (const table of BUSINESS_TABLES) {
      try {
        out[table] = app.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
      } catch (_err) {
        out[table] = null; // جدول غير موجود في هذا المخطط — لا يُدّعى عليه
      }
    }
    return JSON.stringify(out);
  } finally {
    app.close();
  }
}

function seedBusinessData(dataDir) {
  const app = openData(dataDir);
  try {
    app.db
      .prepare('INSERT INTO accessories (name, sale_price, quantity) VALUES (?,?,?)')
      .run('شاحن أصلي', 250, 12);
    app.db
      .prepare('INSERT INTO accessories (name, sale_price, quantity) VALUES (?,?,?)')
      .run('كابل USB-C', 75, 40);
    app.db
      .prepare('INSERT INTO clients (name, phone) VALUES (?,?)')
      .run('محمد عبد الله', '01000000000');
  } finally {
    app.close();
  }
}

function shoot(name, dataDir, extraArgs = []) {
  const file = path.join(OUT, name);
  const env = { ...process.env, ELOS_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE;

  const run = spawnSync(
    electronPath(),
    ['.', '--capture', file, '--size', `${WIDTH}x${HEIGHT}`, ...extraArgs],
    { cwd: ROOT, env, encoding: 'utf8', timeout: 180000 }
  );

  const ok = run.status === 0 && fs.existsSync(file);
  results.push({ name, ok, status: run.status, stderr: (run.stderr || '').slice(-400) });
  if (!ok) {
    say(`  ✗ ${name} — الرمز ${run.status}`);
    say((run.stderr || run.stdout || '').trim().slice(-600));
  } else {
    const kb = Math.round(fs.statSync(file).size / 1024);
    say(`  ✓ ${name} (${kb} KB)`);
  }
  return ok;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'elos-s5-'));

  say('── لقطات S5 ──');
  say(`  السايت: ${BASE}`);
  say(`  إلى:    ${OUT}`);
  say('');

  // ── ١. لا ترخيص، ولا تجربة
  say('1. جهاز جديد — البوابة مغلقة، والشاشة هي شاشتهم');
  const dirA = path.join(scratch, 'a');
  fs.mkdirSync(dirA, { recursive: true });
  shoot('no-licence.png', dirA);

  // ── ٢. مفتاح صالح → الشِل
  say('2. بعد ترخيص صالح — الشِل يفتح');
  const dirB = path.join(scratch, 'b');
  fs.mkdirSync(dirB, { recursive: true });
  const seeded = await seedRealTrial(dirB);
  say(`   حمولة موقّعة: licence ${seeded.payload.licence_id} · ${seeded.payload.plan}`);
  const sessionId = seedUser(dirB);
  shoot('shell.png', dirB, ['--capture-login', sessionId]);

  // ── ٣. تجربة منتهية، والبيانات باقية
  say('3. بعد انتهاء التجربة — الشِل مغلق، والبيانات في مكانها');
  const dirC = path.join(scratch, 'c');
  fs.mkdirSync(dirC, { recursive: true });
  const seededC = await seedRealTrial(dirC);

  // بضاعة حقيقية أولًا، ثم تُقدَّم الساعة، ثم تُبصم البيانات **بعد** كل
  // كتاباتنا — فيقيس المقيس فعل التطبيق وحده.
  seedBusinessData(dirC);
  ageTheClock(dirC, seededC.payload.trial_ends_at);

  const before = businessSnapshot(dirC);
  shoot('trial-expired.png', dirC);
  const after = businessSnapshot(dirC);

  const hashBefore = crypto.createHash('sha256').update(before).digest('hex');
  const hashAfter = crypto.createHash('sha256').update(after).digest('hex');
  const unchanged = before === after;
  say(`   بصمة بيانات المحل قبل: ${hashBefore.slice(0, 16)}…`);
  say(`   بصمة بيانات المحل بعد: ${hashAfter.slice(0, 16)}…`);
  say(`   لم تتغيّر: ${unchanged}`);
  say(`   الجرد: ${JSON.parse(after).accessories.map((r) => `${r.name}×${r.quantity}`).join(' · ')}`);

  fs.writeFileSync(
    path.join(OUT, 'shots.json'),
    JSON.stringify(
      {
        base: BASE,
        size: [WIDTH, HEIGHT],
        shots: results,
        trial: {
          licence_id: seeded.payload.licence_id,
          trial_ends_at: seeded.payload.trial_ends_at,
          plan: seeded.payload.plan,
        },
        dataUntouched: unchanged,
      },
      null,
      2
    ) + '\n'
  );

  const failed = results.filter((r) => !r.ok);
  say('');
  say(`── ${results.length - failed.length}/${results.length} لقطة · بيانات المحل لم تُمسّ: ${unchanged} ──`);
  fs.rmSync(scratch, { recursive: true, force: true });
  if (failed.length || !unchanged) process.exitCode = 1;
})().catch((err) => {
  process.stderr.write('\nFAILED: ' + (err && err.stack ? err.stack : err) + '\n');
  process.exitCode = 1;
});
