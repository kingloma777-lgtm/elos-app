# ELOS — C1 + C2 Execution Report

**Reference:** ELOS-ISO-PLAN-05 · **Round:** ELOS-C1C2-EXEC-06
**Mode:** APPROVED CONTROL EXECUTION
**Date:** 2026-12-13 01:15–01:25 (GMT+2)
**Identity:** `LOMAUX\eslam` · SID `S-1-5-21-3310928818-2796671014-2011822716-1001`
**Token state:** `IsAdmin = False` (غير مرفوع الصلاحية)

---

## 0. الخلاصة التنفيذية

| الضابط | الحالة | التحقق |
|---|---|---|
| **C1 — حماية البيانات (ACL Deny)** | ✅ **نُفِّذ ومُتحقَّق منه** | قراءة تنجح · كتابة تُرفض · إلحاق يُرفض · حذف يُرفض · لا ملف أُنشئ · Deny موروث في كل الشجرة |
| **C2 — حظر الشبكة الصادرة** | ⛔ **محجوب — يحتاج صلاحية مدير** | `Access is denied` من Windows · لا قاعدة أُنشئت · لا أثر جزئي |

**الحكم:** **C1 EXECUTED & VERIFIED · C2 BLOCKED (ELEVATION REQUIRED)** ⇒ التنفيذ **جزئي**.
لا يجوز الانتقال إلى خطوات النسخ والتشغيل قبل تنفيذ C2 من جلسة مرتفعة الصلاحية.

**الأثر الجانبي الحرج:** ما دام C1 فعّالًا، **التطبيق الأصلي لا يستطيع العمل بشكل طبيعي** (لا يكتب قاعدة، لا ينشئ نسخًا احتياطية، لا يزامن). هذا مقصود، لكن يجب رفع الضابط قبل أي استخدام عادي لـ ELOS.

---

## 1. C1 — الضابط والحالة

### 1.1 ما نُفِّذ بالضبط

```powershell
icacls "D:\ELOS_Data" /deny "*S-1-5-21-3310928818-2796671014-2011822716-1001:(OI)(CI)(WD,AD,WEA,WA,DE,DC)"
```
النتيجة: `Successfully processed 1 files; Failed processing 0 files` · exit code `0`

| الخاصية | القيمة |
|---|---|
| النوع | `Deny` (صريح، `IsInherited = False`) |
| الهوية | **SID** الحساب الحالي — لا الاسم، لتفادي أي التباس |
| الحقوق الممنوعة | `FILE_WRITE_DATA` · `FILE_APPEND_DATA` · `FILE_WRITE_EA` · `FILE_WRITE_ATTRIBUTES` · `FILE_DELETE_CHILD` · `DELETE` |
| القناع الرقمي | `65878` = `0x10156` |
| الوراثة | `ContainerInherit, ObjectInherit` · Propagation `None` |
| النطاق | الشجرة كاملة (المجلد + كل الملفات والمجلدات الفرعية) |

### 1.2 لماذا لم تُستخدم `(W,D,AD)` كما في الخطة

الخطة نصّت على `(W,D,AD)`. **الحرف `W` ليس بدائيًا** — إنه مرادف عام يُترجم إلى `FILE_GENERIC_WRITE` الذي **يضمّ `READ_CONTROL`**. منع `READ_CONTROL` يعطّل قراءة واصف الأمان وقد يُسبب أخطاء وصول غير متوقعة. لذلك استُخدمت البتات الصريحة بدلًا منه، وهو ما يحقّق شرط «Deny ACE **محدد**» بدقة أعلى.

**تم التحقق عمليًا أن القراءة لم تتأثر** — وهذا هو الدليل على صحة الاختيار.

### 1.3 الحفاظ على الصلاحيات الأصلية

| الفحص | النتيجة |
|---|---|
| عدد ACE الأصلية (Allow) | **8 من 8** محفوظة |
| كلها ما زالت موروثة | ✅ `True` |
| `AreAccessRulesProtected` | `False` — الوراثة **لم تُقطع** |
| المالك | `LOMAUX\eslam` — **لم يتغيّر** |
| SDDL قبل | 254 حرفًا |
| SDDL بعد | 326 حرفًا (الفرق = ACE المنع فقط) |
| `D:AI` في SDDL | ✅ الوراثة التلقائية سليمة |

لم يُحذف أو يُستبدل أي ACE. لم تُغيَّر ملكية. لم تُمسّ صلاحيات أي حساب آخر.

