// 🔓 أوامر فتح درج الكاش — كل طابعة/درج بيفهم أمر مختلف شوية، فالإعدادات بتختار
// واحد من دول (أو أمر مخصص). التنفيذ نفسه (الكتابة الخام في الـspooler) في
// platform.kickCashDrawer لأنه ويندوز بس.
//
// ESC p m t1 t2: m = البن (0 = بن 2، 1 = بن 5)، t1/t2 = مدة النبضة ×2 مللي ثانية.
// DLE DC4 1 m t: أمر النبضة الفوري (Epson وأغلب الطابعات المتوافقة).

const CASH_DRAWER_PRESETS = {
  both: [27, 112, 0, 25, 250, 27, 112, 1, 25, 250], // الافتراضي — البنّين بنبضة 50ms
  pin2: [27, 112, 0, 25, 250],
  pin5: [27, 112, 1, 25, 250],
  long: [27, 112, 0, 100, 250, 27, 112, 1, 100, 250], // نبضة أطول 200ms لأدراج تقيلة
  ascii: [27, 112, 48, 55, 121], // m بصيغة ASCII '0' — بعض الطابعات الصيني
  dle: [16, 20, 1, 0, 5, 16, 20, 1, 1, 5] // DLE DC4 فوري للبنّين
};

/** نص أمر مخصص («27,112,0,25,250» أو «1B 70 00 19 FA») → مصفوفة بايتات أو null */
function parseCustomBytes(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const parts = s.split(/[\s,;]+/).filter(Boolean);
  if (!parts.length || parts.length > 64) return null;
  // hex بس لو فيه حرف (A-F) أو 0x — غير كده عشري، عشان «16 20 10» ماتتقريش غلط
  const looksHex = parts.some(p => /^0x/i.test(p) || /[a-f]/i.test(p));
  const out = parts.map(p => {
    const v = looksHex ? parseInt(p.replace(/^0x/i, ''), 16) : Number(p);
    return Number.isInteger(v) && v >= 0 && v <= 255 ? v : NaN;
  });
  return out.some(Number.isNaN) ? null : out;
}

/** (command, custom) من الإعدادات → { bytes } أو { error }. bytes = null يعني الافتراضي. */
function resolveCashDrawerBytes(command, custom) {
  const c = String(command || 'both');
  if (c === 'both' || !c) return { bytes: null };
  if (c === 'custom') {
    const b = parseCustomBytes(custom);
    return b ? { bytes: b } : { error: 'الأمر المخصص لدرج الكاش مش صحيح — اكتب أرقام زي 27,112,0,25,250' };
  }
  return CASH_DRAWER_PRESETS[c] ? { bytes: CASH_DRAWER_PRESETS[c] } : { bytes: null };
}

module.exports = { CASH_DRAWER_PRESETS, parseCustomBytes, resolveCashDrawerBytes };

