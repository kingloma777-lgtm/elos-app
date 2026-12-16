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
  for (const t of ['products', 'requests', 'settings']) $(`#tab-${t}`).hidden = t !== name;
  if (name === 'requests') loadRequests();
  if (name === 'settings') loadSettings();
}
document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
if (mode === 'requests') {
  document.querySelector('[data-tab="products"]').hidden = true;
  document.querySelector('[data-tab="settings"]').hidden = true;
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
  const b = $('#linkBanner');
  if (!link || link.linked) { b.hidden = true; return; }
  b.textContent = LINK_REASONS[link.reason] || 'المتجر العام لسه مش مربوط — الإعدادات محفوظة محليًا.';
  b.hidden = false;
}

// ── المنتجات ──
let page = 1; let total = 0; const PAGE_SIZE = 50;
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
  $('#pageInfo').textContent = `صفحة ${page} — ${total} منتج`;
  $('#items').innerHTML = (data.items || []).map((it) => `
    <div class="item">
      <input type="checkbox" class="pick" data-kind="${esc(it.kind)}" data-key="${esc(it.key)}">
      <div class="grow"><b>${esc(it.title)}</b>
        <div class="muted">${esc([it.storage, it.ram, it.condition, (it.colors || []).join('، ')].filter(Boolean).join(' · '))}
        · الكمية ${esc(it.quantity)} · صور ${esc(it.photo_count)}</div></div>
      <span class="price">${money(it.price)}</span>
      <input type="number" min="0" class="store-price" placeholder="سعر المتجر" value="${it.store_price == null ? '' : esc(it.store_price)}"
        data-kind="${esc(it.kind)}" data-key="${esc(it.key)}">
      <label><input type="checkbox" class="pub" ${it.published ? 'checked' : ''}
        data-kind="${esc(it.kind)}" data-key="${esc(it.key)}"> منشور</label>
      <button class="photos" data-kind="${esc(it.kind)}" data-key="${esc(it.key)}">الصور</button>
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
  const render = () => modal(`<h3>صور المنتج (${photos.length}/5)</h3>
    <div class="thumbs">${photos.map((p, i) => `<span><img src="${esc(p)}"><button data-del="${i}">حذف</button></span>`).join('')}</div>
    <p><input type="file" id="photoFiles" accept="image/jpeg,image/png,image/webp" multiple></p>
    <button id="photoSave" class="primary">حفظ الصور</button>`);
  render();
  $('#modalBody').onclick = async (e) => {
    if (e.target.dataset.del != null) { photos.splice(Number(e.target.dataset.del), 1); render(); }
    if (e.target.id === 'photoSave') {
      try { await post('store/photos', { kind, key, photos }); toast('اتحفظت الصور'); $('#modal').hidden = true; loadItems(); }
      catch (err) { toast(err.message); }
    }
  };
  $('#modalBody').onchange = async (e) => {
    if (e.target.id !== 'photoFiles') return;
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
document.querySelectorAll('#statusTabs .chip').forEach((c) => { c.onclick = () => {
  document.querySelectorAll('#statusTabs .chip').forEach((x) => x.classList.toggle('active', x === c));
  reqStatus = c.dataset.status; loadRequests(); }; });
async function loadRequests() {
  const data = await api('store-requests?status=' + reqStatus + '&page=1&page_size=50');
  const pending = (data.counts && data.counts.pending) || 0;
  const badge = $('#reqBadge'); badge.textContent = pending; badge.hidden = !pending;
  $('#requests').innerHTML = (data.items || []).map((r) => `
    <div class="req"><div class="grow">
      <b>${esc(r.item_title || r.kind)}</b> — ${money(r.item_price)}
      <div class="muted">${esc(r.customer_name)} · <span dir="ltr">${esc(r.customer_phone)}</span>
      · ${esc(r.created_at || '')} · الحالة: ${esc(r.status)}${r.available != null ? ` · المتاح: ${esc(r.available)}` : ''}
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
let settingsDomain = 'elos-store.com';
async function loadSettings() {
  const s = await api('store/settings');
  settingsDomain = s.domain || settingsDomain;
  const c = s.company || {}; const b = s.branch || {}; const f = $('#settingsForm');
  for (const k of ['slug', 'name', 'color', 'whatsapp', 'about', 'facebook', 'instagram']) f.elements[k].value = c[k] || '';
  f.elements.enabled.checked = !!c.enabled;
  f.elements.hide_prices.checked = !!c.hide_prices;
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
    showLink(s.link); toast('اتحفظت إعدادات المتجر');
  } catch (err) { $('#settingsMsg').textContent = err.message; }
};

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
