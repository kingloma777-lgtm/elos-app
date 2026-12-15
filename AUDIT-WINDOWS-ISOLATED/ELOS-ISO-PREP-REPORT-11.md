# ELOS — Backup Protection & Persistent Launcher Preparation

**Reference:** ELOS-ISO-BOUNDARY-10 · **Round:** ELOS-ISO-PREP-11
**Date:** 2026-12-13 02:22–02:32 (GMT+2)
**Mode:** Controlled Execution — A1 + A2 Only

---

## 0. الحالة النهائية

> # `PREPARATION COMPLETE`

| البند | النتيجة |
|---|---|
| **A1** — Deny على `D:\ELOS_Backups` | ✅ **نُفِّذ ومُتحقَّق منه** (6 اختبارات) |
| **A2** — `launch-audit.cmd` | ✅ **أُنشئ ومُتحقَّق منه** (214 بايت · بلا BOM · ASCII خالص) |
| **A4** — أوامر المراقبة | ✅ **جاهزة، 0 أخطاء نحوية، لم تُشغَّل** |
| ELOS | **لم يُشغَّل** |
| النسخ الاحتياطية | **لم يُحذف أي ملف** — 32 ملفًا كما هي |
| قاعدة الإنتاج | `741BB333…CB7B` — **لم تتغيّر** |

---

## 1. نتائج ما قبل التنفيذ

| # | الفحص | النتيجة |
|---|---|---|
| 1 | عمليات `ELOS Accounting.exe` | **لا شيء** |
| 2 | C1 على `D:\ELOS_Data` | سليم — قناع `65878` |
| 3 | C2 `ELOS-AUDIT-BLOCK` | موجودة · `Outbound` · `Block` · `enabled=True` |
| 4 | بصمة قاعدة الإنتاج | `741BB3330C817D85C54E95A16C5CEE4413306859952086E39EAFB8716BF3CB7B` ✅ مطابقة |
| 5 | الملف الدخيل | موجود · `583DA9C0…` ✅ لم يتغيّر |
| 6 | Deny ACE سابق على `D:\ELOS_Backups` | **0** — ساحة نظيفة |

---

## 2. A1 — ACL قبل وبعد

### قبل

| القياس | القيمة |
|---|---|
| المالك | `LOMAUX\eslam` |
| `AreAccessRulesProtected` | `False` |
| عدد ACE | **8** |
| Deny ACE | **0** |
| SDDL | `O:S-1-5-21-…-1001G:S-1-5-21-…-1001D:(A;ID;FA;;;BA)(A;OICIIOID;GA;;;BA)(A;ID;FA;;;SY)(A;OICIIOID;GA;;;SY)(A;ID;0x1301bf;;;AU)(A;OICIIOID;SDGXGWGR;;;AU)(A;ID;0x1200a9;;;BU)(A;OICIIOID;GXGR;;;BU)` — 254 حرفًا |

**نسخة احتياطية محفوظة في:**
```
D:\temo\AUDIT-WINDOWS-ISOLATED\acl\acl-ELOS_Backups-BEFORE-sddl.txt
D:\temo\AUDIT-WINDOWS-ISOLATED\acl\acl-ELOS_Backups-BEFORE.xml
```

### الأمر المُنفَّذ

```powershell
icacls "D:\ELOS_Backups" /deny "*S-1-5-21-3310928818-2796671014-2011822716-1001:(OI)(CI)(WD,AD,WEA,WA,DE,DC)"
```
النتيجة: `Successfully processed 1 files; Failed processing 0 files` · exit `0`

### بعد

| القياس | القيمة |
|---|---|
| عدد ACE | **9** (8 أصلية + 1 منع) |
| Deny — الهوية | `lomaux\eslam` = SID `S-1-5-21-3310928818-2796671014-2011822716-1001` ✅ |
| Deny — القناع | **`65878`** = `0x10156` |
| Deny — الحقوق | `WD` كتابة بيانات · `AD` إلحاق/إنشاء مجلد · `WEA` سمات موسّعة · `WA` سمات · `DE` حذف · `DC` حذف فرعي |
| Deny — `IsInherited` | **`False`** (صريح على الجذر) ✅ |
| Deny — الوراثة | `ContainerInherit, ObjectInherit` ✅ |
| `AreAccessRulesProtected` | **`False`** — الوراثة لم تُقطع ✅ |
| المالك | `LOMAUX\eslam` — لم يتغيّر ✅ |
| SDDL بعد | `…D:AI(D;OICI;DCLCRPDTCRSD;;;S-1-5-21-…-1001)(A;ID;FA;;;BA)…` — لاحظ **`D:AI`**: علم الوراثة التلقائية محفوظ |

