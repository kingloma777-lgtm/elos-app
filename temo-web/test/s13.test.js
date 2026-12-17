'use strict';
// Phase 21 — the page must sell a mobile-phone shop system, and must not lie.
//
// Three things are tested here because they are the ones that rot silently:
//
//   1. The trial length on the page is the number the server actually grants.
//      It used to be hard-coded at 14 while the server gave 7.
//   2. The page says what it is for — phone shops, in Egypt.
//   3. Every module card carries a status, and a module the code knows is not
//      built can never render as "جاهز".
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const config = require('../src/config');
const siteContent = require('../src/site-content');

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

test('P21.1 the trial length on the page is the one the server grants', async () => {
  const original = config.prices.plans.trial.days;
  try {
    config.prices.plans.trial.days = 9;
    await h.withServer(async (base) => {
      const html = await (await fetch(base + '/')).text();
      assert.ok(html.includes('تجربة ٩ أيام'), 'the CTA must say nine days');
      assert.ok(!html.includes('تجربة ٧ أيام'), 'and must not still say seven');
      // The FAQ and the form note carry the number too.
      assert.ok(html.includes('تجربة ٩ أيام على فرع واحد'), 'the FAQ answer follows the same source');
    });
  } finally {
    config.prices.plans.trial.days = original;
  }

  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();
    assert.ok(html.includes('تجربة ٧ أيام'), 'back to the real value');
  });
});

test('P21.2 the hero names the shop type and the country', async () => {
  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();
    const h1 = /<h1>([\s\S]*?)<\/h1>/.exec(html);
    assert.ok(h1, 'there is an h1');
    assert.match(h1[1], /موبيلات|موبايلات/, 'the headline names phone shops');
    assert.match(h1[1], /مصر/, 'the headline names the country');
    // The words a phone-shop owner searches for must appear somewhere real.
    for (const word of ['كاشير', 'مخزون', 'صيانة', 'تقارير', 'IMEI']) {
      assert.ok(html.includes(word), `the page must mention ${word}`);
    }
  });
});

test('P21.3 no module is claimed as ready unless the code says it is', async () => {
  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();

    // كل بطاقة وحدة لها شارة حالة، والعدد يطابق عدد الوحدات.
    const liveBadges = (html.match(/badge-live/g) || []).length;
    const soonBadges = (html.match(/badge-soon/g) || []).length;
    assert.equal(liveBadges + soonBadges, siteContent.MODULES.length, 'one badge per module');

    const expectedLive = siteContent.MODULES.filter((m) => m.status === 'live').length;
    assert.equal(liveBadges, expectedLive, 'the live count matches the code, not the copy');

    // الوحدات غير المبنية معلّمة «قريبًا» صراحةً.
    for (const m of siteContent.MODULES.filter((x) => x.status === 'soon')) {
      assert.ok(html.includes(m.title), `the card for ${m.key} is rendered`);
    }
    // All nine listed modules are live; the unbuilt store is excluded
    // from the list entirely rather than badged. Soon count must match
    // the code exactly, whatever it is.
    assert.equal(soonBadges, siteContent.MODULES.filter((m) => m.status === 'soon').length);
  });
});

test('P21.4 the module status cannot be flipped from the editor', async () => {
  // محاولة إرسال حالة من النموذج لا تغيّر شيئًا: الحالة من الكود.
  const next = siteContent.normalise({
    modules: siteContent.MODULES.map((m) => ({ key: m.key, title: m.title, body: m.body, status: 'live' })),
  });
  for (const m of next.modules) {
    const source = siteContent.MODULES.find((x) => x.key === m.key);
    assert.equal(m.status, source.status, `${m.key} keeps its real status`);
  }
});

test('P21.5 no invented customers, ratings or percentages', async () => {
  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();
    // '٠٪ نسبة من مبيعاتك' is the honest zero-commission fact, not an
    // invented rating/percentage claim; strip it before the check.
    const claims = html.replace(/٠٪/g, '');
    for (const forbidden of ['٪', '%', 'عميل سعيد', 'تقييم', 'نجوم', 'ألف محل', 'أكثر من']) {
      assert.ok(!claims.includes(forbidden), `the page must not claim: ${forbidden}`);
    }
  });
});

test('P21.6 no download button, and the release endpoint is still empty', async () => {
  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();
    assert.ok(!/تحميل|download|\.exe|\.dmg/i.test(html), 'no download promise anywhere');

    const release = await fetch(base + '/api/releases/latest', { redirect: 'manual' });
    assert.ok(release.status >= 400, 'and there is no release to download');
  });
});

test('P21.7 every section the brief asks for is on the page, in order', async () => {
  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();
    const order = ['topbar', 'hero', 'facts', 'pain', 'modules', 'why', 'plans', 'how', 'start', 'faq'];
    let cursor = -1;
    for (const marker of order) {
      const at = html.indexOf(marker === 'topbar' ? 'class="topbar"' : `id="${marker}"`);
      const position = marker === 'hero' || marker === 'facts' ? html.indexOf(`class="${marker}`) : at;
      assert.ok(position > cursor, `${marker} appears after the previous section`);
      cursor = position;
    }
    assert.ok(html.includes('wa-sticky'), 'the sticky WhatsApp CTA is present');
  });
});
