# BLOCKERS — things we could not do without editing their files

Every entry names the file, the line, the missing dependency and the minimum
external fix. Nothing in this list was worked around inside a vendored file:
`src/renderer` is byte-identical to `elos-full/renderer` (207 files, 25,681,020
bytes, sha256 per file in `tools/vendor-manifest.json`, checked by
`node tools/verify-vendor.js` and by t70).

A blocker recorded is a result. A workaround inside their file would have been a
failure.

---

## B1 — The preload does not run inside their iframes — **RESOLVED in phase 10**

**Where.** Every page mounted through `#page-iframe`. Measured on the POS:
`src/renderer/spa/page-loader.js` creates the frame, `src/renderer/pos.html`
loads in it (`./pos.html?spa=1&theme=dark`).

**What was measured** (`artifacts/phase9/boot-pos.json`, `iframeBridge`):

```
authBridge   "undefined"
printBridge  "undefined"
elosHeld     "undefined"
preloadValue "undefined"     ← ELOS_PLATFORM, a value the preload itself exposes
origin       "app://elos"    ← same origin as the parent: no SecurityError
ready        "complete"      ← the frame finished loading
hasElosDb    "function"      ← window.fetch exists, the window is readable
```

`preloadValue` is the decisive line. The parent reads `w.ELOS_PLATFORM` through
`contentWindow` and gets `undefined` — so the preload **never executed in the
frame at all**, which is a different fact from "the bridge is hidden".

**Phase 10 corrected two things in this entry.**

1. *The consequence was overstated.* This entry used to claim that iframe pages
   get **no data**. They do get data. Their data does not travel through the
   preload at all — it goes over `fetch('elos-db://…')`, which works inside the
   frame exactly as it does in the shell. Proof: the POS device grid is painted
   from our database inside that frame (`artifacts/phase10/pos.png`: Redmi Note
   12 5,300 · Redmi Note 13 7,900 · Galaxy A55 12,200, seeded by
   `tools/seed-phase10.js`). What was missing was the *bridge* — values and
   window/print functions — not the *data*.
2. *The mechanism is now measured, not assumed.* A temporary `DIAG` line inside
   `src/preload/preload.js` reported its own execution:

   ```
   DIAG: mainframe:renderer:ctx=object x1     ← one execution, main frame only
   ```

   One row. No `subframe` row at all. That holds with `sandbox: true` **and**
   with `sandbox: false` — so option 1 below, which this entry used to
   recommend, does not work either. `nodeIntegrationInSubFrames: true` has no
   effect on this Electron build (45.7.0).

**The fix (phase 10).** `installFrameBridge(win)` in `src/main/main.js`. After
every frame load, each subframe gets the same names injected from the main
process: `ELOS_PLATFORM`, `ELOS_APP_VERSION`, `ELOS_LOCAL_TOKEN` as values, and
`authBridge` / `printBridge` / `elosHeld` **aliased to the parent's real bridge**
(`window.top.printBridge`) — not a fake object, the same contextBridge surface,
so calls still reach IPC. No vendored byte changed; the verifier still reports
207/207.

**Proof, both ways** (`tests/frames.test.js`, t76 — two real Electron boots):

```
--no-frame-bridge →  preloadValue "undefined"  printBridge "undefined"
default           →  preloadValue "win32"      printBridge "object"
```

**What is still true.** The injection happens after the frame's document loads,
so a value read *during* the first evaluation of their page script can still see
`undefined`. Their print path reads at call time, so it is covered; a
load-time read would not be. Recorded rather than hidden.

---


## B2 — `pages/partners.html` is a full document, their router injects it as a fragment

**Where.** `src/renderer/pages/partners.html` line 1 — it carries `<html dir="rtl"
lang="ar">`. Every other file in `pages/` is a fragment (t55 pins the exception
to this one file).

**Missing dependency.** Their own router: `src/renderer/spa/app.js` registers
`partners: { pageFile: 'partners.html' }`, and `page-loader.js` fetches a
`pageFile` and assigns it to `#page-container.innerHTML`. A whole document inside
a `div` yields a nested `<html>`/`<body>` — the browser keeps the outer one and
drops the inner tags, but any `<head>`-scoped CSS in that file is lost.

