'use strict';
/* مطابقة POS/عملاء/خزنة مع 4.3.1 — كود مملوك يُحقن من main.js وقت
   التقديم في pos.html وclients.html وsafe.html؛ ملفات البائع على القرص
   لا تُلمس. يعيد: (1) المرتجع المجمّع (زر + مودال) على راوتَي
   client-returnable-items وreturn-invoice الموجودين، (2) اختيار
   «إشعار واتساب بالدفعة والمتبقي» في مداخل التحصيل الثلاثة.
   الإرسال صادق: طابور واتساب المتصل إن كان مفعّلًا، وإلا فتح واتساب
   يدويًا برسالة جاهزة عبر main، وإلا تحذير صريح — لا نجاح مُلفَّق.
   البيانات عبر storeBridge/IPC (بوابة الشبكة تمنع fetch في كودنا)؛
   ردّ التحصيل نفسه (new_balance) يُلتقط من نداء الشاشة الأصلي. */
(function () {
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  // ── منطق المرتجع المجمّع النقي (بلا DOM، يُختبر في Node) ──
  const keyOf = (it) => `${it.item_type}:${it.sale_id}`;

  function filterItems(items, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return items.slice();
    return items.filter((it) =>
      (it.codes || []).some((c) => String(c).toLowerCase() === q) ||
      String(it.item_name || '').toLowerCase().includes(q) ||
      String(it.invoice_number || '').toLowerCase().includes(q));
  }

  function pickByCode(items, selected, code) {
    const c = String(code || '').trim().toLowerCase();
    if (!c) return { error: 'اكتب الكود' };
    const hits = items.filter((it) => (it.codes || []).some((x) => String(x).toLowerCase() === c));
    if (!hits.length) return { error: 'الكود ده مش في مشتريات العميل اللي ينفع تترجع' };
    const free = hits.find((it) => (Number(selected[keyOf(it)]) || 0) < it.available);
    if (!free) return { error: 'كل الكمية اللي بالكود ده متعلّمة خلاص' };
    return { key: keyOf(free), qty: (Number(selected[keyOf(free)]) || 0) + 1 };
  }

  function selectedLines(items, selected) {
    const out = [];
    for (const it of items) {
      const qty = Math.min(it.available, Math.max(0, Math.floor(Number(selected[keyOf(it)]) || 0)));
      if (qty > 0) {
        out.push(Object.assign({}, it, {
          key: keyOf(it), return_quantity: qty,
          refund: r2(it.unit_refund * qty),
          paid_part: r2((Number(it.paid_unit) || 0) * qty),
        }));
      }
    }
    return out;
  }

  function summarize(lines) {
    const s = { pieces: 0, lines: lines.length, invoices: 0, deferredTotal: 0, cashTotal: 0, total: 0, deferredPaid: 0 };
    const inv = new Set();
    for (const l of lines) {
      s.pieces += l.return_quantity;
      inv.add(l.invoice_number);
      if (l.deferred) { s.deferredTotal += l.refund; s.deferredPaid += Number(l.paid_part) || 0; }
      else s.cashTotal += l.refund;
    }
    s.invoices = inv.size;
    s.deferredTotal = r2(s.deferredTotal);
    s.cashTotal = r2(s.cashTotal);
    s.deferredPaid = r2(s.deferredPaid);
    s.total = r2(s.deferredTotal + s.cashTotal);
    return s;
  }

  // طلب return-invoice لكل (فاتورة × آجل/نقدي): الآجل يخصم من المديونية
  // ولا يُخرج فلوس، فلا يختلط بالنقدي. المبلغ لا يُرسل — السيرفر يحسب السقف.
  function buildRequests(lines, opts) {
    const o = opts || {};
    const groups = new Map();
    for (const l of lines) {
      const g = `${l.invoice_number}|${l.deferred ? 'd' : 'c'}`;
      if (!groups.has(g)) groups.set(g, { invoice_number: l.invoice_number, deferred: !!l.deferred, lines: [] });
      groups.get(g).lines.push(l);
    }
    return [...groups.values()].map((g) => ({
      invoice_number: g.invoice_number,
      deferred: g.deferred,
      lines: g.lines,
      body: {
        invoice_number: g.invoice_number,
        idempotency_key: `${o.batchKey}:${g.invoice_number}:${g.deferred ? 'd' : 'c'}`,
        items: g.lines.map((l) => ({
          sale_id: l.sale_id,
          item_type: l.item_type,
          return_quantity: l.return_quantity,
          restock: !(o.restock && o.restock[l.key] === false),
        })),
        reason: o.reason || '',
        return_all: false,
        restock: g.lines.every((l) => !(o.restock && o.restock[l.key] === false)),
        wallet_type: o.walletType || 'cash',
        wallet_id: g.deferred ? null : (o.walletId || null),
        is_deferred_return: g.deferred,
      },
    }));
  }

  // تنفيذ متسلسل: ما نجح يبقى ناجحًا وما فشل يُسمّى بسببه — لا تراجع
  // عن فاتورة نُفّذت. api(body) → { ok, data, error }
  async function runBulk(api, requests, onProgress) {
    const done = [];
    const failed = [];
    for (let i = 0; i < requests.length; i++) {
      const rq = requests[i];
      if (onProgress) onProgress(i + 1, requests.length, rq);
      let res;
      try { res = await api(rq.body); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
      if (res && res.ok) {
        const d = res.data || {};
        done.push(Object.assign({}, rq, {
          total_refund: r2(d.total_refund != null ? d.total_refund : rq.lines.reduce((s, l) => s + l.refund, 0)),
          return_invoice_number: d.return_invoice_number || null,
        }));
      } else {
        failed.push(Object.assign({}, rq, { error: (res && res.error) || 'فشل المرتجع' }));
      }
    }
    return { done, failed };
  }

  function outcome(result) {
    const lines = [];
    let cashTotal = 0;
    for (const d of result.done) {
      for (const l of d.lines) lines.push(l);
      if (!d.deferred) cashTotal += d.total_refund;
    }
    const s = summarize(lines);
    // الكاش برقم السيرفر (ما خرج من الدرج فعلًا)؛ الآجل بما نزل من المديونية.
    s.cashTotal = r2(cashTotal);
    s.total = r2(s.deferredTotal + cashTotal);
    return {
      lines,
      summary: s,
      failedLines: result.failed.reduce(
        (a, f) => a.concat(f.lines.map((l) => Object.assign({}, l, { error: f.error }))), []),
    };
  }

  function buildBulkMessage(o) {
    const fmt = o.fmt || ((n) => String(r2(n)));
    const s = o.summary;
    let msg = `🔄 *${o.shop || 'تيمو'}*\nإشعار مرتجع\n${o.dateStr || ''}\n`;
    if (o.customerName) msg += `العميل: ${o.customerName}\n`;
    msg += '━━━━━━━━━━\n';
    msg += o.lines.map((l) => {
      const qty = l.return_quantity > 1 ? ` ×${l.return_quantity}` : '';
      return `• ${l.item_name}${qty} — ${fmt(l.refund)} ج.م (فاتورة ${l.invoice_number})`;
    }).join('\n');
    msg += `\n━━━━━━━━━━\nعدد القطع: ${s.pieces}\n`;
    if (o.reason) msg += `سبب المرتجع: ${o.reason}\n`;
    if (s.deferredTotal > 0.005) msg += `*تم خصم ${fmt(s.deferredTotal)} ج.م من مديونيتك*\n`;
    if (s.cashTotal > 0.005) msg += `*المبلغ المسترد: ${fmt(s.cashTotal)} ج.م*\n`;
    if (o.footer) msg += `\n${o.footer}`;
    return msg;
  }

  // ── إشعار واتساب «استلام دفعة» النقي ──
  const METHOD_LABELS = {
    cash: 'كاش 💵',
    mobile_wallet: 'محفظة إلكترونية 📱',
    bank: 'بنك / انستاباي 🏦',
  };
  const DEFAULT_CLOSING = 'شكراً لتعاملكم معنا 🙏';
  const PREF_KEY = 'elos_client_payment_wa';

  function defaultFmt(n) {
    return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // remaining هو new_balance من ردّ راوت clients-payment (داخل معاملة
  // التحصيل نفسها) لا رصيد الواجهة قبل الدفعة ناقص المبلغ.
  function buildClientPaymentWaText(o) {
    o = o || {};
    const fmt = typeof o.fmt === 'function' ? o.fmt : defaultFmt;
    const cur = String(o.currency || '').trim() || 'ج.م';
    const amount = Number(o.amount) || 0;
    const remaining = Math.max(0, Number(o.remaining) || 0);
    let msg = `✅ *${o.shopName || 'تيمو'}*\nإيصال استلام دفعة\n`;
    if (o.dateStr) msg += `${o.dateStr}\n`;
    if (o.clientName) msg += `العميل: ${o.clientName}\n`;
    msg += '━━━━━━━━━━\n';
    msg += `*المبلغ المستلم: ${fmt(amount)} ${cur}*\n`;
    msg += `طريقة الدفع: ${METHOD_LABELS[o.method] || METHOD_LABELS.cash}\n`;
    msg += '━━━━━━━━━━\n';
    msg += remaining > 0.005
      ? `*المتبقي عليك: ${fmt(remaining)} ${cur}*\n`
      : '✔️ تم سداد المديونية بالكامل\n';
    msg += `\n${String(o.closing || '').trim() || DEFAULT_CLOSING}`;
    return msg;
  }

  function storage() {
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (_e) { return null; }
  }
  function getPref() {
    const s = storage();
    try { return !s || s.getItem(PREF_KEY) !== '0'; } catch (_e) { return true; }
  }
  function setPref(on) {
    const s = storage();
    try { if (s) s.setItem(PREF_KEY, on ? '1' : '0'); } catch (_e) { /* اختيار جهاز فقط */ }
  }
  function nowStr() {
    const now = new Date();
    return now.toLocaleDateString('ar-EG-u-nu-latn') + ' '
      + now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  }
  // مرجع فيه وقت الدفعة: منع تكرار الطابور بالمرجع+الرقم 24 ساعة، فمرجع
  // ثابت كان سيمنع إشعار الدفعة الثانية في اليوم نفسه.
  function paymentRef(clientId) {
    return 'client_payment_' + clientId + '_' + Date.now();
  }

  const bulkApi = { keyOf, filterItems, pickByCode, selectedLines, summarize, buildRequests, run: runBulk, outcome, buildMessage: buildBulkMessage };
  const waApi = { buildClientPaymentWaText, METHOD_LABELS, DEFAULT_CLOSING, PREF_KEY, getPref, setPref, nowStr, paymentRef };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { bulk: bulkApi, wa: waApi };
    return;
  }
  if (typeof document === 'undefined') return;

  window.ElosBulkReturn = bulkApi;

  const el = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, t, ms) => { if (typeof window.showToast === 'function') window.showToast(m, t, ms); };
  const fmtN = (n) => (typeof window.fmt === 'function' ? window.fmt(n) : defaultFmt(n));
  function settings() {
    try { return JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch (_e) { return {}; }
  }

  // قناة البيانات الداخلية: IPC عبر storeBridge وmain يتحقق من قائمة
  // المسارات وينفّذ نفس معالج elos-db (بالجلسة والصلاحيات والعزل).
  async function bridgeApi(path, method, body) {
    if (!window.storeBridge || !window.storeBridge.api) {
      return { ok: false, status: 0, data: null, error: 'قناة البيانات الداخلية غير متاحة في هذه الشاشة' };
    }
    try {
      const res = await window.storeBridge.api(path, {
        method: method || 'GET',
        body: body ? JSON.stringify(body) : null,
        sessionId: localStorage.getItem('sessionId'),
      });
      const data = (res && res.data) || null;
      if (!res || !res.ok || (data && data.ok === false)) {
        return { ok: false, status: (res && res.status) || 0, data, error: (data && (data.error || data.message)) || `تعذّر تنفيذ الطلب (رمز ${(res && res.status) || 'غير معروف'})` };
      }
      return { ok: true, status: res.status, data, error: null };
    } catch (e) {
      return { ok: false, status: 0, data: null, error: (e && e.message) || String(e) };
    }
  }

  // التقاط ردّ نداء الشاشة الأصلي (clients-payment / clients?id=) دون
  // إعادة النداء: الدفعة تُسجَّل مرة واحدة بيد الشاشة، ونحن نقرأ
  // new_balance من ردّها. يُستعاد fetch الأصلي دائمًا.
  async function tapRoute(substr, fn) {
    const orig = window.fetch;
    let captured = null;
    window.fetch = async function (...args) {
      const res = await orig.apply(this, args);
      try {
        const url = String((args[0] && args[0].url) || args[0] || '');
        if (url.includes(substr)) captured = res.clone().json().catch(() => null);
      } catch (_e) { /* الالتقاط لا يكسر النداء الأصلي */ }
      return res;
    };
    try {
      const out = await fn();
      const data = captured ? await captured : null;
      return { out, data };
    } finally {
      window.fetch = orig;
    }
  }

  function syncCheckbox(ids, client) {
    const chk = el(ids.chk);
    if (!chk) return;
    const lbl = ids.label ? el(ids.label) : null;
    const note = ids.note ? el(ids.note) : null;
    const noPhone = !!client && !String(client.phone || '').trim();
    chk.disabled = noPhone;
    chk.checked = getPref() && !noPhone;
    if (lbl) lbl.style.opacity = noPhone ? '0.5' : '';
    if (note) note.textContent = noPhone ? 'العميل مالوش رقم موبايل مسجّل.' : '';
  }
  waApi.syncCheckbox = syncCheckbox;

  // صفحتا العملاء والخزنة تحملان shared.js: elosSendWhatsApp يقرر
  // طابورًا متصلًا أو فتحًا يدويًا أو سبب حظر — بلا نجاح مُلفَّق.
  // لا يرمي أبدًا: الدفعة سُجّلت وفشل الإشعار لا يظهر كفشل تحصيل.
  async function sendViaShared(p) {
    try {
      const remaining = Number(p.remaining);
      if (!p.phone || !Number.isFinite(remaining)) return false;
      if (typeof window.elosSendWhatsApp !== 'function') {
        toast('⚠️ الدفعة اتسجلت، بس إشعار الواتساب غير متاح في الشاشة دي', 'warning', 5000);
        return false;
      }
      const st = settings();
      const dp = typeof window.elosDp === 'function' ? window.elosDp() : 2;
      const text = buildClientPaymentWaText({
        shopName: st.companyName || 'تيمو',
        clientName: p.clientName,
        amount: p.amount,
        remaining,
        method: p.method,
        dateStr: nowStr(),
        closing: '{{WA_CLOSING}}',
        currency: st.currency,
        fmt: (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }),
      });
      return await window.elosSendWhatsApp({
        phone: p.phone, text, customerName: p.clientName || '', ref: paymentRef(p.clientId),
      });
    } catch (e) {
      toast('⚠️ الدفعة اتسجلت، بس إشعار الواتساب ماتبعتش', 'warning', 5000);
      return false;
    }
  }
  waApi.sendViaShared = sendViaShared;
  window.ElosClientPaymentWa = waApi;

  function waToggleHtml(ids, groupClass) {
    return `<div class="${groupClass}">
      <label id="${ids.label}" style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:700;font-size:13px;">
        <input type="checkbox" id="${ids.chk}" />
        <span>💬 ابعت للعميل إشعار واتساب بالدفعة والمتبقي</span>
      </label>
      <div id="${ids.note}" style="font-size:12px;color:var(--text-secondary,var(--muted));"></div>
    </div>`;
  }
  function insertAfter(anchor, html) {
    if (!anchor || !anchor.parentNode) return null;
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    const node = wrap.firstElementChild;
    anchor.parentNode.insertBefore(node, anchor.nextSibling);
    return node;
  }
  function bindToggle(ids) {
    const chk = el(ids.chk);
    if (chk) chk.addEventListener('change', () => setPref(!!chk.checked));
  }

  // ════════════════ نقطة البيع ════════════════
  function initPos() {
    if (!el('returnBarcodeMsg') || !el('receiveClientNotes') || el('btnOpenBulkReturn')) return;

    // إرسال واتساب من POS (لا shared.js هنا): طابور متصل أو فتح يدوي
    // عبر main أو سبب حظر صريح.
    async function sendPosWa(o) {
      try {
        const st = typeof waEnsureStatus === 'function' ? await waEnsureStatus() : null;
        const ready = !!(st && st.enabled && st.riskAccepted);
        const footer = ready && st.footerText ? st.footerText : '';
        const text = typeof o.buildText === 'function' ? o.buildText(footer) : o.text;
        if (ready && o.phone && typeof waEnqueue === 'function') {
          const r = await waEnqueue({
            ref: o.ref, phone: o.phone, customerName: o.customerName || '', text, mode: 'outbound',
          });
          if (r && r.success) toast('💬 الإشعار دخل طابور إرسال واتساب', 'info', 3500);
          else if (!(r && r.handled)) toast('⚠️ ' + ((r && r.error) || 'تعذّر إدخال الإشعار لطابور واتساب'), 'warning', 6000);
          return !!(r && r.success);
        }
        const blocked = typeof waBlockReason === 'function' ? waBlockReason(st, o.phone) : null;
        if (blocked) { toast('⚠️ ' + blocked, 'warning', 6000); return false; }
        if (!o.phone) { toast('⚠️ مفيش رقم موبايل للعميل — إشعار الواتساب ماتبعتش', 'warning', 5000); return false; }
        const clean = typeof window.waFormatPhone === 'function' ? window.waFormatPhone(o.phone) : o.phone;
        if (window.storeBridge && window.storeBridge.openWhatsApp) {
          await window.storeBridge.openWhatsApp(clean, text);
          toast('📱 جارٍ فتح واتساب يدويًا بالإشعار...', 'info', 2500);
          return true;
        }
        toast('⚠️ إشعار الواتساب غير متاح في الشاشة دي', 'warning', 5000);
        return false;
      } catch (_e) {
        toast('⚠️ إشعار الواتساب ماتبعتش', 'warning', 5000);
        return false;
      }
    }

    // ── اختيار واتساب استلام دفعة ──
    const RC = { chk: 'receiveClientWhatsapp', label: 'receiveClientWhatsappLabel', note: 'receiveClientWhatsappNote' };
    const notesGroup = el('receiveClientNotes').closest('.cash-tx-form-group') || el('receiveClientNotes');
    insertAfter(notesGroup, waToggleHtml(RC, 'cash-tx-form-group'));
    bindToggle(RC);
    window.onReceiveClientWhatsappToggle = () => setPref(!!(el(RC.chk) && el(RC.chk).checked));
    syncCheckbox(RC, null);

    if (typeof openReceiveClientModal === 'function') {
      const origOpen = openReceiveClientModal;
      window.openReceiveClientModal = async function (...args) {
        const out = await origOpen.apply(this, args);
        syncCheckbox(RC, null);
        return out;
      };
    }
    if (typeof pickReceiveClient === 'function') {
      const origPick = pickReceiveClient;
      window.pickReceiveClient = function (client) {
        const out = origPick.apply(this, arguments);
        syncCheckbox(RC, client);
        return out;
      };
    }
    const searchInput = el('receiveClientSearch');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        if (!el('receiveClientId').value) syncCheckbox(RC, null);
      });
    }
    if (typeof confirmReceiveClient === 'function') {
      const origConfirm = confirmReceiveClient;
      window.confirmReceiveClient = async function (...args) {
        const clientId = el('receiveClientId').value;
        const amount = Number(el('receiveClientAmount').value || 0);
        const method = el('receiveClientMethod').value;
        const wantWa = !!(el(RC.chk) && el(RC.chk).checked);
        const list = typeof clientsListForPOS !== 'undefined' ? clientsListForPOS : [];
        const client = (list || []).find((c) => c.id == clientId) || null;
        const { out, data } = await tapRoute('clients-payment', () => origConfirm.apply(this, args));
        if (wantWa && client && client.phone && data && data.ok !== false
          && Number.isFinite(Number(data.new_balance))) {
          const st = settings();
          sendPosWa({
            phone: client.phone,
            customerName: client.name || '',
            ref: paymentRef(clientId),
            buildText: (footer) => buildClientPaymentWaText({
              shopName: st.companyName || 'تيمو',
              clientName: client.name || '',
              amount,
              remaining: data.new_balance,
              method,
              dateStr: nowStr(),
              closing: footer || undefined,
              currency: st.currency,
              fmt: fmtN,
            }),
          });
        }
        return out;
      };
    }

    // ── المرتجع المجمّع ──
    insertAfter(el('returnBarcodeMsg'),
      '<button type="button" id="btnOpenBulkReturn" class="btn btn-secondary" style="width:100%;margin-top:10px;font-weight:700;">📦 مرتجع مجمّع — قطع كتير لعميل واحد</button>');

    const modal = document.createElement('div');
    modal.id = 'bulkReturnModal';
    modal.className = 'modal';
    modal.style.display = 'none';
    modal.innerHTML = `
      <div class="modal-content" style="max-width:820px;max-height:92vh;overflow:hidden;display:flex;flex-direction:column;">
        <div class="modal-header" style="background:#f59e0b;flex-shrink:0;">
          <h3 class="modal-title" style="color:white;"><span>📦</span> مرتجع مجمّع</h3>
          <button type="button" class="modal-close" id="bulkReturnClose" style="color:white;">✕</button>
        </div>
        <div class="modal-body" style="padding:16px 20px;overflow-y:auto;flex:1;min-height:0;">
          <div id="bulkReturnClientPick">
            <label for="bulkReturnClientSearch" style="font-size:13px;font-weight:600;margin-bottom:8px;display:block;">👤 العميل</label>
            <input type="text" id="bulkReturnClientSearch" class="form-input" placeholder="اكتب اسم العميل أو رقمه..." style="width:100%;" autocomplete="off">
            <div id="bulkReturnClientResults" style="margin-top:8px;max-height:260px;overflow-y:auto;border:1px solid var(--border);border-radius:10px;"></div>
          </div>
          <div id="bulkReturnWork" style="display:none;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
              <div id="bulkReturnClientChip" style="font-weight:700;"></div>
              <button type="button" class="btn btn-secondary" id="bulkReturnChange">تغيير العميل</button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <input type="text" id="bulkReturnFilter" class="form-input" placeholder="🔍 بحث باسم القطعة أو رقم الفاتورة..." style="flex:1 1 220px;" autocomplete="off">
              <input type="text" id="bulkReturnCode" class="form-input" placeholder="📷 امسح الباركود / IMEI واضغط Enter (لو موجود)" style="flex:1 1 220px;" autocomplete="off">
            </div>
            <div id="bulkReturnMsg" style="display:none;margin-bottom:8px;font-size:13px;color:var(--danger);white-space:pre-line;"></div>
            <label style="display:flex;align-items:center;gap:6px;font-size:13px;margin-bottom:6px;cursor:pointer;">
              <input type="checkbox" id="bulkReturnOnlySel"> اعرض المتعلّم بس
            </label>
            <div id="bulkReturnList" style="max-height:300px;overflow-y:auto;border:1px solid var(--border);border-radius:10px;"></div>
            <div id="bulkReturnSummary" style="margin-top:12px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;font-size:14px;line-height:1.8;"></div>
            <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:12px;">
              <div style="flex:1 1 220px;">
                <label for="bulkReturnReason" style="font-size:13px;font-weight:600;margin-bottom:6px;display:block;">📝 سبب المرتجع <span style="color:var(--danger);">*</span></label>
                <select id="bulkReturnReason" class="form-select" style="width:100%;"></select>
              </div>
              <div id="bulkReturnWalletBox" style="flex:1 1 220px;display:none;">
                <label for="bulkReturnWallet" style="font-size:13px;font-weight:600;margin-bottom:6px;display:block;">💳 الفلوس المستردة تتخصم من <span style="color:var(--danger);">*</span></label>
                <select id="bulkReturnWallet" class="form-select" style="width:100%;"></select>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-footer" style="flex-shrink:0;display:flex;gap:10px;padding:12px 20px;border-top:1px solid var(--border);">
          <button type="button" class="btn btn-secondary" id="bulkReturnCancel" style="flex:1;">إلغاء</button>
          <button type="button" id="bulkReturnConfirm" class="btn btn-primary" style="flex:2;font-weight:800;" disabled>تنفيذ المرتجع</button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const bulkRet = { client: null, items: [], sel: {}, restock: {}, batchKey: null, busy: false, seq: 0, clients: [] };
    const say = (text) => {
      const box = el('bulkReturnMsg');
      if (box) { box.textContent = text || ''; box.style.display = text ? 'block' : 'none'; }
    };

    function updateSummary() {
      const lines = selectedLines(bulkRet.items, bulkRet.sel);
      const s = summarize(lines);
      const box = el('bulkReturnSummary');
      const btn = el('bulkReturnConfirm');
      const wb = el('bulkReturnWalletBox');
      if (wb) wb.style.display = s.cashTotal > 0.005 ? 'block' : 'none';
      if (btn) {
        btn.disabled = s.pieces === 0 || bulkRet.busy;
        btn.textContent = s.pieces ? `تنفيذ المرتجع (${s.pieces} قطعة)` : 'تنفيذ المرتجع';
      }
      if (!box) return s;
      if (!s.pieces) {
        box.innerHTML = '<span style="color:var(--muted);">علّم القطع اللي راجعة من القايمة</span>';
        return s;
      }
      box.innerHTML = `عدد القطع: <b>${s.pieces}</b> · عدد الفواتير: <b>${s.invoices}</b>`
        + (s.deferredTotal > 0.005 ? `<br>يتخصم من مديونية العميل: <b>${fmtN(s.deferredTotal)} ج.م</b>` : '')
        + (s.cashTotal > 0.005 ? `<br>يترد للعميل فلوس: <b>${fmtN(s.cashTotal)} ج.م</b>` : '')
        + (s.deferredPaid > 0.005
          ? `<br><span style="color:var(--warning);font-weight:700;">⚠️ ${fmtN(s.deferredPaid)} ج.م مدفوعة مقدّم على القطع الآجل — المرتجع الآجل مابيردّهاش</span>` : '');
      return s;
    }

    function renderClients(query) {
      const box = el('bulkReturnClientResults');
      const q = String(query || '').trim().toLowerCase();
      const all = bulkRet.clients || [];
      const hits = (q
        ? all.filter((c) => String(c.name || '').toLowerCase().includes(q) || String(c.phone || '').includes(q))
        : all).slice(0, 50);
      if (!hits.length) {
        box.innerHTML = `<div style="padding:20px;text-align:center;color:var(--muted);">${all.length ? 'مفيش عميل بالاسم ده' : 'مفيش عملاء مسجلين'}</div>`;
        return;
      }
      box.innerHTML = hits.map((c) => `
        <button type="button" data-bulk-client="${Number(c.id)}" style="display:flex;justify-content:space-between;gap:8px;width:100%;padding:10px 12px;background:none;border:none;border-bottom:1px solid var(--border);color:var(--text);cursor:pointer;font-family:inherit;font-size:14px;text-align:start;">
          <span style="font-weight:700;">${esc(c.name || '')}</span>
          <span style="color:var(--muted);direction:ltr;">${esc(c.phone || '')}</span>
        </button>`).join('');
      box.querySelectorAll('[data-bulk-client]').forEach((b) => {
        b.addEventListener('click', () => pickClient(Number(b.dataset.bulkClient)));
      });
    }

    async function pickClient(clientId) {
      say('');
      const res = await bridgeApi(`client-returnable-items?client_id=${encodeURIComponent(clientId)}`);
      if (!res.ok) { toast(res.error || 'تعذّر تحميل مشتريات العميل', 'error'); return false; }
      bulkRet.client = res.data.client;
      bulkRet.items = res.data.items || [];
      bulkRet.sel = {};
      bulkRet.restock = {};
      bulkRet.batchKey = null;
      el('bulkReturnClientPick').style.display = 'none';
      el('bulkReturnWork').style.display = 'block';
      el('bulkReturnClientChip').textContent = `👤 ${bulkRet.client.name || ''}${bulkRet.client.phone ? ' — ' + bulkRet.client.phone : ''}`;
      el('bulkReturnFilter').value = '';
      el('bulkReturnCode').value = '';
      el('bulkReturnOnlySel').checked = false;
      renderList();
      setTimeout(() => { try { el('bulkReturnFilter').focus(); } catch (_e) { /* تركيز اختياري */ } }, 50);
      return true;
    }

    function renderList() {
      const box = el('bulkReturnList');
      if (!bulkRet.items.length) {
        box.innerHTML = '<div style="padding:24px;text-align:center;color:var(--muted);">العميل ده مالوش مشتريات ينفع تترجع</div>';
        updateSummary();
        return;
      }
      let rows = filterItems(bulkRet.items, el('bulkReturnFilter').value);
      if (el('bulkReturnOnlySel').checked) rows = rows.filter((it) => (bulkRet.sel[keyOf(it)] || 0) > 0);
      if (!rows.length) {
        box.innerHTML = '<div style="padding:24px;text-align:center;color:var(--muted);">مفيش قطع مطابقة</div>';
        updateSummary();
        return;
      }
      const icon = { device: '📱', accessory: '🎧', repair_part: '🔧' };
      box.innerHTML = rows.map((it) => {
        const key = keyOf(it);
        const qty = bulkRet.sel[key] || 0;
        const on = qty > 0;
        const date = it.created_at ? new Date(it.created_at).toLocaleDateString('ar-EG-u-nu-latn') : '';
        const stepper = it.available > 1 ? `
          <span style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;">
            <button type="button" data-bulk-dec="${esc(key)}" style="width:2em;height:2em;border:1px solid var(--border);background:none;color:var(--text);border-radius:6px;cursor:pointer;" aria-label="نقّص">−</button>
            <b style="min-width:3.2em;text-align:center;">${qty} / ${it.available}</b>
            <button type="button" data-bulk-inc="${esc(key)}" style="width:2em;height:2em;border:1px solid var(--border);background:none;color:var(--text);border-radius:6px;cursor:pointer;" aria-label="زوّد">+</button>
          </span>` : '';
        const restock = on ? `
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;white-space:nowrap;cursor:pointer;">
            <input type="checkbox" data-bulk-restock="${esc(key)}" ${bulkRet.restock[key] === false ? '' : 'checked'}> يرجع المخزن
          </label>` : '';
        return `
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid var(--border);${on ? 'background:rgba(245,158,11,0.12);' : ''}">
            <input type="checkbox" data-bulk-pick="${esc(key)}" ${on ? 'checked' : ''} style="width:1.2em;height:1.2em;flex-shrink:0;" aria-label="اختيار القطعة">
            <div style="flex:1 1 180px;min-width:0;">
              <div style="font-weight:700;overflow-wrap:anywhere;">${icon[it.item_type] || ''} ${esc(it.item_name)}</div>
              <div style="font-size:12px;color:var(--muted);">فاتورة ${esc(it.invoice_number)} · ${esc(date)}${it.deferred ? ' · <span style="color:#f59e0b;font-weight:700;">آجل</span>' : ''}</div>
            </div>
            ${stepper}${restock}
            <b style="white-space:nowrap;">${fmtN(it.unit_refund * (on ? qty : 1))} ج.م</b>
          </div>`;
      }).join('');
      box.querySelectorAll('[data-bulk-pick]').forEach((c) => {
        c.addEventListener('change', () => {
          const it = bulkRet.items.find((x) => keyOf(x) === c.dataset.bulkPick);
          setQty(c.dataset.bulkPick, c.checked ? (it && it.available > 1 ? 1 : (it ? it.available : 0)) : 0);
        });
      });
      box.querySelectorAll('[data-bulk-inc]').forEach((b) => {
        b.addEventListener('click', () => setQty(b.dataset.bulkInc, (bulkRet.sel[b.dataset.bulkInc] || 0) + 1));
      });
      box.querySelectorAll('[data-bulk-dec]').forEach((b) => {
        b.addEventListener('click', () => setQty(b.dataset.bulkDec, (bulkRet.sel[b.dataset.bulkDec] || 0) - 1));
      });
      box.querySelectorAll('[data-bulk-restock]').forEach((c) => {
        c.addEventListener('change', () => setRestock(c.dataset.bulkRestock, c.checked));
      });
      updateSummary();
    }

    function setQty(key, qty) {
      if (bulkRet.busy) return;
      const it = bulkRet.items.find((x) => keyOf(x) === key);
      if (!it) return;
      const q = Math.max(0, Math.min(it.available, Math.floor(Number(qty) || 0)));
      if (q > 0) bulkRet.sel[key] = q;
      else { delete bulkRet.sel[key]; delete bulkRet.restock[key]; }
      bulkRet.batchKey = null;
      say('');
      renderList();
    }
    function setRestock(key, restock) {
      if (restock) delete bulkRet.restock[key];
      else bulkRet.restock[key] = false;
      bulkRet.batchKey = null;
    }
    function scan(input) {
      const r = pickByCode(bulkRet.items, bulkRet.sel, input.value);
      if (r.error) {
        say('⚠️ ' + r.error);
        if (window.SoundFX) window.SoundFX.play('error');
        input.select();
        return;
      }
      input.value = '';
      setQty(r.key, r.qty);
      if (window.SoundFX) window.SoundFX.play('success');
    }

    async function openBulk() {
      if (typeof closeReturnModal === 'function') closeReturnModal();
      if (typeof ModalSystem !== 'undefined' && ModalSystem.closeAll) ModalSystem.closeAll('bulkReturnModal');
      Object.assign(bulkRet, { client: null, items: [], sel: {}, restock: {}, batchKey: null, busy: false });
      const src = el('returnReason');
      const dst = el('bulkReturnReason');
      if (src && dst) { dst.innerHTML = src.innerHTML; dst.value = ''; }
      if (typeof loadPaymentWallets === 'function') {
        try { await loadPaymentWallets(); } catch (_e) { /* المحافظ تظهر فارغة والتنفيذ يرفض بلا محفظة */ }
      }
      const wallets = (typeof paymentWallets !== 'undefined' ? paymentWallets : [])
        .filter((w) => w.is_active !== 0 && w.is_active !== false);
      const ws = el('bulkReturnWallet');
      ws.innerHTML = wallets.map((w) =>
        `<option value="${Number(w.id)}" data-type="${esc(w.type || 'cash')}">${esc(w.name || w.type)}</option>`).join('');
      const def = wallets.find((w) => w.type === 'cash' && w.is_default)
        || wallets.find((w) => w.type === 'cash') || wallets[0];
      if (def) ws.value = String(def.id);
      bulkRet.clients = (typeof clientsList !== 'undefined' && Array.isArray(clientsList)) ? clientsList : [];
      if (!bulkRet.clients.length) {
        const res = await bridgeApi('clients');
        if (res.ok && Array.isArray(res.data)) bulkRet.clients = res.data;
      }
      el('bulkReturnClientPick').style.display = 'block';
      el('bulkReturnWork').style.display = 'none';
      el('bulkReturnClientSearch').value = '';
      renderClients('');
      updateSummary();
      modal.style.display = 'flex';
      setTimeout(() => { try { el('bulkReturnClientSearch').focus(); } catch (_e) { /* تركيز اختياري */ } }, 50);
    }
    function closeBulk() {
      if (bulkRet.busy) return;
      modal.style.display = 'none';
    }
    function changeClient() {
      if (bulkRet.busy) return;
      bulkRet.client = null;
      bulkRet.items = [];
      bulkRet.sel = {};
      bulkRet.restock = {};
      el('bulkReturnWork').style.display = 'none';
      el('bulkReturnClientPick').style.display = 'block';
      updateSummary();
      try { el('bulkReturnClientSearch').focus(); } catch (_e) { /* تركيز اختياري */ }
    }

    function postDialog(payload) {
      const old = el('bulkReturnPostModal');
      if (old) old.remove();
      const box = document.createElement('div');
      box.id = 'bulkReturnPostModal';
      box.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:3000;display:flex;justify-content:center;align-items:center;padding:20px;';
      const dark = document.documentElement.getAttribute('data-theme') !== 'light';
      box.innerHTML = `
        <div style="background:${dark ? '#1e293b' : '#fff'};color:${dark ? '#f1f5f9' : '#1e293b'};border-radius:16px;width:360px;max-width:94vw;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4);">
          <div style="background:linear-gradient(135deg,#f97316,#ea580c);padding:20px;text-align:center;color:#fff;">
            <div style="font-size:40px;margin-bottom:8px;">🔄</div>
            <div style="font-size:18px;font-weight:800;">تم المرتجع المجمّع بنجاح!</div>
            <div style="font-size:13px;opacity:0.9;margin-top:4px;">${payload.summary.pieces} قطعة · ${payload.summary.invoices} فاتورة</div>
          </div>
          <div style="padding:16px;display:flex;flex-direction:column;gap:10px;">
            <button type="button" class="btn btn-primary" id="bulkPostPrint">🖨️ طباعة إيصال المرتجع</button>
            <button type="button" class="btn btn-secondary" id="bulkPostWa">💬 إرسال واتساب للعميل</button>
            <button type="button" class="btn btn-secondary" id="bulkPostClose">إغلاق</button>
          </div>
        </div>`;
      document.body.appendChild(box);
      const close = () => box.remove();
      box.querySelector('#bulkPostClose').addEventListener('click', close);
      box.querySelector('#bulkPostPrint').addEventListener('click', () => {
        const st = settings();
        const rows = payload.lines.map((l) =>
          `<tr><td>${esc(l.item_name)} (فاتورة ${esc(l.invoice_number)})${l.return_quantity > 1 ? ' ×' + l.return_quantity : ''}</td><td>${fmtN(l.refund)}</td></tr>`).join('');
        const html = `<div dir="rtl" style="font-family:sans-serif;padding:16px;">
          <h2>${esc(st.companyName || 'تيمو')} — إيصال مرتجع مجمّع</h2>
          <p>${esc(nowStr())}${payload.client.name ? ' · العميل: ' + esc(payload.client.name) : ''}</p>
          <table style="width:100%;border-collapse:collapse;">${rows}</table>
          <p>سبب المرتجع: ${esc(payload.reason)}</p>
          ${payload.summary.deferredTotal > 0.005 ? `<p><b>خصم من مديونية العميل: ${fmtN(payload.summary.deferredTotal)} ج.م</b></p>` : ''}
          ${payload.summary.cashTotal > 0.005 ? `<p><b>المبلغ المسترد: ${fmtN(payload.summary.cashTotal)} ج.م</b></p>` : ''}
        </div>`;
        if (typeof window.printReceiptHTML === 'function') {
          window.printReceiptHTML(html, '🖨️ تم إرسال إيصال المرتجع للطابعة');
        } else {
          toast('الطباعة غير متاحة في الشاشة دي', 'warning');
        }
        close();
      });
      box.querySelector('#bulkPostWa').addEventListener('click', () => {
        const st = settings();
        sendPosWa({
          phone: payload.client.phone || '',
          customerName: payload.client.name || '',
          ref: `RETB-${payload.client.id}-${Date.now()}`,
          buildText: (footer) => buildBulkMessage({
            shop: st.companyName || 'تيمو',
            dateStr: nowStr(),
            customerName: payload.client.name,
            reason: payload.reason,
            lines: payload.lines,
            summary: payload.summary,
            fmt: fmtN,
            footer: footer || 'نعتذر عن أي إزعاج 🙏',
          }),
        });
        close();
      });
      setTimeout(close, 30000);
    }

    async function confirmBulk() {
      if (bulkRet.busy || !bulkRet.client) return;
      const lines = selectedLines(bulkRet.items, bulkRet.sel);
      const s = summarize(lines);
      if (!s.pieces) { toast('علّم القطع اللي راجعة الأول', 'error'); return; }
      const reason = el('bulkReturnReason').value;
      if (!reason) { toast('الرجاء اختيار سبب المرتجع', 'error'); return; }

      let walletId = null;
      let walletType = 'cash';
      let walletName = '';
      if (s.cashTotal > 0.005) {
        const ws = el('bulkReturnWallet');
        const opt = ws && ws.selectedOptions[0];
        if (!opt) { toast('اختار المحفظة اللي الفلوس هتتخصم منها', 'error'); return; }
        walletId = parseInt(ws.value, 10);
        walletType = opt.dataset.type || 'cash';
        walletName = opt.textContent;
        if (typeof loadCashDrawerData === 'function') {
          try { await loadCashDrawerData(); } catch (_e) { /* الرصيد المجهول يوقف التنفيذ تحت */ }
        }
        let bal = null;
        const cash = typeof currentCashData !== 'undefined' ? currentCashData : null;
        if (cash) {
          const w = cash.walletsMap && cash.walletsMap[walletId];
          if (w) bal = Number(w.balance || 0);
          else if (walletType === 'cash') bal = Number(cash.cashTotal || 0);
          else if (walletType === 'mobile_wallet') bal = Number(cash.mobileTotal || 0);
          else if (walletType === 'bank') bal = Number(cash.bankTotal || 0);
        }
        if (bal === null) { toast('تعذّر التأكد من رصيد المحفظة — حدّث الصفحة وجرّب تاني', 'error', 6000); return; }
        if (s.cashTotal > bal + 0.005) {
          toast(`رصيد «${walletName}» (${fmtN(bal)} ج.م) أقل من المبلغ المسترد (${fmtN(s.cashTotal)} ج.م) — اسحب من الخزنة الأول أو اختار محفظة تانية`, 'error', 7000);
          return;
        }
      }

      const seq = bulkRet.seq;
      const confirmText = `مرتجع مجمّع للعميل ${bulkRet.client.name}:\n\n`
        + `عدد القطع: ${s.pieces} — عدد الفواتير: ${s.invoices}\n`
        + (s.deferredTotal > 0.005 ? `يتخصم من المديونية: ${fmtN(s.deferredTotal)} ج.م\n` : '')
        + (s.cashTotal > 0.005 ? `يترد فلوس: ${fmtN(s.cashTotal)} ج.م من «${walletName}»\n` : '')
        + (s.deferredPaid > 0.005 ? `⚠️ ${fmtN(s.deferredPaid)} ج.م مدفوعة مقدّم على القطع الآجل مش هتترد\n` : '')
        + `السبب: ${reason}`;
      const ok = typeof showConfirm === 'function'
        ? await showConfirm(confirmText, 'تنفيذ المرتجع', 'إلغاء', 'warning', true)
        : window.confirm(confirmText);
      if (!ok || bulkRet.busy || seq !== bulkRet.seq) return;

      bulkRet.busy = true;
      bulkRet.seq++;
      if (!bulkRet.batchKey) {
        bulkRet.batchKey = typeof createReturnIdempotencyKey === 'function'
          ? createReturnIdempotencyKey()
          : `bulk-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      }
      updateSummary();
      if (window.UILoader) window.UILoader.show('جاري تنفيذ المرتجع المجمّع...', 'bulk-return');
      let result;
      try {
        const requests = buildRequests(lines, {
          batchKey: bulkRet.batchKey, reason, walletType, walletId, restock: bulkRet.restock,
        });
        result = await runBulk((body) => bridgeApi('return-invoice', 'POST', body), requests);
      } catch (e) {
        result = { done: [], failed: [] };
        toast('فشل المرتجع المجمّع: ' + ((e && e.message) || e), 'error');
      } finally {
        bulkRet.busy = false;
        if (window.UILoader) window.UILoader.hide('bulk-return');
      }

      const out = outcome(result);
      if (result.done.length) {
        try {
          if (typeof SmartCache !== 'undefined' && SmartCache.invalidate) SmartCache.invalidate();
          if (typeof search === 'function') await search();
          if (typeof searchAccessories === 'function') await searchAccessories();
          if (typeof loadCashDrawerData === 'function') await loadCashDrawerData();
          if (typeof loadTodayCashPreview === 'function') await loadTodayCashPreview();
          localStorage.setItem('pos_data_updated', Date.now().toString());
        } catch (_e) { /* تحديث الشاشة لا يلغي مرتجعًا نُفّذ */ }
      }

      const client = bulkRet.client;
      if (result.failed.length) {
        if (window.SoundFX) window.SoundFX.play('error');
        const failText = out.failedLines.map((l) => `• ${l.item_name} (فاتورة ${l.invoice_number}): ${l.error}`).join('\n');
        await pickClient(client.id);
        say(`${out.summary.pieces ? `اترجع ${out.summary.pieces} قطعة. ` : ''}القطع دي ما اترجعتش:\n${failText}`);
        toast(`⚠️ ${out.failedLines.length} صنف ما اترجعش — التفاصيل في الشاشة`, 'warning', 6000);
      } else if (result.done.length) {
        if (window.SoundFX) window.SoundFX.play('success');
        modal.style.display = 'none';
        bulkRet.sel = {};
        bulkRet.restock = {};
        bulkRet.batchKey = null;
        toast(`✅ تم المرتجع المجمّع — ${out.summary.pieces} قطعة`, 'success');
      }
      if (!out.lines.length) return;
      setTimeout(() => postDialog({ client, reason, lines: out.lines, summary: out.summary }), 400);
    }

    el('btnOpenBulkReturn').addEventListener('click', openBulk);
    el('bulkReturnClose').addEventListener('click', closeBulk);
    el('bulkReturnCancel').addEventListener('click', closeBulk);
    el('bulkReturnChange').addEventListener('click', changeClient);
    el('bulkReturnConfirm').addEventListener('click', confirmBulk);
    el('bulkReturnClientSearch').addEventListener('input', (e) => renderClients(e.target.value));
    el('bulkReturnFilter').addEventListener('input', renderList);
    el('bulkReturnOnlySel').addEventListener('change', renderList);
    el('bulkReturnCode').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); scan(e.target); }
    });
    modal.addEventListener('click', (e) => { if (e.target === modal) closeBulk(); });

    window.openBulkReturnModal = openBulk;
    window.closeBulkReturnModal = closeBulk;
    window.confirmBulkReturn = confirmBulk;
    window.bulkReturnChangeClient = changeClient;
    window.renderBulkReturnClients = renderClients;
    window.renderBulkReturnList = renderList;
    window.bulkReturnPickClient = pickClient;
    window.bulkReturnSetQty = setQty;
    window.bulkReturnSetRestock = setRestock;
    window.bulkReturnScan = scan;
  }

  // ════════════════ العملاء ════════════════
  function initClients() {
    if (!el('paymentNotes') || el('paymentWhatsapp')) return;
    const IDS = { chk: 'paymentWhatsapp', label: 'paymentWhatsappLabel', note: 'paymentWhatsappNote' };
    const group = el('paymentNotes').closest('.form-group') || el('paymentNotes');
    insertAfter(group, waToggleHtml(IDS, 'form-group'));
    bindToggle(IDS);
    syncCheckbox(IDS, null);
    let paymentClient = null;

    if (typeof openPaymentModal === 'function') {
      const origOpen = openPaymentModal;
      window.openPaymentModal = async function (...args) {
        const { out, data } = await tapRoute('clients?id=', () => origOpen.apply(this, args));
        paymentClient = data && data.id ? data : null;
        syncCheckbox(IDS, paymentClient);
        return out;
      };
    }
    if (typeof processPayment === 'function') {
      const origProcess = processPayment;
      window.processPayment = async function (...args) {
        const clientId = parseInt(el('paymentClientId').value, 10);
        const amount = parseFloat(el('paymentAmount').value);
        const method = (el('paymentWalletType') && el('paymentWalletType').value) || 'cash';
        const wantWa = !!(el(IDS.chk) && el(IDS.chk).checked);
        const client = paymentClient && paymentClient.id === clientId ? paymentClient : null;
        const { out, data } = await tapRoute('clients-payment', () => origProcess.apply(this, args));
        if (wantWa && client && client.phone && data && data.ok
          && Number.isFinite(Number(data.new_balance))) {
          sendViaShared({
            clientId, clientName: client.name || '', phone: client.phone,
            amount, method, remaining: data.new_balance,
          });
        }
        return out;
      };
    }
  }

  // ════════════════ الخزنة (تحصيل دين) ════════════════
  function initSafe() {
    if (!el('depositClient') || !el('clientBalanceHint') || el('depositClientWhatsapp')) return;
    const IDS = { chk: 'depositClientWhatsapp', label: 'depositClientWhatsappLabel', note: 'depositClientWhatsappNote' };
    insertAfter(el('clientBalanceHint'), waToggleHtml(IDS, 'form-group'));
    bindToggle(IDS);
    syncCheckbox(IDS, null);
    const safeClients = () => (typeof clientsList !== 'undefined' && Array.isArray(clientsList) ? clientsList : []);

    if (typeof openDepositModal === 'function') {
      const origOpen = openDepositModal;
      window.openDepositModal = function (...args) {
        const out = origOpen.apply(this, args);
        syncCheckbox(IDS, null);
        return out;
      };
    }
    if (typeof onClientSelect === 'function') {
      const origSelect = onClientSelect;
      window.onClientSelect = function (...args) {
        const out = origSelect.apply(this, args);
        const select = el('depositClient');
        syncCheckbox(IDS, select.value
          ? (safeClients().find((c) => c.id == select.value) || null) : null);
        return out;
      };
    }
    if (typeof confirmDeposit === 'function') {
      const origConfirm = confirmDeposit;
      window.confirmDeposit = async function (...args) {
        const depositType = el('depositType').value;
        const clientId = el('depositClient') ? el('depositClient').value : '';
        const amount = Number(el('depositAmount').value || 0);
        const method = el('depositWallet').value;
        const wantWa = !!(el(IDS.chk) && el(IDS.chk).checked);
        const client = safeClients().find((c) => c.id == clientId) || null;
        const { out, data } = await tapRoute('clients-payment', () => origConfirm.apply(this, args));
        if (depositType === 'debt_collection' && wantWa && client && client.phone
          && data && data.ok && Number.isFinite(Number(data.new_balance))) {
          sendViaShared({
            clientId: parseInt(clientId, 10), clientName: client.name || '', phone: client.phone,
            amount, method, remaining: data.new_balance,
          });
        }
        return out;
      };
    }
  }

  initPos();
  initClients();
  initSafe();
})();
