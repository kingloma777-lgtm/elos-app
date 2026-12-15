// ═══════════════════════════════════════════════════════════════════════════
// discount-guard.js — حارس الخصم والسعر لكل سطر بيع (P3 D3)
// ───────────────────────────────────────────────────────────────────────────
// التصميم: docs/v5/P3-members-permissions-design.md §7.3 + §10.5 + القرار 3.
//
// بيتنادى لكل سطر (pos-checkout في db.js — المايسترو بيوصّله؛ و held_invoice_create
// في P4) قبل أي كتابة. الفشل = PermissionError بكود ثابت، والراوت يرجّع 403
// والطلب كله يترفض (مش سطر سطر).
//
// القواعد:
//   1. admin = من غير أي حد (نفس الديسكتوب: pos.js _getMaxDiscountPercent).
//   2. السعر الأساسي لازم يساوي السعر المسجّل للنوع (قطاعي/جملة) ± 0.01
//      → غير كده `price_mismatch` (قرار 4: «أي سطر سعره قبل الخصم مختلف يترفض»).
//   3. السعر النهائي أعلى من الأساسي = تعديل سعر مش خصم → لو canEditPrices=false
//      `price_edit_denied`. ولو السطر فيه `discount` صريح، النهائي لازم يساوي
//      (الأساسي − الخصم) ± 0.01، وإلا = تعديل سعر برضه.
//   4. الخصم الفعلي (الأساسي − النهائي) ÷ الأساسي × 100 ≤ maxDiscountPercent
//      (± 0.01 جنيه) → غير كده `discount_over_limit`.
//      maxDiscountPercent = 0 (أو مش متحدد) = بلا حد — دلالة الديسكتوب (قرار 3؛
//      الدعوات بتحوّل 0 → 5 في مكان تاني، مش هنا).
//   5. canEditPrices الافتراضي = مسموح إلا لو false صريح (نفس pos.js _canEditPrices).
//   6. استثناء (M3): جلسة impersonated لطلب requested_by_role='salesperson' = مش admin أبداً،
//      وحد الخصم الغايب/0 = 5%، وcanEditPrices لازم true صريح.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const EPS = 0.01; // تسامح التقريب: قرش واحد

class PermissionError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.name = 'PermissionError';
    this.code = code;
    this.status = 403;
    if (details) this.details = details;
  }
}

const PRICE_KINDS = Object.freeze(['retail', 'wholesale']);

function num(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function capabilitiesOf(session) {
  const p = session && session.permissions;
  return (p && typeof p === 'object' && p.capabilities && typeof p.capabilities === 'object') ? p.capabilities : {};
}

/**
 * @param {object} session  جلسة الديسكتوب {role, permissions:{capabilities:{maxDiscountPercent, canEditPrices}}}
 * @param {object} line     {basePrice, finalPrice, priceKind:'retail'|'wholesale', discount?}
 * @param {object} catalog  الأسعار المسجّلة للصنف {retail, wholesale}
 * @throws {PermissionError} code ∈ discount_over_limit | price_mismatch | price_edit_denied
 * @returns {{ok:true, discountPercent:number}}
 */
/**
 * M3 (مراجعة Fable): جلسة منتحَلة لطلب من بائع موبايل عمرها ما تاخد استثناء admin —
 * حتى لو اليوزر المربوط على الديسكتوب admin. وتفشل مقفولة: من غير حد خصم صريح (> 0)
 * = 5% (نفس افتراضي الدعوة — قرار 3)، ومن غير canEditPrices صريح = ممنوع تعديل السعر.
 */
const SALESPERSON_FALLBACK_DISCOUNT = 5;

function isImpersonatedSalesperson(session) {
  if (!session || !session.impersonated) return false;
  const meta = session.mobileRequest || {};
  const role = meta.requested_by_role || meta.requestedByRole || session.requestedByRole;
  return role === 'salesperson';
}

function assertLineWithinLimits(session, line, catalog) {
  const salesperson = isImpersonatedSalesperson(session);
  if (session && session.role === 'admin' && !salesperson) return { ok: true, discountPercent: 0, admin: true };

  line = line || {};
  catalog = catalog || {};
  const base = num(line.basePrice);
  const final = num(line.finalPrice);
  const kind = line.priceKind;

  // مدخلات مش أرقام أو سالبة = مانقدرش نثبت إنها مطابقة → رفض
  if (!Number.isFinite(base) || !Number.isFinite(final) || base < 0 || final < 0) {
    throw new PermissionError('price_mismatch', 'سعر السطر مش رقم صالح', { basePrice: line.basePrice, finalPrice: line.finalPrice });
  }
  if (!PRICE_KINDS.includes(kind)) {
    throw new PermissionError('price_mismatch', 'نوع السعر لازم قطاعي أو جملة', { priceKind: kind });
  }
  const registered = num(catalog[kind]);
  if (!Number.isFinite(registered) || Math.abs(base - registered) > EPS + 1e-9) {
    throw new PermissionError('price_mismatch', 'السعر الأساسي مختلف عن السعر المسجّل', { priceKind: kind, basePrice: base, registered: Number.isFinite(registered) ? registered : null });
  }

  const caps = capabilitiesOf(session);
  const canEditPrices = salesperson ? caps.canEditPrices === true : caps.canEditPrices !== false;

  // تعديل السعر (مش خصم): أعلى من الأساسي، أو مش مساوي (الأساسي − الخصم المعلن)
  if (!canEditPrices) {
    if (final > base + EPS + 1e-9) {
      throw new PermissionError('price_edit_denied', 'مش مسموح تعديل السعر', { basePrice: base, finalPrice: final });
    }
    if (line.discount !== undefined && line.discount !== null) {
      const d = num(line.discount);
      if (!Number.isFinite(d) || Math.abs((base - d) - final) > EPS + 1e-9) {
        throw new PermissionError('price_edit_denied', 'السعر النهائي مش مطابق للسعر بعد الخصم', { basePrice: base, discount: line.discount, finalPrice: final });
      }
    }
  }

  const discount = base - final;
  const pct = base > 0 && discount > 0 ? (discount / base) * 100 : 0;

  let maxPct = num(caps.maxDiscountPercent);
  if (salesperson && !(maxPct > 0)) maxPct = SALESPERSON_FALLBACK_DISCOUNT;
  if (Number.isFinite(maxPct) && maxPct > 0 && discount > 0) {
    const minAllowed = base * (1 - Math.min(maxPct, 100) / 100);
    if (final + EPS + 1e-9 < minAllowed) {
      throw new PermissionError('discount_over_limit', 'الخصم أكبر من المسموح', {
        maxPercent: maxPct, discountPercent: round2(pct), minPrice: round2(minAllowed),
      });
    }
  }

  return { ok: true, discountPercent: round2(pct) };
}

module.exports = { assertLineWithinLimits, PermissionError, EPS, SALESPERSON_FALLBACK_DISCOUNT, isImpersonatedSalesperson };

