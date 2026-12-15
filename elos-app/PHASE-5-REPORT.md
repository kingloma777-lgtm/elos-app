# PHASE 5 — the sale and the return, from the real screen

Two screens and a ledger, wired through IPC and preload. No new table, no new column, no business logic in the renderer.

| | |
|---|---|
| full suite | 71 / 71 |
| new tests | 4 / 4 (t31–t34) |
| IPC channels | 9, all `invoke` → `handle` |
| screens | البيع · المرتجع · الدفتر |
| baseline | unchanged (t22 green inside the suite) |

---

## 1. PASS/FAIL

`node --test-reporter=tap tests/ui.test.js`

```
ok 1 - t31 — الواجهة لا تحسب مالًا ولا مخزونًا: الفحص الساكن يرفض الحساب
ok 2 - t32 — بيع ثم مرتجع عبر معالجات IPC: القاعدة هي الحكم
ok 3 - t33 — مرتجع مرفوض: نص خطأ الـbackend حرفًا، ولا كتابة
ok 4 - t34 — لقطات البيع والمرتجع والدفتر من التطبيق نفسه
# tests 4
# pass 4
# fail 0
```

`npm test`

```
# tests 71
# pass 71
# fail 0
── المحصلة: 71 اختبار · نجح 71 · فشل 0 ──

```

---

## 2. The split

**What the renderer sends.** Nothing derived. Every field below is the raw value of a form control, string and all:

| screen | intent | fields |
|---|---|---|
| البيع | `{accessoryId, quantity, paymentMethod}` | `<select>`, `<input>`, `<select>` — verbatim |
| المرتجع | `{invoiceNumber, quantity, refundAmount}` | three `<input>` values — verbatim |

`quantity` arrives as a string (`"3"`), and the backend is what turns it into a number and validates it (`reqNumber`). The renderer does not call `Number()`, `parseInt`, or `parseFloat` — t31 forbids all three.

**What it receives.** A finished view model: integers for stock and quantity, strings for money. The renderer assigns `textContent` and nothing else.

**Who writes.** `createSale` and `createReturn` are the only writers, called from the main process. There is exactly one channel that writes a sale (`sale:submit`) and one that writes a return (`return:submit`) — the old `slice:sale` channel was removed with the phase-3 walkthrough's sale form, so there is no second path into the same table.

---

## 3. IPC channels

Direction is the same for all nine: **renderer → main**, `ipcRenderer.invoke` → `ipcMain.handle` (request/response). Nothing is pushed from main to renderer. The renderer never holds a database handle.

