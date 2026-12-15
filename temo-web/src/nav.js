'use strict';
// The panel sidebar, in one place.
//
// Why: the operator nav used to be copy-pasted into every /op template. Each
// copy drifted — only the content editor's copy listed the content editor, the
// password page and 2FA. So the panel's own front page (/op) offered no way to
// reach the site editor at all: you had to know the URL. Anything added to the
// panel from now on belongs in this list, and every page gets it.
const op = [
  { href: '/op', label: 'الحسابات' },
  { href: '/op/leads', label: 'الطلبات' },
  { href: '/op/content', label: 'الصفحة' },
  { href: '/op/releases', label: 'النسخ' },
  { href: '/op/diagnostics', label: 'التشخيص' },
  { href: '/op/password', label: 'كلمة السر' },
  { href: '/op/totp', label: 'التحقق بخطوتين' },
];

const merchant = [
  { href: '/m', label: 'الحساب' },
  { href: '/m/renew', label: 'التجديد' },
  { href: '/m/history', label: 'السجل' },
  { href: '/m/downloads', label: 'التحميل' },
];

module.exports = { op, merchant };
