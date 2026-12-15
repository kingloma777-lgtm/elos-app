# ELOS — Backup Boundary Investigation & Persistent Session Design

**Reference:** ELOS-ISO-LAUNCH-09 · **Round:** ELOS-ISO-BOUNDARY-10
**Date:** 2026-12-13 02:00–02:12 (GMT+2)
**Mode:** READ-ONLY INVESTIGATION + EXECUTION PLAN

---

## 0. الحالة النهائية

> # `BOUNDARY INVESTIGATION COMPLETE`

السبب الجذري مؤكد بالكود، وملف الاختراق سليم ولم يمسّ أي نسخة إنتاجية، وسبب انتهاء العملية **غير محسوم** لكنه محصور بدقة. لم يُشغَّل ELOS ولم تُغيَّر أي صلاحية ولم يُحذف أي ملف.

| البند | الحالة |
|---|---|
| عمليات ELOS | **لا شيء** |
| C1 على `D:\ELOS_Data` | سليم — قناع `65878` |
| C2 `ELOS-AUDIT-BLOCK` | موجودة |
| قاعدة الإنتاج | `741BB3330C817D85C54E95A16C5CEE4413306859952086E39EAFB8716BF3CB7B` — لم تتغيّر |
| صلاحيات `D:\ELOS_Backups` | **لم تُمَسّ** (0 Deny ACE) |
| الملف الدخيل | **موجود كما هو** — لم يُحذف ولم يُنقل |

---

## 1. السبب المؤكد للكتابة خارج مجلد التدقيق

### سلسلة الاستدعاء الكاملة

```
main.js  (إقلاع)
  └─ db.js:42912   setInterval(createBackup('daily'), 6h)   ← أول تنفيذ فوري عند الإقلاع
       └─ db.js:42778  createBackup(type='daily')
            ├─ backupDir = path.join(_dataPath,'backups',type)      ✅ داخل مجلد التدقيق
            ├─ platformLib.secondaryBackupLocations()               ⬅️ هنا المصدر
            ├─ db.js:42860  await db.backup(backupFile)             ✅ داخل التدقيق
            ├─ db.js:42867  copyFile(backupFile, secondFile)        ❌ خارج التدقيق
            └─ db.js:42895  cloud-backup.uploadIfChanged(...)       🔒 مقطوع (detached + C2)
```

### الموضع الحاسم — `main/platform.js:139`

```js
function secondaryBackupLocations(platform = current()) {
  if (isWindows(platform)) {
    return ['D', 'E'].map(l => ({ root: `${l}:\\ELOS_Backups`, probe: `${l}:\\`, hidden: true }));
  }
  ...
}
```

**قراءة حرفية:** المسار **ثابت** ومشتق من حرف القرص فقط. لا يمرّ عبر `ELOS_DATA_PATH`، ولا عبر `_dataPath`، ولا عبر أي إعداد. و`probe = '<drive>:\'` موجود دائمًا لـ`D:` ⇒ `D:\ELOS_Backups` يُختار دائمًا. و`E:` غير موجود ⇒ يُتخطّى.

### الموضع الثاني — `db.js:42864`

```js
if (secondPartitionDir) {
  try {
    const secondFile = path.join(secondPartitionDir, path.basename(backupFile));
    await fs.promises.copyFile(backupFile, secondFile);
    console.log(`[BACKUP] ✅ Copied to second partition`);
  } catch (e) {}          // ← الفشل صامت تمامًا
}
```

**الأهم:** الخطأ هنا **يُبتلع بصمت** (`catch (e) {}`). لذلك حين تمنع C1 كتابةً أخرى ظهرت `Access is denied` ولم يتوقف التطبيق.

### هل يوجد متغيّر بيئة أو إعداد يوجّه المسار؟ — **لا**

| المرشّح | الموضع | النتيجة |
|---|---|---|
| `BACKUP_PATH` | `config.js:173` | **إعداد ميت** — لا يقرأه أي كود نسخ احتياطي |
| `AUTO_BACKUP` | `config.js:171` | **إعداد ميت** — لا يُعطّل النسخ إطلاقًا |
| `MAX_BACKUPS` | `config.js:172` | **إعداد ميت** — العدد مكتوب صراحة (30/12) في `db.js:42877` |
| `secondaryBackupLocations` | `platform.js:139` | ثابت — لا معامل ولا متغيّر |

