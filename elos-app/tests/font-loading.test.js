'use strict';
/**
 * t-FONT — الخطوط تُحمَّل فعليًا من نفس أصل الصفحة.
 *
 * الدليل ليس قراءة ملف CSS: تشغيل حقيقي لـElectron، دخول من واجهة الدخول،
 * ثم سؤال `document.fonts.check` inside the renderer + فحص سجلّ Chromium
 * بحثًا عن أخطاء CORS/404 على خطوط Tajawal. قبل الإصلاح كانت ١٤ خطأ CORS
 * و`document.fonts.check('16px Tajawal') === false`.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tempDir, cleanup, electronCommand } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cdpClient(wsUrl) {
  let id = 0;
  const pending = new Map();
  const events = [];
  const ws = new WebSocket(wsUrl);
  return {
    ready: new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP connect timeout')), 10000);
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      ws.addEventListener('error', (e) => { clearTimeout(t); reject(new Error('CDP ws error')); }, { once: true });
      ws.addEventListener('message', (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.id && pending.has(m.id)) {
          const p = pending.get(m.id); pending.delete(m.id);
          clearTimeout(p.timer);
          m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
        } else if (m.method) events.push(m);
      });
    }),
    send(method, params = {}) {
      const n = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(n); reject(new Error('CDP timeout: ' + method)); }, 10000);
        pending.set(n, { resolve, reject, timer });
        ws.send(JSON.stringify({ id: n, method, params }));
      });
    },
    async eval(expression) {
      const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error('eval failed');
      return r.result.value;
    },
    events,
    close() { try { ws.close(); } catch {} },
  };
}

async function targets() {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return r.json();
}
async function attach(match, tries = 80) {
  for (let i = 0; i < tries; i += 1) {
    const list = await targets().catch(() => []);
    const t = list.find(match);
    if (t) {
      const c = cdpClient(t.webSocketDebuggerUrl);
      await c.ready;
      await c.send('Runtime.enable');
      await c.send('Log.enable');
      return c;
    }
    await sleep(250);
  }
  throw new Error('CDP target not found. Targets: ' + JSON.stringify(await targets().catch(() => [])));
}

test('t-FONT — Tajawal يُحمَّل من app://elos بلا CORS أو 404', { timeout: 180000 }, async () => {
  // داخل tmp/ المشروع ككل الاختبارات (C: ممتلئ)، ويُحذف في finally أدناه —
  // كان في os.tmpdir() بلا أي حذف، فيتسرّب مجلد Electron كامل كل تشغيل.
  const dataDir = tempDir('elos-font-');
  const userDir = path.join(dataDir, 'user-data');
  fs.mkdirSync(userDir, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.ELOS_DATA_DIR = path.join(dataDir, 'data');
  fs.mkdirSync(path.join(env.ELOS_DATA_DIR, 'db'), { recursive: true });

  // ازرع حسابًا معروفًا في القاعدة المعزولة باستخدام وحدة الدخول نفسها —
  // بلا أعلام مراحل، لأن تلك تُغلق التطبيق بعد التقاطها.
  const { AppDatabase } = require('../src/db');
  const { createAuth, seedDemoUsers } = require('../src/main/auth');
  const seedDb = new AppDatabase({
    dbPath: path.join(env.ELOS_DATA_DIR, 'db', 'elos.db'),
    metaPath: path.join(env.ELOS_DATA_DIR, 'db', 'elos.meta.db'),
  });
  seedDb.open();
  const seedAuth = createAuth({ app: seedDb });
  seedAuth.provision();
  seedDemoUsers(seedAuth);
  seedDb.close();

  const electron = require('electron');
  const launch = electronCommand(electron, ['.',
    `--user-data-dir=${userDir}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'], env);
  const child = spawn(launch.command, launch.args, {
    cwd: ROOT, env, stdio: 'ignore', windowsHide: true,
  });

  try {
    const login = await attach((t) => /login\.html/.test(t.url), 120);
    // الحقول موجودة في HTML قبل أن يربط login-screen معالج الإرسال
    // ويحمّل المستخدمين — الإرسال قبلها no-op صامت. بلاطة owner دليل
    // أن السكربت اشتغل وحمّل القائمة فعلًا.
    const formReady = async () => login.eval(
      "!!(document.getElementById('usernameField') && document.getElementById('passwordField') && document.getElementById('usernameForm')) && document.body.innerText.includes('owner')"
    );
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      ready = await formReady().catch(() => false);
      if (ready) break;
      await sleep(250);
    }
    assert.strictEqual(ready, true, 'login form must be present in the seeded install');
    const submitted = await login.eval(`(() => {
      const u = document.getElementById('usernameField'), p = document.getElementById('passwordField'), f = document.getElementById('usernameForm');
      u.value = 'owner'; p.value = 'owner-1234'; f.requestSubmit(); return true;
    })()`);
    assert.strictEqual(submitted, true, 'login form must submit');
    login.close();

    const app = await attach((t) => /app\.html/.test(t.url), 120);
    const mark = app.events.length;
    // app.html قد يعيد التحميل مرة عند تثبيت الجلسة — eval أثناءها يفشل
    // بسياق مدمَّر. إعادة محاولة محدودة حتى يستقر الراوتر.
    let navigated = false;
    for (let i = 0; i < 20 && !navigated; i += 1) {
      navigated = await app.eval(
        "!!(window.router && (window.router.navigate('repairs'), true))"
      ).catch(() => false);
      if (!navigated) await sleep(500);
    }
    assert.strictEqual(navigated, true, 'router must navigate to repairs');
    await sleep(2500);

    const loaded = await app.eval("document.fonts.check('16px Tajawal')");
    const errors = app.events.slice(mark)
      .filter((e) => e.method === 'Log.entryAdded' && e.params.entry.level === 'error')
      .map((e) => ({ text: String(e.params.entry.text || ''), url: String(e.params.entry.url || '') }));
    const fontErrors = errors.filter((e) => /woff2|Tajawal|CORS/i.test(e.text + ' ' + e.url));
    const app404 = errors.filter((e) => /404/.test(e.text) && /app:\/\//.test(e.url));

    assert.strictEqual(loaded, true, 'Tajawal must load in the main renderer');
    assert.deepStrictEqual(fontErrors, [], 'no font CORS/load errors');
    assert.deepStrictEqual(app404, [], 'no 404 on app:// assets');
    app.close();
  } finally {
    // انتظر خروج Electron فعلًا قبل الحذف: kill() وحدها تترك مقبض
    // user-data مقفلًا فيفشل الحذف على Windows ويبقى المجلد.
    try {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill();
      await Promise.race([exited, sleep(10000)]);
    } catch {}
    cleanup(dataDir);
  }
});
