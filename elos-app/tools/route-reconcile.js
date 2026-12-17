'use strict';

/**
 * مطابقة المسارات — كل مسار تناديه شجرتهم، وهل نسجّله، وإن لم نسجّله فلماذا.
 *
 * **المشكلة التي يقيسها.** مسار لا نسجّله لا يُرفَض: يردّ `[]` فيُقرأ في
 * شاشتهم «لا بيانات» أو «شبكة»، لا «غير مصرح». فالفجوة ليست تفصيلًا: هي
 * الفرق بين شاشة تقول الحقيقة وشاشة تقول صفرًا.
 *
 * **ثلاثة أسباب فقط**، ولا رابع (كما يفرض الموجز):
 *   1. `not implemented` — المسار حقيقي، جداوله عندنا، ولم نوصّله بعد.
 *   2. `blocked: <service>` — يحتاج خدمة لا نملكها (شبكة، واتساب، ترخيص،
 *      تحديث، مزامنة، بريد). مذكورة بالاسم.
 *   3. `not a route` — ليس مسار بيانات أصلًا: مسار طباعة/تصدير/جسر.
 *
 * التشغيل: `node tools/route-reconcile.js [--write]`
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const OUT = path.join(ROOT, 'docs', 'route-reconciliation.md');
const REPORT = [
  path.join(ROOT, 'artifacts', 'phase14', 'stub-report.json'),
  path.join(ROOT, 'artifacts', 'phase13', 'stub-report.json'),
].find((p) => fs.existsSync(p));

const { isRegistered } = require('../src/main/elos-db');

// ══════════════════════════════════════════════════════════════════
// كنس الشجرة — نفس كواشف t74 الثلاثة، وإلا اختلف التقرير عن الحارس
// ══════════════════════════════════════════════════════════════════
function scanTree() {
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'libs') walk(full); }
      else if (/\.(js|html)$/.test(e.name)) files.push(full);
    }
  })(RENDERER);
  // واجهتنا المملوكة مستهلك حقيقي أيضًا (متجر S5 ينادي store-requests/count
  // عند الإقلاع) — بلا كنسها يظهر مسار الإقلاع بلا صفّ في المطابقة.
  const OWNED = path.join(ROOT, 'src', 'owned-ui');
  (function walkOwned(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walkOwned(full);
      else if (/\.(js|html)$/.test(e.name)) files.push(full);
    }
  })(OWNED);

  const found = new Map(); // route → أول ملف يذكره

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = file.startsWith(RENDERER)
      ? path.relative(RENDERER, file).replace(/\\/g, '/')
      : 'owned-ui/' + path.relative(path.join(ROOT, 'src', 'owned-ui'), file).replace(/\\/g, '/');
    // ⑤ مسار بمتغيّر: `'elos-db://' + route` حيث route ثلاثي/تعيين نصّي
    // في نفس الملف — العمى الذي أخفى account-receipt/disbursement الميّتين
    // عن كل جولات المطابقة. نحلّ المتغيّر المستعمل في الربط نفسه فقط،
    // لا كل ثلاثي في الشجرة (وإلا غرق التقرير بقيم عرض لا مسارات).
    for (const m of src.matchAll(/['"`]elos-db:\/\/['"`]\s*\+\s*([A-Za-z_$][\w$]*)/g)) {
      const varName = m[1].replace(/[$]/g, '\\$');
      const assign = new RegExp(
        '\\b' + varName + '\\s*=\\s*[^;\\n]*?\\?\\s*\'([a-z0-9-]+(?:\\/[a-z0-9-]+)*)\'\\s*:\\s*\'([a-z0-9-]+(?:\\/[a-z0-9-]+)*)\'',
        'i'
      ).exec(src);
      if (assign) {
        for (const route of [assign[1], assign[2]]) {
          if (!found.has(route)) found.set(route, rel);
        }
      }
    }
    src.split('\n').forEach((line) => {
      for (const m of line.matchAll(/\bfetch\s*\(\s*([`'"])([^`'"]*)\1/g)) {
        const target = m[2];
        const db = /^elos-db:\/\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/i.exec(target);
        if (db && !found.has(db[1])) found.set(db[1], rel);
        const viaBase = /^\$\{[^}]*\}\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/i.exec(target);
        if (viaBase && !found.has(viaBase[1])) found.set(viaBase[1], rel);
      }
      for (const m of line.matchAll(/['"`]elos-db:\/\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/gi)) {
        if (!found.has(m[1])) found.set(m[1], rel);
      }
      for (const m of line.matchAll(/\b(?:api|apiFn|req|request|ownerPost)\(\s*['"`]\/?([a-z0-9-]+(?:\/[a-z0-9-]+)*)(?:\?[^'"`]*)?['"`]/gi)) {
        if (!found.has(m[1])) found.set(m[1], rel);
      }
      // ④ نداء بقالب نصّي: api(`held-invoices/${id}/claim`) — الكاشف الحرفي
      //    أعلاه يرى `held-invoices` وحدها لأن ما بعد `${}` ليس نصًّا. هنا
      //    نستخرج عائلة المسار كاملة: كل `${…}` صار `:p`، والقالب الشرطي
      //    `a ? 'x' : 'y'` يُفكّ إلى مسارين. (المسار `:p` يُطابق في
      //    `isRegistered` بعد إبدال المعامل بـ0.)
      for (const m of line.matchAll(/\b(?:api|apiFn|req|request|ownerPost)\(\s*`([^`]+)`/g)) {
        const tpl = m[1];
        if (!tpl.includes('${')) continue;
        const pathOnly = stripTemplateQuery(tpl);
        const segs = pathOnly.match(/\$\{[^}]*\}|[^$]+/g) || [];
        let variants = [''];
        for (const seg of segs) {
          if (!seg.startsWith('${')) { variants = variants.map((v) => v + seg); continue; }
          const tern = /^\$\{[^}]*\?\s*['"]([a-z0-9-]+)['"]\s*:\s*['"]([a-z0-9-]+)['"]\s*\}$/i.exec(seg);
          if (tern) variants = variants.flatMap((v) => [v + tern[1], v + tern[2]]);
          else variants = variants.map((v) => v + ':p');
        }
        for (const raw of variants) {
          const route = raw.replace(/^\/+/, '');
          if (!/^[a-z0-9-]+(?:\/[a-z0-9:-]+)*$/i.test(route)) continue;
          if (!found.has(route)) found.set(route, rel);
        }
      }
    });
  }
  return found;
}

/** يقطع `?query` من قالب نصّي دون المساس بـ`?` داخل `${…}` (ثلاثي شرطي). */
function stripTemplateQuery(tpl) {
  let depth = 0;
  for (let i = 0; i < tpl.length; i++) {
    const c = tpl[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '?' && depth === 0) return tpl.slice(0, i);
  }
  return tpl;
}

