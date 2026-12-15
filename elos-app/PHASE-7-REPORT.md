# PHASE 7 — the app shell, built from their interface files

One real shell, two real pages inside it: **البيع** and **المرتجع**. Nothing else was built.

| | |
|---|---|
| full suite | **99 / 99** (was 88 before this phase · +11) |
| `tests/shell.test.js` | 11 / 11 — **t49 … t59** |
| `npm run check:network` | clean — 39 files under `src/`, no network outside `net/` |
| `npm run shots` | 20 / 20 checks · window exactly 1440×900 |
| mutations | 9 applied · **9 killed · 0 survived** |
| `config/baseline.ref.json` | sha256 `3ad9a2f9…3f769c` — **unchanged** |
| dock | 43 items: 2 built + **41 «قيد التنفيذ»** |
| hex outside `tokens.css` | none (t52) |
| `http://` / `https://` in renderer | none (t53) |
| money arithmetic in renderer | none (t54) |
| routes | 41 from their table verbatim + 2 added at the head |
| new backend surface | one read-only channel, `device:list` |

---

## 1. GATE — pasted output

`npm test` (tail)

```
# tests 99
# suites 0
# pass 99
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 73423.786

── المحصلة: 99 اختبار · نجح 99 · فشل 0 ──
```

`npm run check:network`

```
── بوابة الشبكة ──
  المجلد : src
  الملفات: 39
  المستثنى: net/
  ✔ لا يوجد أي وصول للشبكة خارج net/
```

`npm run shots`

```
── لقطات الشِل ──
  إلى: …\elos-shots7-7qKi4j\shots (1440×900)

✓ electron خرج بالرمز 0
✓ capture.json موجود
✓ نافذة 1440×900 بالضبط
✓ الشريط: 43 مسارًا، منها البيع والمرتجع
✓ التبويبان مفتوحان والمرتجع نشط
✓ رقم فاتورة البيع من الشاشة
✓ اسم الصنف وصل من الـbackend
✓ البيع: الإجمالي 120.00
✓ البيع: الدرج 0.00 ← 120.00
✓ البيع: الرف 15 ← 12
✓ المرتجع: سقف الوحدة 40.00 وسقف الفاتورة 120.00
✓ المرتجع: سبب السقف مخفي حين لا سبب
✓ رقم المرتجع من الشاشة
✓ المرتجع: الاسترداد 40.00 والرسوم 0.00
✓ المرتجع: الدرج ينتهي 80.00
✓ المرتجع: الرف 12 ← 13
✓ الصورتان
✓ return-after.png ليست فارغة
✓ return.png ليست فارغة
✓ sale.png ليست فارغة

── المحصلة: 20 فحص · نجح 20 · فشل 0 ──
   النسخة الدائمة: D:\elos-app\artifacts\phase7
```

**Highest test number: t59.** New tests continue from t60.

---

## 2. THE SPEC IS THEIR FILES — each fact, with its line

Paths are relative to the read-only reference at `/d/elos-full/renderer`. Their `styles/tokens.css` is called **ref-tokens** below to distinguish it from ours.

