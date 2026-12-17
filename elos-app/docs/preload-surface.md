# سطح الـpreload — ما يناديه ريندررهم فعلًا

هذا المستند هو **العقد** الذي يبنى عليه `src/preload/preload.js`. ليس وصفًا
مكتوبًا من الذاكرة: كل صفٍّ أدناه له `file:line` في الشجرة المُستضافة
(`src/renderer`)، وعدد النداءات محسوبٌ بأداة لا بالعين:

```
node tools/scan-surface.js
```

الأداة تُحلّ الأسماء المستعارة قبل أن تعدّ، لأن نصف نداءاتهم لا يمرّ بالاسم
الصريح: `_pb`, `_bPb`, `pb`, `printBridge` (بعد `printBridge = window.printBridge`).
بدون ذلك كان العدّ سيسقط 24 نداءً من 58.

## المحصلة

| البند | العدد |
|---|---|
| دوال مختلفة (global.method) | **36** |
| نداءات كلية | **75** |
| ملفات تنادي | **18** |
| أسطح كائنات مُعرَّضة | 5 من 8 (`authBridge`, `printBridge`, `elosHeld`, `storeBridge`, `resetBridge` — الأخيران لواجهتنا المملوكة (S5 واستعادة بريدية)) |

## الجدول

`args` و`returns` مأخوذان من `preload.js` مرجعهم (القناة والوسائط التي
يمرّرها) لا من التخمين؛ وعند اختلاف النداء عن الإعلان، الشكل المذكور هو ما
يصلح لكل مواقعه.

| global | method | args | returns | first call site | calls |
|---|---|---|---|---|---|
| authBridge | restartApp | — | void (`send('app:restart')`) | src/renderer/app.html:2360 | 7 |
| authBridge | closeWindow | — | void (`send('window-close')`) | src/renderer/app.html:2410 | 6 |
| authBridge | minimizeWindow | — | void (`send('window-minimize')`) | src/renderer/app.html:2394 | 6 |
| authBridge | maximizeToggleWindow | — | void (`send('window-maximize-toggle')`) | src/renderer/app.html:2401 | 1 |
| authBridge | quitApp | — | void (`send('app-quit')`) | src/renderer/js/license-screen.js:459 | 4 |
| authBridge | openExternal | `url: string` | void (`send('app:open-external', url)`) | src/renderer/employees.js:4952 | 4 |
| authBridge | navigateToLogin | — | void (`send('navigate:login')`) | src/renderer/js/license-screen.js:65 | 1 |
| authBridge | navigateToFirstSetup | — | void (`send('app:navigate-first-setup')`) | src/owned-ui/demo/demo-seed.js:459 | 1 |
| authBridge | sendLoginAttempt | `{ username, password }` | void (`send('auth:login-attempt', …)`) | src/renderer/js/login-screen.js:554 | 2 |
| authBridge | onLoginSuccess | `cb(data)` | void — اشتراك على `auth:login-success` | src/renderer/js/login-screen.js:827 | 1 |
| authBridge | onLoginError | `cb(data)` | void — اشتراك على `auth:login-error` | src/renderer/js/login-screen.js:828 | 1 |
| authBridge | getAppVersion | — | `Promise<string>` (`invoke('app:get-version')`) | src/renderer/app.html:2074 | 3 |
| authBridge | checkAppUpdate | — | `Promise<{current, latest, updateAvailable, forceUpdate, downloadUrl, notes, offline}>` | src/renderer/js/login-update-check.js:20 | 1 |
| authBridge | deviceCheckin | — | `Promise<object>` (fire-and-forget) | src/renderer/js/login-screen.js:800 | 1 |
| authBridge | saveClientConfig | `{ mode, serverIP, serverPort, serverName, connectedAt }` | `Promise<object>` | src/renderer/js/license-screen.js:1376 | 1 |
| authBridge | showBackupSaveDialog | — | `Promise<{canceled, filePath}>` | src/renderer/settings.js:1309 | 1 |
| authBridge | showRestoreBackupDialog | — | `Promise<{canceled, …}>` | src/renderer/settings.js:1365 | 1 |
| authBridge | getNetworkState | — | `Promise<{success, state:{mode,port,serverIP,serverPort}}>` | src/renderer/settings.js:2702 | 2 |
| authBridge | setNetworkRole | `role: string` | `Promise<{success, state}>` | src/renderer/network-setup.html:1140 | 1 |
| authBridge | clearClientConfig | — | `Promise<{success, state}>` | src/renderer/network-setup.html:1139 | 1 |
| authBridge | getClientConfig | — | `Promise<{success, config}>` | src/renderer/app.html:2370 | 1 |
| authBridge | getFirewallStatus | — | `Promise<{supported, exists, port}>` | src/renderer/settings.js:3000 | 1 |
| authBridge | openFirewallPort | — | `Promise<{success, error?}>` | src/renderer/settings.js:3021 | 1 |
| authBridge | clearAppCache | — | `Promise<{ok, freed}>` | src/renderer/settings.js:1706 | 1 |
| printBridge | printSilent | `{ htmlContent, deviceName?, pageSize?: {width,height}, autoCut?, paperWidth? }` | void (`send('print:silent', options)`) | src/renderer/barcode-service.js:1504 | 9 |
| printBridge | getPrinters | — | `Promise<Array<{name, …}>>` | src/renderer/pos.js:9877 | 4 |
| printBridge | openCashDrawer | `{ deviceName?, command?, custom? }` | `Promise<object>` | src/renderer/settings.js:495 | 1 |
| printBridge | exportPdf | `{ html: string, fileName: string }` | `Promise<{canceled?, success?, path?}>` | src/renderer/repairs.js:14094 | 1 |
| printBridge | onPrintError | `cb({error})` | void — اشتراك على `print:error` | src/renderer/pos.js:9887 | 1 |
| storeBridge | api | `(path, opts)` | `Promise<object>` (`invoke('store:api', …)`) | src/owned-ui/store/badge.js:25 | 2 |
| storeBridge | openWhatsApp | `(phone, text?)` | `Promise<object>` (`invoke('store:open-whatsapp', …)`) | src/owned-ui/pos-parity/pos-parity.js:378 | 2 |
| storeBridge | onRequestsChanged | `cb({reason,count,pending,id})` | void — اشتراك على `store-requests:changed` | src/owned-ui/store/badge.js:113 | 1 |
| resetBridge | request | `email: string` | `Promise<object>` (`invoke('password-reset:request', …)`) | src/owned-ui/reset/reset.js:46 | 1 |
| resetBridge | verify | `(email, code)` | `Promise<object>` (`invoke('password-reset:verify', …)`) | src/owned-ui/reset/reset.js:67 | 1 |
| resetBridge | apply | `(userId, newPassword)` | `Promise<object>` (`invoke('password-reset:apply', …)`) | src/owned-ui/reset/reset.js:95 | 1 |
| elosHeld | panelOpen | — | void (`send('held:changed', {panel:'open'})`) | src/renderer/pos-held.js:253 | 1 |

