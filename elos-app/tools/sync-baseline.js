'use strict';

/**
 * ينسخ قسم ref من خط الأساس المعتمد إلى config/baseline.ref.json داخل المنتج.
 * الأرقام لا تُكتب باليد: تُقرأ من baseline.json الذي تنتجه أداة التحقق.
 *
 * المصدر الافتراضي: مسار مجلد التقارير. يمكن تجاوزه بـ ELOS_BASELINE.
 * الاستخدام: node tools/sync-baseline.js [مسار baseline.json]
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_SRC = 'C:/Users/eslam/WorkBuddy AI/spaces/2026_12_10_09-30-32/elos-rebuild/baseline.json';
const OUT = path.join(__dirname, '..', 'config', 'baseline.ref.json');

const src = process.argv[2] || process.env.ELOS_BASELINE || DEFAULT_SRC;

if (!fs.existsSync(src)) {
  console.error('✖ ملف خط الأساس غير موجود:', src);
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(src, 'utf8'));
if (!raw.ref || typeof raw.ref !== 'object') {
  console.error('✖ لا يوجد قسم ref في', src);
  process.exit(1);
}

const KEYS = ['tables', 'fks', 'indexes', 'indexesExplicit', 'indexesAuto', 'triggers', 'views', 'statements', 'failures', 'integrity', 'sqlObjects', 'sqlHash'];
const missing = KEYS.filter((k) => !(k in raw.ref));
if (missing.length) {
  console.error('✖ مفاتيح ناقصة في ref:', missing.join(', '));
  process.exit(1);
}

const out = {
  _source: path.basename(src),
  _note: 'مُولَّد بـ tools/sync-baseline.js — لا يُحرَّر باليد. القيم من baseline.json المعتمد.',
  ref: Object.fromEntries(KEYS.map((k) => [k, raw.ref[k]])),
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log('✔ كُتب', OUT);
console.log('  ', JSON.stringify(out.ref));
