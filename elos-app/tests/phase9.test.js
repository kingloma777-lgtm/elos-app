'use strict';

/**
 * اختبارات المرحلة 9 — الجسر يُقلع، والمسارات تُنفَّذ، والشبكة لا تخرج.
 *
 * t70 (البصمة) وt71 (السطح) في ملفيهما. هنا الباقي:
 *   t72 — الإقلاع الحقيقي: نافذة، شريط، مسار، وتقرير البدائل
 *   t73 — اللقطتان 1440×900، والملفان اللذان ترسمانهما مطابقان لبصمتهما
 *   t74 — لا مضيف خارجي في أي fetch: elos-db:// أو نسبي أو 127.0.0.1 يُعاد توجيهه
 *   t75 — المسارات الثمانية المنفَّذة تصل إلى شريحتنا وتعيد شكلهم
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { ReturnBackend } = require('../src/backend/returns');
const { DeviceBackend } = require('../src/backend/devices');
const { ClientBackend } = require('../src/backend/clients');
const { InventoryBackend } = require('../src/backend/inventory');
const { createElosDb, ROUTES } = require('../src/main/elos-db');
const { createAuth } = require('../src/main/auth');
const { createViews } = require('../src/main/db-views');
const { tempDir, dbPaths, cleanup, electronCommand } = require('./helpers');
const { readManifest } = require('../tools/verify-vendor');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const ARTIFACTS = path.join(ROOT, 'artifacts', 'phase9');

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (/\.(js|html)$/.test(e.name)) out.push(full);
  }
  return out;
}

/**
 * طلب وهمي: معالجنا يقرأ url وmethod وtext وheaders فقط.
 * `headers` خريطة (`Map`) لأن المعالج يقرأ `headers.get('x-session-id')` —
 * وهو نفس ما يفعله `Request` الحقيقي، فالشكل متطابق.
 */
function req(url, method = 'GET', body = null, headers = new Map()) {
  return { url, method, text: async () => (body === null ? '' : JSON.stringify(body)), headers };
}

// ══════════════════════════════════════════════════════════════════
// t75 — المسارات الثمانية المنفَّذة
// ══════════════════════════════════════════════════════════════════

