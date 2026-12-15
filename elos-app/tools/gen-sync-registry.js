'use strict';

/**
 * يولّد سجل جداول المزامنة من الاسكيما الحقيقية — لا من قائمة مكتوبة بيد.
 *
 * المخرجات (تُلتزم في المستودع، وتُقرأ في المراجعة):
 *   · docs/SYNC-TABLE-REGISTRY.md   جدول بشري: الفئة، الملكية، المفتاح، التعارض، السبب
 *   · docs/SYNC-TABLE-REGISTRY.csv  نفس البيانات للفلترة والمقارنة
 *   · docs/SYNC-REGISTRY-GAPS.md    ما لا يغطيه السجل: تصنيف استنتاجي أو trigger غائب
 *
 * الاستخدام: node tools/gen-sync-registry.js [--check]
 *   --check  لا يكتب شيئًا، ويفشل إن كانت الملفات المخزّنة لا تطابق الاسكيما.
 */

const fs = require('fs');
const path = require('path');

const { open } = require('../src/db/sqlite');
const { buildFromDump } = require('../src/db/schema-build');
const registry = require('../src/sync/registry');

const ROOT = path.join(__dirname, '..');
const SCHEMA = path.join(ROOT, 'src', 'db', 'schema', 'elos-schema.sql');
const DOCS = path.join(ROOT, 'docs');

function openSchema() {
  const db = open(':memory:');
  buildFromDump(db, fs.readFileSync(SCHEMA, 'utf8'), { source: 'registry-gen' });
  return db;
}

const AR = {
  branch_owned: 'ملك فرع',
  tenant_shared: 'مشترك',
  local_only: 'محلي فقط',
  excluded_sensitive: 'حسّاس',
};

const CONFLICT_AR = {
  owner_only: 'المالك وحده',
  revision: 'مراجعة',
  hq_only: 'الرئيسي يكتب',
  append_only: 'إضافة فقط',
  none: '—',
};

