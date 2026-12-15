'use strict';

/**
 * فاحص الريندرر — منطق واحد يستخدمه t31 (الحساب عمومًا) وt54 (المال).
 *
 * لماذا ملف مشترك: نسختان من نفس الفاحص تنحرفان. النسخة التي تُختبر على
 * نماذج معلومة هي نفسها التي تُطبَّق على الملفات، وإلا مرّ الفحص لأنه لا
 * يرى شيئًا.
 */

/**
 * يفرّغ التعليقات ونصوص السلاسل من المصدر، ويُبقي تعابير `${...}` داخل
 * القوالب كودًا — لأن `${a * b}` حساب مخفي في نص.
 */
function codeOnly(src) {
  const out = src.split('');
  const n = src.length;

  const blank = (a, b) => {
    for (let k = Math.max(0, a); k < Math.min(b, n); k += 1) {
      if (out[k] !== '\n') out[k] = ' ';
    }
  };

  function str(i, quote) {
    let j = i + 1;
    while (j < n) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === quote) break;
      j += 1;
    }
    blank(i + 1, j);
    return Math.min(j + 1, n);
  }

  function tpl(i) {
    let j = i + 1;
    let textStart = j;
    while (j < n) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === '`') { blank(textStart, j); return j + 1; }
      if (src[j] === '$' && src[j + 1] === '{') {
        blank(textStart, j);
        const end = code(j + 2, true);
        j = end + 1;
        textStart = j;
        continue;
      }
      j += 1;
    }
    blank(textStart, n);
    return n;
  }

  function code(i, stopAtBrace) {
    let depth = 0;
    while (i < n) {
      const c = src[i];
      const d = src[i + 1];

      if (c === '/' && d === '/') {
        const j = src.indexOf('\n', i);
        const e = j < 0 ? n : j;
        blank(i, e);
        i = e;
        continue;
      }
      if (c === '/' && d === '*') {
        const j = src.indexOf('*/', i + 2);
        const e = j < 0 ? n : j + 2;
        blank(i, e);
        i = e;
        continue;
      }
      // تعبير نمطي: محتواه ليس حسابًا.
      //
      // بلا هذا كان `-quantity` داخل `/^accessories\/(\d+)\/add-quantity$/`
      // يُقرأ طرحًا على كمية، و`(\d+)` يُقرأ جمعًا — فيُرفض جسرٌ لا يحسب
      // شيئًا. والتمييز هنا بالقاعدة المعروفة: `/` تبدأ تعبيرًا نمطيًّا إذا
      // كان ما قبلها بداية تعبير (قوس، فاصلة، نقطتان، مُعامل، أو كلمة مفتاحية).
      if (c === '/' && startsRegex(i)) {
        i = regex(i);
        continue;
      }
      if (c === "'" || c === '"') { i = str(i, c); continue; }
      if (c === '`') { i = tpl(i); continue; }
      if (c === '{') { depth += 1; i += 1; continue; }
      if (c === '}') {
        if (stopAtBrace && depth === 0) return i;
        depth -= 1;
        i += 1;
        continue;
      }
      i += 1;
    }
    return i;
  }

  /** آخر حرف غير مسافة قبل `i`، وما قبله كلمة — لتحديد «بداية تعبير». */
  function startsRegex(i) {
    let k = i - 1;
    while (k >= 0 && /\s/.test(src[k])) k -= 1;
    if (k < 0) return true;
    if ('(,=:[!&|?{};+-*%~^<>'.includes(src[k])) return true;
    if (/[\w$]/.test(src[k])) {
      let w = k;
      while (w >= 0 && /[\w$]/.test(src[w])) w -= 1;
      const word = src.slice(w + 1, k + 1);
      return ['return', 'typeof', 'instanceof', 'case', 'in', 'of', 'delete', 'void',
        'new', 'do', 'else', 'yield', 'await'].includes(word);
    }
    return false;
  }

  /** يفرّغ التعبير النمطي كاملًا (بحدَّيه) ويُرجع ما بعد `/` الخاتمة. */
  function regex(i) {
    let j = i + 1;
    let inClass = false;
    while (j < n) {
      const ch = src[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === '\n') break;                    // تعبير غير مغلق — نتوقف
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) { blank(i, j + 1); return j + 1; }
      j += 1;
    }
    blank(i, Math.min(j, n));
    return Math.min(j, n);
  }

  code(0, false);
  return out.join('');
}

/** القواعد: كل واحدة سببها مكتوب، والرسالة تسمّي السطر. */
const BANNED = [
  { re: /\*\*/, why: 'أُس' },
  { re: /[*/%]/, why: 'ضرب أو قسمة أو باقي' },
  { re: /\+\+|--/, why: 'زيادة أو نقصان' },
  { re: /(?<=[\w$)\]])\s*[+\-]\s*(?=[\w$.([])/, why: 'جمع أو طرح بين معاملين' },
  { re: /\b(?:toFixed|toPrecision|parseFloat|parseInt|Math|Number|valueAsNumber|reduce)\b/, why: 'تحويل رقمي أو تقريب' },
  { re: /\b(?:require|process|Buffer|globalThis)\b/, why: 'وصول إلى Node' },
  { re: /\bipcRenderer\b/, why: 'نداء IPC مباشر' },
];

/**
 * @param {string} source
 * @returns {{line:number, why:string, text:string}[]}
 */
function violations(source) {
  const code = codeOnly(source);
  const codeLines = code.split('\n');
  const srcLines = source.split('\n');
  const found = [];
  for (const rule of BANNED) {
    codeLines.forEach((line, idx) => {
      if (rule.re.test(line)) {
        // السطر يُعرض كما كُتب لا كما فُرّغ: الرسالة يجب أن تُشير إلى الكود
        found.push({ line: idx + 1, why: rule.why, text: (srcLines[idx] || '').trim().slice(0, 120) });
      }
    });
  }
  return found;
}

// ── المال تحديدًا: تحويلات رقمية، وعمليات على سطر يذكر مالًا ────────────
const MONEY = [
  { re: /\btoFixed\b/, why: 'تقريب' },
  { re: /\btoPrecision\b/, why: 'تقريب' },
  { re: /\bparseFloat\b|\bparseInt\b/, why: 'تحويل نص إلى رقم' },
  { re: /\bNumber\s*\(/, why: 'تحويل إلى رقم' },
  { re: /\bMath\./, why: 'رياضيات' },
  { re: /\bvalueAsNumber\b/, why: 'قراءة رقم من الحقل' },
];

const MONEY_WORDS = /(price|total|amount|refund|discount|balance|fee|cost|سعر|إجمالي|مبلغ|رصيد|استرداد|خصم)/i;

/**
 * @param {string} source
 * @returns {{line:number, why:string, text:string}[]}
 */
function moneyViolations(source) {
  const codeLines = codeOnly(source).split('\n');
  const srcLines = source.split('\n');
  const found = [];

  codeLines.forEach((line, idx) => {
    for (const rule of MONEY) {
      if (rule.re.test(line)) found.push({ line: idx + 1, why: rule.why, text: (srcLines[idx] || '').trim() });
    }
    if (MONEY_WORDS.test(line) && /[*/%]/.test(line)) {
      found.push({ line: idx + 1, why: 'عملية على كلمة مال', text: (srcLines[idx] || '').trim() });
    }
  });

  return found;
}

module.exports = { codeOnly, BANNED, violations, MONEY, MONEY_WORDS, moneyViolations };
