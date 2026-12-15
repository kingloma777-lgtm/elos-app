'use strict';

/**
 * لقطات المرحلة 8 — ليست جزءًا من `npm test`.
 *
 * السبب: اللقطة تحتاج نافذة ترسم فعلًا، و`npm test` لا يفتح نافذة. الأرقام
 * التي تُقاس هنا تُقاس أيضًا بلا نافذة (t56، t64..t69)؛ فاللقطة ليست الحكم
 * على الصحة، بل الدليل على أن الرقم وصل إلى العين.
 *
 * ما يُثبته هذا الملف وحده: أربع صور 1440×900 —
 *   sale.png           بيعة حقيقية: عميل من الدليل، وصنف من المخزون
 *   device-return.png  مرتجع جهاز: in_stock، والدرج يردّ المدفوع
 *   inventory.png      جدول المخزون الموحّد
 *   clients.png        دليل العملاء، وعميل مفتوح بفواتيره
 * والشريط: 45 مسارًا منها 4 مبنيان و41 «قيد التنفيذ» في title لا في سطر ثانٍ.
 *
 * التشغيل: npm run shots
 * المخرجات: artifacts/phase8/*.png · capture.json
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const KEEP = path.join(ROOT, 'artifacts', 'phase8');

const SHOTS = ['clients.png', 'device-return.png', 'inventory.png', 'return.png', 'sale.png'];
const WIDTH = 1440;
const HEIGHT = 900;

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ ok: true, name });
  } catch (err) {
    results.push({ ok: false, name, err });
  }
}
const eq = (actual, expected, what) => {
  if (actual !== expected) {
    throw new Error(`${what}: وُجد «${actual}» والمتوقع «${expected}»`);
  }
};
const match = (actual, re, what) => {
  if (!re.test(String(actual))) throw new Error(`${what}: «${actual}» لا يطابق ${re}`);
};

function main() {
  const electronPath = require('electron');
  if (typeof electronPath !== 'string') {
    console.error('مسار Electron غير متاح — نفّذ npm install أولًا');
    process.exit(1);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elos-shots7-'));
  const outDir = path.join(dir, 'shots');
  const dataDir = path.join(dir, 'data');

  const env = { ...process.env, ELOS_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE;

  console.log('── لقطات الشِل ──');
  console.log(`  ${electronPath}`);
  console.log(`  إلى: ${outDir} (${WIDTH}×${HEIGHT})`);
  console.log('');

  const run = spawnSync(
    electronPath,
    ['.', '--capture-steps', outDir, '--size', `${WIDTH}x${HEIGHT}`],
    { cwd: ROOT, env, encoding: 'utf8', timeout: 180000 }
  );

  let log = null;
  let metaPath = null;
  let shots = [];

  check('electron خرج بالرمز 0', () => {
    if (run.status !== 0) {
      throw new Error(`الرمز ${run.status}\n${run.stderr || ''}\n${run.stdout || ''}`);
    }
  });

  check('capture.json موجود', () => {
    metaPath = path.join(outDir, 'capture.json');
    if (!fs.existsSync(metaPath)) {
      throw new Error(`لا ملف التقاط\n${run.stdout || ''}\n${run.stderr || ''}`);
    }
    log = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  });

  if (log) {
    check('نافذة 1440×900 بالضبط', () => {
      eq(log.shell.size[0], WIDTH, 'العرض');
      eq(log.shell.size[1], HEIGHT, 'الارتفاع');
    });

    check('الشريط: 45 مسارًا، منها أربعة مبنية', () => {
      eq(log.shell.dock, 45, 'عدد عناصر الشريط');
      eq(log.shell.built.join(','), 'sale,returns,clients-list,inventory-list', 'المبني');
      eq(log.shell.soon, 41, 'غير المبني');
    });

    check('«قيد التنفيذ» في title لا في سطر ثانٍ', () => {
      match(log.shell.soonLabel, / — قيد التنفيذ$/, 'وسم غير المبني');
    });

    check('الشريط بمقاسات مرجعهم: عنصر 60px بسطر واحد', () => {
      // مقاساتهم (app.html:647-687): min-width 60، أيقونة 28، نص 12 بلا قصّ.
      // الارتفاع 59px يعني سطرًا واحدًا (أيقونة + عنوان)؛ السطر الثاني كان
      // يرفعه إلى ~74px. العرض الكلي يحدّده العنوان لا السطر — انظر التقرير.
      if (!(log.shell.itemWidth <= 62)) {
        throw new Error(`أدنى عرض للعنصر ${log.shell.itemWidth}px — مرجعهم 60px`);
      }
      if (!(log.shell.itemHeight < 70)) {
        throw new Error(`ارتفاع العنصر ${log.shell.itemHeight}px — عاد السطر الثاني`);
      }
      if (!(log.shell.navScroll > 0 && log.shell.navScroll < 5000)) {
        throw new Error(`عرض الشريط ${log.shell.navScroll}px — خارج المعقول`);
      }
    });

    check('التبويبات: البيع والمرتجع والمخزون والعملاء', () => {
      eq(log.shell.tabs.join(','), 'sale,returns,inventory-list,clients-list', 'التبويبات');
      eq(log.shell.activeTab, 'clients-list', 'النشط');
      eq(log.shell.title, 'دليل العملاء', 'عنوان الصفحة في الهيدر');
    });

    // ── البيع: عميل حقيقي وصنف من المخزون ──
    check('البيع: رقم الفاتورة من الشاشة', () => match(log.sale.invoice, /^ACC-\d{6}$/, 'ACC-'));
    check('البيع: الصنف وصل من المخزون', () => eq(log.sale.item, 'كابل شحن Type-C', 'item'));
    check('البيع: العميل من الدليل', () => eq(log.sale.client, 'أحمد علي', 'client'));
    check('البيع: 3 × 40.00 = 120.00', () => {
      eq(log.sale.qty, '3', 'qty');
      eq(log.sale.price, '40.00', 'price');
      eq(log.sale.total, '120.00', 'total');
    });
    check('البيع: الدرج 0.00 ← 120.00', () => {
      eq(log.sale.drawerBefore, '0.00', 'drawerBefore');
      eq(log.sale.drawerAfter, '120.00', 'drawerAfter');
    });
    check('البيع: الرف 15 ← 12', () => {
      eq(log.sale.stockBefore, '15', 'stockBefore');
      eq(log.sale.stockAfter, '12', 'stockAfter');
    });

    // ── بيع الجهاز: منه يأتي المرتجع ──
    check('بيع الجهاز: SAL- و700.00 وللعميل نفسه', () => {
      match(log.deviceSale.invoice, /^SAL-\d{6}$/, 'SAL-');
      eq(log.deviceSale.net, '700.00', 'net');
      eq(log.deviceSale.client, 'أحمد علي', 'client');
      eq(log.deviceSale.status, 'مباع', 'حالة الجهاز بعد البيع');
    });

    // ── المرتجع (إكسسوار) ──
    check('المرتجع: سقف الوحدة 40.00 وسقف الفاتورة 120.00', () => {
      eq(log.open.unitCap, '40.00', 'unitCap');
      eq(log.open.invoiceCap, '120.00', 'invoiceCap');
    });
    check('المرتجع: سبب السقف مخفي حين لا سبب', () => {
      eq(log.open.capNoteHidden, true, 'صف السبب');
    });

    check('المرتجع: رقمه RET- والاسترداد 40.00', () => {
      match(log.ret.invoice, /^RET-\d{6}$/, 'RET-');
      eq(log.ret.refund, '40.00', 'refund');
      eq(log.ret.remaining, '80.00', 'المتبقي من المدفوع');
    });
    check('المرتجع: الرف 12 ← 13، والدرج 820 ← 780', () => {
      eq(log.ret.stockBefore, '12', 'stockBefore');
      eq(log.ret.stockAfter, '13', 'stockAfter');
      eq(log.ret.drawerAfter, '780.00', 'drawerAfter');
    });

    // ── مرتجع الجهاز ──
    check('مرتجع الجهاز: الشاشة تعرف أنه جهاز', () => {
      eq(log.deviceOpen.openQty, '1', 'المتاح');
      eq(log.deviceOpen.paid, '700.00', 'المدفوع');
      eq(log.deviceOpen.unitCapLabel, 'المتبقي من المدفوع', 'وسم السقف');
      eq(log.deviceOpen.qtyHidden, true, 'حقل الكمية مخفي للجهاز');
    });
    check('مرتجع الجهاز: RET- والاسترداد 700.00 والمتبقي 0.00', () => {
      match(log.deviceReturn.invoice, /^RET-\d{6}$/, 'RET-');
      eq(log.deviceReturn.refund, '700.00', 'refund');
      eq(log.deviceReturn.remaining, '0.00', 'remaining');
    });
    check('مرتجع الجهاز: لا مخزون عددي (—) والدرج 780 ← 80', () => {
      eq(log.deviceReturn.stockBefore, '—', 'stockBefore');
      eq(log.deviceReturn.stockAfter, '—', 'stockAfter');
      eq(log.deviceReturn.drawerAfter, '80.00', 'drawerAfter');
    });

    // ── المخزون ──
    check('المخزون: جدول واحد بأعمدة البائع', () => {
      eq(log.inventory.heads.join(','), 'النوع,الصنف,الوصف,الإيمي / الباركود,السعر,المتاح,الحالة', 'الأعمدة');
      eq(log.inventory.kinds.join(','), 'all,device,accessory', 'الفلتر');
      eq(log.inventory.count, '2 صنف', 'العدد');
      eq(log.inventory.rows, 2, 'صفوف: إكسسوار وجهاز عاد إلى المخزون');
    });

    // ── العملاء ──
    check('العملاء: أعمدة قائمتهم', () => {
      eq(log.clients.heads.slice(0, 7).join(','), '#,اسم العميل,رقم الموبايل,العنوان,الرصيد الحالي,عدد الفواتير,تاريخ الإضافة', 'الأعمدة');
      eq(log.clients.count, 'عميل واحد', 'العدد');
      eq(log.clients.rows, 1, 'صف واحد');
    });
    check('العملاء: الصف يحمل الاسم والهاتف والرصيد والفاتورة', () => {
      eq(log.clients.first[1], 'أحمد علي', 'الاسم');
      eq(log.clients.first[2], '01001234567', 'الهاتف');
      eq(log.clients.first[4], '0.00', 'الرصيد');
      // فاتورة واحدة لا اثنتان: فاتورة الجهاز صارت status='returned' بعد
      // مرتجعها، واستعلام قائمتهم يعدّ status='completed' وحده (db.js:12820).
      // الرقم هنا يتبع قاعدتهم، لا شهيّتنا.
      eq(log.clients.first[5], '1', 'عدد الفواتير: الإكسسوار وحدها');
    });
    check('العملاء: فتح العميل يعرض سجلّ فواتيره', () => {
      eq(log.clientOpen.detailHidden, false, 'البطاقة ظاهرة');
      eq(log.clientOpen.name, 'أحمد علي', 'الاسم');
      // مكتملة واحدة، والجدول يعرض الاثنتين: المرتجعة تبقى في السجلّ
      eq(log.clientOpen.invoices, '1', 'فواتير مكتملة');
      eq(log.clientOpen.rows, 2, 'صفّا السجلّ: مكتملة ومرتجعة');
    });
  }

  check('الصورتان', () => {
    shots = fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).sort();
    eq(shots.join(','), SHOTS.join(','), 'قائمة اللقطات');
  });

  for (const s of shots) {
    check(`${s} ليست فارغة`, () => {
      const size = fs.statSync(path.join(outDir, s)).size;
      if (!(size > 5000)) throw new Error(`${size} بايت — الشاشة لم تُرسم`);
    });
  }

  // نسخة دائمة للأرشيف وللتقرير — اللقطات دليل، لا ملف مؤقت
  if (results.every((r) => r.ok) && metaPath) {
    fs.mkdirSync(KEEP, { recursive: true });
    for (const s of shots) fs.copyFileSync(path.join(outDir, s), path.join(KEEP, s));
    fs.copyFileSync(metaPath, path.join(KEEP, 'capture.json'));
  }

  for (const r of results) {
    console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : `\n    ${r.err.message}`}`);
  }

  const bad = results.filter((r) => !r.ok).length;
  console.log('');
  console.log(`── المحصلة: ${results.length} فحص · نجح ${results.length - bad} · فشل ${bad} ──`);
  if (bad === 0) console.log(`   النسخة الدائمة: ${KEEP}`);

  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad === 0 ? 0 : 1);
}

main();
