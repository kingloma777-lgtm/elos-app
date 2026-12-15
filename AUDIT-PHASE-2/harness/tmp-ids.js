'use strict';
/**
 * Flow: inventory → "إضافة جهاز" → read the form, fill the minimum the form
 * itself marks required, submit, and record what the user sees + what the DB got.
 */
const fs = require('fs');
const path = require('path');
const { launch, goto, shot, OUT } = require('./lib/ui');

(async () => {
  const { app, win, seed } = await launch();
  const frame = await goto(app, win, seed.sessionId, 'inventory');
  if (!frame) throw new Error('inventory did not load');
  await win.waitForTimeout(1200);

  const addBtn = frame.locator('button, .btn').filter({ hasText: 'إضافة جهاز' }).first();
  await addBtn.click({ timeout: 8000 });
  await win.waitForTimeout(1500);

  const form = await frame.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight);
    const txt = (el) => (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    const modal = [...document.querySelectorAll('.modal, [class*="modal"], dialog, .drawer')].filter(vis).pop();
    return {
      hasModal: !!modal,
      title: modal ? txt(modal).slice(0, 160) : null,
      fields: [...document.querySelectorAll('input, select, textarea')].filter(vis).map((e) => ({
        id: e.id || null, type: e.type, ph: e.placeholder || null, req: e.required || false, label: (e.closest('label') ? txt(e.closest('label')) : '') || null,
      })).slice(0, 24),
      buttons: [...document.querySelectorAll('button, .btn')].filter(vis).map(txt).filter(Boolean).slice(0, 16),
    };
  });
  console.log(JSON.stringify(form.fields.map(f=>f.id)));
  await shot(win, 'new-inventory-add-form.png');
  await app.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