test('t75 — المسارات الثمانية المنفَّذة تصل إلى شريحتنا وتعيد شكلهم، وغيرها 501 صريح', async () => {
  // FIXTURE  قاعدة مؤقتة + صنف + جهاز + عميل، ثم الجسر كما يُسجَّل في main
  // ADDS     (أ) بيع إكسسوار وبيع جهاز يكتبان فعلًا (لا ردّ شكلي)
  //          (ب) مرتجع الجهاز عبر /return-sale يقرأ الرمز من الـbackend
  //          (ج) قوائم clients/inventory/devices بأسماء حقولهم
  //          (د) مسار غير منفّذ: 501 NOT_IMPLEMENTED + عدّاد stub
  const dir = tempDir('elos-p9-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const returns = new ReturnBackend({ db: app });
  const devices = new DeviceBackend({ db: app });
  const clients = new ClientBackend({ db: app });
  const inventory = new InventoryBackend({ db: app });

  // المرحلة 13: لا مسار يخدم بلا جلسة. النداءات هنا تُنسب إلى المالك،
  // وهو من يملك `resources['*']` — فالاختبار يقيس المسارات لا البوابة.
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'p9-owner', password: 'p9-owner-1234', role: 'admin' });
  const entered = auth.login({ username: 'p9-owner', password: 'p9-owner-1234' });
  assert.strictEqual(entered.ok, true, 'دخول المالك');
  const SID = new Map([['x-session-id', entered.sessionId]]);

  // windows-fix: مسارات القوائم (devices/inventory) تقرأ من views الآن
  const ctx = { app, slice, returns, devices, clients, inventory, auth, views: createViews({ app }) };

  const counted = [];
  const handle = createElosDb({
    backend: () => ctx,
    counter: (route, method, kind) => counted.push({ route, method, kind }),
  });

  const call = async (url, method = 'GET', body = null) => {
    const res = await handle(req(url, method, body, SID));
    return { status: res.status, body: await res.json() };
  };

  try {
    const item = slice.createItem({ name: 'كابل شحن', purchasePrice: 18, salePrice: 40, openingQty: 10 });
    const device = devices.createDevice({
      type: 'Apple', model: 'iPhone 13', storage: '128GB', color: 'أزرق',
      condition: 'used', imei1: '356789012345671', purchaseCost: 9000, expectedPrice: 11500,
    });
    const client = clients.create({ name: 'أحمد علي', phone: '01001234567' });

    // (أ) بيع إكسسوار — شكل db.js:27072
    // windows-fix: الأصل (db.js:27072، batch6 MATCHED) يقرأ unit_price/
    // total_price/paid_amount من الطلب — غيابها = صفر عنده أيضًا. الشاشة
    // ترسلها؛ فالفيكستشر يرسلها كما تفعل، لا كما كانت شريحتنا القديمة تحسب.
    const acc = await call('elos-db://accessory-sale', 'POST', {
      accessory_id: item.itemId, quantity: 2, payment_method: 'cash', client_id: client.clientId,
      unit_price: 40, total_price: 80, paid_amount: 80, invoice_number: 'ACC-000001',
    });
    assert.strictEqual(acc.status, 200, JSON.stringify(acc.body));
    assert.strictEqual(acc.body.ok, true);
    assert.strictEqual(acc.body.accessory_name, 'كابل شحن');
    assert.strictEqual(acc.body.quantity, 2);
    assert.strictEqual(acc.body.total_price, 80);
    assert.strictEqual(acc.body.paid_amount, 80);
    assert.strictEqual(acc.body.remaining, 0);
    assert.ok(Number.isInteger(acc.body.sale_id), 'sale_id من الـbackend');

    // بيع جهاز — شكل db.js:7309
    const dev = await call('elos-db://sell', 'POST', {
      id: device.deviceId, price: 11500, amount_paid: 11500, payment_method: 'cash',
    });
    assert.strictEqual(dev.status, 200, JSON.stringify(dev.body));
    assert.strictEqual(dev.body.ok, true);
    assert.ok(Number.isInteger(dev.body.saleId), 'saleId');

    // (ج) القوائم
    const list = await call('elos-db://clients?all=1');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.length, 1);
    assert.strictEqual(list.body[0].name, 'أحمد علي');
    assert.strictEqual(list.body[0].phone, '01001234567');
    assert.ok('balance' in list.body[0] && 'client_type' in list.body[0], 'أعمدة قائمتهم');

    const one = await call(`elos-db://clients?id=${client.clientId}`);
    assert.strictEqual(one.body.id, client.clientId);

    const created = await call('elos-db://clients-add', 'POST', { name: 'منى حسن', phone: '01112223334' });
    assert.strictEqual(created.body.ok, true);
    assert.ok(Number.isInteger(created.body.id));

    const inv = await call('elos-db://inventory');
    assert.strictEqual(inv.body.length, 1, '/inventory أجهزة فقط');
    assert.strictEqual(inv.body[0].model, 'iPhone 13');

    // windows-fix: قائمة devices عند الأصل كل الصفوف (id DESC) لا
    // المتاح وحده — الجهاز ظاهر بحالة sold.
    const inStock = await call('elos-db://devices');
    assert.strictEqual(inStock.body.length, 1, 'صفّ الجهاز في القائمة');
    assert.strictEqual(inStock.body[0].status, 'sold', 'الجهاز بيع');

    // (ب) مرتجع الجهاز: الوسائط بلا openQtySeen — الجسر يقرأه من الـbackend
    const saleRow = app.db.prepare('SELECT id, invoice_number FROM sales ORDER BY id DESC LIMIT 1').get();
    const back = await call('elos-db://return-sale', 'POST', {
      sale_id: Number(saleRow.id), refund_amount: 11500, restock: true,
    });
    assert.strictEqual(back.status, 200, JSON.stringify(back.body));
    assert.strictEqual(back.body.ok, true);
    assert.match(back.body.return_invoice_number, /^RET-\d{6}$/);
    assert.strictEqual(back.body.withdrew_from_safe, 0);
    assert.strictEqual(devices.listInStock().length, 1, 'الجهاز عاد للمخزون');

    // مرتجع إكسسوار عبر /return-invoice — شكل db.js:8496
    const accSale = app.db.prepare(
      "SELECT id, invoice_number FROM accessory_movements WHERE type='sale' ORDER BY id DESC LIMIT 1"
    ).get();
    const accBack = await call('elos-db://return-invoice', 'POST', {
      invoice_number: accSale.invoice_number,
      idempotency_key: 'k1',
      items: [{ sale_id: Number(accSale.id), item_type: 'accessory', refund_amount: 40 }],
    });
    assert.strictEqual(accBack.status, 200, JSON.stringify(accBack.body));
    assert.strictEqual(accBack.body.ok, true);
    assert.strictEqual(accBack.body.items_returned, 1);
    assert.strictEqual(accBack.body.accessories_returned, 1);

    // (د) غير المنفَّذ
    //
    // المثال تغيّر أكثر من مرة، وفي كل مرة بسبب مكتوب: `purchases` كان مثاله
    // حتى المرحلة 13 فوُصلت (S1.2)، ثم `damaged-items` حتى المرحلة 15 فوُصل
    // هو الآخر (S1)، ثم `debtors` و`cash-ledger` و`bank-accounts` — كلها
    // وُصلت في جولتها. ثم `partner-statement` (`db.js:17364`) فوُصل مع شاشة
    // الشركاء في جولة الشركاء. ثم `trade-in-device` فوُصل في جولة المتفرقات
    // (23 مسارًا). المثال الآن `restore/status` (استعادة النسخ) وما زال غير
    // مسجَّل، والكتابة `cloud-backup/upload-now` — محجوبة على خدمة سحابية
    // خارجية فتبقى غير مسجَّلة بالتصميم. الفحص لم يُحذف ولم يُوسَّع: مثاله
    // فقط انتقل إلى مسار ما زال غير مسجَّل.
    //
    // المرحلة LAN-P0 غيّرت **الردّ** لا المثال. كان `[]` للقراءة و`{ok:true}`
    // للكتابة — وهي قيمة محايدة تقرأها الواجهة «نجاحًا»: لوحة «الاتصال
    // والأجهزة» عرضت «تم حظر الجهاز» بعد نداء على مسار غير موجود. الردّ الآن
    // 501 صريح يسمّي المسار، فلا يمكن أن يُقرأ نجاحًا. الفحص صار يشترط
    // الصراحة بدل أن يشترط الحياد.
    const stub = await call('elos-db://restore/status');
    assert.strictEqual(stub.status, 501, 'قراءة غير منفّذة ⇒ 501 لا 200');
    assert.strictEqual(stub.body.code, 'NOT_IMPLEMENTED', 'الردّ يعلن أنه غير منفّذ');
    assert.strictEqual(stub.body.route, 'restore/status', 'الردّ يسمّي المسار');
    assert.ok(!Array.isArray(stub.body), 'لم يعد مصفوفة فارغة تُقرأ «لا مديونين»');

    const stubPost = await call('elos-db://cloud-backup/upload-now', 'POST', {});
    assert.strictEqual(stubPost.status, 501, 'كتابة غير منفّذة ⇒ 501 لا 200');
    assert.strictEqual(stubPost.body.code, 'NOT_IMPLEMENTED');
    assert.notStrictEqual(stubPost.body.ok, true, 'لا نجاح فارغ');

    const stubHits = counted.filter((c) => c.kind === 'stub').map((c) => c.route).sort();
    assert.deepStrictEqual(stubHits, ['cloud-backup/upload-now', 'restore/status'], 'العدّاد يعرف غير المنفَّذ');

    // الثمانية الأصلية باقية، والمسجَّل اليوم أوسع — والمرجع هو خريطة
    // المسارات لا قائمة محفوظة هنا: كل مسار مسجَّل يجب أن يكون في
    // docs/route-map.md بحالة «موصول» أو «موصول جزئيًا».
    for (const r of ['accessory-sale', 'clients', 'clients-add', 'devices', 'inventory', 'return-invoice', 'return-sale', 'sell']) {
      assert.ok(ROUTES[r], `المسار الأصلي «${r}» اختفى`);
    }
    const map = fs.readFileSync(path.join(ROOT, 'docs', 'route-map.md'), 'utf8');
    const rowFor = (r) => map.split('\n').find((l) => l.includes(`\`${r}\``) && /^\| \d+ \|/.test(l));

    // لا تناقض: مسار مسجَّل في الكود لا يجوز أن تصفه الخريطة «بديلًا».
    // (مسارات الكتابة لا تظهر في الخريطة أصلًا لأنها لا تُنادى عند الإقلاع،
    //  والخريطة مبنيّة من تقرير الإقلاع.)
    //
    // المرحلة 14 أضافت حكمًا ثالثًا للخريطة: «محجوب» — مسار **مسجَّل** يردّ
    // 503 باسم الخدمة الغائبة. هو ليس بديلًا (البديل يردّ [] ويُقرأ «شبكة»)،
    // فصار الحكم المقبول «موصول» أو «محجوب». «بديل» ما زال يفشل.
    const contradicted = Object.keys(ROUTES).filter((r) => {
      const row = rowFor(r);
      return row && !/موصول|محجوب/.test(row);
    });
    assert.deepStrictEqual(contradicted, [], `مسارات مسجَّلة تصفها الخريطة بديلًا: ${contradicted.join(', ')}`);

    // والخريطة تغطّي ما نادى به الإقلاع فعلًا
    const documented = map.split('\n').filter((l) => /^\| \d+ \|/.test(l) && /موصول/.test(l));
    assert.ok(documented.length >= 15, `صفوف موصولة في الخريطة: ${documented.length}`);
  } finally {
    app.close();
    cleanup(dir);
  }
});