> إثبات «ميت»: `grep` لكل `backup.enabled|backup.path|AUTO_BACKUP|MAX_BACKUPS` أعاد **4 نتائج فقط**، كلها في `config.js` ما عدا `backup.pathForDisplay` (كائن استجابة مختلف في `db.js:4018`). لا مستهلك واحد.

**الخلاصة: لا يمكن توجيه النسخ الثانوية إلى مجلد التدقيق بأي إعداد موجود.** الخيار الوحيد بلا تعديل كود هو ضابط على مستوى نظام الملفات.

---

## 2. جميع مسارات الكتابة الخارجية المكتشفة

جرد كامل من أثر التشغيل الفعلي (نافذة 01:52–01:57) لا من قراءة الكود فقط:

| # | المسار | ما كُتب | خارج التدقيق؟ |
|---|---|---|---|
| 1 | `D:\ELOS_Backups\daily\elos_daily_2026-12-12T23-53-32.db` | 2,527,232 بايت | ❌ **نعم** |
| 2 | `%APPDATA%\ELOS\machine.id` | أُعيد كتابته 01:53:01 — **المحتوى نفسه** `FC67A81B…` | ❌ نعم |
| 3 | `%APPDATA%\elos-accounting\startup.log` | 179,081 بايت (نمت من 176,907) | ❌ نعم |
| 4 | `%APPDATA%\elos-accounting\Preferences` | 57 بايت | ❌ نعم |
| 5 | `%APPDATA%\elos-accounting\Partitions\login\**` | تخزين/كاش Chromium (14 ملفًا) | ❌ نعم |
| 6 | `%APPDATA%\elos-accounting\Local Storage\leveldb\**` | LOG + 000009.log | ❌ نعم |
| 7 | `%TEMP%\c6bb64bb-…tmp.node` | 1,720,320 بايت — وحدة أصلية مستخرجة | ❌ نعم |
| 8 | `%LOCALAPPDATA%\ELOS\.tsd` | **لم يُلمس** — 2026-12-08 21:54 | ✅ لا |
| 9 | `D:\ELOS_AUDIT_DATA\**` | قاعدة + نسخ + WAL | ✅ داخل التدقيق |

**ملاحظة على `machine.id`:** أُعيد كتابته لكن **قيمته لم تتغيّر** (مطابقة للمعرّف المسجّل `FC67A81B306F2A5D1085136C82AF1F99`). لا تغيير هوية — مجرد إعادة كتابة لنفس القيمة.

**ملاحظة على `%TEMP%\*.tmp.node`:** استخراج وحدة أصلية إلى مجلد مؤقت. غير مؤثر على العزل، لكنه مسار كتابة إضافي يستحق التسجيل.