| the fact | their line | what we did |
|---|---|---|
| `<main class="main-content">` | `app.html:1547` | same element, same class, in `index.html` |
| `<header class="top-header">` inside it | `app.html:1549` | same, first child of `main` |
| brand group: logo, name `ELOS`, subtitle | `app.html:1550-1559` (`#companyLogoFallback`, `#companyNameDisplay`, `#greetingMessage`) | logo tile + «ELOS» + «نظام المحاسبة المتكامل» |
| separator `.header-brand-sep` | `app.html:1561` | `--ds-border` 1px, 20px tall |
| page title `.page-title` (`#pageIcon` + `#pageTitle`) | `app.html:1562-1565` | `#pageIcon` + `#pageTitle`, repainted by the router on every route change |
| then search / actions / user | `app.html:1566-1640` (branch scope, search box, actions, avatar, clock) | search box, «رجوع», user chip, clock — **no branch scope** (see delta 2) |
| `<div id="page-container">` | `app.html:1643` | same id, empty in HTML, filled by the loader |
| `<nav class="bottom-dock" id="app-dock">` | `app.html:1649` | same id and classes, `<div class="dock-nav" id="dock-nav">` inside |
| each item `<a class="nav-item" data-route="…">` + `<i data-lucide>` + `<span class="nav-text">` | `app.html:1650-1652` | same markup, icon as `<svg><use href="#i-…">` from the local sprite |
| `<footer class="app-footer">` | `app.html:1773` | same, last child of `main` |
| `--sidebar-width: 260px` | `app.html:56` | token kept verbatim in `tokens.css:81` |
| `--header-height: 60px` | `app.html:57` | token kept (`tokens.css:82`), used by `.top-header` |
| what actually uses `--sidebar-width` | `app.html:134` — `width: var(--sidebar-width)` on the **legacy `.sidebar`**; nothing else | **nothing in our shell reads it.** The dock is a flex row, exactly like theirs; the token survives for parity, the sidebar is not rendered |
| 220px at the narrow breakpoint | `app.html:1231-1234` (`@media (max-width:1024px)`) | same media query, same value (`tokens.css:156-159`) |
| font: Tajawal first, Cairo second | `app.html:101`; loaded from `https://fonts.googleapis.com` at `app.html:24,26` (weights 400;500;700;800;900) | **link removed.** 8 `woff2` vendored under `src/renderer/fonts/` + `OFL.txt` (SIL OFL). `--font-ui: 'Tajawal', 'Cairo', …` keeps their order |
| route table = single source of truth | `spa/app.js` `router.registerAll({…})` | extracted by `tools/extract-routes.js` into `tests/fixtures/reference-routes.json`; t58 compares ours to it verbatim |
| tabs bar lives right after `.top-header` | `spa/tabs-manager.js:210-218` — creates `#tabsBar` and inserts it as `header.nextSibling` | `#tabs-bar` is static in `index.html`, in that exact position |

### Their six shell modules, one line each

| file | lines | one line |
|---|---|---|
| `spa/router.js` | 628 | `SpaRouter` — `register`/`registerAll`, hash navigation, permission + `NotSupported` guards, `updatePageTitle`/`updateSidebar`, `back`/`go`. |
| `spa/tabs-manager.js` | 537 | `TabsManager` — builds `#tabsBar` at runtime with inline CSS, one tab per open page, `switchToTab`/`closeTab`/`nextTab`, quick navigator on Ctrl+Shift+N. |
| `spa/page-loader.js` | 942 | `PageLoader` — mounts a route into `#page-container` (iframe or `pageFile`), skeleton while loading, `isTabKept`, `_evictTabPages`/`evictExcessIframes` to bound live iframes. |
| `spa/skeleton.js` | 612 | `SkeletonLoader` — per-page-type placeholder templates injected as a `<style>` + markup, `show(container, pagePath)` returns the hide function. |
| `spa/toast.js` | 361 | `ToastManager` — one stack, `show(options)` plus `success`/`error`/`warning`/`info`/`confirm`/`loading`, auto-dismiss and `dismissAll`. |
| `spa/global-search.js` | 700 | `GlobalSearch` — modal over `#page-container`, debounced backend query, quick links when empty, keyboard open/close. |

---

## 3. One line per file we added

