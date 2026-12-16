'use strict';

/**
 * يولّد config/baseline.ref.json — الأرقام لا تُكتب باليد أبدًا.
 *
 * وضعان:
 *  1) الافتراضي: ينسخ قسم ref من baseline.json المعتمد الذي تنتجه
 *     أداة التحقق الخارجية.
 *     الاستخدام: node tools/sync-baseline.js [مسار baseline.json]
 *     (المصدر الافتراضي مسار مجلد التقارير، يُتجاوز بـ ELOS_BASELINE)
 *  2) --from-schema: يبني قاعدة معزولة جديدة من elos-schema.sql،
 *     ويُهيّئ طبقة المصادقة المملوكة (auth_*) كما يفعل إقلاع التطبيق
 *     قبل --smoke، ثم يقرأ عقد المرجع من الحالة الفعلية.
 *     الاستخدام: node tools/sync-baseline.js --from-schema
 *
 * في الحالتين قسم ref هو مخطط المرجع وحده (959 كائن SQL)، وقسم
 * ownedOverlay يُعلن كائنات auth الخمسة التي ترفع الخام عند الإقلاع
 * الكامل إلى 964 — فلا يبدو الإقلاع السليم انحرافًا عن العقد.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { OWNED_OVERLAY_OBJECTS } = require('../src/db/status');

const DEFAULT_SRC = 'C:/Users/eslam/WorkBuddy AI/spaces/2026_12_10_09-30-32/elos-rebuild/baseline.json';
const OUT = path.join(__dirname, '..', 'config', 'baseline.ref.json');
const KEYS = ['tables', 'fks', 'indexes', 'indexesExplicit', 'indexesAuto', 'triggers', 'views', 'statements', 'failures', 'integrity', 'sqlObjects', 'sqlHash'];

function writeBaseline({ source, ref, provisionedSqlObjects }) {
  const out = {
    _source: source,
    _note: 'مُولَّد بـ tools/sync-baseline.js — لا يُحرَّر باليد. ref مخطط المرجع وحده؛ ownedOverlay طبقة المصادقة المملوكة فوقه.',
    ref: Object.fromEntries(KEYS.map((k) => [k, ref[k]])),
    ownedOverlay: {
      objects: [...OWNED_OVERLAY_OBJECTS],
      sqlObjects: OWNED_OVERLAY_OBJECTS.length,
      provisionedSqlObjects,
    },
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
  console.log('✔ كُتب', OUT);
  console.log('  ref', JSON.stringify(out.ref));
  console.log('  ownedOverlay', JSON.stringify(out.ownedOverlay));
}

function fromExternalBaseline() {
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
  const missing = KEYS.filter((k) => !(k in raw.ref));
  if (missing.length) {
    console.error('✖ مفاتيح ناقصة في ref:', missing.join(', '));
    process.exit(1);
  }
  writeBaseline({
    source: path.basename(src),
    ref: raw.ref,
    provisionedSqlObjects: raw.ref.sqlObjects + OWNED_OVERLAY_OBJECTS.length,
  });
}

function fromSchema() {
  const { AppDatabase } = require('../src/db');
  const { createAuth } = require('../src/main/auth');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elos-baseline-'));
  const app = new AppDatabase({
    dbPath: path.join(dir, 'elos.db'),
    metaPath: path.join(dir, 'elos.meta.db'),
  });
  try {
    app.open();
    // نفس تهيئة الإقلاع: backend() يُنشئ auth_* قبل --smoke،
    // فيجب أن يثبت التوليد أن الخام 964 يطابق مرجعًا من 959.
    createAuth({ app }).provision();
    const status = app.status();
    if (status.ownedOverlay.sqlObjects !== OWNED_OVERLAY_OBJECTS.length) {
      throw new Error('طبقة auth لم تُهيَّأ كاملة: ' + JSON.stringify(status.ownedOverlay));
    }
    writeBaseline({
      source: 'elos-schema.sql + auth overlay (tools/sync-baseline.js --from-schema)',
      ref: {
        tables: status.tables,
        fks: status.fks,
        indexes: status.indexes,
        indexesExplicit: status.indexesExplicit,
        indexesAuto: status.indexesAuto,
        triggers: status.triggers,
        views: status.views,
        statements: status.statements,
        failures: app.migrationFailures.length,
        integrity: status.integrity,
        sqlObjects: status.sqlObjects,
        sqlHash: status.sqlHash,
      },
      provisionedSqlObjects: status.rawSqlObjects,
    });
  } finally {
    app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv.includes('--from-schema')) fromSchema();
else fromExternalBaseline();
