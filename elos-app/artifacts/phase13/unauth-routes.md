# كل مسار مسجَّل — بلا جلسة

مُولَّد بـ `node tmp/unauth-table.js`، بنفس الـfixture الذي يشغّله t137:
قاعدة فيها مستخدم واحد، والتنصيب مكتمل، والطلب بلا `x-session-id`.

**30 مسارًا: 28 رفضًا صريحًا (401)، و2 استثناءً معلنًا.**

| # | المسار | الطريقة | بلا جلسة | الحكم |
|---|---|---|---|---|
| 1 | `accessories` | GET | 401 | رفض |
| 2 | `accessory-movements` | GET | 401 | رفض |
| 3 | `accessory-sale` | POST | 401 | رفض |
| 4 | `auth/logout` | POST | 401 | رفض |
| 5 | `auth/verify` | POST | 401 | رفض |
| 6 | `branch-scopes` | GET | 401 | رفض |
| 7 | `branches` | GET | 401 | رفض |
| 8 | `clients` | GET | 401 | رفض |
| 9 | `clients-add` | POST | 401 | رفض |
| 10 | `current-user-role` | GET | 401 | رفض |
| 11 | `dashboard-kpis` | GET | 401 | رفض |
| 12 | `dashboard-timeseries` | GET | 401 | رفض |
| 13 | `device-brands` | GET | 401 | رفض |
| 14 | `devices` | GET | 401 | رفض |
| 15 | `health` | GET | 200 | استثناء معلن — `PUBLIC_ALWAYS` |
| 16 | `inventory` | GET | 401 | رفض |
| 17 | `inventory-stats` | GET | 401 | رفض |
| 18 | `login` | POST | 400 | استثناء معلن — `PUBLIC_ALWAYS` |
| 19 | `main-safe-balance` | GET | 401 | رفض |
| 20 | `payment-wallets` | GET | 401 | رفض |
| 21 | `repair-parts` | GET | 401 | رفض |
| 22 | `return-invoice` | POST | 401 | رفض |
| 23 | `return-sale` | POST | 401 | رفض |
| 24 | `safe-transactions` | GET | 401 | رفض |
| 25 | `sales` | GET | 401 | رفض |
| 26 | `sell` | POST | 401 | رفض |
| 27 | `session/keepalive` | POST | 401 | رفض |
| 28 | `settings` | GET | 401 | رفض |
| 29 | `users/setup-admin` | POST | 401 | رفض |
| 30 | `warehouses` | GET | 401 | رفض |

`login` بجسم فارغ يردّ 400 لا 401 — الباب مفتوح والبيانات ناقصة.
`health` يردّ 200 بالبناء: فاحص الحياة لا يطلب هوية.
`users/setup-admin` عامٌّ فقط ما دام `userCount() === 0`؛ هنا يوجد مستخدم، فردّه 401.
