// Prepares the three brand assets from the owner's logo files:
//   wordmark.webp — white background removed, so it sits on the paper header
//   icon.png      — the square app mark, for the tab and the footer
//   share.jpg     — a 1200x630 card built from the logo, for WhatsApp/Facebook
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('D:/temo/temo-web/node_modules/playwright-core');

const SRC = {
  wordmark: 'C:/Users/eslam/.workbuddy-ai/clipboard-images/clipboard-2026-12-12T15-25-23-214Z-bb4635b7.jpg',
  icon: 'C:/Users/eslam/.workbuddy-ai/clipboard-images/clipboard-2026-12-12T15-25-23-217Z-25706101.png',
  combined: 'C:/Users/eslam/.workbuddy-ai/clipboard-images/clipboard-2026-12-12T15-25-23-220Z-f1b6abbd.jpg',
};
const OUT = 'D:/temo/.local-run/brand';

const toDataUrl = (file, mime) =>
  `data:${mime};base64,` + fs.readFileSync(file).toString('base64');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  await page.setContent('<html><body></body></html>');

  const result = await page.evaluate(
    async ({ wordmark, icon, combined }) => {
      const load = (src) =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('image failed'));
          img.src = src;
        });

      const canvasOf = (w, h) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
      };

      const out = { sizes: {}, files: {} };

      // ---- 1. wordmark: white -> transparent, then 2x scale by height ----
      const wm = await load(wordmark);
      out.sizes.wordmarkSource = [wm.naturalWidth, wm.naturalHeight];

      const targetH = 96;
      const targetW = Math.round((wm.naturalWidth / wm.naturalHeight) * targetH);
      const wc = canvasOf(targetW, targetH);
      const wctx = wc.getContext('2d', { willReadFrequently: true });
      wctx.imageSmoothingQuality = 'high';
      wctx.drawImage(wm, 0, 0, targetW, targetH);

      const data = wctx.getImageData(0, 0, targetW, targetH);
      const px = data.data;
      const WHITE = 250; // treat near-white as background
      for (let i = 0; i < px.length; i += 4) {
        const r = px[i];
        const g = px[i + 1];
        const b = px[i + 2];
        const mn = Math.min(r, g, b);
        let a = (WHITE - mn) / WHITE;
        if (a <= 0.02) {
          px[i + 3] = 0;
          continue;
        }
        a = Math.min(1, a);
        // un-premultiply against white so anti-aliased edges stay the ink colour
        px[i] = Math.max(0, Math.min(255, Math.round((r - 255 * (1 - a)) / a)));
        px[i + 1] = Math.max(0, Math.min(255, Math.round((g - 255 * (1 - a)) / a)));
        px[i + 2] = Math.max(0, Math.min(255, Math.round((b - 255 * (1 - a)) / a)));
        px[i + 3] = Math.round(a * 255);
      }
      wctx.putImageData(data, 0, 0);
      out.files.wordmark = wc.toDataURL('image/webp', 0.92).split(',')[1];
      out.sizes.wordmark = [targetW, targetH];

      // ---- 2. icon: square PNG, downscaled ----
      const ic = await load(icon);
      out.sizes.iconSource = [ic.naturalWidth, ic.naturalHeight];

      // 1) trim the white page margin the source file carries, 2) flood-fill the
      //    remaining white from the edges so the rounded corners are transparent
      //    instead of a white frame at 30px. White *inside* the mark survives.
      const probe = canvasOf(ic.naturalWidth, ic.naturalHeight);
      const pctx = probe.getContext('2d', { willReadFrequently: true });
      pctx.drawImage(ic, 0, 0);
      const pd = pctx.getImageData(0, 0, probe.width, probe.height).data;
      let minX = probe.width;
      let minY = probe.height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < probe.height; y++) {
        for (let x = 0; x < probe.width; x++) {
          const i = (y * probe.width + x) * 4;
          const white = pd[i] > 245 && pd[i + 1] > 245 && pd[i + 2] > 245;
          if (!white && pd[i + 3] > 10) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      out.sizes.iconBBox = [minX, minY, bw, bh];

      const icCanvas = canvasOf(192, 192);
      const ictx = icCanvas.getContext('2d', { willReadFrequently: true });
      ictx.imageSmoothingQuality = 'high';
      ictx.drawImage(ic, minX, minY, bw, bh, 0, 0, 192, 192);

      const id = ictx.getImageData(0, 0, 192, 192);
      const dd = id.data;
      const nearWhite = (i) => dd[i] > 205 && dd[i + 1] > 205 && dd[i + 2] > 205;
      const seen = new Uint8Array(192 * 192);
      const stack = [];
      for (let x = 0; x < 192; x++) stack.push(x, 0, x, 191);
      for (let y = 0; y < 192; y++) stack.push(0, y, 191, y);
      while (stack.length) {
        const y = stack.pop();
        const x = stack.pop();
        if (x < 0 || y < 0 || x > 191 || y > 191) continue;
        const p = y * 192 + x;
        if (seen[p]) continue;
        const i = p * 4;
        if (!nearWhite(i)) continue;
        seen[p] = 1;
        dd[i + 3] = 0;
        stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
      }
      ictx.putImageData(id, 0, 0);

      // The anti-aliased rim between the mark and the removed white stays light
      // grey and reads as a white hairline at 30px. Peel the light pixels that
      // touch transparency; the white receipt inside is enclosed, so it stays.
      for (let pass = 0; pass < 3; pass++) {
        const img2 = ictx.getImageData(0, 0, 192, 192);
        const p2 = img2.data;
        const clear = [];
        for (let y = 0; y < 192; y++) {
          for (let x = 0; x < 192; x++) {
            const i = (y * 192 + x) * 4;
            if (p2[i + 3] === 0) continue;
            const lum = (p2[i] + p2[i + 1] + p2[i + 2]) / 3;
            if (lum < 140) continue;
            const n =
              x === 0 || y === 0 || x === 191 || y === 191 ||
              (x > 0 && p2[i - 4 + 3] === 0) ||
              (x < 191 && p2[i + 4 + 3] === 0) ||
              (y > 0 && p2[i - 192 * 4 + 3] === 0) ||
              (y < 191 && p2[i + 192 * 4 + 3] === 0);
            if (n) clear.push(i);
          }
        }
        if (!clear.length) break;
        for (const i of clear) p2[i + 3] = 0;
        ictx.putImageData(img2, 0, 0);
      }

      out.files.icon = icCanvas.toDataURL('image/png').split(',')[1];

      // ---- 3. share card 1200x630 ----
      const card = canvasOf(1200, 630);
      const ctx = card.getContext('2d');
      ctx.fillStyle = '#f6f2ea';
      ctx.fillRect(0, 0, 1200, 630);

      // a single gold rule, the same accent the page uses
      ctx.fillStyle = '#d7a13c';
      ctx.fillRect(96, 96, 96, 8);

      const logoW = 620;
      const logoH = Math.round((targetH / targetW) * logoW);
      ctx.drawImage(wc, (1200 - logoW) / 2, 190, logoW, logoH);

      ctx.fillStyle = '#12181c';
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.font = '700 46px "Segoe UI", Tahoma, Arial, sans-serif';
      ctx.fillText('كاشير ومخزون لمحلات الموبيلات', 600, 470);
      ctx.fillStyle = '#5a666d';
      ctx.font = '400 30px "Segoe UI", Tahoma, Arial, sans-serif';
      ctx.fillText('بيشتغل من غير إنترنت — والبيانات على جهاز المحل', 600, 528);

      out.files.share = card.toDataURL('image/jpeg', 0.9).split(',')[1];
      out.sizes.share = [1200, 630];

      return out;
    },
    {
      wordmark: toDataUrl(SRC.wordmark, 'image/jpeg'),
      icon: toDataUrl(SRC.icon, 'image/png'),
      combined: toDataUrl(SRC.combined, 'image/jpeg'),
    }
  );

  const write = (name, b64) => {
    const buf = Buffer.from(b64, 'base64');
    fs.writeFileSync(path.join(OUT, name), buf);
    return buf.length;
  };

  console.log('sources:', JSON.stringify(result.sizes));
  console.log('wordmark.webp', write('wordmark.webp', result.files.wordmark), 'bytes');
  console.log('icon.png', write('icon.png', result.files.icon), 'bytes');
  console.log('share.jpg', write('share.jpg', result.files.share), 'bytes');

  await browser.close();
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
