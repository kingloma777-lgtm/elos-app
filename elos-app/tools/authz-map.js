'use strict';

/**
 * خريطة الصلاحيات — من شجرة مرجعهم إلى مستندٍ واحد.
 *
 * الغرض: أن يكون كل نصّ صلاحية نستعمله **مقروءًا من كودهم**، لا مكتوبًا
 * باليد هنا. الأداة لا تخمّن: تقرأ الكتل الثلاث التي تحكم الصلاحيات عندهم
 * وتحلّها في `vm` (لا `require` — لا تنفيذ لأي شيء يلمس قاعدة أو شبكة):
 *
 *   1. `db/middleware.js`  PERMISSIONS · DEFAULT_ROLE_TEMPLATES · ROUTE_AUTHZ
 *   2. `renderer/spa/app.js`  تسجيل المسارات (`permissions: [...]`) و
 *      `ELOS_PERMISSION_ROUTE_MAP` و`ROUTE_PERMISSION_FAMILY`
 *   3. `renderer/app.html`  عناصر الشريط التسعة والثلاثين
 *
 * المخرجات:
 *   docs/permissions.md       — الجدول والعدّ (S1.2)
 *   src/main/authz.gen.json   — ما يقرأه وقت التشغيل (فرض الصلاحية)
 *
 * التشغيل: `node tools/authz-map.js` (يطبع العدّ) · `--write` (يكتب الملفين)
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

/**
 * شجرة مرجعهم ليست جزءًا من هذا المستودع، وليست بالضرورة بجواره: المستودع
 * انتقل إلى مجلّد أب، فصار `..` لا يشير إليها. لا نخمّن ولا ننسخ: نجرّب
 * مواضع معروفة، ويسبقها `ELOS_REFERENCE_ROOT` إن ضُبط.
 */
function referenceRoot() {
  const candidates = [
    process.env.ELOS_REFERENCE_ROOT,
    path.join(ROOT, '..', 'elos-full'), // الجوار المباشر (الوضع القديم)
    path.join(ROOT, '..', '..', 'elos-full'), // بعد انتقال المستودع مجلّدًا أعمق
  ].filter(Boolean);
  for (const dir of candidates) {
    if (!fs.existsSync(path.join(dir, 'db', 'middleware.js'))) continue;
    // المرجع الوظيفي 4.3.1 فقط: شجرة أقدم (4.2.0) تعطي خريطة مختلفة
    // بصمت، فنتحقق من الإصدار المعلن قبل أي قراءة.
    let version = null;
    try {
      version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
    } catch (_e) { /* لا package.json مقروء */ }
    if (version !== '4.3.1') {
      throw new Error(
        `شجرة المرجع في ${dir} إصدارها ${version || 'غير معروف'} وليست 4.3.1. ` +
          'اضبط ELOS_REFERENCE_ROOT على استخراج 4.3.1 للقراءة فقط (المجلد الذي يحوي db/middleware.js وpackage.json بإصدار 4.3.1).'
      );
    }
    return dir;
  }
  throw new Error(
    'لم أجد شجرة مرجعهم. اضبط ELOS_REFERENCE_ROOT على استخراج ELOS 4.3.1 للقراءة فقط (المجلّد الذي يحوي db/middleware.js). ' +
      'جُرّبت: ' + candidates.join(' · ')
  );
}

const THEIR_ROOT = referenceRoot();
const THEIR_DB = path.join(THEIR_ROOT, 'db.js');
const THEIR_MW = path.join(THEIR_ROOT, 'db', 'middleware.js');
const RENDERER = path.join(ROOT, 'src', 'renderer');

const DOCS_OUT = path.join(ROOT, 'docs', 'permissions.md');
const JSON_OUT = path.join(ROOT, 'src', 'main', 'authz.gen.json');

// ══════════════════════════════════════════════════════════════════
// أدوات قراءة
// ══════════════════════════════════════════════════════════════════

// مرجع 4.3.1 المستخرج من asar نهايات أسطره CRLF؛ بلا تطبيع يفشل
// البحث عن '\n}\n' فتختفي قواعد getResourceFromRoute كلها بصمت.
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

/** رقم السطر (١-based) لأول موضع يطابق `re` في `src`. */
function lineOf(src, re) {
  const m = re.exec(src);
  if (!m) return null;
  return src.slice(0, m.index).split('\n').length;
}

/**
 * يستخرج كتلة تبدأ بـ`marker` وتنتهي بأول `};` في أول عمود.
 * `marker` يُطابق بداية السطر، حتى لا نلتقط ذكرًا داخل تعليق.
 */