| file | lines | one line |
|---|---|---|
| `src/renderer/js/spa/routes.js` | 495 | `ELOS.ROUTES` (2 built at the head + 41 verbatim), `ELOS.PERMISSIONS` (16 keys), `ELOS.ORDER`, `ELOS.routeByKey`. Generated once from the fixture; hand-edits are caught by t58. |
| `src/renderer/js/spa/session.js` | 26 | The user object, same shape as `spa/app.js:349-370`: `{name, role, resources}`. No login, no shift — out of scope. |
| `src/renderer/js/spa/dock.js` | 118 | `buildDockModel(routes, order, user)` is pure (permission filter → `built`/`disabled`/`soon`), `renderDock` clears then draws one `<a>` per model row, `markActive` moves the highlight. Knows no route names. |
| `src/renderer/js/spa/skeleton.js` | 41 | The placeholder markup and `show(container)` → returns `hide`. |
| `src/renderer/js/spa/toast.js` | 47 | The only toast API: `ELOS.toast.show/success/error`, one `#toast-stack`, auto-dismiss. |
| `src/renderer/js/spa/loader.js` | 105 | Mounts one iframe per route into `#page-container`, hides the rest, reuses the frame when `keepAlive`, destroys it otherwise, and on `load` verifies `dir="rtl"` + `lang="ar"` on the page document. |
| `src/renderer/js/spa/tabs.js` | 108 | The tab list: `add`/`setActive`/`remove`/`list`/`current`, one tab per mounted route, close falls back to a neighbour. |
| `src/renderer/js/spa/router.js` | 135 | Hash router (`#sale`, `#returns`): resolves the key, refuses unbuilt routes with a toast, repaints `#pageTitle`/`#pageIcon`, asks the loader to mount and the tabs to add. |
| `src/renderer/js/spa/search.js` | 157 | Search over the **route table** only, arrow keys + Enter, picking a row navigates. No record search. |
| `src/renderer/js/spa/shell.js` | 90 | Boot: read the session, build the dock, wire router/tabs/search, run the clock, write the footer. |
| `src/renderer/styles/tokens.css` | 160 | The only file in the renderer allowed to carry a colour. 8 `@font-face` + 57 custom properties, each with its source line in a comment. |
| `src/renderer/styles/shell.css` | 560 | Layout only — header, tabs, container, frame, dock, footer, skeleton, search. Every colour is `var(--…)`. |
| `src/renderer/styles/pages.css` | 416 | Components shared by the two pages: card, form, segmented, meta grid, result grid, alert, KPI strip. |
| `src/renderer/styles/toast.css` | 51 | One toast definition for shell and pages; positioned by `--toast-top`/`--toast-bottom` (shell top, pages bottom). |
| `src/renderer/index.html` | 286 | `dir="rtl"` `lang="ar"`, CSP `default-src 'none'` + `frame-src 'self'`, the icon sprite, the four shell regions, 10 script tags. |
| `src/renderer/pages/sale.html` + `sale.js` | 136 + 196 | Accessory or device, quantity, discount, payment method, drawer/invoice numbers. Same IPC as phase 5. |
| `src/renderer/pages/return.html` + `return.js` | 97 + 130 | Lookup, both caps, `capNote`, the t17 `pickRefund` rejection, the return form echoing `openQtySeen`. |
| `tools/extract-routes.js` | 70 | Reads their `registerAll({…})` by brace matching, evaluates the literal, writes the fixture. Run once; not part of the build. |
| `tools/build-icons.js` | 53 | Regenerates the `<symbol>` block in `index.html` from `tmp/icons/*.svg` (lucide-static v1.89.0). |
| `tools/shots.js` | 173 | Drives the real app with `--capture-steps`, then asserts 20 things about the log and the PNGs. |
| `tests/shell.test.js` | 518 | t49–t59. |
| `tests/renderer-scan.js` | 157 | The shared static scan: `codeOnly()` blanks comments and strings (keeping `${…}` code), then `violations()` and `moneyViolations()`. |

---

## 4. The token table

Every row below is a line in `src/renderer/styles/tokens.css`. «لنا» means we added it and the comment says why; everything else is a value copied from their files, with the line it came from.

**Source legend:** `app.html` = their `renderer/app.html`; `ref-tokens` = their `renderer/styles/tokens.css`.