| # | channel | request | response |
|---|---|---|---|
| 1 | `db:status` | — | `{ok:true, status:{path, version, tables, fks, indexes, triggers, views, sqlHash, rows[], built, statements}}` |
| 2 | `app:state` | — | `{ok:true, data:{dp, items[{id,name,stock,salePrice,salePriceText,label}], drawer{balance,text}, report{count,total,totalText,summary,invoices[]}, counter}}` |
| 3 | `setup:create-item` | `{name, category, purchasePrice, salePrice, openingQty}` | `{ok:true, data:{itemId, movementId, name, purchasePrice, salePrice, quantity}}` |
| 4 | `setup:stock-in` | `{itemId, quantity, unitCost}` | `{ok:true, data:{itemId, movementId, quantityBefore, quantityAfter, added}}` |
| 5 | `setup:movements` | `itemId` (number) | `{ok:true, data:{item, movements[], movementSum}}` |
| 6 | `sale:submit` | `{accessoryId, quantity, paymentMethod}` | `{ok:true, data:{duplicate, invoiceNumber, saleId, itemId, quantity, unitPrice, unitPriceText, total, totalText, stockBefore, stockAfter, drawerBefore, drawerBeforeText, drawerAfter, drawerAfterText, walletId, cashEntryId}}` |
| 7 | `return:lookup` | `{invoiceNumber}` | `{ok:true, data:{saleId, invoiceNumber, accessoryName, stock, totalQty, returnedQty, openQty, unitPrice, unitPriceText, paidTotal, paidText, alreadyRefunded, refundedText, maxRefund, maxRefundText, drawerBalance, drawerText, status, canReturn}}` |
| 8 | `return:submit` | `{invoiceNumber, quantity, refundAmount}` | `{ok:true, data:{returnInvoiceNumber, invoiceNumber, accessoryName, quantity, totalQuantity, returnedQuantity, availableAfter, refundAmount, refundText, returnFee, feeText, stockBefore, stockAfter, drawerBefore, drawerBeforeText, drawerAfter, drawerAfterText, status, walletId}}` |
| 9 | `ledger:day` | `{date?}` (`YYYY-MM-DD`, default today in the database's own clock) | `{ok:true, data:{date, rows[{id,kind,kindLabel,amount,amountText,ref,note,walletId,walletName,walletType,at}], totals{count,in,inText,out,outText,net,netText,summary}}}` |

Every channel answers `{ok:false, error:{code, message, details}}` on failure — the same shape `db:status` already used, so the renderer has one error path.

The list is not a comment: `CHANNELS` in `src/main/ipc.js` is the single source, `registerIpc` registers from it, and `preload.js` mirrors the same nine names. t32 fails if a channel the test invokes is not registered.

---

## 4. Does any number on screen come from the renderer?

**No.** Not one. Every number is a backend field, formatted in the main process by `src/main/presenter.js`. The renderer's only literal contributions are `—`, the tab labels, and the `[code] message` frame it puts around the backend's own error text.

The full chain, screen by screen:

| screen | on screen | field the renderer assigns | where the number is made |
|---|---|---|---|
| البيع | `ACC-000001` | `sale.invoiceNumber` | `SliceBackend._nextInvoiceNumber()` |
| البيع | `3` | `sale.quantity` | echo of the validated intent |
| البيع | `40.00` | `sale.unitPriceText` | `presenter.sale` ← `accessories.sale_price` |
| البيع | `120.00` | `sale.totalText` | `roundMoney(qty × price, dp)` inside `createSale` |
| البيع | `15` / `12` | `sale.stockBefore` / `stockAfter` | `createSale` |
| البيع | `0.00` / `120.00` | `sale.drawerBeforeText` / `drawerAfterText` | `walletBalance()` read before and after the insert |
| المرتجع | `3` / `1` / `2` | `lookup.totalQty` / `returnedQty` / `openQty` | `ReturnBackend.findSaleByInvoice()` |
| المرتجع | `120.00` مدفوع | `lookup.paidText` | `paid_amount \|\| total_price` |
| المرتجع | `120.00` سقف | `lookup.maxRefundText` | `min(roundMoney(unit × open), paid − refunded)` |
| المرتجع | `RET-000001` | `ret.returnInvoiceNumber` | `ReturnBackend._nextReturnInvoiceNumber()` |
| المرتجع | `40.00` / `0.00` | `ret.refundText` / `feeText` | `createReturn` |
| المرتجع | `12` / `13` | `ret.stockBefore` / `stockAfter` | `createReturn` |
| المرتجع | `120.00` / `80.00` | `ret.drawerBeforeText` / `drawerAfterText` | `walletBalance()` |
| الدفتر | `120.00` / `40.00` | `rows[].amountText` | `cash_ledger.amount` |
| الدفتر | `الخزنة النقدية` | `rows[].walletName` | `payment_wallets.name` |
| الدفتر | `80.00` | `totals.netText` | `dayLedger()` |

Two consequences worth naming. The sale screen has **no price input** — the price is the catalogue price, read in `createSale`. And the return screen **cannot type a refund cap**: it shows the backend's `maxRefundText` and passes the typed amount through, where `pickRefund` clamps it.

---

## 5. t31 — the gate, and proof it bites

`codeOnly()` strips comments, string literals and template *text*, while keeping `${...}` expressions as code — otherwise a multiplication inside a substitution would be invisible. Seven rules run over what is left:

| rule | rejected |
|---|---|
| `**` | exponentiation |
| `*` `/` `%` | multiplication, division, modulo |
| `++` `--` | increment / decrement |
| `(?<=[\w$)\]])\s*[+\-]\s*(?=[\w$.(\[])` | binary `+` or `-` between two operands |
| `toFixed` `toPrecision` `parseFloat` `parseInt` `Math` `Number` `valueAsNumber` `reduce` | numeric coercion or rounding |
| `require` `process` `Buffer` `globalThis` | Node access |
| `ipcRenderer` | direct IPC |

The test does not trust the scanner: it runs it over two clean samples that must pass and two dirty samples that must fail before it is applied to the real files. A scanner that sees nothing would fail its own self-test.

It bites. Inserting one multiplication into `renderer.js` and running the suite:

```
not ok 1 - t31 — الواجهة لا تحسب مالًا ولا مخزونًا: الفحص الساكن يرفض الحساب
  error: |-
    حساب في الريندرر:
    renderer.js:148 — ضرب أو قسمة أو باقي — $('sale-r-total').textContent = String(d.total * d.quantity);
```

The line and the reason, pointing at the real file. Restored, the suite is green again.

---

## 6. Screens

Driven by `--capture-steps` against the real window, one sale and one return, no DOM poking beyond filling inputs and submitting forms. Values the harness read back off the screen:

```json
{
  "item": "أُنشئ الصنف #1 «كابل شحن Type-C» · البيع 40 · الكمية 10",
  "stockIn": "حركة #2 — أُضيف 5 · قبل 10 · بعد 15",
  "sale": {
    "invoice": "ACC-000001",
    "total": "120.00",
    "stockBefore": "15",
    "stockAfter": "12",
    "drawerBefore": "0.00",
    "drawerAfter": "120.00"
  },
  "open": {
    "openQty": "3",
    "maxRefund": "120.00",
    "drawer": "120.00"
  },
  "ret": {
    "invoice": "RET-000001",
    "refund": "40.00",
    "fee": "0.00",
    "stockBefore": "12",
    "stockAfter": "13",
    "drawerBefore": "120.00",
    "drawerAfter": "80.00"
  },
  "ledger": {
    "net": "80.00",
    "summary": "داخل 120.00 · خارج 40.00 · الصافي 80.00 · 2 قيد"
  }
}
```

One path per line:

D:\elos-app\artifacts\phase5\step1-setup.png
D:\elos-app\artifacts\phase5\step2-sale-empty.png
D:\elos-app\artifacts\phase5\step3-sale.png
D:\elos-app\artifacts\phase5\step4-return-open.png
D:\elos-app\artifacts\phase5\step5-return.png
D:\elos-app\artifacts\phase5\step6-ledger.png

`step1` is the preparation screen (item + stock-in), because a sale needs an accessory to exist. `step2` is the empty sale form. `step3` is the invoice after the sale. `step4` is the return screen after opening `ACC-000001`. `step5` is the return notice. `step6` is the ledger.

---

## 7. Files changed

```
 M .gitignore
 M src/backend/returns.js
 M src/backend/slice.js
 M src/backend/wallets.js
 M src/main/main.js
 M src/preload/preload.js
 M src/renderer/index.html
 M src/renderer/renderer.js
 M src/renderer/styles.css
 M tests/run.js
?? PHASE-5-REPORT.md
?? artifacts/phase5/
?? src/backend/ledger.js
?? src/main/ipc.js
?? src/main/presenter.js
?? tests/ui.test.js

src/backend/returns.js   |  88 +++++++--
 src/backend/slice.js     |   8 +-
 src/backend/wallets.js   |  21 ++
 src/main/main.js         | 158 ++++++++-------
 src/preload/preload.js   |  48 +++--
 src/renderer/index.html  | 191 +++++++++++++-----
 src/renderer/renderer.js | 493 ++++++++++++++++++++++++++++++-----------------
 src/renderer/styles.css  |   1 +
 tests/run.js             |   3 +
 9 files changed, 693 insertions(+), 318 deletions(-)
```

New: `src/backend/ledger.js`, `src/main/ipc.js`, `src/main/presenter.js`, `tests/ui.test.js`.

Two layout corrections, and I want them on the record because they are the closest thing to styling in here:

1. `body { align-content: start }` in `styles.css`. The grid tracks were stretching to fill the viewport, which pushed the card down the page whenever the screen was short — the sale screen floated ~250px below the tab bar. One line; no colours, no fonts, no spacing touched.
2. The ledger summary was one 26px line and it clipped at both edges. It is now the net as a big number and the breakdown as a small line under it — same text, split across two elements that already existed in the stylesheet.

The phase-3 walkthrough tab became `التحضير`: item, stock-in, movements, drawer. Its sale form is gone, because it was a second write path into `accessory_movements` and a screen that computed `qty × price` in the renderer. That is the only phase-3 UI I removed.

---

## 8. Open questions

1. **The ledger shows the day, not a range.** `dayLedger` filters `date(created_at) = ?` and defaults to `date('now','localtime')` — the database's clock, not the browser's. Is "today" the right default, or should the screen open on the last day that has rows (a shop closed overnight would open on an empty ledger)?

2. **A return can still be paid out of a drawer the cashier cannot see.** The return screen shows `drawerText` before submitting, and the backend rejects a short drawer. But the screen shows the drawer for the *sale's* wallet, while `return:submit` re-resolves it. If someone moves money between opening the invoice and submitting, the rejection message is the only warning. Acceptable?

3. **`return:submit` resolves the invoice number a second time.** The lookup and the write are two calls, so the screen can be looking at stale `openQty` while the backend returns a different result. Today the backend wins and the screen re-renders from its answer. Should the screen send `saleId` instead of `invoiceNumber` to close that gap, at the cost of exposing an internal id?

4. **The sale screen has no price override.** Phase 3 let you type a unit price; the real screen takes the catalogue price only. Discounts are not in scope, but if they arrive, they need a channel that accepts a price — and that is the moment the "sends nothing derived" rule needs a second look.

5. **t34 needs a display.** It launches Electron and captures a real window, so `npm test` now opens a window for ~12 seconds and fails on a headless box. The alternative is to gate it behind an env var and lose the screenshots from the build. Which do you want?
