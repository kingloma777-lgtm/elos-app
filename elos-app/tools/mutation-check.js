'use strict';

/**
 * جدول الطفرات — هل الاختبار يمسك العيب، أم يمرّ عليه؟
 *
 * لكل طفرة: نغيّر سطرًا واحدًا في كودنا (لا في شجرتهم)، نشغّل الاختبار
 * الموجّه، ثم نُعيد الملف ونتأكد أن بايتاته عادت كما كانت. الطفرة التي
 * **تنجو** (الاختبار يبقى أخضر) عيبٌ في الاختبار لا في الكود.
 *
 * التشغيل: `node tools/mutation-check.js` — لا يكتب شيئًا دائمًا.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

const MUTATIONS = [
  {
    id: 'M1',
    what: 'branch_id مُهمَل — useBranch يصفّر النطاق دائمًا',
    file: 'src/main/db-views.js',
    find: 'branchOverride = Number(id) || 0;',
    to: 'branchOverride = 0;',
    test: 't143',
    guard: 'ربط الفرع',
  },
  {
    id: 'M2',
    what: 'فحص الصلاحية يمرّر الجميع',
    file: 'src/main/authz.js',
    find: '  if (!permissions || !permissions.resources) return false;',
    to: '  return true;',
    test: 't141',
    guard: 'النداء المباشر لا يخترق',
  },
  {
    id: 'M3',
    what: 'انتهاء الجلسة مُهمَل',
    file: 'src/main/auth.js',
    find: '    if (at >= Number(row.expires_at)) {',
    to: '    if (false) {',
    test: 't138',
    guard: 'الجلسة تنتهي',
  },
  {
    id: 'M4',
    what: 'التحقق من كلمة المرور يقبل أي شيء',
    file: 'src/main/auth.js',
    find: '  if (!storedHash || !storedSalt) return false;',
    to: '  return true;',
    test: 't136',
    guard: 'كلمة المرور',
  },
  {
    id: 'M5',
    what: 'البوابة تخدم بلا جلسة',
    file: 'src/main/elos-db.js',
    find: '      if (!session) return fail(\'غير مصرح - يرجى تسجيل الدخول\', 401);',
    to: '      if (!session && false) return fail(\'غير مصرح - يرجى تسجيل الدخول\', 401);',
    test: 't137',
    guard: 'بلا جلسة',
  },
  {
    id: 'M6',
    what: 'current-user-role يردّ صلاحيات ثابتة لا صلاحيات المستخدم',
    file: 'src/main/elos-db.js',
    find: '        permissions: s.permissions,',
    to: '        permissions: { homePage: \'pos.html\', pages: [\'*\'], resources: { \'*\': { read: true, write: true, delete: true } }, capabilities: {} },',
    test: 't140',
    guard: 'شكل current-user-role',
  },
  {
    id: 'M7',
    what: 'ملح ثابت — نفس الكلمة تعطي نفس التجزئة',
    file: 'src/main/auth.js',
    find: '  return crypto.randomBytes(SALT_BYTES).toString(\'hex\');',
    to: '  return \'00\'.repeat(SALT_BYTES);',
    test: 't136',
    guard: 'كلمة المرور',
  },
  {
    id: 'M8',
    what: 'الخروج لا يمحو الجلسة',
    file: 'src/main/elos-db.js',
    find: '      if (sid) ctx.auth.destroySession(sid);',
    to: '      if (sid && false) ctx.auth.destroySession(sid);',
    test: 't139',
    guard: 'الخروج',
  },

  // ══════════════════════════════════════════════════════════════════
  // المرحلة 14 — ثماني طفرات، الست الأولى إلزامية في الموجز.
  // كل واحدة تُغيّر سطرًا في كودنا ثم يُعاد الملف ببصمته.
  // ══════════════════════════════════════════════════════════════════
  {
    id: 'M9',
    what: 'مسار بديل يردّ قيمة معقولة بدل استعلام (my-sales-target)',
    file: 'src/main/elos-db.js',
    find: "    async run(ctx, _request) { return json(ctx.views.mySalesTarget(ctx.session ? ctx.session.userId : 0)); },",
    to: "    async run(ctx, _request) { return json({ target: 50000, achieved: 0, pct: 0 }); },",
    test: 't154',
    guard: 'هدف البائع من employees',
    suite: 'phase14.test.js',
  },
  {
    id: 'M10',
    what: 'حقل بيان يُعاد حسابه من CTE بدل قراءته من البيان (gross_profit)',
    file: 'src/main/db-views.js',
    find: '        gross_profit: statement.gross_profit,',
    to: '        gross_profit: row.pr,',
    test: 't159',
    guard: 'حرفيات البيان العشرة',
    suite: 'phase14.test.js',
  },
  {
    id: 'M11',
    what: 'شاشة المستخدمين تقرأ جدول users بدل auth_users',
    file: 'src/main/auth.js',
    find: '    return conn.prepare(`${USER_ROW} ORDER BY u.id`).all();',
    to: "    return conn.prepare('SELECT id, username, full_name AS display_name, role, is_active FROM users ORDER BY id').all();",
    test: 't160',
    guard: 'مستخدم من شاشتهم يدخل',
    suite: 'phase14.test.js',
  },
  {
    id: 'M12',
    what: 'معادلة الخزنة بلا طرح الخارج (balance = داخل فقط)',
    file: 'src/main/db-views.js',
    find: '    if (!(days > 0)) return { balance: row.net };',
    to: '    if (!(days > 0)) return { balance: row.flow_in };',
    test: 't90',
    guard: 'main-safe-balance',
    suite: 'wiring.test.js',
  },
  {
    id: 'M13',
    what: 'entryPage يهبط بلا فحص صلاحية الصفحة',
    file: 'src/main/entry-page.js',
    find: '    if (!allPages && !pages.includes(item.page)) continue;',
    to: '    if (false) continue;',
    test: 't162',
    guard: 'كل دور يهبط على صفحة مسموحة',
    suite: 'phase14.test.js',
  },
  {
    id: 'M14',
    what: 'المطابقة تُسقط المسارات غير المسجَّلة بصمت',
    file: 'tools/route-reconcile.js',
    find: '  }).sort((a, b) => (b.boot ? b.boot.calls : 0) - (a.boot ? a.boot.calls : 0) || a.route.localeCompare(b.route));',
    to: '  }).filter((r) => r.registered).sort((a, b) => (b.boot ? b.boot.calls : 0) - (a.boot ? a.boot.calls : 0) || a.route.localeCompare(b.route));',
    test: 't145',
    guard: 'المطابقة تغطي كل مسار',
    suite: 'phase14.test.js',
  },
  {
    id: 'M15',
    what: 'shortages يمرّر التكلفة للجميع بلا بوابة',
    file: 'src/main/elos-db.js',
    find: "      const canCost = authz.check(ctx.session ? ctx.session.permissions : null, 'purchases', 'GET') === null;",
    to: '      const canCost = true;',
    test: 't158',
    guard: 'التكلفة بصلاحية',
    suite: 'phase14.test.js',
  },
  {
    id: 'M16',
    what: 'held-invoices يردّ مصفوفة لمكان كائن',
    file: 'src/main/db-views.js',
    find: '  function heldInvoices(url, session) {',
    to: '  function heldInvoices(url, session) { return [];',
    test: 't157',
    guard: 'held-invoices كائن',
    suite: 'phase14.test.js',
  },
  {
    id: 'M17',
    what: 'مقارنة الساعة بالرقم الأعلى مُهمَلة — التراجع يمرّ بلا تجميد',
    file: 'src/backend/clock.js',
    find: '    if (behindBy <= TOLERANCE_MS) {',
    to: '    if (true) {',
    test: 't180',
    guard: 'التراجع يُجمّد التجربة',
    suite: 'licence-clock.test.js',
  },
  {
    id: 'M18',
    what: 'الرقم الأعلى يتبع الساعة الراجعة — أي أنه ينقص',
    file: 'src/backend/clock.js',
    find: '    if (seen > row.highWater) {',
    to: '    if (true) {',
    test: 't180',
    guard: 'الرقم لا ينقص',
    suite: 'licence-clock.test.js',
  },
  {
    id: 'M19',
    what: 'kid مُهمَل — يُجرَّب أي مفتاح حتى ينجح أحدها',
    file: 'src/backend/licence-client.js',
    find: '  const publicKey = trust.get(kid);',
    to: '  const publicKey = trust.get(kid) || (trust.kids || []).map((k) => trust.get(k)).find(Boolean);',
    test: 't194',
    guard: 'kid كاذب يُرفض',
    suite: 'licence-trust.test.js',
  },
  {
    id: 'M20',
    what: 'المفتاح التجريبي يُحمَّل دائمًا — بناء الشحن يثق به',
    file: 'src/backend/trust.js',
    find: '  const includeTest = opts.includeTest === true;',
    to: '  const includeTest = true;',
    test: 't192',
    guard: 'الشحن لا يثق بالتجريبي',
    suite: 'licence-trust.test.js',
  },
  {
    id: 'M21',
    what: 'مفتاح يورده الردّ يُصدَّق حين لا يوجد kid',
    file: 'src/backend/licence-client.js',
    find: '  if (typeof kid !== \'string\' || !kid) return null;',
    to: '  if (typeof kid !== \'string\' || !kid) return envelope.public_key ? JSON.parse(Buffer.from(payload, \'base64url\').toString(\'utf8\')) : null;',
    test: 't197',
    guard: 'الردّ لا يورّد مفتاحًا',
    suite: 'licence-trust.test.js',
  },
];

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function run(test, suite) {
  const file = suite || 'auth.test.js';
  const res = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', `--test-name-pattern=${test}`, path.join(ROOT, 'tests', file)],
    { cwd: ROOT, encoding: 'utf8', timeout: 300000 }
  );
  const out = (res.stdout || '') + (res.stderr || '');
  const fail = (out.match(/^# fail (\d+)/m) || [, '?'])[1];
  const pass = (out.match(/^# pass (\d+)/m) || [, '?'])[1];
  return { status: res.status, fail: Number(fail), pass: Number(pass), out };
}

function main() {
  const rows = [];

  // خط الأساس: الاختبار نفسه أخضر قبل أي طفرة
  const base = run('t13|t14', 'auth.test.js');
  rows.push({ id: '—', what: 'خط الأساس (بلا طفرة)', guard: 'الكل', result: base.fail === 0 ? 'أخضر' : 'أحمر', killed: '—' });

  for (const m of MUTATIONS) {
    const file = path.join(ROOT, m.file);
    const original = fs.readFileSync(file);
    const before = sha(original);
    const src = original.toString('utf8');

    if (!src.includes(m.find)) {
      rows.push({ id: m.id, what: m.what, guard: m.guard, result: 'لم تُطبَّق', killed: 'المرساة غائبة' });
      continue;
    }

    fs.writeFileSync(file, src.replace(m.find, m.to));

    let res;
    try {
      res = run(m.test, m.suite);
    } finally {
      fs.writeFileSync(file, original);
      const after = sha(fs.readFileSync(file));
      if (after !== before) throw new Error(`${m.file}: لم يُستعَد كما كان (${before} → ${after})`);
    }

    rows.push({
      id: m.id,
      what: m.what,
      guard: `${m.guard} (${m.test})`,
      result: res.fail > 0 ? 'أُمسكت' : '**نجت**',
      killed: res.fail > 0 ? `فشل ${res.fail}` : 'لا فشل',
    });
  }

  const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - String(s).length));
  process.stdout.write('\n| # | الطفرة | الحارس | النتيجة | الدليل |\n|---|---|---|---|---|\n');
  for (const r of rows) {
    process.stdout.write(`| ${r.id} | ${r.what} | ${r.guard} | ${r.result} | ${r.killed} |\n`);
  }
  const survivors = rows.filter((r) => r.result.includes('نجت'));
  process.stdout.write(`\nالطفرات: ${MUTATIONS.length} · أُمسكت: ${MUTATIONS.length - survivors.length} · نجت: ${survivors.length}\n`);
  if (survivors.length) {
    process.stdout.write(`النجاة: ${survivors.map((s) => s.id).join(', ')}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { MUTATIONS, run };
