'use strict';

/**
 * 🧾 بانِي إيصال حراري عربي RTL (كود مملوك) + بايتات أمر درج الكاش.
 *
 * الإيصال HTML بعرض الورق الفعلي (58/80مم) يُطبع عبر print:silent
 * أو يُصدَّر PDF عبر print:pdf — نفس المستند للطابعة الافتراضية
 * والفيزيائية. كل نصوص العميل/المنتج مُهرَّبة، والمجاميع تُحسب هنا
 * من السطور (لا تُقبل من المنادي) فلا إيصال بمجموع مخالف لسطوره.
 */

const PAPER = { '58': { widthMm: 58, bodyMm: 48, fontPx: 12 }, '80': { widthMm: 80, bodyMm: 72, fontPx: 13 } };

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const money = (v) => (Math.round(Number(v || 0) * 100) / 100)
  .toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

class ReceiptError extends Error {
  constructor(message) { super(message); this.name = 'ReceiptError'; this.code = 'E_RECEIPT'; }
}

/**
 * @param {object} p {shop:{name,phone,address}, invoice:{number,date,customer},
 *   lines:[{title,qty,unit_price}], discount?, paid?, paperWidth?, footer?}
 * @returns {{html:string, subtotal:number, discount:number, total:number,
 *   paid:number, change:number, paperWidth:string}}
 */
function buildReceiptHtml(p = {}) {
  const paperWidth = String(p.paperWidth || '80');
  if (!PAPER[paperWidth]) throw new ReceiptError('عرض الورق يجب أن يكون 58 أو 80');
  const paper = PAPER[paperWidth];
  if (!Array.isArray(p.lines) || !p.lines.length) throw new ReceiptError('الإيصال بلا سطور');
  if (p.lines.length > 200) throw new ReceiptError('سطور الإيصال أكثر من الحد');
  let subtotal = 0;
  const rows = p.lines.map((l) => {
    const qty = Number(l && l.qty);
    const unit = Number(l && l.unit_price);
    const title = String((l && l.title) || '').trim();
    if (!title || !Number.isFinite(qty) || qty <= 0 || qty > 10000
      || !Number.isFinite(unit) || unit < 0 || unit > 100000000) {
      throw new ReceiptError('سطر إيصال غير صحيح');
    }
    const lineTotal = Math.round(qty * unit * 100) / 100;
    subtotal += lineTotal;
    return `<tr><td class="t">${esc(title)}</td><td>${esc(qty)}</td>`
      + `<td>${money(unit)}</td><td>${money(lineTotal)}</td></tr>`;
  }).join('');
  subtotal = Math.round(subtotal * 100) / 100;
  const discount = Math.max(0, Math.min(subtotal, Number(p.discount) || 0));
  const total = Math.round((subtotal - discount) * 100) / 100;
  const paid = Math.max(0, Number(p.paid) || 0);
  const change = Math.round(Math.max(0, paid - total) * 100) / 100;
  const shop = p.shop || {}; const inv = p.invoice || {};
  const html = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">'
    + `<style>@page{size:${paper.widthMm}mm auto;margin:0}`
    + `body{font-family:Tajawal,Arial,sans-serif;width:${paper.bodyMm}mm;margin:0 auto;`
    + `font-size:${paper.fontPx}px;color:#000}h1{font-size:${paper.fontPx + 5}px;text-align:center;margin:4px 0}`
    + '.c{text-align:center}.muted{color:#444}table{width:100%;border-collapse:collapse}'
    + 'td,th{padding:2px 1px;text-align:left}td.t,th.t{text-align:right}'
    + '.tot{border-top:1px dashed #000;margin-top:6px;padding-top:4px}'
    + '.row{display:flex;justify-content:space-between}.big{font-weight:800;font-size:1.15em}'
    + '</style></head><body>'
    + `<h1>${esc(shop.name || 'تيمو')}</h1>`
    + (shop.address ? `<div class="c muted">${esc(shop.address)}</div>` : '')
    + (shop.phone ? `<div class="c muted" dir="ltr">${esc(shop.phone)}</div>` : '')
    + `<div class="row"><span>فاتورة: ${esc(inv.number || '')}</span><span>${esc(inv.date || '')}</span></div>`
    + (inv.customer ? `<div>العميل: ${esc(inv.customer)}</div>` : '')
    + '<table><thead><tr><th class="t">الصنف</th><th>كمية</th><th>سعر</th><th>إجمالي</th></tr></thead>'
    + `<tbody>${rows}</tbody></table>`
    + '<div class="tot">'
    + `<div class="row"><span>المجموع</span><span>${money(subtotal)} ج.م</span></div>`
    + (discount ? `<div class="row"><span>خصم</span><span>-${money(discount)} ج.م</span></div>` : '')
    + `<div class="row big"><span>الإجمالي</span><span>${money(total)} ج.م</span></div>`
    + (paid ? `<div class="row"><span>مدفوع</span><span>${money(paid)} ج.م</span></div>`
      + `<div class="row"><span>الباقي</span><span>${money(change)} ج.م</span></div>` : '')
    + '</div>'
    + `<div class="c muted">${esc(p.footer || 'شكرًا لتعاملكم معنا')}</div>`
    + '</body></html>';
  return { html, subtotal, discount, total, paid, change, paperWidth };
}

/**
 * بايتات ESC/POS لفتح الدرج: pin2 = ESC p 0 25 250،
 * pin5 = ESC p 1 25 250، both = الاثنان، long نبضة أطول،
 * dle = DLE DC4، ascii صيغة الأحرف لبعض الطابعات. custom: قائمة
 * بايتات عشرية/هيكس مفصولة بمسافات أو فواصل (كما في الإعدادات).
 * مصدر واحد: print.js يستوردها ويعيد تصديرها (exec-lan + store).
 */
function drawerCommandBytes(command, custom) {
  const escP = (m, t1 = 25, t2 = 250) => [0x1b, 0x70, m, t1, t2];
  const pin2 = escP(0);
  const pin5 = escP(1);
  const cmd = String(command || 'both').toLowerCase();
  if (cmd === 'pin2' || cmd === 'drawer1' || cmd === '1') return Buffer.from(pin2);
  if (cmd === 'pin5' || cmd === 'drawer2' || cmd === '2') return Buffer.from(pin5);
  if (cmd === 'both' || cmd === '') return Buffer.from([...pin2, ...pin5]);
  if (cmd === 'long') return Buffer.from([...escP(0, 100, 250), ...escP(1, 100, 250)]);
  if (cmd === 'dle') return Buffer.from([0x10, 0x14, 0x01, 0x00, 0x01, 0x10, 0x14, 0x01, 0x01, 0x01]);
  if (cmd === 'ascii') return Buffer.from([...escP(0x30, 55, 121), ...escP(0x31, 55, 121)]);
  if (cmd === 'custom') {
    const parts = String(custom || '').split(/[\s,;]+/).filter(Boolean);
    if (!parts.length || parts.length > 64) throw new ReceiptError('أمر الدرج المخصص فارغ أو أطول من الحد');
    const bytes = parts.map((part) => {
      const n = /^0x[0-9a-f]+$/i.test(part) ? parseInt(part, 16)
        : /[a-f]/i.test(part) ? parseInt(part, 16) : Number(part);
      if (!Number.isInteger(n) || n < 0 || n > 255) throw new ReceiptError(`بايت غير صحيح في أمر الدرج: ${part}`);
      return n;
    });
    return Buffer.from(bytes);
  }
  throw new ReceiptError('أمر درج غير معروف');
}
module.exports = { buildReceiptHtml, drawerCommandBytes, ReceiptError, PAPER };
