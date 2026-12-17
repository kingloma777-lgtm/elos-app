'use strict';

/**
 * 📟 ماسح الباركود (keyboard wedge) — كود مملوك.
 *
 * الماسح الفيزيائي يكتب الكود بسرعة بشرية مستحيلة ثم Enter. الخطر
 * الكلاسيكي: كتابة يدوية سريعة تُفسَّر مسحًا، أو مسح أثناء الكتابة في
 * حقل آخر فيُفسد النص، أو مسح مكرر مضاعف يضيف الصنف مرتين.
 * هنا منطق نقي قابل للاختبار بلا عتاد:
 *   • `createWedgeParser` — آلة حالة بالتوقيت: انفجار مفاتيح بفاصل
 *     ≤ maxGapMs وطول ≥ minLength وينتهي بـEnter/Tab = مسح؛ غير ذلك
 *     كتابة بشرية تُترك كما هي.
 *   • حارس تركيز: المسح يُقبل فقط حين التركيز على جسم الصفحة أو حقل
 *     بحث/باركود مخصص — لا أثناء تحرير حقل نصي آخر.
 *   • كبت التكرار: نفس الكود داخل نافذة قصيرة = duplicate لا إضافة.
 *   • `lookup` — بحث الكود في مخزون فرع الجهاز (إكسسوار barcode/
 *     short_code، جهاز IMEI/short_code، قطعة barcode) بشكل سطر POS،
 *     بلا تسريب فرع آخر وبلا سعر شراء. الغموض (نفس الكود لأكثر من
 *     صنف) يُرجع كل المرشحين بدل اختيار صامت خاطئ.
 */

const { currentBranchId } = require('./settings');

const DEFAULTS = { maxGapMs: 50, minLength: 4, maxLength: 64, dedupeMs: 800 };
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9\-_./]*$/;

function normalizeCode(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > DEFAULTS.maxLength || !CODE_RE.test(s)) return null;
  return s;
}

/**
 * @param {object} [opts] maxGapMs/minLength/dedupeMs/now
 * @returns {{feed(key:string, atMs?:number): (null|{type:string, code?:string}),
 *            reset(): void}}
 * feed يرجع {type:'scan',code} عند اكتمال مسح، {type:'duplicate',code}
 * عند تكرار داخل النافذة، وnull غير ذلك.
 */
function createWedgeParser(opts = {}) {
  const maxGapMs = opts.maxGapMs || DEFAULTS.maxGapMs;
  const minLength = opts.minLength || DEFAULTS.minLength;
  const dedupeMs = opts.dedupeMs == null ? DEFAULTS.dedupeMs : opts.dedupeMs;
  const now = opts.now || Date.now;
  let buf = '';
  let lastAt = 0;
  let burst = true; // كل الفواصل حتى الآن داخل حد الماسح
  let lastScan = { code: null, at: 0 };

  function reset() { buf = ''; lastAt = 0; burst = true; }

  function feed(key, atMs) {
    const at = atMs == null ? now() : atMs;
    if (key === 'Enter' || key === 'Tab') {
      const code = buf;
      const wasBurst = burst;
      reset();
      if (!wasBurst || code.length < minLength) return null;
      const normalized = normalizeCode(code);
      if (!normalized) return { type: 'invalid', code };
      if (dedupeMs > 0 && lastScan.code === normalized && at - lastScan.at < dedupeMs) {
        return { type: 'duplicate', code: normalized };
      }
      lastScan = { code: normalized, at };
      return { type: 'scan', code: normalized };
    }
    if (typeof key !== 'string' || key.length !== 1) { reset(); return null; }
    if (buf && at - lastAt > maxGapMs) burst = false;
    if (!buf) burst = true;
    buf += key;
    lastAt = at;
    if (buf.length > DEFAULTS.maxLength) reset();
    return null;
  }
  return { feed, reset };
}

