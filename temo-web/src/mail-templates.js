'use strict';
// Transactional mail templates (plain + HTML, always both: a code mail that
// only renders in one client is a code the owner cannot read). Arabic RTL,
// Temo identity (dark green #0a2e2a / cream #f6f2ea / copper #d7a13c), no external assets, no links that
// carry a code, and no sensitive data beyond the code itself — never a
// password, licence key, WhatsApp number or account detail.
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function shell({ title, intro, code, expiryLine, extraLines }) {
  const text = [
    intro,
    '',
    code,
    '',
    expiryLine,
    'متشاركش الكود ده مع أي حد. دعم تيمو عمره ما هيطلب منك الكود.',
    'لو أنت مطلبتش الكود ده، تجاهل الرسالة — مفيش حاجة هتتغير.',
    ...(extraLines || []),
    '',
    'تيمو',
  ].join('\n');
  const extraHtml = (extraLines || [])
    .map((line) => '<p style="margin:0 0 8px;color:#44555c;font-size:14px;line-height:1.8">'
      + escapeHtml(line) + '</p>')
    .join('');
  const html = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + escapeHtml(title) + '</title></head>'
    + '<body style="margin:0;padding:24px;background:#f6f2ea;font-family:Segoe UI,Tahoma,Arial,sans-serif">'
    + '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e4dccb;'
    + 'border-radius:14px;padding:28px">'
    + '<div style="font-size:20px;font-weight:bold;color:#f6f2ea;background:#0a2e2a;border-radius:10px;padding:12px 16px;margin-bottom:16px">تيمو'
    + '<span style="color:#d7a13c">.</span></div>'
    + '<p style="margin:0 0 16px;color:#0a2e2a;font-size:15px;line-height:1.9">'
    + escapeHtml(intro) + '</p>'
    + '<div dir="ltr" style="text-align:center;font-size:34px;font-weight:bold;letter-spacing:8px;'
    + 'color:#0a2e2a;background:#f6f2ea;border:1px dashed #d7a13c;border-radius:10px;'
    + 'padding:16px 8px;margin:0 0 16px">' + escapeHtml(code) + '</div>'
    + '<p style="margin:0 0 8px;color:#44555c;font-size:14px;line-height:1.8">'
    + escapeHtml(expiryLine) + '</p>'
    + '<p style="margin:0 0 8px;color:#44555c;font-size:14px;line-height:1.8">'
    + 'متشاركش الكود ده مع أي حد. دعم تيمو عمره ما هيطلب منك الكود.</p>'
    + '<p style="margin:0 0 8px;color:#44555c;font-size:14px;line-height:1.8">'
    + 'لو أنت مطلبتش الكود ده، تجاهل الرسالة — مفيش حاجة هتتغير.</p>'
    + extraHtml
    + '</div></body></html>';
  return { subject: title, text, html };
}

function passwordResetMail({ code, shopName }) {
  return shell({
    title: 'كود استرجاع كلمة سر تيمو',
    intro: 'أهلًا' + (shopName ? ' — ' + shopName : '')
      + '، كود استرجاع كلمة سر برنامج تيمو هو:',
    code,
    expiryLine: 'الكود صالح لمدة ١٠ دقائق ولمرة واحدة. اكتبه في شاشة «نسيت كلمة السر» في البرنامج، وبعدها حدّد كلمة سر جديدة.',
  });
}

function ownerEmailVerifyMail({ code, shopName, minutes }) {
  return shell({
    title: 'كود تأكيد بريد صاحب المحل في تيمو',
    intro: 'أهلًا' + (shopName ? ' — ' + shopName : '')
      + '، كود تأكيد بريد صاحب المحل لاسترجاع كلمة سر برنامج تيمو هو:',
    code,
    expiryLine: 'الكود صالح لمدة ' + minutes + ' دقيقة ولمرة واحدة. البريد ده مش هيبقى بريد الاسترجاع إلا بعد إدخال الكود.',
    extraLines: ['لو البريد ده مش بتاعك أو مطلبتش التأكيد، تجاهل الرسالة وكلّم دعم تيمو.'],
  });
}

function ownerEmailChangedMail({ shopName, isNewAddress }) {
  const intro = isNewAddress
    ? 'تم تأكيد البريد ده كبريد صاحب المحل لاسترجاع كلمة سر برنامج تيمو'
      + (shopName ? ' (' + shopName + ')' : '') + '.'
    : 'تم تغيير بريد صاحب المحل المسجل لاسترجاع كلمة سر برنامج تيمو'
      + (shopName ? ' (' + shopName + ')' : '') + '، والبريد ده مبقاش هو بريد الاسترجاع.';
  const lines = [
    'أي كود استرجاع قديم اتلغى. لو التغيير ده مش منك، كلّم دعم تيمو فورًا.',
    'دعم تيمو عمره ما هيطلب منك كلمة السر أو أي كود.',
  ];
  const text = [intro, '', ...lines, '', 'تيمو'].join('\n');
  const html = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">'
    + '<title>تغيير بريد صاحب المحل في تيمو</title></head>'
    + '<body style="margin:0;padding:24px;background:#f6f2ea;font-family:Segoe UI,Tahoma,Arial,sans-serif">'
    + '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e4dccb;'
    + 'border-radius:14px;padding:28px">'
    + '<div style="font-size:20px;font-weight:bold;color:#f6f2ea;background:#0a2e2a;border-radius:10px;padding:12px 16px;margin-bottom:16px">تيمو'
    + '<span style="color:#d7a13c">.</span></div>'
    + '<p style="margin:0 0 12px;color:#0a2e2a;font-size:15px;line-height:1.9">'
    + escapeHtml(intro) + '</p>'
    + lines.map((l) => '<p style="margin:0 0 8px;color:#44555c;font-size:14px;line-height:1.8">'
      + escapeHtml(l) + '</p>').join('')
    + '</div></body></html>';
  return { subject: 'تغيير بريد صاحب المحل في تيمو', text, html };
}

module.exports = { passwordResetMail, ownerEmailVerifyMail, ownerEmailChangedMail, escapeHtml };
