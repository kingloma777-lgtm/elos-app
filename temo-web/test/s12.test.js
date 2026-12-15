'use strict';
// Phase 20, S4 — the content panel.
//
// What this file has to prove, in the brief's words: change the hero in the
// panel, publish, see it live with no deploy; restore a previous version and
// see it revert; and a script tag cannot survive the editor.
//
// The last one is the reason the sanitiser lives on the server. A test that
// posts `<script>` and then greps the rendered page is the only kind of proof
// that means anything, because the browser is not in the trust boundary.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const siteContent = require('../src/site-content');

const PASS = 'OperatorPass!1';

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

async function signedIn(base) {
  await h.db.q('DELETE FROM sessions');
  const hash = await h.auth.hashPassword(PASS);
  const existing = await h.db.one('SELECT id FROM operators WHERE username = ?', ['owner']);
  if (existing) {
    await h.db.q('UPDATE operators SET pass_hash = ?, disabled = 0 WHERE id = ?', [hash, existing.id]);
  } else {
    await h.createOperator('owner', PASS);
  }

  const c = h.client(base);
  const login = await c.req('/op/login', {
    method: 'POST',
    form: { username: 'owner', password: PASS, next: '/op' },
  });
  assert.equal(login.status, 302, 'login must redirect');

  const page = await c.req('/op/content');
  assert.equal(page.status, 200, 'the editor renders');
  return { c, token: c.csrf(page.text) };
}

/** يبني جسم multipart كما يبنيه المتصفح: حقل `_csrf` ثم الملف. */
function multipartBody(boundary, filename, bytes, csrf) {
  return Buffer.concat([
    Buffer.from(`--${boundary}\r\n`),
    Buffer.from('Content-Disposition: form-data; name="_csrf"\r\n\r\n'),
    Buffer.from(String(csrf)),
    Buffer.from(`\r\n--${boundary}\r\n`),
    Buffer.from(`Content-Disposition: form-data; name="image"; filename="${filename}"\r\n`),
    Buffer.from('Content-Type: application/octet-stream\r\n\r\n'),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8 '),
  Buffer.alloc(24, 0x11),
]);

test('P20-S4.1 the editor renders with every field the page uses', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);
    const page = await c.req('/op/content');
    for (const field of [
      'topbar_text',
      'hero_headline',
      'hero_lede',
      'hero_proof',
      'hero_image',
      'pain_title',
      'module_title',
      'why_point_title',
      'step_title',
      'faq_q',
      'screen_key',
      'prices_annual_amount_egp',
      'cta_submit',
    ]) {
      assert.ok(page.text.includes(`name="${field}"`), `the form must carry ${field}`);
    }
    assert.ok(token, 'csrf token present');
  });
});

test('P20-S4.2 saving a draft does not change the live page', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);
    const before = await (await fetch(base + '/')).text();

    const saved = await c.req('/op/content', {
      method: 'POST',
      form: { _csrf: token, hero_headline: 'عنوان لسه ما اتنشرش' },
    });
    assert.equal(saved.status, 200);

    const after = await (await fetch(base + '/')).text();
    assert.ok(!after.includes('عنوان لسه ما اتنشرش'), 'the draft must not leak to visitors');
    assert.equal(after, before, 'the live page is byte-identical after a draft save');
  });
});

test('P20-S4.3 publish makes the change live with no deploy, and writes one audit row', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);

    await c.req('/op/content', {
      method: 'POST',
      form: { _csrf: token, hero_headline: 'كاشير بيشتغل ولو النت قطع' },
    });

    const auditsBefore = await h.db.q(
      "SELECT COUNT(*) AS n FROM audit WHERE action = 'site_content.published'"
    );

    const published = await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });
    assert.equal(published.status, 200);

    const live = await (await fetch(base + '/')).text();
    assert.ok(live.includes('كاشير بيشتغل ولو النت قطع'), 'the published headline is live');

    const auditsAfter = await h.db.q(
      "SELECT COUNT(*) AS n FROM audit WHERE action = 'site_content.published'"
    );
    assert.equal(
      Number(auditsAfter[0].n) - Number(auditsBefore[0].n),
      1,
      'exactly one audit row per publish'
    );

    const row = await h.db.one('SELECT version FROM site_content WHERE id = 1');
    assert.ok(Number(row.version) >= 2, 'publishing increments the version');
  });
});