| token | value | source |
|---|---|---|
| `--sidebar-width` | `260px` | `app.html:56` |
| `--header-height` | `60px` | `app.html:57` |
| `--dock-height` | `72px` | لنا — measured from their dock |
| `--footer-height` | `28px` | لنا |
| `--ds-bg` | `#0a0e14` | ref-tokens:13 |
| `--ds-bg-secondary` | `#151921` | ref-tokens:14 |
| `--ds-bg-tertiary` | `#1a1f29` | ref-tokens:15 |
| `--ds-bg-card` | `#1e2530` | ref-tokens:16 |
| `--ds-bg-hover` | `#252b38` | ref-tokens:17 |
| `--ds-bg-elevated` | `#1f2533` | ref-tokens:18 |
| `--ds-text` | `#f1f5f9` | ref-tokens:21 |
| `--ds-text-secondary` | `#94a3b8` | ref-tokens:22 |
| `--ds-text-muted` | `#64748b` | ref-tokens:23 |
| `--ds-text-disabled` | `#5c6577` | ref-tokens:25 |
| `--ds-border` | `#1e2530` | ref-tokens:28 |
| `--ds-border-light` | `#2a3441` | ref-tokens:29 |
| `--ds-border-focus` | `#00BCD4` | ref-tokens:30 |
| `--ds-border-hover` | `#3a4556` | ref-tokens:31 |
| `--ds-brand` | `#00BCD4` | ref-tokens:34 |
| `--ds-brand-hover` | `#0097A7` | ref-tokens:35 |
| `--ds-brand-active` | `#00838F` | ref-tokens:36 |
| `--ds-brand-contrast` | `#ffffff` | ref-tokens:37 |
| `--ds-brand-light` | `rgba(0,188,212,.15)` | ref-tokens:38 |
| `--ds-brand-lighter` | `rgba(0,188,212,.08)` | ref-tokens:39 |
| `--ds-success` / `-bg` | `#10b981` / `rgba(16,185,129,.15)` | ref-tokens:49,51 |
| `--ds-warning` / `-bg` | `#f59e0b` / `rgba(245,158,11,.15)` | ref-tokens:56,58 |
| `--ds-danger` / `-bg` | `#ef4444` / `rgba(239,68,68,.15)` | ref-tokens:63,65 |
| `--ds-info` / `-bg` | `#06b6d4` / `rgba(6,182,212,.15)` | ref-tokens:70,72 |
| `--ds-purple` | `#a855f7` | ref-tokens:77 |
| `--ds-shadow-sm/md/lg` | `0 2px 4px /.3`, `0 4px 12px /.4`, `0 8px 24px /.5` | ref-tokens:85-87 |
| `--ds-radius-sm` | `8px` | ref-tokens:92 |
| `--ds-radius-md` | `12px` | لنا — between sm and lg |
| `--ds-radius-lg` | `16px` | لنا — cards |
| `--shell-bg` / `--shell-surface` / `--shell-border` | `var(--ds-bg)` / `var(--ds-bg-secondary)` / `var(--ds-border)` | ref-tokens:137-139 |
| `--sidebar-bg` | `linear-gradient(180deg,#0a0f1a,#111827 50%,#0a0f1a)` | ref-tokens:143 |
| `--sidebar-surface` | `#0a0f1a` | ref-tokens:144 |
| `--sidebar-border` | `rgba(0,188,212,.1)` | ref-tokens:145 |
| `--sidebar-text` / `-muted` | `#f1f5f9` / `#8b93a6` | ref-tokens:146-147 |
| `--sidebar-hover` | `rgba(0,188,212,.08)` | ref-tokens:148 |
| `--sidebar-active` | `linear-gradient(135deg, rgba(0,188,212,.18), rgba(0,151,167,.12))` | ref-tokens:149 |
| `--shell-nav-active-border` | `rgba(0,188,212,.3)` | ref-tokens:161 |
| `--shell-nav-active-shadow` | `0 2px 8px rgba(0,188,212,.15)` | ref-tokens:162 |
| `--topbar-bg` / `-border` / `-text` | `var(--ds-bg-secondary)` / `var(--ds-border)` / `var(--ds-text)` | ref-tokens:164-166 |
| `--font-ui` | `'Tajawal','Cairo','Segoe UI',system-ui,sans-serif` | `app.html:101` |
| `--font-num` | `'Tajawal','Cairo',ui-monospace,monospace` | لنا — numbers in the result grids, with a monospace fallback |