function cell(v) {
  const s = String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  return s === '' ? '—' : s;
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function generate() {
  const db = openSchema();
  const map = registry.build(db);
  const v = registry.validate(db);
  const { order, cycles } = registry.applyOrder(db, map);

  const rows = [...map.values()].sort((a, b) => a.table.localeCompare(b.table));

  // ── MD ──────────────────────────────────────────────────────
  const md = [];
  md.push('# سجل جداول المزامنة (Sync Table Registry)');
  md.push('');
  md.push('> مُولَّد آليًا بـ `node tools/gen-sync-registry.js` — لا يُحرَّر بيد.');
  md.push('> التصنيف قرار مكتوب في `src/sync/registry.js`؛ الوقائع (المفتاح، الأعمدة،');
  md.push('> المفاتيح الأجنبية، الـtriggers) تُقرأ من `src/db/schema/elos-schema.sql`.');
  md.push('');
  md.push('## المحصلة');
  md.push('');
  md.push('| البند | العدد |');
  md.push('|---|---|');
  md.push(`| جداول القاعدة (بلا \`sqlite_%\`) | ${v.counts.total} |`);
  md.push(`| تُزامَن | ${v.counts.synced} |`);
  md.push(`| ملك فرع (\`branch_owned\`) | ${v.counts.branch_owned} |`);
  md.push(`| مشترك (\`tenant_shared\`) | ${v.counts.tenant_shared} |`);
  md.push(`| محلي فقط (\`local_only\`) | ${v.counts.local_only} |`);
  md.push(`| حسّاس (\`excluded_sensitive\`) | ${v.counts.excluded_sensitive} |`);
  md.push(`| تصنيف استنتاجي (يحتاج توقيع) | ${v.inferred.length} |`);
  md.push(`| مُصنَّف لكن بلا trigger (لا يُرفَع) | ${v.syncedButNoTrigger.length} |`);
  md.push(`| بلا مفتاح واحد | ${v.noSinglePk.length} |`);
  md.push('');
  md.push('## الجداول');
  md.push('');
  md.push('| الجدول | الفئة | يُزامَن | التعارض | المفتاح | branch_id | trigger | الثقة | السبب |');
  md.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    md.push(`| \`${r.table}\` | ${AR[r.cls] || r.cls} | ${r.sync ? 'نعم' : 'لا'} | ${CONFLICT_AR[r.conflict] || r.conflict} | ${cell(r.pk)} | ${r.hasBranchId ? 'نعم' : '—'} | ${r.hasOutboxTrigger ? 'نعم' : '—'} | ${r.confidence === 'evidence' ? 'دليل' : 'استنتاج'} | ${cell(r.reason)} |`);
  }
  md.push('');
  md.push('## ترتيب التطبيق (الأب قبل الابن)');
  md.push('');
  if (cycles.length) {
    md.push(`⚠️ حلقة في الاعتماديات بين ${cycles.length} جدولًا — الترتيب ليس مُثبتًا لها: ${cycles.map((c) => `\`${c}\``).join(' · ')}`);
  } else {
    md.push('لا حلقة: الترتيب طوبولوجي سليم على كل الجداول المزامَنة.');
  }
  md.push('');
  md.push('```');
  md.push(order.join(' → '));
  md.push('```');
  md.push('');

  // ── CSV ─────────────────────────────────────────────────────
  const csv = ['table,class,sync,conflict,pk,has_branch_id,has_outbox_trigger,confidence,reason'];
  for (const r of rows) {
    csv.push([
      r.table, r.cls, r.sync ? 1 : 0, r.conflict, r.pk || '',
      r.hasBranchId ? 1 : 0, r.hasOutboxTrigger ? 1 : 0, r.confidence, r.reason,
    ].map(csvCell).join(','));
  }
  csv.push('');

  // ── GAPS ────────────────────────────────────────────────────
  const g = [];
  g.push('# ثغرات السجل — ما لا يغطيه التصنيف بعد');
  g.push('');
  g.push('> مُولَّد آليًا. كل بند هنا إما قرار مالك مطلوب أو عمل تنفيذي معلَّق.');
  g.push('');
  g.push('## ١) مُصنَّف «يُزامَن» لكن لا يوجد له trigger');
  g.push('');
  if (!v.syncedButNoTrigger.length) {
    g.push('لا شيء.');
  } else {
    g.push('هذه الجداول تُصنَّف مزامَنة، لكن `sync_outbox` لا يسجّل لها أي تغيير —');
    g.push('أي أن الكتابة عليها **لا تصل إلى فرع آخر أبدًا**، بلا خطأ ولا إشعار.');
    g.push('');
    g.push('| الجدول | السبب المكتوب في السجل |');
    g.push('|---|---|');
    for (const t of v.syncedButNoTrigger) {
      g.push(`| \`${t}\` | ${cell(map.get(t).reason)} |`);
    }
  }
  g.push('');
  g.push('## ٢) تصنيف استنتاجي — يحتاج توقيع المالك (§21.9)');
  g.push('');
  if (!v.inferred.length) {
    g.push('لا شيء.');
  } else {
    g.push('| الجدول | الفئة المقترحة | السبب |');
    g.push('|---|---|---|');
    for (const t of v.inferred) {
      const r = map.get(t);
      g.push(`| \`${t}\` | ${AR[r.cls]} | ${cell(r.reason)} |`);
    }
  }
  g.push('');
  g.push('## ٣) بلا مفتاح أساسي واحد');
  g.push('');
  g.push(v.noSinglePk.length ? v.noSinglePk.map((t) => `- \`${t}\``).join('\n') : 'لا شيء.');
  g.push('');
  g.push('## ٤) جداول في الاسكيما وغير مصنَّفة');
  g.push('');
  g.push(v.missing.length ? v.missing.map((t) => `- \`${t}\``).join('\n') : 'لا شيء — كل جدول مصنَّف.');
  g.push('');
  g.push('## ٥) أعمدة مستثناة غير موجودة');
  g.push('');
  g.push(v.badExclude.length
    ? v.badExclude.map((b) => `- \`${b.table}.${b.column}\``).join('\n')
    : 'لا شيء.');
  g.push('');

  return {
    files: {
      'SYNC-TABLE-REGISTRY.md': md.join('\n'),
      'SYNC-TABLE-REGISTRY.csv': csv.join('\n'),
      'SYNC-REGISTRY-GAPS.md': g.join('\n'),
    },
    report: v,
  };
}

function main() {
  const check = process.argv.includes('--check');
  const { files, report } = generate();

  if (check) {
    let bad = 0;
    for (const [name, content] of Object.entries(files)) {
      const p = path.join(DOCS, name);
      const have = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
      if (have !== content) { console.error(`✖ ${name} لا يطابق الاسكيما الحالية`); bad++; }
    }
    if (bad) { console.error('شغّل: node tools/gen-sync-registry.js'); process.exit(1); }
    console.log('✔ سجل الجداول مطابق للاسكيما');
    return;
  }

  fs.mkdirSync(DOCS, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(DOCS, name), content, 'utf8');
    console.log(`✔ docs/${name}`);
  }
  const c = report.counts;
  console.log(`  ${c.total} جدولًا · ${c.synced} تُزامَن · ${report.inferred.length} استنتاجي · ${report.syncedButNoTrigger.length} بلا trigger`);
}

main();