test('P20-S4.4 a script tag cannot survive the editor', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);

    const attack = '<script>alert(1)</script>عنوان عادي';
    const saved = await c.req('/op/content', {
      method: 'POST',
      form: {
        _csrf: token,
        hero_headline: attack,
        hero_lede: '<img src=x onerror="alert(2)">وصف',
        faq_q: '<iframe src="https://evil.example"></iframe>سؤال',
      },
    });
    assert.equal(saved.status, 200);

    // 1. What was stored is already clean — the sanitiser runs before the write.
    const stored = await h.db.one('SELECT draft FROM site_content WHERE id = 1');
    const draft = typeof stored.draft === 'string' ? JSON.parse(stored.draft) : stored.draft;
    assert.ok(!String(draft.hero.headline).includes('<'), 'no angle brackets stored');
    assert.ok(!String(draft.hero.headline).includes('script'), 'the script body is gone');
    assert.ok(!String(draft.hero.lede).includes('onerror'), 'the event handler is gone');
    assert.ok(!String(draft.faq[0].q).includes('iframe'), 'the iframe is gone');
    assert.equal(draft.hero.headline, 'عنوان عادي', 'the harmless text survives');

    // 2. And the published page cannot contain it either.
    await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });
    const live = await (await fetch(base + '/')).text();
    assert.ok(!live.includes('<script>alert(1)</script>'), 'the raw script tag is not on the page');
    assert.ok(!live.includes('onerror'), 'no inline handler on the page');
  });
});

test('P20-S4.5 restore brings the previous version back and publish reverts the page', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);

    await c.req('/op/content', { method: 'POST', form: { _csrf: token, hero_headline: 'النسخة الأولى' } });
    await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });
    const first = await (await fetch(base + '/')).text();
    assert.ok(first.includes('النسخة الأولى'));

    // رقم نسخة هذا الاختبار نفسه. قاعدة البيانات مشتركة بين الاختبارات، فلو
    // أخذنا "أول نشر في الجدول" لحصلنا على نشر اختبار سابق.
    const mine = await h.db.q(
      "SELECT id FROM site_content_versions WHERE action = 'publish' ORDER BY id DESC LIMIT 1"
    );

    await c.req('/op/content', { method: 'POST', form: { _csrf: token, hero_headline: 'النسخة التانية' } });
    await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });
    const second = await (await fetch(base + '/')).text();
    assert.ok(second.includes('النسخة التانية'), 'the newer version is live');

    // استرجاع نسخة "النسخة الأولى" إلى المسوّدة.
    assert.equal(mine.length, 1, 'this publish is in the history');

    const restored = await c.req('/op/content/restore', {
      method: 'POST',
      form: { _csrf: token, version_id: mine[0].id },
    });
    assert.equal(restored.status, 200);

    // المسوّدة رجعت، والصفحة لسه على التانية لحد النشر.
    const stillSecond = await (await fetch(base + '/')).text();
    assert.ok(stillSecond.includes('النسخة التانية'), 'restore alone must not change the live page');

    await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });
    const reverted = await (await fetch(base + '/')).text();
    assert.ok(reverted.includes('النسخة الأولى'), 'publishing the restored draft reverts the page');
    assert.ok(!reverted.includes('النسخة التانية'), 'the newer headline is gone');
  });
});

