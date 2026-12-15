# PHASE 8 — a real selling day

Five sections, five gates. Everything below was measured on this machine, in this
order. Where the measurement contradicted the brief, the measurement is printed
and the contradiction named — that is the point of the exercise.

---

## 0) GATE — the suite as I found it

The suite was **not** green when I picked it up: `npm test` printed
`# tests 103 · # pass 61 · # fail 42`. All 42 failures had one cause, and it was
mine, not the code's:

```
not ok 3 - t1 — المخزون قبل − 3 = المخزون بعد
  error: '19 values for 18 columns'
  code: 'ERR_SQLITE_ERROR'
  stack: D:\elos-app\src\backend\slice.js:266
```

The `INSERT INTO accessory_movements` had gained the three client columns
(`client_id`, `client_name`, `client_phone`) but kept one `?` too many in
`VALUES`. Eighteen columns, nineteen values: every accessory sale threw, and 42
tests downstream of a sale went red. One `?` removed at `slice.js:272`.

Also in this commit, as asked: **t48 retitled**. It used to claim `t1..t47` while
spawning only `slice / returns / ui / tx`. It now reads

> `t48 — كل الأسراب الأخرى خضراء (slice · returns · ui · tx · shell · clients · inventory) وخط الأساس لم يتغير`

and its comment says why `devices.test.js` cannot be in its own list (infinite
recursion) and that `t42..t47`, `t62..t63` are covered by running the file itself.
Its census was also corrected: `returns.test.js` had been counting 19 while the
file held 19 tests, and `shell.test.js` moved 11 → 12.

**Gate 0: `# tests 103 · # pass 103 · # fail 0`.**

---

## A) THE REFUND MODEL

### The defect, restated

t41 proved it: refunding 30 of a 40-priced unit set `openQty` to 0, so the
remaining 10 could never be refunded. A quantity counter cannot represent "some
money came back, one unit did not".

### Is the refunded amount derivable from existing return rows? Yes — no migration

`migrations/` was not needed. Their schema already answers it twice:

* `sales.refund_amount` on the sale row is the running total refunded.
* `accessory_movements` rows of `type='return'` name the source invoice and carry
  a negative `total_price`, so `SUM(-total_price)` over them equals
  `refund_amount`.

**t61** asserts both, on the same sale, and asserts `sqlHash` is unchanged — so
nothing was added to the schema, and `baseline.ref` still means their schema.

### The rule now

```
refundable = paid − refund_amount
openUnits(totalQty, unitPrice, refundable, dp)
         = clamp(ceil(refundable / unitPrice), 0, totalQty)
         with a nearest-integer guard: 40/40 = 1.0000000002 is 1, not 2
```

`openQty` drops only when the refunded money covers a whole unit; any partial
refund leaves `openQty > 0` and the remainder stays refundable. `stockDelta =
min(requestedQty, physicalOpen)` so a unit returns to the shelf once and a later
money-only refund writes a movement with `quantity = 0`.

Fees are gone: `resolveRefund` returns `{asked, refund, over}` and no `fee`. A
partial refund is not a fee, it is a debt.

`capNote` is reachable with `openQty > 0` — t41 walks it: refund 30 of 40 →
`openQty 1`, `unitCap 10`, `invoiceCap 10`, note present; refund the last 10 →
invoice closes, `capNote null`, no stock movement.

### Device return

Mirrors their `return-sale` (db.js:9707-9830): one row (the sale row updated),
`cash_ledger kind='out' ref='return'`, `UPDATE devices SET status='in_stock'`,
`cost_at_sale` untouched. A second refund on the same sale is money-only
(`deviceReturnedNow: false`). t62, t63.

### Gate A

```
# tests 103
# pass 103
# fail 0
```

### Mutations — A

| # | Mutation | Killed by | Result |
|---|----------|-----------|--------|
| A1 | `openUnits` uses `floor` (30 of 40 → 0 available) | t18, t25, t37, t60, t61, t38, t41, t48 | killed |
| A2 | no integer guard: `40/40 = 1.0000000002` becomes 2 | t60, t48 | killed |
| A3 | `stockDelta = requestedQty` (stock moves on every refund) | t18, t41, t48 | killed |
| A4 | `capNote` without `remainingPaid > 0` (note after closing) | t41, t48 | killed |
| A5 | device return does not set `in_stock` | t62, t63 | killed |

