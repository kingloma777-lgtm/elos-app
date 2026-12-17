'use strict';
/* واجهة متجر المحل — كود مملوك (S5). البيانات كلها من مسارات elos-db://
   الموجودة؛ لا مسار جديد ولا نجاح سحابي مُلفَّق: الربط الخارجي BLOCKED
   وسببه يظهر كما هو. */
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => `${Number(v || 0).toLocaleString('ar-EG')} ج.م`;
const mode = new URLSearchParams(location.search).get('mode');

async function api(path, opts = {}) {
  // لا fetch هنا: بوابة الشبكة تمنعه خارج net/. IPC عبر storeBridge فقط،
  // وmain يتحقق من قائمة المسارات وينفذ نفس معالج elos-db داخليًا.
  if (!window.storeBridge || !window.storeBridge.api) throw new Error('storeBridge unavailable');
  const res = await window.storeBridge.api(path, {
    method: opts.method || 'GET',
    body: opts.body || null,
    sessionId: localStorage.getItem('sessionId'),
  });
  const data = (res && res.data) || {};
  if (!res.ok || data.ok === false) throw new Error(data.error || data.message || `خطأ ${res.status}`);
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; setTimeout(() => { t.hidden = true; }, 3500); }
function modal(html) { $('#modalBody').innerHTML = html; $('#modal').hidden = false; }
$('#modalClose').onclick = () => { $('#modal').hidden = true; };

// ── التبويبات ──
function showTab(name) {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  for (const t of ['products', 'requests', 'settings', 'storefront']) $(`#tab-${t}`).hidden = t !== name;
  if (name === 'requests') loadRequests();
  if (name === 'settings') loadSettings();
  if (name === 'storefront') { loadStorefront(); loadSfOrders(); }
}
document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
if (mode === 'requests') {
  document.querySelector('[data-tab="products"]').hidden = true;
  document.querySelector('[data-tab="settings"]').hidden = true;
  document.querySelector('[data-tab="storefront"]').hidden = true;
}

// ── حالة الربط: صدق كامل، لا provisioning مُلفَّق ──
const LINK_REASONS = {
  no_slug: 'اكتب اسم لينك المتجر واحفظه عشان يبدأ الربط.',
  branch: 'الربط بيتم من جهاز الفرع الرئيسي — ده فرع غير رئيسي، والإعدادات اتحفظت محليًا.',
  no_proxy: 'خدمة مزامنة المتجر مش متضبطة على الجهاز ده — الإعدادات اتحفظت محليًا والمتجر العام لسه مش منشور.',
  need_admin: 'الربط محتاج حساب أدمن يحفظ مرة — الإعدادات اتحفظت محليًا.',
  failed: 'الربط الخارجي فشل — الإعدادات اتحفظت محليًا، جرّب تاني بعدين.',
};
function showLink(link) {
  lastLink = link || lastLink;
  const b = $('#linkBanner');
  if (!link || link.linked) { b.hidden = true; return; }
  b.textContent = LINK_REASONS[link.reason] || 'المتجر العام لسه مش مربوط — الإعدادات محفوظة محليًا.';
  b.hidden = false;
}

