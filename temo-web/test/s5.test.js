'use strict';
// S5 — the landing page: Arabic and RTL throughout, prices only from the config
// file, a lead that is stored before WhatsApp is even opened, and two policy
// pages that admit they need a lawyer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const config = require('../src/config');

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

function viewFiles(dir = path.join(__dirname, '..', 'src', 'views'), acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) viewFiles(full, acc);
    else if (entry.name.endsWith('.ejs')) acc.push(full);
  }
  return acc;
}

test('S5.1 the landing page is Arabic and RTL from the first byte', async () => {
  await h.withServer(async (base) => {
    const res = await fetch(base + '/');
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(html, /<html lang="ar" dir="rtl">/);
    assert.match(html, /تيمو/);
    assert.match(html, /كاشير/);
    assert.match(html, /name="shop_name"/);
    assert.match(html, /name="whatsapp"/);
    // No third-party font or script: the page must render offline and fast.
    assert.ok(!/fonts\.googleapis|cdn\./.test(html));
  });
});

test('S5.2 prices come from config/prices.json and nowhere else', async () => {
  const original = config.prices.plans.annual.amount_egp;
  try {
    config.prices.plans.annual.amount_egp = 7777;
    await h.withServer(async (base) => {
      const html = await (await fetch(base + '/')).text();
      assert.ok(html.includes('7,777'), 'the page must reflect the config value at request time');
      assert.ok(!html.includes('4,800'), 'the old amount must disappear with it');
    });
  } finally {
    config.prices.plans.annual.amount_egp = original;
  }
});

test('S5.3 no template contains a price literal', () => {
  const amounts = [
    config.prices.plans.annual.amount_egp,
    config.prices.plans.lifetime.amount_egp,
    config.prices.addons.mobile_seat.amount_egp,
  ].filter((n) => Number(n) > 0);

  const offenders = [];
  for (const file of viewFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    for (const amount of amounts) {
      const raw = String(amount);
      const grouped = amount.toLocaleString('en-US');
      for (const needle of new Set([raw, grouped])) {
        if (text.includes(needle)) {
          offenders.push(`${path.relative(process.cwd(), file)} contains "${needle}"`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('S5.4 the lead is written before WhatsApp is opened', async () => {
  await h.withServer(async (base) => {
    const res = await fetch(base + '/lead', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        shop_name: 'بقالة الأمانة',
        whatsapp: '01098765432',
        governorate: 'الجيزة',
      }).toString(),
      redirect: 'manual',
    });

    assert.equal(res.status, 303);
    const location = res.headers.get('location');
    assert.match(location, /^\/lead\/thanks\?t=/);

    // The row exists regardless of whether any messaging app ever opened.
    const lead = await h.db.one("SELECT * FROM leads WHERE whatsapp = '01098765432'");
    assert.ok(lead, 'the lead must be stored');
    assert.equal(lead.shop_name, 'بقالة الأمانة');
    assert.equal(lead.governorate, 'الجيزة');
    assert.equal(lead.state, 'new');
    assert.equal(lead.source, 'landing');

    const thanks = await fetch(base + location);
    const html = await thanks.text();
    assert.equal(thanks.status, 200);
    assert.match(html, /https:\/\/wa\.me\/201012345678/, 'thanks button chats with support, not the lead');
    assert.ok(!html.includes('wa.me/201098765432'), 'never a self-chat with the lead number');
    assert.match(html, /بقالة الأمانة/);
  });
});

test('S5.5 a bad lead is refused and stores nothing', async () => {
  const before = await h.db.one('SELECT COUNT(*) AS n FROM leads');
  await h.withServer(async (base) => {
    const res = await fetch(base + '/lead', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ shop_name: '', whatsapp: 'not-a-number' }).toString(),
    });
    assert.equal(res.status, 422);
    assert.match(await res.text(), /رقم واتساب صحيح/);
  });
  const after = await h.db.one('SELECT COUNT(*) AS n FROM leads');
  assert.equal(Number(after.n), Number(before.n));
});

test('S5.6 a forged thank-you token is refused', async () => {
  await h.withServer(async (base) => {
    const res = await fetch(base + '/lead/thanks?t=abc.def');
    assert.equal(res.status, 410);
  });
});

test('S5.7 both policy pages are reachable and marked as needing a lawyer', async () => {
  await h.withServer(async (base) => {
    for (const [path_, title] of [
      ['/terms', 'شروط الاستخدام'],
      ['/refund', 'سياسة الاسترداد'],
    ]) {
      const res = await fetch(base + path_);
      const html = await res.text();
      assert.equal(res.status, 200, `${path_} must be reachable`);
      assert.match(html, new RegExp(title));
      assert.match(html, /تحتاج مراجعة محامٍ قبل النشر/, `${path_} must carry the lawyer banner`);
      assert.match(html, /مسودة/);
    }

    const refund = await (await fetch(base + '/refund')).text();
    assert.ok(
      refund.includes(String(config.refundWindowDays)),
      'the refund window must come from config'
    );

    // No invented jurisdiction claim.
    for (const claim of ['القانون المصري', 'محاكم القاهرة', 'وفقًا لقانون']) {
      assert.ok(!refund.includes(claim), `the refund page must not claim: ${claim}`);
    }
    const terms = await (await fetch(base + '/terms')).text();
    assert.ok(!terms.includes('القانون المصري'), 'the terms page must not claim a jurisdiction');
    assert.match(terms, /يُستكمل بعد المراجعة القانونية/);
  });
});

test('S5.8 the stylesheet is written for RTL with logical properties', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', 'app.css'), 'utf8');
  assert.match(css, /margin-inline/);
  assert.match(css, /border-block/);
  // Physical left/right margins would break the mirroring.
  const physical = css.match(/margin-(left|right)\s*:/g) || [];
  assert.deepEqual(physical, [], 'use logical properties instead of margin-left/right');
});