## قيم لا دوال

`preload.js` يُعرّض ثلاث قيم نصّية تُقرأ ولا تُنادى. الريندرر يقرأها في
`employees.js`, `app.html`, `js/platform-ui.js`.
تُعرَّض كما هي لأن غيابها يجعل `ELOS_APP_VERSION` نصًّا «undefined» في
شاشة الإعدادات.

| global | type | first read | reads |
|---|---|---|---|
| ELOS_LOCAL_TOKEN | string | src/renderer/employees.js:4777 | 8 |
| ELOS_APP_VERSION | string | src/renderer/app.html:2072 | 6 |
| ELOS_PLATFORM | string | src/renderer/js/platform-ui.js:19 | 2 |

## `api` — مُعرَّض في الـpreload ومطموس في الريندرر

`preload.js:101` يُعرّض `api` بخمس دوال (`list, add, update, remove, summary`)
تتكلّم قنوات `trx:*`/`stats:*`. ثم يكتب `renderer/api.js:285`:

```js
window.api = { … }   // عميل HTTP خاص بهم: get/post/put/delete/fetch عبر elos-db://
```

أي أن `window.api` في الشجرة **ليس** جسر الـpreload. 69 نداءً على
`api.get/post/put/…` كلها تذهب إلى كائنهم. وعليه:

- `api` **لا يُعرَّض** من جسرنا. لو عُرِّض لصار الكائن مجمَّدًا (contextBridge
  يجمّد ما يُعرّضه) فتفشل `window.api = {…}` في `api.js:285` صامتةً في
  الوضع الصارم، وتنكسر كل قراءة في `api.js`.

## `elosWA` و`walletSmsBridge` — مُعرَّضان، صفر نداء

`elosWA` (10 دوال، قنوات `wa:*`) و`walletSmsBridge` (`onNew`) لا يناديهما
الريندرر المُستضاف ولا مرة. ليسا في السطح، فلا يُعرَّضان.

## مداخل وُجدت ولم يُعرّضها الـpreload

| file:line | ما يناديه | الحالة |
|---|---|---|
| src/renderer/js/license-screen.js:463 | `window.electron.ipcRenderer.send('app:restart')` | محروس بـ`if (window.electron && …)` — لا يقع أبدًا لأن الـpreload لا يُعرّض `window.electron` |
| src/renderer/js/license-screen.js:795 | `window.electron.ipcRenderer.send('app:restart')` | نفس الحالة |
| src/renderer/settings.js:908 | `window.electron?.ipcRenderer.send('app:restart')` | نفس الحالة |
| src/renderer/pos-held.js:141 | `window.ipcRenderer.on('held:changed', cb)` | محروس بـ`if (window.ipcRenderer && …)` — البديل الحقيقي `elosHeld.onChanged` |
| src/renderer/js/login-enhancements.js:40 | `window.electronAPI.closeWindow()` (و`:50` لـ`.minimizeWindow()`) | محروس بفحص وجود — `window.electronAPI` غير مُعرَّض |

هذه الخمسة لا تدخل السطح: كودهم يفحص وجود الكائن قبل النداء، فغيابه يعني
تخطّي الفرع لا خطأً. إبقاؤها خارج الجسر هو السلوك المطابق لبيئتهم الأصلية
حيث `nodeIntegration` مُطفأ و`contextIsolation` مُشعَل.
