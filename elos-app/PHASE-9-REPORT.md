# PHASE 9 — their renderer, our backend

Nine sections, in the order the brief asked for. Every number below was produced
by a command on this machine; where a measurement contradicted the brief, the
measurement is printed and the contradiction named.

The one-line result: **`src/renderer` is their tree, byte for byte — 207 files,
25,681,020 bytes, 207/207 sha256 matches. Their shell boots at 1440×900, their
dock renders 39 items in 6 groups, their home dashboard and their POS both draw,
and the POS shows three devices with real prices from our backend.** Everything
else is itemised.

---

## 1) GATE — before and after

### 1.1 As found at Step 0

`npm test` — **109 tests, 109 pass, 0 fail.** Recorded at the time; the arithmetic
is checkable against the final state in §9: 112 − 6 (t70…t75, all added in this
phase) + 3 (t52, t57, t69, retired with our shell — §1.3) = 109.

### 1.2 After Step 0.2 — the two duplicate route keys removed

`clients-list` and `inventory-list` were deleted from `src/renderer/js/spa/routes.js`
along with `pages/clients.{html,js}` and `pages/inventory.{html,js}`. The suite went
red with exactly three failures, all caused by the deletion and not by the product:

```
not ok 72 - t48 — كل الأسراب الأخرى خضراء (…) وخط الأساس لم يتغير
not ok 77 - t66 — الدليل عبر IPC: … وشاشة البيع تختار من الدليل
not ok 79 - t68 — المخزون عبر IPC: … والبيع يختار الصنف من هذا الجدول
```

Cause: t66 and t68 each ended with a static read of `pages/sale.js`, and t48 spawns
`clients.test.js` and `inventory.test.js` as subprocesses, so it inherited both.
The page-level blocks were trimmed to the channel-level assertions they already
carried. Green again at 109/109 before Step 1 began.

### 1.3 After the swap — and what the swap cost

Replacing `src/renderer` with their tree invalidated every test whose subject was
*our* renderer. Three were retired outright, and the reason is written in the
header of `tests/shell.test.js` rather than left implicit:

| test | why it died |
|---|---|
| t52 | «no colour outside `tokens.css`» — our design rule; their tree has inline colours in every file |
| t57 | tabs — it tested our `tabs.js`; theirs is `spa/tabs-manager.js`, touches the DOM, and does not load in `vm` without jsdom |
| t69 | «the dock is one line at weight 900» — our shell's CSS, gone with the shell |

Three more were **re-pointed, not deleted**, because their invariant survived the
swap and only its subject moved:

| test | was | now |
|---|---|---|
| t31 | scanned our renderer for arithmetic | guards the scanner itself (template-literal expressions stay code; comments and strings are blanked) — which is what t54 depends on |
| t54 | money arithmetic in main/preload/backend | arithmetic on any money-or-stock identifier in `elos-db.js` + `preload.js`, plus the two structural zeros |
| t49/t51/t55 | our route table, our dock, our pages | theirs, including their two defects (39 items for 41 routes; `partners.html` a full document) |

And six were added: **t70** (vendor hash), **t71** (surface contract), **t72**
(real boot), **t73** (screenshots + hashes), **t74** (no external host),
**t75** (the eight implemented routes reach our backend).

**109 → 112.** Final gate: `# tests 112 · # pass 112 · # fail 0`, pasted in §9.

---

## 2) The verifier — 207 files, byte-identical

```
$ node tools/verify-vendor.js
── مُتحقِّق الشجرة المُستضافة ──
  الشجرة : src/renderer
  البيان : 207 ملفًا · 25681020 بايت
  ✔ كل ملف مطابق للبيان بايتًا ببايت — ولا ملف زائد ولا غائب
exit=0
```

`tools/vendor-manifest.json` holds `{path, bytes, sha256}` per file, sorted by
path, generated from `elos-full/renderer`. `verify-vendor.js` walks the tree and
compares **both directions** — missing, extra, size, hash, and total count — so a
file that was added to their tree after the manifest, or removed from ours,
fails as loudly as an edited one.

**The mutation proof.** One byte at offset 40 of `styles/main.css` (`" "` → `" "`,
size unchanged at 2069 bytes):