function block(src, marker) {
  const start = src.search(new RegExp('^[ \\t]*' + marker, 'm'));
  if (start < 0) throw new Error(`لم أجد الكتلة: ${marker}`);
  const tail = /\n[ \t]*\};/.exec(src.slice(start));
  if (!tail) throw new Error(`لم أجد نهاية الكتلة: ${marker}`);
  const end = start + tail.index;
  return { text: src.slice(start, end + tail[0].length).trim(), line: src.slice(0, start).split('\n').length };
}

/** يحلّ تعبيرًا حرفيًا (بيانات فقط) في سياق فيه `Object` وحده. */
function literal(expr) {
  return vm.runInNewContext('(' + expr + ')', Object.create(null), { timeout: 2000 });
}

// ══════════════════════════════════════════════════════════════════
// 1 — نموذج الصلاحيات عندهم
// ══════════════════════════════════════════════════════════════════

function readMiddleware() {
  const src = read(THEIR_MW);

  // ── PERMISSIONS: مصفوفات read/write/delete لكل دور ──
  const permsBlock = block(src, 'const PERMISSIONS = \\{');
  const PERMISSIONS = literal(permsBlock.text.replace(/^const PERMISSIONS = /, '').replace(/;$/, ''));

  // ── DEFAULT_ROLE_TEMPLATES: القالب الكامل (صفحات + موارد + قدرات) ──
  const tplBlock = block(src, 'const DEFAULT_ROLE_TEMPLATES = \\{');
  const TEMPLATES = literal(tplBlock.text.replace(/^const DEFAULT_ROLE_TEMPLATES = /, '').replace(/;$/, ''));

  // ── ROUTE_AUTHZ: السجل الصريح — مسار ← مورد/فعل ──
  const authzBlock = block(src, 'const ROUTE_AUTHZ = \\{');
  const helpers = ['const A = ', 'const R = ', 'const SESSION_SCOPED = '].map((m) => {
    const re = new RegExp('^' + m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.*$', 'm');
    const found = re.exec(src);
    if (!found) throw new Error(`لم أجد المساعد: ${m}`);
    return found[0];
  }).join('\n');

  const authzSrc = `${helpers}\nconst ROUTE_AUTHZ = ${authzBlock.text.replace(/^const ROUTE_AUTHZ = /, '').replace(/;$/, '')};`;
  const ROUTE_AUTHZ = vm.runInNewContext(authzSrc + '\nROUTE_AUTHZ;', Object.create(null), { timeout: 2000 });

  // ── ROUTE_AUTHZ_PREFIX: بادئات المسارات الديناميكية في السجل الصريح ──
  //
  // كانت **غير مستخرجة أصلًا**، وهذا كان خطأً حقيقيًا لا نقصًا في التقرير:
  // `getRouteAuthz` (`middleware.js:586`) يفحص `ROUTE_AUTHZ` ثم
  // `ROUTE_AUTHZ_PREFIX` **قبل** أن يبلغ `getResourceFromRoute`. فمسار مثل
  // `barcode-config/device` مصنَّف عندهم `settings/write`
  // (`middleware.js:537`) كان يسقط عندنا إلى `unknown` فيُرفض بـ403 لصاحب
  // الصلاحية الصحيحة. أربعة عشر عائلة مسارات كانت في هذا الوضع.
  const prefixStart = src.indexOf('const ROUTE_AUTHZ_PREFIX = [');
  if (prefixStart < 0) throw new Error('لم أجد ROUTE_AUTHZ_PREFIX');
  const prefixEnd = src.indexOf('\n];', prefixStart);
  if (prefixEnd < 0) throw new Error('لم أجد نهاية ROUTE_AUTHZ_PREFIX');
  const prefixLiteral = src.slice(prefixStart + 'const ROUTE_AUTHZ_PREFIX = '.length, prefixEnd + 3);
  const prefixSrc = `${helpers}\nconst ROUTE_AUTHZ_PREFIX = ${prefixLiteral.replace(/;$/, '')};`;
  const ROUTE_AUTHZ_PREFIX = vm.runInNewContext(
    prefixSrc + '\nROUTE_AUTHZ_PREFIX;', Object.create(null), { timeout: 2000 }
  );
  const authzPrefixRules = ROUTE_AUTHZ_PREFIX.map((item) => {
    const first = (item.entry && item.entry.requires && item.entry.requires[0]) || {};
    const res = Array.isArray(first.res) ? first.res.slice() : [first.res];
    return {
      prefix: item.prefix,
      res,
      // بلا فعل صريح ← الفعل من الطريقة (`R(A('sales'))` = كل الأفعال).
      action: first.action || null,
      method: item.method || null,
    };
  });

  // ── PAGE_PRIMARY_RESOURCE: صفحة ← موردها الأساسي ──
  const pageBlock = block(src, 'const PAGE_PRIMARY_RESOURCE = \\{');
  const PAGE_PRIMARY = literal(pageBlock.text.replace(/^const PAGE_PRIMARY_RESOURCE = /, '').replace(/;$/, ''));

  // ── getResourceFromRoute: قواعد البوادئ (تُقرأ نصًّا لا تُنفَّذ) ──
  const gStart = src.indexOf('function getResourceFromRoute(route) {');
  const gEnd = src.indexOf('\n}\n', gStart);
  const gBody = src.slice(gStart, gEnd + 3);
  const prefixRules = [];
  // ⚠️ الشرط الواحد قد يجمع أكثر من صيغة: `route === 'a' || route === 'b'`،
  //    أو `route === 'a' || route.startsWith('b/')` (middleware.js:640 · 657 ·
  //    664 · 693). القراءة القديمة بـregex مفردة كانت تُسقط الشروط المركّبة،
  //    فيسقط `technician-commissions` و`sales-commissions` و`marketing-audience`
  //    و`transfer-create/delete/breakdown` إلى `unknown` ويُرفض صاحب الصلاحية
  //    الصحيحة بـ403. هنا نقرأ كل سطر `return 'res'` ونجمع كل شروطه بالترتيب.
  for (const line of gBody.split('\n')) {
    const rm = /return '([^']+)';/.exec(line);
    if (!rm) continue;
    const res = rm[1];
    // `if (route === 'x') return 'y';` المفردة كانت تُضاف بعد قواعد البوادئ كلها؛
    // الحفاظ على ترتيب الأسطر هنا أقرب إلى دالتهم الأصلية (أول تطابق يفوز).
    for (const eq of line.matchAll(/route === '([^']+)'/g)) prefixRules.push([eq[1], res]);
    for (const pre of line.matchAll(/route\.startsWith\('([^']+)'\)/g)) prefixRules.push([pre[1], res]);
  }

  // القيم التي ترجعها الدالة كتصنيف داخلي لا كمورد قابل للمنح.
  const returns = new Set();
  let m;
  const reRet = /return '([a-z_]+)';/g;
  while ((m = reRet.exec(gBody))) returns.add(m[1]);

  return {
    PERMISSIONS, TEMPLATES, ROUTE_AUTHZ, ROUTE_AUTHZ_PREFIX, authzPrefixRules,
    PAGE_PRIMARY, prefixRules, returns,
    lines: {
      PERMISSIONS: permsBlock.line,
      TEMPLATES: tplBlock.line,
      ROUTE_AUTHZ: authzBlock.line,
      PAGE_PRIMARY: pageBlock.line,
      getResourceFromRoute: src.slice(0, gStart).split('\n').length,
      hasPermission: lineOf(src, /^function hasPermission\(/m),
      requireAuth: lineOf(src, /^function requireAuth\(/m),
      getUserPermissions: lineOf(src, /^function getUserPermissions\(/m),
    },
  };
}

// ══════════════════════════════════════════════════════════════════
// 2 — ما تقرأه الواجهة
// ══════════════════════════════════════════════════════════════════

function readSpaApp() {
  const src = read(path.join(RENDERER, 'spa', 'app.js'));

  // تسجيل المسارات: 'route': { ... permissions: ['x'] ... }
  const start = src.indexOf('router.registerAll({');
  const end = src.indexOf('\n  });', start);
  const body = src.slice(start, end);
  const routes = {};
  const re = /'([a-z0-9-]+)':\s*\{([\s\S]*?)\n    \}/g;
  let m;
  while ((m = re.exec(body))) {
    const inner = m[2];
    const p = /permissions:\s*\[([^\]]*)\]/.exec(inner);
    const list = p ? p[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) : [];
    routes[m[1]] = { permissions: list, line: src.slice(0, start + m.index).split('\n').length };
  }

  // ELOS_PERMISSION_ROUTE_MAP — كائن حرفي واحد طويل
  const mapLine = lineOf(src, /^window\.ELOS_PERMISSION_ROUTE_MAP = Object\.freeze\(/m);
  const mapStart = src.indexOf('Object.freeze(', src.indexOf('window.ELOS_PERMISSION_ROUTE_MAP'));
  const mapEnd = src.indexOf(');', mapStart);
  const routeMap = literal(src.slice(mapStart + 'Object.freeze('.length, mapEnd));

  // ROUTE_PERMISSION_FAMILY — في router.js
  const routerSrc = read(path.join(RENDERER, 'spa', 'router.js'));
  const famBlock = block(routerSrc, 'static ROUTE_PERMISSION_FAMILY = \\{');
  const family = literal(famBlock.text.replace(/^static ROUTE_PERMISSION_FAMILY = /, '').replace(/;$/, ''));

  return {
    routes, routeMap, family,
    lines: { map: mapLine, family: lineOf(routerSrc, /^  static ROUTE_PERMISSION_FAMILY = /m) },
  };
}

/** عناصر شريط التنقّل التسعة والثلاثون، بترتيب المستند. */
function readDock() {
  const src = read(path.join(RENDERER, 'app.html'));
  const dockStart = src.indexOf('id="app-dock"');
  const dockEnd = src.indexOf('</nav>', dockStart);
  const body = src.slice(dockStart, dockEnd);

  const items = [];
  const re = /<a class="nav-item[^"]*"([^>]*)>/g;
  let m;
  while ((m = re.exec(body))) {
    const attrs = m[1];
    const route = /data-route="([^"]+)"/.exec(attrs);
    if (!route) continue;
    const perm = /data-permission="([^"]+)"/.exec(attrs);
    const label = /<span class="nav-text"[^>]*>([^<]+)<\/span>/.exec(body.slice(m.index, m.index + 400));
    items.push({
      route: route[1],
      dataPermission: perm ? perm[1] : null,
      label: label ? label[1].trim() : null,
      line: src.slice(0, dockStart + m.index).split('\n').length,
    });
  }
  return { items, line: src.slice(0, dockStart).split('\n').length };
}