**A: 5 mutations · 5 killed · 0 survived.**

---

## B) CLIENTS

### What their source says (verified, cited)

| Question | Answer | Where |
|---|---|---|
| the table | `clients`: name NOT NULL, phone, address, notes, credit_limit, category, client_type, opening_balance, is_active, deleted_at, branch_id | `schema:84-93` |
| how a sale links | `sales.client_id` FK, written at the point of sale | `db.js:7406` |
| | accessory movements carry `client_id` **and** a text snapshot `client_name` / `client_phone` | `schema:349`, `schema:353` |
| what makes a client valid | name required, sanitised, ≤ 100 chars | `db.js:12929` |
| | phone optional; if present it must be unique among active clients → `PHONE_EXISTS` + `existing_client` | `db.js:12932-12944` |
| | `category ∈ {regular, vip, new}`, `client_type ∈ {sales, repair, both}` | `db.js:12947-12948` |
| | address ≤ 200 | `db.js:12952` |
| what the list shows per row | name · phone · address · balance · invoice count · created date | `db.js:12800-12840`, `clients.html:1480-1487` |
| the count rule | `COUNT(*) … AND s.status = 'completed'` — a returned invoice is **not** counted | `db.js:12820` |

### What was built

`src/backend/clients.js` (list / get / create, `arNorm` search folding
أإآ→ا, ة→ه, ى→ي, phone normalisation, `E_CLIENT_PHONE_EXISTS` carrying
`details.existingClient`), `presenter.clientRow/clientList/clientOne`, four IPC
channels, `pages/clients.html` + `clients.js` — list with search, create form,
open-one card with that client's invoices. Their card and table components, no
new colours (t52 enforces it).

The sale page picks the client from that list: `#sale-client` and
`#device-client` are filled from `client:list`, «بدون عميل» is an explicit first
option, and both submit handlers send `clientId`. The id is re-resolved in the
backend on **both** paths — `slice.js:212-215` for accessories (existed) and
`devices.js` for devices (added; it used to write the raw number).

### Gate B

```
# tests 108
# pass 108
# fail 0
```

Honest note on sequencing: I wrote `clients.test.js` and `inventory.test.js` back
to back and gated once at 108. The base was green (103) before B began and green
(108) after C's files landed, so nothing was built on red — but B and C did not
each get their own global run. Their own files were run individually:
`clients.test.js 3/3`, `inventory.test.js 2/2`.

### Mutations — B

| # | Mutation | Killed by | Result |
|---|----------|-----------|--------|
| B1 | unique-phone check disabled (two clients, one number) | t64 | killed |
| B2 | phone not normalised («0100-123 4567» kept verbatim) | t64 | killed |
| B3 | accessory sale accepts a client id that does not exist | t65 | killed |
| B4 | device sale writes `client_id` unchecked | t65 | killed |
| B5 | balance from device invoices only (accessory dropped) | t65 | killed |

**B: 5 mutations · 5 killed · 0 survived.** (Five, not four: the client link has
two write paths and each got its own mutation.)

---

## C) INVENTORY

### What their source says (verified, cited)

| Question | Answer | Where |
|---|---|---|
| how devices are listed | one row per **unit**; the status is on the row (`in_stock/sold/reserved/returned/scrapped/archived`); the list filters by status, never by quantity | `schema:35`, `db.js:4806-4812` |
| how accessories carry quantity | one row per **item**, `quantity` is a column that decreases | `schema:317` |
| their low-stock rule | `quantity <= 0` → out; `0 < quantity <= COALESCE(min_stock, 5)` → low | `db.js:1938-1939` |
| devices and low stock | no `min_stock` column on `devices`; the threshold is a company setting per SKU (`deviceMinStock`), 0/absent = no limit | `db.js:1977-1982` |
| search | imei / model / type for a device, name / barcode for an accessory | `db.js:4790-4801` |

So the device gets no minimum: a device is one unit and its status says
everything. An accessory never gets «مباع»: its item stays on the shelf with a
smaller quantity.

### What was built

`src/backend/inventory.js` merges both into one row shape; `presenter.inventoryList`
formats; one IPC channel; `pages/inventory.html` + `inventory.js` — one table
(النوع · الصنف · الوصف · الإيمي/الباركود · السعر · المتاح · الحالة), a three-way
kind filter and a name/imei/barcode search.

