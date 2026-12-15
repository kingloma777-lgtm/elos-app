// ═══════════════════════════════════════════════════════════════════════════
// renderer/pos-held-core.js — دوال نقية للوحة الفواتير المعلّقة (P4 — T2)
// ───────────────────────────────────────────────────────────────────────────
// التصميم: docs/v5/P4-held-invoices-design.md (§8 إحلال localStorage، §9 اللوحة،
// §11 قفل الشفت، §14 الـ QR، §23 عقد الراوتات).
//
// كل اللي هنا من غير DOM ولا fetch — عشان يتختبر في jest (tests/pos-held-core.test.js).
// الواجهة نفسها في renderer/pos-held.js وبتنادي الدوال دي.
//
// ⚠️ معادلة المطابقة لازم تفضل زي prepareCheckout في db/held-invoices.js بالظبط:
//    صافي الفاتورة = Σ(unit_price × qty − discount) − global_discount
//    صافي السلة    = Σ(سعر السطر − خصمه الكامل «سطر + نصيبه من الخصم العام»)
//    أي فرق > 0.01 لكل سطر = held_items_mismatch من الراوت.
// ═══════════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PosHeldCore = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const EPS = 0.005;
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

  // ───────────────────────────── QR (§14) ─────────────────────────────
  // ELOSH1:<branch_id>:<qr_token> — الـ token = 10 حروف base32 (من غير 0/O/1/I)
  const QR_RE = /^ELOSH1:(\d+):([A-Z0-9]{4,32})$/i;
  function parseHeldQr(text) {
    const m = QR_RE.exec(String(text == null ? '' : text).trim());
    if (!m) return null;
    return { branchId: Number(m[1]), token: m[2].toUpperCase() };
  }

  // الأرقام الهندي/الفارسي → لاتيني (التليفون بيتكتب بأي شكل)
  function latinDigits(s) {
    return String(s == null ? '' : s)
      .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06F0));
  }
  const digitsOnly = (s) => latinDigits(s).replace(/\D+/g, '');

  // ───────────────────────────── السلة → سطور ─────────────────────────────
  function cartItemKind(item) {
    if (!item) return 'device';
    if (item.type === 'accessory' || item.isAccessory) return 'accessory';
    if (item.type === 'repair_part') return 'repair_part';
    return 'device';
  }

  /** قطاعي/جملة للسطر: جملة بس لو الوضع جملة والصنف ليه سعر جملة فعلاً (السيرفر بيرفض جملة فاضية) */
  function priceModeOf(item, posPriceMode) {
    return posPriceMode === 'wholesale' && num(item && item.wholesalePrice) > 0 ? 'wholesale' : 'retail';
  }

  function unitPriceOf(item) {
    const kind = cartItemKind(item);
    if (kind === 'device') return r2(item.price);
    const qty = num(item.qty, 1) || 1;
    return r2(item.unitPrice != null ? item.unitPrice : num(item.price) / qty);
  }

  /** الحقول اللي buildDeviceCartItem مابيرجّعهاش من الجهاز (التصميم §8) */
  function cartExtraOf(item) {
    const x = {};
    if (Array.isArray(item.accessories) && item.accessories.length) x.accessories = item.accessories;
    if (item.discountReason) x.discountReason = String(item.discountReason);
    if (item.notes) x.notes = String(item.notes);
    if (item.priceOverridden) x.priceOverridden = true;
    if (item.qtyGroup) x.qtyGroup = item.qtyGroup;
    if (item.skuModel) x.skuModel = item.skuModel;
    return Object.keys(x).length ? x : null;
  }

  /** سطر سلة → سطر فاتورة معلّقة (صيغة القسم 7 + unit_price للديسكتوب) */
  function cartItemToHeldLine(item, posPriceMode) {
    const kind = cartItemKind(item);
    const qty = kind === 'device' ? 1 : Math.max(1, Math.round(num(item.qty, 1)));
    const line = {
      kind,
      item_id: Number(item.id),
      qty,
      price_mode: priceModeOf(item, posPriceMode),
      unit_price: unitPriceOf(item),
      discount: r2(Math.max(0, num(item.discount))),
      label: String(item.label || item.model || item.name || '').slice(0, 200) || undefined,
    };
    const extra = cartExtraOf(item);
    if (extra) line.cart_extra = extra;
    return line;
  }

  /** body الـ POST held-invoices لتعليق F4 من الديسكتوب */
  function cartToHoldPayload(cart, o) {
    o = o || {};
    const lines = (Array.isArray(cart) ? cart : []).map((it) => cartItemToHeldLine(it, o.priceMode));
    const p = {
      source: 'desktop',
      lines,
      customer: { name: o.customerName || null, phone: o.customerPhone || null },
      global_discount: 0, // خانات الخصم العام في مودال الدفع — مش في السلة وقت F4
      suggested_payment: Array.isArray(o.paymentMethods) && o.paymentMethods.length ? o.paymentMethods : null,
    };
    if (o.clientId) p.customer.client_id = Number(o.clientId);
    if (o.sellerEmployeeId) p.seller_employee_id = Number(o.sellerEmployeeId);
    if (o.notes) p.notes = String(o.notes);
    return p;
  }

  // ───────────────────────────── نقل localStorage (§8) ─────────────────────────────
  const LEGACY_KEY = 'pos_held_invoices';
  const LEGACY_DONE_KEY = 'pos_held_invoices_migrated_at';

  function readLegacyHolds(storage) {
    try {
      const raw = storage && storage.getItem(LEGACY_KEY);
      if (!raw) return [];
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list.filter((x) => x && Array.isArray(x.cart) && x.cart.length) : [];
    } catch (_) {
      return [];
    }
  }

  /**
   * localStorage القديم → body الـ legacy-import. السطور بتتبني هنا (مش في السيرفر)
   * لأن سلة الإكسسوار القديمة فيها price = الإجمالي و unitPrice (camelCase) — الـ
   * fallback بتاع السيرفر كان هياخد الإجمالي كسعر وحدة لو الكمية > 1.
   */
  function legacyToImportPayload(list, posPriceMode) {
    const invoices = [];
    for (const inv of Array.isArray(list) ? list : []) {
      if (!inv || !Array.isArray(inv.cart) || !inv.cart.length) continue;
      const lines = inv.cart
        .filter((it) => it && Number(it.id) > 0)
        .map((it) => cartItemToHeldLine(it, it.isWholesale || it.is_wholesale ? 'wholesale' : posPriceMode));
      if (!lines.length) continue;
      invoices.push({
        id: inv.id != null ? inv.id : null,
        customerName: inv.customerName || null,
        customerPhone: inv.customerPhone || null,
        paymentMethods: Array.isArray(inv.paymentMethods) && inv.paymentMethods.length ? inv.paymentMethods : null,
        timestamp: inv.timestamp || null,
        lines,
      });
    }
    return { invoices };
  }

  // ───────────────────────────── سطور → السلة (§9 «سحب للسلة») ─────────────────────────────
  /** توزيع مبلغ على أوزان — بالقرش، والباقي على آخر سطر (المجموع = المبلغ بالظبط) */
  function allocate(total, weights) {
    const t = r2(total);
    const w = (weights || []).map((x) => Math.max(0, num(x)));
    const sumW = w.reduce((s, x) => s + x, 0);
    if (!w.length) return [];
    if (!(t > 0) || !(sumW > 0)) return w.map(() => 0);
    const out = [];
    let acc = 0;
    for (let i = 0; i < w.length; i++) {
      if (i === w.length - 1) { out.push(r2(t - acc)); break; }
      const s = r2(t * w[i] / sumW);
      out.push(s); acc = r2(acc + s);
    }
    return out;
  }

  const liveLines = (lines) => (Array.isArray(lines) ? lines : []).filter((l) => l && !l.dropped_at);

  function parseExtra(l) {
    if (!l || l.cart_extra == null || l.cart_extra === '') return {};
    if (typeof l.cart_extra === 'object') return l.cart_extra;
    try { const x = JSON.parse(l.cart_extra); return x && typeof x === 'object' ? x : {}; } catch (_) { return {}; }
  }

  /**
   * سطر فاتورة معلّقة → عنصر سلة. السعر = سعر التعليق (قرار 6)، والخصم العام
   * للفاتورة (لو فيه — طلبات الموبايل) بيتطوي في خصم السطر عشان السلة تفضل
   * من غير خصم عام وصافيها = صافي الفاتورة.
   * @param ctx { buildDevice(device) → cartItem, number, share }
   */
  function holdLineToCartItem(l, ctx) {
    ctx = ctx || {};
    const extra = parseExtra(l);
    const item = l.item || {};
    const unit = r2(l.unit_price);
    const qty = l.kind === 'device' ? 1 : Math.max(1, num(l.qty, 1));
    const discount = r2(num(l.discount) + num(ctx.share));
    const reason = extra.discountReason || (discount > 0 && ctx.number ? `فاتورة ${ctx.number}` : '');
    const common = {
      heldLineNo: Number(l.line_no),
      heldPriceChanged: !!l.price_changed,
      heldCurrentBase: l.current_base_price != null ? Number(l.current_base_price) : null,
      heldBasePrice: num(l.base_price),
      heldPriceMode: l.price_mode === 'wholesale' ? 'wholesale' : 'retail',
    };
    if (l.kind === 'device') {
      const dev = Object.assign({ id: Number(l.item_id), model: l.label, imei1: l.imei1 }, item);
      const base = typeof ctx.buildDevice === 'function' ? ctx.buildDevice(dev) : { id: Number(l.item_id), label: l.label };
      const ref = common.heldPriceMode === 'wholesale' ? num(base.wholesalePrice) : num(base.retailPrice);
      return Object.assign(base, common, {
        id: Number(l.item_id),
        ask: unit,
        price: unit,
        discount,
        discountReason: reason,
        priceOverridden: !!extra.priceOverridden || Math.abs(unit - ref) > EPS,
        notes: extra.notes || l.notes || '',
        accessories: Array.isArray(extra.accessories) ? extra.accessories : [],
      }, extra.qtyGroup ? { qtyGroup: extra.qtyGroup } : {}, extra.skuModel ? { skuModel: extra.skuModel } : {});
    }
    const isAcc = l.kind === 'accessory';
    const retail = isAcc ? num(item.sell_price || item.sale_price) : num(item.sell_price);
    const wholesale = num(item.wholesale_price);
    const ref = common.heldPriceMode === 'wholesale' ? wholesale : retail;
    const unitCost = isAcc ? num(item.purchase_price || item.cost_price) : num(item.unit_cost);
    const stock = isAcc ? num(item.quantity, qty) : num(item.qty != null ? item.qty : item.quantity, qty) - num(item.reserved_qty);
    return Object.assign({
      id: Number(l.item_id),
      type: isAcc ? 'accessory' : 'repair_part',
      label: l.label || item.name || '',
      category: item.category,
      ask: unit,
      price: r2(unit * qty),
      retailPrice: retail,
      wholesalePrice: wholesale,
      priceOverridden: !!extra.priceOverridden || Math.abs(unit - ref) > EPS,
      cost: r2(unitCost * qty),
      qty,
      unitPrice: unit,
      unitCost,
      // الكمية دي محجوزة للفاتورة دي أصلاً — مانقلّلش الحد الأقصى تحت الكمية نفسها
      maxStock: Math.max(qty, stock),
      discount,
      discountReason: reason,
      notes: extra.notes || l.notes || '',
    }, isAcc ? {} : { sku: item.sku }, common);
  }

  /** تفاصيل الفاتورة (GET held-invoices/:id) → {items, priceMode, priceChanged[]} */
  function holdToCart(detail, ctx) {
    const h = (detail && detail.held) || {};
    const lines = liveLines(detail && detail.lines);
    const gross = lines.map((l) => num(l.unit_price) * num(l.qty, 1));
    const shares = allocate(num(h.global_discount), gross);
    const items = lines.map((l, i) => holdLineToCartItem(l, Object.assign({}, ctx, { number: h.number, share: shares[i] })));
    const allWholesale = lines.length > 0 && lines.every((l) => l.price_mode === 'wholesale');
    return {
      items,
      priceMode: allWholesale ? 'wholesale' : 'retail',
      priceChanged: lines.filter((l) => l.price_changed).map((l) => ({
        line_no: l.line_no, label: l.label, from: num(l.base_price), to: num(l.current_base_price),
      })),
    };
  }

  // ───────────────────────────── مزامنة تعديلات الكاشير قبل الدفع ─────────────────────────────
  /**
   * cartLines: [{ key, heldLineNo, kind, item_id, qty, unit_price, discount (السطر + نصيبه من الخصم العام), label, price_mode, cart_extra }]
   * hold:      { global_discount, lines: [سطور الفاتورة الحية] }
   * → { patches:[{line_no, unit_price?, discount}], drops:[{line_no, reason}], adds:[{key, line}], errors:[] }
   * التعديلات بتتبعت للراوتات (PATCH/POST lines) **قبل** pos-checkout — عشان كل تعديل يتسجّل event
   * والراوت يفحص حد الخصم بتاع الكاشير؛ pos-checkout بيرفض أي سلة مختلفة عن الفاتورة.
   */
  function planHeldSync(cartLines, hold) {
    const out = { patches: [], drops: [], adds: [], errors: [] };
    const held = liveLines(hold && hold.lines);
    const byNo = new Map(held.map((l) => [Number(l.line_no), l]));
    const used = new Set();
    const finals = []; // {cl, line|null}

    for (const cl of Array.isArray(cartLines) ? cartLines : []) {
      const l = cl.heldLineNo != null ? byNo.get(Number(cl.heldLineNo)) : null;
      if (l && !used.has(Number(l.line_no)) && l.kind === cl.kind && Number(l.item_id) === Number(cl.item_id)) {
        used.add(Number(l.line_no));
        if (Math.abs(num(l.qty, 1) - num(cl.qty, 1)) > 1e-9) {
          // الراوت مابيغيّرش الكمية — نشيل السطر ونضيف واحد جديد بالكمية الجديدة
          out.drops.push({ line_no: Number(l.line_no), reason: 'qty_changed' });
          finals.push({ cl, line: null });
        } else {
          finals.push({ cl, line: l });
        }
      } else {
        finals.push({ cl, line: null });
      }
    }
    for (const l of held) {
      if (!used.has(Number(l.line_no))) out.drops.push({ line_no: Number(l.line_no), reason: 'removed_from_cart' });
    }

    const shares = allocate(num(hold && hold.global_discount), finals.map((f) => num(f.cl.unit_price) * num(f.cl.qty, 1)));
    finals.forEach((f, i) => {
      const cl = f.cl;
      const unit = r2(cl.unit_price);
      let disc = r2(num(cl.discount) - shares[i]);
      if (disc < -EPS) {
        out.errors.push({ code: 'global_discount_reduced', key: cl.key, label: cl.label });
        disc = 0;
      }
      disc = Math.max(0, disc);
      if (f.line) {
        const priceChanged = Math.abs(unit - num(f.line.unit_price)) > EPS;
        const discChanged = Math.abs(disc - num(f.line.discount)) > EPS;
        if (priceChanged || discChanged) {
          const p = { line_no: Number(f.line.line_no), discount: disc };
          if (priceChanged) p.unit_price = unit;
          out.patches.push(p);
        }
      } else {
        const line = { kind: cl.kind, item_id: Number(cl.item_id), qty: cl.kind === 'device' ? 1 : num(cl.qty, 1),
          price_mode: cl.price_mode || 'retail', unit_price: unit, discount: disc };
        if (cl.label) line.label = cl.label;
        if (cl.cart_extra) line.cart_extra = cl.cart_extra;
        out.adds.push({ key: cl.key, line });
      }
    });
    return out;
  }

  /**
   * السلة → صيغة planHeldSync. globalShare(item) = نصيب العنصر من الخصم العام لمودال الدفع
   * (calculateItemGlobalDiscount في checkout) — بيتحسب في خصم السطر زي ما pos-checkout بيستقبله.
   */
  function cartLinesForSync(items, globalShare, posPriceMode) {
    return (Array.isArray(items) ? items : []).map((it, i) => {
      const kind = cartItemKind(it);
      return {
        key: i, heldLineNo: it.heldLineNo != null ? Number(it.heldLineNo) : null, kind, item_id: Number(it.id),
        qty: kind === 'device' ? 1 : num(it.qty, 1) || 1,
        unit_price: unitPriceOf(it),
        discount: r2(num(it.discount) + num(typeof globalShare === 'function' ? globalShare(it) : 0)),
        label: it.label, price_mode: it.heldPriceMode || priceModeOf(it, posPriceMode), cart_extra: cartExtraOf(it),
      };
    });
  }

  /**
   * تنفيذ الخطة على الراوتات بالترتيب: drop ثم patch ثم add (الـ drop الأول عشان
   * الكمية المحجوزة تتفك قبل ما السطر الجديد بنفس الصنف يتحجز).
   * apiFn(path, {method, body}) → JSON أو بيرمي. items = عناصر السلة (بنكتب فيها heldLineNo للسطور الجديدة).
   */
  async function applyHeldSync(apiFn, heldId, plan, items) {
    for (const d of plan.drops) {
      await apiFn(`held-invoices/${heldId}/lines/${d.line_no}`, { method: 'POST', body: { drop: true, reason: d.reason } });
    }
    for (const p of plan.patches) {
      const body = { discount: p.discount };
      if (p.unit_price != null) body.unit_price = p.unit_price;
      await apiFn(`held-invoices/${heldId}/lines/${p.line_no}`, { method: 'POST', body });
    }
    for (const add of plan.adds) {
      const r = await apiFn(`held-invoices/${heldId}/lines`, { method: 'POST', body: add.line });
      const item = Array.isArray(items) ? items[add.key] : null;
      if (item && r && r.line) item.heldLineNo = Number(r.line.line_no);
    }
    return plan.drops.length + plan.patches.length + plan.adds.length;
  }

  /** نفس حساب prepareCheckout — للتشخيص قبل ما نبعت (بيرجّع الفرق بالجنيه) */
  function holdNet(hold) {
    const lines = liveLines(hold && hold.lines);
    return r2(lines.reduce((s, l) => s + num(l.unit_price) * num(l.qty, 1) - num(l.discount), 0) - num(hold && hold.global_discount));
  }
  function cartNet(cartLines) {
    return r2((cartLines || []).reduce((s, c) => s + num(c.unit_price) * num(c.qty, 1) - num(c.discount), 0));
  }

  // ───────────────────────────── اللوحة: التبويبات والبحث (قرار 9) ─────────────────────────────
  const TABS = ['mine', 'sellers', 'purchase'];
  /** بتاعتي = تعليق ديسكتوب أو اللي أنا ساحبه؛ من البائعين = موبايل؛ شراء = kind purchase */
  function tabOf(row, meUserId) {
    if (!row) return 'mine';
    if (row.kind === 'purchase') return 'purchase';
    if (row.source === 'mobile') {
      if (row.status === 'claimed' && meUserId != null && Number(row.claimed_by_user_id) === Number(meUserId)) return 'mine';
      return 'sellers';
    }
    return 'mine';
  }

  function matchesQuery(row, q) {
    const raw = String(q == null ? '' : q).trim();
    if (!raw) return true;
    const qr = parseHeldQr(raw);
    if (qr) return String(row.qr_token || '').toUpperCase() === qr.token;
    const t = latinDigits(raw).toLowerCase();
    const hay = [row.number, row.seller_employee_name, row.customer_name, row.claimed_by_name, row.invoice_number]
      .filter(Boolean).map((s) => latinDigits(s).toLowerCase());
    if (hay.some((s) => s.includes(t))) return true;
    // «42» بيلاقي H-0042
    if (/^\d{1,6}$/.test(t) && row.number && Number(digitsOnly(row.number)) === Number(t)) return true;
    const d = digitsOnly(raw);
    if (d.length >= 3 && digitsOnly(row.customer_phone).includes(d)) return true;
    if (String(row.qr_token || '').toUpperCase() === raw.toUpperCase()) return true;
    return false;
  }

  /** فلترة اللوحة. البحث بيدوّر في التبويب الحالي؛ الـ QR بيدوّر في الكل */
  function filterHolds(rows, o) {
    o = o || {};
    const list = Array.isArray(rows) ? rows : [];
    const q = String(o.query || '').trim();
    const qr = parseHeldQr(q);
    return list.filter((r) => {
      if (!qr && o.tab && o.tab !== 'all' && tabOf(r, o.meUserId) !== o.tab) return false;
      return matchesQuery(r, q);
    });
  }

  function tabCounts(rows, meUserId) {
    const c = { mine: 0, sellers: 0, purchase: 0 };
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r.status !== 'open' && r.status !== 'claimed') continue;
      c[tabOf(r, meUserId)]++;
    }
    return c;
  }

  /** البادج = المفتوح في فرعي (بيع open + شراء مفتوح) */
  function badgeCount(counts) {
    if (!counts) return 0;
    return num(counts.open) + num(counts.purchase);
  }

  /** فواتير موبايل جديدة من آخر مرة (للصوت/الهزّة) — أول تحميل مابيرنّش */
  function detectNewMobile(rows, lastSeenId) {
    const mob = (Array.isArray(rows) ? rows : []).filter((r) => r.source === 'mobile' && (r.status === 'open' || r.status === 'claimed'));
    const maxId = mob.reduce((m, r) => Math.max(m, Number(r.id) || 0), Number(lastSeenId) || 0);
    if (lastSeenId == null) return { fresh: [], maxId };
    return { fresh: mob.filter((r) => Number(r.id) > Number(lastSeenId)), maxId };
  }

  // ───────────────────────────── الوقت ─────────────────────────────
  function parseStamp(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || ''));
    if (!m) return NaN;
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
  }
  /** «1:48» للباقي — '' لو مابتنتهيش، 'انتهت' لو عدّت */
  function fmtRemaining(expiresAt, nowMs) {
    if (!expiresAt) return '';
    const t = parseStamp(expiresAt);
    if (!Number.isFinite(t)) return '';
    const left = Math.floor((t - (nowMs == null ? Date.now() : nowMs)) / 60000);
    if (left < 0) return 'انتهت';
    return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  }
  function fmtAge(createdAt, nowMs) {
    const t = parseStamp(createdAt);
    if (!Number.isFinite(t)) return '';
    const m = Math.max(0, Math.floor(((nowMs == null ? Date.now() : nowMs) - t) / 60000));
    if (m < 1) return 'دلوقتي';
    if (m < 60) return `من ${m} د`;
    const h = Math.floor(m / 60);
    if (h < 24) return `من ${h} س`;
    return `من ${Math.floor(h / 24)} يوم`;
  }

  // ───────────────────────────── الدفع ─────────────────────────────
  /**
   * الفاتورة المحجوزة لازم تتدفع بالمسار الذرّي (pos-checkout) — قرار 3: الآجل/الأقساط/الاستبدال/
   * الدفع الجزئي مش مدعومين فيه → «حوّلها لسلة عادية».
   */
  function atomicEligibility(o) {
    o = o || {};
    if (o.method === 'deferred') return { ok: false, reason: 'deferred', label: 'البيع الآجل' };
    if (o.method === 'installment') return { ok: false, reason: 'installment', label: 'التقسيط' };
    if (num(o.tradeinValue) > 0 || o.tradein) return { ok: false, reason: 'tradein', label: 'الاستبدال' };
    if (num(o.remaining) > 0.001) return { ok: false, reason: 'partial', label: 'الدفع الجزئي (باقي على العميل)' };
    if (num(o.vat) > 0) return { ok: false, reason: 'vat', label: 'ضريبة القيمة المضافة' };
    return { ok: true };
  }

  // ───────────────────────────── قفل الشفت (§11) ─────────────────────────────
  /**
   * decisions: { [id]: 'cancel' | 'leave' }. اللي هيتلغي → cancel بسبب shift_close؛
   * اللي أنا ساحبه ومش هيتلغي → unclaim (مايفضلش ماسك حاجة بعد ما مشي).
   */
  function shiftClosePlan(rows, decisions, meUserId) {
    const cancel = [], unclaim = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r.status !== 'open' && r.status !== 'claimed') continue;
      const d = decisions && decisions[r.id];
      if (d === 'cancel') cancel.push(r.id);
      else if (r.status === 'claimed' && meUserId != null && Number(r.claimed_by_user_id) === Number(meUserId)) unclaim.push(r.id);
    }
    return { cancel, unclaim };
  }

  const CANCEL_REASONS = ['الزبون مشي', 'غيّر رأيه', 'سعر غلط', 'تاني'];
  const PURCHASE_CANCEL_REASONS = ['السعر مش مناسب', 'الجهاز فيه عيب', 'البائع مشي', 'تاني'];

  /** رسالة عربي لأكواد الأخطاء الثابتة (§7 + §23) */
  const ERROR_TEXT = {
    claimed_by_other: 'الفاتورة مع كاشير تاني',
    held_not_claimed: 'الفاتورة مش مسحوبة — اسحبها الأول',
    held_not_claimed_by_you: 'الفاتورة مع كاشير تاني',
    held_expired: 'الفاتورة انتهت',
    already_final: 'الفاتورة اتقفلت خلاص',
    held_items_mismatch: 'السلة مش مطابقة للفاتورة المعلّقة',
    insufficient_stock: 'الكمية/الجهاز مش متاح',
    discount_over_limit: 'الخصم أكبر من حدّك',
    price_edit_denied: 'مش مسموح لك تعدّل السعر',
    extend_limit: 'وصلت للحد الأقصى للتمديد',
    being_paid: 'الفاتورة بتتدفع دلوقتي',
    forbidden: 'مش مسموح',
    not_found: 'الفاتورة مش موجودة',
    blacklisted: 'الجهاز ده في البلاك ليست',
    imei_exists: 'الـ IMEI ده موجود في المخزون',
  };
  function errorText(e) {
    if (!e) return 'حصل خطأ';
    const code = e.code || e.error_code;
    return e.message && e.message !== code ? e.message : (ERROR_TEXT[code] || e.message || 'حصل خطأ');
  }

  return {
    EPS, r2, parseHeldQr, latinDigits, digitsOnly,
    cartItemKind, priceModeOf, unitPriceOf, cartExtraOf, cartItemToHeldLine, cartToHoldPayload,
    LEGACY_KEY, LEGACY_DONE_KEY, readLegacyHolds, legacyToImportPayload,
    allocate, parseExtra, holdLineToCartItem, holdToCart,
    planHeldSync, cartLinesForSync, applyHeldSync, holdNet, cartNet,
    TABS, tabOf, matchesQuery, filterHolds, tabCounts, badgeCount, detectNewMobile,
    parseStamp, fmtRemaining, fmtAge,
    atomicEligibility, shiftClosePlan, CANCEL_REASONS, PURCHASE_CANCEL_REASONS, ERROR_TEXT, errorText,
  };
});