```
$ node tools/verify-vendor.js ; echo exit=$?
  بصمة styles/main.css — البيان 21aadae7… · القرص 92f8af0a…
exit=1

$ node --test tests/vendor.test.js
not ok 1 - t70 — كل ملف في src/renderer مطابق لبصمته في البيان، والعدد مطابق
```

Restored: `exit=0`, `ok 1 - t70`. A one-byte change with an unchanged file size is
caught, which is the only version of this claim worth making.

Two files had to leave `src/renderer` before the copy so that the tree stays pure
and the hash stays honest: the ten Tajawal `woff2` files and `OFL.txt`, which now
live in `src/assets/fonts` and are served by the same protocol handler under a
different host.

---

## 3) The surface — 22 methods, 58 call sites, 16 files

```
$ node tools/scan-surface.js
دوال مختلفة: 22 · نداءات: 58 · ملفات: 16
```

`docs/preload-surface.md` carries one row per `(global, method)` with the argument
shape, the return shape, the `file:line` of the first call site and the total call
count. No row says TODO and no row says unknown — t71 fails if any cell is empty.

The scan resolves aliases before counting, because half their calls do not use the
literal name: `_pb`, `_bPb`, `pb`, and `printBridge` after
`printBridge = window.printBridge`. Without that resolution 24 of the 58 calls
disappear.

Three values are exposed alongside the 22 methods: `ELOS_LOCAL_TOKEN`
(`employees.js:4777`, ×8), `ELOS_APP_VERSION` (`app.html:2072`, ×6),
`ELOS_PLATFORM` (`js/platform-ui.js:19`, ×2).

### Ten most-called on boot

From `artifacts/phase9/stub-report.json` — 64 calls, 37 distinct, 3 implemented,
34 stubbed, `blockedHosts: []`:

| # | call | calls | kind |
|---|---|---|---|
| 1 | `GET settings` | 5 | stub |
| 2 | `GET accessory-movements` | 4 | stub |
| 3 | `GET clients` | 4 | **implemented** |
| 4 | `GET license` | 3 | stub |
| 5 | `GET repair-parts-pos-sales` | 3 | stub |
| 6 | `GET repairs` | 3 | stub |
| 7 | `GET sales` | 3 | stub |
| 8 | `GET accessories` | 2 | stub |
| 9 | `GET branch-scopes` | 2 | stub |
| 10 | `GET branches` | 2 | stub |

Sorted descending, as the brief required. `blockedHosts: []` means no request left
the machine — not even the font request, which is redirected before the block.

---

## 4) Implemented channels — eight, each mapped to one backend function

| `elos-db://` route | method | backend | their shape, from `db.js` |
|---|---|---|---|
| `sell` | POST | `DeviceBackend.sellDevice` | `{ok, saleId}` (7309) |
| `accessory-sale` | POST | `SliceBackend.createSale` | `{ok, sale_id, accessory_name, quantity, total_price, paid_amount, remaining}` (27072) |
| `return-sale` | POST | `ReturnBackend.createDeviceReturn` | `{ok, withdrew_from_safe, return_invoice_number}` (9707) |
| `return-invoice` | POST | `ReturnBackend.createDeviceReturn` \| `createReturn` | `{ok, invoice_number, return_invoice_number, items_returned, total_refund, withdrawn_from_safe}` (8496) |
| `clients` | GET | `ClientBackend.get` / `ClientBackend.list` | array of rows, or one row when `?id=` (12692) |
| `clients-add` | POST | `ClientBackend.create` | `{ok, id}` (12926) |
| `inventory` | GET | `InventoryBackend.list` → `DeviceBackend.getDevice` | array of device rows (4625) |
| `devices` | GET | `DeviceBackend.listInStock` → `DeviceBackend.getDevice` | array of `SELECT * FROM devices` rows (5586) |

Three of the eight were exercised by the running app at boot (`GET clients` ×4,
`GET inventory` ×1, plus `authBridge.getAppVersion`); all eight are exercised by
t75 against a real database, and t74 asserts that every one of them is actually
called by some file in their tree — a route we implemented that nobody calls would
be a route we invented.

Two shapes were **not** invented. `remaining` is `0` and `withdrew_from_safe` is
`0`, both literal: our slice sells for cash in full and never withdraws from the
safe, so the honest value is zero, not a subtraction. `profit` — which their
`accessory-sale` returns — is omitted rather than fabricated; t54 asserts those two
zeros stay literal, because a zero produced by arithmetic is a computation wearing
a constant's clothes.