The sale page picks the item from that same table (`inventory:list` with
`inStockOnly: true`) instead of reading today's state, and shows the
backend-built `optionLabel` verbatim.

### Gate C

```
# tests 108
# pass 108
# fail 0
```

### Mutations — C

| # | Mutation | Killed by | Result |
|---|----------|-----------|--------|
| C1 | low-stock threshold hard-coded to 5 (`min_stock` ignored) | t67 | killed |
| C2 | device `quantity` always 1, even when sold | t67 | killed |
| C3 | `inStockOnly` ignores the out-of-stock accessory | t67 | killed |
| C4 | search no longer covers imei | t67 | killed |
| C5 | device option line says «المتاح 1» like a quantity | t68 | killed |

**C: 5 mutations · 5 killed · 0 survived.**

One of these survived the first time and it is worth recording: C1 lived because
the fixture used `minStock: 2` with quantity 2, which is `low` under both the
column and the hard-coded 5 — and worse, `slice.createItem` has no `minStock`
parameter at all, so the column was NULL and the fixture never exercised it. The
test now writes `min_stock` directly and asserts **two** cases (4 units /
`min_stock 2` → in; 8 units / `min_stock 10` → low), which no constant can satisfy.

---

## D) SHELL DELTAS

### Single line, «قيد التنفيذ» in `title`

`renderDock` no longer appends a second `<span>`; `item.title` carries
«<العنوان> — قيد التنفيذ» and the item keeps the dimmed `[data-built="false"]`
state. `.nav-soon` is deleted from `shell.css`. Measured: item height
**59.19px** (icon 28 + gap 4 + text 13 + padding 12 + border 2), one line.

### The width claim does not hold — and I have the numbers

The brief said the second line widened the dock to 4140px against their 2886px.
Removing the second line changed nothing, because the width was never the second
line's:

* before: 43 items × 96px = **4140px**, `min-width: 86px`
* after removing the second line: 45 items × 96px = **4320px** (worse — two routes
  were added)
* after matching their item metrics (`min-width: 60px`, padding 6/9, gap 4,
  icon 28, text 12, `nowrap` — `app.html:647-687`): **4183px**, narrowest item
  60px, widest 172px

The dock is title-driven, not line-driven. The five widest items are
`storage-accessories 172px`, `shortages 147`, `accessory-purchases 146`,
`storage-devices 137`, `accessory-sales 136`. Their 2886px is not the same
measurement: their dock renders a subset of routes and pushes the rest into a
`.nav-dropdown` group (`app.html:775-830`), which we do not have. Matching 2886
exactly requires their grouping, which is a navigation change, not a CSS tweak —
so it stays a known gap with the numbers attached.

### Tajawal 900

Two woff2 files vendored (`tajawal-arabic-900.woff2`, `tajawal-latin-900.woff2`,
Tajawal v12, same source as 400–800) and two `@font-face` rules added. t69 checks
the declarations **and** the files: 4-byte `wOF2` magic and a plausible size, so a
zero-byte placeholder cannot pass.

### `--ds-radius-md` / `--ds-radius-lg`

They are not ours: their `styles/tokens.css:93-94` defines `--ds-radius-md: 12px`
and `--ds-radius-lg: 16px`. The «لنا» comments were wrong; the values were right.
Comments now cite the source lines.

### Two bugs found while measuring

1. **Stale assets.** `app://elos` served files with no cache headers, so Chromium
   kept serving the old `shell.css` after edits — measured: a new `.nav-item` rule
   and still `min-width: 86px` in `getComputedStyle`. Responses now carry
   `cache-control: no-store`; files are read from disk every launch.
2. **Numbers reversed in RTL cells.** `.num` only had a `direction: ltr` rule
   scoped to `.meta dd` and `.kpi-value`, so table cells rendered
   «01.10.24 2026-12-11» for `2026-12-11 01:10:24`. A global `.num` rule fixes it
   (visible in `clients.png` before/after).

### Gate D

```
# tests 109
# pass 109
# fail 0
```

### Mutations — D

| # | Mutation | Killed by | Result |
|---|----------|-----------|--------|
| D1 | «قيد التنفيذ» returns as a second line | t69 | killed |
| D2 | `title` loses the marker (`title = row.title`) | t69 | killed |
| D3 | weight 900 not vendored (declared as 800) | t69 | killed |
| D4 | `--ds-radius-md: 14px` instead of 12 | t69 | killed |