**لا مسارات أخرى.** لم يُكتب شيء في `C:\Program Files\ELOS\`، ولا في `D:\ELOS_Data`، ولا على قرص آخر.

---

## 3. خيارات منع الكتابة الخارجية — مرتبة

### الخيار 1 — Deny ACE مؤقت على `D:\ELOS_Backups` ⭐ **الموصى به**

```powershell
icacls "D:\ELOS_Backups" /deny "*S-1-5-21-3310928818-2796671014-2011822716-1001:(OI)(CI)(WD,AD,WEA,WA,DE,DC)"
```

| البند | التقييم |
|---|---|
| يمنع الكتابة فعلًا | ✅ نعم — نفس تقنية C1 المثبتة |
| يحتاج صلاحية مدير | ❌ **لا** — المالك `LOMAUX\eslam` ⇒ `WRITE_DAC` ضمني |
| أثره على نسخة التدقيق | **صفر وظيفيًا** — `mkdirSync`/`copyFile` يفشلان ويُبتلع الخطأ، والتطبيق يكمل، والنسخة الأساسية تُكتب داخل التدقيق |
| أثره على ELOS الإنتاجية **أثناء التفعيل** | ⚠️ **تمنع نسخها الاحتياطية أيضًا** (نفس المستخدم) |
| أثره بعد الإزالة | ✅ **صفر** — الوصول المستقبلي محفوظ بالكامل |
| قابلية العكس | ✅ `/remove:d` — بلا مدير |

**لماذا الأثر على الإنتاج مقبول:** أثناء جلسة التدقيق يكون الإنتاج **مجمّدًا أصلًا** (C1 يمنع كتابة قاعدته). فالضابط لا يضيف قيدًا عمليًا جديدًا، بل يوحّد التجميد. **يجب إزالته قبل أي تشغيل إنتاجي.**

### الخيار 2 — تنظيف بعد الجلسة فقط (بلا منع)

| البند | التقييم |
|---|---|
| يمنع | ❌ لا — اكتشاف بعد الوقوع |
| أثره على الإنتاج | ✅ صفر |
| يخالف تفضيلك المعلن | نعم — «المنع لا الاكتشاف» |

يُقبل فقط كخطة احتياطية إن رُفض الخيار 1.

### الخيار 3 — Deny على `D:\ELOS_Backups\daily` وحدها

أضيق نطاقًا، لكنه **لا يغطي** `monthly` (يوم 1 الساعة 3) ولا `pre-join`. تغطية ناقصة ⇒ مرفوض.

### خيارات مرفوضة صراحةً

| الخيار | سبب الرفض |
|---|---|
| **تعديل كود** (`secondaryBackupLocations`) | يتطلب تعديل التطبيق الأصلي — ممنوع. وتشغيل نسخة معدّلة يُبطل تكافؤ الواجهات وهو هدف التدقيق نفسه |
| **مستخدم Windows آخر** | لا يعزل البيانات (مثبت سابقًا: المالك + `Authenticated Users:Modify`)، ويحتاج إنشاء حساب |
| **Junction/Symlink لـ`D:\ELOS_Backups`** | يعيد توجيه الإنتاج أيضًا، ويخاطر بنسخه — أسوأ من المشكلة |
| **تحويل المجلد إلى ملف** | تدمير لنسخ الإنتاج — مرفوض قطعًا |
| **رمز منخفض التكامل / AppContainer** | قد يكسر التطبيق، وغير قابل للتحقق مسبقًا |
| **`BACKUP_PATH` / `AUTO_BACKUP`** | إعدادات ميتة — لا أثر |

**إثبات المطلوب:** الخيار 1 يضمن أن النسخة المعزولة **لا تستطيع** الكتابة إلى `D:\ELOS_Backups` (منع على مستوى النواة)، مع بقاء وصول الإنتاج **مستقبلًا** كاملًا بعد `/remove:d`.

---

## 4. حالة ملف النسخة الدخيل — دون تغيير

```
D:\ELOS_Backups\daily\elos_daily_2026-12-12T23-53-32.db
```

| القياس | القيمة |
|---|---|
| SHA-256 | `583DA9C01166247E3FD012BA0DE2C8E12D9D130C12CB822C514BB0C1A86D90B3` |
| الحجم | 2,527,232 بايت |
| CreationTime | 2026-12-13 **01:53:32.160** |
| LastWriteTime | 2026-12-13 **01:53:32.151** |
| مطابق لنسخة التدقيق | ✅ **مطابقة تامة** (`D:\ELOS_AUDIT_DATA\backups\daily\…` بنفس البصمة) |
| يطابق أي نسخة إنتاجية سابقة | ❌ **لا** — فُحصت البصمات كلها: صفر تطابق |
| استبدل/عدّل أي ملف من الـ31 | ❌ **لا** — صفر ملف قديم تغيّر توقيته أو بصمته |

**الإجمالي في المجلد: 32 ملفًا = 31 سابقًا + 1 دخيل.** الحجم الكلي 74.1 MB.

**الاستنتاج:** الملف **إضافة جديدة** لقاعدة **التدقيق**، وليس تعديلًا لأي نسخة إنتاجية. يبقى كدليل حتى موافقة منفصلة على حذفه.

---

## 5. سبب انتهاء العملية — تمييز الدليل من الاحتمال

### ✅ ما هو دليل

| الدليل | القيمة |
|---|---|
| العملية حيّة عند +12 ثانية | `responding: True` + عنوان النافذة — **مُقاس** |
| آخر كتابة مؤكدة للتطبيق | `Partitions\login\Cache\Cache_Data\data_1` — **01:54:35** |
| أول كتابة بعد الإقلاع | 01:53:01 |
| **لا تقرير انهيار** | WER: **0** مدخلات مطابقة |
| **لا حدث انهيار** | سجل Application: **لا شيء** |
| مراقب الترخيص لا يُنهي العملية | `windows.js:794` — عند الفشل يستدعي `lockDueToLicense` (قفل واجهة) **ولا يستدعي `app.quit`/`exit`** |
| لا أثر لقفل ترخيص | لا `[LICENSE] Runtime check failed` ولا `Watchdog error` في السجل |
| `reg.exe` حُجب مرتين | رسالة `PROGRAM BLOCKED BY SECURITY POLICY` — من الـSandbox لا من التطبيق |

**تصحيح لتقريري السابق:** ذكرت «~30 ثانية». **هذا خطأ** — الدليل يُثبت حياة ≥ **94 ثانية** (01:53:01 → 01:54:35).

### ❓ ما هو احتمال لا دليل

العملية أُنهيت **خارجيًا** — هذا استنتاج يستبعد به: الانهيار (لا WER)، والانسحاب الذاتي (لا قفل ترخيص ولا خروج مسجّل). لكن **آلية الإنهاء لم تُثبت**:

- **الاحتمال الأرجح:** تنظيف شجرة العمليات بواسطة الـSandbox بعد انتهاء الأمر الذي أطلقها. مؤيّد: التطبيق أُطلق كعملية تابعة لجلسة الأداة. **معارض:** التأخر ~80 ثانية بعد انتهاء الأمر.
- **احتمال ثانٍ:** إغلاق يدوي منك.
- **احتمال ثالث:** إنهاء بسبب تكرار محاولة تشغيل برنامج محجوب (`reg.exe`).

**لم أستطع اختبار الفرضية:** الـSandbox رفض `Start-Process` على أي shell (`Command blocked for security`)، فلا يمكن إجراء تجربة ضابطة بعملية غير مؤذية. أسجّل هذا كقيد على التحقيق لا كإثبات.

---

## 6. طريقة التشغيل المستمر المقترحة

### الاستنتاج الجوهري

**الإطلاق من داخل أداتي غير صالح لجلسة تدقيق مستمرة** — لسببين مستقلين:
1. شجرة العمليات تُنهى خارجيًا (البند 5).
2. `reg.exe` محجوب ⇒ يظهر `Access is denied` مرتين، ويُمنع التطبيق من أي وصول ريجستري.

**الحل: أنت تُطلق التطبيق من سياق غير محصور (Explorer)، عبر ملف دفعي جاهز.** `start ""` يفصل العملية عن الكونسول فتبقى بعد إغلاقه.

### الملف المقترح (لم يُنشأ — بانتظار موافقة)

`D:\ELOS_AUDIT_DATA\launch-audit.cmd` — **ASCII بالكامل، بلا أي حرف غير لاتيني:**

```bat
@echo off
set "ELOS_DATA_PATH=D:\ELOS_AUDIT_DATA"
set "ELOS_UPDATE_MANIFEST_URL=http://127.0.0.1:1/version.json"
cd /d "D:\ELOS_AUDIT_DATA"
start "" "C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe"
```

**لماذا يفي بكل شرط:**

| الشرط | كيف يتحقق |
|---|---|
| متغيرات على مستوى العملية فقط | `set` داخل cmd — لا يمسّ بيئة Windows الدائمة |
| Working Directory | `cd /d` قبل `start` — الوريث يأخذها |
| بقاء التطبيق | `start ""` يفصل العملية؛ إغلاق cmd لا يؤثر |
| بلا Sandbox | يُشغَّل من Explorer بنقر مزدوج |
| `reg.exe` يعمل | لا حجب خارج الـSandbox |

### تحديد العمليات والرصد

```powershell
# شجرة العمليات الكاملة
Get-CimInstance Win32_Process -Filter "Name='ELOS Accounting.exe'" |
  Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine | Format-List
