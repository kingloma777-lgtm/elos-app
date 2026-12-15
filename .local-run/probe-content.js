// Reproduces the failure that `getPublished` swallows, and prints it.
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const sc = require('D:/temo/temo-web/src/site-content.js');
const db = require('D:/temo/temo-web/src/db.js');

(async () => {
  console.log('defaults keys:', Object.keys(sc.defaults()).join(','));
  try {
    const out = sc.normalise({});
    console.log('normalise({}) ok, modules:', out.modules && out.modules.length);
  } catch (e) {
    console.log('normalise({}) threw:', e.message);
  }
  const r = await db.one('SELECT published FROM site_content WHERE id = 1');
  const stored = typeof r.published === 'string' ? JSON.parse(r.published) : r.published;
  console.log('stored keys:', Object.keys(stored).join(','));
  try {
    const out = sc.normalise(stored);
    console.log('normalise(stored) ok, modules:', out.modules && out.modules.length);
  } catch (e) {
    console.log('normalise(stored) threw:', e.message, '\n', e.stack.split('\n').slice(0, 4).join('\n'));
  }
  process.exit(0);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