// ── المنتجات ──
let page = 1; let total = 0; const PAGE_SIZE = 50;
let itemsByKey = {};
async function loadSummary() {
  const s = await api('store/summary');
  const t = s.total || {};
  $('#summaryCards').innerHTML = [
    ['متاح للعرض', t.available], ['منشور', t.published], ['منشور بلا صورة', t.no_photo],
  ].map(([label, v]) => `<div class="card"><b>${esc(v || 0)}</b><span>${label}</span></div>`).join('');
}
async function loadItems() {
  const q = new URLSearchParams({
    section: $('#section').value, q: $('#search').value.trim(),
    published: $('#published').value, page, page_size: PAGE_SIZE,
  });
  const data = await api('store/items?' + q);
  total = data.total || 0;
  itemsByKey = {};
  for (const it of data.items || []) itemsByKey[it.kind + '|' + it.key] = it;
  const all = $('#selectAll'); if (all) all.checked = false;
  $('#pageInfo').textContent = `صفحة ${page} — ${total} منتج`;
  $('#items').innerHTML = (data.items || []).map((it) => `
    <div class="item">
      <input type="checkbox" class="pick" data-kind="${esc(it.kind)}" data-key="${esc(it.key)}">
      <div class="grow"><b>${esc(it.title)}</b>
        <div class="muted">${esc([it.storage, it.ram, it.condition, (it.colors || []).join('، ')].filter(Boolean).join(' · '))}
        · الكمية ${esc(it.quantity)} · صور ${esc(it.photo_count)}</div></div>
      <span class="price" title="سعر البيع">${money(it.base_price != null ? it.base_price : it.price)}</span>
      <input type="number" min="0" class="store-price" placeholder="سعر المتجر" value="${it.store_price == null ? '' : esc(it.store_price)}"
        data-kind="${esc(it.kind)}" data-key="${esc(it.key)}">
      <label><input type="checkbox" class="pub" ${it.published ? 'checked' : ''}
        data-kind="${esc(it.kind)}" data-key="${esc(it.key)}"> منشور</label>
      <button class="photos" data-kind="${esc(it.kind)}" data-key="${esc(it.key)}">الصور والوصف</button>
    </div>`).join('') || '<p class="muted">مفيش منتجات هنا.</p>';
  document.querySelectorAll('.pub').forEach((c) => { c.onchange = async () => {
    try { await post('store/listing', { kind: c.dataset.kind, key: c.dataset.key, published: c.checked }); loadSummary(); }
    catch (e) { toast(e.message); c.checked = !c.checked; } }; });
  document.querySelectorAll('.store-price').forEach((inp) => { inp.onchange = async () => {
    try { await post('store/listing', { kind: inp.dataset.kind, key: inp.dataset.key, store_price: inp.value === '' ? null : Number(inp.value) }); toast('اتحفظ سعر المتجر'); }
    catch (e) { toast(e.message); } }; });
  document.querySelectorAll('.photos').forEach((b) => { b.onclick = () => openPhotos(b.dataset.kind, b.dataset.key); });
}
async function bulk(published) {
  const picks = [...document.querySelectorAll('.pick:checked')];
  if (!picks.length) return toast('اختار منتج واحد على الأقل');
  const kind = picks[0].dataset.kind;
  try {
    const r = await post('store/listings-bulk', { kind, keys: picks.map((p) => p.dataset.key).slice(0, 500), published });
    toast(`تم ${published ? 'نشر' : 'إخفاء'} ${r.count} منتج`); loadItems(); loadSummary();
  } catch (e) { toast(e.message); }
}
$('#selectAll').onchange = (e) => {
  document.querySelectorAll('.pick').forEach((c) => { c.checked = e.target.checked; });
};
$('#bulkPublish').onclick = () => bulk(true);
$('#bulkHide').onclick = () => bulk(false);
$('#section').onchange = $('#published').onchange = () => { page = 1; loadItems(); };
let searchTimer; $('#search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { page = 1; loadItems(); }, 300); };
$('#prevPage').onclick = () => { if (page > 1) { page -= 1; loadItems(); } };
$('#nextPage').onclick = () => { if (page * PAGE_SIZE < total) { page += 1; loadItems(); } };

// ── الصور: حتى 5، ضغط في العميل ──
async function openPhotos(kind, key) {
  const data = await api('store/photos?kind=' + encodeURIComponent(kind) + '&key=' + encodeURIComponent(key));
  let photos = data.photos || [];
  const item = itemsByKey[kind + '|' + key] || {};
  let description = item.description || '';
  const render = () => modal(`<h3>صور المنتج ووصفه (${photos.length}/5)</h3>
    <div class="thumbs">${photos.map((p, i) => `<span><img src="${esc(p)}"><button data-del="${i}">حذف</button></span>`).join('')}</div>
    <p><input type="file" id="photoFiles" accept="image/jpeg,image/png,image/webp" multiple></p>
    <label>وصف المنتج <textarea id="photoDesc" maxlength="500" rows="3">${esc(description)}</textarea></label>
    <button id="photoSave" class="primary">حفظ الصور والوصف</button>`);
  render();
  $('#modalBody').onclick = async (e) => {
    const descEl = $('#photoDesc');
    if (descEl) description = descEl.value;
    if (e.target.dataset.del != null) { photos.splice(Number(e.target.dataset.del), 1); render(); }
    if (e.target.id === 'photoSave') {
      try {
        await post('store/photos', { kind, key, photos });
        if (description.trim() !== (item.description || '')) {
          await post('store/listing', { kind, key, description: description.trim() });
        }
        toast('اتحفظت الصور والوصف'); $('#modal').hidden = true; loadItems();
      } catch (err) { toast(err.message); }
    }
  };
  $('#modalBody').onchange = async (e) => {
    if (e.target.id !== 'photoFiles') return;
    const descEl = $('#photoDesc'); if (descEl) description = descEl.value;
    for (const file of [...e.target.files].slice(0, 5 - photos.length)) photos.push(await compress(file));
    render();
  };
}
function compress(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1200 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

// ── طلبات الحجز ──
let reqStatus = 'pending';
let reqPage = 1; let reqTotal = 0; const REQ_PAGE_SIZE = 50;
const REQ_STATUS_LABEL = { pending: 'قيد الانتظار', accepted: 'مقبولة', rejected: 'مرفوضة', expired: 'منتهية', all: 'الكل' };
document.querySelectorAll('#statusTabs .chip').forEach((c) => { c.onclick = () => {
  document.querySelectorAll('#statusTabs .chip').forEach((x) => x.classList.toggle('active', x === c));
  reqStatus = c.dataset.status; reqPage = 1; loadRequests(); }; });
$('#reqPrev').onclick = () => { if (reqPage > 1) { reqPage -= 1; loadRequests(); } };
$('#reqNext').onclick = () => { if (reqPage * REQ_PAGE_SIZE < reqTotal) { reqPage += 1; loadRequests(); } };
async function loadRequests() {
  const data = await api('store-requests?status=' + reqStatus + '&page=' + reqPage + '&page_size=' + REQ_PAGE_SIZE);
  reqTotal = data.total || 0;
  $('#reqPageInfo').textContent = `صفحة ${reqPage} — ${reqTotal} طلب`;
  const counts = data.counts || {};
  document.querySelectorAll('#statusTabs .chip').forEach((c) => {
    const n = c.dataset.status === 'all'
      ? ['pending', 'accepted', 'rejected', 'expired'].reduce((sum, k) => sum + (Number(counts[k]) || 0), 0)
      : (Number(counts[c.dataset.status]) || 0);
    c.textContent = `${REQ_STATUS_LABEL[c.dataset.status]} (${n})`;
  });
  const pending = counts.pending || 0;
  const badge = $('#reqBadge'); badge.textContent = pending; badge.hidden = !pending;
  $('#requests').innerHTML = (data.items || []).map((r) => `
    <div class="req"><div class="grow">
      <b>${esc(r.item_title || r.kind)}</b> — ${money(r.item_price)}
      <div class="muted">${esc(r.customer_name)} · <span dir="ltr">${esc(r.customer_phone)}</span>
      · ${esc(r.created_at || '')} · الحالة: ${esc(REQ_STATUS_LABEL[r.status] || r.status)}${r.available != null ? ` · المتاح: ${esc(r.available)}` : ''}
      ${r.hold_number ? ` · حجز ${esc(r.hold_number)} حتى ${esc(r.hold_expires_at || '')}` : ''}</div>
      ${r.note ? `<div>${esc(r.note)}</div>` : ''}</div>
      ${r.status === 'pending' ? `<button class="accept primary" data-id="${esc(r.id)}">قبول وحجز 24 ساعة</button>
      <button class="reject" data-id="${esc(r.id)}">رفض</button>` : ''}
      <button class="wa" data-phone="${esc(String(r.customer_phone || '').replace(/\D/g, ''))}">واتساب يدوي</button>
    </div>`).join('') || '<p class="muted">مفيش طلبات في الحالة دي.</p>';
  document.querySelectorAll('.accept').forEach((b) => { b.onclick = () => openAccept(b.dataset.id); });
  document.querySelectorAll('.reject').forEach((b) => { b.onclick = () => openReject(b.dataset.id); });
  document.querySelectorAll('.wa').forEach((b) => { b.onclick = () => {
    if (window.storeBridge && window.storeBridge.openWhatsApp) window.storeBridge.openWhatsApp(b.dataset.phone);
  }; });
}
async function openAccept(id) {
  const c = await api('store-requests/candidates?id=' + encodeURIComponent(id));
  const devices = c.devices || [];
  modal(`<h3>قبول الطلب — حجز 24 ساعة</h3>
    ${devices.length ? `<label>القطعة <select id="accDevice">${devices.map((d) =>
      `<option value="${esc(d.device_id)}">${esc(d.label)} — ${money(d.price)}</option>`).join('')}</select></label>` : ''}
    ${c.accessory ? `<p class="muted">${esc(c.accessory.name)} — المتاح ${esc(c.accessory.available_qty)}</p>` : ''}
    <label>السعر (اختياري) <input id="accPrice" type="number" min="0"></label>
    <label>رسالة للزائر (اختيارية) <input id="accNote"></label>
    <button id="accGo" class="primary">تأكيد القبول</button>`);
  $('#accGo').onclick = async () => {
    try {
      const body = { id }; // UUID نصّي — Number() كان يحوّله NaN فيفشل القبول دائمًا
      const sel = $('#accDevice'); if (sel) body.device_id = Number(sel.value);
      if ($('#accPrice').value) body.unit_price = Number($('#accPrice').value);
      if ($('#accNote').value) body.note = $('#accNote').value;
      const r = await post('store-requests/accept', body);
      toast(r.duplicate ? 'الطلب مقبول قبل كده — نفس الحجز' : `اتحجز برقم ${r.held ? r.held.number : ''} لمدة 24 ساعة`);
      $('#modal').hidden = true; loadRequests();
    } catch (e) { toast(e.message); }
  };
}
function openReject(id) {
  modal(`<h3>رفض الطلب</h3><label>سبب/رسالة للزائر <input id="rejNote"></label>
    <button id="rejGo" class="primary">تأكيد الرفض</button>`);
  $('#rejGo').onclick = async () => {
    try {
      const r = await post('store-requests/reject', { id, note: $('#rejNote').value || undefined });
      toast(r.duplicate ? 'الطلب مرفوض قبل كده' : 'اترفض الطلب');
      $('#modal').hidden = true; loadRequests();
    } catch (e) { toast(e.message); }
  };
}

// ── الإعدادات ──
let settingsDomain = 'inseka.net';
let lastLink = null;
async function loadSettings() {
  const s = await api('store/settings');
  settingsDomain = s.domain || settingsDomain;
  const c = s.company || {}; const b = s.branch || {}; const f = $('#settingsForm');
  for (const k of ['slug', 'name', 'color', 'whatsapp', 'about', 'facebook', 'instagram']) f.elements[k].value = c[k] || '';
  f.elements.enabled.checked = !!c.enabled;
  f.elements.hide_prices.checked = !!c.hide_prices;
  f.elements.show_new.checked = c.show_new !== false;
  f.elements.show_used.checked = c.show_used !== false;
  f.elements.show_accessories.checked = c.show_accessories !== false;
  f.elements.show_parts.checked = c.show_parts !== false;
  const d = s.defaults || {};
  f.elements.name.placeholder = d.name || '';
  f.elements.whatsapp.placeholder = d.whatsapp || '';
  f.elements.branch_address.placeholder = d.address || '';
  $('#logoHint').textContent = d.logo_ok
    ? 'لوجو المتجر هو شعار المحل اللي في الإعدادات.'
    : (d.has_logo
      ? 'شعار المحل اللي في الإعدادات ماينفعش للمتجر — لازم صورة JPEG أو PNG أو WebP أصغر من 1.5 ميجا.'
      : 'المتجر من غير لوجو — ضيف شعار المحل من الإعدادات وهيظهر في المتجر لوحده.');
  lastLink = s.link || null;
  $('#settingsDirty').hidden = true;
  f.elements.branch_visible.checked = b.visible !== false;
  f.elements.branch_address.value = b.address || '';
  f.elements.branch_hours.value = b.hours || '';
  f.elements.branch_whatsapp.value = b.whatsapp || '';
  f.elements.branch_map_url.value = b.map_url || '';
  slugPreview(); showLink(s.link);
}
function slugPreview() {
  const slug = $('#settingsForm').elements.slug.value.trim();
  $('#slugPreview').textContent = slug
    ? `العنوان بعد الربط: ${slug}.${settingsDomain} — معاينة بس لحد ما الربط الخارجي يشتغل`
    : 'اكتب اسم اللينك عشان تشوف العنوان.';
}
$('#settingsForm').elements.slug.oninput = slugPreview;
$('#settingsForm').addEventListener('input', () => { $('#settingsDirty').hidden = false; });
$('#settingsForm').addEventListener('change', () => { $('#settingsDirty').hidden = false; });
$('#copySlug').onclick = async () => {
  const slug = $('#settingsForm').elements.slug.value.trim();
  if (!slug) return toast('اكتب اسم اللينك الأول');
  try {
    await navigator.clipboard.writeText(`${slug}.${settingsDomain}`);
    toast(lastLink && lastLink.linked
      ? 'اتنسخ لينك المتجر'
      : 'اتنسخ العنوان المتوقع — المتجر لسه مش منشور للزباين');
  } catch (_e) { toast('تعذر نسخ اللينك'); }
};
$('#settingsForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    company: {
      enabled: f.elements.enabled.checked, slug: f.elements.slug.value.trim(),
      name: f.elements.name.value, color: f.elements.color.value,
      whatsapp: f.elements.whatsapp.value, about: f.elements.about.value,
      facebook: f.elements.facebook.value, instagram: f.elements.instagram.value,
      hide_prices: f.elements.hide_prices.checked,
      show_new: f.elements.show_new.checked,
      show_used: f.elements.show_used.checked,
      show_accessories: f.elements.show_accessories.checked,
      show_parts: f.elements.show_parts.checked,
    },
    branch: {
      visible: f.elements.branch_visible.checked, address: f.elements.branch_address.value,
      hours: f.elements.branch_hours.value, whatsapp: f.elements.branch_whatsapp.value,
      map_url: f.elements.branch_map_url.value,
    },
  };
  try {
    const s = await post('store/settings', body);
    $('#settingsMsg').textContent = 'اتحفظت الإعدادات محليًا.';
    lastLink = s.link || null;
    $('#settingsDirty').hidden = true;
    showLink(s.link); toast('اتحفظت إعدادات المتجر');
  } catch (err) { $('#settingsMsg').textContent = err.message; }
};