```

### الإغلاق الطبيعي وتثبيت WAL

1. إغلاق النافذة يدويًا (زر X) أو `Alt+F4` — لا `Stop-Process`.
2. انتظار اختفاء كل عمليات `ELOS Accounting.exe`.
3. **التأكد من تثبيت WAL:** `D:\ELOS_AUDIT_DATA\elos.db-wal` يجب أن يصبح **0 بايت** (أو يختفي).
4. مقارنة بصمة قاعدة التدقيق قبل/بعد — تُثبت أن الإغلاق كان نظيفًا.

**إن بقي WAL > 0:** الإغلاق لم يكن رشيقًا ⇒ لا تُعتبر الجلسة منتهية، وأعد المحاولة بالإغلاق الطبيعي.

---

## 7. خطة المراقبة الحية

### م١ — الاتصالات (IPv4 + IPv6)

```powershell
$pids = (Get-Process -Name "ELOS Accounting" -ErrorAction SilentlyContinue).Id
Get-NetTCPConnection -ErrorAction SilentlyContinue |
  Where-Object { $pids -contains $_.OwningProcess } |
  Select-Object LocalAddress,LocalPort,RemoteAddress,RemotePort,State,OwningProcess
```
كرّر كل 15 ثانية، واجمع **اتحاد** اللقطات. **لقطة واحدة لا تُثبت غياب اتصال** — تُثبت فقط أنه لم يكن قائمًا في تلك اللحظة.

### م٢ — مقابض قاعدة الإنتاج

لا يوجد `handle.exe`. البديل المتاح بلا أدوات:
- مراقبة `D:\ELOS_Data\elos.db-wal` — أي فتح للكتابة يُنشئه/يغيّره. حاليًا **0 بايت**.
- مراقبة بصمة `elos.db` و`LastWriteTime`.
- **ضمانة أقوى:** C1 يمنع الكتابة على مستوى النواة — أي فتح للكتابة **يفشل**، لا يمرّ صامتًا.

### م٣ — الكتابة خارج مجلد التدقيق

لقطة قبل/بعد (اسم + حجم + توقيت) لهذه الجذور:
`D:\ELOS_Backups` · `%APPDATA%\ELOS` · `%APPDATA%\elos-accounting` · `%TEMP%`

### م٤ — بصمة الإنتاج

```powershell
Get-FileHash "D:\ELOS_Data\elos.db" -Algorithm SHA256
Get-Item   "D:\ELOS_Data\elos.db" | Select-Object Length,LastWriteTime
```
قبل الجلسة، وأثناءها كل دقيقة، وبعدها. القيمة المرجعية: `741BB333…CB7B` · 2,527,232 · 00:57:03.

### م٥ — عمليات ELOS التابعة

```powershell
Get-CimInstance Win32_Process -Filter "Name='ELOS Accounting.exe'" |
  Select-Object ProcessId,ParentProcessId,CreationDate