### 1.4 نتائج الاختبارات الوظيفية

| # | الاختبار | المتوقع | النتيجة |
|---|---|---|---|
| 1 | قراءة `elos.dat` | تنجح | ✅ **نجحت** |
| 2 | قراءة رأس `elos.db` الثنائي | تنجح | ✅ **نجحت** — `SQLite format 3` |
| 3 | إنشاء ملف في الجذر | يفشل | ✅ **رُفض** — `Access to the path ... is denied` |
| 4 | التأكد أن الملف لم يُنشأ | غير موجود | ✅ `probe exists: False` |
| 5 | إنشاء ملف في `backups\daily` | يفشل | ✅ **رُفض** — الوراثة تعمل في العمق |
| 6 | التأكد أن الملف الثاني لم يُنشأ | غير موجود | ✅ `probe2 exists: False` |
| 7 | إلحاق بـ `elos.db` | يفشل | ✅ **رُفض** |
| 8 | حذف `trial-contact.json` | يفشل | ✅ **رُفض** — والملف ما زال موجودًا |

**كل الشروط تحققت. لم يُستدعَ أي مسار استعادة.**

### 1.5 انتشار المنع — تحقق مباشر

| المسار | Deny موجود | موروث |
|---|---|---|
| `D:\ELOS_Data\elos.db` | ✅ | `True` |
| `D:\ELOS_Data\data` | ✅ | `True` |
| `D:\ELOS_Data\backups\daily` | ✅ | `True` |
| `D:\ELOS_Data\node_modules` | ✅ | `True` |

---

## 2. نسخة ACL الأصلية — المكان والاستعادة

### 2.1 مكان الحفظ

```
D:\temo\AUDIT-WINDOWS-ISOLATED\acl\
```

| الملف | الحجم | الغرض |
|---|---|---|
| `acl-original-root-sddl.txt` | 259 B | SDDL للجذر — **المرجع الأساسي** |
| `acl-original-root.xml` | 5,309 B | كائن ACL كامل (`Export-Clixml`) |
| `acl-original-icacls.sddl` | 276,764 B | 998 عنصرًا بصيغة `icacls /save` |
| `acl-original-tree.txt` | 237,428 B | لقطة مقروءة: المالك + SDDL لكل عنصر |

**إثبات قابلية الاستعادة:** أُعيد قراءة SDDL من القرص وقُورن بالحالة الحيّة ⇒ **مطابقة تامة (`True`)**. ولقطة الشجرة التقطت **998 عنصرًا، 0 فشل**.

### 2.2 أمر الاستعادة الدقيق (مُختبَر فعليًا)

```powershell
icacls "D:\ELOS_Data" /remove:d "*S-1-5-21-3310928818-2796671014-2011822716-1001"
```

هذا يحذف **ACE المنع المُضاف فقط**، ولا يمسّ أي ACE سابقة — وهو بالتحديد المطلوب: استعادة الحالة الأصلية دون حذف صلاحيات قائمة.

**لماذا هذا آمن:** لم يُمنع `WRITE_DAC` ولا `WRITE_OWNER` ولا `READ_CONTROL`، فالمالك يحتفظ دائمًا بالقدرة على إزالة ACE المنع.

**إثبات التنفيذ:** أُجري اختبار على مجلد مؤقت (`D:\temo\_acl_selftest`) بنفس الأمر: طُبِّق المنع ⇒ ظهر (`True`) ⇒ `/remove:d` ⇒ اختفى (`False`) ⇒ الكتابة عادت تعمل. **ثم حُذف مجلد الاختبار بالكامل.** الأمر إذن ليس نظريًا.

### 2.3 الاستعادة الكاملة من اللقطة (احتياطي)

```powershell
icacls "D:\" /restore "D:\temo\AUDIT-WINDOWS-ISOLATED\acl\acl-original-icacls.sddl"
```
> اللقطة تخزّن المسار نسبيًا باسم `ELOS_Data`، لذا القاعدة هي `D:\` لا `D:\ELOS_Data`. **تحقّق بعدها** بـ `icacls "D:\ELOS_Data"` قبل الاعتماد عليها. هذا مسار احتياطي فقط؛ `/remove:d` أعلاه هو الموصى به لأنه أدقّ ولا يمسّ شيئًا آخر.

---

## 3. C2 — الحالة

### 3.1 ما حدث

```
New-NetFirewallRule -DisplayName "ELOS-AUDIT-BLOCK" -Direction Outbound -Action Block `
  -Program "C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe" -Enabled True -Profile Any

⇒ Microsoft.Management.Infrastructure.CimException
⇒ Access is denied.
```

