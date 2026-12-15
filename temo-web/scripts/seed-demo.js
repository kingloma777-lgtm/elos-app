#!/usr/bin/env node
'use strict';
// Fills a development database with a realistic picture: a few accounts in
// different states, payments, leads, one published release. Development only —
// it writes rows directly and never runs on the host.
//
//   node scripts/seed-demo.js
const db = require('../src/db');
const domain = require('../src/domain');
const audit = require('../src/audit');
const { ensureOperator, seedAccount } = require('./lib/seed');

(async () => {
  const operator = await ensureOperator();

  const cafe = await seedAccount({
    shopName: 'كافيه النخلة',
    ownerName: 'أحمد سيد',
    governorate: 'القاهرة',
    plan: 'annual',
    branches: [
      { name: 'الفرع الرئيسي', plan: 'annual', expiresInDays: 240 },
      { name: 'فرع المعادي', plan: 'annual', expiresInDays: -12 },
    ],
  });

  const market = await seedAccount({
    shopName: 'سوبر ماركت الوفاء',
    ownerName: 'منى عبد الله',
    governorate: 'الجيزة',
    plan: 'lifetime',
    branches: [{ name: 'الفرع الرئيسي', plan: 'lifetime', expiresInDays: null }],
  });

  const bakery = await seedAccount({
    shopName: 'مخبز الصباح',
    ownerName: 'حسن فؤاد',
    governorate: 'الإسكندرية',
    plan: 'trial',
    branches: [{ name: 'الفرع الرئيسي', plan: 'trial', expiresInDays: 9 }],
  });

  const pharmacy = await seedAccount({
    shopName: 'صيدلية النور',
    ownerName: 'سارة كامل',
    governorate: 'الدقهلية',
    plan: 'annual',
    status: 'suspended',
    branches: [{ name: 'الفرع الرئيسي', plan: 'annual', expiresInDays: 120 }],
  });

  const rows = [
    [cafe, 4800, 'instapay', 'IP-2026-8841', 'confirmed'],
    [cafe, 4800, 'instapay', 'IP-2026-7712', 'confirmed'],
    [market, 13500, 'bank', 'BANK-2026-1190', 'confirmed'],
    [pharmacy, 4800, 'vodafone_cash', 'VF-778812', 'pending'],
  ];
  for (const [accountId, amount, method, reference, state] of rows) {
    await db.q(
      'INSERT INTO payments (account_id, amount_egp, method, reference, received_at, recorded_by, state) VALUES (?,?,?,?,?,?,?)',
      [accountId, amount, method, reference, domain.addDays(new Date(), -20), 'operator:' + operator.username, state]
    );
  }

  const leads = [
    ['بقالة الأمانة', '01098765432', 'الجيزة', 'new'],
    ['حلواني الشام', '01122334455', 'القاهرة', 'contacted'],
    ['محل ورد', '01233445566', 'الإسكندرية', 'won'],
  ];
  for (const [shop, whatsapp, gov, state] of leads) {
    await db.q(
      'INSERT INTO leads (shop_name, whatsapp, governorate, source, created_at, state) VALUES (?,?,?,?,?,?)',
      [shop, whatsapp, gov, 'landing', domain.addDays(new Date(), -2), state]
    );
  }

  await db.q('DELETE FROM releases WHERE version = ?', ['1.5.0']);
  await db.q(
    'INSERT INTO releases (version, released_at, min_supported, forced, url, sha256, notes, created_at) VALUES (?,?,?,?,?,?,?,?)',
    [
      '1.5.0',
      domain.addDays(new Date(), -9),
      '1.3.0',
      0,
      'https://downloads.example.com/temo-1.5.0.exe',
      'c0ffee'.padEnd(64, '0'),
      'تحسين سرعة الطباعة وتقرير الوردية',
      new Date(),
    ]
  );

  await audit.log({
    actor_type: 'operator',
    actor_id: operator.id,
    account_id: pharmacy,
    action: 'account.suspended',
    detail: { reason: 'مشكلة في الدفع' },
    reason: 'الدفعة اترجعت مرتين',
  });

  console.log('seeded:', { cafe, market, bakery, pharmacy });
  await db.pool.end();
})().catch(async (err) => {
  console.error('seed failed:', err.message);
  try {
    await db.pool.end();
  } catch {}
  process.exit(1);
});
