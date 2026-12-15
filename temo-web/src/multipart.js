'use strict';

/**
 * قارئ `multipart/form-data` صغير ومحدود، لجزء ملف واحد فقط.
 *
 * لماذا مكتوب يدويًا: المستودع كله بثلاث تبعيات، وإضافة محلّل multipart كامل
 * مقابل حقل رفع واحد لا تستحقّ. لكن المكتوب يدويًا سطح خطر، فالتقييد هنا
 * مقصود وضيّق:
 *
 *   (١) جزء ملف **واحد** فقط. أي جزء آخر يُرفض ولا يُتجاهَل بصمت.
 *   (٢) النوع يُقرأ من البايتات الأولى (magic bytes) لا من `Content-Type`
 *       الذي يرسله المتصفح، ولا من امتداد الاسم.
 *   (٣) الحجم يُحدّه `express.raw` قبل أن يصل إلى هنا.
 *
 * ما لا يفعله: لا يكتب على القرص، ولا يثق باسم الملف. يُرجع بايتات فقط.
 */

/** حدود النوع المقبولة: البايتات الأولى التي تعرّف الصيغة فعليًا. */
const SIGNATURES = [
  { ext: 'webp', test: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  { ext: 'png', test: (b) => b.length > 8 && b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG' },
  { ext: 'jpg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
];

/** يستنتج الامتداد من البايتات، أو null لو لم تكن صورة مقبولة. */
function sniff(data) {
  for (const sig of SIGNATURES) {
    if (sig.test(data)) return sig.ext;
  }
  return null;
}

function boundaryOf(contentType) {
  const m = /boundary=(?:"([^"]{1,200})"|([^;]{1,200}))/i.exec(String(contentType || ''));
  const value = m && (m[1] || m[2]);
  return value ? value.trim() : null;
}

/**
 * يقرأ الطلب كاملًا ويُرجع `{ fields, file }`:
 *   - `fields`: الحقول النصّية (منها `_csrf`) ككائن، لأن جسم `multipart`
 *     لا يمرّ على محلّل `urlencoded`، وفحص CSRF يحتاج الحقل قبل المعالج.
 *   - `file`: الجزء الوحيد الذي يحمل ملفًا، أو null لو لم يكن هناك ملف.
 *
 * أكثر من ملف واحد يُرفض: حقل رفع واحد لا يحتاج أكثر، والرفض الصريح أصدق من
 * تجاهل صامت.
 */
function parse(body, contentType) {
  const boundary = boundaryOf(contentType);
  if (!boundary) throw new Error('الطلب مش من نوع form-data.');

  const full = Buffer.concat([Buffer.from('\r\n'), body]);
  const delim = Buffer.from('\r\n--' + boundary);

  const parts = [];
  let cursor = full.indexOf(delim);
  if (cursor === -1) throw new Error('الحدود مش موجودة في الطلب.');

  for (;;) {
    const start = cursor + delim.length;
    const next = full.indexOf(delim, start);
    if (next === -1) break;
    parts.push(full.subarray(start, next));
    cursor = next;
  }

  const fields = {};
  const files = [];

  for (const part of parts) {
    const slice = part.subarray(0, 2).toString('latin1') === '\r\n' ? part.subarray(2) : part;
    const split = slice.indexOf('\r\n\r\n');
    if (split === -1) continue;

    const headers = slice.subarray(0, split).toString('utf8');
    const data = slice.subarray(split + 4);

    const disp = /content-disposition:([^\r\n]*)/i.exec(headers);
    if (!disp) continue;
    const name = /name="([^"]*)"/i.exec(disp[1]);
    const filename = /filename="([^"]*)"/i.exec(disp[1]);
    if (!name) continue;

    if (filename) {
      files.push({ name: name[1], filename: filename[1], data });
    } else {
      fields[name[1]] = data.toString('utf8');
    }
  }

  if (files.length > 1) throw new Error('صورة واحدة في المرة.');
  return { fields, file: files[0] || null };
}

module.exports = { parse, sniff, boundaryOf, SIGNATURES };