**السبب:** إنشاء قاعدة جدار حماية يتطلب رمزًا مرتفع الصلاحية، والجلسة الحالية `IsAdmin = False`. **ليس خطأ صياغة ولا خطأ مسار.**

### 3.2 حالة ما قبل الإنشاء (الفحص الإلزامي)

| الفحص | النتيجة |
|---|---|
| قاعدة `ELOS-AUDIT-BLOCK` موجودة مسبقًا؟ | ❌ **لا** — `Get-NetFirewallRule` و`netsh` كلاهما: غير موجودة |
| قاعدة متعارضة؟ | ⚠️ توجد قاعدة **`ELOS Accounting`** — `Inbound / Allow / Enabled` |
| الإجراء عليها | **لم تُلمس ولم تُعدَّل** (تحقق بعد المحاولة: ما زالت كما هي) |
| الملف التنفيذي | موجود — 188,830,208 بايت — إصدار **4.2.0** |
| أثر جزئي بعد الفشل | ❌ لا شيء — القاعدة غير موجودة |

### 3.3 الأمر المطلوب تنفيذه من جلسة **مرتفعة الصلاحية**

```powershell
New-NetFirewallRule -DisplayName "ELOS-AUDIT-BLOCK" `
  -Direction Outbound -Action Block `
  -Program "C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe" `
  -Enabled True -Profile Any `
  -Description "ELOS-ISO-PLAN-05 C2: block outbound network for original ELOS during isolated audit"
```

بديل عبر `netsh` (من موجّه مرتفع):
```
netsh advfirewall firewall add rule name="ELOS-AUDIT-BLOCK" dir=out action=block program="C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe" enable=yes profile=any
```

> **ملاحظة تصميمية مهمة:** القاعدة تُقيَّد بـ`-Program` فقط، بلا `-Protocol` ولا `-RemoteAddress`، لأن التقييد بالبرنامج يغطي كل المنافذ والبروتوكولات ويشمل DNS وTCP وTLS معًا — وهو ما يحتاجه C2 فعليًا.

---

## 4. أوامر التحقق

### C1
```powershell
icacls "D:\ELOS_Data"
(Get-Acl "D:\ELOS_Data").Access | Where-Object AccessControlType -eq 'Deny' |
  Format-List IdentityReference,FileSystemRights,IsInherited,InheritanceFlags
(Get-Acl "D:\ELOS_Data\elos.db").Access | Where-Object AccessControlType -eq 'Deny'
(Get-Acl "D:\ELOS_Data").AreAccessRulesProtected      # يجب False
```
اختبار وظيفي سريع (يجب أن يفشل):
```powershell
[IO.File]::WriteAllText("D:\ELOS_Data\__probe.tmp","x")   # Access denied
```

### C2 (بعد التنفيذ)
```powershell
Get-NetFirewallRule -DisplayName "ELOS-AUDIT-BLOCK" |
  Format-List Name,DisplayName,Direction,Action,Enabled,Profile
Get-NetFirewallRule -DisplayName "ELOS-AUDIT-BLOCK" |
  Get-NetFirewallApplicationFilter | Select-Object Program
```
يجب أن يظهر: `Direction=Outbound` · `Action=Block` · `Enabled=True` · `Profile=Any` · `Program=C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe`

**«القاعدة موجودة» ≠ «القاعدة فعّالة»:** الفعالية تُثبت بـ`Enabled=True` **و**`Profile` يغطي ملف الشبكة النشط. يُنصح بفحص الملف النشط:
```powershell
Get-NetConnectionProfile | Select-Object Name,NetworkCategory
```

---

## 5. أوامر التراجع

| التغيير | أمر التراجع |
|---|---|
| **C1 — ACE المنع** | `icacls "D:\ELOS_Data" /remove:d "*S-1-5-21-3310928818-2796671014-2011822716-1001"` |
| **C1 — استعادة كاملة** | `icacls "D:\" /restore "D:\temo\AUDIT-WINDOWS-ISOLATED\acl\acl-original-icacls.sddl"` |
| **C2 — القاعدة** | `Remove-NetFirewallRule -DisplayName "ELOS-AUDIT-BLOCK"` |
| **C2 — بديل** | `netsh advfirewall firewall delete rule name="ELOS-AUDIT-BLOCK"` |

