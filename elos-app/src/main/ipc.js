'use strict';

/**
 * قنوات IPC — القائمة الوحيدة، والمكان الوحيد الذي يكتب.
 *
 * الشاشة ترسل نيّة، لا نتيجة: {accessoryId, quantity, paymentMethod} للبيع،
 * {invoiceNumber, quantity, refundAmount} للمرتجع. لا سعر محسوب، ولا رقم
 * فاتورة، ولا كمية مشتقة. وكل ما يعود هو كائن نتيجة كامل جاهز للعرض.
 *
 * التسجيل هنا لا في main.js لسببين: (1) القائمة تصير قابلة للطباعة من مصدر
 * واحد، (2) الاختبار يشغّل نفس المعالجات بلا نافذة — فيمرّ من نفس الكود الذي
 * يمرّ منه المنتج، لا من نسخة تشبهه.
 *
 * ⚠️ لا قناة من هذه معرّضة في preload ولا يناديها الريندرر (contextIsolation
 * + sandbox، ولا invoke عام) — فهي غير قابلة للوصول من الشاشة أصلًا.
 * ومع ذلك لا تُسجَّل بلا جلسة: بلا `deps.session` لا يُسجَّل أي معالج
 * (main الحالي لا يمرّرها، فلا سطح مفتوح)، وبها يُرفض كل نداء بلا جلسة
 * حية. بيع/مرتجع/حذف ضمني بلا مصادقة لا يبقى مسجّلًا «احتياطًا».
 */

const { BackendError, asBusyError } = require('../backend/errors');
const { DbError } = require('../db/errors');
const { moneyDp } = require('../backend/money');
const { dayLedger } = require('../backend/ledger');
const P = require('./presenter');

/** الاتجاه دائمًا: الريندرر ينادي ← العملية الرئيسية تنفّذ. لا دفع من الرئيسية. */
const CHANNELS = Object.freeze({
  status: 'db:status',
  state: 'app:state',
  createItem: 'setup:create-item',
  stockIn: 'setup:stock-in',
  movements: 'setup:movements',
  sale: 'sale:submit',
  returnLookup: 'return:lookup',
  returnSubmit: 'return:submit',
  ledger: 'ledger:day',
  deviceCreate: 'device:create',
  deviceSell: 'device:sell',
  deviceList: 'device:list',
  clientList: 'client:list',
  clientGet: 'client:get',
  clientCreate: 'client:create',
  inventoryList: 'inventory:list',
});

/**
 * كل فشل يصل للواجهة بكوده ورسالته — لا نجاح صامت ولا رسالة عامة.
 *
 * آخر ما يعبر هذا الحدّ: خطأ SQLite الخام. `database is locked` ليس جوابًا
 * يُقال للكاشير، فيُترجم هنا إلى E_DB_BUSY بنفس الدالة التي تستخدمها
 * المعاملة (asBusyError) — تعريف واحد، وحدّان. لا إعادة محاولة: الرسالة
 * تطلب من المستخدم أن يعيد، والرمز جاهز لإعادة محاولة تُضاف لاحقًا هنا.
 */
function failure(err) {
  const e = asBusyError(err);
  const known = e instanceof BackendError || e instanceof DbError;
  return {
    ok: false,
    error: {
      code: known ? e.code : 'E_UNKNOWN',
      message: e && e.message ? e.message : String(e),
      details: known ? e.details : undefined,
    },
  };
}

/**
 * @param {{handle: Function}} ipc ipcMain الحقيقي، أو بديل في الاختبار
 * @param {{backend: Function, status?: Function, session?: Function}} deps
 *   backend() → {app, slice, returns} · session() → جلسة حية أو null
 */