// ══════════════════════════════════════════════════════════════════
// t74 — الشجرة لا تنادي الشبكة
// ══════════════════════════════════════════════════════════════════

test('t74 — لا نداء إلى مضيف خارجي: elos-db:// أو نسبي أو 127.0.0.1 يُعاد توجيهه', () => {
  // FIXTURE  كل .js و.html في src/renderer
  // ADDS     (أ) صفر مضيف مسمّى خارجي — لا اسم نطاق واحد
  //          (ب) الحلقة المحلية مسموحة: `127.0.0.1:48572` يعترضه main.js ويحوّله
  //              إلى `elos-db://` فلا يُفتح مقبس؛ وأي منفذ آخر يمنعه الحجب
  //          (ج) المضيف المتغيّر (`${ip}`) في شاشات الترخيص والشبكة وحدها —
  //              وهي خارج مسار البيع، وحتى لو نُوديت لَحجبها webRequest
  //          (د) كل مسار منفَّذ تناديه الشجرة فعلًا — لا مسار اخترناه بلا مستهلك
  //
  // كان الشرط «لا http إطلاقًا»، وكان يُحمرّ على `http://127.0.0.1:48572/x` —
  // وهو بالضبط ما بُني الاعتراض من أجله. الفحص كان يعاقب الحلّ.
  const files = walk(RENDERER).concat(walk(path.join(ROOT, 'src', 'owned-ui'))); // S5: واجهتنا مستهلك حقيقي
  const external = [];
  const templated = [];
  const dbFetches = new Set();
  const dbPaths = new Set();
  let fetchCalls = 0;
  let loopback = 0;

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    src.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/\b(?:fetch|rawFetch|fetchWithTimeout)\s*\(\s*([`'"])([^`'"]*)\1/g)) {
        fetchCalls += 1;
        const target = m[2];
        const url = /^https?:\/\/([^/`'"]+)/i.exec(target);
        if (url) {
          const host = url[1].toLowerCase();
          if (/^(?:127\.0\.0\.1|localhost)(?::|$|\/)/.test(host)) loopback += 1;
          else if (host.startsWith('${')) templated.push({ file: rel(file), line: i + 1, target });
          else external.push(`${rel(file)}:${i + 1} — ${target.slice(0, 60)}`);
        }
        const db = /^elos-db:\/\/([a-z0-9-]+)/i.exec(target);
        if (db) dbFetches.add(db[1]);
        // المسار الكامل أيضًا: `auth/logout` و`users/setup-admin` يعيشان
        // تحت مقطع أول واحد، فعدّ المقاطع وحده يخلط بينهما.
        const full = /^elos-db:\/\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/i.exec(target);
        if (full) dbPaths.add(full[1]);

        // ① المسار في عنوان الحلقة المحلية: `fetch(\`${base}/api/sync/check\`)`.
        //    `main.js` يعترض 127.0.0.1 ويحوّله إلى `elos-db://<tail>`، فالنداء
        //    يصل إلى معالجنا وإن لم يكتب `elos-db://` في الشجرة. بلا هذا
        //    الكشف كان `api/sync/check` يُقرأ «بلا مستهلك» وهو يُنادى 5 مرات.
        const viaBase = /^\$\{[^}]*\}\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/i.exec(target);
        if (viaBase) dbPaths.add(viaBase[1]);
        // ①ب مضيف متغيّر بمنفذ: `fetch(\`http://${ip}:${port}/api/network/ping\`)`
        //    في شاشات الترخيص/الشبكة — المستهلك موجود والمسار بعد المضيف.
        const viaHost = /^https?:\/\/\$\{[^}]*\}(?::\$\{[^}]*\})?\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/i.exec(target);
        if (viaHost) dbPaths.add(viaHost[1]);
      }

      // ② المسار في نصّ عاديّ خارج `fetch`: `pos.js:10966`
      //    (`let walletUrl = 'elos-db://drawer-wallets-balance'`) ثم
      //    `fetch(walletUrl)`. الماسح الأول لا يرى النصّ لأنه لا يلي `fetch(`.
      for (const m of line.matchAll(/['"`]elos-db:\/\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/gi)) {
        dbPaths.add(m[1]);
      }

      // ③ المسار في دالة مساعدة: `api('branches/current')`، `apiFn('held-settings')`،
      //    `req('branches/current')`. هذه الدوال تفتح `elos-db://` + المسار،
      //    فالمستهلك موجود والنداء غير مكتوب بـ`fetch` مباشرةً.
      for (const m of line.matchAll(/\b(?:api|apiFn|req|request|post|_clientAction|ownerPost)\(\s*['"`]\/?([a-z0-9-]+(?:\/[a-z0-9-]+)*)(?:\?[^'"`]*)?['"`]/gi)) {
        dbPaths.add(m[1]);
      }

      // ④ المسار ملصوقًا بعنوان الحلقة المحلية:
      //    `fetch('http://127.0.0.1:' + port + '/mobile-link/invite')`.
      //    الماسح الأول يرى المضيف فقط، فيُقرأ المسار «بلا مستهلك» وهو
      //    يُنادى فعلًا من شاشات الربط والإعدادات.
      for (const m of line.matchAll(/\+\s*['"`]\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)['"`]/gi)) {
        dbPaths.add(m[1]);
      }
    });
  }

  assert.deepStrictEqual(external, [], `نداء إلى مضيف خارجي:\n${external.join('\n')}`);
  assert.ok(fetchCalls > 100, `نداءات fetch: ${fetchCalls}`);
  assert.ok(loopback > 0, 'لا نداء للحلقة المحلية — الاعتراض بلا موضوع');
  assert.ok(dbFetches.size > 20, `مسارات elos-db مختلفة: ${dbFetches.size}`);

  // مضيف متغيّر لمسار شبكة صريح (settings.js قسم الشبكة) كشاشات الشبكة.
  const strayTemplated = templated.filter((t) => !/(license|network|first-setup)/.test(t.file)
    && !/\/api\/network\//.test(t.target));
  assert.deepStrictEqual(strayTemplated, [],
    `مضيف متغيّر خارج شاشات الترخيص/الشبكة: ${strayTemplated.map((t) => `${t.file}:${t.line}`).join(', ')}`);

  // ولا واحدة منها خارج ما يعرفه معالجنا أو يُعاد محايدًا
  const known = new Set(Object.keys(ROUTES));
  const implemented = [...dbFetches].filter((r) => known.has(r));

  // الثمانية الأصلية ما زالت تُنادى — لا شيء انكسر عند التوسيع
  for (const r of ['accessory-sale', 'clients', 'clients-add', 'devices', 'inventory', 'return-invoice', 'return-sale', 'sell']) {
    assert.ok(implemented.includes(r), `المسار «${r}» لم يعد يُنادى`);
  }

  // والاتجاه الآخر: لا مسار منفَّذ لا تناديه الشجرة. التنفيذ بلا مستهلك
  // كود ميت، والتوسيع في المرحلة 10 كان سيُدخل مسارات لا يطلبها أحد.
  //
  // استثناءان مسمّيان، كلاهما «المستهلك موجود والماسح لا يراه»:
  //
  //   `login` — شاشتهم تناديه بـ`authBridge.sendLoginAttempt`
  //   (`js/login-screen.js:554`) → IPC → نفس دالة `POST /login`.
  //
  //   `held-invoices/detail` — المسار الديناميكي يُنادى بمعرّف في آخره:
  //   `apiFn(\`held-invoices/${heldId}\`)` (`pos-held-core.js:240`). الماسح
  //   يرى `held-invoices` وحدها لأن ما بعد `${}` ليس نصًّا. والمسار في
  //   `ROUTES` مفتاحه `held-invoices/detail` لأن `DYNAMIC` يطابقه بـregex.
  const VIA_IPC = new Map([
    ['login', 'js/login-screen.js:554 sendLoginAttempt'],
    // بيانات تجريبية: واجهتنا المملوكة تناديها عبر storeBridge/IPC
    // بثوابت ROUTES، فالماسح الحرفي لا يرى fetch — والمستهلك موجود.
    ['demo/status', 'owned-ui/demo/demo-seed.js storeBridge.api(ROUTES.status)'],
    ['demo/seed', 'owned-ui/demo/demo-seed.js storeBridge.api(ROUTES.seed)'],
  ]);
  const VIA_TEMPLATE = new Map([
    ['held-invoices/detail', 'pos-held-core.js:240 apiFn(`held-invoices/${heldId}`)'],
  ]);
  // مسار خادم بلا مستهلك في الشجرة — **عندهم أيضًا**.
  //
  // ليس كودًا ميتًا كتبناه: `barcode-config` مسجَّل في `ROUTE_AUTHZ`
  // (`middleware.js:518`) وله معالجان (`db.js:35213` · `35223`)، وبحثٌ في
  // `elos-full/renderer` كله لا يجد نداءً واحدًا له. فالشاشة لا تقرأه،
  // ويقرأه عميل خارجي (تطبيق الموبايل / خدمة الباركود). حذفه كان يعني
  // «تكافؤًا» ناقصًا لمسار قائم في الأصل، وإبقاءه بلا تسجيل هنا كان يعني
  // كودًا لا يمرّ من هذه البوابة. التصريح هنا هو الحلّ الثالث: يبقى، ويُعلَن.
  const VIA_EXTERNAL = new Map([
    ['barcode-config', 'db.js:35213 · لا نداء في elos-full/renderer — مسار عميل خارجي'],
    ['meta/accessories-columns', 'db.js:26138 · لا نداء في elos-full/renderer — تُقرأ من عميل خارجي'],
    ['settings/check-setup', 'db.js:3695 · لا نداء في elos-full/renderer — بوّابة إقلاع لعميل خارجي'],
    ['inventory-sku-by-code', 'db.js:5007 · لا نداء في elos-full/renderer — يخدمه ماسح ملصق خارجي (نقطة البيع م4)'],
    ['accessory-return', 'db.js:27333 · لا نداء في elos-full/renderer — مسجَّل في ACL فقط؛ نُفِّذ لأثره المالي الكامل (درج + خزنة + عمولة + نقاط + دفتر مورد)'],
    ['account-adjustments', 'db.js:13774 · لا نداء في elos-full/renderer — مسار تقارير/دعم يُنادى من عميل خارجي؛ نُفِّذ بفرقَي العميل والمورد كما في الأصل'],
    ['branch-transfers/items', 'db.js:15743 · لا نداء في elos-full/renderer (تحقّق بـgrep على الشجرة كلها) — قائمة أصناف مخزن للشحن، بقيت في العقد ويخدمها عميل خارجي'],
    ['branch-transfers/my-warehouses', 'db.js:15775 · لا نداء في elos-full/renderer (تحقّق بـgrep) — مخازن فرعي للشحن؛ الصفحة تجيب المخازن من `warehouses` مباشرة'],
    ['accessory-sales', 'db.js:26997 · لا نداء في elos-full/renderer — صفحة accessory-sales عندهم تقرأ `accessory-movements` لا هذا المسار؛ نُفِّذ لوفاء العقد'],
    ['accessory-purchase-returns', 'db.js:10197 · يُنادى عبر متغيّر (`req(ep.purchaseReturns)` في item-purchases-adapter.js) فالماسح الحرفي لا يراه — والمستهلك موجود في الشجرتين'],
    ['integrity-check', 'db.js:5133 · لا نداء في elos-full/renderer (تحقّق بـgrep على الشجرة كلها: لا يظهر إلا في db/middleware.js:521) — مسار دعم/تشخيص للمدير، نُفِّذ لوفاء العقد ولأثره في كشف دفتر غير سليم'],
    ['old-returns-status', 'db.js:31830 · لا نداء في elos-full/renderer (تحقّق بـgrep: لا يظهر إلا في db/middleware.js:439) — شاشة إصلاح قديمة؛ نُفِّذت لوفاء العقد (عدّ + عرض + قائمة مستخدمين)'],
    ['fix-old-returns', 'db.js:31751 · لا نداء في elos-full/renderer (تحقّق بـgrep: لا يظهر إلا في db.js وميدلوير الصلاحيات) — زر إصلاح للمدير في شاشة قديمة؛ نُفِّذ لأن شقيقه `old-returns-status` منفَّذ، وترك الزر بلا مسار يجعل الشاشة تعِد بما لا تفعله'],
    ['employee-deductions-apply', 'db.js:22469 · لا نداء في elos-full/renderer (تحقّق بـgrep على الشجرة كلها: لا يظهر إلا في db.js) — الحجز يقع داخل `employee-salary-add` نفسها؛ بقي المسار في العقد فبقاؤه منفَّذًا شرط تكافؤ'],
    ['cash-drawer-balance', 'db.js:31621 · لا نداء في elos-full/renderer (تحقّق بـgrep: لا يظهر إلا في db.js:31622 وdb/middleware.js:345) — رصيد الدرج يقرأه عميل خارجي؛ نُفِّذ لوفاء العقد ولأنه شقيق التحويل للدرج (`safe-to-drawer-transfer`) الذي يكتب فيه'],
    ['partner-draws', 'db.js:16447 · لا نداء في elos-full/renderer (تحقّق بـgrep: الوحيد المستدعى هو `partner-draws-due` في partners.html:1427؛ المسار نفسه لا يظهر في الشجرة) — قائمة كل المسحوبات؛ الشاشة تقرأ المستحقّة فقط، والقائمة للموبايل/عميل خارجي؛ نُفِّذت لوفاء العقد'],
    ['attendance-sessions', 'db.js:21991 · لا نداء في أي ريندرر (4.3.1 ولا عندنا) — فترات حضور لعميل موبايل/LAN؛ نُفِّذت لوفاء العقد بعد أن كانت 501'],
    ['attendance-session-add', 'db.js:22006 · لا نداء في أي ريندرر — إضافة فترة حضور لعميل موبايل/LAN؛ نُفِّذت لوفاء العقد'],
    ['user-shift/open', 'db.js:19670 · لا نداء في أي ريندرر — فتح شفت مستخدم لعميل موبايل/LAN؛ نُفِّذ لوفاء العقد بعد أن كان 501'],
    ['user-shift/current', 'db.js:19706 · لا نداء في أي ريندرر — الشفت المفتوح وملخصه لعميل موبايل/LAN؛ نُفِّذ لوفاء العقد'],
    ['user-shift/ledger', 'db.js:19742 · لا نداء في أي ريندرر — دفتر درج الشفت لعميل موبايل/LAN؛ نُفِّذ لوفاء العقد'],
    ['repairs/summary', 'db.js:34134 · لا نداء في elos-full/renderer (تحقّق بـgrep على الشجرة كلها) — ملخّص لوحة الصيانة لعميل خارجي؛ نُفِّذ لوفاء العقد'],
    ['repairs/invoice-number', 'db.js:37494 · لا نداء في elos-full/renderer (تحقّق بـgrep على الشجرة كلها) — رقم الفاتورة التالي يطلبه عميل/شاشة طباعة خارجية؛ نُفِّذ لوفاء العقد'],
    ['repairs/shift/preview', 'db.js:37788 · لا نداء في elos-full/renderer (تحقّق بـgrep: الشجرة تنادي `shift-cash` و`shift-details` فقط) — معاينة الشفت قبل التقفيل لعميل خارجي؛ نُفِّذ لوفاء العقد'],
    ['repairs/shift/closings', 'db.js:37921 · لا نداء في elos-full/renderer (تحقّق بـgrep على الشجرة كلها) — أرشيف تقفيلات الشفت لعميل خارجي؛ نُفِّذ لوفاء العقد'],
    ['held-purchases', 'db/held-purchases.js:598 · لا نداء في elos-full/renderer (grep: ثلاثة نداءات قوالب فقط لـ/context و/pay و/cancel) — إنشاء طلب الشراء من الموبايل (createPurchase mobile) والقائمة لعميل خارجي؛ شاشة المعلّقات تقرأ `held-invoices?kind=purchase`'],
    ['held-purchases/detail', 'db/held-purchases.js:604 · لا نداء في elos-full/renderer — تفاصيل طلب الشراء لعميل الموبايل/الخارجي؛ الشاشة تفتحه عبر `held-invoices/:id`؛ المسار في ROUTES مفتاحه held-purchases/detail لأن DYNAMIC يطابقه بـregex'],
    ['transfers-report', 'db.js:28806 · لا نداء في elos-full/renderer (grep: الشاشة تقرأ `transfers-daily-report` حتى في تبويب المدة) — ملخص التحويلات المستقلة لعميل تقارير خارجي؛ نُفِّذ لوفاء عقد 4.3.1'],
    // مسارات مملوكة (exec-*) بلا شاشة مورّد تناديها — مستهلكها واجهة
    // مملوكة/عميل خارجي/فعل مدير صريح، وكلها مختبرة ومحروسة صلاحيةً:
    ['storefront/item', 'exec-store-devices · تفاصيل صنف لواجهة متجر العميل العامة؛ معاينة S5 تقرأ catalog ولا تفتح item بعد'],
    ['update/check', 'exec-licence-updater · فعل مدير صريح (HOST_ONLY)؛ الفحص الدوري في main لا ينادي المسار'],
    ['update/download', 'exec-licence-updater · فعل مدير صريح (HOST_ONLY) — لا تنزيل صامتًا أبدًا'],
    ['update/install', 'exec-licence-updater · فعل مدير صريح (HOST_ONLY) — لا تثبيت صامتًا أبدًا'],
    ['wa-queue/enqueue', 'exec-store-devices · إدراج واتساب بصلاحية مبيعات؛ في قائمة store:api المملوكة ولا شاشة مورّد تناديه'],
    ['wa-queue/status', 'exec-store-devices · حالة طابور واتساب بصلاحية مبيعات؛ في قائمة store:api المملوكة ولا شاشة مورّد تناديه'],
    // Track A: مسارات أصل بلا مستهلك في الشجرة عندهم أيضًا — عميل
    // خارجي/جهاز LAN/أداة إعداد، وكلها مختبرة في parity-auth-settings-branches:
    ['setup/status', 'db.js:23080 · لا نداء في renderer — حالة إعداد لعميل خارجي'],
    ['setup/create-admin', 'db.js:23089 · لا نداء في renderer — أول مدير لعميل خارجي، حارسه عدد المستخدمين'],
    ['license/check-user-limit', 'db.js:2948 · لا نداء في renderer — حدّ مستخدمين لعميل خارجي'],
    ['api/lock/acquire', 'db.js:3611 · لا نداء في renderer — تنسيق أقفال بين أجهزة LAN'],
    ['api/lock/release', 'db.js:3639 · لا نداء في renderer — تنسيق أقفال بين أجهزة LAN'],
    ['api/lock/check', 'db.js:3663 · لا نداء في renderer — تنسيق أقفال بين أجهزة LAN'],
    ['api/lock/list', 'db.js:3681 · لا نداء في renderer — قائمة أقفال للمدير/عميل خارجي'],
    // PR #88 mass-readiness: مسارات عقد 4.3.1 نُفِّذت ومختبرة في
    // mass-readiness، ولا نداء لها في renderer الشجرتين (grep) — عميل خارجي/LAN:
    ['check-cash-balance', 'db.js:5164 · كفاية درج محفظة لمبلغ — لا نداء في renderer الشجرتين'],
    ['drawer-guard-balance', 'db.js:32204 · درج + خزنة نفس المحفظة — لا نداء في renderer الشجرتين'],
    ['wallet-balance', 'db.js:32224 · صافي دفتر اليوم لمحفظة — الظهور في renderer صنف CSS فقط'],
    ['summary', 'db.js:4543 · ملخص مخزون/خزنة/إكسسوارات — لا نداء حرفي في renderer الشجرتين'],
  ]);
  // مسارات 4.3.1 بلا مستهلك في الشجرة الحالية — الشاشة نفسها إضافة 4.3.1.
  //
  // المتجر كله جديد في 4.3.1 (store.html + store-requests، دلتا موثّقة)،
  // وشجرة الـrenderer عندنا نسخة البائع 4.2.0 كما هي — لا شاشة متجر فيها
  // أصلًا (grep على الشجرة كلها: صفر نداء). المسارات منفَّذة ومثبتة
  // بمقارنة 4.3.1 (دفعات 11/12)، والمستهلك واجهة S5 المملوكة (src/owned-ui) عدا client-returnable-items. حذفها كان
  // يعني تكافؤًا ناقصًا، وإبقاؤها بلا تصريح كان يعني كودًا لا يمرّ من
  // هذه البوابة — فتُعلَن هنا بأسمائها، وأي مسار جديد بلا مستهلك يفشل.
  const VIA_431_UI = new Map([
    ['client-returnable-items', '4.3.1 POS bulk-return — مستهلكه overlay مملوك src/owned-ui/pos-parity عبر storeBridge/IPC لا fetch حرفي'],
  ]);
  const uncalled = [...known].filter((r) => {
    if (dbFetches.has(r) || dbPaths.has(r)) return false;
    if (VIA_IPC.has(r) || VIA_TEMPLATE.has(r) || VIA_EXTERNAL.has(r) || VIA_431_UI.has(r)) return false;
    return true;
  }).sort();
  assert.deepStrictEqual(uncalled, [], `مسارات منفَّذة لا تناديها الشجرة: ${uncalled.join(', ')}`);
});

// ══════════════════════════════════════════════════════════════════
// t72 — الإقلاع الحقيقي
// ══════════════════════════════════════════════════════════════════

test('t72 — التطبيق يُقلع على app.html: الشريط 40، الرئيسية نشطة، 1440×900', { timeout: 240000 }, () => {
  // FIXTURE  تشغيل Electron حقيقي في مجلد مؤقت
  // ADDS     (أ) الإقلاع ينتهي بصفر ويكتب boot-home.json
  //          (ب) المقاس 1440×900، والشريط 40 عنصرًا (39 من شجرتهم + متجر S5 المملوك) و6 مجموعات
  //          (ج) تقرير البدائل مكتوب وفيه نداءات
  const out = tempDir('elos-p9-boot-');
  const electron = require('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // وإلا صار Electron نسخة Node بلا نوافذ

  // 🔒 عزلتان لا ثالثة لهما:
  //  (١) `ELOS_DATA_DIR` — وإلا كتبت الحَمالة في **قاعدة التطبيق الحقيقية**:
  //      البذر التجريبي كان يزرع owner/manager/cashier في `data/db/elos.db`،
  //      فيفتح المالك التطبيق فيجد حسابات لم يسجّلها ويظنّ أن التسجيل وقع وحده.
  //  (٢) `--user-data-dir` — قفل النسخة الواحدة مفتاحه مجلد userData؛ فلو كان
  //      التطبيق مفتوحًا عند الإنسان خرجت الحَمالة في التوّ «بصفر» بلا عمل.
  const dataDir = path.join(out, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  env.ELOS_DATA_DIR = dataDir;

  const launch = electronCommand(electron, [
    '.', '--phase9', out, '--size', '1440x900',
    `--user-data-dir=${path.join(out, 'user-data')}`,
  ], env);
  const res = spawnSync(launch.command, launch.args, {
    cwd: ROOT,
    encoding: 'utf8',
    env,
    timeout: 200000,
  });

  const stdout = res.stdout || '';
  assert.strictEqual(res.status, 0, `Electron خرج بـ${res.status}\n${stdout.slice(-2000)}\n${(res.stderr || '').slice(-2000)}`);
  assert.match(stdout, /\{"ok":true/, 'حَمالة الإقلاع لم تُعلن النجاح');

  const boot = JSON.parse(fs.readFileSync(path.join(out, 'boot-home.json'), 'utf8'));
  // المرحلة 14 (S5): الإقلاع صار يهبط على **صفحة الدخول المختارة** لصاحب
  // الجلسة، لا على app.html عارية. للمالك (admin) الصفحة الأولى المسموحة هي
  // الرئيسية، فالرابط `app.html#home` — والـhash هو ما يقرأه موجّههم.
  assert.strictEqual(boot.href, 'app://elos/app.html#home', 'المستند هو مستندهم على صفحة الدخول');
  assert.deepStrictEqual(boot.size, [1440, 900], 'مقاس المحتوى');
  assert.strictEqual(boot.dockItems, 40, 'عناصر الشريط: 39 بائع + 1 متجر S5');
  assert.strictEqual(boot.dockGroups, 6, 'المجموعات المنسدلة');
  assert.strictEqual(boot.activeRoute, 'home', 'الرئيسية نشطة عند الإقلاع');
  assert.match(boot.fontFamily, /Tajawal/, 'خطهم وصل من القرص');

  const bridge = boot.bridge;
  assert.strictEqual(bridge.authBridge, 'object', 'authBridge مُعرَّض');
  assert.strictEqual(bridge.printBridge, 'object', 'printBridge مُعرَّض');
  assert.strictEqual(bridge.elosHeld, 'object', 'elosHeld مُعرَّض');
  assert.strictEqual(bridge.api, 'undefined', 'api لا يُعرَّض — api.js عندهم يكتبه');
  assert.strictEqual(bridge.platform, process.platform, 'ELOS_PLATFORM حقيقي');

  const report = JSON.parse(fs.readFileSync(path.join(out, 'stub-report.json'), 'utf8'));
  assert.ok(report.calls.length > 10, `نداءات الإقلاع: ${report.calls.length}`);
  assert.ok(report.calls[0].calls >= report.calls[report.calls.length - 1].calls, 'مرتّب تنازليًا');
  assert.deepStrictEqual(report.blockedHosts, [], 'لا مضيف خرج — كل شيء محلي');

  const pos = JSON.parse(fs.readFileSync(path.join(out, 'boot-pos.json'), 'utf8'));
  assert.strictEqual(pos.activeRoute, 'pos', 'نقطة البيع تُفتح من الشريط');
  assert.match(pos.iframeSrc || '', /pos\.html/, 'صفحتهم في الإطار');

  // t73/t78/t145 يقرأون artifacts/ — وهي gitignored، فاستنساخ نظيف لا
  // يملكها وكانوا حمرًا بلا ذنب كود. إقلاع t72 الطازج هو مصدرها الشرعي:
  // ننسخ مخرجاته إليها بدل الاعتماد على بقايا تشغيل سابق على قرص أحد.
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  for (const name of ['home.png', 'pos.png', 'stub-report.json']) {
    fs.copyFileSync(path.join(out, name), path.join(ARTIFACTS, name));
  }
  const phase14 = path.join(ROOT, 'artifacts', 'phase14');
  fs.mkdirSync(phase14, { recursive: true });
  fs.copyFileSync(path.join(out, 'stub-report.json'), path.join(phase14, 'stub-report.json'));

  cleanup(out);
});

// ══════════════════════════════════════════════════════════════════
// t73 — اللقطتان، وحالة البصمة للملفين اللذين ترسمانهما
// ══════════════════════════════════════════════════════════════════

test('t73 — لقطتا 1440×900 موجودتان، وصفحتاهما مطابقتان لبصمتهما', () => {
  // FIXTURE  artifacts/phase9/home.png · pos.png + tools/vendor-manifest.json
  // ADDS     (أ) كل صورة PNG بعرض 1440 وارتفاع 900 بالضبط، وحجم معقول
  //          (ب) app.html وpos.html اللذان ترسمانهما: البصمة على القرص = البيان
  const manifest = readManifest();
  const byPath = new Map(manifest.files.map((f) => [f.path, f]));

  for (const name of ['home.png', 'pos.png']) {
    const file = path.join(ARTIFACTS, name);
    assert.ok(fs.existsSync(file), `اللقطة غائبة: ${name}`);
    const buf = fs.readFileSync(file);
    assert.strictEqual(buf.readUInt32BE(16), 1440, `${name}: العرض`);
    assert.strictEqual(buf.readUInt32BE(20), 900, `${name}: الارتفاع`);
    assert.ok(buf.length > 50_000, `${name}: حجم ${buf.length} — لقطة فارغة؟`);
  }

  for (const page of ['app.html', 'pos.html', 'pages/home.html']) {
    const entry = byPath.get(page);
    assert.ok(entry, `${page} غائب عن البيان`);
    const body = fs.readFileSync(path.join(RENDERER, page));
    assert.strictEqual(body.length, entry.bytes, `${page}: الحجم تغيّر`);
    const hash = require('crypto').createHash('sha256').update(body).digest('hex');
    assert.strictEqual(hash, entry.sha256, `${page}: البصمة تغيّرت`);
  }
});