// ══════════════════════════════════════════════════════════════════
// 3 — التجميع
// ══════════════════════════════════════════════════════════════════

/** الفعل المشتق من الطريقة — نفس `normalizeAction` عندهم. */
function actionFor(method) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'DELETE') return 'delete';
  if (m === 'GET' || m === 'HEAD') return 'read';
  return 'write';
}

function build() {
  const mw = readMiddleware();
  const spa = readSpaApp();
  const dock = readDock();

  // ── كل نصّ صلاحية، ومن أين جاء ──
  const strings = new Map(); // string → { sources:Set, routes:Set, dock:Set }

  const note = (s, kind, where) => {
    if (!s) return;
    const row = strings.get(s) || { sources: new Set(), routes: new Set(), dock: new Set(), where: [] };
    row.sources.add(kind);
    if (where) row.where.push(where);
    strings.set(s, row);
  };

  // (أ) قوالب الأدوار — الموارد
  for (const [role, tpl] of Object.entries(mw.TEMPLATES)) {
    for (const res of Object.keys(tpl.resources || {})) {
      note(res, `قالب ${role}`, `middleware.js:${mw.lines.TEMPLATES}`);
    }
    for (const page of tpl.pages || []) {
      if (page !== '*') note(page, `صفحة ${role}`, `middleware.js:${mw.lines.TEMPLATES}`);
    }
  }

  // (ب) مصفوفة PERMISSIONS القديمة
  for (const [role, acts] of Object.entries(mw.PERMISSIONS)) {
    for (const list of Object.values(acts)) {
      for (const res of list) if (res !== '*') note(res, `مصفوفة ${role}`, `middleware.js:${mw.lines.PERMISSIONS}`);
    }
  }

  // (ج) السجل الصريح — هو المرجع الأدق
  const authzRoutes = {};
  for (const [key, spec] of Object.entries(mw.ROUTE_AUTHZ)) {
    if (spec && spec.session) { authzRoutes[key] = { session: true }; continue; }
    const clauses = (spec && spec.requires) || [];
    authzRoutes[key] = {
      requires: clauses.map((c) => ({ res: c.res.slice(), action: c.action || null })),
    };
    for (const c of clauses) {
      for (const r of c.res) {
        note(r, 'سجل المسارات', `middleware.js:${mw.lines.ROUTE_AUTHZ}`);
        strings.get(r).routes.add(key);
      }
    }
  }

  // (د) قواعد البوادئ
  for (const [, res] of mw.prefixRules) note(res, 'قواعد البوادئ', `middleware.js:${mw.lines.getResourceFromRoute}`);

  // (د٢) تصنيفات داخلية ترجعها نفس الدالة ولا يمنحها أي قالب
  for (const r of mw.returns) note(r, 'تصنيف داخلي', `middleware.js:${mw.lines.getResourceFromRoute}`);

  // (هـ) ما تطلبه الواجهة
  for (const [route, info] of Object.entries(spa.routes)) {
    for (const p of info.permissions) {
      note(p, 'راوتر الواجهة', `spa/app.js:${info.line}`);
      strings.get(p).dock.add(route);
    }
  }
  for (const [route, item] of Object.entries(spa.routeMap)) {
    if (item && item.resource) note(item.resource, 'خريطة الصفحات', `spa/app.js:${spa.lines.map}`);
  }

  // (و) مفاتيح الصفحات — من PAGE_PRIMARY، وهي القائمة الكانونية عندهم
  for (const page of Object.keys(mw.PAGE_PRIMARY)) {
    note(page, 'مفاتيح الصفحات', `middleware.js:${mw.lines.PAGE_PRIMARY}`);
  }

  // (ز) data-permission على عناصر الشريط
  for (const it of dock.items) {
    if (!it.dataPermission || it.dataPermission === 'admin') continue;
    note(it.dataPermission, 'data-permission', `app.html:${it.line}`);
  }

  // ── الفصل: موارد قابلة للمنح · مفاتيح صفحات · شبه-موارد ──
  // `*` محرف بدل، و`unknown`/`session`/`setup`/`auth` ترجعها
  // `getResourceFromRoute` كتصنيف داخلي ولا يمنحها أي قالب دور.
  const WILDCARD = '*';
  const PSEUDO = new Set(['unknown', 'session', 'setup', 'auth']);
  const isPage = (s) => s.endsWith('.html');
  const resources = [...strings.keys()].filter((s) => s !== WILDCARD && !PSEUDO.has(s) && !isPage(s)).sort();
  const pages = [...strings.keys()].filter((s) => isPage(s)).sort();
  const pseudo = [...strings.keys()].filter((s) => PSEUDO.has(s)).sort();

  // ── كل عنصر في الشريط ← صلاحيته ──
  const dockMap = dock.items.map((it, i) => {
    const route = spa.routes[it.route];
    const perms = route ? route.permissions.slice() : [];
    const family = spa.family[it.route] || null;
    const mapped = spa.routeMap[it.route] || null;
    // الصلاحية الفعلية = مورد المسار، أو مورد الصفحة، أو data-permission
    const resource = perms[0] || (mapped && mapped.resource) || (it.dataPermission && it.dataPermission !== 'admin' ? it.dataPermission : null);
    return {
      n: i + 1,
      route: it.route,
      label: it.label,
      permissions: perms,
      resource,
      page: family,
      dataPermission: it.dataPermission,
      registered: Boolean(route),
      line: it.line,
    };
  });

  const unmapped = dockMap.filter((d) => !d.resource && d.dataPermission !== 'admin');

  // ── القائمة النهائية للنصوص ──
  const all = [...strings.keys()].sort();

  // القدرات — تُفحص كحقول `permissions.capabilities.*` لا كموارد
  const caps = new Set();
  for (const tpl of Object.values(mw.TEMPLATES)) {
    for (const k of Object.keys(tpl.capabilities || {})) caps.add(k);
  }

  return {
    mw, spa, dock, dockMap, unmapped, strings, all, caps, authzRoutes,
    resources, pages, pseudo,
    counts: {
      strings: resources.length + pages.length,
      resources: resources.length,
      pages: pages.length,
      capabilities: caps.size,
      pseudo: pseudo.length,
      dock: dock.items.length,
      authzRoutes: Object.keys(mw.ROUTE_AUTHZ).length,
      prefixRules: mw.prefixRules.length,
      authzPrefixRules: mw.authzPrefixRules.length,
      sessionScoped: Object.values(mw.ROUTE_AUTHZ).filter((s) => s && s.session).length,
    },
  };
}

