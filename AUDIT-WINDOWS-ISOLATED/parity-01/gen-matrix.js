'use strict';
/**
 * ELOS-FULL-PARITY-01 — مولّد مصفوفة الشاشات.
 * يقرأ screens.json + routes.json ويكتب D-MATRIX-SCREENS.md
 */
const fs = require('fs');
const path = require('path');
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';

const { summary, screens } = JSON.parse(fs.readFileSync(path.join(OUT, 'screens.json'), 'utf8'));
const routes = JSON.parse(fs.readFileSync(path.join(OUT, 'routes.json'), 'utf8'));

const withRoutes = screens.filter((s) => s.routes > 0);

function status(s) {
  if (s.pct === 100) return 'EXACT_MATCH';
  if (s.pct >= 80) return 'PARTIAL';
  if (s.pct >= 50) return 'PARTIAL';
  if (s.pct > 0) return 'PARTIAL';
  return 'MISSING';
}

const lines = [];
lines.push('# D — مصفوفة التكافؤ: مستوى الشاشات');
lines.push('');
lines.push('> مُولَّد آليًا من `screens.json` و`routes.json`. كل رقم مقروء من الشجرة نفسها، لا من تقدير.');
lines.push('> «موصول» = المسار مسجَّل في `src/main/elos-db.js`. التسمية `EXACT_MATCH` هنا تعني **تغطية مسارات كاملة فقط**، ولا تعني تطابقًا بصريًا أو سلوكيًا — انظر العمود الأخير.');
lines.push('');
lines.push('## المحصلة');
lines.push('');
lines.push('| البند | العدد |');
lines.push('|---|---|');
lines.push(`| شاشات HTML على القرص | ${summary.htmlScreens} |`);
lines.push(`| منها تنادي مسارات | ${summary.screensWithRoutes} |`);
lines.push(`| بلا أي نداء مسار (شِل/دخول/تفعيل) | ${summary.screensWithoutRoutes.length} |`);
lines.push(`| مسارات متمايزة تناديها الشجرة | ${summary.distinctRoutesCalled} |`);
lines.push(`| مسجَّل في الجديد | ${summary.registeredInNew} |`);
lines.push(`| شاشات مكتملة التوصيل (100%) | ${summary.screensFullyWired} |`);
lines.push(`| شاشات نصفها فأكثر | ${summary.screensHalfOrMore} |`);
lines.push(`| شاشات أقل من النصف | ${summary.screensBelowHalf} |`);
lines.push('');
lines.push('## الجدول');
lines.push('');
lines.push('| ID | الشاشة | مسارات | موصول | التغطية | الحالة | ملاحظة الدليل |');
lines.push('|---|---|---|---|---|---|---|');

withRoutes.forEach((s, i) => {
  const id = `S-${String(i + 1).padStart(2, '0')}`;
  const st = status(s);
  const note = s.pct === 100
    ? 'كل مسار مسجَّل — لم يُختبر سلوكه بعد'
    : `${s.missingRoutes.length} مسارًا غير مسجَّل (501)`;
  lines.push(`| ${id} | \`${s.file}\` | ${s.routes} | ${s.wired} | ${s.pct}% | ${st} | ${note} |`);
});

lines.push('');
lines.push('## الشاشات بلا نداءات مسار');
lines.push('');
lines.push(summary.screensWithoutRoutes.map((f) => `- \`${f}\``).join('\n'));
lines.push('');
lines.push('هذه لا تُقاس بتغطية المسارات: الشِل (`app.html`) والدخول والتفعيل وشاشات ثابتة.');
lines.push('');
lines.push('## تغطية المسارات الخام');
lines.push('');
lines.push('| البند | العدد |');
lines.push('|---|---|');
lines.push(`| مسارات الأصل المتمايزة (من \`db.js\`) | ${routes.original.distinctRoutes} |`);
lines.push(`| مداخل الطريقة عندهم | ${routes.original.methodEntries} |`);
lines.push(`| بوادئ ديناميكية (\`route.startsWith\`) | ${routes.original.dynamicPrefixes} |`);
lines.push(`| مطابق كامل (نفس المسار ونفس الطريقة) | ${routes.coverage.fullMatch} |`);
lines.push(`| فرق طريقة (مسار موجود، كتابة ناقصة) | ${routes.coverage.methodGap} |`);
lines.push(`| ناقص تمامًا | ${routes.coverage.missing} |`);
lines.push(`| زائد في الجديد | ${routes.coverage.extra} |`);
lines.push(`| **نسبة التغطية بالمسار+الطريقة** | **${routes.coverage.percentByRoute}%** |`);

fs.writeFileSync(path.join(OUT, 'D-MATRIX-SCREENS.md'), lines.join('\n'));
console.log('كُتب D-MATRIX-SCREENS.md —', withRoutes.length, 'شاشة');
console.log('أعلى 5:', withRoutes.slice(0, 5).map((s) => `${s.file} ${s.pct}%`).join(' · '));
console.log('أدنى 5:', withRoutes.slice(-5).map((s) => `${s.file} ${s.pct}%`).join(' · '));
