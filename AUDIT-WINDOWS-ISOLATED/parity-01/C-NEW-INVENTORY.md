# C — جرد النظام الجديد

**المصدر:** `D:/temo/elos-app` · Electron 45 · `node:sqlite` · ٢٧١ اختبارًا.

---

## ١. المعمارية

| الطبقة | الملفات | الحالة |
|---|---|---|
| نقطة التشغيل | `src/main/main.js` (١٬٢٦١ سطرًا) | نافذة واحدة، `contextIsolation` + `sandbox: true`، لا شبكة |
| بروتوكول البيانات | `src/main/elos-db.js` (١٬٥٦٩) | جدول ١٠٥ مسارًا — **لا خادم HTTP** |
| العروض | `src/main/db-views.js` (٤٬٦٧٢) | استعلامات القراءة |
| المصادقة | `src/main/auth.js` (٧٣٢) | scrypt · جلسات · أدوار · سجل تدقيق |
| الصلاحيات | `src/main/authz.js` + `authz.gen.json` | **مُولَّد من كودهم** |
| الشرائح التجارية | `src/backend/` (١٧ ملفًا) | clients · devices · inventory · ledger · returns · slice · wallets · money · tx |
| القاعدة | `src/db/` + `schema/elos-schema.sql` | **بصمة مطابقة للأصل** — ١١٣ جدولًا |
| الريندرر | `src/renderer/` | **٢٠٧ ملفًا منسوخة بايتًا ببايت** |
| الجسر | `src/preload/preload.js` | ٢٢ دالة + ٣ قيم عبر `contextBridge` |

**المنطق:** `src/main` + `src/backend` = **١٤٬٦٧٩ سطرًا** مقابل ٦٥٬٧٦٦ عندهم.
**الاختبارات:** ١٢٬١٤٤ سطرًا · ٢٧١ اختبارًا · كلها خضراء.

---

## ٢. المسارات المسجَّلة — ١٠٥

**GET (٨١):** `health` · `current-user-role` · `clients` · `inventory` · `devices` · `settings` · `branches` · `branch-scopes` · `payment-wallets` · `accessories` · `repair-parts` · `sales` · `accessory-movements` · `warehouses` · `device-brands` · `inventory-stats` · `main-safe-balance` · `safe-transactions` · `dashboard-timeseries` · `dashboard-kpis` · `repair-parts-pos-sales` · `repairs` · `purchases` · `shift-closings` · `dashboard-alerts` · `drawer-wallets-balance` · `loyalty-summary` · `money-transfers` · `my-sales-target` · `reminders` · `repair-parts-purchases` · `held-invoices` · `held-invoices/detail` · `held-settings` · `shortages` · `shortages/summary` · `branches/current` · `clients/top` · `repairs/kpis` · `users` · `sessions` · `audit-log` · `safe-balance` · `cash-balance` · `sales-return-fees` · `money-transfers-summary` · `dashboard-extra-profits` · `suppliers` · `supplier-transactions` · `product-search` · `damaged-items` · `warehouse-items` · `accessory-purchases` · `purchase-returns` · `repair-parts-purchase-returns` · `purchase-invoices` · `partners` · `partner-distributions` · `sales-general-stats` · `profit-statement` · `repair-parts-sales` · `repairs/damaged-parts` · `general-accounts-summary` · `export-csv` · `vat-report` · `zakat-business-snapshot` · `license/*` (٤) · `wa-status` · `update-status` · `branch-requests/incoming-count` · `api/network/current-config` · `backup-history` · `users-permissions` · `purchase-invoices/detail` · `accessory-history` · `device-history` · `repair-part-history` · `invoice`

**POST (١٧):** `login` · `auth/logout` · `session/keepalive` · `auth/verify` · `users/setup-admin` · `sell` · `accessory-sale` · `return-sale` · `return-invoice` · `clients-add` · `session-terminate` · `partner-calculate-profits` · `license/activate` · `license/start-trial` · `api/sync/check` · `create-backup`

**PUT (٥):** `users/update-login` · `edit-invoice-item` · `users-update` · `users-permissions-write`

**DELETE (٢):** `users-permissions-reset` · `users-delete`

---

## ٣. ما هو منفَّذ فعلًا — بتصنيف صريح

| الحالة | المعنى | أمثلة |
|---|---|---|
| **VERIFIED** | جُرِّب حيًّا ونجح | `login` · `sell` · `dashboard-kpis` · `reports` (٤٧/٥٢) · الشِل · الصلاحيات |
| **CODE_CONFIRMED** | مسجَّل ويقرأ/يكتب جدولًا نملكه | ٧٣ مسارًا مطابقًا كاملًا |
| **READ_ONLY** | مسجَّل للقراءة فقط بينما الأصل يكتب | ١٨ مسارًا — أخطر فئة |
| **MISSING** | غير مسجَّل → ٥٠١ | ٢٩٨ مسارًا |
| **BLOCKED** | يعتمد خدمة خارجية | ٢٧ (شبكة · سحابة · واتساب · تحديث · ترخيص) |

**الفئة الثالثة هي الخطر الحقيقي.** مثال: `warehouses` مسجَّل GET، والأصل يدعم GET/POST/PUT/DELETE. الشاشة تُعرض، والزر يفشل.

---

## ٤. الشاشات — التوصيل

**٤١ شاشة** تنادي مسارات. **واحدة** مكتملة (١٠٠٪: `scanner-settings`)، **٢٦** نصفها فأكثر، **١٤** أقل من النصف.

| الأقوى | | الأضعف | |
|---|---|---|---|
| `scanner-settings` | 100% | `pages/debts` | 0% |
| `pages/home` | 95% | `pages/blacklist` | 0% |
| `reports` | 90% | `pages/partners` | 20% |
| `app` (الشِل) | 78% | `pages/reminders` | 20% |
| `users` | 78% | `pages/shortages` | 20% |
| `repair-parts-sales` | 73% | `employees` | 24% |
| `sales` | 69% | `transfers` | 33% |

الجدول الكامل: `D-MATRIX-SCREENS.md`.

---

## ٥. البنية الأمنية — ما هو قائم

| الحماية | التنفيذ |
|---|---|
| عزل السياق | `contextIsolation: true` · `nodeIntegration: false` · `sandbox: true` |
| الشبكة | `blockNetwork()` يلغي كل http/https/ws، ويستثني خطوط Google فقط (تُخدَم من القرص) |
| لا خادم | `127.0.0.1:48572` يُعاد توجيهه إلى `elos-db://` قبل فتح أي مقبس |
| الجلسة | رأس `x-session-id`، وكل مسار غير عام يرفض 401 |
| الصلاحيات | `authz.check()` من جدولهم المولَّد |
| كلمات المرور | scrypt `N=16384, r=8, p=1`، ملح ١٦ بايت، `timingSafeEqual` |
| سجل التدقيق | `audit_log` |
| منع إعادة التنصيب | `createFirstOwner` → ٤٠٩ متى `userCount() > 0` |

---

## ٦. ما لا يفعله النظام الجديد

- **لا مزامنة ولا LAN ولا سحابة** — مقصود، و`27` مسارًا محجوبًا بسببه.
- **لا مصادقة حقيقية في الشِل** قبل المرحلة ١٣ — الآن موجودة.
- **لا تعدد فروع فعلي** — `branch_id` ثابت ١.
- **لا بيع آجل** — `E_DEVICE_CREDIT_NOT_SUPPORTED`.
- **لا ورديات مرتبطة بالحركة** — `cash_ledger.shift_id` فارغ.
