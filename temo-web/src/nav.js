'use strict';
// The panel sidebar, in one place.
//
// Why: the operator nav used to be copy-pasted into every /op template. Each
// copy drifted — only the content editor's copy listed the content editor, the
// password page and 2FA. So the panel's own front page (/op) offered no way to
// reach the site editor at all: you had to know the URL. Anything added to the
// panel from now on belongs in this list, and every page gets it.
//
// Merchant templates used to hardcode their own shorter nav for the same
// reason and drifted the same way (no renew/password/backups entries); they
// now pass `nav: navMerchant` and this list is the only definition.
const op = [
  { href: '/op', label: 'الرئيسية' },
  { href: '/op/accounts', label: 'الحسابات' },
  { href: '/op/payments', label: 'الدفعات' },
  { href: '/op/licences', label: 'التراخيص' },
  { href: '/op/leads', label: 'الطلبات' },
  { href: '/op/content', label: 'الصفحة' },
  { href: '/op/releases', label: 'النسخ' },
  { href: '/op/audit', label: 'سجل الحركات' },
  { href: '/op/operators', label: 'المشغّلون' },
  { href: '/op/diagnostics', label: 'التشخيص' },
  { href: '/op/password', label: 'كلمة السر' },
  { href: '/op/totp', label: 'التحقق بخطوتين' },
];

const merchant = [
  { href: '/m', label: 'الرئيسية' },
  { href: '/m/renew', label: 'التجديد' },
  { href: '/m/history', label: 'الدفعات' },
  { href: '/m/backups', label: 'النسخ الاحتياطية' },
  { href: '/m/downloads', label: 'التحميل' },
  { href: '/m/support', label: 'الدعم' },
  { href: '/m/password', label: 'كلمة السر' },
];

module.exports = { op, merchant };