// ══════════════════════════════════════════════════════════════════
// 4 — الكتابة
// ══════════════════════════════════════════════════════════════════

const L = [];
const push = (...xs) => xs.forEach((x) => L.push(x));

function writeDoc(m) {
  const c = m.counts;

  push('# الصلاحيات — ما يفحصه كودهم فعلًا');
  push('');
  push('هذا المستند **مُولَّد**، لا مكتوب: `node tools/authz-map.js --write`.');
  push('كل صفٍّ مقروء من كتلة في شجرتهم — `db/middleware.js` و`renderer/spa/app.js`');
  push('و`renderer/app.html` — بأرقام أسطر، لا من الذاكرة.');
  push('');
  push('## المحصلة');
  push('');
  push('| البند | العدد |');
  push('|---|---|');
  push(`| **نصوص الصلاحيات — موارد** | **${c.resources}** |`);
  push(`| مفاتيح صفحات (\`pages.includes('x.html')\`) | ${c.pages} |`);
  push(`| **الإجمالي المفحوص** | **${c.strings}** |`);
  push(`| قدرات (\`permissions.capabilities.*\` — حقول لا موارد) | ${c.capabilities} |`);
  push(`| شبه-موارد داخلية (\`unknown\` · \`session\` · \`setup\` · \`auth\`) | ${c.pseudo} |`);
  push(`| مداخل السجل الصريح \`ROUTE_AUTHZ\` | ${c.authzRoutes} |`);
  push(`| منها مرتبط بالجلسة وحدها (\`SESSION_SCOPED\`) | ${c.sessionScoped} |`);
  push(`| قواعد بوادئ في \`getResourceFromRoute\` | ${c.prefixRules} |`);
  push(`| عناصر شريط التنقّل | ${c.dock} |`);
  push(`| منها بلا صلاحية (ظاهر للجميع بالبناء) | ${m.dockMap.filter((d) => !d.resource && !d.dataPermission).length} |`);
  push('');
  push(`**العدّ: ${c.resources} موردًا و${c.pages} مفتاح صفحة — ${c.strings} نصًّا يفحصه كودهم.**`);
  push("و`*` محرف بدل لا نصّ: `resources['*']` يعني كل الموارد، و`pages: ['*']`");
  push('تعني كل الصفحات. لا يُعدّ، ولا يمنحه إلا دور المالك.');
  push('');
  push('## النموذج في سطرين');
  push('');
  push('عندهم **لا** قائمة أسماء صلاحيات مسطّحة. `user.permissions` كائن واحد:');
  push('');
  push('```js');
  push('{');
  push("  homePage: 'pos.html',");
  push("  pages: ['pos.html', 'clients.html'],            // مفاتيح صفحات");
  push('  resources: { sales: { read: true, write: true, delete: true } },');
  push('  capabilities: { canViewCash: false, maxDiscountPercent: 0 }');
  push('}');
  push('```');
  push('');
  push('والفحص في مكانين لا ثالث لهما:');
  push('');
  push(`- \`spa/router.js:357\` \`checkPermissions(required)\` — \`resources[perm].read\` أو \`resources['*']\`.`);
  push(`- \`db/middleware.js:${m.mw.lines.hasPermission}\` \`hasPermission(session, resource, action)\` — نفس الكائن، لكن \`[action]\` لا \`read\` دائمًا.`);
  push('');
  push('فـ«نصّ الصلاحية» = **مفتاح** في `resources` (أو مفتاح صفحة في `pages`). لا شيء غيره.');
  push('');
  push('## جدول الموارد');
  push('');
  push('| # | المورد | يُفحص في | مسارات السجل | عناصر الشريط | يمنحه |');
  push('|---|---|---|---|---|---|');
  const grantedBy = (s) => {
    const who = [];
    for (const [role, tpl] of Object.entries(m.mw.TEMPLATES)) {
      const res = tpl.resources || {};
      if (res['*']) who.push(`${role} (\`*\`)`);
      else if (res[s]) who.push(role);
    }
    return who.join(' · ') || '**لا دور**';
  };
  m.resources.forEach((s, i) => {
    const row = m.strings.get(s);
    const where = [...new Set(row.where)].slice(0, 2).join(' · ') || '—';
    const routes = row.routes.size ? String(row.routes.size) : '—';
    const dock = [...row.dock].join(', ') || '—';
    push(`| ${i + 1} | \`${s}\` | ${where} | ${routes} | ${dock} | ${grantedBy(s)} |`);
  });
  push('');
  push('## مفاتيح الصفحات');
  push('');
  push('`pages` قائمة مفاتيح ملفات، لا مسارات. `spa/app.js:644` ينبّه أن');
  push('`index.html` و`cash.html` **ليس لهما ملف** — المفتاح باقٍ لأن تغييره');
  push('يكسر صلاحيات كل مستخدم قائم.');
  push('');
  push('| # | المفتاح | الصفحة التي يحكمها |');
  push('|---|---|---|');
  m.pages.forEach((s, i) => {
    const owners = Object.entries(m.mw.PAGE_PRIMARY).filter(([, r]) => r === s.replace('.html', '')).map(([p]) => p);
    const fam = Object.entries(m.spa.family).filter(([, f]) => f === s).map(([r]) => r);
    push(`| ${i + 1} | \`${s}\` | ${fam.length ? fam.join(', ') : (owners.join(', ') || '—')} |`);
  });
  push('');
  if (m.pseudo.length) {
    push('## شبه-موارد لا تُمنح');
    push('');
    push('ترجعها `getResourceFromRoute` كتصنيف داخلي، ولا يمنحها أي قالب دور:');
    push('');
    for (const p of m.pseudo) {
      push(`- \`${p}\` — ${p === 'session' ? 'بيانات الجلسة نفسها (`SESSION_SCOPED`)' :
        p === 'setup' ? 'مسارات التنصيب (`setup/`)، و`requireAuth` يعفيها قبل فحص الصلاحية' :
        p === 'auth' ? 'الدخول والخروج (`auth/`)' :
        'مسار غير مصنّف — يُسجَّل تحذيرًا ويُرفض لغير المالك'}`);
    }
    push('');
  }
  push('## الشريط: ٣٩ عنصرًا ← صلاحيتهم');
  push('');
  push('العمود «الصلاحية» هو **ما يقرّره كودهم**: مورد المسار المسجّل في');
  push('`spa/app.js`، وإلا مورد صفحته في `ELOS_PERMISSION_ROUTE_MAP`، وإلا');
  push('`data-permission` على العنصر نفسه. العمود الأخير شرط **إضافي** يفحصه');
  push('`applyNavPermissions` (`spa/app.js:366`).');
  push('');
  push('| # | المسار | النصّ الظاهر | الصلاحية | صفحة العائلة | شرط إضافي |');
  push('|---|---|---|---|---|---|');
  for (const d of m.dockMap) {
    const perm = d.resource ? '`' + d.resource + '`' : '— (بلا صلاحية)';
    const page = d.page ? '`' + d.page + '`' : '—';
    const extra = d.dataPermission ? (d.dataPermission === 'admin' ? '**admin** (مالك كل الموارد)' : '`' + d.dataPermission + '`') : '—';
    push(`| ${d.n} | \`${d.route}\` | ${d.label || '—'} | ${perm} | ${page} | ${extra} |`);
  }
  push('');
  push(`**المحصلة: ${m.dockMap.length} عنصرًا، ${m.dockMap.filter((d) => d.resource).length} منها لها نصّ صلاحية، ` +
    `${m.dockMap.filter((d) => !d.resource).length} بلا نصّ.**`);
  push('');
  if (m.unmapped.length) {
    push('### غير مُسنَدة');
    push('');
    push('عناصر لا يحمل مسارها نصًّا ولا صفحتها ولا `data-permission`:');
    push('');
    for (const d of m.unmapped) push(`- \`${d.route}\` (${d.label}) — سطر app.html:${d.line}`);
    push('');
    push('هذه **ليست خطأً في الخريطة**: كودهم لا يفحص لها شيئًا، فتظهر لكل');
    push('مستخدم. أسمّيها كما هي بدل أن أخمّن لها صلاحية.');
    push('');
  }
  push('## القدرات — ليست موارد');
  push('');
  push('| القدرة | تُفحص في |');
  push('|---|---|');
  for (const c2 of [...m.caps].sort()) {
    const where = /^max/.test(c2) ? 'pos.js (حدّ الخصم)' : 'pos.js:10487 · 11330 · 11644';
    push(`| \`${c2}\` | ${where} |`);
  }
  push('');
  push('`canManageUsers` وأخواتها لا تُمرَّر إلى `checkPermissions` ولا إلى');
  push('`hasPermission`. الواجهة تقرأها مباشرة من `permissions.capabilities`.');
  push('لذلك لا تدخل عدّ النصوص أعلاه.');
  push('');
  push('## من يوفّرها');
  push('');
  push(`**الخادم:** \`GET /current-user-role\` (\`db.js:33087\`) يرجّع`);
  push('`{role, userId, username, permissions}`، و`permissions` من');
  push(`\`getUserPermissions(userId, role)\` (\`middleware.js:${m.mw.lines.getUserPermissions}\`):`);
  push('صفّ `user_permissions.permissions_json` إن وُجد، وإلا قالب الدور من');
  push('`DEFAULT_ROLE_TEMPLATES`. أي أن **الموارد والصفحات والقدرات كلها من الخادم**.');
  push('');
  push('**محليًا:** لا شيء يُحسب في الواجهة. `spa/app.js:440` يقرأ');
  push('`localStorage.currentUser` كنسخة أولية، ثم `:457` يستبدلها بما يرجعه');
  push('الخادم — و«الأولوية للسيرفر» مكتوبة هناك صراحةً. ولو فشل النداء يبقى');
  push("`{username:'مستخدم', role:'admin'}` (`:472`) — وهذا سقوطٌ إلى الأعلى لا إلى الأسفل.");
  push('');
  push('## ما لا تجده هنا');
  push('');
  push('- لا صلاحية باسم `settings.write` أو `sales.create`. الأفعال ثلاثة فقط:');
  push('  `read` · `write` · `delete`، وتُشتق من الطريقة: `GET`→`read`،');
  push('  `DELETE`→`delete`، وما بينهما `write`.');
  push('- لا دور باسم `manager` في كودهم. الأدوار ثلاثة: `admin` · `cashier` · `viewer`.');
  push('  فمن يطلب دور «مدير» يبني على أحد القوالب الثلاثة، لا على قائمة مخترعة.');

  fs.mkdirSync(path.dirname(DOCS_OUT), { recursive: true });
  fs.writeFileSync(DOCS_OUT, L.join('\n') + '\n', 'utf8');
}