---

## 3. سلامة ACL الأصلية

| الفحص | النتيجة |
|---|---|
| صفائح Allow الأصلية | **8 من 8** موجودة |
| كلها ما زالت موروثة (`IsInherited=True`) | ✅ **8 من 8** |
| حُذفت أو استُبدلت أي صفيحة | ❌ **لا** |
| تغيّرت ملكية الملفات | ❌ لا |
| مُسّت صلاحيات حساب آخر | ❌ لا |

الفرق الوحيد في SDDL هو **إضافة** مقطع `(D;OICI;…)` واحد. لا شيء آخر تغيّر.

---

## 4. الاختبارات الوظيفية — 6/6 نجحت

| # | الاختبار | المتوقع | النتيجة |
|---|---|---|---|
| 1 | إنشاء ملف في `D:\ELOS_Backups\daily` | يفشل | ✅ **رُفض** — `MethodInvocationException` |
| 2 | الملف لم يُنشأ | غير موجود | ✅ `False` |
| 3 | إنشاء ملف في جذر `D:\ELOS_Backups` | يفشل | ✅ **رُفض** |
| 4 | إنشاء ملف في `pre-join` | يفشل | ✅ **رُفض** — الوراثة تعمل في العمق |
| 5 | **القراءة** من `daily` | تنجح | ✅ **نجحت** — 30 ملفًا · وفُتح ملف للقراءة بنجاح |
| 6 | حذف نسخة موجودة `elos_daily_2026-12-08T19-55-16.db` | يفشل | ✅ **رُفض** — والملف ما زال موجودًا |
| 7 | `D:\ELOS_AUDIT_DATA` قابل للكتابة | نعم | ✅ **نجح** — ثم حُذف ملف الاختبار |
| 8 | بقايا ملفات اختبار | لا شيء | ✅ `__A1_*` غير موجود في الشجرة |

**لم يُحذف أي ملف اختبار — لأنها لم تُنشأ أصلًا.**

---

## 5. A2 — ملف التشغيل

| البند | القيمة |
|---|---|
| المسار | `D:\ELOS_AUDIT_DATA\launch-audit.cmd` |
| الحجم | **214 بايت** |
| SHA-256 | `CA963E2ABC488C23264D445C3B8F783722D354FE273B5EC352CB0C757B63E299` |
| أول 3 بايتات | `64,101,99` = `@ec` — **لا BOM** |
| بايتات غير ASCII | **0** |
| نهايات الأسطر | **5 CRLF** (صحيحة لـcmd) |
| الملف التنفيذي المشار إليه | موجود ✅ |
| مجلد العمل المشار إليه | موجود ✅ |

### المحتوى الفعلي (حرفيًا)

```bat
@echo off
set "ELOS_DATA_PATH=D:\ELOS_AUDIT_DATA"
set "ELOS_UPDATE_MANIFEST_URL=http://127.0.0.1:1/version.json"
cd /d "D:\ELOS_AUDIT_DATA"
start "" "C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe"
```

**لم يُشغَّل الملف. لم تُعدَّل متغيرات بيئة دائمة. لم يُعدَّل Registry. لم يُعدَّل `data-path.json`. لم تُعدَّل ملفات التطبيق.**

---

## 6. A4 — جاهزية المراقبة

**الحالة: جاهزة · 0 أخطاء نحوية (تحقق عبر `Parser::ParseInput`) · لم تُنفَّذ.**

### م١ — العمليات والـPID
```powershell
$pids = (Get-Process -Name "ELOS Accounting" -ErrorAction SilentlyContinue).Id
Get-CimInstance Win32_Process -Filter "Name='ELOS Accounting.exe'" |
  Select-Object ProcessId,ParentProcessId,CreationDate
```

### م٢ — الاتصالات TCP (IPv4 + IPv6)
```powershell
Get-NetTCPConnection -ErrorAction SilentlyContinue |
  Where-Object { $pids -contains $_.OwningProcess } |
  Select-Object LocalAddress,LocalPort,RemoteAddress,RemotePort,State,OwningProcess
```
> `Get-NetTCPConnection` يُعيد IPv4 وIPv6 معًا. للإلزام: أضف `-AddressFamily IPv6` ثم `-AddressFamily IPv4` كفحصين منفصلين.

