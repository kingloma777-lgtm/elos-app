'use strict';
// Clears the real screenshots from the live published page and puts the new
// honest copy in place. Runs on the host through the app's own content module,
// so it normalises and writes a normal publish audit row.
const siteContent = require('/home/insefljk/temo-web/src/site-content');

(async () => {
  const draft = await siteContent.getDraft();
  const c = draft.content;

  c.topbar = { text: 'السعر لكل فرع — من غير نسبة من مبيعاتك', href: '#plans' };
  c.hero.image = '';
  c.hero.image_alt = '';
  for (const s of c.screens) {
    s.image = '';
    s.alt = '';
  }
  c.sections.screens_title = 'شاشات البرنامج';
  c.sections.screens_intro =
    'بيع، مخزون، وتقارير — كل شاشة ليها مكانها هنا. الصور بتتحط أول ما تتوفر.';

  await siteContent.saveDraft(c, 'owner');
  const out = await siteContent.publish('owner');
  console.log('published version', out.version);
  console.log('hero image:', JSON.stringify(out.content.hero.image));
  console.log('screens with images:', out.content.screens.filter((s) => s.image).length);
  console.log('topbar:', JSON.stringify(out.content.topbar));
  process.exit(0);
})().catch((e) => {
  console.error('FAIL', e.message);
  process.exit(1);
});