---

## 5) Stubbed channels — 34 of 37 distinct routes reached at boot

Every route not in the table above returns `[]` for GET and `{ok:true}` for writes,
and increments a counter keyed by `(route, method)`. `OPTIONS` preflights are
answered 204 and are not counted — they are not calls on their surface.

34 stubbed distinct routes carrying 58 of the 64 boot calls. The full list, with
counts, is `artifacts/phase9/stub-report.json`. The heaviest are `settings` (5),
`accessory-movements` (4), `license` (3), `repair-parts-pos-sales` (3), `repairs`
(3), `sales` (3).

What this buys: the home screen renders **their** layout with zeros instead of
failing to load. §7 names every place where that difference is visible on screen.

---

## 6) The screenshots — and whether they are proof

Both captured at exactly **1440×900** content size, after `did-finish-load`, a
3.5 s idle, and a double `requestAnimationFrame` before `capturePage()` — a hidden
window hands back a stale frame, so the window is shown and painted first.

| file | size | page file | page file sha256 | verifier |
|---|---|---|---|---|
| `artifacts/phase9/home.png` | 1440×900, 119,113 B | `app.html` | `a422ae1e467eb1fd…` (123,992 B) | **byte-identical** |
| `artifacts/phase9/pos.png` | 1440×900, 260,225 B | `pos.html` | `df0362d631fcbd11…` (467,578 B) | **byte-identical** |

The home screen also renders `pages/home.html` (`4169a3d333f4f340…`, 151,157 B),
which the verifier confirms is byte-identical too.

**Stated explicitly, per page, as the brief demanded:** `home.png` is proof that
their home page renders because `app.html` and `pages/home.html` are byte-identical
to `elos-full/renderer` per `tools/verify-vendor.js` (exit 0, 207/207). `pos.png`
is proof that their POS renders because `pos.html` is byte-identical, same run,
same exit code. t73 re-checks both hashes against the manifest inside the suite,
so a screenshot cannot outlive the file it depicts.

What is on them: the home screen shows their top bar (logo, user pill «مدير
النظام», date 11 ديسمبر 2026, search, notifications, recents, back), the four KPI
cards, «المديونيات», «النواقص», «مؤشرات الصيانة», the quick-action row, «أفضل 5
عملاء», the 39-item dock in its six groups, and their footer status bar
(`متصل · قاعدة البيانات: متصلة · V0.15`). The POS shows the cart panel («سلة
المشتريات 0»), the empty-cart illustration, the disabled «إتمام البيع», the drawer
card, the four tabs (`الأجهزة 3`, `الإكسسوارات 0`, `قطع الغيار 0`, `التسعير
قطاعي`), the brand filters, and **three device cards carrying our backend's data**:
iPhone 13 · 128GB · أسود · 11,500.00, Galaxy A54 · 256GB · 8,900.00, Redmi Note 12
· 128GB · رمادي · 5,300.00, with `متاح للبيع 3`.

---

## 7) What does not render, and why — one line each

Each line names the category the brief asked for: missing asset, missing data, or
missing channel.

- **Home KPI cards all read `0`** — missing data: `/dashboard-kpis`,
  `/dashboard-timeseries`, `/sales`, `/main-safe-balance` are stubbed.
- **«صافي حركة الخزينة الرئيسية اليوم» is blank, not zero** — missing data:
  `/safe-transactions` is stubbed, and the card renders an empty body rather than
  a fallback.
- **«أفضل 5 عملاء» is empty** — missing data: the panel ranks by purchases and
  `/sales` is stubbed, so the three seeded clients have nothing to rank by.
- **«مؤشرات الصيانة» reads `0 · 0 · لا يوجد متأخر`** — missing data: `/repairs`
  and `/repair-parts-pos-sales` are stubbed.
- **«النواقص» reads `0`** — missing data: `/shortages` is stubbed.
- **POS «الإكسسوارات 0» and «قطع الغيار 0»** — missing data: `/accessories` and
  `/repair-parts` are stubbed, so both tabs are empty although we seed four
  accessories.
- **POS drawer card reads `0.00`** — missing data: `/payment-wallets` is stubbed
  (`pos.js:2322`).
- **POS cart is empty** — not a defect: nothing has been added yet, and the empty
  state is their own illustration.