// ── معاينة متجر العميل: كتالوج/سلة/checkout/تتبّع (storefront/*) ──
// السلة تعيش في localStorage فتبقى بعد التحديث وإعادة الفتح؛ الأسعار
// والتوفر يُعاد التحقق منهما من الخادم عند كل عرض وإرسال.
let sfPage = 1; let sfTotal = 0; const SF_PAGE_SIZE = 24;
let sfCart = [];
try { sfCart = JSON.parse(localStorage.getItem('temoSfCart') || '[]'); } catch (_e) { sfCart = []; }
let sfIdem = localStorage.getItem('temoSfIdem') || '';
function sfSaveCart() {
  localStorage.setItem('temoSfCart', JSON.stringify(sfCart));
  const n = sfCart.reduce((a, l) => a + l.qty, 0);
  const b = $('#cartBadge'); b.textContent = n; b.hidden = !n;
}
const AVAIL_LABEL = { in: 'متوفر', low: 'كمية محدودة', out: 'غير متوفر' };
async function loadStorefront() {
  const q = new URLSearchParams({ section: $('#sfSection').value, q: $('#sfSearch').value.trim(),
    sort: $('#sfSort').value, page: sfPage, page_size: SF_PAGE_SIZE });
  try {
    const data = await api('storefront/catalog?' + q);
    sfTotal = data.total || 0;
    const shop = data.shop || {};
    const banner = $('#sfShop');
    banner.hidden = false;
    banner.textContent = `${shop.name || ''}${shop.hours ? ' · ' + shop.hours : ''}${shop.address ? ' · ' + shop.address : ''} — معاينة محلية، النشر العام لسه منفصل`;
    $('#sfPageInfo').textContent = `صفحة ${sfPage} — ${sfTotal} منتج`;
    $('#sfItems').innerHTML = (data.items || []).map((it) => `
      <article class="sf-card ${it.orderable ? '' : 'sf-out'}">
        <h4>${esc(it.title)}</h4>
        <div class="muted">${esc([it.storage, it.ram, it.condition, it.brand, (it.colors || []).join('، ')].filter(Boolean).join(' · '))}</div>
        ${it.description ? `<div>${esc(it.description)}</div>` : ''}
        <div class="price">${it.price == null ? 'السعر عند الطلب' : money(it.price)}</div>
        <div class="muted">${AVAIL_LABEL[it.availability] || ''} (${esc(it.available_qty)})</div>
        <button class="sf-add primary" data-kind="${esc(it.kind)}" data-key="${esc(it.key)}"
          data-title="${esc(it.title)}" ${it.orderable ? '' : 'disabled'}>أضف للسلة</button>
      </article>`).join('') || '<p class="muted">مفيش منتجات منشورة مطابقة.</p>';
    document.querySelectorAll('.sf-add').forEach((b) => { b.onclick = () => sfAdd(b.dataset); });
  } catch (e) {
    $('#sfItems').innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
  renderSfCart();
}
function sfAdd(d) {
  const line = sfCart.find((l) => l.kind === d.kind && l.key === d.key);
  if (d.kind === 'device' && line) return toast('الجهاز ده في السلة أصلًا — قطعة واحدة');
  if (line) line.qty = Math.min(99, line.qty + 1);
  else sfCart.push({ kind: d.kind, key: d.key, title: d.title, qty: 1 });
  sfSaveCart(); renderSfCart(); toast('اتضاف للسلة');
}
async function renderSfCart() {
  sfSaveCart();
  if (!sfCart.length) { $('#sfCart').innerHTML = '<p class="muted">السلة فارغة.</p>'; $('#sfCartTotal').textContent = ''; return; }
  let validated = null;
  try { validated = await post('storefront/cart', { cart: sfCart }); } catch (e) { /* يعرض الخام */ }
  const byId = {};
  if (validated) for (const l of validated.lines || []) byId[l.kind + '|' + l.key] = l;
  const problems = {};
  if (validated) for (const pr of validated.problems || []) problems[pr.kind + '|' + pr.key] = pr.message;
  $('#sfCart').innerHTML = sfCart.map((l, i) => {
    const v = byId[l.kind + '|' + l.key];
    return `<div class="sf-line"><span class="grow"><b>${esc(l.title || l.key)}</b>
      ${v && v.unit_price != null ? `<span class="muted">${money(v.unit_price)}</span>` : ''}
      ${problems[l.kind + '|' + l.key] ? `<div class="muted">${esc(problems[l.kind + '|' + l.key])}</div>` : ''}</span>
      <span class="sf-qty"><button data-dec="${i}">−</button><b>${esc(l.qty)}</b><button data-inc="${i}">+</button></span>
      <button data-del-line="${i}">حذف</button></div>`;
  }).join('');
  $('#sfCartTotal').textContent = validated && validated.total != null
    ? `الإجمالي: ${money(validated.total)}` : '';
  document.querySelectorAll('[data-inc]').forEach((b) => { b.onclick = () => {
    const l = sfCart[Number(b.dataset.inc)];
    if (l.kind === 'device') return toast('قطعة واحدة بس');
    l.qty = Math.min(99, l.qty + 1); renderSfCart(); }; });
  document.querySelectorAll('[data-dec]').forEach((b) => { b.onclick = () => {
    const l = sfCart[Number(b.dataset.dec)]; l.qty -= 1;
    if (l.qty < 1) sfCart.splice(Number(b.dataset.dec), 1);
    renderSfCart(); }; });
  document.querySelectorAll('[data-del-line]').forEach((b) => { b.onclick = () => {
    sfCart.splice(Number(b.dataset.delLine), 1); renderSfCart(); }; });
}
$('#sfRefresh').onclick = () => loadStorefront();
$('#sfSection').onchange = $('#sfSort').onchange = () => { sfPage = 1; loadStorefront(); };
let sfSearchTimer;
$('#sfSearch').oninput = () => { clearTimeout(sfSearchTimer);
  sfSearchTimer = setTimeout(() => { sfPage = 1; loadStorefront(); }, 300); };
$('#sfPrev').onclick = () => { if (sfPage > 1) { sfPage -= 1; loadStorefront(); } };
$('#sfNext').onclick = () => { if (sfPage * SF_PAGE_SIZE < sfTotal) { sfPage += 1; loadStorefront(); } };
// ماسح wedge: انفجار مفاتيح + Enter في حقل البحث = بحث كود فوري
let sfWedge = { buf: '', last: 0, burst: true };
$('#sfSearch').addEventListener('keydown', async (e) => {
  const now = Date.now();
  if (e.key === 'Enter' && sfWedge.burst && sfWedge.buf.length >= 4) {
    e.preventDefault();
    const code = sfWedge.buf; sfWedge = { buf: '', last: 0, burst: true };
    try {
      const r = await post('scanner/lookup', { code });
      toast(r.found ? `المسح: ${r.matches.map((m) => m.title).join('، ')}` : `الكود ${code} مش موجود في المخزون`);
      $('#sfSearch').value = code; sfPage = 1; loadStorefront();
    } catch (err) { toast(err.message); }
    return;
  }
  if (e.key.length === 1) {
    if (sfWedge.buf && now - sfWedge.last > 50) sfWedge.burst = false;
    if (!sfWedge.buf) sfWedge.burst = true;
    sfWedge.buf += e.key; sfWedge.last = now;
  }
});
$('#sfCheckout').onsubmit = async (e) => {
  e.preventDefault();
  if (!sfCart.length) return toast('السلة فارغة');
  const f = e.target; const btn = $('#sfSubmit');
  if (!sfIdem) { sfIdem = 'sf-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('temoSfIdem', sfIdem); }
  btn.disabled = true;
  try {
    const r = await post('storefront/checkout', {
      customer: { name: f.elements.name.value, phone: f.elements.phone.value },
      note: f.elements.note.value || undefined,
      cart: sfCart.map((l) => ({ kind: l.kind, key: l.key, qty: l.qty })),
      idempotency_key: sfIdem,
    });
    $('#sfMsg').textContent = `اتسجّل طلبك بكود ${r.order.code} — المحل هيرد عليك. تتبّعه بنفس الكود.`;
    sfCart = []; sfIdem = ''; localStorage.removeItem('temoSfIdem');
    renderSfCart(); loadSfOrders();
  } catch (err) { $('#sfMsg').textContent = err.message; }
  finally { btn.disabled = false; }
};
$('#sfTrack').onclick = async () => {
  try {
    const r = await api('storefront/order?code=' + encodeURIComponent($('#sfTrackCode').value.trim()));
    const o = r.order;
    $('#sfTrackOut').innerHTML = `الحالة: <b>${esc(o.status)}</b>`
      + (o.total != null ? ` · الإجمالي ${money(o.total)}` : '')
      + `<br>${(o.items || []).map((i) => `${esc(i.title)} × ${esc(i.qty)}`).join('، ')}`
      + (o.decision_note ? `<br>${esc(o.decision_note)}` : '');
  } catch (err) { $('#sfTrackOut').textContent = err.message; }
};
async function loadSfOrders() {
  try {
    const data = await api('storefront/orders?status=pending&page=1&page_size=20');
    $('#sfOrders').innerHTML = (data.items || []).map((o) => `
      <div class="sf-line"><span class="grow"><b>${esc(o.code)}</b> ${esc(o.customer_name)}
        <span dir="ltr">${esc(o.customer_phone)}</span>
        <div class="muted">${(o.items || []).map((i) => `${esc(i.title)} × ${esc(i.qty)}`).join('، ')}
        ${o.total != null ? '· ' + money(o.total) : ''}</div></span>
        <button class="sf-accept primary" data-id="${esc(o.id)}">قبول وحجز</button>
        <button class="sf-reject" data-id="${esc(o.id)}">رفض</button></div>`).join('')
      || '<p class="muted">مفيش طلبات متجر معلّقة.</p>';
    document.querySelectorAll('.sf-accept').forEach((b) => { b.onclick = async () => {
      try { const r = await post('storefront/orders/accept', { id: b.dataset.id });
        toast(`اتحجز برقم ${r.held ? r.held.number : ''}`); loadSfOrders(); loadStorefront(); }
      catch (err) { toast(err.message); } }; });
    document.querySelectorAll('.sf-reject').forEach((b) => { b.onclick = async () => {
      try { await post('storefront/orders/reject', { id: b.dataset.id }); loadSfOrders(); }
      catch (err) { toast(err.message); } }; });
  } catch (e) { $('#sfOrders').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
}

// ── إقلاع: طلبات معلّقة تفتح تبويبها الأول ──
(async () => {
  try {
    const count = await api('store-requests/count');
    const badge = $('#reqBadge');
    badge.textContent = count.pending || 0; badge.hidden = !count.pending;
    if (mode === 'requests' || count.pending > 0) showTab('requests');
    else { loadSummary(); loadItems(); }
    const s = await api('store/settings').catch(() => null);
    if (s) showLink(s.link);
  } catch (e) { toast(e.message); }
})();
