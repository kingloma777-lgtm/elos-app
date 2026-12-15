# AUDIT-PHASE-2 — أدلة تدقيق الواجهة (Read-Only)

لا يحتوي هذا المجلد أي ملف من `elos-app`. كل ما فيه أدلة وسكربتات تشغيل.

```
REPORT.md                     التقرير (A–K)
evidence/screens-new.json     الـ39 شاشة: محتواها، أزرارها، حالات الخطأ
evidence/screen-table.md      الجدول الخام للشاشات
evidence/flow-001-add-device.json   حفظ جهاز: الطلبات + الحالة + القاعدة
evidence/flow-002-003.json          حفظ إكسسوار + حفظ عميل
evidence/flow-004-pos-sale.json     نقطة البيع (جزئي)
shots/                        62 لقطة شاشة
logs/                         سجل خادم الترخيص وسجلات الجلسة
harness/                      السكربتات
```

## كيف شُغِّل التطبيق

```bash
cd D:/temo/AUDIT-PHASE-2
node harness/walk2.js "pos,inventory,clients" --shots   # جولة شاشات
node harness/flow-001-add-device.js                     # حفظ جهاز
node harness/flow-002-003.js                            # إكسسوار + عميل
node harness/new-step2-trial.js                         # بوابة الترخيص (UI-001)
```

المشغّل: Playwright (`playwright-core` من `temo-web/node_modules`) + `_electron.launch`
على `elos-app/node_modules/electron/dist/electron.exe`، بمجلد بيانات مؤقت
(`ELOS_DATA_DIR`) و`--user-data-dir` مؤقت.

**الدخول:** جلسة تُنشأ داخل القاعدة المؤقتة بوحدات المشروع نفسها
(`AppDatabase` + `createAuth.createSession`)، ثم تُحقن في `localStorage` ويُنقل
الشِل إلى `app.html#<route>` من العملية الرئيسية — نفس مسار `--capture-login`.

**القراءة:** المحتوى إما في `<iframe name="page-iframe">` أو محقون في مستند الشِل؛
`harness/lib/ui.js` يختار الحاوية التي تحمل نصًّا فعليًا ويتجاهل إطار `pos.html`
المخفي (1×1) الذي كان يخدع القارئ.

**رصد الطلبات:** `window.fetch` يُغلَّف داخل الإطار قبل النقر، فتُسجَّل كل نداءات
`elos-db://` بحالتها وجسمها — لا استنتاج من الكود.

## قواعد لم تُخترق

- `elos-app` و`temo-web`: HEAD كما هو، `git status` صفر قبل وبعد.
- لا كتابة في `D:/ELOS_Data` ولا `C:/Program Files/ELOS` ولا `elos-app/data`.
- لم يُزوَّر ترخيص: بوابة الترخيص سُجِّلت كعيب (UI-001) ولم تُتجاوز إلا بمدخل
  المشروع المعلن، ومذكور ذلك صراحةً في التقرير.
- خادم الترخيص المحلي (temo-web على 3000) وMariaDB (3307) شُغِّلا لهذه الجولة
  وأُوقِفا بعدها؛ لم يُعدَّل `.env`.