**What breaks.** The `partners` screen renders unstyled or partially styled. We
did not open it; it is not on the proof path (Step 5 asks for home and pos). It
is recorded because a reviewer will click it.

**Minimum external fix.** None that keeps their file untouched and their router
unchanged. Either the file loses its `<html>/<head>/<body>` wrapper (their bug,
their file) or their loader detects a full document and swaps to an iframe. Both
are edits on their side.

**Status: open. Their defect, not a regression from vendoring.** t55 asserts the
exception is exactly this one file, so a second one appearing will fail the gate.

---

## B3 — `pages/accessories.html` is orphaned

**Where.** `src/renderer/pages/accessories.html` — 10 files in `pages/`, 9
`pageFile` routes. No route declares it, and `grep` over every `.js` and `.html`
in the tree finds no call to it (`warehouses.html` names
`warehouse-accessories.html`, a different file).

**Missing dependency.** None — it is dead weight left in their tree.

**What breaks.** Nothing renders it. The route named `accessories` is an iframe
to `warehouse-accessories.html?warehouse_id=2`, which is a different screen.

**Minimum external fix.** Delete the file (their tree) or add a route to it
(theirs). Not ours to do.

**Status: open, harmless.** t49 pins `accessories.html×0` so the count of
orphans is asserted, not assumed.

---

## B4 — 34 of 37 `elos-db://` routes reached at boot are neutral stubs

Not a defect in their tree: it is the honest boundary of this phase. Listed as a
blocker because the screens that call them render **empty states that look like
real zeros**.

`artifacts/phase9/stub-report.json` — 64 calls, 37 distinct, 3 implemented, 34
stubbed, `blockedHosts: []`.

The three implemented that were actually called at boot: `GET clients` (4
calls), `GET inventory` (1) and `authBridge.getAppVersion` (1). The rest return
`[]` for GET and `{ok:true}` for writes, and are counted per `(route, method)` so
the gap is measurable rather than deniable. What this does to the home screen is
itemised in `PHASE-9-REPORT.md` §7.

**Update, phase 13.** `artifacts/phase13/stub-report.json` — 132 calls, 50
distinct, **23 implemented, 27 stubbed** (67 calls). The distinct count went up
because the boot now logs in first and lands on the dashboard instead of POS, so
more screens call more routes. The heaviest stubs are `GET license/addons` (10),
`GET wa-status` (6), `POST api/sync/check` (5), `GET held-invoices` (4),
`GET repair-parts-pos-sales` (4), `GET shift-closings` (4), `GET
branches/current` (3), `PUT users/update-login` (3), `printBridge.getPrinters`
(3). The first two and the sync call are served by their licensing/WhatsApp/sync
services and have no local source (`docs/route-map.md` names each); the rest are
wireable and not yet wired. Still open, still counted, still named per route.

---

## B5 — Two dock gates cannot be closed without editing `app.html`

**Where.** `src/renderer/app.html:1731` (the `الإدارة` dropdown toggle) and
`src/renderer/app.html:1753` (the `help` item).

**What is missing.** The toggle at `:1731` carries `onclick` and `title` but no
`data-permission`, and `help` at `:1753` carries no `data-permission`, no
`permissions:` on its route and no page family. Their `applyNavPermissions()`
therefore has nothing to read and leaves both alone.

**What that looks like.** Logged in as the cashier, `الإدارة` is still on the
bar with an **empty** menu underneath it, and `دليل المستخدم` is still there.
Measured in `artifacts/phase13/dock-cashier.png` and in `dock-cashier.json`:
`adminDropdown.visible: true` with all six of its items hidden; `help` in the
visible list.

**The minimum external fix.** Add `data-permission="users"` (or whichever
resource they intend) to the toggle at `:1731`, and a `data-permission` to
`:1753` — two attributes, no JavaScript.

**Why we did not do it.** Either attribute is a byte changed in a vendored file,
and the vendor guarantee is 207/207 files, 25,681,020 bytes, sha256 per file.
A one-attribute edit would still break `tools/verify-vendor.js`, t70, and every
screenshot's claim that the file on screen is the file on disk. An empty
dropdown is cosmetic; a broken integrity chain is not.

**Status: open, cosmetic, pinned.** t133 asserts `help` is the only dock item
with no permission, and t142 asserts the cashier's hidden set is attributed to a
gate their code actually applies — so neither can silently change.