The four `--sidebar-*` gradients are carried but the dock does not use them: they belong to their legacy sidebar, which we do not render (delta 1). t52 proves no other file holds a hex.

---

## 5. The route table — 43 items, 2 built

`ELOS.ORDER`, verbatim from `spa/app.js` with our two pages prepended. The last column is what the dock actually shows today.

| # | key | title | permissions | dock |
|---|---|---|---|---|
| 1 | `sale` | البيع | sales | **built** |
| 2 | `returns` | المرتجع | sales | **built** |
| 3 | `home` | الرئيسية | — | قيد التنفيذ |
| 4 | `pos` | نقطة البيع | sales | قيد التنفيذ |
| 5 | `inventory` | مخزون الأجهزة | inventory | قيد التنفيذ |
| 6 | `accessories` | الإكسسوارات | accessories | قيد التنفيذ |
| 7 | `storage-accessories` | مخزن الإكسسوارات التخزيني | accessories | قيد التنفيذ |
| 8 | `storage-assets` | مخزن الأصول الثابتة | accessories | قيد التنفيذ |
| 9 | `warehouses` | المخازن | warehouses | قيد التنفيذ |
| 10 | `repair-parts` | مخزن قطع الغيار | inventory | قيد التنفيذ |
| 11 | `damaged-items` | تقرير الهالك | inventory | قيد التنفيذ |
| 12 | `sales` | المبيعات | sales | قيد التنفيذ |
| 13 | `purchases` | المشتريات | purchases | قيد التنفيذ |
| 14 | `clients` | العملاء | — | قيد التنفيذ |
| 15 | `suppliers` | الموردين | suppliers | قيد التنفيذ |
| 16 | `safe` | الخزينة | cash_ledger | قيد التنفيذ |
| 17 | `expenses` | المصروفات | cash_ledger | قيد التنفيذ |
| 18 | `general-accounts` | الحسابات العامة | — | قيد التنفيذ |
| 19 | `employees` | الموظفين | employees | قيد التنفيذ |
| 20 | `users` | المستخدمين | users | قيد التنفيذ |
| 21 | `reports` | التقارير | reports | قيد التنفيذ |
| 22 | `settings` | الإعدادات | settings | قيد التنفيذ |
| 23 | `blacklist` | البلاك ليست | — | قيد التنفيذ |
| 24 | `storage-devices` | مخزن الأجهزة التخزيني | inventory | قيد التنفيذ |
| 25 | `purchases-general` | المشتريات العامة | purchases | قيد التنفيذ |
| 26 | `accessory-purchases` | مشتريات الإكسسوارات | purchases | قيد التنفيذ |
| 27 | `repair-parts-purchases` | مشتريات قطع الغيار | purchases | قيد التنفيذ |
| 28 | `sales-general` | المبيعات العامة | sales | قيد التنفيذ |
| 29 | `accessory-sales` | مبيعات الإكسسوارات | sales | قيد التنفيذ |
| 30 | `repair-parts-sales` | مبيعات قطع الغيار | repairs | قيد التنفيذ |
| 31 | `reminders` | التذكيرات | — | قيد التنفيذ |
| 32 | `partners` | الشركاء | partners | قيد التنفيذ |
| 33 | `branches` | الفروع | settings | قيد التنفيذ |
| 34 | `branch-transfers` | تحويلات الفروع | inventory | قيد التنفيذ |
| 35 | `archive` | الأرشيف | inventory | قيد التنفيذ |
| 36 | `help` | دليل المستخدم | — | قيد التنفيذ |
| 37 | `repairs` | الصيانة | repairs | قيد التنفيذ |
| 38 | `transfers` | التحويلات | transfers | قيد التنفيذ |
| 39 | `installments` | الأقساط | sales | قيد التنفيذ |
| 40 | `stocktake` | الجرد | inventory | قيد التنفيذ |
| 41 | `marketing` | حملات واتساب | marketing | قيد التنفيذ |
| 42 | `debts` | المديونيات | clients | قيد التنفيذ |
| 43 | `shortages` | النواقص وطلبات التوريد | inventory | قيد التنفيذ |

