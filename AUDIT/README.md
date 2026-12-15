# AUDIT — أدلة التدقيق العكسي ومقارنة التطابق

هذا المجلد **لا يحتوي كود التطبيق**. فيه فقط أدلة التدقيق وسكربتات إعادة توليدها،
حتى لا تختلط بملفات التشغيل في `elos-app` أو `temo-web`.

## المحتويات

```
REPORT.md                      التقرير النهائي (الأقسام A–J)
evidence/
  env/environment.json         جرد البيئة: المسارات، الإصدارات، التجزئات
  env/asar-parity.json         274/274 ملفًا: app.asar مقابل شجرة D:/elos-full
  db/original.snapshot.db      نسخة معزولة من قاعدة ELOS (114 جدولًا)
  db/new.snapshot.db           نسخة معزولة من قاعدة elos-app (119 جدولًا)
  matrix/matrix.json|.md       مصفوفة 74 مسار GET على النظامين
  screens/screens.json|.md     جرد 39 شاشة وحكم كل واحدة
  scenarios/s1.json            إضافة صنف/عميل (ينتهي بـ501)
  scenarios/s2.json            بيع 3×40 + مرتجع + أثر على المخزون/الدرج
harness/                       السكربتات التي أنتجت كل ما فوق
```

## التشغيل

```bash
cd D:/temo/AUDIT
export NODE_PATH="D:/ELOS_Data/node_modules"   # better-sqlite3 الموجود مع ELOS

node harness/snapshot.js       # نسخ متسقة عبر WAL، المصدر للقراءة فقط
node harness/asar-parity.js    # يثبت أن D:/elos-full هو كود التطبيق المثبَّت
node harness/matrix.js         # 74 مسارًا على النظامين، نفس الطلب
node harness/screens.js        # كل شاشة: مساراتها، المسجَّل، المفقود، الكتابات
node harness/scenario-s1.js    # سيناريو التجهيز
node harness/scenario-s2.js    # سيناريو البيع والمرتجع
```

## كيف يعمل الـharness

- `harness/lib/boot-ref.js` — يُقلع `D:/elos-full/db.js` عبر `initDb(dataDir)` على
  مجلد مؤقت، ويستخدم `handleProtocolRequest` نفسها التي يخدمها بروتوكول `elos-db://`
  في التطبيق المثبَّت. لا Electron، ولا تعديل على الملفات الأصلية.
- `harness/lib/boot-new.js` — يبني نفس الكائنات التي يبنيها `src/main/main.js`
  (`AppDatabase` + `backend/*` + `createViews` + `createAuth`) ثم `createElosDb`.
- الدخول: يُضبط `password_hash` لمستخدم اختبار بكلمة مرور معروفة **داخل النسخة
  المؤقتة فقط**، ثم يُسجَّل الدخول من مسار `login` الحقيقي. لا استخراج لكلمات مرور.

## قواعد لم تُخترق

- لم يُكتب في `D:/ELOS_Data/elos.db` ولا في `C:/Program Files/ELOS` ولا في
  `D:/temo/elos-app/data` — كل الاختبارات على نسخ مؤقتة.
- لم يُعدَّل ملف واحد من شجرة ELOS المرجعية.
- كل رقم في التقرير مأخوذ من ملف داخل `evidence/`، لا من الذاكرة.

## سقف الدقة

- عدّ المسارات المرجعية (389) مبني على الأسماء الحرفية في `db.js`؛ المسارات المبنية
  بـ`startsWith` أو بمتغيّر غير محسوبة. العدد الحقيقي أكبر.
- كاشف مسارات الشاشات لا يرى الروابط الديناميكية (`elos-db://${…}`)؛ الشاشات
  الثماني المصنَّفة «بلا نداءات» دُقِّقت يدويًا ما عدا `warehouses` التي تبيّن أن
  مسارها مسجَّل.
