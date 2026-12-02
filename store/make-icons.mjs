/**
 * Regenerates every Closerly brand image the app and the Play listing use.
 *
 *   npm i --no-save sharp puppeteer-core && node store/make-icons.mjs
 *
 * Writes:
 *   store/mark.svg                       the mark on its own, for designers
 *   store/play/icon-512.png              the Play listing icon
 *   store/wordmark-white.png             mark + "Closerly" in white (feature graphic)
 *   assets/images/icon.png               the app icon (iOS, and Expo's default)
 *   assets/images/android-icon-*.png     the adaptive icon's three layers
 *   assets/images/splash-icon.png        mark + wordmark, for the splash screen
 *   assets/images/logo.png               mark + wordmark, for the intro screen
 *   assets/images/favicon.png            Expo web's favicon
 *
 * The mark is two hearts leaning in, the smaller tucked behind the larger with
 * a thin cut between them, so it reads as two shapes, not one blob, even as a
 * one-colour silhouette. It is drawn here as SVG, so every size is rendered
 * from vectors and the set can never drift apart.
 *
 * Colours are the app's own: the couple gradient (`gradients.duo` in
 * constants/tokens.ts, #D63C58 → #6E5AC8). The wordmark is set in Plus Jakarta
 * Sans ExtraBold, the app's display face, rendered by Chrome so the real font
 * is used. Set CHROME_PATH if Chrome isn't in one of the usual places.
 *
 * Play's icon rules: 512x512, 32-bit PNG, sRGB, under 1MB, a full square with
 * no rounded corners or drop shadow of its own. Android masks the outer ~25% of
 * an adaptive icon, so foreground and monochrome art sit in the middle.
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import puppeteer from 'puppeteer-core';
import sharp from 'sharp';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const A = (p) => resolve(APP, 'assets/images', p);
const S = (p) => resolve(APP, 'store', p);
await mkdir(S('play'), { recursive: true });

const ROSE = '#D63C58';
const IRIS = '#6E5AC8';

// ── The mark ───────────────────────────────────────────────────────────────

/** A heart in a 100x100 box, point at the bottom. */
const HEART = 'M50 89C24 72 6 56 6 35C6 20 17 9 30.5 9C39.5 9 46 14 50 21C54 14 60.5 9 69.5 9C83 9 94 20 94 35C94 56 76 72 50 89Z';
const BACK = 'translate(0 24) rotate(12 50 50) scale(0.72)';
const FRONT = 'translate(56 4) rotate(-10 50 50) scale(0.76)';
/** Width of the cut between the hearts, in the front heart's own units. */
const GAP = 9;

/**
 * The mark as SVG, 130x110 viewBox.
 * `front`/`back` are fills; `backOpacity` lets the colour version recede.
 */