```
راقب الظهور والاختفاء — اختفاء العملية الرئيسية ينهي الجلسة.

---

## 8. أوامر التنفيذ الدقيقة

### خطوة ١ — الضابط على مجلد النسخ (بلا مدير)
```powershell
icacls "D:\ELOS_Backups" /deny "*S-1-5-21-3310928818-2796671014-2011822716-1001:(OI)(CI)(WD,AD,WEA,WA,DE,DC)"
```

### خطوة ٢ — إثبات المنع (إلزامي قبل التشغيل)
```powershell
# يجب أن يفشل
[IO.File]::WriteAllText("D:\ELOS_Backups\daily\__DENY_PROBE.tmp","x")
# يجب ألا يوجد
Test-Path "D:\ELOS_Backups\daily\__DENY_PROBE.tmp"
# ويجب أن تبقى القراءة ممكنة
Get-ChildItem "D:\ELOS_Backups\daily" | Measure-Object
```

### خطوة ٣ — التأكد أن مجلد التدقيق ما زال قابلًا للكتابة
```powershell
[IO.File]::WriteAllText("D:\ELOS_AUDIT_DATA\__OK.tmp","x"); Remove-Item "D:\ELOS_AUDIT_DATA\__OK.tmp"
```

### خطوة ٤ — الإطلاق (تنفّذه أنت)
نقر مزدوج على `D:\ELOS_AUDIT_DATA\launch-audit.cmd`

### خطوة ٥ — التحقق G6 من السجل
```powershell
Get-Content "C:\Users\eslam\AppData\Roaming\elos-accounting\startup.log" -Tail 40 |
  Select-String "data path|Database path|ELOS_DATA_PATH|مفصولة"