### م٣ — قاعدة الإنتاج
```powershell
(Get-FileHash "D:\ELOS_Data\elos.db" -Algorithm SHA256).Hash
Get-Item "D:\ELOS_Data\elos.db" | Select-Object Length,LastWriteTime
```
المرجع: `741BB333…CB7B` · 2,527,232 · 2026-12-13 00:57:03

### م٤ — الكتابة خارج مجلد التدقيق
```powershell
foreach ($r in @("D:\ELOS_Backups","$env:APPDATA\ELOS","$env:APPDATA\elos-accounting","$env:TEMP")) {
  Get-ChildItem $r -Recurse -File -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -gt (Get-Date).AddMinutes(-2) } |
    Select-Object FullName,Length,LastWriteTime
}
```

### م٥ — WAL/SHM بعد الإغلاق
```powershell
foreach ($f in @("elos.db-wal","elos.db-shm")) {
  $p = "D:\ELOS_AUDIT_DATA\$f"
  if (Test-Path $p) { "$f = " + (Get-Item $p -Force).Length } else { "$f ABSENT" }
}
```
**شرط الإغلاق النظيف: `elos.db-wal` = 0 بايت.**

### م٦ — التكرار
دورة كل **15 ثانية**، مع **تجميع اتحاد اللقطات**. **لقطة واحدة لا تُثبت غياب اتصال** — تُثبت فقط أنه لم يكن قائمًا في تلك اللحظة.

---

## 7. الحالة بعد الجولة

| القياس | القيمة |
|---|---|
| بصمة قاعدة الإنتاج | `741BB3330C817D85C54E95A16C5CEE4413306859952086E39EAFB8716BF3CB7B` ✅ |
| الحجم / التوقيت | 2,527,232 / 2026-12-13 00:57:03 ✅ |
| ملفات `D:\ELOS_Backups` | **32** (31 سابقًا + 1 دخيل) — لم يُحذف شيء |
| الملف الدخيل | موجود · `583DA9C0…` ✅ |
| A1 Deny ACEs | **1** |
| C1 قناع | `65878` |
| C2 | موجودة |
| عمليات ELOS | **لا شيء** |

---

## 8. التراجع (عند الحاجة — ليس الآن)

| التغيير | الأمر |
|---|---|
| **A1** | `icacls "D:\ELOS_Backups" /remove:d "*S-1-5-21-3310928818-2796671014-2011822716-1001"` |
| **A1** استعادة كاملة | استخدم `acl-ELOS_Backups-BEFORE-sddl.txt` |
| **A2** | حذف `D:\ELOS_AUDIT_DATA\launch-audit.cmd` |

> **تحذير ترتيبي:** يجب إزالة A1 **قبل** أي تشغيل إنتاجي لـELOS، وإلا فشلت نسخه الاحتياطية بصمت.

---

## 9. ما تحتاجه الآن — خطوة A3

1. افتح **مستكشف الملفات** (Explorer).
2. انتقل إلى `D:\ELOS_AUDIT_DATA`.
3. **نقر مزدوج** على `launch-audit.cmd`.
4. انتظر ظهور نافذة **`تسجيل الدخول • ELOS Accounting`**.

⚠️ **لا تُغلقه.** بعد ظهور النافذة، أبلغني — فأبدأ المراقبة الحية (A4) فورًا.

> إن ظهرت نافذة سوداء (cmd) واختفت: هذا طبيعي — `start ""` يفصل التطبيق ثم يُغلق الكونسول.
> إن لم تظهر نافذة ELOS إطلاقًا، أبلغني ولا تُكرّر المحاولة.

---

## 10. القيود الملتزم بها

لم يُشغَّل ELOS · لم يُحذف الملف الدخيل · لم يُزل Deny بعد إضافته · لم يُزل C1 أو C2 · لا عملية تجارية · لم تُفتح قاعدة الإنتاج ولم تُعدَّل · لم تُنفَّذ A3 أو A4 · لا تعديل Registry أو متغيرات دائمة أو `data-path.json` أو ملفات التطبيق.

---

*نهاية التقرير — ELOS-ISO-PREP-11. توقفت هنا بانتظار تأكيدك ظهور نافذة تسجيل الدخول.*