function markSvg({ front, back, backOpacity = 1, size = 1024, defs = '' }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${Math.round((size * 110) / 130)}" viewBox="0 0 130 110">
  <defs>${defs}
    <mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="130" height="110">
      <rect width="130" height="110" fill="#fff"/>
      <path d="${HEART}" transform="${FRONT}" fill="#000" stroke="#000" stroke-width="${GAP}" stroke-linejoin="round"/>
    </mask>
  </defs>
  <g mask="url(#cut)"><path d="${HEART}" transform="${BACK}" fill="${back}" fill-opacity="${backOpacity}"/></g>
  <path d="${HEART}" transform="${FRONT}" fill="${front}"/>
</svg>`;
}

const DUO_DEF = `<linearGradient id="duo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${ROSE}"/><stop offset="1" stop-color="${IRIS}"/></linearGradient>`;
const WHITE_MARK = markSvg({ front: '#fff', back: '#fff', backOpacity: 0.62 });
const SOLID_MARK = markSvg({ front: '#fff', back: '#fff' });
const COLOR_MARK = markSvg({ front: 'url(#duo)', back: ROSE, backOpacity: 0.55, defs: DUO_DEF });

/** A mark, trimmed to its ink and scaled to `width`. */
const markPng = async (svg, width) =>
  sharp(Buffer.from(svg), { density: 300 }).trim({ threshold: 1 }).resize({ width }).png().toBuffer();

const GRAD = (size) =>
  Buffer.from(
    `<svg width="${size}" height="${size}"><defs>${DUO_DEF}</defs><rect width="${size}" height="${size}" fill="url(#duo)"/></svg>`
  );

/** The gradient square with the white mark centred, its width a share of the square. */
const iconPng = async (size, share) =>
  sharp(GRAD(size))
    .composite([{ input: await markPng(WHITE_MARK, Math.round(size * share)), gravity: 'center' }])
    .flatten()
    .toColorspace('srgb')
    .png()
    .toBuffer();

/** `art` centred on a transparent square. */
const onClear = async (size, art) =>
  sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: art, gravity: 'center' }])
    .png()
    .toBuffer();

await writeFile(S('mark.svg'), COLOR_MARK);

// 1. Play listing icon and app icon: same art, 512 and 1024.
await sharp(await iconPng(512, 0.62)).ensureAlpha().toFile(S('play/icon-512.png'));
await sharp(await iconPng(1024, 0.62)).toFile(A('icon.png'));
await sharp(await iconPng(48, 0.66)).toFile(A('favicon.png'));

// 2. Adaptive icon. The background is the plain gradient; the foreground and
//    the monochrome (themed icons, and the notification icon) keep the mark
//    inside the 66% safe zone.
await sharp(GRAD(1024)).png().toFile(A('android-icon-background.png'));
await writeFile(A('android-icon-foreground.png'), await onClear(1024, await markPng(WHITE_MARK, 520)));
await writeFile(A('android-icon-monochrome.png'), await onClear(1024, await markPng(SOLID_MARK, 520)));

// ── Lockups: mark + "Closerly", rendered in Chrome for the real font ───────

function findChrome() {
  return [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ]
    .filter(Boolean)
    .find((p) => existsSync(p));
}

/** Inlined, because a page set from a string can't load file:// fonts. */
const FONT = `data:font/ttf;base64,${(
  await readFile(resolve(APP, 'node_modules/@expo-google-fonts/plus-jakarta-sans/800ExtraBold/PlusJakartaSans_800ExtraBold.ttf'))
).toString('base64')}`;

/**
 * A lockup on a transparent page. `stacked` puts the mark over the word (splash,
 * intro); otherwise they sit side by side (feature graphic).
 */
function lockupHtml({ mark, color, stacked }) {
  const word = color === 'gradient'
    ? `background:linear-gradient(135deg,${ROSE},${IRIS});-webkit-background-clip:text;background-clip:text;color:transparent;`
    : `color:${color};`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: 'PJS'; font-weight: 800; src: url('${FONT}'); }
    html, body { margin: 0; background: transparent; }
    #l { display: inline-flex; align-items: center; padding: 40px;
         flex-direction: ${stacked ? 'column' : 'row'}; gap: ${stacked ? 0 : 44}px; }
    #l svg { width: ${stacked ? 420 : 300}px; height: auto; display: block; ${stacked ? 'margin-bottom: -30px;' : ''} }
    #l b { font: 800 ${stacked ? 260 : 270}px/1 'PJS'; letter-spacing: -0.035em; ${word} padding: 0 0.04em 0.12em; }
  </style></head><body><div id="l">${mark}<b>Closerly</b></div></body></html>`;
}

const executablePath = findChrome();
if (!executablePath) throw new Error('No Chrome found. Set CHROME_PATH.');
const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
async function lockup(opts) {
  const page = await browser.newPage();
  await page.setViewport({ width: 3000, height: 1600, deviceScaleFactor: 1 });
  await page.setContent(lockupHtml(opts), { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  if (!(await page.evaluate(() => document.fonts.check("800 100px PJS")))) throw new Error('Wordmark font failed to load');
  const shot = await (await page.$('#l')).screenshot({ omitBackground: true, type: 'png' });
  await page.close();
  return sharp(shot).trim({ threshold: 1 }).png().toBuffer();
}

try {
  const stacked = await lockup({ mark: COLOR_MARK, color: 'gradient', stacked: true });
  const white = await lockup({ mark: WHITE_MARK, color: '#fff', stacked: false });

  // 3. Splash: Expo draws it 160px wide, centred on the theme background, so
  //    the lockup fills most of a square canvas. Gradient ink reads on both the
  //    light (#FBF8FA) and dark (#161119) splash.
  await writeFile(A('splash-icon.png'), await onClear(1024, await sharp(stacked).resize({ width: 820 }).toBuffer()));

  // 4. Intro screen logo: the lockup with breathing room, 4:3.
  await sharp({ create: { width: 1200, height: 900, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await sharp(stacked).resize({ width: 1080, height: 760, fit: 'inside' }).toBuffer(), gravity: 'center' }])
    .png()
    .toFile(A('logo.png'));

  // 5. White lockup for the feature graphic.
  await sharp(white).resize({ width: 1400 }).png().toFile(S('wordmark-white.png'));
} finally {
  await browser.close();
}

const m = await sharp(S('play/icon-512.png')).metadata();
const bytes = (await sharp(S('play/icon-512.png')).toBuffer()).length;
console.log(`store icon: ${m.width}x${m.height} ${m.space} channels=${m.channels} ${(bytes / 1024).toFixed(0)}KB`);