**D: 4 mutations · 4 killed · 0 survived.**

---

## E) REPORT

### Screenshots — `artifacts/phase8/`, 1440×900

`npm run shots` drives the real window through a real selling day and asserts 31
checks on what the screen actually shows. Final run: **31/31**.

| File | What it shows | Anchors |
|---|---|---|
| `sale.png` | ACC-000001: item «كابل شحن Type-C — 40.00 — المتاح 12» picked from stock, client «أحمد علي — 01001234567» picked from the directory, 3 × 40.00 = 120.00, shelf 15→12, drawer 0.00→120.00 | t66, t68 |
| `device-return.png` | SAL-000001 opened in the same return screen: label «المتبقي من المدفوع», qty field hidden, RET-000002 refunds 700.00, remaining 0.00, stock «—», drawer 780.00→80.00 | t62, t63 |
| `inventory.png` | one table, 2 rows (the returned device is back `in_stock`), kind filter, columns النوع/الصنف/الوصف/الإيمي/السعر/المتاح/الحالة | t67, t68 |
| `clients.png` | directory row (أحمد علي · 01001234567 · المعادي — القاهرة · 0.00 · 1 · date) and the opened client with its invoice history: SAL-000001 «مرتجعة», ACC-000001 «مكتملة» | t64, t65 |

`return.png` is also kept: the accessory return (ACC-000001, caps 40.00 / 120.00,
no cap note).

One deliberate label change came out of the screenshot: the opened client shows
«فواتير مكتملة 1» beside a two-row history. The count follows their rule
(`status='completed'`, db.js:12820) and the table is the full history, so the two
numbers measure different things and the label now says which is which.

### Honest delta list against their screens

1. **`sale.html` is not `pos.html`.** Theirs is a full POS: cart lines, customer
   panel, payment split. Ours is a single form that issues one invoice at a time.
   The shell matches region for region; the page body does not.
2. **Return is a page, not a dialog.** Theirs opens inside the POS. Ours is a
   route, because the shell has no modal host yet.
3. **`clients-list` / `inventory-list` are new route keys**, not their `clients`
   and `inventory`, which stay disabled in the dock. Both products will carry a
   duplicate until one is retired deliberately.
4. **Dock width 4183px, not 2886px** — because their dock groups routes into
   `.nav-dropdown` menus and ours lists all 45 flat. Measured, not guessed; see D.
5. **Client balance is a subset of theirs.** `clientBalanceSQL` covers repairs,
   parts, transfers and settlements; ours sums unpaid device + accessory sales
   only, because those are the only two tables we own.
6. **Invoice count excludes returned invoices** (their rule), while the opened
   client lists them. Deliberate, labelled «فواتير مكتملة».
7. **Inventory has no device minimum, no pagination, no branch filter.** The
   device threshold in theirs is a company setting per SKU; ours returns every row.
8. **No auth, no shift, no sidebar.** Unchanged from phase 7.
9. **Fees are gone from returns.** Their `return_fee` column is never written;
   a partial refund leaves a remainder that stays refundable.
10. **Fonts are five weights now** (400/500/700/800/900), so the phase-7 gap entry
    about a synthesised 900 is closed.

### KNOWN-GAPS — added in this phase

Appended to `KNOWN-GAPS.md`; the load-bearing ones:

* `return_fee` is no longer written. Anything in their reports that reads it will
  read zero. A partial refund is a debt, not a fee.
* Client balance covers two tables of the six their `clientBalanceSQL` covers.
* `clients-list` / `inventory-list` are ours; `clients` / `inventory` are theirs
  and still disabled.
* Inventory returns every row; there is no paging and no branch scope.
* The dock has no grouping, so 45 items scroll 4183px against a 1416px viewport.
* Test temp folders leak on Windows. `cleanup()` cannot unlink a SQLite file
  while the handle is still open, so each run leaves ~150 folders behind; on this
  machine deletion also goes to the Recycle Bin, which reached 64 GB and filled
  the disk — the suite then failed 57/109 with `ENOSPC`, which reads as a code
  failure and is not one. `helpers.js` now sweeps `tmp/elos-*` older than ten
  minutes at load, and `Clear-RecycleBin` is the manual escape hatch.

### Final gate

```
# tests 109
# pass 109
# fail 0
── المحصلة: 109 اختبار · نجح 109 · فشل 0 ──
```