test('P20-S4.6 an upload rejects a non-image, and the old image stays until publish', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);
    const boundary = '----temoTestBoundary';

    // 1. نصّ عادي بامتداد صورة يُرفض: النوع يُقرأ من البايتات.
    const fake = await c.req('/op/content/image?key=till', {
      method: 'POST',
      raw: multipartBody(boundary, 'evil.webp', Buffer.from('this is not an image'), token),
      contentType: `multipart/form-data; boundary=${boundary}`,
    });
    assert.equal(fake.status, 200);
    assert.ok(fake.text.includes('مش صورة مقبولة'), 'a text file is refused even with a .webp name');

    // 2. صورة حقيقية تُقبل وتُكتب في المسوّدة.
    const ok = await c.req('/op/content/image?key=till', {
      method: 'POST',
      raw: multipartBody(boundary, 'till.webp', WEBP, token),
      contentType: `multipart/form-data; boundary=${boundary}`,
    });
    assert.equal(ok.status, 303, 'a good upload redirects back to the editor');

    const draft = await siteContent.getDraft();
    const till = draft.content.screens.find((s) => s.key === 'till');
    assert.match(till.image, /^\/assets\/uploads\/[a-f0-9]{16}\.webp$/, 'the path is generated, not supplied');

    // 3. المسوّدة فيها الصورة، والصفحة الحيّة لسه من غيرها.
    const liveBeforePublish = await (await fetch(base + '/')).text();
    assert.ok(!liveBeforePublish.includes(till.image), 'the new image is not live before publishing');

    await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });
    const liveAfterPublish = await (await fetch(base + '/')).text();
    assert.ok(liveAfterPublish.includes(till.image), 'the image goes live on publish');
    assert.ok(liveAfterPublish.includes('id="screens"'), 'the screens section appears once a real image exists');

    // 4. الصورة تُخدم فعلًا من القرص.
    const asset = await fetch(base + till.image);
    assert.equal(asset.status, 200, 'the uploaded image is served');
  });
});

test('P20-S4.7 the preview is behind login and is not indexable', async () => {
  await h.withServer(async (base) => {
    // بدون جلسة: تحويل لتسجيل الدخول، ولا محتوى.
    const anon = await fetch(base + '/op/content/preview', { redirect: 'manual' });
    assert.equal(anon.status, 302);
    assert.match(anon.headers.get('location') || '', /\/op\/login/);

    const { c } = await signedIn(base);
    await c.req('/op/content', { method: 'POST', form: { _csrf: c.csrf((await c.req('/op/content')).text), hero_headline: 'مسوّدة مش منشورة' } });

    const preview = await c.req('/op/content/preview');
    assert.equal(preview.status, 200);
    assert.ok(preview.text.includes('مسوّدة مش منشورة'), 'the preview shows the draft');
    assert.match(preview.headers.get('x-robots-tag') || '', /noindex/);

    const live = await (await fetch(base + '/')).text();
    assert.ok(!live.includes('مسوّدة مش منشورة'), 'the live page still hides the draft');
  });
});

// ---------------------------------------------------------------------------
// S0 — the funnel is honest. Every call to action on the page must point at
// something that exists: an in-page section that is actually rendered, or a
// route that answers without an error.
// ---------------------------------------------------------------------------
test('P20-S0.1 every call to action resolves to something that exists', async () => {
  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();

    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));

    // 1. كل رابط داخلي `#...` له قسم فعلي في الصفحة.
    const fragments = [...new Set(hrefs.filter((h) => h.startsWith('#')))];
    assert.ok(fragments.length >= 4, 'the page offers several in-page destinations');
    for (const frag of fragments) {
      assert.ok(ids.has(frag.slice(1)), `anchor ${frag} must match a rendered id`);
    }

    // 2. كل مسار داخلي يردّ بلا خطأ.
    const paths = [...new Set(hrefs.filter((h) => h.startsWith('/')))];
    for (const path of paths) {
      const res = await fetch(base + path, { redirect: 'manual' });
      assert.ok(res.status < 400, `${path} answered ${res.status}`);
    }

    // 3. ولا زر تحميل لنسخة غير موجودة: الصفحة لا تعد بملف.
    assert.ok(!/تحميل|download/i.test(html), 'the page must not promise a download');
    const release = await fetch(base + '/api/releases/latest', { redirect: 'manual' });
    assert.ok(release.status >= 400, 'and there is indeed no release to download');
  });
});