- **Receipt printing from inside the POS** — missing channel: the preload does not
  run in subframes, so `window.parent.printBridge` is `undefined` there. Measured,
  not inferred — `ELOS_PLATFORM`, a value the preload itself exposes, is
  `undefined` inside the frame while the frame is `complete` and same-origin.
  `BLOCKERS.md` B1.
- **The `partners` screen renders as a document inside a document** — their defect:
  `pages/partners.html` is a full document and their router injects it as a
  fragment. `BLOCKERS.md` B2.
- **`pages/accessories.html` renders nowhere** — their defect: no route declares it
  and no file in the tree calls it. `BLOCKERS.md` B3.
- **Everything behind the other 32 dock routes** — missing channel: they mount
  their own iframe pages, which load, but the data underneath is stubbed. Not
  skipped: not on the proof path, and each one would need its own route table.

Nothing in this list is a missing **asset**. The fonts are served from disk under
their family name, the icons are theirs, and `blockedHosts` is empty.

---

## 8) BLOCKERS.md

Four entries, each with the file, the line, the missing dependency and the minimum
external fix. None was worked around inside a vendored file:

- **B1 — the preload does not run inside their iframes.** Open, and ours. Their
  code is right; we are the ones not answering inside the frame. Two fixes named,
  the one that requires editing their files rejected on the spot.
- **B2 — `pages/partners.html` is a full document their router injects as a
  fragment.** Open, theirs. t55 pins the exception to this one file.
- **B3 — `pages/accessories.html` is orphaned.** Open, theirs, harmless. t49 pins
  the orphan count.
- **B4 — 34 of 37 routes are neutral stubs.** The honest boundary of the phase,
  recorded as a blocker because the empty states look like real zeros.

---

## 9) The final gate

```
$ npm test

── تشغيل الاختبارات ──
  وقت التشغيل: C:\Users\eslam\.workbuddy-ai\binaries\node\versions\22.23.4-6\node.exe

── بوابة الشبكة ──
  المجلد : src
  الملفات: 27
  المستثنى: net/
  الشجرة المُستضافة (لا تُفحص، والضمانة وقت التشغيل): 165 ملفًا
  ✔ لا يوجد أي وصول للشبكة خارج net/

ok 80 - t70 — كل ملف في src/renderer مطابق لبصمته في البيان، والعدد مطابق
ok 81 - t71 — مفاتيح preload = مفاتيح docs/preload-surface.md، لا زائد ولا ناقص
ok 82 - t75 — المسارات الثمانية المنفَّذة تصل إلى شريحتنا وتعيد شكلهم، وغيرها محايد
ok 83 - t74 — لا نداء إلى مضيف خارجي: elos-db:// أو نسبي أو 127.0.0.1 يُعاد توجيهه
ok 84 - t72 — التطبيق يُقلع على app.html: الشريط 39، الرئيسية نشطة، 1440×900
ok 85 - t73 — لقطتا 1440×900 موجودتان، وصفحتاهما مطابقتان لبصمتهما

1..112
# tests 112
# suites 0
# pass 112
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 134769.7657

── المحصلة: 112 اختبار · نجح 112 · فشل 0 ──
```

`exit=0`. No `not ok` line in the output.

### Invariants, checked rather than asserted

- **`config/baseline.ref.json` unchanged** — t59 pins its sha256
  (`3ad9a2f9…`) and re-checks 112 tables / 75 FKs / 350 indexes / 514 triggers /
  2 views plus the `sqlHash` against a freshly built database. No migration was
  written in this phase.
- **No new runtime dependency** — `dependencies` in `package.json` is untouched;
  `node:sqlite`, `node:test` and Electron's own `protocol`/`session` were used.
- **Zero network outside `src/net/`** — the gate reports 27 files scanned, 0
  violations, and names the 165 vendored files it deliberately does not scan (the
  guarantee for those is at runtime: `webRequest` blocks and redirects, and
  `blockedHosts: []` proves nothing escaped at boot).
- **No money arithmetic in code we write** — t54 scans the two transport files for
  arithmetic on any identifier naming money or stock, and asserts the two zeros the
  bridge emits are literals.
- **Not one byte of their files changed** — 207/207 sha256, both directions,
  `exit=0`, re-checked inside the suite by t70.