16 distinct permissions, all present in `ELOS.PERMISSIONS` (t50): `sales, inventory, accessories, warehouses, purchases, suppliers, cash_ledger, employees, users, reports, settings, partners, repairs, transfers, marketing, clients`.

---

## 6. Screenshots — 1440×900 exactly

`artifacts/phase7/sale.png` — dock with 43 items and «البيع» active, one tab, sale submitted: `ACC-000001`, 3 × 40.00 = **120.00**, stock 15 → 12, drawer 0.00 → 120.00, toast at the bottom of the page.

`artifacts/phase7/return.png` — two tabs, «المرتجع» active, lookup done: both caps on screen (**سقف الوحدة 40.00**, **سقف الفاتورة 120.00**), the cap-reason row hidden, refund field empty.

`artifacts/phase7/return-after.png` — the same page after submitting 1 unit: **RET-000001**, refund **40.00**, fee **0.00**, stock 12 → 13, drawer 120.00 → **80.00**, badge «مسجَّل», toast «مرتجع RET-000001 — 40.00».

The window is `useContentSize` + `setContentSize(1440, 900)`; `capture.json` reports `"size": [1440, 900]`, `"dock": 43`, `"built": ["sale","returns"]`, `"soon": 41`, `"soonLabel": "قيد التنفيذ"`.

---

## 7. What still does not look like theirs — honestly

1. **No sidebar.** Their app renders a legacy `.sidebar` (`app.html:134`) *and* the dock. We render only the dock, so `--sidebar-width` is a carried token nothing reads. The dock is a flex row in both.
2. **No branch-scope selector, no sync button, no connection light, no theme toggle.** `app.html:1566-1640` has a `<select>` of branches plus a sync button that appear only on a main branch with branches; the footer has a status dot. We have none of that: no branches in the backend, and §7 forbids a theme switcher.
3. **The dock is wider than theirs.** Their static markup holds **39** `nav-item` anchors — the two `storage-*` routes are absent from it. Our dock holds 43 because t51 requires one item per route in table order, and the table has 41 + our 2. Consequence: `scrollWidth 4140` vs `clientWidth 1416`, so the dock scrolls horizontally at 1440px. Theirs also scrolls, but shorter.
4. **Each unbuilt item carries a second line** «قيد التنفيذ», so items are 86px wide instead of their single-line ~74px, and titles wrap to two lines in a few cases (مخزن الإكسسوارات التخزيني). This is the price of showing the real product's shape with only two pages done.
5. **The two pages are our design, not theirs.** `pos.html` is a full POS with a cart, a customer panel and a payment drawer; `return` is a modal inside it. Our pages use the shared `.card`/`.form`/`.meta` components in `pages.css`. The shell matches; the page bodies do not.
6. **Search covers routes, not records.** Their `global-search.js` runs a debounced backend query over customers/invoices/items and shows quick links when empty. Ours searches the route titles in the table and nothing else.
7. **Toast is one shape.** Their `ToastManager` has `confirm` and `loading` variants with titles and actions; ours is `show/success/error` with a message and an auto-dismiss.
8. **Fonts: four weights, not five.** Their Google URL asks for `400;500;700;800;900`. We vendored 400/500/700/800 (arabic + latin). Nothing in our CSS asks for 900, so no synthesis happens today — but a future style that does will get a fake bold.
9. **Skeleton is one generic block**, not their 6 page-type templates (`skeleton.js:330-560` registers per-page placeholders). With two pages, one block is honest; a third page will want its own.
10. **No tab persistence, no quick navigator, no Ctrl+Shift+N.** Our tabs live in memory; a reload starts with one tab. Theirs persists the tab list and offers a quick navigator overlay.
11. **The footer is ours.** It shows open tabs and «43 مسارًا»; theirs shows connection status, backup state, version and a clock.
12. **`sale`/`returns` are additions at the head of the table.** In their table the sale is `pos` and the return is a dialog, not a route. We did not rename or reorder any of their 41.