/**
 * هل يُقبل مسح والتركيز على هذا العنصر؟ وصف نقي للعنصر:
 * {tag, type, dataset:{scanTarget}} — حقل بحث/باركود مخصص أو جسم
 * الصفحة يقبل؛ أي حقل تحرير آخر يرفض حتى لا يُفسد إدخال المستخدم.
 */
function focusAcceptsScan(el) {
  if (!el) return true;
  const tag = String(el.tag || '').toUpperCase();
  if (el.dataset && (el.dataset.scanTarget === '1' || el.dataset.scanTarget === true)) return true;
  if (tag === 'BODY' || tag === '') return true;
  if (tag === 'INPUT' && ['search', ''].includes(String(el.type || '').toLowerCase())
    && el.dataset && el.dataset.barcode === '1') return true;
  return !(tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable);
}

class ScannerError extends Error {
  constructor(code, message, status = 400) {
    super(message); this.name = 'ScannerError'; this.code = code; this.status = status;
  }
}

function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function hasColumn(db, table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}

/** بحث كود ممسوح في فرع الجهاز — مرشحون بشكل سطر POS. */
function lookup(db, rawCode) {
  const code = normalizeCode(rawCode);
  if (!code) throw new ScannerError('invalid_code', 'كود الباركود غير صحيح');
  const branch = Number(currentBranchId(db));
  const matches = [];

  if (tableExists(db, 'accessories')) {
    const rows = db.prepare(`SELECT id, name, quantity, sale_price, sell_price, branch_id
      FROM accessories WHERE (barcode = ? OR short_code = ?)
        AND COALESCE(is_active, 1) = 1`).all(code, code);
    for (const r of rows) {
      if (r.branch_id != null && Number(r.branch_id) !== branch) continue;
      matches.push({ kind: 'accessory', item_id: r.id, title: r.name,
        qty_available: Math.max(0, Number(r.quantity) || 0),
        unit_price: Number(r.sale_price) || Number(r.sell_price) || 0, sellable: (Number(r.quantity) || 0) > 0 });
    }
  }
  if (tableExists(db, 'devices')) {
    const short = hasColumn(db, 'devices', 'short_code') ? 'OR short_code = ?' : '';
    const rows = db.prepare(`SELECT id, type, model, storage, ram, color, condition, status,
        expected_price, branch_id FROM devices
      WHERE (imei1 = ? OR imei2 = ? ${short})`).all(...(short ? [code, code, code] : [code, code]));
    for (const r of rows) {
      if (r.branch_id != null && Number(r.branch_id) !== branch) continue;
      matches.push({ kind: 'device', item_id: r.id,
        title: [r.type, r.model, r.storage, r.ram, r.color].filter(Boolean).join(' '),
        qty_available: r.status === 'in_stock' ? 1 : 0,
        unit_price: Number(r.expected_price) || 0,
        sellable: r.status === 'in_stock', status: r.status });
    }
  }
  if (tableExists(db, 'repair_parts') && hasColumn(db, 'repair_parts', 'barcode')) {
    const active = hasColumn(db, 'repair_parts', 'is_active') ? 'AND COALESCE(is_active,1)=1' : '';
    const rows = db.prepare(`SELECT id, name, qty, sell_price, branch_id FROM repair_parts
      WHERE barcode = ? ${active}`).all(code);
    for (const r of rows) {
      if (r.branch_id != null && Number(r.branch_id) !== branch) continue;
      matches.push({ kind: 'repair_part', item_id: r.id, title: r.name,
        qty_available: Math.max(0, Math.floor(Number(r.qty) || 0)),
        unit_price: Number(r.sell_price) || 0, sellable: (Number(r.qty) || 0) >= 1 });
    }
  }
  return { ok: true, code, found: matches.length > 0, ambiguous: matches.length > 1, matches };
}

module.exports = { createWedgeParser, focusAcceptsScan, normalizeCode, lookup, ScannerError, DEFAULTS };
