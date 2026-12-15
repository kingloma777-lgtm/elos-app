'use strict';

/**
 * إرجاع النسخة إلى نقطة تسجيل الحساب — بلا حذف.
 *
 * الغرض: أن يفتح المالك التطبيق فيرى معالج التنصيب (`first-setup.html`)
 * لا شاشة الدخول. وهذا يحتاج قاعدةً بلا حسابات، لا قاعدةً «منظّفة» بيد.
 *
 * القاعدة الحاكمة هنا: **لا حذف**. القاعدة الحالية تُنقل بكاملها إلى
 * `data/_reset-<الطابع الزمني>/db/` — نسخةً كاملة تُستعاد بأمر واحد مطبوع
 * في آخر الخرج. فمن أراد الرجوع إلى ما بعد التسجيل أعاده، ولم يفقد شيئًا.
 *
 * ولا يُمَس غير مجلد `db`: هوية الجهاز (`device.json`) وعصر الشبكة
 * (`lan-epoch.json`) ليسا بيانات حساب، ومسحهما يغيّر هوية النسخة.
 *
 *   node tools/reset-to-setup.js            # اسأل قبل النقل
 *   node tools/reset-to-setup.js --yes      # نفّذ بلا سؤال
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const DATA = process.env.ELOS_DATA_DIR || path.join(ROOT, 'data');
const DB_DIR = path.join(DATA, 'db');

// نفس أسماء الملفات التي يفتحها التطبيق: قاعدة البيانات وقاعدة البيانات
// الوصفية، ومعهما ملفّا WAL/SHM إن وُجدا — نسخ الأول وحده مع ترك الثاني
// يُنتج قاعدة نصف مكتوبة.
const FILES = ['elos.db', 'elos.meta.db', 'elos.db-wal', 'elos.db-shm', 'elos.meta.db-wal', 'elos.meta.db-shm'];

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function present() {
  return FILES.filter((f) => fs.existsSync(path.join(DB_DIR, f)));
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => { rl.close(); resolve(answer.trim().toLowerCase()); });
  });
}

async function main() {
  const found = present();
  if (found.length === 0) {
    console.log(`لا قاعدة في ${DB_DIR} — النسخة أصلًا على نقطة تسجيل الحساب.`);
    return 0;
  }

  console.log('المجلد:', DB_DIR);
  console.log('سيُنقل:');
  for (const f of found) {
    const size = fs.statSync(path.join(DB_DIR, f)).size;
    console.log(`  · ${f}  (${(size / 1024).toFixed(0)} كيلوبايت)`);
  }

  if (!process.argv.includes('--yes')) {
    const answer = await ask('أنقلها إلى نسخة محفوظة وأترك المجلد فارغًا؟ [y/N] ');
    if (answer !== 'y' && answer !== 'yes' && answer !== 'نعم') {
      console.log('أُلغيت. لم يُنقل شيء.');
      return 1;
    }
  }

  const target = path.join(DATA, `_reset-${stamp()}`, 'db');
  fs.mkdirSync(target, { recursive: true });
  for (const f of found) fs.renameSync(path.join(DB_DIR, f), path.join(target, f));

  console.log('');
  console.log('نُقلت إلى:', target);
  console.log('المجلد الآن:', fs.readdirSync(DB_DIR).length === 0 ? 'فارغ' : fs.readdirSync(DB_DIR).join(', '));
  console.log('التطبيق سيفتح على first-setup.html (لا حسابات ← لا شاشة دخول).');
  console.log('');
  console.log('للاستعادة:');
  for (const f of found) {
    console.log(`  mv "${path.join(target, f)}" "${path.join(DB_DIR, f)}"`);
  }
  return 0;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('فشل:', err.message);
  process.exit(1);
});