function writeJson(m) {
  const out = {
    _generated: 'tools/authz-map.js — لا يُحرَّر باليد',
    _from: ['elos-full/db/middleware.js', 'src/renderer/spa/app.js', 'src/renderer/spa/router.js', 'src/renderer/app.html'],
    counts: m.counts,
    /** الموارد القابلة للمنح — هذه وحدها تدخل جدول الأدوار. */
    resources: m.resources,
    /** مفاتيح الصفحات. */
    pages: m.pages,
    /** شبه-موارد داخلية — لا تُمنح. */
    pseudo: m.pseudo,
    /** القدرات — حقول على permissions.capabilities، لا موارد. */
    capabilities: [...m.caps].sort(),
    /** السجل الصريح: مسار ← شروط (كل بند AND، والمصادر داخله OR). */
    routes: m.authzRoutes,
    /**
     * بادئات السجل الصريح (`ROUTE_AUTHZ_PREFIX`) — تُفحص **قبل** قواعد
     * `getResourceFromRoute`، لأن `getRouteAuthz` يسبقها عندهم.
     * كل بند: `{prefix, res, action, method}` — و`action: null` يعني «الفعل
     * من طريقة الطلب».
     */
    authzPrefixRules: m.mw.authzPrefixRules,
    /** قواعد البوادئ — تُطبَّق بترتيب الملف عندما لا يوجد مدخل صريح. */
    prefixRules: m.mw.prefixRules,
    /** صفحة ← موردها الأساسي. */
    pagePrimary: m.mw.PAGE_PRIMARY,
    /** عائلة المسار ← صفحته. */
    family: m.spa.family,
    /** قوالب الأدوار كما هي عندهم، حرفيًا. */
    templates: m.mw.TEMPLATES,
    /** عناصر الشريط وصلاحياتها — للتحقق في الاختبارات. */
    dock: m.dockMap,
  };
  fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
  fs.writeFileSync(JSON_OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
}

// ══════════════════════════════════════════════════════════════════
// CLI
// ══════════════════════════════════════════════════════════════════

if (require.main === module) {
  const m = build();
  if (process.argv.includes('--write')) {
    writeDoc(m);
    writeJson(m);
    process.stdout.write(
      `docs/permissions.md · src/main/authz.gen.json\n` +
      `نصوص: ${m.counts.strings} (موارد ${m.counts.resources} · صفحات ${m.counts.pages}) · ` +
      `قدرات: ${m.counts.capabilities} · مسارات السجل: ${m.counts.authzRoutes} · ` +
      `الشريط: ${m.counts.dock} (بلا صلاحية ${m.dockMap.filter((d) => !d.resource).length})\n`
    );
  } else {
    process.stdout.write(JSON.stringify(m.counts, null, 2) + '\n');
    process.stdout.write(`غير مُسنَد: ${m.unmapped.map((d) => d.route).join(', ') || 'لا شيء'}\n`);
  }
}

module.exports = { build, actionFor, THEIR_MW, DOCS_OUT, JSON_OUT };