التراجع عن C1 **لا يحتاج صلاحية مدير** (المالك يحتفظ بـ`WRITE_DAC`). التراجع عن C2 **يحتاج** صلاحية مدير.

---

## 6. المخاطر والانحرافات عن الخطة

### 6.1 انحرافات

| # | الانحراف | التبرير |
|---|---|---|
| 1 | حقوق المنع `(WD,AD,WEA,WA,DE,DC)` بدل `(W,D,AD)` | `W` يضمّ `READ_CONTROL`؛ منعه يعطّل قراءة واصف الأمان. البتات الصريحة أدقّ وتحقق «ACE محدد». القراءة مُثبتة عمليًا |
| 2 | C2 لم يُنفَّذ | لا صلاحية مدير. **لم أحاول تجاوزها** |
| 3 | استخدام `/remove:d` كأمر الاستعادة الأساسي بدل `/restore` | أدقّ: يحذف ACE المُضاف فقط ولا يعيد كتابة DACL كاملًا |

### 6.2 مخاطر قائمة

| الخطورة | الخطر | الملاحظة |
|---|---|---|
| **عالية (تشغيلية)** | ما دام C1 فعّالًا، ELOS الأصلي **لا يعمل طبيعيًا** — لا كتابة قاعدة، لا نسخ احتياطي، لا مزامنة | مقصود. يجب التراجع قبل أي استخدام حقيقي |
| **متوسطة** | C1 ليس حدًّا أمنيًا | `BUILTIN\Administrators` و`SYSTEM` يحتفظان بـ`FullControl`. أي عملية مرتفعة **بنفس SID المستخدم** ستُمنع (لأن المنع على SID)، لكن مديرًا يستطيع تعديل DACL وإزالته. C1 حاجز ضد الكتابة العَرَضية، لا ضد خصم متمرّس |
| **متوسطة** | C2 غير فعّال الآن | **لا يوجد أي ضابط شبكة على التطبيق الأصلي حتى اللحظة.** مسار `https://elos-system.com/version.json` ما زال مفتوحًا نظريًا |
| **منخفضة** | ملاحظة بنيوية | يوجد شجرة مكرّرة داخل `D:\ELOS_Data\data\` تحتوي `elos.db` آخر — ستُنسخ مع المجلد لاحقًا. تستحق فحصًا عند خطوة النسخ |
| **منخفضة** | `-wal`/`-shm` ما زالا موجودين | من فحص سابق. لم يُحذفا (ممنوع هذه الجولة) |

### 6.3 ما لم يُنفَّذ (كما هو مطلوب)

لم يُنشأ مجلد نسخة الاختبار · لم تُنسخ قاعدة أو ملفات · لم يُنشأ `.ELOS_DETACHED` · لم يُشغَّل ELOS · لم تُعدَّل متغيرات بيئة · لم تُحذف `-wal`/`-shm` · لم يبدأ فحص الواجهات · لم يُعدَّل ريجستري أو كود.

### 6.4 سلامة البيانات الأصلية

| القياس | القيمة |
|---|---|
| SHA-256 | `741bb3330c817d85c54e95a16c5cee4413306859952086e39eafb8716bf3cb7b` |
| الحجم | 2,527,232 بايت |
| آخر تعديل | 2026-12-13 00:57:03 |
| التغيّر هذه الجولة | **صفر** — مطابق تمامًا لما قبل التنفيذ |

**لم تُنشأ أي ملفات فحص** (`__C1_WRITE_PROBE*`: غير موجود في الشجرة كلها).

---

## 7. الحكم

> **C1: EXECUTED & VERIFIED** — المنع يعمل، والقراءة سليمة، والاستعادة مُثبتة عمليًا.
> **C2: BLOCKED — ELEVATION REQUIRED** — لم يُنفَّذ، ولا أثر جزئي.
> **الوضع العام: PARTIALLY EXECUTED.**

**لا يُنتقل إلى خطوة النسخ/التشغيل قبل:** تنفيذ C2 من جلسة مرتفعة، والتحقق منه، ثم إعادة تأكيد بوابة G1–G7.

---

*نهاية التقرير — ELOS-C1C2-EXEC-06. توقفت هنا في انتظار تنفيذ C2 ومراجعتك.*