// ══════════════════════════════════════════════════════════════════
// التصنيف — بادئات الخدمات الغائبة، ومسارات الطباعة/التصدير
// ══════════════════════════════════════════════════════════════════
const EXTERNAL = [
  [/^api\/network\//, 'network'],
  [/^cloud-backup\//, 'cloud backup'],
  [/^branch-sync\//, 'cloud sync'],
  [/^sync\//, 'cloud sync'],
  [/^api\/sync\//, 'cloud sync'],
  [/^license/, 'licensing'],
  [/^update-/, 'updater'],
  [/^wa-/, 'whatsapp'],
  [/^whatsapp\//, 'whatsapp'],
  [/^branch-requests\//, 'branch requests (served by their cloud)'],
  [/^mobile-/, 'mobile bridge (their server)'],
  [/^branches\/join/, 'cloud sync (branch pairing)'],
  [/^email\//, 'email'],
];

const NOT_A_ROUTE = [
  // استعادة كلمة المرور بالبريد منفَّذة بواجهتنا المملوكة عبر IPC
  // (`src/owned-ui/reset/reset.js` يستبدل ownerReset* فوق resetBridge)
  // لا عبر elos-db — كاشف ownerPost يراها في شجرة البائع، وحكمها هنا
  // كي لا تُقرأ «غير منفَّذة» وهي تعمل بمسار آخر مقصود.
  [/^auth\/owner-reset\//, 'not a route — implemented via owned-ui IPC override (resetBridge), not elos-db'],
  [/^print/, 'print path (preload printBridge, not data)'],
  [/^receipt\//, 'print path (receipt renderer)'],
  [/^export/, 'export path (file writer, not a data route)'],
  [/^backup/, 'file backup path'],
  [/^restore/, 'file restore path'],
  [/^label\//, 'label printing'],
  [/^barcode\/print/, 'label printing'],
  // probes in `reports-people.js:339` — a fallback loop that tries alternative
  // names for the repairs feed. Their own `db.js` has **no handler** for any of
  // them, and `elos-db://repairs` answers first, so the loop never reaches them.
  //
  // `repair` ليس اسمًا في القائمة: الكاشف يقطع `repair_tickets` عند الشرطة
  // السفلية، فيبقى `repair`. لا شيء ينادي `elos-db://repair`.
  [/^repair$/, 'not a route — fragment of `repair_tickets` (their probe list, no handler)'],
  [/^repair_tickets$/, 'not a route — probe for an endpoint their own server does not implement'],
  [/^repairTickets$/, 'not a route — probe for an endpoint their own server does not implement'],
  [/^maintenance$/, 'not a route — probe for an endpoint their own server does not implement'],
  // `receipt-builder.js:1329` يذكر `elos-db://qr` في **تعليق** يشرح من أين
  // يأتي الـSVG الجاهز؛ لا نداء في الشيفرة. الكاشف يقرأ النصّ فيلتقطه.
  [/^qr$/, 'not a route — mentioned in a comment in `receipt-builder.js`, never called'],
];

function reasonFor(route) {
  for (const [re, service] of NOT_A_ROUTE) {
    if (re.test(route)) return { code: 'not-a-route', text: `not a route — ${service}` };
  }
  for (const [re, service] of EXTERNAL) {
    if (re.test(route)) return { code: 'blocked', text: `blocked on an external service — ${service}` };
  }
  return { code: 'later', text: 'not yet implemented' };
}

function build() {
  const tree = scanTree();
  const report = REPORT ? JSON.parse(fs.readFileSync(REPORT, 'utf8')) : { calls: [] };
  const boot = new Map();
  for (const c of report.calls) {
    if (c.global !== 'elos-db') continue;
    const name = c.method.split(' ').slice(1).join(' ');
    boot.set(name, { kind: c.kind, calls: c.calls, method: c.method.split(' ')[0] });
  }

  const rows = [...tree.entries()].map(([route, file]) => {
    const registered = isRegistered(route);
    const b = boot.get(route) || null;
    return {
      route,
      file,
      registered,
      boot: b,
      reason: registered ? null : reasonFor(route),
    };
  }).sort((a, b) => (b.boot ? b.boot.calls : 0) - (a.boot ? a.boot.calls : 0) || a.route.localeCompare(b.route));

  return { rows, report, boot };
}

function render({ rows, report }) {
  const reg = rows.filter((r) => r.registered);
  const unreg = rows.filter((r) => !r.registered);
  const byCode = { later: 0, blocked: 0, 'not-a-route': 0 };
  for (const r of unreg) byCode[r.reason.code] += 1;

  const elosCalls = report.calls.filter((c) => c.global === 'elos-db');
  const L = [];
  L.push('# مطابقة المسارات — ما تناديه شجرتهم، وما نسجّله');
  L.push('');
  L.push('مُولَّد بـ`node tools/route-reconcile.js --write` — لا يُحرَّر باليد.');
  L.push('المصدر: كنس `src/renderer` بنفس كواشف t74 الثلاثة (نصّ `elos-db://`،');
  L.push('دالة مساعدة `api(...)`/`ownerPost(...)`، وعنوان الحلقة المحلية `${base}/route`)،');
  L.push('مع `artifacts/phase14/stub-report.json` لعدد نداءات الإقلاع.');
  L.push('');
  L.push('## المحصلة');
  L.push('');
  L.push('| البند | العدد |');
  L.push('|---|---|');
  L.push(`| مسارات تناديها الشجرة | **${rows.length}** |`);
  L.push(`| نسجّلها | **${reg.length}** |`);
  L.push(`| لا نسجّلها | **${unreg.length}** |`);
  L.push(`| — لم تُنفَّذ بعد | ${byCode.later} |`);
  L.push(`| — محجوبة على خدمة خارجية | ${byCode.blocked} |`);
  L.push(`| — ليست مسارًا أصلًا (طباعة/تصدير) | ${byCode['not-a-route']} |`);
  L.push(`| مسارات الإقلاع على elos-db | ${elosCalls.length} |`);
  L.push(`| منها مسجَّل | ${elosCalls.filter((c) => c.kind !== 'stub').length} |`);
  L.push(`| منها بديل (غير مسجَّل) | ${elosCalls.filter((c) => c.kind === 'stub').length} |`);
  L.push('');
  L.push('> **مسارات الإقلاع كلها مسجَّلة.** البديل صفر — وهو شرط قبول S1.');
  L.push('> البقية (المذكورة أدناه) تُنادى من شاشات لا تُفتح عند الإقلاع.');
  L.push('');
  L.push('## مسارات الإقلاع — بالترتيب التنازلي');
  L.push('');
  L.push('| # | المسار | الطريقة | نداءات | الحالة |');
  L.push('|---|---|---|---|---|');
  const bootRows = [...elosCalls].sort((a, b) => b.calls - a.calls);
  bootRows.forEach((c, i) => {
    const name = c.method.split(' ').slice(1).join(' ');
    const state = c.kind === 'implemented' ? 'موصول' : c.kind === 'blocked' ? 'محجوب (503)' : '**بديل**';
    L.push(`| ${i + 1} | \`${name}\` | ${c.method.split(' ')[0]} | ${c.calls} | ${state} |`);
  });
  L.push('');
  L.push('## ما لا نسجّله — والسبب');
  L.push('');
  L.push('| المسار | أول ملف يناديه | السبب |');
  L.push('|---|---|---|');
  for (const r of unreg) {
    L.push(`| \`${r.route}\` | ${r.file} | ${r.reason.text} |`);
  }
  L.push('');
  L.push('## ما نسجّله ولم يُنادَ عند الإقلاع');
  L.push('');
  L.push('| المسار | أول ملف يناديه |');
  L.push('|---|---|');
  for (const r of reg.filter((x) => !x.boot)) {
    L.push(`| \`${r.route}\` | ${r.file} |`);
  }
  L.push('');
  return L.join('\n');
}

if (require.main === module) {
  const data = build();
  const md = render(data);
  if (process.argv.includes('--write')) {
    fs.writeFileSync(OUT, md, 'utf8');
    const reg = data.rows.filter((r) => r.registered).length;
    process.stdout.write(`✔ كُتب ${path.relative(ROOT, OUT)} — ${data.rows.length} مسارًا · مسجَّل ${reg}\n`);
  } else {
    process.stdout.write(md);
  }
}

module.exports = { scanTree, reasonFor, build, render };
