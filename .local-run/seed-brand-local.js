// Seeds the three brand images into the LOCAL dev database so the layout can be
// checked before anything goes to the live site. Uses the same content-addressed
// naming as uploads.save, so the paths are identical to what the panel produces.
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = 'D:/temo/temo-web';
const siteContent = require(ROOT + '/src/site-content.js');
const uploads = require(ROOT + '/src/uploads.js');

const FILES = {
  wordmark: ['D:/temo/.local-run/brand/wordmark.webp', 'webp'],
  icon: ['D:/temo/.local-run/brand/icon.png', 'png'],
  share: ['D:/temo/.local-run/brand/share.jpg', 'jpg'],
};

(async () => {
  const brand = {};
  for (const [key, [file, ext]] of Object.entries(FILES)) {
    const data = fs.readFileSync(file);
    fs.mkdirSync(uploads.DIR, { recursive: true });
    const name = crypto.createHash('sha256').update(data).digest('hex').slice(0, 16) + '.' + ext;
    fs.writeFileSync(path.join(uploads.DIR, name), data);
    brand[key] = '/assets/uploads/' + name;
    console.log(key, '->', brand[key], data.length, 'bytes');
  }

  const draft = await siteContent.getDraft();
  const content = draft.content;
  content.brand = {
    ...content.brand,
    wordmark: brand.wordmark,
    icon: brand.icon,
    share: brand.share,
  };
  await siteContent.saveDraft(content, 'seed');
  const out = await siteContent.publish('seed');
  console.log('published version', out.version);
  process.exit(0);
})().catch((e) => {
  console.error('FAIL', e.message);
  process.exit(1);
});