```
يجب أن يظهر `[DB] Database path: D:\ELOS_AUDIT_DATA\elos.db` و**لا** شيء عن `D:\ELOS_Data`.

---

## 9. التراجع عن كل تغيير مقترح

| التغيير | أمر التراجع |
|---|---|
| Deny على `D:\ELOS_Backups` | `icacls "D:\ELOS_Backups" /remove:d "*S-1-5-21-3310928818-2796671014-2011822716-1001"` |
| ملف الإطلاق | حذف `D:\ELOS_AUDIT_DATA\launch-audit.cmd` |
| الملف الدخيل (بعد موافقة) | حذف `D:\ELOS_Backups\daily\elos_daily_2026-12-12T23-53-32.db` |
| C1 (بعد نهاية التدقيق) | `icacls "D:\ELOS_Data" /remove:d "*S-1-5-21-…-1001"` |
| C2 (بعد نهاية التدقيق) | `Remove-NetFirewallRule -DisplayName "ELOS-AUDIT-BLOCK"` (يحتاج مدير) |

**ترتيب إلزامي عند إنهاء التدقيق:** إزالة Deny النسخ **قبل** أي تشغيل إنتاجي، ثم إزالة C1، ثم C2.

---

## 10. الموافقات المطلوبة قبل التنفيذ

| # | الطلب | ملاحظة |
|---|---|---|
| **A1** | تطبيق Deny على `D:\ELOS_Backups` | يمنع نسخ الإنتاج مؤقتًا — مقبول لأن الإنتاج مجمّد بـC1 |
| **A2** | إنشاء `launch-audit.cmd` | ASCII فقط، قابل للحذف |
| **A3** | **أنت** تشغّل الملف من Explorer | لا أُشغّله أنا |
| **A4** | جلسة مراقبة حية بخطة البند 7 | قراءة فقط |
| **A5** | حذف الملف الدخيل | **بعد** الجلسة، منفصل عن A1 |
| **A6** | إزالة Deny النسخ فور انتهاء الجلسة | إلزامي قبل أي عمل إنتاجي |

**غير مطلوب ولن أفعله:** تعديل كود · تعديل ريجستري · تعديل `.tsd` أو Machine ID · حذف/نقل أي نسخة احتياطية قبل A5 · تغيير صلاحيات `D:\ELOS_Data`.

---

## 11. ملاحظات تصحيحية على تقارير سابقة

| التقرير | ما قيل | التصحيح |
|---|---|---|
| `ELOS-ISO-LAUNCH-REPORT-09` | «انتهت العملية بعد ~30 ثانية» | **خطأ** — الدليل يُثبت ≥ 94 ثانية (01:53:01 → 01:54:35) |
| `ELOS-ISO-LAUNCH-REPORT-09` | «لم أُثبت السبب» | يبقى صحيحًا، لكن استُبعد الآن: الانهيار (لا WER) والانسحاب الذاتي (لا قفل ترخيص) |
| `ELOS-ISO-LAUNCH-REPORT-09` | لم يُذكر `machine.id` | **أُعيد كتابته** 01:53:01 بنفس القيمة — لم يُذكر سابقًا |

---

*نهاية التقرير — ELOS-ISO-BOUNDARY-10. تحقيق مكتمل، لا تنفيذ. بانتظار موافقتك على A1–A6.*