function registerIpc(ipc, deps) {
  const backend = deps.backend;
  // بلا موفّر جلسة: لا تسجيل أصلًا — القنوات غير مستخدمة من الريندرر.
  if (typeof deps.session !== 'function') return CHANNELS;
  const run = (fn) => {
    try {
      const session = deps.session();
      if (!session || !(session.userId || session.username)) {
        return {
          ok: false,
          error: { code: 'E_FORBIDDEN', message: 'مطلوب تسجيل الدخول' },
        };
      }
      return { ok: true, data: fn(session) };
    } catch (err) { return failure(err); }
  };

  if (typeof deps.status === 'function') {
    ipc.handle(CHANNELS.status, () => {
      const gated = run(() => deps.status());
      return gated.ok ? gated.data : gated;
    });
  }

  // ── قراءة مشتركة للشاشات الثلاث ────────────────────────────────
  ipc.handle(CHANNELS.state, () => run(() => {
    const { app, slice } = backend();
    return P.appState(slice.state(), moneyDp(app.db));
  }));

  // ── التحضير: الصنف والمخزون ─────────────────────────────────────
  ipc.handle(CHANNELS.createItem, (_e, payload) => run(() => {
    const { slice } = backend();
    return slice.createItem(payload || {});
  }));

  ipc.handle(CHANNELS.stockIn, (_e, payload) => run(() => {
    const { slice } = backend();
    return slice.stockIn(payload || {});
  }));

  ipc.handle(CHANNELS.movements, (_e, itemId) => run(() => {
    const { slice } = backend();
    return {
      item: slice.getItem(itemId),
      movements: slice.movements(itemId),
      movementSum: slice.movementSum(itemId),
    };
  }));

  // ── البيع: نيّة فقط، والسعر من الكتالوج لا من الشاشة ────────────
  ipc.handle(CHANNELS.sale, (_e, intent) => run(() => {
    const { app, slice } = backend();
    const p = intent || {};
    const result = slice.createSale({
      itemId: p.accessoryId,
      quantity: p.quantity,
      paymentMethod: p.paymentMethod,
      // العميل اختياري: غيابه NULL، ووجوده يُتحقق منه في الـbackend
      clientId: p.clientId,
    });
    return P.sale(result, moneyDp(app.db));
  }));

  // ── المرتجع: الرقم يُحلّ إلى بيعة هنا، لا في الشاشة ─────────────
  // الرقم يحمل نوعه في الـbackend: ACC- إكسسوار، SAL- جهاز. الشاشة ترسل
  // رقمًا واحدًا، وتستقبل شكلًا واحدًا مع `kind` — ولا تفحص بادئات.
  ipc.handle(CHANNELS.returnLookup, (_e, intent) => run(() => {
    const { app, returns } = backend();
    return P.lookup(returns.lookupInvoice((intent || {}).invoiceNumber), moneyDp(app.db));
  }));

  ipc.handle(CHANNELS.returnSubmit, (_e, intent) => run(() => {
    const { app, returns } = backend();
    const p = intent || {};
    const found = returns.lookupInvoice(p.invoiceNumber);
    const result = found.kind === 'device'
      ? returns.createDeviceReturn({
        saleId: found.saleId,
        refundAmount: p.refundAmount,
        openQtySeen: p.openQtySeen,
      })
      : returns.createReturn({
        saleId: found.saleId,
        quantity: p.quantity,
        refundAmount: p.refundAmount,
        openQtySeen: p.openQtySeen,
      });
    return P.ret(result, moneyDp(app.db));
  }));

  // ── الجهاز: قائمة المتاح، إدخال، ثم بيع وحدة واحدة ────────────
  ipc.handle(CHANNELS.deviceList, () => run(() => {
    const { app, devices } = backend();
    return P.deviceList(devices.listInStock(), moneyDp(app.db));
  }));

  ipc.handle(CHANNELS.deviceCreate, (_e, payload) => run(() => {
    const { devices } = backend();
    return devices.createDevice(payload || {});
  }));

  ipc.handle(CHANNELS.deviceSell, (_e, intent) => run(() => {
    const { app, devices } = backend();
    const p = intent || {};
    const result = devices.sellDevice({
      deviceId: p.deviceId,
      sellPrice: p.sellPrice,
      discount: p.discount,
      paidNow: p.paidNow,
      clientId: p.clientId,
      paymentMethod: p.paymentMethod,
      walletId: p.walletId,
    });
    return P.deviceSale(result, moneyDp(app.db));
  }));

  // ── العملاء: قائمة، إنشاء، وفتح واحد ───────────────────────────
  ipc.handle(CHANNELS.clientList, (_e, intent) => run(() => {
    const { app, clients } = backend();
    return P.clientList(clients.list({ q: (intent || {}).q || '' }), moneyDp(app.db));
  }));

  ipc.handle(CHANNELS.clientGet, (_e, clientId) => run(() => {
    const { app, clients } = backend();
    return P.clientOne(clients.get(clientId), moneyDp(app.db));
  }));

  ipc.handle(CHANNELS.clientCreate, (_e, payload) => run(() => {
    const { app, clients } = backend();
    const p = payload || {};
    return P.clientOne(clients.create({
      name: p.name,
      phone: p.phone,
      address: p.address,
      notes: p.notes,
      category: p.category,
      clientType: p.clientType,
    }), moneyDp(app.db));
  }));

  // ── المخزون: جدول موحّد للأجهزة والإكسسوارات ───────────────────
  ipc.handle(CHANNELS.inventoryList, (_e, intent) => run(() => {
    const { app, inventory } = backend();
    const p = intent || {};
    return P.inventoryList(inventory.list({
      kind: p.kind || 'all',
      q: p.q || '',
      inStockOnly: p.inStockOnly === true,
    }), moneyDp(app.db));
  }));

  // ── الدفتر ─────────────────────────────────────────────────────
  ipc.handle(CHANNELS.ledger, (_e, intent) => run(() => {
    const { app } = backend();
    const result = dayLedger(app.db, { date: (intent || {}).date });
    return P.ledger(result, moneyDp(app.db));
  }));

  return CHANNELS;
}

module.exports = { CHANNELS, registerIpc, failure };