---

## 8. Mutations — 9 applied, 9 killed

Each mutation was applied to the real file, the shell suite was run, and the file was restored in `finally`.

| # | mutation | file | killed by |
|---|---|---|---|
| M1 | drop the permission check from `canSee` (everyone sees everything) | `spa/dock.js` | **t50** |
| M2 | an unbuilt route reports `built = true` | `spa/dock.js` | **t51** |
| M3 | a hex colour outside `tokens.css` (`.nav-soon { color: #ff00aa }`) | `styles/shell.css` | **t52** |
| M4 | a network stylesheet in a page (Google Fonts link) | `pages/sale.html` | **t53** |
| M5 | `data.total.toFixed(2)` in the page instead of `totalText` | `pages/sale.js` | **t54** |
| M6 | a page document without `dir="rtl"` | `pages/sale.html` | **t55** |
| M7 | one Arabic title changed by a letter («المخازن» → «المخزن») | `spa/routes.js` | **t58** |
| M8 | one fewer decimal place in the presenter (`toFixed(1)`) | `main/presenter.js` | **t56** |
| M9 | `keepAlive: false` on the sale route | `spa/routes.js` | **t57** |

**Survivors: none.** The runner is `tmp/mutate7.js`; it exits non-zero if any mutation lives.

---

## 9. Compliance with §7 (DO NOT)

| rule | status |
|---|---|
| do not copy their files/CSS/JS into our tree | clean — nothing was copied; only values and line numbers were read, and every value is attributed |
| no React, no bundler, no chart library, no runtime dependency | clean — `dependencies` unchanged; the renderer is 10 plain scripts |
| no network, CDN, Google Fonts, remote icons | clean — `check:network` 39 files; t53 scans the whole renderer for `http`; Tajawal is local; icons are a local `<symbol>` sprite |
| do not build the other 47 pages | clean — 2 pages, 41 dock items disabled and labelled |
| no theme switcher, no settings screen | clean — neither exists |
| no jsdom | clean — `loadSpa()` runs the spa files in `node:vm` with a stub `window` |
| no money rule in the renderer, not even display rounding | clean — t54; every number on screen is a `…Text` field from the presenter |

---

## 10. Files touched outside the renderer

| file | change |
|---|---|
| `src/main/main.js` | `app://elos` privileged scheme + `protocol.handle` serving `src/renderer` (fetch on `file://` is forbidden, and `src/` may not fetch); `useContentSize` + `setContentSize`; `nodeIntegrationInSubFrames`; `--capture-steps` / `--size` harness |
| `src/main/presenter.js` | `sale()` now passes `itemName`; new `deviceList(rows, dp)` |
| `src/main/ipc.js`, `src/preload/preload.js` | one new read-only channel `device:list` |
| `src/backend/slice.js` | `createSale` result carries `itemName` |
| `src/backend/devices.js` | new `listInStock()` |
| `tests/run.js` | requires `./shell.test` |
| `tests/ui.test.js` | scan moved to `tests/renderer-scan.js`; walks every `.js` under `src/renderer` |
| `tests/devices.test.js` | census gained `{ file: 'shell.test.js', pass: 11 }` |
